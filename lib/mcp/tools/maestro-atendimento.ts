/**
 * Ferramentas MCP do Maestro para Atendimento, Caixa de Entrada,
 * Notas Internas, Respostas Rápidas, Ligações e Chamados Humanos.
 *
 * Todas operam exclusivamente sob papel humano (`manager`+) e `apenasHumano: true`
 * no catálogo, preservando o isolamento do agente público de atendimento.
 *
 * `ctx.supabase` usa service role e ignora RLS: TODA consulta e escrita filtra
 * explicitamente `organization_id = ctx.organizationId` (nunca vindo do input).
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  idsDeContatosPessoais,
  markConversationReadHandler,
} from "@/app/api/v1/conversations/_handler";
import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import {
  escalateCase,
  markAwaitingLead,
  resolveCaseFromHuman,
} from "@/lib/agent-engine/agent/human-cases";
import { performHumanHandoff } from "@/lib/agent-engine/agent/human-handoff";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { createLogger } from "@/lib/agent-engine/obs/logger";
import { enqueueJob } from "@/lib/agent-engine/queue/queue";
import { avisarLeadDoCrm } from "@/lib/ai/handoff/aviso-ao-lead";
import { ApiError } from "@/lib/api/types";
import {
  parseServiceBoundary,
  StaleServiceBoundaryError,
} from "@/lib/atendimento/fronteira";
import { withServiceBoundary } from "@/lib/atendimento/fronteira-server";
import { registrarRespostaDeCasoObsoleto } from "@/lib/atendimento/aviso-caso-obsoleto";
import { audit } from "@/lib/audit";
import { estadoDaJanela } from "@/lib/channels/janela";
import {
  checkpointDoBanco,
  montarBriefingDaPassagem,
  type CheckpointParaBriefing,
} from "@/lib/escalacao/briefing-da-passagem";
import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import { registrarTrocaDeComando } from "@/lib/inbox/atividade-de-comando";
import { reenvioDaMensagem } from "@/lib/messaging/reenvio";
import type { SendMessageInput } from "@/lib/schemas";
import { grupoDaOrganizacao } from "@/lib/templates/grupo-da-resposta";
import { posicaoEntre } from "@/lib/templates/ordem";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";
import type { McpContext, McpToolDefinition } from "../types";

const NOTE_COLS =
  "id, conversation_id, body, created_by_user_id, created_by_name, created_at, media_storage_path, media_mime, media_size_bytes, media_expired_at, media_retention_days";

const TEMPLATE_COLS =
  "id, organization_id, owner_user_id, title, body, shortcut, midias, mostrar_na_barra, grupo_id, created_by_user_id, created_at, updated_at, ordem";

const MESSAGE_RETRY_COLS =
  "id, organization_id, conversation_id, external_id, direction, type, status, error_code, error_message, body, media_storage_path, media_mime, media_size_bytes, reply_to_message_id, sent_via, sent_by_user_id, sent_at, metadata, updated_at";

function idUsuarioAtor(ctx: McpContext): string | null {
  return ctx.actor.type === "user" ? ctx.actor.id : null;
}

// ---------------------------------------------------------------------------
// 1. LEITURAS (mantidas no topo sem nenhum método de mutação)
// ---------------------------------------------------------------------------

const listConversationNotesShape = {
  conversation_id: z
    .string()
    .uuid()
    .describe("Identificador da conversa cujas notas internas serão listadas."),
};

export const crmListConversationNotes: McpToolDefinition<
  typeof listConversationNotesShape
> = {
  name: "crm_list_conversation_notes",
  description:
    "Lista em ordem cronológica todas as notas internas registradas pela equipe em uma conversa.",
  inputSchema: listConversationNotesShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const { data: conv, error: convErr } = await ctx.supabase
      .from("conversations")
      .select("id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.conversation_id)
      .maybeSingle();

    if (convErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, convErr.message);
    }
    if (!conv) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Conversa não encontrada.");
    }

    const { data, error } = await ctx.supabase
      .from("conversation_notes")
      .select(NOTE_COLS)
      .eq("organization_id", ctx.organizationId)
      .eq("conversation_id", input.conversation_id)
      .order("created_at", { ascending: true });

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    return {
      conversation_id: input.conversation_id,
      notes: data ?? [],
    };
  },
};

const listVoiceCallsShape = {
  contact_id: z.string().uuid().optional().describe("Filtra chamadas de um contato específico."),
  lead_id: z.string().uuid().optional().describe("Filtra chamadas associadas a um negócio."),
  direction: z
    .enum(["inbound", "outbound"])
    .optional()
    .describe("Filtra por direção da chamada (recebida ou efetuada)."),
  status: z.string().trim().max(40).optional().describe("Filtra pelo status da chamada."),
  limit: z.number().int().min(1).max(200).default(50).describe("Quantidade máxima de registros."),
};

export const crmListVoiceCalls: McpToolDefinition<typeof listVoiceCallsShape> = {
  name: "crm_list_voice_calls",
  description:
    "Lista o histórico de chamadas telefônicas da organização, ocultando contatos marcados como pessoais e trazendo o estado da telefonia na conta.",
  inputSchema: listVoiceCallsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const [{ data: orgCfg }, pessoais] = await Promise.all([
      ctx.supabase
        .from("org_voice_calls")
        .select("enabled, updated_at")
        .eq("organization_id", ctx.organizationId)
        .maybeSingle(),
      idsDeContatosPessoais(ctx.supabase, ctx.organizationId),
    ]);

    let consulta = ctx.supabase
      .from("voice_calls")
      .select(
        "id, contact_id, lead_id, direction, peer_phone, status, end_reason, started_at, answered_at, ended_at, duration_ms, owner_user_id, created_by, handled_by",
      )
      .eq("organization_id", ctx.organizationId);

    if (pessoais.length > 0) {
      consulta = consulta.not("contact_id", "in", `(${pessoais.join(",")})`);
    }
    if (input.contact_id) {
      consulta = consulta.eq("contact_id", input.contact_id);
    }
    if (input.lead_id) {
      consulta = consulta.eq("lead_id", input.lead_id);
    }
    if (input.direction) {
      consulta = consulta.eq("direction", input.direction);
    }
    if (input.status) {
      consulta = consulta.eq("status", input.status);
    }

    const { data, error } = await consulta
      .order("started_at", { ascending: false })
      .limit(input.limit);

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    const cfg = orgCfg as { enabled?: boolean; updated_at?: string } | null;
    return {
      telephony_enabled: Boolean(cfg?.enabled),
      calls: data ?? [],
      has_more: (data?.length ?? 0) === input.limit,
    };
  },
};

// ---------------------------------------------------------------------------
// 2. ESCRITAS DE ATENDIMENTO
// ---------------------------------------------------------------------------

const closeConversationShape = {
  conversation_id: z.string().uuid().describe("Identificador da conversa a encerrar."),
  devolver_ao_automatico: z
    .boolean()
    .optional()
    .describe(
      "Se verdadeiro, libera antes as travas humanas da conversa e do contato para que mensagens futuras voltem ao atendimento automático.",
    ),
};

export const crmCloseConversation: McpToolDefinition<typeof closeConversationShape> = {
  name: "crm_close_conversation",
  description:
    "Encerra uma conversa ativa na caixa de entrada (status = closed) e opcionalmente devolve o contato ao atendimento automático antes do fechamento.",
  inputSchema: closeConversationShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { data: visible, error: readErr } = await ctx.supabase
      .from("conversations")
      .select("id, organization_id, status, assigned_to_user_id, service_revision")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.conversation_id)
      .maybeSingle();

    if (readErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, readErr.message);
    }
    if (!visible) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Conversa não encontrada.");
    }

    if (visible.status === "closed") {
      return { already_closed: true, conversation: visible };
    }

    let devolucao: { ok: true } | { ok: false; motivo: string } | null = null;
    if (input.devolver_ao_automatico === true) {
      const retomada = await devolverAtendimentoAoAgente(
        {
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          actor: ctx.actor,
          requestId: ctx.requestId,
          apiTokenId: ctx.apiTokenId || undefined,
        },
        {
          conversationId: input.conversation_id,
          expectedAssignee: visible.assigned_to_user_id ?? null,
        },
      );
      devolucao = retomada.ok ? { ok: true } : { ok: false, motivo: retomada.erro };
    }

    // Recarrega service_revision caso a devolução tenha liberado o assignee antes do fechamento.
    const { data: atual, error: relerErr } = await ctx.supabase
      .from("conversations")
      .select("service_revision")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.conversation_id)
      .single();
    if (relerErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, relerErr.message);
    }

    const { data: fechada, error: rpcErr } = await ctx.supabase.rpc("fn_service_status", {
      p_org: ctx.organizationId,
      p_conversation: input.conversation_id,
      p_status: "closed",
      p_expected: atual.service_revision,
    });

    if (rpcErr) {
      const conflito = rpcErr.code === "PT409" || rpcErr.code === "40001";
      throw new ApiError(
        conflito ? 409 : 500,
        conflito ? "conflict" : "internal_error",
        undefined,
        ctx.requestId,
        conflito
          ? "O atendimento mudou durante a operação. Tente novamente."
          : rpcErr.message,
      );
    }

    await audit({
      action: "conversation.closed",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "conversation",
      resourceId: input.conversation_id,
      requestId: ctx.requestId,
      metadata: { devolver_ao_automatico: Boolean(input.devolver_ao_automatico) },
    });

    return {
      closed: true,
      conversation: fechada,
      ...(devolucao ? { devolucao } : {}),
    };
  },
};

const snoozeConversationShape = {
  conversation_id: z.string().uuid().describe("Identificador da conversa a adiar ou reativar."),
  snoozed_until: z
    .string()
    .datetime({ offset: true })
    .nullable()
    .optional()
    .describe(
      "Data/hora ISO-8601 futura até quando adiar a conversa, ou null para cancelar o adiamento.",
    ),
  duration_hours: z
    .number()
    .min(0.25)
    .max(720)
    .nullable()
    .optional()
    .describe("Alternativa em horas a partir de agora (ex.: 24 para 1 dia)."),
};

export const crmSnoozeConversation: McpToolDefinition<typeof snoozeConversationShape> = {
  name: "crm_snooze_conversation",
  description:
    "Adia uma conversa até um instante futuro (snoozed_until ou duration_hours) ou remove o adiamento ativo quando ambos são nulos/omitidos.",
  inputSchema: snoozeConversationShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);
    const cancelar =
      input.snoozed_until === null ||
      (input.snoozed_until === undefined &&
        (input.duration_hours === null || input.duration_hours === undefined));

    if (cancelar) {
      const { data, error } = await ctx.supabase
        .from("conversations")
        .update({ snooze_until: null, snoozed_at: null, snoozed_by_user_id: null })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.conversation_id)
        .select("id, snooze_until")
        .maybeSingle();

      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }
      if (!data) {
        throw new ApiError(404, "not_found", undefined, ctx.requestId, "Conversa não encontrada.");
      }

      await audit({
        action: "conversation.snooze_cancelled",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "conversation",
        resourceId: data.id,
        requestId: ctx.requestId,
      });

      return { conversation_id: data.id, snooze_until: null, cancelled: true };
    }

    const nowMs = Date.now();
    const targetIso = input.snoozed_until
      ? new Date(input.snoozed_until).toISOString()
      : new Date(nowMs + (input.duration_hours ?? 24) * 3_600_000).toISOString();

    if (new Date(targetIso).getTime() <= nowMs) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "O horário de adiamento precisa estar no futuro.",
      );
    }

    const nowIso = new Date(nowMs).toISOString();
    const { data, error } = await ctx.supabase
      .from("conversations")
      .update({
        snooze_until: targetIso,
        snoozed_at: nowIso,
        snoozed_by_user_id: actorUserId,
      })
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.conversation_id)
      .select("id, snooze_until")
      .maybeSingle();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (!data) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Conversa não encontrada.");
    }

    await audit({
      action: "conversation.snoozed",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "conversation",
      resourceId: data.id,
      requestId: ctx.requestId,
      metadata: {
        snooze_until: targetIso,
        ...(input.duration_hours ? { duration_hours: input.duration_hours } : {}),
      },
    });

    return { conversation_id: data.id, snooze_until: data.snooze_until, cancelled: false };
  },
};

const pauseAiInConversationShape = {
  conversation_id: z.string().uuid().describe("Identificador da conversa."),
  paused: z
    .boolean()
    .describe("Verdadeiro para pausar a IA na conversa; falso para devolver o atendimento à IA."),
  force_human: z
    .boolean()
    .optional()
    .describe("Opcional: se verdadeiro ao pausar, aplica também a trava humana na ficha do contato."),
  reason: z
    .string()
    .trim()
    .max(280)
    .optional()
    .describe("Motivo opcional exibido na linha do tempo interna da conversa."),
};

export const crmPauseAiInConversation: McpToolDefinition<typeof pauseAiInConversationShape> = {
  name: "crm_pause_ai_in_conversation",
  description:
    "Pausa o atendimento automático em uma conversa (silêncio durável e assunção pelo operador quando sem dono) ou retoma o atendimento automático destravando as barreiras de passagem.",
  inputSchema: pauseAiInConversationShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);

    const { data: conv, error: convErr } = await ctx.supabase
      .from("conversations")
      .select("id, contact_id, status, assigned_to_user_id, bot_silenced_until")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.conversation_id)
      .maybeSingle();

    if (convErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, convErr.message);
    }
    if (!conv) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Conversa não encontrada.");
    }

    if (!input.paused) {
      const retomada = await devolverAtendimentoAoAgente(
        {
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          actor: ctx.actor,
          requestId: ctx.requestId,
          apiTokenId: ctx.apiTokenId || undefined,
        },
        {
          conversationId: input.conversation_id,
          expectedAssignee: conv.assigned_to_user_id ?? null,
        },
      );

      if (!retomada.ok) {
        throw new ApiError(
          retomada.erro === "conversation_not_found" ? 404 : 409,
          retomada.erro,
          undefined,
          ctx.requestId,
          retomada.erro === "contato_sempre_humano"
            ? "Este contato está marcado para sempre receber atendimento humano."
            : `Não foi possível retomar o atendimento automático (${retomada.erro}).`,
        );
      }

      return {
        paused: false,
        conversation_id: input.conversation_id,
        resumed: true,
      };
    }

    if (conv.status === "closed" || conv.status === "archived") {
      throw new ApiError(
        409,
        "state_conflict",
        undefined,
        ctx.requestId,
        "Esta conversa está encerrada — não há atendimento automático a pausar.",
      );
    }

    let assumiu = false;
    if (conv.assigned_to_user_id === null && actorUserId) {
      const { data: atribuida, error: rpcErr } = await ctx.supabase.rpc(
        "fn_conversation_assign",
        {
          p_organization_id: ctx.organizationId,
          p_conversation_id: input.conversation_id,
          p_to_user_id: actorUserId,
          p_reason: "claim",
          p_expected_assignee: null,
          p_enforce_expected: true,
        },
      );
      if (rpcErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, rpcErr.message);
      }
      assumiu = Array.isArray(atribuida) && atribuida.length > 0;
    }

    const motivo = input.reason?.trim() || "Automático pausado pelo atendente";
    const { data: atualizada, error: updErr } = await ctx.supabase
      .from("conversations")
      .update({
        bot_silenced_until: "infinity",
        last_handoff_reason: motivo,
      })
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.conversation_id)
      .select("id, contact_id, status, assigned_to_user_id, bot_silenced_until")
      .maybeSingle();

    if (updErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, updErr.message);
    }
    if (!atualizada) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Conversa não encontrada.");
    }

    if (input.force_human === true && conv.contact_id) {
      const { error: forceErr } = await ctx.supabase
        .from("contacts")
        .update({ force_human: true })
        .eq("organization_id", ctx.organizationId)
        .eq("id", conv.contact_id);
      if (forceErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, forceErr.message);
      }
    }

    await audit({
      action: "conversation.ai_paused",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "conversation",
      resourceId: input.conversation_id,
      requestId: ctx.requestId,
      metadata: {
        assumiu_ao_pausar: assumiu,
        force_human_aplicado: Boolean(input.force_human && conv.contact_id),
      },
    });

    if (actorUserId) {
      await registrarTrocaDeComando({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        conversationId: input.conversation_id,
        contactId: conv.contact_id,
        tipo: "conversation_ai_paused",
        actor: { type: "user", id: actorUserId, role: ctx.role },
        motivo: assumiu ? "Assumiu a conversa e pausou o atendimento automático" : motivo,
        payload: { assumiu_ao_pausar: assumiu },
      });
    }

    return {
      paused: true,
      assumiu_ao_pausar: assumiu,
      conversation: atualizada,
    };
  },
};

const markConversationReadShape = {
  conversation_id: z
    .string()
    .uuid()
    .describe("Identificador da conversa cujo contador de mensagens não lidas será zerado."),
};

export const crmMarkConversationRead: McpToolDefinition<typeof markConversationReadShape> = {
  name: "crm_mark_conversation_read",
  description: "Marca uma conversa como lida zerando o contador de mensagens pendentes.",
  inputSchema: markConversationReadShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const conv = await markConversationReadHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      input.conversation_id,
    );

    return conv;
  },
};

const addConversationNoteShape = {
  conversation_id: z.string().uuid().describe("Identificador da conversa."),
  body: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe("Texto da observação interna (visível apenas para a equipe)."),
};

export const crmAddConversationNote: McpToolDefinition<typeof addConversationNoteShape> = {
  name: "crm_add_conversation_note",
  description:
    "Cria uma nota interna em uma conversa da organização, atribuída ao membro humano autenticado.",
  inputSchema: addConversationNoteShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);

    const { data: conv, error: convErr } = await ctx.supabase
      .from("conversations")
      .select("id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.conversation_id)
      .maybeSingle();

    if (convErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, convErr.message);
    }
    if (!conv) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Conversa não encontrada.");
    }

    let authorName: string | null = null;
    if (actorUserId) {
      const mapaNomes = await nomesDosAtendentesCom(ctx.supabase, ctx.organizationId, [
        actorUserId,
      ]);
      authorName = mapaNomes.get(actorUserId) ?? null;
    }

    const { data, error } = await ctx.supabase
      .from("conversation_notes")
      .insert({
        organization_id: ctx.organizationId,
        conversation_id: input.conversation_id,
        body: input.body,
        created_by_user_id: actorUserId,
        created_by_name: authorName,
      })
      .select(NOTE_COLS)
      .single();

    if (error || !data) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        error?.message ?? "Erro ao criar nota interna.",
      );
    }

    await audit({
      action: "conversation.note_added",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "conversation_note",
      resourceId: data.id,
      requestId: ctx.requestId,
      metadata: { conversation_id: input.conversation_id },
    });

    return data;
  },
};

const deleteConversationNoteShape = {
  conversation_id: z.string().uuid().describe("Identificador da conversa."),
  note_id: z.string().uuid().describe("Identificador da nota interna a remover."),
};

export const crmDeleteConversationNote: McpToolDefinition<typeof deleteConversationNoteShape> = {
  name: "crm_delete_conversation_note",
  description: "Remove uma nota interna de uma conversa da organização.",
  inputSchema: deleteConversationNoteShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { data, error } = await ctx.supabase
      .from("conversation_notes")
      .delete()
      .eq("organization_id", ctx.organizationId)
      .eq("conversation_id", input.conversation_id)
      .eq("id", input.note_id)
      .select("id")
      .maybeSingle();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (!data) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Nota interna não encontrada.");
    }

    await audit({
      action: "conversation.note_deleted",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "conversation_note",
      resourceId: input.note_id,
      requestId: ctx.requestId,
      metadata: { conversation_id: input.conversation_id },
    });

    return { deleted: true, id: input.note_id, conversation_id: input.conversation_id };
  },
};

const manageMessageTemplatesShape = {
  action: z
    .enum(["create", "update", "delete"])
    .describe("Operação sobre respostas rápidas: create, update ou delete."),
  template_id: z
    .string()
    .uuid()
    .optional()
    .describe("Identificador da resposta rápida (obrigatório para update e delete)."),
  title: z.string().trim().min(1).max(120).optional().describe("Título da resposta rápida."),
  body: z.string().trim().min(1).max(4000).optional().describe("Conteúdo da resposta rápida."),
  shortcut: z
    .string()
    .trim()
    .regex(/^[a-z0-9_-]{1,40}$/i, "Atalho deve conter apenas letras, números, hífen ou sublinhado.")
    .nullable()
    .optional()
    .describe("Atalho rápido (sem barra inicial)."),
  shared: z
    .boolean()
    .optional()
    .describe("Se verdadeiro (padrão), compartilha com toda a equipe; se falso, cria uso pessoal."),
  mostrar_na_barra: z
    .boolean()
    .optional()
    .describe("Define se o modelo aparece na barra rápida da caixa de entrada."),
  grupo_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Grupo de organização da resposta rápida, ou null para sem grupo."),
};

export const crmManageMessageTemplates: McpToolDefinition<typeof manageMessageTemplatesShape> = {
  name: "crm_manage_message_templates",
  description:
    "Cria, atualiza ou exclui respostas rápidas (message_templates) compartilhadas ou pessoais da organização.",
  inputSchema: manageMessageTemplatesShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);

    if (input.action === "create") {
      if (!input.title || !input.body) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe title e body para criar uma resposta rápida.",
        );
      }

      if (input.grupo_id) {
        const valido = await grupoDaOrganizacao(ctx.supabase, ctx.organizationId, input.grupo_id);
        if (!valido) {
          throw new ApiError(
            422,
            "validation_failed",
            undefined,
            ctx.requestId,
            "O grupo informado não pertence a esta organização.",
          );
        }
      }

      const { data: primeira, error: erroPrimeira } = await ctx.supabase
        .from("message_templates")
        .select("ordem")
        .eq("organization_id", ctx.organizationId)
        .order("ordem", { ascending: true })
        .limit(1)
        .maybeSingle();

      if (erroPrimeira) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroPrimeira.message);
      }
      const menor = (primeira as { ordem: number } | null)?.ordem ?? null;
      const ordem = posicaoEntre(null, menor)!;
      const shared = input.shared ?? true;

      const { data, error } = await ctx.supabase
        .from("message_templates")
        .insert({
          organization_id: ctx.organizationId,
          owner_user_id: shared ? null : actorUserId,
          title: input.title,
          body: input.body,
          shortcut: input.shortcut ?? null,
          grupo_id: input.grupo_id ?? null,
          created_by_user_id: actorUserId,
          ordem,
          ...(input.mostrar_na_barra === undefined
            ? {}
            : { mostrar_na_barra: input.mostrar_na_barra }),
        })
        .select(TEMPLATE_COLS)
        .single();

      if (error) {
        if (error.code === "23505") {
          throw new ApiError(
            409,
            "conflict",
            undefined,
            ctx.requestId,
            "Já existe uma resposta rápida com este atalho.",
          );
        }
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }

      await audit({
        action: "template.created",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "message_template",
        resourceId: data.id,
        requestId: ctx.requestId,
        metadata: { shared, shortcut: data.shortcut },
      });

      return { action: "create", template: data };
    }

    if (!input.template_id) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe template_id para atualizar ou excluir uma resposta rápida.",
      );
    }

    if (input.action === "update") {
      if (input.grupo_id) {
        const valido = await grupoDaOrganizacao(ctx.supabase, ctx.organizationId, input.grupo_id);
        if (!valido) {
          throw new ApiError(
            422,
            "validation_failed",
            undefined,
            ctx.requestId,
            "O grupo informado não pertence a esta organização.",
          );
        }
      }

      const patch: Record<string, unknown> = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.body !== undefined) patch.body = input.body;
      if (input.shortcut !== undefined) patch.shortcut = input.shortcut;
      if (input.grupo_id !== undefined) patch.grupo_id = input.grupo_id;
      if (input.mostrar_na_barra !== undefined) patch.mostrar_na_barra = input.mostrar_na_barra;
      if (input.shared !== undefined) patch.owner_user_id = input.shared ? null : actorUserId;

      if (Object.keys(patch).length === 0) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe ao menos um campo para atualizar a resposta rápida.",
        );
      }

      const { data, error } = await ctx.supabase
        .from("message_templates")
        .update(patch)
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.template_id)
        .select(TEMPLATE_COLS)
        .maybeSingle();

      if (error) {
        if (error.code === "23505") {
          throw new ApiError(
            409,
            "conflict",
            undefined,
            ctx.requestId,
            "Já existe uma resposta rápida com este atalho.",
          );
        }
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }
      if (!data) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Resposta rápida não encontrada.",
        );
      }

      await audit({
        action: "template.updated",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "message_template",
        resourceId: data.id,
        requestId: ctx.requestId,
        metadata: { campos: Object.keys(patch) },
      });

      return { action: "update", template: data };
    }

    const { data, error } = await ctx.supabase
      .from("message_templates")
      .delete()
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.template_id)
      .select("id")
      .maybeSingle();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (!data) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Resposta rápida não encontrada.",
      );
    }

    await audit({
      action: "template.deleted",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "message_template",
      resourceId: input.template_id,
      requestId: ctx.requestId,
    });

    return { action: "delete", deleted: true, id: input.template_id };
  },
};

const retryFailedMessageShape = {
  message_id: z.string().uuid().describe("Identificador da mensagem com falha ou em verificação."),
  mode: z
    .enum(["retry", "status"])
    .default("retry")
    .describe("Use status apenas para inspecionar o diagnóstico de falha ou retry para reenviar."),
  confirmado: z
    .boolean()
    .default(true)
    .describe("Confirmação explícita quando a política de reenvio pedir confirmação."),
};

export const crmRetryFailedMessage: McpToolDefinition<typeof retryFailedMessageShape> = {
  name: "crm_retry_failed_message",
  description:
    "Consulta o diagnóstico de envio de uma mensagem ou reenvia uma mensagem com falha na mesma linha da conversa, respeitando trava otimista e janela de 24 horas.",
  inputSchema: retryFailedMessageShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);

    const { data: lida, error: erroLeitura } = await ctx.supabase
      .from("messages")
      .select(MESSAGE_RETRY_COLS)
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.message_id)
      .maybeSingle();

    if (erroLeitura) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroLeitura.message);
    }
    if (!lida) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Mensagem não encontrada.");
    }

    const tipo = reenvioDaMensagem(lida, {
      userId: actorUserId ?? "",
      podeReenviarDeOutros: true,
    });

    if (input.mode === "status") {
      return {
        message_id: lida.id,
        conversation_id: lida.conversation_id,
        status: lida.status,
        error_code: lida.error_code,
        error_message: lida.error_message,
        sent_at: lida.sent_at,
        can_retry: tipo !== "nenhum",
        retry_policy: tipo,
      };
    }

    if (tipo === "nenhum") {
      throw new ApiError(
        409,
        "reenvio_indisponivel",
        undefined,
        ctx.requestId,
        "Esta mensagem não está em estado elegível para reenvio.",
      );
    }
    if (tipo === "confirmar" && !input.confirmado) {
      throw new ApiError(
        409,
        "confirmacao_necessaria",
        undefined,
        ctx.requestId,
        "Confirme explicitamente antes de reenviar esta mensagem.",
      );
    }

    const { data: conversa } = await ctx.supabase
      .from("conversations")
      .select(
        "id, last_inbound_at, channel_sessions!conversations_channel_session_id_fkey(provider)",
      )
      .eq("organization_id", ctx.organizationId)
      .eq("id", lida.conversation_id)
      .maybeSingle();

    if (!conversa) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Conversa não encontrada.");
    }
    const sessaoBruta = conversa.channel_sessions;
    const sessao = (Array.isArray(sessaoBruta) ? sessaoBruta[0] : sessaoBruta) as {
      provider?: string | null;
    } | null;
    if (estadoDaJanela(sessao?.provider, conversa.last_inbound_at, new Date()).tipo === "fechada") {
      throw new ApiError(
        422,
        "janela_fechada",
        undefined,
        ctx.requestId,
        "A janela de 24 horas fechou. Envie um modelo aprovado ou aguarde o cliente escrever.",
      );
    }

    const metadataSemMotivo = Object.fromEntries(
      Object.entries((lida.metadata ?? {}) as Record<string, unknown>).filter(
        ([k]) => k !== "queued_reason",
      ),
    );

    const { data: travada } = await ctx.supabase
      .from("messages")
      .update({
        status: "queued",
        error_code: null,
        error_message: null,
        external_id: null,
        metadata: metadataSemMotivo,
      })
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.message_id)
      .eq("status", lida.status)
      .eq("updated_at", lida.updated_at)
      .select("id, updated_at")
      .maybeSingle();

    if (!travada) {
      throw new ApiError(
        409,
        "reenvio_em_curso",
        undefined,
        ctx.requestId,
        "Esta mensagem já está sendo reenviada.",
      );
    }

    const sendInput: SendMessageInput = {
      conversation_id: lida.conversation_id,
      type: lida.type as SendMessageInput["type"],
      body: lida.body ?? undefined,
      media_storage_path: lida.media_storage_path ?? undefined,
      media_mime: lida.media_mime ?? undefined,
      media_size_bytes: lida.media_size_bytes ?? undefined,
      reply_to_message_id: lida.reply_to_message_id ?? undefined,
    };

    let message;
    try {
      message = await sendMessageHandler(
        ctx.supabase,
        {
          organization_id: ctx.organizationId,
          actor: ctx.actor,
          requestId: ctx.requestId,
          internalMessageId: input.message_id,
        },
        sendInput,
      );
    } catch (err) {
      await ctx.supabase
        .from("messages")
        .update({
          status: lida.status,
          external_id: lida.external_id,
          error_code: lida.error_code,
          error_message: lida.error_message,
          metadata: lida.metadata,
        })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.message_id)
        .eq("status", "queued")
        .eq("updated_at", travada.updated_at);
      throw err;
    }

    if (message.status !== "queued" && message.status !== "failed") {
      const agora = new Date().toISOString();
      const { error: erroAoMover } = await ctx.supabase
        .from("messages")
        .update({ sent_at: agora })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.message_id);
      if (!erroAoMover) {
        message = { ...message, sent_at: agora };
      }
    }

    await audit({
      action: "message.retried",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "message",
      resourceId: input.message_id,
      requestId: ctx.requestId,
      metadata: {
        message_id: input.message_id,
        status_anterior: lida.status,
        error_code_anterior: lida.error_code,
        status: message.status,
      },
    });

    return message;
  },
};

const replyHumanCaseShape = {
  case_id: z.string().uuid().describe("Identificador do chamado humano (agent_cases)."),
  action: z
    .enum(["resolved", "need_lead_info", "escalate", "chat_guidance"])
    .default("resolved")
    .describe(
      "Ação sobre o chamado: resolved (resolve e orienta a IA a responder ao cliente), need_lead_info (pede dado adicional ao cliente), escalate (assume em atendimento humano) ou chat_guidance (registra orientação interna em agent_case_chat_messages).",
    ),
  body: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe("Orientação ou decisão humana para o chamado."),
};

interface CaseRow {
  context_snapshot: Record<string, unknown> | null;
  status: string;
  title: string;
  summary: string;
  blocker: string;
  conversation_id: string;
  agent_id: string | null;
  contact_id: string | null;
}

export const crmReplyHumanCase: McpToolDefinition<typeof replyHumanCaseShape> = {
  name: "crm_reply_human_case",
  description:
    "Registra orientação humana em um chamado da IA (agent_case_chat_messages) ou executa a transição oficial do chamado em agent_cases (resolved, need_lead_info ou escalate).",
  inputSchema: replyHumanCaseShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);
    if (!actorUserId) {
      throw new ApiError(
        403,
        "forbidden",
        undefined,
        ctx.requestId,
        "Responder a um chamado humano requer um membro autenticado da equipe.",
      );
    }

    if (input.action === "chat_guidance") {
      const { data: caso, error: casoErr } = await ctx.supabase
        .from("agent_cases")
        .select(
          "id, conversation_id, agent_id, conversations!agent_cases_conversation_id_fkey(contact_id)",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.case_id)
        .maybeSingle();

      if (casoErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, casoErr.message);
      }
      if (!caso) {
        throw new ApiError(404, "not_found", undefined, ctx.requestId, "Caso não encontrado.");
      }

      const convBruta = caso.conversations;
      const convRel = (Array.isArray(convBruta) ? convBruta[0] : convBruta) as {
        contact_id?: string | null;
      } | null;
      const contactId = convRel?.contact_id ?? null;
      if (!contactId) {
        throw new ApiError(
          422,
          "unprocessable_entity",
          undefined,
          ctx.requestId,
          "Conversa do caso sem contato associado.",
        );
      }

      const turnId = randomUUID();
      const { data: msg, error: insErr } = await ctx.supabase
        .from("agent_case_chat_messages")
        .insert({
          organization_id: ctx.organizationId,
          case_id: input.case_id,
          conversation_id: caso.conversation_id,
          contact_id: contactId,
          agent_id: caso.agent_id,
          turn_id: turnId,
          author_kind: "human",
          author_user_id: actorUserId,
          body: input.body,
        })
        .select("id, case_id, turn_id, author_kind, created_at")
        .single();

      if (insErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, insErr.message);
      }

      await audit({
        action: "ai.case_chat_asked",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "agent_case",
        resourceId: input.case_id,
        requestId: ctx.requestId,
        metadata: { turn_id: turnId },
      });

      return {
        case_id: input.case_id,
        action: "chat_guidance",
        message: msg,
      };
    }

    const pool = getRequestPool();
    const { rows } = await pool.query<CaseRow>(
      `select ac.status, ac.title, ac.summary, ac.blocker, ac.conversation_id, ac.agent_id, ac.context_snapshot, conv.contact_id
         from agent_cases ac
         join conversations conv
           on conv.id = ac.conversation_id and conv.organization_id = ac.organization_id
        where ac.organization_id = $1 and ac.id = $2`,
      [ctx.organizationId, input.case_id],
    );

    const caseRow = rows[0];
    if (!caseRow) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Caso não encontrado.");
    }
    if (caseRow.status !== "awaiting_human") {
      throw new ApiError(
        409,
        "invalid_state",
        undefined,
        ctx.requestId,
        "O caso não está aguardando resposta do atendente (awaiting_human).",
      );
    }
    if (!caseRow.contact_id) {
      throw new ApiError(
        422,
        "unprocessable_entity",
        undefined,
        ctx.requestId,
        "Conversa do caso sem contato associado.",
      );
    }

    const { conversation_id: conversationId, contact_id: contactId } = caseRow;

    // Registra também o turno humano em agent_case_chat_messages para rastreabilidade completa.
    await ctx.supabase.from("agent_case_chat_messages").insert({
      organization_id: ctx.organizationId,
      case_id: input.case_id,
      conversation_id: conversationId,
      contact_id: contactId,
      agent_id: caseRow.agent_id,
      turn_id: randomUUID(),
      author_kind: "human",
      author_user_id: actorUserId,
      body: input.body,
    });

    if (input.action === "escalate") {
      const boundary = parseServiceBoundary(caseRow.context_snapshot?.service_boundary);
      try {
        if (
          boundary &&
          (boundary.organization_id !== ctx.organizationId ||
            boundary.contact_id !== contactId ||
            boundary.conversation_id !== conversationId)
        ) {
          throw new StaleServiceBoundaryError();
        }
        await withServiceBoundary(pool, boundary, async () => {
          const aviso = await avisarLeadDoCrm(ctx.supabase, {
            organizationId: ctx.organizationId,
            conversationId,
            contactId,
            reason: input.body,
            serviceBoundary: boundary!,
          });

          const cpRes = await pool.query<{
            summary: string;
            open_loops: unknown;
            promises: unknown;
            next_action: string | null;
          }>(
            `select summary, open_loops, promises, next_action
               from lead_checkpoints
              where organization_id = $1 and contact_id = $2
              order by created_at desc
              limit 1`,
            [ctx.organizationId, contactId],
          );
          const cpRow = cpRes.rows[0];
          const checkpoint: CheckpointParaBriefing | null = cpRow
            ? checkpointDoBanco(cpRow)
            : null;

          const briefing = montarBriefingDaPassagem({
            checkpoint,
            motivo: { codigo: "caso_escalado", texto: input.body },
            caso: {
              titulo: caseRow.title,
              summary: caseRow.summary,
              blocker: caseRow.blocker,
              razaoHumana: input.body,
            },
          });

          await performHumanHandoff(
            pool,
            { tenantId: ctx.organizationId, leadId: contactId, conversationId },
            {
              reason: input.body,
              conversationSummary: briefing.body,
              passagem: {
                origem: "caso_escalado",
                motivoCodigo: "caso_escalado",
                briefing,
                casoId: input.case_id,
              },
              avisoAoLead: aviso,
              log: createLogger(),
            },
          );
        });
      } catch (error) {
        if (!(error instanceof StaleServiceBoundaryError)) throw error;
        const registered = await registrarRespostaDeCasoObsoleto(
          pool,
          ctx.organizationId,
          input.case_id,
          actorUserId,
          input.body,
        );
        if (!registered) {
          throw new ApiError(
            409,
            "invalid_state",
            undefined,
            ctx.requestId,
            "Este caso já foi respondido por outra pessoa.",
          );
        }
        await audit({
          action: "ai.case_replied",
          actorUserId,
          actorApiTokenId: ctx.apiTokenId || undefined,
          organizationId: ctx.organizationId,
          resourceType: "agent_case",
          resourceId: input.case_id,
          requestId: ctx.requestId,
          metadata: { case_action: input.action, service_stale: true },
        });
        return { case_id: input.case_id, status: "resolved", delivery: "service_stale" };
      }

      const escalated = await escalateCase(
        pool,
        ctx.organizationId,
        input.case_id,
        actorUserId,
        input.body,
      );
      if (!escalated) {
        throw new ApiError(
          409,
          "invalid_state",
          undefined,
          ctx.requestId,
          "Este caso já foi respondido por outra pessoa.",
        );
      }
    } else {
      const client = await pool.connect();
      let erroNaTransacao: Error | undefined;
      let transitioned = false;
      try {
        await client.query("BEGIN");
        transitioned =
          input.action === "resolved"
            ? await resolveCaseFromHuman(
                client,
                ctx.organizationId,
                input.case_id,
                actorUserId,
                input.body,
              )
            : await markAwaitingLead(
                client,
                ctx.organizationId,
                input.case_id,
                actorUserId,
                input.body,
              );

        if (transitioned) {
          const boundary = parseServiceBoundary(caseRow.context_snapshot?.service_boundary);
          await enqueueJob(client, ctx.organizationId, {
            kind: "case_reply_turn",
            leadId: contactId,
            sourceEventId: `case_reply:${input.case_id}:${input.action}:${ctx.requestId}`,
            payload: {
              conversationId,
              contactId,
              caseId: input.case_id,
              action: input.action,
              humanReply: input.body,
              service_boundary: boundary ?? undefined,
            },
          });
        }
        await client.query("COMMIT");
      } catch (err) {
        erroNaTransacao = err instanceof Error ? err : new Error(String(err));
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release(erroNaTransacao);
      }

      if (!transitioned) {
        throw new ApiError(
          409,
          "invalid_state",
          undefined,
          ctx.requestId,
          "Este caso já foi respondido por outra pessoa.",
        );
      }
    }

    const newStatus =
      input.action === "resolved"
        ? "resolved"
        : input.action === "need_lead_info"
          ? "awaiting_lead"
          : "escalated";

    await audit({
      action: "ai.case_replied",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "agent_case",
      resourceId: input.case_id,
      requestId: ctx.requestId,
      metadata: { case_action: input.action, new_status: newStatus },
    });

    return {
      case_id: input.case_id,
      action: input.action,
      status: newStatus,
    };
  },
};

export const TOOLS_HANDLER_MAESTRO_ATENDIMENTO = [
  crmListConversationNotes,
  crmListVoiceCalls,
  crmCloseConversation,
  crmSnoozeConversation,
  crmPauseAiInConversation,
  crmMarkConversationRead,
  crmAddConversationNote,
  crmDeleteConversationNote,
  crmManageMessageTemplates,
  crmRetryFailedMessage,
  crmReplyHumanCase,
];
