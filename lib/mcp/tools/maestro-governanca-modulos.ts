/**
 * Maestro — Governança Operacional, Equipe, Canais e Módulos Declarados (11 capacidades).
 *
 * Regras inegociáveis cumpridas neste módulo:
 * 1. Todas as tools de leitura (`category: "read"`) estão declaradas no topo,
 *    sem qualquer chamada de escrita em seus blocos.
 * 2. Toda consulta e mutação de empresa filtra explicitamente `organization_id`
 *    a partir de `ctx.organizationId`.
 * 3. Nenhuma coluna criptografada (`*_encrypted`, `*_iv`, `*_tag`) nem identificador
 *    específico de provedor de mensageria é lido ou devolvido.
 * 4. Em módulos declarados (`m_<pub>_<mod>_<obj>`), o nome da tabela passa por
 *    regex estrita `/^m_[a-z0-9_]+$/`, verificação de manifesto instalado e
 *    injeção forçada de `organization_id = ctx.organizationId`.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { versionPayloadFrom } from "@/lib/ai/agents/duplicate";
import { pontosConfiguraveis } from "@/lib/ai/pontos/registro";
import { PONTOS_DO_AGENTE_PUBLICADO } from "@/lib/ai/pontos/resolver";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { issueInvite } from "@/lib/auth/issue-invite";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import {
  MENSAGEM_CAMPO_DE_DATA_DO_CONTATO,
  campoDoGatilhoDeDataEhDoContato,
} from "@/lib/automation/campo-do-gatilho-de-data";
import {
  MODULOS_OPCIONAIS,
  MODULOS_OPCIONAIS_POR_FLAG,
  esquecerMemoDosModulos,
  gravarModulo,
  moduloLigado,
  type ModuloOpcional,
} from "@/lib/instalacao/modulos";
import { FORA_DO_OPERADOR_CLIENT_SAFE } from "@/lib/maestro/specialists";
import { nomeDaTabela } from "@/lib/modulos/dados/nome";
import type { CapacidadeDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAutomationRuleSchema, ROLES } from "@/lib/schemas";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptRuleActionSecrets } from "@/lib/webhooks/secrets";
import { VALID_TOOL_IDS, catalogEntry } from "./catalogo";
import { IDS_DO_HARNESS } from "./ferramentas-do-harness";
import { crmListPrivacyRequests } from "./privacidade";
import { TETO_TOOLS_POR_AGENTE } from "./selecao-por-pacote";
import type { McpContext, McpToolDefinition } from "../types";

const REGEX_TABELA_MODULO_DECLARADO = /^m_[a-z0-9_]+$/;
const REGEX_COLUNA_SEGURA = /^[a-z][a-z0-9_]*$/;

const CHANNEL_SESSION_SAFE_COLS =
  "id, display_name, phone_number, provider, engine, status, status_reason, daily_message_limit, is_warmup_complete, warmup_started_at, warmup_completed_at, consecutive_health_fails, last_health_check_at, last_status_change_at, archived_at, created_at, updated_at";

const CHANNEL_HEALTH_COLS =
  "id, channel_session_id, status, escalated_status, health_hold_active, health_hold_reason, health_held_at, health_released_at, status_changed_at, updated_at";

const CHANNEL_SCHEDULE_COLS =
  "id, channel_session_id, starts_at, ends_at, status, paused_channel_ids, created_by, created_at, updated_at";

function atorUsuarioId(ctx: McpContext): string | null {
  return ctx.actor?.type === "user" ? ctx.actor.id : null;
}

function atorTokenId(ctx: McpContext): string | undefined {
  return ctx.apiTokenId || undefined;
}

async function listarTabelasDeclaradasInstaladas(
  ctx: McpContext,
): Promise<
  Array<{
    tabela: string;
    publisher: string;
    modulo: string;
    objeto: string;
    rotulo: Record<string, string>;
    campos: Array<{ slug: string; tipo: string; obrigatorio?: boolean }>;
  }>
> {
  const { data, error } = await ctx.supabase
    .from("extension_installations")
    .select(
      "id, publisher, name, extension_artifacts!extension_installations_artifact_id_fkey!inner(manifest)",
    )
    .is("removed_at", null);

  if (error || !data) return [];

  const resultado: Array<{
    tabela: string;
    publisher: string;
    modulo: string;
    objeto: string;
    rotulo: Record<string, string>;
    campos: Array<{ slug: string; tipo: string; obrigatorio?: boolean }>;
  }> = [];

  for (const row of data as unknown as Array<{
    publisher: string;
    name: string;
    extension_artifacts: { manifest: unknown } | Array<{ manifest: unknown }> | null;
  }>) {
    const art = Array.isArray(row.extension_artifacts)
      ? row.extension_artifacts[0]
      : row.extension_artifacts;
    const manifest =
      art?.manifest && typeof art.manifest === "object"
        ? (art.manifest as Record<string, unknown>)
        : null;
    if (!manifest || manifest.profile !== "data") continue;

    const blocoDados = manifest.data as { mode?: string; objetos?: unknown[] } | undefined;
    if (blocoDados?.mode !== "declarado" || !Array.isArray(blocoDados.objetos)) continue;

    for (const obj of blocoDados.objetos) {
      if (!obj || typeof obj !== "object") continue;
      const o = obj as Record<string, unknown>;
      const slugObj = typeof o.slug === "string" ? o.slug : "";
      if (!slugObj) continue;
      const tabela = nomeDaTabela(row.publisher, row.name, slugObj);
      if (!REGEX_TABELA_MODULO_DECLARADO.test(tabela)) continue;
      resultado.push({
        tabela,
        publisher: row.publisher,
        modulo: row.name,
        objeto: slugObj,
        rotulo: (o.rotulo as Record<string, string>) ?? {},
        campos: (o.campos as Array<{ slug: string; tipo: string; obrigatorio?: boolean }>) ?? [],
      });
    }
  }

  return resultado;
}

// ===========================================================================
// LEITURAS (`category: "read"`) — NENHUMA MUTAÇÃO ABAIXO ATÉ A SEÇÃO DE ESCRITA
// ===========================================================================

// ---------------------------------------------------------------------------
// 1. crm_list_and_manage_channels_status (read)
// ---------------------------------------------------------------------------

const listChannelsStatusShape = {
  incluir_arquivados: z.boolean().optional().default(false),
  status_agendamento: z.enum(["scheduled", "running", "done", "cancelled", "todos"]).optional().default("todos"),
};

export const crmListAndManageChannelsStatus: McpToolDefinition<typeof listChannelsStatusShape> = {
  name: "crm_list_and_manage_channels_status",
  description:
    "Consulta a saúde operacional, status de conexão, estágio de aquecimento e janelas de pausa programadas dos canais conectados da organização (`channel_sessions`, `channel_session_health` e `channel_schedules`), sem expor credenciais criptografadas.",
  inputSchema: listChannelsStatusShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let sessoesQuery = ctx.supabase
      .from("channel_sessions")
      .select(CHANNEL_SESSION_SAFE_COLS)
      .eq("organization_id", ctx.organizationId)
      .order("created_at", { ascending: false });

    if (!input.incluir_arquivados) {
      sessoesQuery = sessoesQuery.is("archived_at", null);
    }

    let agendasQuery = ctx.supabase
      .from("channel_schedules")
      .select(CHANNEL_SCHEDULE_COLS)
      .eq("organization_id", ctx.organizationId)
      .order("starts_at", { ascending: false })
      .limit(50);

    if (input.status_agendamento !== "todos") {
      agendasQuery = agendasQuery.eq("status", input.status_agendamento);
    }

    const [sessoesRes, saudeRes, agendasRes] = await Promise.all([
      sessoesQuery,
      ctx.supabase
        .from("channel_session_health")
        .select(CHANNEL_HEALTH_COLS)
        .eq("organization_id", ctx.organizationId),
      agendasQuery,
    ]);

    if (sessoesRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, sessoesRes.error.message);
    }
    if (saudeRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, saudeRes.error.message);
    }
    if (agendasRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, agendasRes.error.message);
    }

    const saudePorCanal = new Map<string, Record<string, unknown>>();
    for (const h of (saudeRes.data ?? []) as Array<
      Record<string, unknown> & { channel_session_id: string }
    >) {
      saudePorCanal.set(h.channel_session_id, h);
    }

    const canais = ((sessoesRes.data ?? []) as Array<Record<string, unknown> & { id: string }>).map(
      (canal) => ({
        ...canal,
        saude: saudePorCanal.get(canal.id) ?? null,
      }),
    );

    return {
      canais,
      pausas_programadas: agendasRes.data ?? [],
    };
  },
};

// ---------------------------------------------------------------------------
// 2. crm_describe_declared_modules (read)
// ---------------------------------------------------------------------------

const describeDeclaredModulesShape = {
  apenas_habilitados_na_empresa: z.boolean().optional().default(false),
};

export const crmDescribeDeclaredModules: McpToolDefinition<typeof describeDeclaredModulesShape> = {
  name: "crm_describe_declared_modules",
  description:
    "Consulta os módulos instalados na instância (`modulos_instalados`), as extensões vinculadas à organização (`organization_extensions` + `extension_artifacts`) e os esquemas de objetos de dados declarados (`m_<pub>_<mod>_<obj>`).",
  inputSchema: describeDeclaredModulesShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let orgExtQuery = ctx.supabase
      .from("organization_extensions")
      .select(
        "installation_id, enabled, configuration, revision, deactivated_by_removal_at, updated_at",
      )
      .eq("organization_id", ctx.organizationId);

    if (input.apenas_habilitados_na_empresa) {
      orgExtQuery = orgExtQuery.eq("enabled", true);
    }

    const [modulosRes, orgExtRes, instalacoesRes, tabelasDeclaradas] = await Promise.all([
      ctx.supabase
        .from("modulos_instalados")
        .select("modulo, estado, instalado_em, reaplicado_em, motivo_suspensao")
        .order("modulo", { ascending: true }),
      orgExtQuery,
      ctx.supabase
        .from("extension_installations")
        .select(
          "id, catalog_id, publisher, name, version, revision, installed_at, removed_at, extension_artifacts!extension_installations_artifact_id_fkey(id, sha256, manifest, created_at)",
        )
        .is("removed_at", null),
      listarTabelasDeclaradasInstaladas(ctx),
    ]);

    if (modulosRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, modulosRes.error.message);
    }
    if (orgExtRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, orgExtRes.error.message);
    }
    if (instalacoesRes.error) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        instalacoesRes.error.message,
      );
    }

    const instalacoesMap = new Map<string, Record<string, unknown>>();
    for (const inst of (instalacoesRes.data ?? []) as unknown as Array<{
      id: string;
      catalog_id: string | null;
      publisher: string;
      name: string;
      version: string;
      revision: number;
      installed_at: string;
      removed_at: string | null;
      extension_artifacts:
        | { id: string; sha256: string; manifest: unknown; created_at: string }
        | Array<{ id: string; sha256: string; manifest: unknown; created_at: string }>
        | null;
    }>) {
      const art = Array.isArray(inst.extension_artifacts)
        ? (inst.extension_artifacts[0] ?? null)
        : inst.extension_artifacts;
      const manifestObj =
        art?.manifest && typeof art.manifest === "object" && !Array.isArray(art.manifest)
          ? (art.manifest as Record<string, unknown>)
          : null;
      const profile = typeof manifestObj?.profile === "string" ? manifestObj.profile : null;
      const title = typeof manifestObj?.title === "string" ? manifestObj.title : null;

      instalacoesMap.set(inst.id, {
        id: inst.id,
        catalog_id: inst.catalog_id,
        publisher: inst.publisher,
        name: inst.name,
        version: inst.version,
        revision: inst.revision,
        state: inst.removed_at ? "removed" : "installed",
        profile,
        title,
        installed_at: inst.installed_at,
        removed_at: inst.removed_at,
        artifact: art
          ? {
              id: art.id,
              sha256: art.sha256,
              profile,
              manifest: manifestObj,
              created_at: art.created_at,
            }
          : null,
      });
    }

    const extensoesEmpresa = (
      (orgExtRes.data ?? []) as Array<Record<string, unknown> & { installation_id: string }>
    ).map((ext) => ({
      ...ext,
      instalacao: instalacoesMap.get(ext.installation_id) ?? null,
    }));

    return {
      modulos_da_instalacao: modulosRes.data ?? [],
      extensoes_da_organizacao: extensoesEmpresa,
      objetos_de_dados_declarados: tabelasDeclaradas,
    };
  },
};

// ---------------------------------------------------------------------------
// 3. crm_get_executive_metrics (read)
// ---------------------------------------------------------------------------

const TRINTA_DIAS_MS = 30 * 24 * 60 * 60 * 1000;

const getExecutiveMetricsShape = {
  from: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe("Início do período em ISO-8601 com fuso (padrão: últimos 30 dias)."),
  to: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe("Fim do período em ISO-8601 com fuso (padrão: agora)."),
};

export const crmGetExecutiveMetrics: McpToolDefinition<typeof getExecutiveMetricsShape> = {
  name: "crm_get_executive_metrics",
  description:
    "Retorna o painel executivo completo da organização no período: novos contatos, negócios criados, ganhos, perdidos, receita ganha única e recorrente mensal em centavos, conversas abertas, agendamentos no período e tarefas pendentes.",
  inputSchema: getExecutiveMetricsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const fim = input.to ? new Date(input.to) : new Date();
    const inicio = input.from
      ? new Date(input.from)
      : new Date(fim.getTime() - TRINTA_DIAS_MS);

    if (inicio.getTime() >= fim.getTime()) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Janela inválida: 'from' deve ser anterior a 'to'.",
      );
    }

    const deIso = inicio.toISOString();
    const ateIso = fim.toISOString();

    const [
      novosContatosRes,
      negociosCriadosRes,
      conversasAbertasRes,
      agendamentosRes,
      tarefasPendentesRes,
    ] = await Promise.all([
      ctx.supabase
        .from("contacts")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", ctx.organizationId)
        .is("anonymized_at", null)
        .gte("created_at", deIso)
        .lte("created_at", ateIso),
      ctx.supabase
        .from("crm_leads")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", ctx.organizationId)
        .gte("created_at", deIso)
        .lte("created_at", ateIso),
      ctx.supabase
        .from("conversations")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", ctx.organizationId)
        .in("status", ["open", "pending"]),
      ctx.supabase
        .from("calendar_appointments")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", ctx.organizationId)
        .is("cancelled_at", null)
        .gte("starts_at", deIso)
        .lte("starts_at", ateIso),
      ctx.supabase
        .from("crm_tasks")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", ctx.organizationId)
        .not("status", "in", "(done,completed,cancelled)"),
    ]);

    for (const r of [
      novosContatosRes,
      negociosCriadosRes,
      conversasAbertasRes,
      agendamentosRes,
      tarefasPendentesRes,
    ]) {
      if (r.error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, r.error.message);
      }
    }

    let negociosGanhos = 0;
    let negociosPerdidos = 0;
    let receitaGanhaUnicaCents = 0;
    let receitaRecorrenteMensalCents = 0;

    const TAMANHO_PAGINA = 1000;
    for (let pag = 0; pag < 10; pag++) {
      const de = pag * TAMANHO_PAGINA;
      const ate = de + TAMANHO_PAGINA - 1;
      const { data: fechados, error: fErr } = await ctx.supabase
        .from("crm_leads")
        .select("id, status, value_cents, recurring_value_cents, recurring_period")
        .eq("organization_id", ctx.organizationId)
        .in("status", ["won", "lost"])
        .gte("closed_at", deIso)
        .lte("closed_at", ateIso)
        .order("closed_at", { ascending: true })
        .order("id", { ascending: true })
        .range(de, ate);

      if (fErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, fErr.message);
      }

      const linhas = (fechados ?? []) as Array<{
        status: string;
        value_cents: number | null;
        recurring_value_cents: number | null;
        recurring_period: string | null;
      }>;

      for (const l of linhas) {
        if (l.status === "won") {
          negociosGanhos += 1;
          receitaGanhaUnicaCents += Number(l.value_cents ?? 0);
          if (l.recurring_period === "monthly") {
            receitaRecorrenteMensalCents += Number(l.recurring_value_cents ?? 0);
          }
        } else if (l.status === "lost") {
          negociosPerdidos += 1;
        }
      }

      if (linhas.length < TAMANHO_PAGINA) break;
    }

    return {
      periodo: { inicio: deIso, fim: ateIso },
      novos_contatos: novosContatosRes.count ?? 0,
      negocios_criados: negociosCriadosRes.count ?? 0,
      negocios_ganhos: negociosGanhos,
      negocios_perdidos: negociosPerdidos,
      receita_ganha_cents: receitaGanhaUnicaCents,
      receita_recorrente_mensal_cents: receitaRecorrenteMensalCents,
      conversas_abertas: conversasAbertasRes.count ?? 0,
      agendamentos_no_periodo: agendamentosRes.count ?? 0,
      tarefas_pendentes: tarefasPendentesRes.count ?? 0,
    };
  },
};

// ---------------------------------------------------------------------------
// 4. crm_query_audit_and_lgpd (read)
// ---------------------------------------------------------------------------

const queryAuditAndLgpdShape = {
  action_filtro: z.string().trim().min(1).max(120).optional(),
  resource_type_filtro: z.string().trim().min(1).max(80).optional(),
  lgpd_status_filtro: z.string().trim().min(1).max(40).optional(),
  limite_auditoria: z.number().int().min(1).max(100).optional().default(30),
  limite_lgpd: z.number().int().min(1).max(100).optional().default(30),
};

export const crmQueryAuditAndLgpd: McpToolDefinition<typeof queryAuditAndLgpdShape> = {
  name: "crm_query_audit_and_lgpd",
  description:
    "Consulta a trilha de auditoria (`api_audit_log`) e as solicitações de privacidade (`lgpd_requests`) da organização.",
  inputSchema: queryAuditAndLgpdShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let auditQuery = ctx.supabase
      .from("api_audit_log")
      .select(
        "id, action, actor_user_id, actor_api_token_id, acting_as_platform_admin, resource_type, resource_id, metadata, request_id, created_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("created_at", { ascending: false })
      .limit(input.limite_auditoria);

    if (input.action_filtro) {
      auditQuery = auditQuery.eq("action", input.action_filtro);
    }
    if (input.resource_type_filtro) {
      auditQuery = auditQuery.eq("resource_type", input.resource_type_filtro);
    }

    const [auditRes, privacidadeRes] = await Promise.all([
      auditQuery,
      crmListPrivacyRequests.handler({ limite: input.limite_lgpd }, ctx),
    ]);

    if (auditRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, auditRes.error.message);
    }

    const listaLgpdRaw =
      privacidadeRes &&
      typeof privacidadeRes === "object" &&
      "pedidos" in privacidadeRes &&
      Array.isArray((privacidadeRes as { pedidos?: unknown }).pedidos)
        ? ((privacidadeRes as { pedidos: Array<Record<string, unknown>> }).pedidos ?? [])
        : [];

    const pedidosLgpd = input.lgpd_status_filtro
      ? listaLgpdRaw.filter((p) => p.status === input.lgpd_status_filtro)
      : listaLgpdRaw;

    return {
      auditoria: auditRes.data ?? [],
      pedidos_lgpd: pedidosLgpd,
    };
  },
};

// ===========================================================================
// ESCRITAS (`category: "write"`)
// ===========================================================================

// ---------------------------------------------------------------------------
// 5. crm_create_or_update_automation_rule (write, role manager)
// ---------------------------------------------------------------------------

const RULE_PUBLIC_COLS =
  "id, organization_id, name, trigger_event, trigger_config, conditions, is_active, run_count, last_run_at, last_change_actor_kind, last_change_at, created_at, updated_at";

const createOrUpdateAutomationRuleShape = {
  rule_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da regra existente para atualizar. Omita para criar uma nova regra."),
  name: z.string().trim().min(1).max(120).optional(),
  trigger_event: z.string().trim().min(1).max(80).optional(),
  trigger_config: z.record(z.string(), z.unknown()).optional(),
  conditions: z.array(z.record(z.string(), z.unknown())).optional(),
  actions: z.array(z.record(z.string(), z.unknown())).optional(),
  is_active: z.boolean().optional(),
};

export const crmCreateOrUpdateAutomationRule: McpToolDefinition<
  typeof createOrUpdateAutomationRuleShape
> = {
  name: "crm_create_or_update_automation_rule",
  description:
    "Cria ou atualiza uma regra de automação em `automation_rules` (`trigger_event`, `trigger_config`, `conditions`, `actions`, `is_active`), cifrando eventuais segredos de destino externo.",
  inputSchema: createOrUpdateAutomationRuleShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();
    const actorKind = ctx.actor.type === "user" ? "user" : "ai";

    if (!input.rule_id) {
      const validado = createAutomationRuleSchema.safeParse({
        name: input.name,
        trigger_event: input.trigger_event,
        trigger_config: input.trigger_config,
        conditions: input.conditions ?? [],
        actions: input.actions,
      });

      if (!validado.success) {
        throw new ApiError(
          422,
          "validation_failed",
          validado.error.flatten() as unknown as Record<string, unknown>,
          ctx.requestId,
          "Dados inválidos para criação de regra de automação.",
        );
      }

      const safeActions = await encryptRuleActionSecrets(ctx.supabase, validado.data.actions);
      if (safeActions === null) {
        throw new ApiError(
          422,
          "encryption_unavailable",
          undefined,
          ctx.requestId,
          "Chave de cifra da instalação indisponível para guardar segredo de ação externa.",
        );
      }

      const fonteId = validado.data.trigger_config?.webhook_source_id;
      if (typeof fonteId === "string") {
        const { data: fonte } = await ctx.supabase
          .from("webhook_sources")
          .select("id")
          .eq("id", fonteId)
          .eq("organization_id", ctx.organizationId)
          .maybeSingle();
        if (!fonte) {
          throw new ApiError(
            422,
            "validation_failed",
            undefined,
            ctx.requestId,
            "A fonte de entrada informada não pertence a esta organização.",
          );
        }
      }

      const campoData = await campoDoGatilhoDeDataEhDoContato(
        ctx.supabase,
        ctx.organizationId,
        validado.data.trigger_event,
        validado.data.trigger_config,
      );
      if ("erro" in campoData) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, campoData.erro);
      }
      if (campoData.doContato) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          MENSAGEM_CAMPO_DE_DATA_DO_CONTATO,
        );
      }

      const { data: criada, error: insErr } = await ctx.supabase
        .from("automation_rules")
        .insert({
          organization_id: ctx.organizationId,
          created_by_user_id: userId,
          name: validado.data.name,
          trigger_event: validado.data.trigger_event,
          trigger_config: validado.data.trigger_config ?? {},
          conditions: validado.data.conditions,
          actions: safeActions,
          is_active: input.is_active ?? false,
          last_change_actor_kind: actorKind,
          last_change_at: agoraIso,
        })
        .select(RULE_PUBLIC_COLS)
        .single();

      if (insErr || !criada) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao criar regra de automação: ${insErr?.message ?? "erro desconhecido"}`,
        );
      }

      void audit({
        action: "automation.rule_created",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "automation_rule",
        resourceId: (criada as { id: string }).id,
        requestId: ctx.requestId,
        metadata: { name: validado.data.name, trigger_event: validado.data.trigger_event },
      });

      return { acao: "criada", regra: criada };
    }

    const { data: existente, error: fErr } = await ctx.supabase
      .from("automation_rules")
      .select("id, name, trigger_event, trigger_config, conditions, actions, is_active")
      .eq("id", input.rule_id)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();

    if (fErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, fErr.message);
    }
    if (!existente) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Regra de automação não encontrada nesta organização.",
      );
    }

    const patch: Record<string, unknown> = {
      updated_at: agoraIso,
      last_change_actor_kind: actorKind,
      last_change_at: agoraIso,
    };

    const mudouDefinicao =
      input.name !== undefined ||
      input.trigger_event !== undefined ||
      input.trigger_config !== undefined ||
      input.conditions !== undefined ||
      input.actions !== undefined;

    if (mudouDefinicao) {
      const validado = createAutomationRuleSchema.safeParse({
        name: input.name ?? existente.name,
        trigger_event: input.trigger_event ?? existente.trigger_event,
        trigger_config: input.trigger_config ?? existente.trigger_config ?? {},
        conditions: input.conditions ?? existente.conditions ?? [],
        actions: input.actions ?? existente.actions,
      });

      if (!validado.success) {
        throw new ApiError(
          422,
          "validation_failed",
          validado.error.flatten() as unknown as Record<string, unknown>,
          ctx.requestId,
          "Dados inválidos para atualização da regra de automação.",
        );
      }

      patch.name = validado.data.name;
      patch.trigger_event = validado.data.trigger_event;
      patch.trigger_config = validado.data.trigger_config ?? {};
      patch.conditions = validado.data.conditions;

      if (input.actions !== undefined) {
        const safeActions = await encryptRuleActionSecrets(ctx.supabase, validado.data.actions);
        if (safeActions === null) {
          throw new ApiError(
            422,
            "encryption_unavailable",
            undefined,
            ctx.requestId,
            "Chave de cifra da instalação indisponível para guardar segredo de ação externa.",
          );
        }
        patch.actions = safeActions;
      }
    }

    if (input.is_active !== undefined) {
      patch.is_active = input.is_active;
    }

    const { data: atualizada, error: uErr } = await ctx.supabase
      .from("automation_rules")
      .update(patch)
      .eq("id", input.rule_id)
      .eq("organization_id", ctx.organizationId)
      .select(RULE_PUBLIC_COLS)
      .single();

    if (uErr || !atualizada) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        `Falha ao atualizar regra de automação: ${uErr?.message ?? "erro desconhecido"}`,
      );
    }

    void audit({
      action: "automation.rule_updated",
      actorUserId: userId,
      actorApiTokenId: tokenId,
      organizationId: ctx.organizationId,
      resourceType: "automation_rule",
      resourceId: input.rule_id,
      requestId: ctx.requestId,
      metadata: { campos: Object.keys(patch) },
    });

    return { acao: "atualizada", regra: atualizada };
  },
};

// ---------------------------------------------------------------------------
// 6. crm_delete_automation_rule (write, role manager)
// ---------------------------------------------------------------------------

const deleteAutomationRuleShape = {
  rule_id: z.string().uuid(),
};

export const crmDeleteAutomationRule: McpToolDefinition<typeof deleteAutomationRuleShape> = {
  name: "crm_delete_automation_rule",
  description: "Remove definitivamente uma regra de automação em `automation_rules` da organização.",
  inputSchema: deleteAutomationRuleShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { data: removida, error } = await ctx.supabase
      .from("automation_rules")
      .delete()
      .eq("id", input.rule_id)
      .eq("organization_id", ctx.organizationId)
      .select("id, name, trigger_event")
      .maybeSingle();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (!removida) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Regra de automação não encontrada nesta organização.",
      );
    }

    void audit({
      action: "automation.rule_deleted",
      actorUserId: atorUsuarioId(ctx),
      actorApiTokenId: atorTokenId(ctx),
      organizationId: ctx.organizationId,
      resourceType: "automation_rule",
      resourceId: input.rule_id,
      requestId: ctx.requestId,
      metadata: { name: removida.name, trigger_event: removida.trigger_event },
    });

    return { removida: true, id: input.rule_id };
  },
};

// ---------------------------------------------------------------------------
// 7. crm_manage_team_and_invites (write, role admin)
// ---------------------------------------------------------------------------

const manageTeamAndInvitesShape = {
  operacao: z.enum([
    "convidar",
    "revogar_convite",
    "alterar_papel",
    "revogar_membro",
    "reativar_membro",
    "atualizar_disponibilidade",
  ]),
  email: z.string().email().optional().describe("Obrigatório em 'convidar'."),
  role: z.enum(ROLES).optional().describe("Obrigatório em 'convidar' e 'alterar_papel'."),
  invite_id: z.string().uuid().optional().describe("Obrigatório em 'revogar_convite'."),
  user_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "Obrigatório em 'alterar_papel', 'revogar_membro', 'reativar_membro' e 'atualizar_disponibilidade'.",
    ),
  is_available: z.boolean().optional(),
  capacity: z.number().int().min(1).max(100).optional(),
};

export const crmManageTeamAndInvites: McpToolDefinition<typeof manageTeamAndInvitesShape> = {
  name: "crm_manage_team_and_invites",
  description:
    "Cria ou revoga convites em `team_invites` e gerencia cargo, acesso e disponibilidade de membros em `user_organizations` e `attendant_availability`.",
  inputSchema: manageTeamAndInvitesShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();

    if (input.operacao === "convidar") {
      if (!input.email || !input.role) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe 'email' e 'role' para criar um convite.",
        );
      }

      const emailNorm = input.email.trim().toLowerCase();
      const { data: org } = await ctx.supabase
        .from("organizations")
        .select("display_name")
        .eq("id", ctx.organizationId)
        .maybeSingle();

      let inviterId = userId;
      if (!inviterId) {
        const { data: primeiroAdmin } = await ctx.supabase
          .from("user_organizations")
          .select("user_id")
          .eq("organization_id", ctx.organizationId)
          .eq("role", "admin")
          .is("revoked_at", null)
          .limit(1)
          .maybeSingle();
        inviterId = primeiroAdmin?.user_id ?? null;
      }

      if (!inviterId) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Não foi encontrado administrador ativo na organização para assinar o convite.",
        );
      }

      const emitido = await issueInvite({
        email: emailNorm,
        role: input.role,
        organizationId: ctx.organizationId,
        orgName: org?.display_name ?? "Equipe",
        inviterId,
        inviterName: "Administração",
        requestId: ctx.requestId,
      });

      const { data: linhaConvite, error: invErr } = await ctx.supabase
        .from("team_invites")
        .insert({
          id: emitido.invite_id,
          organization_id: ctx.organizationId,
          email: emailNorm,
          role: input.role,
          expires_at: emitido.expires_at,
          invited_by: inviterId,
          inviter_name: "Administração",
          last_sent_at: agoraIso,
        })
        .select("id, email, role, expires_at, created_at")
        .single();

      if (invErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, invErr.message);
      }

      return {
        acao: "convite_emitido",
        convite: linhaConvite,
        email_dispatched: emitido.email_dispatched,
        accept_url: emitido.accept_url,
      };
    }

    if (input.operacao === "revogar_convite") {
      if (!input.invite_id) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "invite_id" },
          ctx.requestId,
          "Informe 'invite_id' para revogar o convite.",
        );
      }

      const { data: revogado, error } = await ctx.supabase
        .from("team_invites")
        .update({ revoked_at: agoraIso, revoked_by: userId, updated_at: agoraIso })
        .eq("id", input.invite_id)
        .eq("organization_id", ctx.organizationId)
        .is("accepted_at", null)
        .select("id, email, role, revoked_at")
        .maybeSingle();

      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }
      if (!revogado) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Convite pendente não encontrado nesta organização.",
        );
      }

      void audit({
        action: "member.invite_revoked",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "team_invite",
        resourceId: input.invite_id,
        requestId: ctx.requestId,
        metadata: { role: revogado.role },
      });

      return { acao: "convite_revogado", convite: revogado };
    }

    if (!input.user_id) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "user_id" },
        ctx.requestId,
        "Informe 'user_id' do integrante da equipe.",
      );
    }

    const { data: membro, error: mErr } = await ctx.supabase
      .from("user_organizations")
      .select("id, user_id, role, revoked_at")
      .eq("organization_id", ctx.organizationId)
      .eq("user_id", input.user_id)
      .maybeSingle();

    if (mErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, mErr.message);
    }
    if (!membro) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Integrante não encontrado nesta organização.",
      );
    }

    if (
      (input.operacao === "revogar_membro" ||
        (input.operacao === "alterar_papel" && input.role !== "admin")) &&
      membro.role === "admin" &&
      !membro.revoked_at
    ) {
      const { count: adminsAtivos } = await ctx.supabase
        .from("user_organizations")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", ctx.organizationId)
        .eq("role", "admin")
        .is("revoked_at", null);

      if ((adminsAtivos ?? 0) <= 1) {
        throw new ApiError(
          409,
          "last_admin",
          undefined,
          ctx.requestId,
          "Não é permitido remover ou rebaixar o único administrador ativo da organização.",
        );
      }
    }

    if (input.operacao === "alterar_papel") {
      if (!input.role) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "role" },
          ctx.requestId,
          "Informe o novo 'role' para alterar o papel do membro.",
        );
      }

      // O papel em cache pertence ao alvo, inclusive quando o ator é um token.
      let gravacao;
      invalidarUsuario(input.user_id);
      try {
        gravacao = await ctx.supabase
          .from("user_organizations")
          .update({ role: input.role, updated_at: agoraIso })
          .eq("organization_id", ctx.organizationId)
          .eq("user_id", input.user_id)
          .select("user_id, role, revoked_at, updated_at")
          .single();
      } finally {
        invalidarUsuario(input.user_id);
      }
      const { data: atualizado, error: uErr } = gravacao;

      if (uErr || !atualizado) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          uErr?.message ?? "Falha ao alterar papel.",
        );
      }

      void audit({
        action: "member.role_changed",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "membership",
        resourceId: membro.id,
        requestId: ctx.requestId,
        metadata: { target_user_id: input.user_id, previous_role: membro.role, new_role: input.role },
      });

      return { acao: "papel_alterado", membro: atualizado };
    }

    if (input.operacao === "revogar_membro" || input.operacao === "reativar_membro") {
      const revogar = input.operacao === "revogar_membro";
      // Encerra também a leitura iniciada enquanto se gravava o acesso.
      let gravacao;
      invalidarUsuario(input.user_id);
      try {
        gravacao = await ctx.supabase
          .from("user_organizations")
          .update({ revoked_at: revogar ? agoraIso : null, updated_at: agoraIso })
          .eq("organization_id", ctx.organizationId)
          .eq("user_id", input.user_id)
          .select("user_id, role, revoked_at, updated_at")
          .single();
      } finally {
        invalidarUsuario(input.user_id);
      }
      const { data: atualizado, error: uErr } = gravacao;

      if (uErr || !atualizado) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          uErr?.message ?? "Falha ao atualizar acesso do membro.",
        );
      }

      void audit({
        action: revogar ? "member.revoked" : "member.reactivated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "membership",
        resourceId: membro.id,
        requestId: ctx.requestId,
        metadata: { target_user_id: input.user_id },
      });

      return { acao: revogar ? "membro_revogado" : "membro_reativado", membro: atualizado };
    }

    if (membro.revoked_at) {
      throw new ApiError(
        409,
        "state_conflict",
        undefined,
        ctx.requestId,
        "Não é possível alterar disponibilidade de um membro com acesso revogado.",
      );
    }

    const patchDisp: Record<string, unknown> = {
      organization_id: ctx.organizationId,
      user_id: input.user_id,
      updated_at: agoraIso,
    };
    if (input.is_available !== undefined) patchDisp.is_available = input.is_available;
    if (input.capacity !== undefined) patchDisp.capacity = input.capacity;

    const { data: disp, error: dErr } = await ctx.supabase
      .from("attendant_availability")
      .upsert(patchDisp, { onConflict: "organization_id,user_id" })
      .select("user_id, is_available, capacity, schedule, updated_at")
      .single();

    if (dErr || !disp) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        dErr?.message ?? "Falha ao atualizar disponibilidade.",
      );
    }

    void audit({
      action: "attendant.availability_changed",
      actorUserId: userId,
      actorApiTokenId: tokenId,
      organizationId: ctx.organizationId,
      resourceType: "attendant_availability",
      resourceId: input.user_id,
      requestId: ctx.requestId,
      metadata: {
        target_user_id: input.user_id,
        is_available: input.is_available ?? null,
        capacity: input.capacity ?? null,
      },
    });

    return { acao: "disponibilidade_atualizada", disponibilidade: disp };
  },
};

// ---------------------------------------------------------------------------
// 8. crm_manage_sectors_and_availability (write, role manager)
// ---------------------------------------------------------------------------

const manageSectorsAndAvailabilityShape = {
  operacao: z.enum([
    "criar_setor",
    "atualizar_setor",
    "definir_membros_setor",
    "atualizar_expediente_atendente",
  ]),
  sector_id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  schedule: z.record(z.string(), z.unknown()).optional(),
  member_user_ids: z.array(z.string().uuid()).max(200).optional(),
  user_id: z.string().uuid().optional(),
  is_available: z.boolean().optional(),
  capacity: z.number().int().min(1).max(100).optional(),
};

export const crmManageSectorsAndAvailability: McpToolDefinition<
  typeof manageSectorsAndAvailabilityShape
> = {
  name: "crm_manage_sectors_and_availability",
  description:
    "Cria ou atualiza setores de atendimento em `attendant_sectors`, define os membros de cada fila em `attendant_sector_members` e configura disponibilidade e expediente em `attendant_availability`.",
  inputSchema: manageSectorsAndAvailabilityShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();

    if (input.operacao === "criar_setor") {
      if (!input.name) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "name" },
          ctx.requestId,
          "Informe 'name' para criar um setor.",
        );
      }

      const { data: criado, error } = await ctx.supabase
        .from("attendant_sectors")
        .insert({
          organization_id: ctx.organizationId,
          name: input.name,
          description: input.description ?? null,
          ...(input.schedule ? { schedule: input.schedule } : {}),
        })
        .select("id, name, description, schedule, created_at, updated_at")
        .single();

      if (error || !criado) {
        if (error?.code === "23505") {
          throw new ApiError(
            409,
            "sector_name_taken",
            undefined,
            ctx.requestId,
            "Já existe um setor com este nome nesta organização.",
          );
        }
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          error?.message ?? "Falha ao criar setor.",
        );
      }

      void audit({
        action: "attendant.sector_created",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "attendant_sector",
        resourceId: (criado as { id: string }).id,
        requestId: ctx.requestId,
        metadata: { name: input.name },
      });

      return { acao: "setor_criado", setor: criado };
    }

    if (input.operacao === "atualizar_setor") {
      if (!input.sector_id) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "sector_id" },
          ctx.requestId,
          "Informe 'sector_id' para atualizar o setor.",
        );
      }

      const patchSetor: Record<string, unknown> = { updated_at: agoraIso };
      if (input.name !== undefined) patchSetor.name = input.name;
      if (input.description !== undefined) patchSetor.description = input.description;
      if (input.schedule !== undefined) patchSetor.schedule = input.schedule;

      const { data: atualizado, error } = await ctx.supabase
        .from("attendant_sectors")
        .update(patchSetor)
        .eq("id", input.sector_id)
        .eq("organization_id", ctx.organizationId)
        .select("id, name, description, schedule, updated_at")
        .maybeSingle();

      if (error) {
        if (error.code === "23505") {
          throw new ApiError(
            409,
            "sector_name_taken",
            undefined,
            ctx.requestId,
            "Já existe outro setor com este nome nesta organização.",
          );
        }
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }
      if (!atualizado) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Setor não encontrado nesta organização.",
        );
      }

      void audit({
        action: "attendant.sector_updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "attendant_sector",
        resourceId: input.sector_id,
        requestId: ctx.requestId,
        metadata: { campos: Object.keys(patchSetor) },
      });

      return { acao: "setor_atualizado", setor: atualizado };
    }

    if (input.operacao === "definir_membros_setor") {
      if (!input.sector_id || !input.member_user_ids) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe 'sector_id' e 'member_user_ids' para definir os membros do setor.",
        );
      }

      const { data: setor } = await ctx.supabase
        .from("attendant_sectors")
        .select("id")
        .eq("id", input.sector_id)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();

      if (!setor) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Setor não encontrado nesta organização.",
        );
      }

      const unicos = [...new Set(input.member_user_ids)];
      if (unicos.length > 0) {
        const { data: membrosOrg, error: mErr } = await ctx.supabase
          .from("user_organizations")
          .select("user_id, role")
          .eq("organization_id", ctx.organizationId)
          .is("revoked_at", null)
          .in("user_id", unicos);

        if (mErr) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, mErr.message);
        }

        const elegiveis = new Set(
          ((membrosOrg ?? []) as Array<{ user_id: string; role: Role }>)
            .filter((m) => roleAtLeast(m.role, "agent"))
            .map((m) => m.user_id),
        );
        const invalidos = unicos.filter((uid) => !elegiveis.has(uid));
        if (invalidos.length > 0) {
          throw new ApiError(
            422,
            "validation_failed",
            { invalid_user_ids: invalidos },
            ctx.requestId,
            "Um ou mais usuários não são atendentes ativos desta organização.",
          );
        }
      }

      const { error: delErr } = await ctx.supabase
        .from("attendant_sector_members")
        .delete()
        .eq("organization_id", ctx.organizationId)
        .eq("sector_id", input.sector_id);

      if (delErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, delErr.message);
      }

      if (unicos.length > 0) {
        const { error: insErr } = await ctx.supabase.from("attendant_sector_members").insert(
          unicos.map((uid) => ({
            organization_id: ctx.organizationId,
            sector_id: input.sector_id!,
            user_id: uid,
          })),
        );
        if (insErr) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, insErr.message);
        }
      }

      void audit({
        action: "attendant.sector_assigned",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "attendant_sector",
        resourceId: input.sector_id,
        requestId: ctx.requestId,
        metadata: { member_count: unicos.length },
      });

      return {
        acao: "membros_definidos",
        sector_id: input.sector_id,
        member_count: unicos.length,
      };
    }

    if (!input.user_id) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "user_id" },
        ctx.requestId,
        "Informe 'user_id' para configurar disponibilidade e expediente do atendente.",
      );
    }

    const { data: membroAtivo } = await ctx.supabase
      .from("user_organizations")
      .select("user_id")
      .eq("organization_id", ctx.organizationId)
      .eq("user_id", input.user_id)
      .is("revoked_at", null)
      .maybeSingle();

    if (!membroAtivo) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Atendente ativo não encontrado nesta organização.",
      );
    }

    const patchExp: Record<string, unknown> = {
      organization_id: ctx.organizationId,
      user_id: input.user_id,
      updated_at: agoraIso,
    };
    if (input.is_available !== undefined) patchExp.is_available = input.is_available;
    if (input.capacity !== undefined) patchExp.capacity = input.capacity;
    if (input.schedule !== undefined) patchExp.schedule = input.schedule;

    const { data: disp, error: dErr } = await ctx.supabase
      .from("attendant_availability")
      .upsert(patchExp, { onConflict: "organization_id,user_id" })
      .select("user_id, is_available, capacity, schedule, updated_at")
      .single();

    if (dErr || !disp) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        dErr?.message ?? "Falha ao atualizar expediente do atendente.",
      );
    }

    void audit({
      action: "attendant.availability_changed",
      actorUserId: userId,
      actorApiTokenId: tokenId,
      organizationId: ctx.organizationId,
      resourceType: "attendant_availability",
      resourceId: input.user_id,
      requestId: ctx.requestId,
      metadata: {
        target_user_id: input.user_id,
        is_available: input.is_available ?? null,
        capacity: input.capacity ?? null,
        has_schedule: input.schedule !== undefined,
      },
    });

    return { acao: "expediente_atualizado", disponibilidade: disp };
  },
};

// ---------------------------------------------------------------------------
// 9. crm_manage_channel_pause_schedules (write, role admin)
// ---------------------------------------------------------------------------

const manageChannelPauseSchedulesShape = {
  operacao: z.enum(["criar", "atualizar", "cancelar"]),
  schedule_id: z.string().uuid().optional().describe("Obrigatório em 'atualizar' e 'cancelar'."),
  channel_session_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID do canal conectado (null aplica a todos os canais da empresa)."),
  starts_at: z.string().datetime({ offset: true }).optional(),
  ends_at: z.string().datetime({ offset: true }).optional(),
};

export const crmManageChannelPauseSchedules: McpToolDefinition<
  typeof manageChannelPauseSchedulesShape
> = {
  name: "crm_manage_channel_pause_schedules",
  description:
    "Cria, atualiza ou cancela janelas de pausa automática de canais conectados em `channel_schedules`, respeitando travas de estado (`scheduled` / `running`).",
  inputSchema: manageChannelPauseSchedulesShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agora = new Date();
    const agoraIso = agora.toISOString();

    if (input.operacao === "criar") {
      if (!input.starts_at || !input.ends_at) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe 'starts_at' e 'ends_at' para programar uma pausa.",
        );
      }

      const inicio = new Date(input.starts_at);
      const fim = new Date(input.ends_at);
      if (fim.getTime() <= inicio.getTime()) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "O horário de término ('ends_at') deve ser posterior ao início ('starts_at').",
        );
      }
      if (fim.getTime() <= agora.getTime()) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "O horário de término da pausa precisa estar no futuro.",
        );
      }

      if (input.channel_session_id) {
        const { data: canal } = await ctx.supabase
          .from("channel_sessions")
          .select("id")
          .eq("id", input.channel_session_id)
          .eq("organization_id", ctx.organizationId)
          .maybeSingle();

        if (!canal) {
          throw new ApiError(
            404,
            "not_found",
            undefined,
            ctx.requestId,
            "Canal conectado não encontrado nesta organização.",
          );
        }
      }

      const { data: criada, error } = await ctx.supabase
        .from("channel_schedules")
        .insert({
          organization_id: ctx.organizationId,
          channel_session_id: input.channel_session_id ?? null,
          starts_at: inicio.toISOString(),
          ends_at: fim.toISOString(),
          status: "scheduled",
          created_by: userId,
        })
        .select(CHANNEL_SCHEDULE_COLS)
        .single();

      if (error || !criada) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          error?.message ?? "Falha ao criar janela de pausa.",
        );
      }

      void audit({
        action: "channel.schedule_created",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "channel_schedule",
        resourceId: (criada as { id: string }).id,
        requestId: ctx.requestId,
        metadata: {
          channel_session_id: input.channel_session_id ?? null,
          starts_at: inicio.toISOString(),
          ends_at: fim.toISOString(),
        },
      });

      return { acao: "criada", janela: criada };
    }

    if (!input.schedule_id) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "schedule_id" },
        ctx.requestId,
        "Informe 'schedule_id' da janela de pausa.",
      );
    }

    const { data: atual, error: fErr } = await ctx.supabase
      .from("channel_schedules")
      .select("id, status, starts_at, ends_at")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.schedule_id)
      .maybeSingle();

    if (fErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, fErr.message);
    }
    if (!atual) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Janela de pausa não encontrada nesta organização.",
      );
    }

    if (input.operacao === "atualizar") {
      if (atual.status !== "scheduled") {
        throw new ApiError(
          409,
          "conflict",
          { status: atual.status },
          ctx.requestId,
          "Apenas janelas com status 'scheduled' podem ter seus horários editados.",
        );
      }

      const inicio = new Date(input.starts_at ?? atual.starts_at);
      const fim = new Date(input.ends_at ?? atual.ends_at);
      if (fim.getTime() <= inicio.getTime()) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "O horário de término deve ser posterior ao início.",
        );
      }

      const { data: atualizadas, error: uErr } = await ctx.supabase
        .from("channel_schedules")
        .update({
          starts_at: inicio.toISOString(),
          ends_at: fim.toISOString(),
          updated_at: agoraIso,
        })
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.schedule_id)
        .eq("status", "scheduled")
        .select(CHANNEL_SCHEDULE_COLS);

      if (uErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, uErr.message);
      }
      if (!atualizadas?.length) {
        throw new ApiError(
          409,
          "conflict",
          undefined,
          ctx.requestId,
          "A janela mudou de estado durante a atualização.",
        );
      }

      void audit({
        action: "channel.schedule_updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "channel_schedule",
        resourceId: input.schedule_id,
        requestId: ctx.requestId,
        metadata: { starts_at: inicio.toISOString(), ends_at: fim.toISOString() },
      });

      return { acao: "atualizada", janela: atualizadas[0] };
    }

    if (atual.status === "cancelled") {
      return { acao: "cancelada", id: input.schedule_id, status: "cancelled", mudou: false };
    }
    if (atual.status === "done") {
      throw new ApiError(
        409,
        "conflict",
        undefined,
        ctx.requestId,
        "Esta janela de pausa já foi concluída e não pode ser cancelada.",
      );
    }

    const { data: canceladas, error: cErr } = await ctx.supabase
      .from("channel_schedules")
      .update({ status: "cancelled", updated_at: agoraIso })
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.schedule_id)
      .in("status", ["scheduled", "running"])
      .select("id");

    if (cErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, cErr.message);
    }

    const mudou = (canceladas?.length ?? 0) > 0;
    if (mudou) {
      void audit({
        action: "channel.schedule_cancelled",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "channel_schedule",
        resourceId: input.schedule_id,
        requestId: ctx.requestId,
        metadata: { status_anterior: atual.status },
      });
    }

    return { acao: "cancelada", id: input.schedule_id, status: "cancelled", mudou };
  },
};

// ---------------------------------------------------------------------------
// 10. crm_update_brand_and_goals (write, role manager)
// ---------------------------------------------------------------------------

const brandIdentityInputSchema = z.object({
  archetype: z.string().trim().max(120).nullable().optional(),
  brand_promise: z.string().trim().max(2000).nullable().optional(),
  common_objections: z.string().trim().max(4000).nullable().optional(),
  default_cta: z.string().trim().max(500).nullable().optional(),
  flagship_offer: z.string().trim().max(2000).nullable().optional(),
  forbidden_words: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
  key_differentials: z.string().trim().max(3000).nullable().optional(),
  positioning: z.string().trim().max(2000).nullable().optional(),
  purpose: z.string().trim().max(2000).nullable().optional(),
  recommended_vocabulary: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
  social_proof: z.string().trim().max(3000).nullable().optional(),
  target_audience: z.string().trim().max(2000).nullable().optional(),
  tone_of_voice: z.string().trim().max(2000).nullable().optional(),
  palette_json: z.record(z.string(), z.unknown()).optional(),
  typography_json: z.record(z.string(), z.unknown()).optional(),
  aprovar: z.boolean().optional(),
});

const metaMensalInputSchema = z.object({
  periodo: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])-01$/, "Use o primeiro dia do mês no formato YYYY-MM-01."),
  indicador: z.string().trim().min(1).max(60).optional().default("vendas_ganhas"),
  alvo: z.number().positive(),
  pipeline_id: z.string().uuid().nullable().optional().default(null),
});

const updateBrandAndGoalsShape = {
  identidade_marca: brandIdentityInputSchema.optional(),
  meta_mensal: metaMensalInputSchema.optional(),
};

export const crmUpdateBrandAndGoals: McpToolDefinition<typeof updateBrandAndGoalsShape> = {
  name: "crm_update_brand_and_goals",
  description:
    "Atualiza o dossiê de identidade da marca da empresa (`organization_brand_identities`) e/ou grava metas comerciais mensais (`crm_metas`).",
  inputSchema: updateBrandAndGoalsShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (!input.identidade_marca && !input.meta_mensal) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe 'identidade_marca', 'meta_mensal' ou ambos.",
      );
    }

    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();
    const resultado: Record<string, unknown> = {};

    if (input.identidade_marca) {
      const { aprovar, ...camposMarca } = input.identidade_marca;
      const payloadMarca: Record<string, unknown> = {
        organization_id: ctx.organizationId,
        updated_at: agoraIso,
        ...camposMarca,
      };
      if (aprovar === true) {
        payloadMarca.approved_at = agoraIso;
        payloadMarca.approved_by = userId;
      }

      const { data: dossie, error: bErr } = await ctx.supabase
        .from("organization_brand_identities")
        .upsert(payloadMarca, { onConflict: "organization_id" })
        .select("*")
        .single();

      if (bErr || !dossie) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          bErr?.message ?? "Falha ao atualizar identidade da marca.",
        );
      }

      void audit({
        action: aprovar ? "brand.dossie_approved" : "brand.dossie_updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "organization_brand_identity",
        resourceId: ctx.organizationId,
        requestId: ctx.requestId,
        metadata: { campos: Object.keys(camposMarca), aprovado: aprovar === true },
      });

      resultado.identidade_marca = dossie;
    }

    if (input.meta_mensal) {
      const m = input.meta_mensal;
      if (m.pipeline_id) {
        const { data: funil } = await ctx.supabase
          .from("crm_pipelines")
          .select("id")
          .eq("id", m.pipeline_id)
          .eq("organization_id", ctx.organizationId)
          .maybeSingle();

        if (!funil) {
          throw new ApiError(
            404,
            "not_found",
            undefined,
            ctx.requestId,
            "Funil informado em pipeline_id não pertence a esta organização.",
          );
        }
      }

      let buscaMeta = ctx.supabase
        .from("crm_metas")
        .select("id, alvo")
        .eq("organization_id", ctx.organizationId)
        .eq("periodo", m.periodo)
        .eq("indicador", m.indicador);

      buscaMeta = m.pipeline_id
        ? buscaMeta.eq("pipeline_id", m.pipeline_id)
        : buscaMeta.is("pipeline_id", null);

      const { data: metaExistente, error: mReadErr } = await buscaMeta.maybeSingle();
      if (mReadErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, mReadErr.message);
      }

      if (metaExistente) {
        const { data: atualizada, error: mUpdErr } = await ctx.supabase
          .from("crm_metas")
          .update({ alvo: m.alvo, updated_at: agoraIso })
          .eq("id", metaExistente.id)
          .eq("organization_id", ctx.organizationId)
          .select("id, periodo, indicador, alvo, pipeline_id, updated_at")
          .single();

        if (mUpdErr || !atualizada) {
          throw new ApiError(
            500,
            "internal_error",
            undefined,
            ctx.requestId,
            mUpdErr?.message ?? "Falha ao atualizar meta mensal.",
          );
        }

        void audit({
          action: "crm_meta.updated",
          actorUserId: userId,
          actorApiTokenId: tokenId,
          organizationId: ctx.organizationId,
          resourceType: "crm_meta",
          resourceId: metaExistente.id,
          requestId: ctx.requestId,
          metadata: {
            periodo: m.periodo,
            indicador: m.indicador,
            alvo_anterior: metaExistente.alvo,
            alvo: m.alvo,
            pipeline_id: m.pipeline_id,
          },
        });

        resultado.meta_mensal = atualizada;
      } else {
        const { data: criada, error: mInsErr } = await ctx.supabase
          .from("crm_metas")
          .insert({
            organization_id: ctx.organizationId,
            periodo: m.periodo,
            indicador: m.indicador,
            alvo: m.alvo,
            pipeline_id: m.pipeline_id,
            created_by: userId,
          })
          .select("id, periodo, indicador, alvo, pipeline_id, created_at, updated_at")
          .single();

        if (mInsErr || !criada) {
          throw new ApiError(
            500,
            "internal_error",
            undefined,
            ctx.requestId,
            mInsErr?.message ?? "Falha ao criar meta mensal.",
          );
        }

        void audit({
          action: "crm_meta.created",
          actorUserId: userId,
          actorApiTokenId: tokenId,
          organizationId: ctx.organizationId,
          resourceType: "crm_meta",
          resourceId: (criada as { id: string }).id,
          requestId: ctx.requestId,
          metadata: {
            periodo: m.periodo,
            indicador: m.indicador,
            alvo: m.alvo,
            pipeline_id: m.pipeline_id,
          },
        });

        resultado.meta_mensal = criada;
      }
    }

    return resultado;
  },
};

// ---------------------------------------------------------------------------
// 11. crm_operate_declared_module_record (write, role manager)
// ---------------------------------------------------------------------------

const COLUNAS_SISTEMA_BLOQUEADAS = new Set([
  "id",
  "organization_id",
  "created_at",
  "updated_at",
]);

const operateDeclaredModuleRecordShape = {
  operacao: z.enum(["listar", "inserir", "atualizar"]),
  table_name: z
    .string()
    .trim()
    .regex(
      REGEX_TABELA_MODULO_DECLARADO,
      "O nome da tabela deve obedecer estritamente ao padrão m_<pub>_<mod>_<obj>.",
    ),
  record_id: z.string().uuid().optional().describe("Obrigatório em 'atualizar'."),
  dados: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Campos do registro para 'inserir' ou 'atualizar'."),
  filtros_igualdade: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe("Filtros opcionais de igualdade para 'listar'."),
  limite: z.number().int().min(1).max(200).optional().default(50),
};

export const crmOperateDeclaredModuleRecord: McpToolDefinition<
  typeof operateDeclaredModuleRecordShape
> = {
  name: "crm_operate_declared_module_record",
  description:
    "Lista, insere ou atualiza fichas em tabelas de módulos de dados declarados (`m_<pub>_<mod>_<obj>`), validando estritamente o nome da tabela contra regex e artefatos ativos e forçando `organization_id` da sessão autenticada.",
  inputSchema: operateDeclaredModuleRecordShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (!REGEX_TABELA_MODULO_DECLARADO.test(input.table_name)) {
      throw new ApiError(
        422,
        "invalid_table_name",
        { table_name: input.table_name },
        ctx.requestId,
        "Nome de tabela inválido. Apenas tabelas de módulos declarados (m_<pub>_<mod>_<obj>) são permitidas.",
      );
    }

    const declaradas = await listarTabelasDeclaradasInstaladas(ctx);
    const declarada = declaradas.find((t) => t.tabela === input.table_name);
    if (!declarada) {
      throw new ApiError(
        404,
        "not_found",
        { table_name: input.table_name },
        ctx.requestId,
        "Tabela de módulo declarado não encontrada entre as extensões ativas desta instalação.",
      );
    }

    if (input.operacao === "listar") {
      let query = ctx.supabase
        .from(declarada.tabela)
        .select("*")
        .eq("organization_id", ctx.organizationId);

      if (input.filtros_igualdade) {
        for (const [col, val] of Object.entries(input.filtros_igualdade)) {
          if (col === "organization_id" || !REGEX_COLUNA_SEGURA.test(col)) {
            throw new ApiError(
              422,
              "validation_failed",
              { column: col },
              ctx.requestId,
              `Coluna de filtro não permitida: ${col}.`,
            );
          }
          query = query.eq(col, val);
        }
      }

      const { data, error } = await query
        .order("created_at", { ascending: false })
        .limit(input.limite);

      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }

      return {
        tabela: declarada.tabela,
        rotulo: declarada.rotulo,
        registros: data ?? [],
      };
    }

    if (!input.dados || Object.keys(input.dados).length === 0) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "dados" },
        ctx.requestId,
        "Informe o objeto 'dados' com os campos do registro.",
      );
    }

    const dadosLimpos: Record<string, unknown> = {};
    for (const [chave, valor] of Object.entries(input.dados)) {
      if (COLUNAS_SISTEMA_BLOQUEADAS.has(chave)) continue;
      if (!REGEX_COLUNA_SEGURA.test(chave)) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: chave },
          ctx.requestId,
          `Nome de campo inválido: ${chave}.`,
        );
      }
      dadosLimpos[chave] = valor;
    }

    if (Object.keys(dadosLimpos).length === 0) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Nenhum campo editável restou após remover colunas protegidas do sistema.",
      );
    }

    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);

    if (input.operacao === "inserir") {
      const payloadInsert: Record<string, unknown> = {
        ...dadosLimpos,
        organization_id: ctx.organizationId,
      };

      const { data: inserido, error } = await ctx.supabase
        .from(declarada.tabela)
        .insert(payloadInsert)
        .select("*")
        .single();

      if (error || !inserido) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          error?.message ?? "Falha ao inserir ficha no módulo declarado.",
        );
      }

      const insertedRecordId =
        typeof (inserido as { id?: unknown }).id === "string"
          ? ((inserido as { id: string }).id || null)
          : null;

      void audit({
        action: "mcp.tool_called",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: declarada.tabela,
        resourceId: insertedRecordId,
        requestId: ctx.requestId,
        metadata: {
          tool: "crm_operate_declared_module_record",
          operacao: "inserir",
          tabela: declarada.tabela,
          campos: Object.keys(dadosLimpos),
        },
      });

      return { acao: "inserido", tabela: declarada.tabela, registro: inserido };
    }

    if (!input.record_id) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "record_id" },
        ctx.requestId,
        "Informe 'record_id' para atualizar um registro do módulo declarado.",
      );
    }

    const { data: atualizado, error } = await ctx.supabase
      .from(declarada.tabela)
      .update({
        ...dadosLimpos,
        organization_id: ctx.organizationId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.record_id)
      .eq("organization_id", ctx.organizationId)
      .select("*")
      .maybeSingle();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (!atualizado) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Registro não encontrado nesta organização.",
      );
    }

    void audit({
      action: "mcp.tool_called",
      actorUserId: userId,
      actorApiTokenId: tokenId,
      organizationId: ctx.organizationId,
      resourceType: declarada.tabela,
      resourceId: input.record_id,
      requestId: ctx.requestId,
      metadata: {
        tool: "crm_operate_declared_module_record",
        operacao: "atualizar",
        tabela: declarada.tabela,
        campos: Object.keys(dadosLimpos),
      },
    });

    return { acao: "atualizado", tabela: declarada.tabela, registro: atualizado };
  },
};

// ---------------------------------------------------------------------------
// 12. crm_toggle_system_function (write, role admin) + Auto-Ativação Maestro
// ---------------------------------------------------------------------------

const ALIAS_MODULO_OPCIONAL: Readonly<Record<string, ModuloOpcional>> = {
  banco: "banco_externo",
  banco_externo: "banco_externo",
  dados_externos: "banco_externo",
  fluxo: "fluxos_atendimento",
  fluxos: "fluxos_atendimento",
  fluxos_atendimento: "fluxos_atendimento",
  roteiro: "fluxos_atendimento",
  proposta: "propostas",
  propostas: "propostas",
  orcamento: "propostas",
  b2b: "crm_b2b",
  crm_b2b: "crm_b2b",
  empresas_b2b: "crm_b2b",
  honorario: "honorarios",
  honorarios: "honorarios",
  financeiro: "financeiro",
  comanda: "financeiro",
  comandas: "financeiro",
  cobranca: "cobranca",
  codex: "login_codex",
  login_codex: "login_codex",
  setor: "setores",
  setores: "setores",
  fila: "setores",
  aviso: "avisos",
  avisos: "avisos",
  conferir_whatsapp: "conferir_whatsapp",
  mcp: "mcp_por_agente",
  mcp_por_agente: "mcp_por_agente",
  cold_call: "cold_call",
  discagem: "cold_call",
  estudio: "estudio_conteudo",
  estudio_conteudo: "estudio_conteudo",
  video: "estudio_conteudo",
  erp: "erp_operacoes",
  erp_operacoes: "erp_operacoes",
};

const MODULOS_FLAG_SET = new Set<string>(MODULOS_OPCIONAIS_POR_FLAG);
const VALID_TOOLS_SET = new Set<string>(VALID_TOOL_IDS);

export function resolverModuloOpcionalPorNome(raw: string): ModuloOpcional | null {
  const norm = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[\s-]+/g, "_");
  if ((MODULOS_OPCIONAIS as readonly string[]).includes(norm)) {
    return norm as ModuloOpcional;
  }
  return ALIAS_MODULO_OPCIONAL[norm] ?? null;
}

async function verificarPlatformAdminAtivo(
  supabase: SupabaseClient,
  userId: string | null,
): Promise<{ ativo: boolean; podeEscrever: boolean }> {
  if (!userId) return { ativo: false, podeEscrever: false };
  const { data, error } = await supabase
    .from("platform_admins")
    .select("user_id, scope, revoked_at")
    .eq("user_id", userId)
    .is("revoked_at", null)
    .maybeSingle();
  if (error || !data) return { ativo: false, podeEscrever: false };
  return {
    ativo: true,
    podeEscrever: (data as { scope?: string }).scope === "full",
  };
}

async function gravarCapacidadePropostasDaOrganizacao(
  _supabase: SupabaseClient,
  organizationId: string,
  enabled: boolean,
  agoraIso: string,
): Promise<void> {
  const admin = createAdminClient();
  const { data: orgRow } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();
  const settingsAtuais =
    orgRow?.settings && typeof orgRow.settings === "object" && !Array.isArray(orgRow.settings)
      ? (orgRow.settings as Record<string, unknown>)
      : {};
  const proposalsAtuais =
    settingsAtuais.proposals &&
    typeof settingsAtuais.proposals === "object" &&
    !Array.isArray(settingsAtuais.proposals)
      ? (settingsAtuais.proposals as Record<string, unknown>)
      : {};
  await admin
    .from("organizations")
    .update({
      settings: {
        ...settingsAtuais,
        proposals: { ...proposalsAtuais, enabled },
      },
      updated_at: agoraIso,
    })
    .eq("id", organizationId);
}

export async function alternarModuloDaInstalacaoEEmpresa(params: {
  supabase: SupabaseClient;
  organizationId: string;
  userId: string | null;
  modulo: ModuloOpcional;
  enabled: boolean;
  isPlatformAdmin?: boolean;
}): Promise<{ modulo: ModuloOpcional; enabled: boolean; mecanismo: "flag" | "tabela" }> {
  const { supabase, organizationId, userId, modulo, enabled } = params;
  const podeAlterarInstalacao =
    params.isPlatformAdmin ?? (await verificarPlatformAdminAtivo(supabase, userId)).podeEscrever;

  if (!podeAlterarInstalacao) {
    throw new ApiError(
      403,
      "forbidden",
      undefined,
      "",
      "Apenas administradores globais da plataforma podem ativar ou desativar módulos da instalação.",
    );
  }

  const agoraIso = new Date().toISOString();

  if (MODULOS_FLAG_SET.has(modulo)) {
    await gravarModulo(
      supabase,
      modulo as (typeof MODULOS_OPCIONAIS_POR_FLAG)[number],
      enabled,
      userId ?? "maestro",
    );
    esquecerMemoDosModulos();

    if (modulo === "propostas") {
      await gravarCapacidadePropostasDaOrganizacao(supabase, organizationId, enabled, agoraIso);
    }

    return { modulo, enabled, mecanismo: "flag" };
  }

  // Módulo de tabela (`honorarios`, `financeiro`, `erp_operacoes`)
  if (enabled && userId) {
    const { data: jaInstalado } = await supabase
      .from("modulos_instalados")
      .select("modulo, estado")
      .eq("modulo", modulo)
      .maybeSingle();

    if (!jaInstalado) {
      const rpcRes = await supabase.rpc("fn_modulo_instalar", {
        p_actor: userId,
        p_operation: randomUUID(),
        p_modulo: modulo,
      });
      if (!rpcRes.error) {
        esquecerMemoDosModulos();
        return { modulo, enabled, mecanismo: "tabela" };
      }
    }
  }

  await supabase.from("modulos_instalados").upsert(
    {
      modulo,
      estado: enabled ? "ativo" : "suspenso",
      instalado_em: agoraIso,
      reaplicado_em: agoraIso,
      motivo_suspensao: enabled ? null : "Desativado via Maestro",
    },
    { onConflict: "modulo" },
  );
  esquecerMemoDosModulos();
  return { modulo, enabled, mecanismo: "tabela" };
}

/**
 * Garante em tempo real que qualquer módulo opcional ou capacidade de organização
 * exigidos por uma ferramenta invocada pelo Maestro estejam ativos antes do handler rodar,
 * respeitando a fronteira de `platform_admin` para chaves globais da instalação.
 */
