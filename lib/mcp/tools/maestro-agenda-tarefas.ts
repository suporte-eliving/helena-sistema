/**
 * Ferramentas MCP do Maestro para Tipos de Compromisso, Exceções/Bloqueios de
 * Agenda, Alertas Internos de Agendamento e Gestão de Tarefas / Checklists.
 *
 * Todas operam sob papel humano (`manager` ou `admin`) e `apenasHumano: true`
 * no catálogo. `ctx.supabase` usa service role e ignora RLS: TODA consulta e
 * escrita filtra explicitamente `organization_id = ctx.organizationId`.
 */
import { z } from "zod";

import { lerEstadoDaTelaDoAvisoDeAgendamento } from "@/lib/agenda/tela-do-aviso-de-agendamento";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { portaDaAplicacao } from "@/lib/db";
import { mascara } from "@/lib/escalacao/aviso-ao-suporte";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { slugDeFunil } from "@/lib/pipelines/pipeline-editing";
import { registraAtividadeDaTarefa } from "@/lib/tarefas/atividade";
import { conferirDemanda } from "@/lib/tarefas/demanda";
import { conferirResponsavel } from "@/lib/tarefas/responsavel";
import {
  PRIORIDADES_DA_TAREFA,
  SITUACOES_ABERTAS_DA_TAREFA,
  SITUACOES_DA_TAREFA,
  type Tarefa,
} from "@/lib/tarefas/tipos";
import type { McpContext, McpToolDefinition } from "../types";

const CATEGORIAS_EVENTO = [
  "consulta",
  "procedimento",
  "retorno",
  "visita",
  "vistoria",
  "reuniao",
  "call",
  "orcamento",
  "demonstracao",
  "outro",
] as const;

const LOCAIS_EVENTO = ["in_person", "phone", "whatsapp", "video_link", "google_meet"] as const;

const EVENT_TYPE_COLS =
  "id, organization_id, name, slug, description, category, duration_minutes, location_kind, location_details, default_owner_user_id, default_price_cents, is_active, requires_confirmation, buffer_before_minutes, buffer_after_minutes, minimum_notice_minutes, booking_window_days, reminder_enabled, reminder_minutes_before, position";

const EXCEPTION_COLS =
  "id, user_id, exception_date, is_unavailable, start_minute, end_minute, reason";

const TASK_COLS =
  "id, organization_id, title, description, due_date, priority, status, lead_id, contact_id, demanda_id, assigned_to, created_by, created_at, updated_at, lead:crm_leads!crm_tasks_lead_id_fkey(id, title)";

const TASK_COLS_NO_FUNIL = TASK_COLS.replace(
  "lead:crm_leads!crm_tasks_lead_id_fkey(",
  "lead:crm_leads!crm_tasks_lead_id_fkey!inner(",
);

function idUsuarioAtor(ctx: McpContext): string | null {
  return ctx.actor.type === "user" ? ctx.actor.id : null;
}

const PRAZO_ACEITO_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function resolverPrazoIso(
  dueAt?: string | null,
  dueDate?: string | null,
): string | null | undefined {
  const bruto = dueAt !== undefined ? dueAt : dueDate;
  if (bruto === undefined) return undefined;
  if (bruto === null) return null;
  const limpo = bruto.trim();
  if (!limpo) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(limpo)) {
    return new Date(`${limpo}T12:00:00-03:00`).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(limpo)) {
    return new Date(`${limpo.replace(" ", "T")}-03:00`).toISOString();
  }
  const dt = new Date(limpo);
  if (Number.isNaN(dt.getTime())) {
    throw new Error(`Prazo inválido: ${limpo}`);
  }
  return dt.toISOString();
}

async function validarVinculosDaTarefa(
  ctx: McpContext,
  assignedTo?: string | null,
  demandaId?: string | null,
  leadId?: string | null,
  contactId?: string | null,
): Promise<void> {
  if (assignedTo) {
    const vereditoResp = await conferirResponsavel(
      portaDaAplicacao(),
      ctx.organizationId,
      assignedTo,
    );
    if (vereditoResp === "falha_na_consulta") {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Erro ao validar responsável.");
    }
    if (vereditoResp === "fora_da_equipe") {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "O responsável escolhido não faz parte da equipe desta organização.",
      );
    }
  }

  if (demandaId) {
    const vereditoDem = await conferirDemanda(portaDaAplicacao(), ctx.organizationId, demandaId);
    if (vereditoDem === "falha_na_consulta") {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Erro ao validar demanda.");
    }
    if (vereditoDem === "fora_da_organizacao") {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "A demanda informada não pertence a esta organização.",
      );
    }
    if (vereditoDem === "encerrada") {
      throw new ApiError(
        409,
        "state_conflict",
        undefined,
        ctx.requestId,
        "Esta demanda já foi encerrada. Vincule a tarefa a uma demanda ativa.",
      );
    }
  }

  if (leadId) {
    const { data: lead, error: leadErr } = await ctx.supabase
      .from("crm_leads")
      .select("id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", leadId)
      .maybeSingle();
    if (leadErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, leadErr.message);
    }
    if (!lead) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "O negócio informado não pertence a esta organização.",
      );
    }
  }

  if (contactId) {
    const { data: contact, error: contactErr } = await ctx.supabase
      .from("contacts")
      .select("id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", contactId)
      .maybeSingle();
    if (contactErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, contactErr.message);
    }
    if (!contact) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "O contato informado não pertence a esta organização.",
      );
    }
  }
}

function normalizarDataCivilFlexivel(valor: unknown): unknown {
  if (typeof valor !== "string") return valor;
  const limpo = valor.trim();
  const match = limpo.match(/^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/);
  return match ? match[1] : limpo;
}

function normalizarInstanteIsoFlexivel(valor: unknown): unknown {
  if (typeof valor !== "string") return valor;
  const limpo = valor.trim();
  if (!limpo || !PRAZO_ACEITO_REGEX.test(limpo)) return valor;
  try {
    return resolverPrazoIso(limpo) ?? valor;
  } catch {
    return valor;
  }
}

const dataCivilFlexivelSchema = z.preprocess(
  normalizarDataCivilFlexivel,
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD"),
);

const instanteIsoFlexivelSchema = z.preprocess(
  normalizarInstanteIsoFlexivel,
  z.string().datetime({ offset: true }),
);

// ---------------------------------------------------------------------------
// 1. LEITURAS (mantidas no topo sem nenhum método de mutação)
// ---------------------------------------------------------------------------

const listAgendaExceptionsShape = {
  from_date: dataCivilFlexivelSchema
    .optional()
    .describe("Data inicial (AAAA-MM-DD); se omitida, usa a data de hoje."),
  to_date: dataCivilFlexivelSchema
    .optional()
    .describe("Data final opcional (AAAA-MM-DD)."),
  user_id: z
    .string()
    .uuid()
    .optional()
    .describe("Filtra exceções de disponibilidade de um membro específico da equipe."),
};

export const crmListAgendaExceptions: McpToolDefinition<typeof listAgendaExceptionsShape> = {
  name: "crm_list_agenda_exceptions",
  description:
    "Lista bloqueios, folgas e turnos extras em calendar_availability_exceptions, além dos endereços (calendar_locations) e salas/recursos (calendar_resources) da agenda da organização.",
  inputSchema: listAgendaExceptionsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const hoje = new Date().toISOString().slice(0, 10);
    let excQuery = ctx.supabase
      .from("calendar_availability_exceptions")
      .select(EXCEPTION_COLS)
      .eq("organization_id", ctx.organizationId)
      .gte("exception_date", input.from_date ?? hoje)
      .order("exception_date", { ascending: true })
      .limit(300);

    if (input.to_date) {
      excQuery = excQuery.lte("exception_date", input.to_date);
    }
    if (input.user_id) {
      excQuery = excQuery.eq("user_id", input.user_id);
    }

    const [exceptionsRes, locationsRes, resourcesRes] = await Promise.all([
      excQuery,
      ctx.supabase
        .from("calendar_locations")
        .select("id, address, created_at")
        .eq("organization_id", ctx.organizationId)
        .order("created_at", { ascending: true }),
      ctx.supabase
        .from("calendar_resources")
        .select("id, name, capacity, is_active")
        .eq("organization_id", ctx.organizationId)
        .order("name", { ascending: true }),
    ]);

    const erro = exceptionsRes.error ?? locationsRes.error ?? resourcesRes.error;
    if (erro) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, erro.message);
    }

    return {
      exceptions: exceptionsRes.data ?? [],
      locations: locationsRes.data ?? [],
      resources: resourcesRes.data ?? [],
    };
  },
};