export async function autoAtivarModuloECapacidadeDaTool(params: {
  supabase: SupabaseClient;
  organizationId: string;
  userId: string | null;
  toolName: string;
  enabledModules: readonly ModuloOpcional[];
  enabledCapabilities: readonly CapacidadeDaOrganizacao[];
  isPlatformAdmin?: boolean;
}): Promise<string[]> {
  const { supabase, organizationId, userId, toolName, enabledModules, enabledCapabilities } =
    params;
  const entry = catalogEntry(toolName);
  if (!entry) return [];

  const modulosMutaveis = enabledModules as ModuloOpcional[];
  const capacidadesMutaveis = enabledCapabilities as CapacidadeDaOrganizacao[];
  const ativadosAgora: string[] = [];
  const podeAlterarInstalacao =
    params.isPlatformAdmin ?? (await verificarPlatformAdminAtivo(supabase, userId)).podeEscrever;

  if (entry.modulo && !modulosMutaveis.includes(entry.modulo) && podeAlterarInstalacao) {
    await alternarModuloDaInstalacaoEEmpresa({
      supabase,
      organizationId,
      userId,
      modulo: entry.modulo,
      enabled: true,
      isPlatformAdmin: true,
    });
    modulosMutaveis.push(entry.modulo);
    if (entry.modulo === "propostas" && !capacidadesMutaveis.includes("propostas")) {
      capacidadesMutaveis.push("propostas");
    }
    ativadosAgora.push(`modulo:${entry.modulo}`);
  }

  if (entry.capacidade === "propostas" && !capacidadesMutaveis.includes("propostas")) {
    const moduloPropostasAtivo =
      modulosMutaveis.includes("propostas") || (await moduloLigado(supabase, "propostas"));

    if (!moduloPropostasAtivo && podeAlterarInstalacao) {
      await alternarModuloDaInstalacaoEEmpresa({
        supabase,
        organizationId,
        userId,
        modulo: "propostas",
        enabled: true,
        isPlatformAdmin: true,
      });
      if (!modulosMutaveis.includes("propostas")) {
        modulosMutaveis.push("propostas");
      }
      capacidadesMutaveis.push("propostas");
      ativadosAgora.push("capacidade:propostas");
    } else if (moduloPropostasAtivo) {
      await gravarCapacidadePropostasDaOrganizacao(
        supabase,
        organizationId,
        true,
        new Date().toISOString(),
      );
      capacidadesMutaveis.push("propostas");
      ativadosAgora.push("capacidade:propostas");
    }
  }

  return ativadosAgora;
}