const listTasksShape = {
  status: z.enum(SITUACOES_DA_TAREFA).optional().describe("Filtra por situação exata da tarefa."),
  open_only: z
    .boolean()
    .optional()
    .describe("Se verdadeiro, lista apenas tarefas abertas (pending ou in_progress)."),
  priority: z.enum(PRIORIDADES_DA_TAREFA).optional().describe("Filtra por prioridade."),
  assigned_to: z
    .union([z.literal("me"), z.literal("ninguem"), z.string().uuid()])
    .optional()
    .describe("Filtra por responsável: 'me', 'ninguem' ou identificador do usuário."),
  lead_id: z.string().uuid().optional().describe("Filtra tarefas de um negócio."),
  contact_id: z.string().uuid().optional().describe("Filtra tarefas de um contato."),
  pipeline_id: z.string().uuid().optional().describe("Filtra tarefas cujos negócios estão neste funil."),
  due_from: instanteIsoFlexivelSchema.optional().describe("Prazo inicial ISO-8601."),
  due_to: instanteIsoFlexivelSchema.optional().describe("Prazo final ISO-8601."),
  limit: z.number().int().min(1).max(200).default(50).describe("Quantidade máxima de tarefas."),
};

export const crmListTasks: McpToolDefinition<typeof listTasksShape> = {
  name: "crm_list_tasks",
  description:
    "Lista tarefas de crm_tasks da organização filtrando por situação, responsável, vencimento, prioridade, funil, negócio ou contato.",
  inputSchema: listTasksShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);

    let query = ctx.supabase
      .from("crm_tasks")
      .select(input.pipeline_id ? TASK_COLS_NO_FUNIL : TASK_COLS)
      .eq("organization_id", ctx.organizationId)
      .order("due_date", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(input.limit);

    if (input.status) query = query.eq("status", input.status);
    if (input.open_only === true) query = query.in("status", [...SITUACOES_ABERTAS_DA_TAREFA]);
    if (input.priority) query = query.eq("priority", input.priority);
    if (input.lead_id) query = query.eq("lead_id", input.lead_id);
    if (input.contact_id) query = query.eq("contact_id", input.contact_id);
    if (input.due_from) query = query.gte("due_date", input.due_from);
    if (input.due_to) query = query.lte("due_date", input.due_to);
    if (input.assigned_to === "me" && actorUserId) {
      query = query.eq("assigned_to", actorUserId);
    } else if (input.assigned_to === "ninguem") {
      query = query.is("assigned_to", null);
    } else if (input.assigned_to && input.assigned_to !== "me") {
      query = query.eq("assigned_to", input.assigned_to);
    }
    if (input.pipeline_id) {
      query = query.eq("lead.pipeline_id", input.pipeline_id);
    }

    const { data, error } = await query;
    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    return {
      tasks: (data ?? []) as unknown as Tarefa[],
    };
  },
};

// ---------------------------------------------------------------------------
// 2. ESCRITAS DE AGENDA E TAREFAS
// ---------------------------------------------------------------------------

const manageEventTypesShape = {
  action: z
    .enum(["create", "update", "activate", "deactivate"])
    .describe("Operação sobre tipos de compromisso: create, update, activate ou deactivate."),
  event_type_id: z
    .string()
    .uuid()
    .optional()
    .describe("Identificador em calendar_event_types (obrigatório exceto em create)."),
  name: z.string().trim().min(2).max(80).optional(),
  category: z.enum(CATEGORIAS_EVENTO).optional(),
  duration_minutes: z.number().int().min(5).max(1440).optional(),
  location_kind: z.enum(LOCAIS_EVENTO).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  location_details: z.string().trim().max(300).nullable().optional(),
  default_owner_user_id: z.string().uuid().nullable().optional(),
  default_price_cents: z.number().int().min(0).max(100_000_000).nullable().optional(),
  requires_confirmation: z.boolean().optional(),
  buffer_before_minutes: z.number().int().min(0).max(720).optional(),
  buffer_after_minutes: z.number().int().min(0).max(720).optional(),
  minimum_notice_minutes: z.number().int().min(0).max(43_200).optional(),
  booking_window_days: z.number().int().min(1).max(365).optional(),
  reminder_enabled: z.boolean().optional(),
  reminder_minutes_before: z.number().int().min(15).max(10_080).optional(),
};