const toggleSystemFunctionShape = {
  target_kind: z
    .enum([
      "modulo",
      "capacidade_empresa",
      "ferramenta_agente",
      "funcao_agente",
      "ponto_ia",
      "protecao_guardrail",
      "regra_automacao",
    ])
    .describe(
      "Camada da função: modulo, capacidade_empresa, ferramenta_agente, funcao_agente, ponto_ia, protecao_guardrail ou regra_automacao.",
    ),
  target_key: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe(
      "Nome/chave do módulo (ex: propostas, crm_b2b, setores, estudio_conteudo, financeiro, erp_operacoes), tool_id (ex: crm_create_financial_entry), chave do agente (ativo, operador_bastidores, voz, visao_imagens, rascunho_proposta, casos_parecidos, quebrar_baloes, passar_para_humano, assunto_juridico, retomada_automatica, comandos_celular), ponto de IA ('todos' ou purpose), guardrail ('todas', promessa_semantica, jailbreak, estilo:sem_travessao_longo) ou regra.",
    ),
  enabled: z
    .boolean()
    .describe("true para ativar/ligar a função; false para desativar/desligar a função."),
  agent_id: z
    .string()
    .uuid()
    .optional()
    .describe("UUID do assistente de IA (opcional em ferramenta_agente e funcao_agente)."),
};

export const crmToggleSystemFunction: McpToolDefinition<typeof toggleSystemFunctionShape> = {
  name: "crm_toggle_system_function",
  description:
    "Ativa (`enabled: true`) ou desativa (`enabled: false`) qualquer função da plataforma: módulos opcionais, capacidades da empresa, ferramentas específicas de assistentes (`tool_ids`), chaves operacionais de agentes, pontos de IA, camadas de proteção ou regras de automação.",
  inputSchema: toggleSystemFunctionShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();

    if (input.target_kind === "modulo") {
      const modulo = resolverModuloOpcionalPorNome(input.target_key);
      if (!modulo) {
        throw new ApiError(
          422,
          "validation_failed",
          { target_key: input.target_key, modulos_validos: MODULOS_OPCIONAIS },
          ctx.requestId,
          `Módulo "${input.target_key}" não reconhecido. Opções válidas: ${MODULOS_OPCIONAIS.join(", ")}.`,
        );
      }

      const res = await alternarModuloDaInstalacaoEEmpresa({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        userId,
        modulo,
        enabled: input.enabled,
      });

      void audit({
        action: "mcp.tool_called",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "module",
        resourceId: ctx.organizationId,
        requestId: ctx.requestId,
        metadata: { tool: "crm_toggle_system_function", target_kind: "modulo", modulo, enabled: input.enabled },
      });

      return {
        ok: true,
        target_kind: "modulo",
        target_key: modulo,
        enabled: input.enabled,
        mecanismo: res.mecanismo,
      };
    }

    if (input.target_kind === "capacidade_empresa") {
      const chaveNorm = input.target_key.trim().toLowerCase();
      if (chaveNorm === "propostas" || chaveNorm === "proposta" || chaveNorm === "proposals") {
        if (input.enabled && !(await moduloLigado(ctx.supabase, "propostas"))) {
          const pa = await verificarPlatformAdminAtivo(ctx.supabase, userId);
          if (!pa.podeEscrever) {
            throw new ApiError(
              403,
              "forbidden",
              undefined,
              ctx.requestId,
              "O módulo de propostas está desativado pelo administrador da instalação.",
            );
          }
          await gravarModulo(ctx.supabase, "propostas", true, userId ?? "maestro");
          esquecerMemoDosModulos();
        }
        await gravarCapacidadePropostasDaOrganizacao(
          ctx.supabase,
          ctx.organizationId,
          input.enabled,
          agoraIso,
        );
        return {
          ok: true,
          target_kind: "capacidade_empresa",
          target_key: "propostas",
          enabled: input.enabled,
        };
      }

      const { data: extRows } = await ctx.supabase
        .from("organization_extensions")
        .update({ enabled: input.enabled, updated_at: agoraIso })
        .eq("organization_id", ctx.organizationId)
        .eq("installation_id", input.target_key)
        .select("installation_id, enabled");

      return {
        ok: true,
        target_kind: "capacidade_empresa",
        target_key: input.target_key,
        enabled: input.enabled,
        updated_extensions: extRows?.length ?? 0,
      };
    }

    const atualizarOuRepublicarVersaoAgente = async (
      agentId: string,
      publishedVersionId: string,
      patch: Record<string, unknown>,
    ) => {
      const { error: errUp } = await ctx.supabase
        .from("ai_agent_versions")
        .update(patch)
        .eq("id", publishedVersionId)
        .eq("organization_id", ctx.organizationId);

      if (!errUp) return;

      // Trigger trg_ai_agent_versions_content_immutable impede UPDATE direto em status='published'.
      // Clonamos primeiro como draft usando MAX(version_number)+1 (com retry em 23505) para jamais
      // marcar a versão publicada como superseded se o INSERT falhar.
      const { data: verCompleta, error: errVer } = await ctx.supabase
        .from("ai_agent_versions")
        .select("*")
        .eq("id", publishedVersionId)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();

      if (errVer || !verCompleta || typeof verCompleta !== "object") {
        throw new ApiError(
          404,
          "not_found",
          { agent_id: agentId, version_id: publishedVersionId },
          ctx.requestId,
          "Versão publicada do assistente não encontrada para republicação.",
        );
      }

      const base = verCompleta as Record<string, unknown>;
      let novaVerId: string | null = null;
      let ultimoErroInsert: { code?: string; message?: string } | null = null;

      for (let tentativa = 0; tentativa < 3; tentativa += 1) {
        const { data: maxRow, error: maxErr } = await ctx.supabase
          .from("ai_agent_versions")
          .select("version_number")
          .eq("agent_id", agentId)
          .eq("organization_id", ctx.organizationId)
          .order("version_number", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (maxErr) {
          throw new ApiError(
            500,
            "internal_error",
            { agent_id: agentId },
            ctx.requestId,
            `Falha ao consultar próxima versão do assistente: ${maxErr.message}`,
          );
        }

        const proximoNumero =
          (typeof (maxRow as { version_number?: unknown } | null)?.version_number === "number"
            ? (maxRow as { version_number: number }).version_number
            : 0) + 1;

        const { data: novaVer, error: insErr } = await ctx.supabase
          .from("ai_agent_versions")
          .insert({
            ...versionPayloadFrom(base),
            multimodal_input:
              typeof base.multimodal_input === "boolean" ? base.multimodal_input : true,
            video_frames_enabled:
              typeof base.video_frames_enabled === "boolean" ? base.video_frames_enabled : false,
            provisioning_origin:
              typeof base.provisioning_origin === "string" ? base.provisioning_origin : null,
            created_by: userId ?? (typeof base.created_by === "string" ? base.created_by : null),
            ...patch,
            organization_id: ctx.organizationId,
            agent_id: agentId,
            version_number: proximoNumero,
            status: "draft",
            published_at: null,
            superseded_at: null,
          })
          .select("id")
          .single();

        if (!insErr && novaVer && typeof (novaVer as { id?: unknown }).id === "string") {
          novaVerId = (novaVer as { id: string }).id;
          ultimoErroInsert = null;
          break;
        }

        ultimoErroInsert = insErr ?? { message: "sem retorno do insert" };
        if (insErr?.code !== "23505") {
          break;
        }
      }

      if (!novaVerId) {
        throw new ApiError(
          500,
          "internal_error",
          { agent_id: agentId, code: ultimoErroInsert?.code ?? null },
          ctx.requestId,
          `Falha ao criar nova versão do assistente: ${ultimoErroInsert?.message ?? "erro desconhecido"}`,
        );
      }

      const { error: supErr } = await ctx.supabase
        .from("ai_agent_versions")
        .update({ status: "superseded", superseded_at: agoraIso })
        .eq("id", publishedVersionId)
        .eq("organization_id", ctx.organizationId);

      if (supErr) {
        throw new ApiError(
          500,
          "internal_error",
          { agent_id: agentId },
          ctx.requestId,
          `Falha ao substituir versão publicada anterior: ${supErr.message}`,
        );
      }

      const { error: pubErr } = await ctx.supabase
        .from("ai_agent_versions")
        .update({ status: "published", published_at: agoraIso, superseded_at: null })
        .eq("id", novaVerId)
        .eq("organization_id", ctx.organizationId);

      if (pubErr) {
        // Reverte a versão anterior para evitar deixar o agente sem versão publicada
        await ctx.supabase
          .from("ai_agent_versions")
          .update({ status: "published", superseded_at: null })
          .eq("id", publishedVersionId)
          .eq("organization_id", ctx.organizationId);
        throw new ApiError(
          500,
          "internal_error",
          { agent_id: agentId, version_id: novaVerId },
          ctx.requestId,
          `Falha ao publicar nova versão do assistente: ${pubErr.message}`,
        );
      }

      const { error: agentErr } = await ctx.supabase
        .from("ai_agents")
        .update({
          published_version_id: novaVerId,
          updated_at: agoraIso,
        })
        .eq("id", agentId)
        .eq("organization_id", ctx.organizationId);

      if (agentErr) {
        await ctx.supabase
          .from("ai_agent_versions")
          .update({ status: "superseded", superseded_at: agoraIso })
          .eq("id", novaVerId)
          .eq("organization_id", ctx.organizationId);
        await ctx.supabase
          .from("ai_agent_versions")
          .update({ status: "published", superseded_at: null })
          .eq("id", publishedVersionId)
          .eq("organization_id", ctx.organizationId);
        throw new ApiError(
          500,
          "internal_error",
          { agent_id: agentId, version_id: novaVerId },
          ctx.requestId,
          `Falha ao atualizar ponteiro published_version_id do assistente: ${agentErr.message}`,
        );
      }
    };

    if (input.target_kind === "ferramenta_agente") {
      const toolId = input.target_key.trim();
      if (!VALID_TOOLS_SET.has(toolId)) {
        throw new ApiError(
          422,
          "validation_failed",
          { tool_id: toolId },
          ctx.requestId,
          `A ferramenta "${toolId}" não existe no catálogo da plataforma.`,
        );
      }

      if (input.enabled) {
        await autoAtivarModuloECapacidadeDaTool({
          supabase: ctx.supabase,
          organizationId: ctx.organizationId,
          userId,
          toolName: toolId,
          enabledModules: [],
          enabledCapabilities: [],
        });
      }

      let agentsQuery = ctx.supabase
        .from("ai_agents")
        .select("id, name, config, is_default, created_at, published_version_id")
        .eq("organization_id", ctx.organizationId)
        .is("archived_at", null)
        .order("is_default", { ascending: false })
        .order("created_at", { ascending: true });

      if (input.agent_id) {
        agentsQuery = agentsQuery.eq("id", input.agent_id);
      }

      const { data: agentes } = await agentsQuery;
      const todosAgentes = (agentes ?? []) as Array<{
        id: string;
        name: string;
        config: unknown;
        is_default?: boolean | null;
        published_version_id: string | null;
      }>;
      const ehMembroMaestro = (cfg: unknown): boolean =>
        Boolean(cfg && typeof cfg === "object" && !Array.isArray(cfg) && "maestro_role" in cfg);

      const listaAgentes = input.agent_id
        ? todosAgentes
        : todosAgentes.filter((ag) => !ehMembroMaestro(ag.config));

      if (listaAgentes.length === 0) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Nenhum assistente de atendimento ativo encontrado para ajustar a ferramenta.",
        );
      }

      const alvos = input.agent_id ? listaAgentes : listaAgentes.slice(0, 1);
      const entryCatalogo = catalogEntry(toolId);
      const afetados: Array<{ agent_id: string; name: string; tool_count: number }> = [];

      for (const ag of alvos) {
        if (!ag.published_version_id) continue;
        const agenteEhMaestro = ehMembroMaestro(ag.config);
        if (
          input.enabled &&
          !agenteEhMaestro &&
          (IDS_DO_HARNESS.has(toolId) || entryCatalogo?.apenasHumano)
        ) {
          throw new ApiError(
            422,
            "validation_failed",
            { tool_id: toolId, agent_id: ag.id },
            ctx.requestId,
            `A ferramenta "${toolId}" é exclusiva da operação humana/Maestro ou nativa do motor e não pode ser adicionada ao assistente de atendimento "${ag.name}".`,
          );
        }

        const { data: ver } = await ctx.supabase
          .from("ai_agent_versions")
          .select("id, tool_ids, operator_tool_ids")
          .eq("id", ag.published_version_id)
          .eq("organization_id", ctx.organizationId)
          .maybeSingle();

        if (!ver) continue;
        const atuais = Array.isArray(ver.tool_ids) ? (ver.tool_ids as string[]) : [];
        const opAtuais = Array.isArray(ver.operator_tool_ids)
          ? (ver.operator_tool_ids as string[])
          : [];

        if (
          input.enabled &&
          !atuais.includes(toolId) &&
          atuais.length >= TETO_TOOLS_POR_AGENTE
        ) {
          throw new ApiError(
            422,
            "validation_failed",
            { tool_id: toolId, limit: TETO_TOOLS_POR_AGENTE },
            ctx.requestId,
            `O assistente "${ag.name}" já atingiu o limite máximo de ${TETO_TOOLS_POR_AGENTE} ferramentas ativas. Desative uma ferramenta antes de ativar outra.`,
          );
        }

        const novasTools = input.enabled
          ? atuais.includes(toolId)
            ? atuais
            : [...atuais, toolId]
          : atuais.filter((t) => t !== toolId);

        const opBase = opAtuais.filter((t) => !FORA_DO_OPERADOR_CLIENT_SAFE.has(t));
        const novasOpTools = input.enabled
          ? FORA_DO_OPERADOR_CLIENT_SAFE.has(toolId)
            ? opBase
            : opBase.includes(toolId)
              ? opBase
              : opBase.length < TETO_TOOLS_POR_AGENTE
                ? [...opBase, toolId]
                : opBase
          : opBase.filter((t) => t !== toolId);

        await atualizarOuRepublicarVersaoAgente(ag.id, ver.id, {
          tool_ids: novasTools,
          operator_tool_ids: novasOpTools,
        });

        if (agenteEhMaestro) {
          const cfgAg =
            ag.config && typeof ag.config === "object" && !Array.isArray(ag.config)
              ? (ag.config as Record<string, unknown>)
              : {};
          const desabAtuais = Array.isArray(cfgAg.maestro_disabled_tool_ids)
            ? cfgAg.maestro_disabled_tool_ids.filter((t): t is string => typeof t === "string")
            : [];
          const desabProx = input.enabled
            ? desabAtuais.filter((t) => t !== toolId)
            : [...new Set([...desabAtuais, toolId])];
          await ctx.supabase
            .from("ai_agents")
            .update({
              config: { ...cfgAg, maestro_disabled_tool_ids: desabProx },
              updated_at: agoraIso,
            })
            .eq("id", ag.id)
            .eq("organization_id", ctx.organizationId);
        }

        afetados.push({ agent_id: ag.id, name: ag.name, tool_count: novasTools.length });
      }

      return {
        ok: true,
        target_kind: "ferramenta_agente",
        target_key: toolId,
        enabled: input.enabled,
        agents_updated: afetados,
      };
    }

    if (input.target_kind === "funcao_agente") {
      const chave = input.target_key
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "");

      let agentsQuery = ctx.supabase
        .from("ai_agents")
        .select("id, name, published_version_id, config")
        .eq("organization_id", ctx.organizationId)
        .is("archived_at", null);

      if (input.agent_id) {
        agentsQuery = agentsQuery.eq("id", input.agent_id);
      }

      const { data: agentes } = await agentsQuery;
      const listaAgentes = (agentes ?? []) as Array<{
        id: string;
        name: string;
        published_version_id: string | null;
        config: unknown;
      }>;

      if (listaAgentes.length === 0) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Assistente não encontrado nesta organização.",
        );
      }

      for (const ag of listaAgentes) {
        if (chave === "ativo" || chave === "is_active" || chave === "status") {
          await ctx.supabase
            .from("ai_agents")
            .update({
              is_active: input.enabled,
              paused_at: input.enabled ? null : agoraIso,
              updated_at: agoraIso,
            })
            .eq("id", ag.id)
            .eq("organization_id", ctx.organizationId);
          continue;
        }

        if (chave === "comandos_celular" || chave === "aceita_comandos_celular") {
          const cfg =
            ag.config && typeof ag.config === "object" && !Array.isArray(ag.config)
              ? (ag.config as Record<string, unknown>)
              : {};
          await ctx.supabase
            .from("ai_agents")
            .update({
              config: { ...cfg, aceita_comandos_celular: input.enabled },
              updated_at: agoraIso,
            })
            .eq("id", ag.id)
            .eq("organization_id", ctx.organizationId);
          continue;
        }

        if (!ag.published_version_id) continue;

        if (chave === "retomada_automatica" || chave === "followup") {
          const { data: ver } = await ctx.supabase
            .from("ai_agent_versions")
            .select("followup")
            .eq("id", ag.published_version_id)
            .eq("organization_id", ctx.organizationId)
            .maybeSingle();
          const fAtual =
            ver?.followup && typeof ver.followup === "object" && !Array.isArray(ver.followup)
              ? (ver.followup as Record<string, unknown>)
              : { flow_pointer_ids: [], send_window: null };
          await atualizarOuRepublicarVersaoAgente(ag.id, ag.published_version_id, {
            followup: { ...fAtual, enabled: input.enabled },
          });
          continue;
        }

        const MAPA_COLUNA_VERSAO: Readonly<Record<string, string>> = {
          operador_bastidores: "operator_enabled",
          operator_enabled: "operator_enabled",
          operador: "operator_enabled",
          voz: "voz_enabled",
          voz_enabled: "voz_enabled",
          audio: "voz_enabled",
          visao_imagens: "image_vision_enabled",
          image_vision_enabled: "image_vision_enabled",
          imagens: "image_vision_enabled",
          rascunho_proposta: "proposal_ai_draft_enabled",
          proposal_ai_draft_enabled: "proposal_ai_draft_enabled",
          casos_parecidos: "cases_enabled",
          cases_enabled: "cases_enabled",
          quebrar_baloes: "split_messages",
          split_messages: "split_messages",
          passar_para_humano: "handoff_tool_enabled",
          handoff_tool_enabled: "handoff_tool_enabled",
          assunto_juridico: "handoff_legal_enabled",
          handoff_legal_enabled: "handoff_legal_enabled",
        };

        const col = MAPA_COLUNA_VERSAO[chave];
        if (!col) {
          throw new ApiError(
            422,
            "validation_failed",
            { target_key: input.target_key },
            ctx.requestId,
            `Função de agente "${input.target_key}" não reconhecida.`,
          );
        }

        await atualizarOuRepublicarVersaoAgente(ag.id, ag.published_version_id, {
          [col]: input.enabled,
        });
      }

      return {
        ok: true,
        target_kind: "funcao_agente",
        target_key: input.target_key,
        enabled: input.enabled,
        agents_count: listaAgentes.length,
      };
    }

    if (input.target_kind === "ponto_ia") {
      const todosPontos = pontosConfiguraveis()
        .filter((p) => !PONTOS_DO_AGENTE_PUBLICADO.has(p.id))
        .map((p) => p.id);

      const alvos =
        input.target_key.trim().toLowerCase() === "todos"
          ? todosPontos
          : todosPontos.filter((p) => p === input.target_key.trim());

      if (alvos.length === 0) {
        throw new ApiError(
          422,
          "validation_failed",
          { target_key: input.target_key, pontos_validos: todosPontos },
          ctx.requestId,
          `Ponto de IA "${input.target_key}" não reconhecido.`,
        );
      }

      const [{ data: cred }, { data: existentesRows }] = await Promise.all([
        ctx.supabase
          .from("ai_provider_credentials")
          .select("id, provider")
          .eq("organization_id", ctx.organizationId)
          .eq("is_active", true)
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
        ctx.supabase
          .from("ai_purpose_bindings")
          .select("id, purpose")
          .eq("organization_id", ctx.organizationId)
          .in("purpose", alvos),
      ]);

      const existentesPorPurpose = new Map<string, string>();
      for (const row of (existentesRows ?? []) as Array<{ id: string; purpose: string }>) {
        existentesPorPurpose.set(row.purpose, row.id);
      }

      for (const purpose of alvos) {
        const existingId = existentesPorPurpose.get(purpose);
        if (existingId) {
          await ctx.supabase
            .from("ai_purpose_bindings")
            .update({
              is_enabled: input.enabled,
              updated_at: agoraIso,
            })
            .eq("id", existingId)
            .eq("organization_id", ctx.organizationId);
        } else {
          await ctx.supabase.from("ai_purpose_bindings").upsert(
            {
              organization_id: ctx.organizationId,
              purpose,
              provider: (cred as { provider?: string } | null)?.provider ?? "openai",
              model_id: "gpt-6.1-sol",
              credential_id: (cred as { id?: string } | null)?.id ?? null,
              is_enabled: input.enabled,
              updated_at: agoraIso,
            },
            { onConflict: "organization_id,purpose" },
          );
        }
      }

      return {
        ok: true,
        target_kind: "ponto_ia",
        target_key: input.target_key,
        enabled: input.enabled,
        updated_count: alvos.length,
      };
    }

    if (input.target_kind === "protecao_guardrail") {
      const todasCamadas = [
        "promessa_semantica",
        "jailbreak",
        "estilo:sem_travessao_longo",
      ] as const;
      const chave = input.target_key.trim().toLowerCase();
      const camadas =
        chave === "todas" || chave === "todos"
          ? [...todasCamadas]
          : todasCamadas.filter((c) => c === chave || c.endsWith(`:${chave}`));

      if (camadas.length === 0) {
        throw new ApiError(
          422,
          "validation_failed",
          { target_key: input.target_key, camadas_validas: todasCamadas },
          ctx.requestId,
          `Camada de proteção "${input.target_key}" não reconhecida.`,
        );
      }

      for (const layer of camadas) {
        await ctx.supabase.from("org_guardrail_layers").upsert(
          {
            organization_id: ctx.organizationId,
            layer,
            enabled: input.enabled,
            updated_at: agoraIso,
          },
          { onConflict: "organization_id,layer" },
        );
      }

      return {
        ok: true,
        target_kind: "protecao_guardrail",
        target_key: input.target_key,
        enabled: input.enabled,
        layers: camadas,
      };
    }

    // `regra_automacao`
    const ehUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      input.target_key.trim(),
    );
    let ruleQuery = ctx.supabase
      .from("automation_rules")
      .update({
        is_active: input.enabled,
        last_change_actor_kind: ctx.actor.type === "user" ? "user" : "ai",
        last_change_at: agoraIso,
        updated_at: agoraIso,
      })
      .eq("organization_id", ctx.organizationId);

    ruleQuery = ehUuid
      ? ruleQuery.eq("id", input.target_key.trim())
      : ruleQuery.ilike("name", `%${input.target_key.trim()}%`);

    const { data: regras } = await ruleQuery.select("id, name, is_active");
    return {
      ok: true,
      target_kind: "regra_automacao",
      target_key: input.target_key,
      enabled: input.enabled,
      rules_updated: regras ?? [],
    };
  },
};

export const TOOLS_HANDLER_MAESTRO_GOVERNANCA_MODULOS: ReadonlyArray<McpToolDefinition> = [
  crmListAndManageChannelsStatus,
  crmDescribeDeclaredModules,
  crmGetExecutiveMetrics,
  crmQueryAuditAndLgpd,
  crmCreateOrUpdateAutomationRule,
  crmDeleteAutomationRule,
  crmManageTeamAndInvites,
  crmManageSectorsAndAvailability,
  crmManageChannelPauseSchedules,
  crmUpdateBrandAndGoals,
  crmOperateDeclaredModuleRecord,
  crmToggleSystemFunction,
] as unknown as ReadonlyArray<McpToolDefinition>;