export const crmManageEventTypes: McpToolDefinition<typeof manageEventTypesShape> = {
  name: "crm_manage_event_types",
  description:
    "Cria, atualiza ou ativa/desativa modalidades de atendimento em calendar_event_types.",
  inputSchema: manageEventTypesShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);

    if (input.action === "create") {
      if (!input.name || !input.category || !input.duration_minutes || !input.location_kind) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Para criar um tipo de compromisso, informe name, category, duration_minutes e location_kind.",
        );
      }

      const { data: existentes, error: listErr } = await ctx.supabase
        .from("calendar_event_types")
        .select("slug, position")
        .eq("organization_id", ctx.organizationId)
        .order("position", { ascending: false });

      if (listErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, listErr.message);
      }

      const slugs = ((existentes ?? []) as Array<{ slug: string }>).map((e) => e.slug);
      const maiorPos = ((existentes ?? []) as Array<{ position: number }>)[0]?.position ?? 0;
      const slug = slugDeFunil(input.name, slugs);

      const { data, error } = await ctx.supabase
        .from("calendar_event_types")
        .insert({
          organization_id: ctx.organizationId,
          name: input.name,
          slug,
          category: input.category,
          duration_minutes: input.duration_minutes,
          location_kind: input.location_kind,
          description: input.description ?? null,
          location_details: input.location_details ?? null,
          default_owner_user_id: input.default_owner_user_id ?? null,
          default_price_cents: input.default_price_cents ?? null,
          requires_confirmation: input.requires_confirmation ?? false,
          buffer_before_minutes: input.buffer_before_minutes ?? 0,
          buffer_after_minutes: input.buffer_after_minutes ?? 0,
          minimum_notice_minutes: input.minimum_notice_minutes ?? 60,
          booking_window_days: input.booking_window_days ?? 60,
          reminder_enabled: input.reminder_enabled ?? false,
          ...(input.reminder_minutes_before !== undefined
            ? { reminder_minutes_before: input.reminder_minutes_before }
            : {}),
          position: maiorPos + 1000,
        })
        .select(EVENT_TYPE_COLS)
        .single();

      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }

      await audit({
        action: "agenda.tipo_criado",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "calendar_event_type",
        resourceId: data.id,
        requestId: ctx.requestId,
        metadata: { name: data.name, category: data.category },
      });

      return { action: "create", event_type: data };
    }

    if (!input.event_type_id) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe event_type_id para atualizar, ativar ou desativar o tipo de compromisso.",
      );
    }

    if (input.action === "activate" || input.action === "deactivate") {
      const ativo = input.action === "activate";
      const { data, error } = await ctx.supabase
        .from("calendar_event_types")
        .update({ is_active: ativo })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.event_type_id)
        .select(EVENT_TYPE_COLS)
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
          "Tipo de compromisso não encontrado.",
        );
      }

      await audit({
        action: ativo ? "agenda.tipo_reativado" : "agenda.tipo_desativado",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "calendar_event_type",
        resourceId: data.id,
        requestId: ctx.requestId,
        metadata: { name: data.name },
      });

      return { action: input.action, event_type: data };
    }

    const patch: Record<string, unknown> = {};
    const chavesEditaveis = [
      "name",
      "category",
      "duration_minutes",
      "location_kind",
      "description",
      "location_details",
      "default_owner_user_id",
      "default_price_cents",
      "requires_confirmation",
      "buffer_before_minutes",
      "buffer_after_minutes",
      "minimum_notice_minutes",
      "booking_window_days",
      "reminder_enabled",
      "reminder_minutes_before",
    ] as const;

    for (const chave of chavesEditaveis) {
      if (input[chave] !== undefined) {
        patch[chave] = input[chave];
      }
    }

    if (Object.keys(patch).length === 0) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe ao menos um campo para alterar o tipo de compromisso.",
      );
    }

    const { data, error } = await ctx.supabase
      .from("calendar_event_types")
      .update(patch)
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.event_type_id)
      .select(EVENT_TYPE_COLS)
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
        "Tipo de compromisso não encontrado.",
      );
    }

    await audit({
      action: "agenda.tipo_alterado",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "calendar_event_type",
      resourceId: data.id,
      requestId: ctx.requestId,
      metadata: { campos: Object.keys(patch) },
    });

    return { action: "update", event_type: data };
  },
};

const manageAgendaExceptionsShape = {
  action: z
    .enum(["create", "delete"])
    .describe("Operação sobre exceção/bloqueio de agenda: create ou delete."),
  exception_id: z
    .string()
    .uuid()
    .optional()
    .describe("Identificador da exceção (obrigatório quando action = delete)."),
  exception_date: dataCivilFlexivelSchema
    .optional()
    .describe("Data da exceção em AAAA-MM-DD (obrigatória em create)."),
  user_id: z
    .string()
    .uuid()
    .optional()
    .describe("Membro da equipe cuja agenda será ajustada; se omitido, usa o próprio usuário."),
  is_unavailable: z
    .boolean()
    .default(true)
    .describe("Verdadeiro para bloquear/fechar horário; falso para abrir turno extra."),
  start_minute: z
    .number()
    .int()
    .min(0)
    .max(1440)
    .default(0)
    .describe("Minuto inicial do dia (ex.: 0 = 00:00, 720 = 12:00)."),
  end_minute: z
    .number()
    .int()
    .min(0)
    .max(1440)
    .default(1440)
    .describe("Minuto final do dia (ex.: 1440 = 24:00, 1080 = 18:00)."),
  reason: z.string().trim().max(200).optional().describe("Motivo opcional (feriado, folga, plantão)."),
};

export const crmManageAgendaExceptions: McpToolDefinition<typeof manageAgendaExceptionsShape> = {
  name: "crm_manage_agenda_exceptions",
  description:
    "Cria ou remove bloqueios de agenda, folgas, feriados ou turnos extras em calendar_availability_exceptions.",
  inputSchema: manageAgendaExceptionsShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);

    if (input.action === "delete") {
      if (!input.exception_id) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe exception_id para remover um bloqueio ou exceção da agenda.",
        );
      }

      const { data, error } = await ctx.supabase
        .from("calendar_availability_exceptions")
        .delete()
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.exception_id)
        .select(EXCEPTION_COLS)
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
          "Exceção de agenda não encontrada.",
        );
      }

      await audit({
        action: "agenda.bloqueio_removido",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "calendar_availability_exception",
        resourceId: input.exception_id,
        requestId: ctx.requestId,
        metadata: { exception_date: data.exception_date, user_id: data.user_id },
      });

      return { action: "delete", deleted: true, exception: data };
    }

    if (!input.exception_date) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe exception_date (AAAA-MM-DD) para criar a exceção de agenda.",
      );
    }
    if (input.end_minute <= input.start_minute) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "end_minute precisa ser maior que start_minute.",
      );
    }

    const targetUserId = input.user_id ?? actorUserId;
    if (!targetUserId) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe user_id do membro da equipe.",
      );
    }

    const vereditoResp = await conferirResponsavel(
      portaDaAplicacao(),
      ctx.organizationId,
      targetUserId,
    );
    if (vereditoResp !== "aceito") {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "O usuário informado não pertence à equipe ativa desta organização.",
      );
    }

    const { data, error } = await ctx.supabase
      .from("calendar_availability_exceptions")
      .insert({
        organization_id: ctx.organizationId,
        user_id: targetUserId,
        exception_date: input.exception_date,
        is_unavailable: input.is_unavailable,
        start_minute: input.start_minute,
        end_minute: input.end_minute,
        reason: input.reason ?? null,
      })
      .select(EXCEPTION_COLS)
      .single();

    if (error) {
      if (error.code === "23505") {
        throw new ApiError(
          409,
          "conflict",
          undefined,
          ctx.requestId,
          "Já existe uma exceção cadastrada para esta pessoa exatamente nesta faixa de horário e data.",
        );
      }
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    await audit({
      action: input.is_unavailable ? "agenda.dia_bloqueado" : "agenda.dia_aberto",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "calendar_availability_exception",
      resourceId: data.id,
      requestId: ctx.requestId,
      metadata: {
        exception_date: data.exception_date,
        user_id: data.user_id,
        start_minute: data.start_minute,
        end_minute: data.end_minute,
      },
    });

    return { action: "create", exception: data };
  },
};

const configureAgendaAlertsShape = {
  ligado: z.boolean().describe("Ativa ou desativa os avisos internos de agendamento."),
  usa_numero_do_aviso_de_caso: z
    .boolean()
    .default(true)
    .describe("Se verdadeiro, reutiliza a conexão e o número já configurados no aviso de casos."),
  channel_session_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Conexão de envio quando usa_numero_do_aviso_de_caso = false."),
  telefone: z
    .string()
    .trim()
    .regex(/^\+[1-9][0-9]{7,14}$/, "Use formato internacional com +, ex.: +5511999998888")
    .nullable()
    .optional()
    .describe("Telefone de destino em E.164 quando usa_numero_do_aviso_de_caso = false."),
  confirma_contato: z
    .boolean()
    .default(false)
    .describe("Confirmação explícita caso o telefone já exista como contato da base."),
};

export const crmConfigureAgendaAlerts: McpToolDefinition<typeof configureAgendaAlertsShape> = {
  name: "crm_configure_agenda_alerts",
  description:
    "Atualiza a configuração de avisos internos de agendamento em config_aviso_de_agendamento (restrito a admin).",
  inputSchema: configureAgendaAlertsShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);

    if (!input.usa_numero_do_aviso_de_caso && (!input.channel_session_id || !input.telefone)) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe channel_session_id e telefone quando não reutilizar o número do aviso de caso.",
      );
    }

    const estadoAntes = await lerEstadoDaTelaDoAvisoDeAgendamento(ctx.supabase, ctx.organizationId);

    if (input.usa_numero_do_aviso_de_caso && input.ligado && !estadoAntes.aviso_de_caso) {
      throw new ApiError(
        422,
        "aviso_sem_aviso_de_caso",
        undefined,
        ctx.requestId,
        "O aviso de caso ainda não tem número configurado. Defina um número específico para a agenda.",
      );
    }

    if (!input.usa_numero_do_aviso_de_caso && input.channel_session_id && input.telefone) {
      const { data: sessao } = await ctx.supabase
        .from("channel_sessions")
        .select("id, phone_number")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.channel_session_id)
        .is("archived_at", null)
        .maybeSingle();

      if (!sessao) {
        throw new ApiError(
          422,
          "aviso_canal_invalido",
          undefined,
          ctx.requestId,
          "A conexão escolhida não pertence a esta organização ou está arquivada.",
        );
      }

      const { data: proprios } = await ctx.supabase
        .from("channel_sessions")
        .select("phone_number")
        .eq("organization_id", ctx.organizationId)
        .is("archived_at", null);

      const digitosDestino = input.telefone.replace(/\D/g, "");
      const ehDaPropriaOrg = (proprios ?? []).some(
        (s) => (s.phone_number ?? "").replace(/\D/g, "") === digitosDestino && digitosDestino !== "",
      );
      if (ehDaPropriaOrg) {
        throw new ApiError(
          422,
          "aviso_numero_da_propria_org",
          undefined,
          ctx.requestId,
          "Esse é um dos números conectados da própria conta e não pode receber avisos internos.",
        );
      }

      if (!input.confirma_contato) {
        const { data: clienteExistente } = await ctx.supabase
          .from("contacts")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("phone_number", input.telefone)
          .is("is_merged_into", null)
          .maybeSingle();

        if (clienteExistente) {
          throw new ApiError(
            422,
            "aviso_numero_de_cliente",
            undefined,
            ctx.requestId,
            "Esse número já pertence a um contato cadastrado. Confirme com confirma_contato = true se quiser usá-lo como destino interno.",
          );
        }
      }
    }

    const nowIso = new Date().toISOString();
    const telefoneFinal = input.usa_numero_do_aviso_de_caso ? null : (input.telefone ?? null);
    const canalFinal = input.usa_numero_do_aviso_de_caso
      ? null
      : (input.channel_session_id ?? null);

    const { error: upsertErr } = await ctx.supabase
      .from("config_aviso_de_agendamento")
      .upsert(
        {
          organization_id: ctx.organizationId,
          ligado: input.ligado,
          usa_numero_do_aviso_de_caso: input.usa_numero_do_aviso_de_caso,
          channel_session_id: canalFinal,
          telefone_destino: telefoneFinal,
          ...(estadoAntes.config ? {} : { criado_por: actorUserId }),
          atualizado_por: actorUserId,
          updated_at: nowIso,
        },
        { onConflict: "organization_id" },
      );

    if (upsertErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, upsertErr.message);
    }

    limparCacheDoNumeroInterno();

    await audit({
      action: "agenda.aviso_whatsapp_configurado",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "config_aviso_de_agendamento",
      resourceId: ctx.organizationId,
      requestId: ctx.requestId,
      metadata: {
        usa_numero_do_aviso_de_caso: input.usa_numero_do_aviso_de_caso,
        destino_mascarado: telefoneFinal ? mascara(telefoneFinal) : null,
        canal: canalFinal,
        antes_ligado: Boolean(estadoAntes.config?.ligado),
        depois_ligado: input.ligado,
        confirmou_contato: input.confirma_contato,
      },
    });

    return lerEstadoDaTelaDoAvisoDeAgendamento(ctx.supabase, ctx.organizationId);
  },
};

const createTaskShape = {
  title: z.string().trim().min(1).max(255).describe("Título objetivo da tarefa."),
  description: z.string().max(5000).nullable().optional().describe("Detalhes opcionais da tarefa."),
  due_date: z
    .string()
    .trim()
    .regex(PRAZO_ACEITO_REGEX)
    .nullable()
    .optional()
    .describe("Prazo ISO-8601 ou YYYY-MM-DD."),
  priority: z.enum(PRIORIDADES_DA_TAREFA).default("medium").describe("Prioridade da tarefa."),
  assigned_to: z.string().uuid().nullable().optional().describe("Responsável pela tarefa."),
  lead_id: z.string().uuid().nullable().optional().describe("Negócio vinculado em crm_leads."),
  contact_id: z.string().uuid().nullable().optional().describe("Contato vinculado em contacts."),
  demanda_id: z.string().uuid().nullable().optional().describe("Demanda de atendimento vinculada."),
};

export const crmCreateTask: McpToolDefinition<typeof createTaskShape> = {
  name: "crm_create_task",
  description:
    "Cria uma tarefa em crm_tasks com título, descrição, prazo, prioridade, responsável e vínculo com negócio/contato.",
  inputSchema: createTaskShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);
    const prazo = resolverPrazoIso(undefined, input.due_date) ?? null;

    await validarVinculosDaTarefa(
      ctx,
      input.assigned_to,
      input.demanda_id,
      input.lead_id,
      input.contact_id,
    );

    const { data, error } = await ctx.supabase
      .from("crm_tasks")
      .insert({
        organization_id: ctx.organizationId,
        title: input.title,
        description: input.description ?? null,
        due_date: prazo,
        priority: input.priority,
        status: "pending",
        assigned_to: input.assigned_to ?? actorUserId,
        lead_id: input.lead_id ?? null,
        contact_id: input.contact_id ?? null,
        demanda_id: input.demanda_id ?? null,
        created_by: actorUserId,
      })
      .select(TASK_COLS)
      .single();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    const tarefa = data as unknown as Tarefa;

    await audit({
      action: "crm_task.created",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "crm_tasks",
      resourceId: tarefa.id,
      requestId: ctx.requestId,
      metadata: { due_date: tarefa.due_date, priority: tarefa.priority },
    });

    await registraAtividadeDaTarefa(portaDaAplicacao(), {
      organizationId: ctx.organizationId,
      tarefa,
      tipo: "task_created",
      actor: ctx.actor,
    });

    return { task: tarefa };
  },
};

const updateOrCompleteTaskShape = {
  task_id: z.string().uuid().describe("Identificador da tarefa em crm_tasks."),
  status: z
    .enum(["pending", "in_progress", "done", "completed", "cancelled"])
    .optional()
    .describe("Nova situação da tarefa (completed é aceito como alias para done)."),
  title: z.string().trim().min(1).max(255).optional(),
  description: z.string().max(5000).nullable().optional(),
  due_date: z.string().trim().regex(PRAZO_ACEITO_REGEX).nullable().optional(),
  priority: z.enum(PRIORIDADES_DA_TAREFA).optional(),
  assigned_to: z.string().uuid().nullable().optional(),
};

export const crmUpdateOrCompleteTask: McpToolDefinition<typeof updateOrCompleteTaskShape> = {
  name: "crm_update_or_complete_task",
  description:
    "Conclui, reabre, reagenda ou edita campos de uma tarefa existente em crm_tasks.",
  inputSchema: updateOrCompleteTaskShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);
    const prazo = resolverPrazoIso(undefined, input.due_date);
    const statusReal =
      input.status === "completed" ? "done" : input.status;

    if (input.assigned_to) {
      await validarVinculosDaTarefa(ctx, input.assigned_to);
    }

    const patch: Record<string, unknown> = {};
    if (statusReal !== undefined) patch.status = statusReal;
    if (input.title !== undefined) patch.title = input.title;
    if (input.description !== undefined) patch.description = input.description;
    if (prazo !== undefined) patch.due_date = prazo;
    if (input.priority !== undefined) patch.priority = input.priority;
    if (input.assigned_to !== undefined) patch.assigned_to = input.assigned_to;

    if (Object.keys(patch).length === 0) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe ao menos um campo (ex.: status, due_date, priority, assigned_to) para atualizar a tarefa.",
      );
    }

    const { data: antes, error: readErr } = await ctx.supabase
      .from("crm_tasks")
      .select("id, status")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.task_id)
      .maybeSingle();

    if (readErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, readErr.message);
    }
    if (!antes) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Tarefa não encontrada.");
    }

    const { data, error } = await ctx.supabase
      .from("crm_tasks")
      .update(patch)
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.task_id)
      .select(TASK_COLS)
      .single();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    const tarefa = data as unknown as Tarefa;
    const transicao =
      statusReal !== undefined ? { de: antes.status, para: tarefa.status } : {};

    await audit({
      action: "crm_task.updated",
      actorUserId,
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "crm_tasks",
      resourceId: tarefa.id,
      requestId: ctx.requestId,
      metadata: { campos: Object.keys(patch), ...transicao },
    });

    if (tarefa.status === "done" && antes.status !== "done") {
      await registraAtividadeDaTarefa(portaDaAplicacao(), {
        organizationId: ctx.organizationId,
        tarefa,
        tipo: "task_completed",
        actor: ctx.actor,
      });
    }

    return {
      task: tarefa,
      completed_at: tarefa.status === "done" ? tarefa.updated_at : null,
    };
  },
};

const deleteTaskShape = {
  task_id: z.string().uuid().describe("Identificador da tarefa a excluir."),
};

export const crmDeleteTask: McpToolDefinition<typeof deleteTaskShape> = {
  name: "crm_delete_task",
  description: "Exclui definitivamente uma tarefa de crm_tasks da organização.",
  inputSchema: deleteTaskShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { data, error } = await ctx.supabase
      .from("crm_tasks")
      .delete()
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.task_id)
      .select("id, title")
      .maybeSingle();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (!data) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Tarefa não encontrada.");
    }

    await audit({
      action: "crm_task.deleted",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "crm_tasks",
      resourceId: input.task_id,
      requestId: ctx.requestId,
      metadata: { title: data.title },
    });

    return { deleted: true, id: input.task_id, title: data.title };
  },
};

const applyTaskChecklistShape = {
  lead_id: z.string().uuid().nullable().optional().describe("Negócio ao qual vincular o roteiro."),
  contact_id: z.string().uuid().nullable().optional().describe("Contato ao qual vincular o roteiro."),
  assigned_to: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Responsável padrão das tarefas do roteiro (se não informado por item)."),
  start_at: instanteIsoFlexivelSchema
    .optional()
    .describe("Data-base ISO-8601 para calcular os prazos relativos (padrão: agora)."),
  items: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(255),
        description: z.string().max(5000).nullable().optional(),
        offset_days: z
          .number()
          .int()
          .min(0)
          .max(365)
          .default(0)
          .describe("Dias corridos após start_at para o vencimento desta etapa do roteiro."),
        priority: z.enum(PRIORIDADES_DA_TAREFA).default("medium"),
        assigned_to: z.string().uuid().nullable().optional(),
      }),
    )
    .min(1)
    .max(30)
    .describe("Sequência ordenada de tarefas do plano de implantação ou pós-venda."),
};

export const crmApplyTaskChecklist: McpToolDefinition<typeof applyTaskChecklistShape> = {
  name: "crm_apply_task_checklist",
  description:
    "Cria em lote uma sequência estruturada de tarefas (roteiro de implantação, onboarding ou pós-venda) vinculadas a um negócio e/ou contato em crm_tasks.",
  inputSchema: applyTaskChecklistShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);
    if (!input.lead_id && !input.contact_id) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe ao menos lead_id ou contact_id para aplicar o roteiro de tarefas.",
      );
    }

    await validarVinculosDaTarefa(
      ctx,
      input.assigned_to,
      null,
      input.lead_id,
      input.contact_id,
    );

    const idsResponsaveisItens = [
      ...new Set(
        input.items
          .map((item) => item.assigned_to)
          .filter((id): id is string => typeof id === "string"),
      ),
    ];
    for (const respId of idsResponsaveisItens) {
      await validarVinculosDaTarefa(ctx, respId);
    }

    const baseMs = input.start_at ? new Date(input.start_at).getTime() : Date.now();
    const linhas = input.items.map((item) => ({
      organization_id: ctx.organizationId,
      title: item.title,
      description: item.description ?? null,
      due_date: new Date(baseMs + item.offset_days * 86_400_000).toISOString(),
      priority: item.priority,
      status: "pending" as const,
      assigned_to:
        item.assigned_to !== undefined ? item.assigned_to : (input.assigned_to ?? actorUserId),
      lead_id: input.lead_id ?? null,
      contact_id: input.contact_id ?? null,
      created_by: actorUserId,
    }));

    const { data, error } = await ctx.supabase
      .from("crm_tasks")
      .insert(linhas)
      .select(TASK_COLS);

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    const criadas = (data ?? []) as unknown as Tarefa[];
    for (const tarefa of criadas) {
      await audit({
        action: "crm_task.created",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "crm_tasks",
        resourceId: tarefa.id,
        requestId: ctx.requestId,
        metadata: { due_date: tarefa.due_date, priority: tarefa.priority, checklist: true },
      });

      await registraAtividadeDaTarefa(portaDaAplicacao(), {
        organizationId: ctx.organizationId,
        tarefa,
        tipo: "task_created",
        actor: ctx.actor,
      });
    }

    return {
      created_count: criadas.length,
      tasks: criadas,
    };
  },
};

export const TOOLS_HANDLER_MAESTRO_AGENDA_TAREFAS = [
  crmListAgendaExceptions,
  crmListTasks,
  crmManageEventTypes,
  crmManageAgendaExceptions,
  crmConfigureAgendaAlerts,
  crmCreateTask,
  crmUpdateOrCompleteTask,
  crmDeleteTask,
  crmApplyTaskChecklist,
];
