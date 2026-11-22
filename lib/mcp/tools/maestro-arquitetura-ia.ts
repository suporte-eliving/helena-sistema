/**
 * Maestro — Arquitetura, Auditoria e Evolução de IA (12 capacidades).
 *
 * Regras inegociáveis cumpridas neste módulo:
 * 1. Todas as tools de leitura (`category: "read"`) estão declaradas no topo,
 *    sem qualquer chamada de escrita em seus blocos.
 * 2. Toda consulta e mutação filtra explicitamente `organization_id` a partir
 *    de `ctx.organizationId` (service-role client bypassa RLS).
 * 3. Nenhuma coluna criptografada (`*_encrypted`, `*_iv`, `*_tag`) é lida ou devolvida.
 * 4. Todas as mutações emitem registro em `audit()` de `@/lib/audit`.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import {
  PISO_DE_TETO_CENTS,
  normalizarModoDeOrcamento,
  type ModoDeOrcamento,
} from "@/lib/agent-engine/edge/llm/orcamento";
import { versionPayloadFrom } from "@/lib/ai/agents/duplicate";
import { codigoDoEscopo, mensagemDoEscopo, validarEscopoDaVersao } from "@/lib/ai/agents/escopo";
import { publishAgentVersion } from "@/lib/ai/agents/publish";
import { replaceRouterMembersHttp } from "@/lib/ai/agents/router-members-http";
import { PROVIDERS, PUBLISH_ERROR_CODES, type Provider } from "@/lib/ai/agents/validation";
import { getBudgetStatus } from "@/lib/ai/budget/check";
import { avisoVisivelPara } from "@/lib/ai/inbox-destino";
import { MAX_CLASSIFIER_CONTEXT_MESSAGES } from "@/lib/ai/classifier-context";
import { BUCKET_DE_CONHECIMENTO } from "@/lib/ai/rag/ingest/documento";
import { parseFaqMarkdown } from "@/lib/ai/rag/ingest/faq";
import { canonizarTipoDeFonte, ePerguntaEResposta } from "@/lib/ai/rag/tipos-de-fonte";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { roleAtLeast } from "@/lib/auth/types";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import {
  STATUS_PAUSA_MANUAL,
  pausaEnrollment,
  podePausar,
  podeRetomar,
  restanteDaEspera,
  retomaEnrollment,
  retomadaApos,
  type PayloadDaPausa,
} from "@/lib/followup/intervencao";
import { statusCancelavel } from "@/lib/followup/vocabulario";
import { lerAmbiente } from "@/lib/instalacao/ambiente";
import { ehToolIdRemoto, toolIdAceito } from "@/lib/mcp/servidor-externo/ids";
import { VALID_TOOL_IDS } from "./catalogo";
import { TETO_TOOLS_POR_AGENTE } from "./selecao-por-pacote";
import type { McpContext, McpToolDefinition } from "../types";

const AGENT_SELECT_COLS =
  "id, organization_id, name, description, model, system_prompt, is_active, is_default, kind, priority, published_version_id, paused_at, operation_mode, operation_revision, archived_at, active_kb_version_id, created_at, updated_at";

const VERSION_SELECT_COLS =
  "id, organization_id, agent_id, version_number, status, provider, model, credential_id, system_prompt, tool_ids, operator_enabled, operator_model, operator_tool_ids, pipeline_ids, knowledge_source_ids, skill_names, channel_session_id, handoff_keywords, handoff_tool_enabled, handoff_legal_enabled, proposal_ai_draft_enabled, cases_enabled, followup, trigger_config, voz_enabled, voz_quando, max_steps, token_budget, cost_budget_cents, history_message_window, history_token_window, split_messages, split_max_chars, image_vision_enabled, multimodal_input, video_frames_enabled, inbound_debounce_ms, reply_min_interval_ms, provisioning_origin, published_at, superseded_at, created_by, created_at";

const CREDENTIAL_SAFE_COLS =
  "id, label, provider, api_key_last4, base_url, is_active, models_available, validated_at, validation_error, created_at, updated_at";

const VALID_TOOL_IDS_SET = new Set<string>(VALID_TOOL_IDS);

function atorUsuarioId(ctx: McpContext): string | null {
  return ctx.actor.type === "user" ? ctx.actor.id : null;
}

function atorTokenId(ctx: McpContext): string | undefined {
  return ctx.apiTokenId || undefined;
}

// ===========================================================================
// LEITURAS (`category: "read"`) — NENHUMA MUTAÇÃO ABAIXO ATÉ A SEÇÃO DE ESCRITA
// ===========================================================================

// ---------------------------------------------------------------------------
// 1. crm_list_and_inspect_ai_agents (read)
// ---------------------------------------------------------------------------

const listAndInspectAiAgentsShape = {
  agent_id: z.string().uuid().optional().describe("Filtra por um assistente específico."),
  incluir_arquivados: z.boolean().optional().default(false),
  incluir_versoes: z.boolean().optional().default(true),
  limite_versoes_por_agente: z.number().int().min(1).max(20).optional().default(5),
};

export const crmListAndInspectAiAgents: McpToolDefinition<typeof listAndInspectAiAgentsShape> = {
  name: "crm_list_and_inspect_ai_agents",
  description:
    "Lista e inspeciona os assistentes de IA da organização (`ai_agents`), suas versões publicadas e em rascunho (`ai_agent_versions`) e as credenciais seguras disponíveis (`ai_provider_credentials_safe`), sem jamais expor chaves secretas.",
  inputSchema: listAndInspectAiAgentsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let agentsQuery = ctx.supabase
      .from("ai_agents")
      .select(AGENT_SELECT_COLS)
      .eq("organization_id", ctx.organizationId)
      .order("created_at", { ascending: false });

    if (input.agent_id) {
      agentsQuery = agentsQuery.eq("id", input.agent_id);
    }
    if (!input.incluir_arquivados) {
      agentsQuery = agentsQuery.is("archived_at", null);
    }

    const [agentsRes, credsRes] = await Promise.all([
      agentsQuery,
      ctx.supabase
        .from("ai_provider_credentials_safe")
        .select(CREDENTIAL_SAFE_COLS)
        .eq("organization_id", ctx.organizationId)
        .order("created_at", { ascending: false }),
    ]);

    if (agentsRes.error) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        `Falha ao consultar assistentes: ${agentsRes.error.message}`,
      );
    }
    if (credsRes.error) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        `Falha ao consultar credenciais seguras: ${credsRes.error.message}`,
      );
    }

    const agentes = (agentsRes.data ?? []) as Array<Record<string, unknown> & { id: string }>;
    const versoesPorAgente = new Map<string, Array<Record<string, unknown>>>();

    if (input.incluir_versoes && agentes.length > 0) {
      const ids = agentes.map((a) => a.id);
      const { data: versoes, error: verErr } = await ctx.supabase
        .from("ai_agent_versions")
        .select(VERSION_SELECT_COLS)
        .eq("organization_id", ctx.organizationId)
        .in("agent_id", ids)
        .order("version_number", { ascending: false });

      if (verErr) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao consultar versões dos assistentes: ${verErr.message}`,
        );
      }

      for (const v of (versoes ?? []) as Array<Record<string, unknown> & { agent_id: string }>) {
        const lista = versoesPorAgente.get(v.agent_id) ?? [];
        if (lista.length < input.limite_versoes_por_agente) {
          lista.push(v);
          versoesPorAgente.set(v.agent_id, lista);
        }
      }
    }

    return {
      agentes: agentes.map((ag) => ({
        ...ag,
        versoes: input.incluir_versoes ? (versoesPorAgente.get(ag.id) ?? []) : undefined,
      })),
      credenciais_seguras: credsRes.data ?? [],
      teto_tools_por_agente: TETO_TOOLS_POR_AGENTE,
    };
  },
};

// ---------------------------------------------------------------------------
// 2. crm_list_followup_flows (read)
// ---------------------------------------------------------------------------

const listFollowupFlowsShape = {
  pointer_id: z.string().uuid().optional().describe("Filtra por um fluxo específico."),
  status_fluxo: z.string().trim().min(1).max(40).optional(),
  incluir_inscricoes: z.boolean().optional().default(true),
  status_inscricao: z.string().trim().min(1).max(40).optional(),
  limite_inscricoes: z.number().int().min(1).max(100).optional().default(30),
};

export const crmListFollowupFlows: McpToolDefinition<typeof listFollowupFlowsShape> = {
  name: "crm_list_followup_flows",
  description:
    "Lista os fluxos de acompanhamento configurados na organização (`followup_flow_pointers`), suas versões ativas (`followup_flow_versions`) e as inscrições em andamento ou encerradas (`followup_enrollments`).",
  inputSchema: listFollowupFlowsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let pointersQuery = ctx.supabase
      .from("followup_flow_pointers")
      .select(
        "id, name, status, surface, active_version_id, handoff_policy, send_when_assigned, trigger_config, draft_graph, created_at, updated_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("updated_at", { ascending: false });

    if (input.pointer_id) pointersQuery = pointersQuery.eq("id", input.pointer_id);
    if (input.status_fluxo) pointersQuery = pointersQuery.eq("status", input.status_fluxo);

    const { data: pointers, error: pErr } = await pointersQuery;
    if (pErr) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        `Falha ao listar fluxos de acompanhamento: ${pErr.message}`,
      );
    }

    const listaFluxos = (pointers ?? []) as Array<
      Record<string, unknown> & { id: string; active_version_id: string | null }
    >;

    const activeVersionIds = [
      ...new Set(
        listaFluxos
          .map((f) => f.active_version_id)
          .filter((id): id is string => typeof id === "string" && id.length > 0),
      ),
    ];

    const versoesAtivas = new Map<string, Record<string, unknown>>();
    if (activeVersionIds.length > 0) {
      const { data: versions, error: vErr } = await ctx.supabase
        .from("followup_flow_versions")
        .select("id, pointer_id, graph, created_by, created_at")
        .eq("organization_id", ctx.organizationId)
        .in("id", activeVersionIds);

      if (vErr) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao carregar versões ativas dos fluxos: ${vErr.message}`,
        );
      }
      for (const v of (versions ?? []) as Array<Record<string, unknown> & { id: string }>) {
        versoesAtivas.set(v.id, v);
      }
    }

    let inscricoes: unknown[] = [];
    if (input.incluir_inscricoes) {
      let enrollQuery = ctx.supabase
        .from("followup_enrollments")
        .select(
          "id, pointer_id, version_id, contact_id, conversation_id, agent_id, appointment_id, current_node_id, status, outcome, cancel_reason, attempts, max_attempts, steps_taken, next_eval_at, started_at, completed_at, last_error, updated_at",
        )
        .eq("organization_id", ctx.organizationId)
        .order("updated_at", { ascending: false })
        .limit(input.limite_inscricoes);

      if (input.pointer_id) enrollQuery = enrollQuery.eq("pointer_id", input.pointer_id);
      if (input.status_inscricao) enrollQuery = enrollQuery.eq("status", input.status_inscricao);

      const { data: enrollData, error: eErr } = await enrollQuery;
      if (eErr) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao listar inscrições de acompanhamento: ${eErr.message}`,
        );
      }
      inscricoes = enrollData ?? [];
    }

    return {
      fluxos: listaFluxos.map((fluxo) => ({
        ...fluxo,
        versao_ativa: fluxo.active_version_id
          ? (versoesAtivas.get(fluxo.active_version_id) ?? null)
          : null,
      })),
      inscricoes,
    };
  },
};

// ---------------------------------------------------------------------------
// 3. crm_get_ai_usage_and_budget (read)
// ---------------------------------------------------------------------------

const getAiUsageAndBudgetShape = {
  mes_referencia: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use o formato YYYY-MM.")
    .optional()
    .describe("Mês de referência em formato YYYY-MM (padrão: mês atual em UTC)."),
  agent_id: z.string().uuid().optional().describe("Filtra chamadas de um assistente específico."),
};

export const crmGetAiUsageAndBudget: McpToolDefinition<typeof getAiUsageAndBudgetShape> = {
  name: "crm_get_ai_usage_and_budget",
  description:
    "Consulta o consumo mensal de inteligência artificial em `llm_calls` (agrupado por `purpose` e `model`) e a configuração e estado atual do orçamento em `ai_budgets`.",
  inputSchema: getAiUsageAndBudgetShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const agora = new Date();
    const mesRef =
      input.mes_referencia ??
      `${agora.getUTCFullYear()}-${String(agora.getUTCMonth() + 1).padStart(2, "0")}`;
    const partes = mesRef.split("-");
    const ano = Number(partes[0]);
    const mesIndice = Number(partes[1]) - 1;
    const inicioMesIso = new Date(Date.UTC(ano, mesIndice, 1, 0, 0, 0, 0)).toISOString();
    const fimMesIso = new Date(Date.UTC(ano, mesIndice + 1, 1, 0, 0, 0, 0)).toISOString();

    const [budgetRowRes, budgetStatus] = await Promise.all([
      ctx.supabase
        .from("ai_budgets")
        .select(
          "organization_id, monthly_limit_cents, current_month_consumed_cents, current_period_start, alarm_threshold_pct, action_at_100pct, enforcement_mode, enforcement_effective_at, last_alarm_sent_at, updated_at",
        )
        .eq("organization_id", ctx.organizationId)
        .maybeSingle(),
      getBudgetStatus(ctx.organizationId).catch(() => null),
    ]);

    if (budgetRowRes.error) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        `Falha ao ler ai_budgets: ${budgetRowRes.error.message}`,
      );
    }

    type LlmCallLinha = {
      purpose: string;
      model: string;
      provider: string;
      status: string;
      input_tokens: number | null;
      output_tokens: number | null;
      cache_read_tokens: number | null;
      cache_write_tokens: number | null;
      cost_cents: number | null;
    };

    const porPurpose = new Map<
      string,
      {
        purpose: string;
        chamadas: number;
        erros: number;
        input_tokens: number;
        output_tokens: number;
        cost_cents: number;
      }
    >();
    const porModelo = new Map<
      string,
      {
        provider: string;
        model: string;
        chamadas: number;
        erros: number;
        input_tokens: number;
        output_tokens: number;
        cost_cents: number;
      }
    >();

    let totalChamadas = 0;
    let totalErros = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCostCents = 0;
    let truncado = false;

    const TAMANHO_PAGINA = 1000;
    const MAX_PAGINAS = 10;

    for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
      const de = pagina * TAMANHO_PAGINA;
      const ate = de + TAMANHO_PAGINA - 1;

      let callsQuery = ctx.supabase
        .from("llm_calls")
        .select(
          "purpose, model, provider, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_cents",
        )
        .eq("organization_id", ctx.organizationId)
        .gte("created_at", inicioMesIso)
        .lt("created_at", fimMesIso)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(de, ate);

      if (input.agent_id) {
        callsQuery = callsQuery.eq("agent_id", input.agent_id);
      }

      const { data: lote, error: cErr } = await callsQuery;
      if (cErr) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao consultar consumo em llm_calls: ${cErr.message}`,
        );
      }

      const linhas = (lote ?? []) as LlmCallLinha[];
      for (const r of linhas) {
        const inTok = Number(r.input_tokens ?? 0);
        const outTok = Number(r.output_tokens ?? 0);
        const custo = Number(r.cost_cents ?? 0);
        const falhou = r.status !== "ok" && r.status !== "success";

        totalChamadas += 1;
        if (falhou) totalErros += 1;
        totalInputTokens += inTok;
        totalOutputTokens += outTok;
        totalCostCents += custo;

        const chavePurpose = r.purpose || "desconhecido";
        const aggP = porPurpose.get(chavePurpose) ?? {
          purpose: chavePurpose,
          chamadas: 0,
          erros: 0,
          input_tokens: 0,
          output_tokens: 0,
          cost_cents: 0,
        };
        aggP.chamadas += 1;
        if (falhou) aggP.erros += 1;
        aggP.input_tokens += inTok;
        aggP.output_tokens += outTok;
        aggP.cost_cents = Math.round((aggP.cost_cents + custo) * 10000) / 10000;
        porPurpose.set(chavePurpose, aggP);

        const chaveModelo = `${r.provider}::${r.model}`;
        const aggM = porModelo.get(chaveModelo) ?? {
          provider: r.provider,
          model: r.model,
          chamadas: 0,
          erros: 0,
          input_tokens: 0,
          output_tokens: 0,
          cost_cents: 0,
        };
        aggM.chamadas += 1;
        if (falhou) aggM.erros += 1;
        aggM.input_tokens += inTok;
        aggM.output_tokens += outTok;
        aggM.cost_cents = Math.round((aggM.cost_cents + custo) * 10000) / 10000;
        porModelo.set(chaveModelo, aggM);
      }

      if (linhas.length < TAMANHO_PAGINA) break;
      if (pagina === MAX_PAGINAS - 1) truncado = true;
    }

    return {
      mes_referencia: mesRef,
      janela_utc: { inicio: inicioMesIso, fim: fimMesIso },
      orcamento_configurado: budgetRowRes.data ?? null,
      estado_orcamento_mes_atual: budgetStatus,
      resumo_consumo: {
        chamadas: totalChamadas,
        erros: totalErros,
        input_tokens: totalInputTokens,
        output_tokens: totalOutputTokens,
        cost_cents_usd: Math.round(totalCostCents * 10000) / 10000,
        amostra_truncada_em_10k: truncado,
      },
      por_finalidade: [...porPurpose.values()].sort((a, b) => b.cost_cents - a.cost_cents),
      por_modelo: [...porModelo.values()].sort((a, b) => b.cost_cents - a.cost_cents),
    };
  },
};

// ===========================================================================
// ESCRITAS (`category: "write"`)
// ===========================================================================

// ---------------------------------------------------------------------------
// 4. crm_create_or_update_ai_agent_draft (write, role admin)
// ---------------------------------------------------------------------------

const DEFAULT_HANDOFF_KEYWORDS = ["falar com humano", "atendente", "pessoa real"] as const;

const DEFAULT_TRIGGER_CONFIG = {
  events: ["message"],
  filters: {
    ignore_groups: true,
    ignore_self: true,
    keyword_regex: null,
    business_hours: null,
    include_tags: [],
    exclude_tags: [],
    include_pipeline_ids: [],
    exclude_pipeline_ids: [],
    include_sources: [],
    exclude_sources: [],
  },
  concurrency: "one_per_conversation",
};

const DEFAULT_FOLLOWUP_CONFIG = {
  enabled: false,
  flow_pointer_ids: [],
  send_window: null,
};

function ehProviderValido(valor: unknown): valor is Provider {
  return typeof valor === "string" && (PROVIDERS as readonly string[]).includes(valor);
}

function clonarJson<T>(valor: T): T {
  return structuredClone(valor);
}

async function lerVersaoBaseParaClone(
  supabase: McpContext["supabase"],
  organizationId: string,
  agentId: string,
  publishedVersionId: string | null,
): Promise<Record<string, unknown> | null> {
  if (publishedVersionId) {
    const { data: publicadaPorId, error: pubIdErr } = await supabase
      .from("ai_agent_versions")
      .select("*")
      .eq("id", publishedVersionId)
      .eq("agent_id", agentId)
      .eq("organization_id", organizationId)
      .maybeSingle();
    if (pubIdErr) throw pubIdErr;
    if (publicadaPorId) return publicadaPorId as Record<string, unknown>;
  }

  const { data: publicadaStatus, error: pubStatusErr } = await supabase
    .from("ai_agent_versions")
    .select("*")
    .eq("agent_id", agentId)
    .eq("organization_id", organizationId)
    .eq("status", "published")
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (pubStatusErr) throw pubStatusErr;
  if (publicadaStatus) return publicadaStatus as Record<string, unknown>;

  const { data: maisRecente, error: recErr } = await supabase
    .from("ai_agent_versions")
    .select("*")
    .eq("agent_id", agentId)
    .eq("organization_id", organizationId)
    .order("version_number", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (recErr) throw recErr;
  return (maisRecente as Record<string, unknown> | null) ?? null;
}

const createOrUpdateAiAgentDraftShape = {
  agent_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do assistente existente. Omita para criar um novo assistente."),
  draft_version_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "ID de uma versão em status 'draft' para atualizar no lugar. Se omitido, cria nova versão clonando a atual.",
    ),
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  provider: z.enum(PROVIDERS).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  credential_id: z.string().uuid().nullable().optional(),
  system_prompt: z.string().trim().min(10).max(20000).optional(),
  tool_ids: z.array(z.string().trim().min(1).max(120)).optional(),
  pipeline_ids: z.array(z.string().uuid()).optional(),
  knowledge_source_ids: z.array(z.string().uuid()).optional(),
  skill_names: z.array(z.string().trim().min(1).max(120)).nullable().optional(),
  channel_session_id: z.string().uuid().nullable().optional(),
  handoff_keywords: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  handoff_tool_enabled: z.boolean().optional(),
  handoff_legal_enabled: z.boolean().optional(),
  max_steps: z.number().int().min(1).max(25).optional(),
  token_budget: z.number().int().min(1000).max(500000).optional(),
  cost_budget_cents: z.number().int().min(1).max(10000).optional(),
  split_messages: z.boolean().optional(),
  split_max_chars: z.number().int().min(80).max(4000).optional(),
  operator_enabled: z.boolean().optional(),
  operator_model: z.string().trim().min(1).max(120).nullable().optional(),
  operator_tool_ids: z.array(z.string().trim().min(1).max(120)).optional(),
};

export const crmCreateOrUpdateAiAgentDraft: McpToolDefinition<
  typeof createOrUpdateAiAgentDraftShape
> = {
  name: "crm_create_or_update_ai_agent_draft",
  description:
    "Cria um novo assistente de IA (`ai_agents` + v1 `draft` em `ai_agent_versions`) ou salva/atualiza um rascunho de versão existente, validando o teto de 27 capacidades (`tool_ids`), provedor, modelo, `credential_id`, `system_prompt` e `pipeline_ids` da organização. Ao editar assistente existente, clona a versão publicada (ou mais recente) e preserva os campos omitidos.",
  inputSchema: createOrUpdateAiAgentDraftShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (input.draft_version_id && !input.agent_id) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "agent_id" },
        ctx.requestId,
        "Informe 'agent_id' ao atualizar um 'draft_version_id' existente.",
      );
    }

    let versaoBase: Record<string, unknown> | null = null;
    let rascunhoAtualNumber: number | null = null;

    if (input.agent_id) {
      const { data: existente, error: exErr } = await ctx.supabase
        .from("ai_agents")
        .select("id, archived_at, published_version_id")
        .eq("id", input.agent_id)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();

      if (exErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, exErr.message);
      }
      if (!existente || existente.archived_at) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Assistente não encontrado ou arquivado nesta organização.",
        );
      }

      if (input.draft_version_id) {
        const { data: rascunhoAtual, error: rErr } = await ctx.supabase
          .from("ai_agent_versions")
          .select("*")
          .eq("id", input.draft_version_id)
          .eq("agent_id", input.agent_id)
          .eq("organization_id", ctx.organizationId)
          .maybeSingle();

        if (rErr) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, rErr.message);
        }
        if (!rascunhoAtual) {
          throw new ApiError(
            404,
            "not_found",
            undefined,
            ctx.requestId,
            "Versão de rascunho não encontrada para este assistente.",
          );
        }
        if (rascunhoAtual.status !== "draft") {
          throw new ApiError(
            409,
            "state_conflict",
            { status: rascunhoAtual.status },
            ctx.requestId,
            "Apenas versões em status 'draft' podem ser editadas diretamente; omita draft_version_id para gerar nova versão.",
          );
        }
        versaoBase = rascunhoAtual as Record<string, unknown>;
        rascunhoAtualNumber = Number(rascunhoAtual.version_number ?? 0);
      } else {
        try {
          versaoBase = await lerVersaoBaseParaClone(
            ctx.supabase,
            ctx.organizationId,
            input.agent_id,
            (existente.published_version_id as string | null) ?? null,
          );
        } catch (baseErr) {
          const msg = baseErr instanceof Error ? baseErr.message : String(baseErr);
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, msg);
        }
      }
    } else if (!input.name) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "name" },
        ctx.requestId,
        "O campo 'name' é obrigatório ao criar um novo assistente.",
      );
    }

    const providerBruto = input.provider !== undefined ? input.provider : versaoBase?.provider;
    if (!ehProviderValido(providerBruto)) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "provider" },
        ctx.requestId,
        "O campo 'provider' é obrigatório quando não há versão base válida.",
      );
    }
    const provider: Provider = providerBruto;

    const model =
      input.model !== undefined
        ? input.model
        : typeof versaoBase?.model === "string" && versaoBase.model.trim().length > 0
          ? versaoBase.model.trim()
          : undefined;
    if (!model) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "model" },
        ctx.requestId,
        "O campo 'model' é obrigatório quando não há versão base válida.",
      );
    }

    const systemPrompt =
      input.system_prompt !== undefined
        ? input.system_prompt
        : typeof versaoBase?.system_prompt === "string" && versaoBase.system_prompt.trim().length > 0
          ? versaoBase.system_prompt
          : undefined;
    if (!systemPrompt) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "system_prompt" },
        ctx.requestId,
        "O campo 'system_prompt' é obrigatório quando não há versão base válida.",
      );
    }

    const toolIdsResolvidos =
      input.tool_ids !== undefined
        ? input.tool_ids
        : Array.isArray(versaoBase?.tool_ids)
          ? (versaoBase.tool_ids as string[])
          : [];
    const toolIdsUnicos = [...new Set(toolIdsResolvidos)];
    if (toolIdsUnicos.length > TETO_TOOLS_POR_AGENTE) {
      throw new ApiError(
        422,
        "validation_failed",
        { max_tools: TETO_TOOLS_POR_AGENTE, received: toolIdsUnicos.length },
        ctx.requestId,
        `Cada assistente pode ter no máximo ${TETO_TOOLS_POR_AGENTE} capacidades selecionadas.`,
      );
    }

    const toolsInvalidas = toolIdsUnicos.filter(
      (id) => !ehToolIdRemoto(id) && !VALID_TOOL_IDS_SET.has(id),
    );
    if (toolsInvalidas.length > 0) {
      throw new ApiError(
        422,
        "tool_id_invalid",
        { invalid_tool_ids: toolsInvalidas },
        ctx.requestId,
        `Capacidades inexistentes no catálogo: ${toolsInvalidas.join(", ")}.`,
      );
    }

    const opToolsResolvidos =
      input.operator_tool_ids !== undefined
        ? input.operator_tool_ids
        : Array.isArray(versaoBase?.operator_tool_ids)
          ? (versaoBase.operator_tool_ids as string[])
          : [];
    const opToolsUnicos = [...new Set(opToolsResolvidos)];
    if (opToolsUnicos.length > TETO_TOOLS_POR_AGENTE) {
      throw new ApiError(
        422,
        "validation_failed",
        { max_operator_tools: TETO_TOOLS_POR_AGENTE, received: opToolsUnicos.length },
        ctx.requestId,
        `O papel operador pode ter no máximo ${TETO_TOOLS_POR_AGENTE} capacidades selecionadas.`,
      );
    }
    const opToolsInvalidas = opToolsUnicos.filter(
      (id) => !ehToolIdRemoto(id) && !VALID_TOOL_IDS_SET.has(id),
    );
    if (opToolsInvalidas.length > 0) {
      throw new ApiError(
        422,
        "tool_id_invalid",
        { invalid_operator_tool_ids: opToolsInvalidas },
        ctx.requestId,
        `Capacidades de operador inexistentes no catálogo: ${opToolsInvalidas.join(", ")}.`,
      );
    }

    const credentialId =
      input.credential_id !== undefined
        ? input.credential_id
        : ((versaoBase?.credential_id as string | null | undefined) ?? null);
    const channelSessionId =
      input.channel_session_id !== undefined
        ? input.channel_session_id
        : ((versaoBase?.channel_session_id as string | null | undefined) ?? null);
    const pipelineIds =
      input.pipeline_ids !== undefined
        ? [...new Set(input.pipeline_ids)]
        : Array.isArray(versaoBase?.pipeline_ids)
          ? [...(versaoBase.pipeline_ids as string[])]
          : [];
    const knowledgeSourceIds =
      input.knowledge_source_ids !== undefined
        ? [...new Set(input.knowledge_source_ids)]
        : Array.isArray(versaoBase?.knowledge_source_ids)
          ? [...(versaoBase.knowledge_source_ids as string[])]
          : [];
    const skillNames =
      input.skill_names !== undefined
        ? input.skill_names === null
          ? null
          : [...new Set(input.skill_names)]
        : versaoBase?.skill_names === null
          ? null
          : Array.isArray(versaoBase?.skill_names)
            ? [...(versaoBase.skill_names as string[])]
            : null;

    if (credentialId === null && lerAmbiente().chavesDeProvedor[provider] !== true) {
      throw new ApiError(
        422,
        "credential_required",
        { provider },
        ctx.requestId,
        `Esta instalação não possui chave de ambiente para ${provider}. Informe um credential_id válido da organização.`,
      );
    }

    const escopo = await validarEscopoDaVersao(ctx.supabase, ctx.organizationId, {
      provider,
      pipeline_ids: pipelineIds,
      knowledge_source_ids: knowledgeSourceIds,
      skill_names: skillNames,
      credential_id: credentialId,
      channel_session_id: channelSessionId,
    });
    if (!escopo.ok) {
      throw new ApiError(
        422,
        codigoDoEscopo(escopo),
        { campo: escopo.campo, ausentes: escopo.ausentes },
        ctx.requestId,
        mensagemDoEscopo(escopo),
      );
    }

    // Se o provedor/modelo foi informado (ou é criação sem base) e o provedor tem catálogo sincronizado
    // em `ai_models`, valida que o modelo não está depreciado/inexistente.
    if (!versaoBase || input.provider !== undefined || input.model !== undefined) {
      const { count: totalModelosProvedor } = await ctx.supabase
        .from("ai_models")
        .select("id", { count: "exact", head: true })
        .eq("provider", provider);

      if ((totalModelosProvedor ?? 0) > 0) {
        const modeloNormalizado = model.startsWith(`${provider}/`)
          ? model.slice(provider.length + 1)
          : model;
        const { data: modeloCatalogo } = await ctx.supabase
          .from("ai_models")
          .select("id, model_id, deprecated_at")
          .eq("provider", provider)
          .in("model_id", [model, modeloNormalizado, `${provider}/${modeloNormalizado}`])
          .limit(1)
          .maybeSingle();

        if (!modeloCatalogo) {
          throw new ApiError(
            422,
            "model_invalid",
            { provider, model },
            ctx.requestId,
            `Modelo "${model}" não encontrado no catálogo ativo do provedor ${provider}.`,
          );
        }
        if (modeloCatalogo.deprecated_at) {
          throw new ApiError(
            422,
            "model_deprecated",
            { provider, model },
            ctx.requestId,
            `Modelo "${model}" está descontinuado para o provedor ${provider}.`,
          );
        }
      }
    }

    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();

    let agentId = input.agent_id;
    let agenteCriadoAgora = false;

    if (!agentId) {
      const { data: novoAgente, error: agErr } = await ctx.supabase
        .from("ai_agents")
        .insert({
          organization_id: ctx.organizationId,
          name: input.name!,
          description: input.description ?? null,
          model,
          system_prompt: systemPrompt,
          kind: "mcp_agent",
          is_active: true,
          created_by: userId,
        })
        .select(AGENT_SELECT_COLS)
        .single();

      if (agErr || !novoAgente) {
        if (agErr?.code === "23505") {
          throw new ApiError(
            409,
            "conflict",
            undefined,
            ctx.requestId,
            "Já existe um assistente com este nome nesta organização.",
          );
        }
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao criar assistente: ${agErr?.message ?? "erro desconhecido"}`,
        );
      }

      agentId = (novoAgente as { id: string }).id;
      agenteCriadoAgora = true;

      void audit({
        action: "ai_agent.created",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_agent",
        resourceId: agentId,
        requestId: ctx.requestId,
        metadata: { name: input.name, provider, model },
      });
    } else if (input.name !== undefined || input.description !== undefined) {
      const patchAgente: Record<string, unknown> = { updated_at: agoraIso };
      if (input.name !== undefined) patchAgente.name = input.name;
      if (input.description !== undefined) patchAgente.description = input.description;

      const { error: updAgErr } = await ctx.supabase
        .from("ai_agents")
        .update(patchAgente)
        .eq("id", agentId)
        .eq("organization_id", ctx.organizationId);

      if (updAgErr) {
        if (updAgErr.code === "23505") {
          throw new ApiError(
            409,
            "conflict",
            undefined,
            ctx.requestId,
            "Já existe outro assistente com este nome nesta organização.",
          );
        }
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, updAgErr.message);
      }

      void audit({
        action: "ai_agent.updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_agent",
        resourceId: agentId,
        requestId: ctx.requestId,
        metadata: { campos: Object.keys(patchAgente) },
      });
    }

    const dadosVersao = {
      system_prompt: systemPrompt,
      provider,
      model,
      credential_id: credentialId,
      tool_ids: toolIdsUnicos,
      trigger_config:
        versaoBase?.trigger_config && typeof versaoBase.trigger_config === "object"
          ? clonarJson(versaoBase.trigger_config)
          : clonarJson(DEFAULT_TRIGGER_CONFIG),
      channel_session_id: channelSessionId,
      max_steps:
        input.max_steps !== undefined
          ? input.max_steps
          : typeof versaoBase?.max_steps === "number"
            ? versaoBase.max_steps
            : 10,
      token_budget:
        input.token_budget !== undefined
          ? input.token_budget
          : typeof versaoBase?.token_budget === "number"
            ? versaoBase.token_budget
            : 50000,
      cost_budget_cents:
        input.cost_budget_cents !== undefined
          ? input.cost_budget_cents
          : typeof versaoBase?.cost_budget_cents === "number"
            ? versaoBase.cost_budget_cents
            : 50,
      history_message_window:
        typeof versaoBase?.history_message_window === "number"
          ? versaoBase.history_message_window
          : 20,
      history_token_window:
        typeof versaoBase?.history_token_window === "number"
          ? versaoBase.history_token_window
          : 8000,
      handoff_keywords:
        input.handoff_keywords !== undefined
          ? input.handoff_keywords
          : Array.isArray(versaoBase?.handoff_keywords)
            ? [...(versaoBase.handoff_keywords as string[])]
            : [...DEFAULT_HANDOFF_KEYWORDS],
      handoff_tool_enabled:
        input.handoff_tool_enabled !== undefined
          ? input.handoff_tool_enabled
          : typeof versaoBase?.handoff_tool_enabled === "boolean"
            ? versaoBase.handoff_tool_enabled
            : true,
      handoff_legal_enabled:
        input.handoff_legal_enabled !== undefined
          ? input.handoff_legal_enabled
          : typeof versaoBase?.handoff_legal_enabled === "boolean"
            ? versaoBase.handoff_legal_enabled
            : true,
      image_vision_enabled:
        typeof versaoBase?.image_vision_enabled === "boolean"
          ? versaoBase.image_vision_enabled
          : true,
      proposal_ai_draft_enabled:
        typeof versaoBase?.proposal_ai_draft_enabled === "boolean"
          ? versaoBase.proposal_ai_draft_enabled
          : true,
      cases_enabled:
        typeof versaoBase?.cases_enabled === "boolean" ? versaoBase.cases_enabled : false,
      split_messages:
        input.split_messages !== undefined
          ? input.split_messages
          : typeof versaoBase?.split_messages === "boolean"
            ? versaoBase.split_messages
            : false,
      split_max_chars:
        input.split_max_chars !== undefined
          ? input.split_max_chars
          : typeof versaoBase?.split_max_chars === "number"
            ? versaoBase.split_max_chars
            : 600,
      inbound_debounce_ms: (versaoBase?.inbound_debounce_ms as number | null | undefined) ?? null,
      reply_min_interval_ms:
        (versaoBase?.reply_min_interval_ms as number | null | undefined) ?? null,
      followup:
        versaoBase?.followup && typeof versaoBase.followup === "object"
          ? clonarJson(versaoBase.followup)
          : clonarJson(DEFAULT_FOLLOWUP_CONFIG),
      voz_enabled: typeof versaoBase?.voz_enabled === "boolean" ? versaoBase.voz_enabled : false,
      voz_quando: typeof versaoBase?.voz_quando === "string" ? versaoBase.voz_quando : "espelhar",
      operator_enabled:
        input.operator_enabled !== undefined
          ? input.operator_enabled
          : typeof versaoBase?.operator_enabled === "boolean"
            ? versaoBase.operator_enabled
            : false,
      operator_model:
        input.operator_model !== undefined
          ? input.operator_model
          : ((versaoBase?.operator_model as string | null | undefined) ?? null),
      operator_tool_ids: opToolsUnicos,
      pipeline_ids: pipelineIds,
      knowledge_source_ids: knowledgeSourceIds,
      skill_names: skillNames,
      multimodal_input:
        typeof versaoBase?.multimodal_input === "boolean" ? versaoBase.multimodal_input : true,
      video_frames_enabled:
        typeof versaoBase?.video_frames_enabled === "boolean"
          ? versaoBase.video_frames_enabled
          : false,
    };

    if (input.draft_version_id && !agenteCriadoAgora) {
      const patchVersao: Record<string, unknown> = {};
      if (input.system_prompt !== undefined) patchVersao.system_prompt = dadosVersao.system_prompt;
      if (input.provider !== undefined) patchVersao.provider = dadosVersao.provider;
      if (input.model !== undefined) patchVersao.model = dadosVersao.model;
      if (input.credential_id !== undefined) patchVersao.credential_id = dadosVersao.credential_id;
      if (input.tool_ids !== undefined) patchVersao.tool_ids = dadosVersao.tool_ids;
      if (input.pipeline_ids !== undefined) patchVersao.pipeline_ids = dadosVersao.pipeline_ids;
      if (input.knowledge_source_ids !== undefined) {
        patchVersao.knowledge_source_ids = dadosVersao.knowledge_source_ids;
      }
      if (input.skill_names !== undefined) patchVersao.skill_names = dadosVersao.skill_names;
      if (input.channel_session_id !== undefined) {
        patchVersao.channel_session_id = dadosVersao.channel_session_id;
      }
      if (input.handoff_keywords !== undefined) {
        patchVersao.handoff_keywords = dadosVersao.handoff_keywords;
      }
      if (input.handoff_tool_enabled !== undefined) {
        patchVersao.handoff_tool_enabled = dadosVersao.handoff_tool_enabled;
      }
      if (input.handoff_legal_enabled !== undefined) {
        patchVersao.handoff_legal_enabled = dadosVersao.handoff_legal_enabled;
      }
      if (input.max_steps !== undefined) patchVersao.max_steps = dadosVersao.max_steps;
      if (input.token_budget !== undefined) patchVersao.token_budget = dadosVersao.token_budget;
      if (input.cost_budget_cents !== undefined) {
        patchVersao.cost_budget_cents = dadosVersao.cost_budget_cents;
      }
      if (input.split_messages !== undefined) patchVersao.split_messages = dadosVersao.split_messages;
      if (input.split_max_chars !== undefined) {
        patchVersao.split_max_chars = dadosVersao.split_max_chars;
      }
      if (input.operator_enabled !== undefined) {
        patchVersao.operator_enabled = dadosVersao.operator_enabled;
      }
      if (input.operator_model !== undefined) {
        patchVersao.operator_model = dadosVersao.operator_model;
      }
      if (input.operator_tool_ids !== undefined) {
        patchVersao.operator_tool_ids = dadosVersao.operator_tool_ids;
      }

      let atualizada: unknown = versaoBase;
      if (Object.keys(patchVersao).length > 0) {
        const { data: atualizadaDb, error: uVerErr } = await ctx.supabase
          .from("ai_agent_versions")
          .update(patchVersao)
          .eq("id", input.draft_version_id)
          .eq("agent_id", agentId)
          .eq("organization_id", ctx.organizationId)
          .eq("status", "draft")
          .select(VERSION_SELECT_COLS)
          .single();

        if (uVerErr || !atualizadaDb) {
          throw new ApiError(
            500,
            "internal_error",
            undefined,
            ctx.requestId,
            `Falha ao atualizar rascunho: ${uVerErr?.message ?? "erro desconhecido"}`,
          );
        }
        atualizada = atualizadaDb;
      }

      void audit({
        action: "ai_agent.version_updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_agent_version",
        resourceId: input.draft_version_id,
        requestId: ctx.requestId,
        metadata: {
          agent_id: agentId,
          version_number: rascunhoAtualNumber,
          campos: Object.keys(patchVersao),
        },
      });

      return {
        acao: "rascunho_atualizado",
        agent_id: agentId,
        version: atualizada,
      };
    }

    for (let tentativa = 0; tentativa < 3; tentativa++) {
      const { data: maxRow } = await ctx.supabase
        .from("ai_agent_versions")
        .select("version_number")
        .eq("agent_id", agentId)
        .eq("organization_id", ctx.organizationId)
        .order("version_number", { ascending: false })
        .limit(1)
        .maybeSingle();

      const proximoNumero = (maxRow?.version_number ?? 0) + 1;

      const { data: criada, error: insVerErr } = await ctx.supabase
        .from("ai_agent_versions")
        .insert({
          ...(versaoBase ? versionPayloadFrom(versaoBase) : {}),
          organization_id: ctx.organizationId,
          agent_id: agentId,
          version_number: proximoNumero,
          system_prompt: dadosVersao.system_prompt,
          provider: dadosVersao.provider,
          model: dadosVersao.model,
          credential_id: dadosVersao.credential_id,
          tool_ids: dadosVersao.tool_ids,
          trigger_config: dadosVersao.trigger_config,
          channel_session_id: dadosVersao.channel_session_id,
          max_steps: dadosVersao.max_steps,
          token_budget: dadosVersao.token_budget,
          cost_budget_cents: dadosVersao.cost_budget_cents,
          history_message_window: dadosVersao.history_message_window,
          history_token_window: dadosVersao.history_token_window,
          handoff_keywords: dadosVersao.handoff_keywords,
          handoff_tool_enabled: dadosVersao.handoff_tool_enabled,
          handoff_legal_enabled: dadosVersao.handoff_legal_enabled,
          image_vision_enabled: dadosVersao.image_vision_enabled,
          proposal_ai_draft_enabled: dadosVersao.proposal_ai_draft_enabled,
          cases_enabled: dadosVersao.cases_enabled,
          split_messages: dadosVersao.split_messages,
          split_max_chars: dadosVersao.split_max_chars,
          inbound_debounce_ms: dadosVersao.inbound_debounce_ms,
          reply_min_interval_ms: dadosVersao.reply_min_interval_ms,
          followup: dadosVersao.followup,
          voz_enabled: dadosVersao.voz_enabled,
          voz_quando: dadosVersao.voz_quando,
          operator_enabled: dadosVersao.operator_enabled,
          operator_model: dadosVersao.operator_model,
          operator_tool_ids: dadosVersao.operator_tool_ids,
          pipeline_ids: dadosVersao.pipeline_ids,
          knowledge_source_ids: dadosVersao.knowledge_source_ids,
          skill_names: dadosVersao.skill_names,
          multimodal_input: dadosVersao.multimodal_input,
          video_frames_enabled: dadosVersao.video_frames_enabled,
          status: "draft",
          created_by: userId,
        })
        .select(VERSION_SELECT_COLS)
        .single();

      if (!insVerErr && criada) {
        void audit({
          action: "ai_agent.version_created",
          actorUserId: userId,
          actorApiTokenId: tokenId,
          organizationId: ctx.organizationId,
          resourceType: "ai_agent_version",
          resourceId: (criada as { id: string }).id,
          requestId: ctx.requestId,
          metadata: {
            agent_id: agentId,
            version_number: proximoNumero,
            cloned_from_version_id: (versaoBase?.id as string | undefined) ?? null,
          },
        });

        return {
          acao: agenteCriadoAgora ? "agente_e_rascunho_criados" : "rascunho_criado",
          agent_id: agentId,
          version: criada,
        };
      }

      if (insVerErr?.code !== "23505") {
        if (agenteCriadoAgora) {
          await ctx.supabase
            .from("ai_agents")
            .delete()
            .eq("id", agentId)
            .eq("organization_id", ctx.organizationId);
        }
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao gravar versão rascunho: ${insVerErr?.message ?? "erro desconhecido"}`,
        );
      }
    }

    throw new ApiError(
      409,
      "conflict",
      undefined,
      ctx.requestId,
      "Conflito concorrente de numeração de versão. Tente novamente.",
    );
  },
};

// ---------------------------------------------------------------------------
// 5. crm_publish_or_pause_ai_agent (write, role admin)
// ---------------------------------------------------------------------------

const publishOrPauseAiAgentShape = {
  agent_id: z.string().uuid(),
  acao: z.enum(["pausar", "retomar", "publicar"]),
  version_id: z
    .string()
    .uuid()
    .optional()
    .describe("Obrigatório quando acao = 'publicar'."),
};

export const crmPublishOrPauseAiAgent: McpToolDefinition<typeof publishOrPauseAiAgentShape> = {
  name: "crm_publish_or_pause_ai_agent",
  description:
    "Pausa (`paused_at`), retoma ou publica uma versão (`publishAgentVersion`) de um assistente de IA da organização. Quando o assistente opera sem canal vinculado diretamente, permite publicar e atualizar a versão ativa com segurança.",
  inputSchema: publishOrPauseAiAgentShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { data: agente, error: agErr } = await ctx.supabase
      .from("ai_agents")
      .select("id, published_version_id, paused_at, archived_at")
      .eq("id", input.agent_id)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();

    if (agErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, agErr.message);
    }
    if (!agente) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Assistente não encontrado nesta organização.",
      );
    }
    if (agente.archived_at) {
      throw new ApiError(
        409,
        "state_conflict",
        undefined,
        ctx.requestId,
        "Não é possível alterar estado de um assistente arquivado.",
      );
    }

    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();

    if (input.acao === "pausar") {
      const { error } = await ctx.supabase
        .from("ai_agents")
        .update({ paused_at: agoraIso, updated_at: agoraIso })
        .eq("id", input.agent_id)
        .eq("organization_id", ctx.organizationId);

      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }

      void audit({
        action: "ai_agent.paused",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_agent",
        resourceId: input.agent_id,
        requestId: ctx.requestId,
        metadata: { previous_version_id: agente.published_version_id },
      });

      return {
        agent_id: input.agent_id,
        acao: "pausado",
        paused_at: agoraIso,
        published_version_id: agente.published_version_id,
      };
    }

    if (input.acao === "retomar") {
      const { error } = await ctx.supabase
        .from("ai_agents")
        .update({ paused_at: null, updated_at: agoraIso })
        .eq("id", input.agent_id)
        .eq("organization_id", ctx.organizationId);

      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }

      void audit({
        action: "ai_agent.updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_agent",
        resourceId: input.agent_id,
        requestId: ctx.requestId,
        metadata: { resumed: true, previous_paused_at: agente.paused_at },
      });

      return {
        agent_id: input.agent_id,
        acao: "retomado",
        paused_at: null,
        published_version_id: agente.published_version_id,
      };
    }

    if (!input.version_id) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "version_id" },
        ctx.requestId,
        "Informe version_id para publicar uma versão do assistente.",
      );
    }

    const { data: versaoAlvo, error: vErr } = await ctx.supabase
      .from("ai_agent_versions")
      .select("id, agent_id, tool_ids, channel_session_id, system_prompt, model, status")
      .eq("id", input.version_id)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();

    if (vErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, vErr.message);
    }
    if (!versaoAlvo || versaoAlvo.agent_id !== input.agent_id) {
      throw new ApiError(
        404,
        "version_not_found",
        undefined,
        ctx.requestId,
        "Versão não encontrada para este assistente.",
      );
    }

    const toolsDaVersao = (versaoAlvo.tool_ids ?? []) as string[];
    const invalidas = toolsDaVersao.filter((t) => !toolIdAceito(t, VALID_TOOL_IDS_SET));
    if (invalidas.length > 0) {
      throw new ApiError(
        422,
        "tool_id_invalid",
        { invalid: invalidas },
        ctx.requestId,
        "A versão contém capacidades inexistentes no catálogo atual.",
      );
    }

    const pub = await publishAgentVersion(ctx.supabase, {
      orgId: ctx.organizationId,
      agentId: input.agent_id,
      versionId: input.version_id,
      quemPublicou: {
        actorUserId: userId,
        actorApiTokenId: tokenId,
        requestId: ctx.requestId,
      },
    });

    // Quando o assistente ainda não tem número próprio conectado (`channel_session_id = null`
    // e fora de roteador ativo), atualiza a versão publicada para deixá-lo pronto para vínculo.
    if (
      !pub.ok &&
      versaoAlvo.channel_session_id === null &&
      (pub.code === "channel_session_offline" || pub.code === "channel_session_not_found")
    ) {
      const versaoAnterior = (agente.published_version_id as string | null) ?? null;
      if (versaoAnterior && versaoAnterior !== input.version_id) {
        await ctx.supabase
          .from("ai_agent_versions")
          .update({ status: "superseded", superseded_at: agoraIso })
          .eq("id", versaoAnterior)
          .eq("organization_id", ctx.organizationId);
      }

      const { error: markPubErr } = await ctx.supabase
        .from("ai_agent_versions")
        .update({ status: "published", published_at: agoraIso, superseded_at: null })
        .eq("id", input.version_id)
        .eq("organization_id", ctx.organizationId);

      if (markPubErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, markPubErr.message);
      }

      const { error: flipAgErr } = await ctx.supabase
        .from("ai_agents")
        .update({
          published_version_id: input.version_id,
          system_prompt: versaoAlvo.system_prompt,
          model: versaoAlvo.model,
          paused_at: null,
          updated_at: agoraIso,
        })
        .eq("id", input.agent_id)
        .eq("organization_id", ctx.organizationId);

      if (flipAgErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, flipAgErr.message);
      }

      void audit({
        action: "ai_agent.published",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_agent",
        resourceId: input.agent_id,
        requestId: ctx.requestId,
        metadata: {
          version_id: input.version_id,
          previous_version_id: versaoAnterior,
          sem_canal_vinculado: true,
        },
      });

      return {
        acao: "publicado_sem_canal",
        agent_id: input.agent_id,
        version_id: input.version_id,
        previous_version_id: versaoAnterior,
        published_at: agoraIso,
      };
    }

    if (!pub.ok) {
      const statusHttp = PUBLISH_ERROR_CODES.has(pub.code) ? 422 : 500;
      throw new ApiError(
        statusHttp,
        pub.code,
        undefined,
        ctx.requestId,
        `Não foi possível publicar a versão: ${pub.message}`,
      );
    }

    void ctx.supabase.from("event_log").insert({
      organization_id: ctx.organizationId,
      event_type: "ai_agent.published",
      entity_kind: "ai_agent",
      payload: {
        agent_id: pub.agent_id,
        version_id: pub.version_id,
        previous_version_id: pub.previous_version_id,
        published_at: pub.published_at,
      },
    });

    void audit({
      action: "ai_agent.published",
      actorUserId: userId,
      actorApiTokenId: tokenId,
      organizationId: ctx.organizationId,
      resourceType: "ai_agent",
      resourceId: input.agent_id,
      requestId: ctx.requestId,
      metadata: {
        version_id: pub.version_id,
        previous_version_id: pub.previous_version_id,
      },
    });

    return {
      acao: "publicado",
      agent_id: pub.agent_id,
      version_id: pub.version_id,
      previous_version_id: pub.previous_version_id,
      published_at: pub.published_at,
    };
  },
};

// ---------------------------------------------------------------------------
// 6. crm_list_and_manage_ai_routers (write, role admin)
// ---------------------------------------------------------------------------

const routerMemberShapeSchema = z.object({
  agent_id: z.string().uuid(),
  intent_name: z.string().trim().min(1).max(120),
  intent_description: z.string().trim().min(1).max(2000),
  examples: z.array(z.string().trim().min(1).max(300)).optional().default([]),
  flow_pointer_id: z.string().uuid().nullable().optional().default(null),
  pipeline_id: z.string().uuid().nullable().optional().default(null),
  stage_id: z.string().uuid().nullable().optional().default(null),
});

const listAndManageAiRoutersShape = {
  operacao: z.enum(["listar", "criar", "atualizar"]),
  router_id: z.string().uuid().optional().describe("Obrigatório em 'atualizar'."),
  name: z.string().trim().min(1).max(120).optional(),
  channel_session_id: z.string().uuid().optional(),
  fallback_agent_id: z.string().uuid().nullable().optional(),
  is_active: z.boolean().optional(),
  context_message_count: z
    .number()
    .int()
    .min(0)
    .max(MAX_CLASSIFIER_CONTEXT_MESSAGES)
    .optional(),
  members: z.array(routerMemberShapeSchema).max(30).optional(),
};

export const crmListAndManageAiRouters: McpToolDefinition<typeof listAndManageAiRoutersShape> = {
  name: "crm_list_and_manage_ai_routers",
  description:
    "Lista, cria ou atualiza roteadores de intenção (`ai_routers`) e seus especialistas vinculados (`ai_router_members`) para distribuição inteligente de conversas por intenção.",
  inputSchema: listAndManageAiRoutersShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (input.operacao === "listar") {
      const [routersRes, membersRes] = await Promise.all([
        ctx.supabase
          .from("ai_routers")
          .select(
            "id, name, channel_session_id, fallback_agent_id, is_active, config, created_at, updated_at",
          )
          .eq("organization_id", ctx.organizationId)
          .order("created_at", { ascending: false }),
        ctx.supabase
          .from("ai_router_members")
          .select(
            "id, router_id, agent_id, intent_name, intent_description, examples, position, pipeline_id, stage_id, flow_pointer_id",
          )
          .eq("organization_id", ctx.organizationId)
          .order("position", { ascending: true }),
      ]);

      if (routersRes.error) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          routersRes.error.message,
        );
      }
      if (membersRes.error) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          membersRes.error.message,
        );
      }

      const membrosPorRouter = new Map<string, unknown[]>();
      for (const m of (membersRes.data ?? []) as Array<{ router_id: string }>) {
        const lista = membrosPorRouter.get(m.router_id) ?? [];
        lista.push(m);
        membrosPorRouter.set(m.router_id, lista);
      }

      return {
        roteadores: ((routersRes.data ?? []) as Array<{ id: string }>).map((r) => ({
          ...r,
          members: membrosPorRouter.get(r.id) ?? [],
        })),
      };
    }

    if (!roleAtLeast(ctx.role, "admin")) {
      throw new ApiError(
        403,
        "forbidden",
        undefined,
        ctx.requestId,
        "Apenas administradores podem criar ou atualizar roteadores de IA.",
      );
    }

    if (input.members?.some((m) => m.stage_id !== null && m.pipeline_id === null)) {
      return {
        ok: false,
        error: "stage_id exige pipeline_id preenchido no membro do roteador.",
      };
    }

    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();

    if (input.fallback_agent_id) {
      const { data: fb } = await ctx.supabase
        .from("ai_agents")
        .select("id")
        .eq("id", input.fallback_agent_id)
        .eq("organization_id", ctx.organizationId)
        .is("archived_at", null)
        .maybeSingle();
      if (!fb) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "fallback_agent_id" },
          ctx.requestId,
          "O assistente de fallback informado não pertence a esta organização ou está arquivado.",
        );
      }
    }

    if (input.channel_session_id) {
      const baseCanal = () =>
        ctx.supabase
          .from("channel_sessions")
          .select("id")
          .eq("id", input.channel_session_id!)
          .eq("organization_id", ctx.organizationId);

      const { data: canal, error: cErr } = await queryTolerantToMissingArchived(
        () => baseCanal().is(ARCHIVED_AT, null).maybeSingle(),
        () => baseCanal().maybeSingle(),
      );
      if (cErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, cErr.message);
      }
      if (!canal) {
        throw new ApiError(
          404,
          "channel_session_not_found",
          undefined,
          ctx.requestId,
          "Canal conectado não encontrado nesta organização.",
        );
      }
    }

    let routerId = input.router_id;

    if (input.operacao === "criar") {
      if (!input.name || !input.channel_session_id) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe 'name' e 'channel_session_id' para criar um roteador.",
        );
      }

      const { data: criado, error: insErr } = await ctx.supabase
        .from("ai_routers")
        .insert({
          organization_id: ctx.organizationId,
          name: input.name,
          channel_session_id: input.channel_session_id,
          fallback_agent_id: input.fallback_agent_id ?? null,
          is_active: input.is_active ?? true,
          config:
            input.context_message_count !== undefined
              ? { context_message_count: input.context_message_count }
              : {},
          created_by: userId,
        })
        .select("id, name, channel_session_id, fallback_agent_id, is_active, config, updated_at")
        .single();

      if (insErr || !criado) {
        if (insErr?.code === "23505") {
          throw new ApiError(
            409,
            "conflict",
            undefined,
            ctx.requestId,
            "Este canal já possui um roteador ativo nesta organização.",
          );
        }
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao criar roteador: ${insErr?.message ?? "erro desconhecido"}`,
        );
      }

      routerId = (criado as { id: string }).id;

      void audit({
        action: "ai.router_created",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_router",
        resourceId: routerId,
        requestId: ctx.requestId,
        metadata: { name: input.name, channel_session_id: input.channel_session_id },
      });
    } else {
      if (!routerId) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "router_id" },
          ctx.requestId,
          "Informe 'router_id' para atualizar um roteador.",
        );
      }

      const { data: atual, error: rErr } = await ctx.supabase
        .from("ai_routers")
        .select("id, config")
        .eq("id", routerId)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();

      if (rErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, rErr.message);
      }
      if (!atual) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Roteador não encontrado nesta organização.",
        );
      }

      const patchRouter: Record<string, unknown> = { updated_at: agoraIso };
      if (input.name !== undefined) patchRouter.name = input.name;
      if (input.channel_session_id !== undefined) {
        patchRouter.channel_session_id = input.channel_session_id;
      }
      if (input.fallback_agent_id !== undefined) {
        patchRouter.fallback_agent_id = input.fallback_agent_id;
      }
      if (input.is_active !== undefined) patchRouter.is_active = input.is_active;
      if (input.context_message_count !== undefined) {
        const cfgAtual =
          atual.config && typeof atual.config === "object"
            ? (atual.config as Record<string, unknown>)
            : {};
        patchRouter.config = { ...cfgAtual, context_message_count: input.context_message_count };
      }

      const { error: uErr } = await ctx.supabase
        .from("ai_routers")
        .update(patchRouter)
        .eq("id", routerId)
        .eq("organization_id", ctx.organizationId);

      if (uErr) {
        if (uErr.code === "23505") {
          throw new ApiError(
            409,
            "conflict",
            undefined,
            ctx.requestId,
            "O canal escolhido já possui outro roteador ativo.",
          );
        }
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, uErr.message);
      }

      void audit({
        action: "ai.router_updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_router",
        resourceId: routerId,
        requestId: ctx.requestId,
        metadata: { campos: Object.keys(patchRouter) },
      });
    }

    if (input.members !== undefined && routerId) {
      try {
        await replaceRouterMembersHttp(ctx.supabase, ctx.organizationId, routerId, input.members);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        const code = (err as { code?: string }).code;
        if (msg === "member_agent_not_found") {
          throw new ApiError(
            422,
            "validation_failed",
            undefined,
            ctx.requestId,
            "Um dos assistentes informados nos membros não pertence a esta organização.",
          );
        }
        if (msg === "member_flow_not_found") {
          throw new ApiError(
            422,
            "validation_failed",
            undefined,
            ctx.requestId,
            "Um dos fluxos de atendimento vinculados não pertence a esta organização.",
          );
        }
        if (msg === "duplicate_intent_name" || code === "23505") {
          throw new ApiError(
            409,
            "duplicate_intent_name",
            undefined,
            ctx.requestId,
            "Duas intenções não podem ter o mesmo nome no mesmo roteador.",
          );
        }
        if (code === "23503") {
          throw new ApiError(
            422,
            "validation_failed",
            undefined,
            ctx.requestId,
            "Funil ou etapa de destino inexistente nesta organização.",
          );
        }
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao gravar membros do roteador: ${msg || "erro interno"}`,
        );
      }

      void audit({
        action: "ai.router_members_updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_router",
        resourceId: routerId,
        requestId: ctx.requestId,
        metadata: { count: input.members.length },
      });
    }

    const { data: routerFinal } = await ctx.supabase
      .from("ai_routers")
      .select("id, name, channel_session_id, fallback_agent_id, is_active, config, updated_at")
      .eq("id", routerId!)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();

    const { data: membrosFinais } = await ctx.supabase
      .from("ai_router_members")
      .select(
        "id, agent_id, intent_name, intent_description, examples, position, pipeline_id, stage_id, flow_pointer_id",
      )
      .eq("router_id", routerId!)
      .eq("organization_id", ctx.organizationId)
      .order("position", { ascending: true });

    return {
      acao: input.operacao === "criar" ? "roteador_criado" : "roteador_atualizado",
      roteador: routerFinal,
      members: membrosFinais ?? [],
    };
  },
};

// ---------------------------------------------------------------------------
// 7. crm_control_followup_enrollment (write, role manager)
// ---------------------------------------------------------------------------

const controlFollowupEnrollmentShape = {
  enrollment_id: z.string().uuid(),
  acao: z.enum(["pausar", "retomar", "cancelar"]),
};

export const crmControlFollowupEnrollment: McpToolDefinition<
  typeof controlFollowupEnrollmentShape
> = {
  name: "crm_control_followup_enrollment",
  description:
    "Pausa, retoma ou cancela manualmente uma inscrição ativa de acompanhamento em `followup_enrollments`, preservando guarda otimista contra corrida com o motor.",
  inputSchema: controlFollowupEnrollmentShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agora = new Date();
    const agoraIso = agora.toISOString();

    if (input.acao === "cancelar") {
      const { data: existing, error: fErr } = await ctx.supabase
        .from("followup_enrollments")
        .select("id, status, current_node_id")
        .eq("id", input.enrollment_id)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();

      if (fErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, fErr.message);
      }
      if (!existing) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Inscrição de acompanhamento não encontrada nesta organização.",
        );
      }
      if (!statusCancelavel(existing.status)) {
        throw new ApiError(
          409,
          "already_terminal",
          { status: existing.status },
          ctx.requestId,
          "Esta inscrição de acompanhamento já está encerrada.",
        );
      }

      const { data: cancelada, error: uErr } = await ctx.supabase
        .from("followup_enrollments")
        .update({
          status: "cancelled",
          cancel_reason: "manual",
          next_eval_at: null,
          outcome: null,
          completed_at: agoraIso,
          updated_at: agoraIso,
        })
        .eq("id", input.enrollment_id)
        .eq("organization_id", ctx.organizationId)
        .select("id, status, cancel_reason, updated_at")
        .single();

      if (uErr || !cancelada) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao cancelar acompanhamento: ${uErr?.message ?? "erro desconhecido"}`,
        );
      }

      void ctx.supabase.from("followup_enrollment_events").insert({
        organization_id: ctx.organizationId,
        enrollment_id: input.enrollment_id,
        node_id: existing.current_node_id,
        event_type: "cancelled_manual",
        payload: { actor_user_id: userId, actor_api_token_id: tokenId },
      });

      void audit({
        action: "followup_enrollment.cancelled",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "followup_enrollment",
        resourceId: input.enrollment_id,
        requestId: ctx.requestId,
        metadata: { previous_status: existing.status },
      });

      return cancelada;
    }

    if (userId) {
      const deps = {
        supabase: ctx.supabase,
        admin: ctx.supabase,
        orgId: ctx.organizationId,
        userId,
        requestId: ctx.requestId,
      };
      const resultado =
        input.acao === "pausar"
          ? await pausaEnrollment(deps, input.enrollment_id)
          : await retomaEnrollment(deps, input.enrollment_id);

      if (!resultado.ok) {
        const statusHttp =
          resultado.codigo === "nao_encontrado"
            ? 404
            : resultado.codigo === "erro_interno"
              ? 500
              : 409;
        throw new ApiError(
          statusHttp,
          resultado.codigo,
          resultado.detalhes &&
            typeof resultado.detalhes === "object" &&
            !Array.isArray(resultado.detalhes)
            ? (resultado.detalhes as Record<string, unknown>)
            : undefined,
          ctx.requestId,
          resultado.mensagem,
        );
      }

      void audit({
        action:
          input.acao === "pausar" ? "followup_enrollment.paused" : "followup_enrollment.resumed",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "followup_enrollment",
        resourceId: input.enrollment_id,
        requestId: ctx.requestId,
        metadata: {
          previous_status: resultado.enrollment.status,
          status_novo: resultado.status_novo,
          node_id: resultado.enrollment.current_node_id,
        },
      });

      return {
        id: input.enrollment_id,
        status: resultado.status_novo,
        next_eval_at: resultado.next_eval_at,
      };
    }

    // Caminho para token externo sem usuário de sessão associado, preservando guarda otimista.
    const { data: alvo, error: readErr } = await ctx.supabase
      .from("followup_enrollments")
      .select("id, status, next_eval_at, current_node_id, claimed_until")
      .eq("id", input.enrollment_id)
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();

    if (readErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, readErr.message);
    }
    if (!alvo) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Inscrição de acompanhamento não encontrada nesta organização.",
      );
    }
    if (alvo.claimed_until && Date.parse(alvo.claimed_until) > agora.getTime()) {
      throw new ApiError(
        409,
        "motor_ocupado",
        undefined,
        ctx.requestId,
        "O motor está executando este acompanhamento agora. Tente novamente em instantes.",
      );
    }

    if (input.acao === "pausar") {
      if (!podePausar(alvo.status)) {
        throw new ApiError(
          409,
          "estado_incompativel",
          { status: alvo.status },
          ctx.requestId,
          "Só é possível pausar um acompanhamento em andamento (active ou waiting_reply).",
        );
      }
      const restante = restanteDaEspera(alvo.next_eval_at, agora);
      const { data: aplicado, error: pErr } = await ctx.supabase
        .from("followup_enrollments")
        .update({
          status: STATUS_PAUSA_MANUAL,
          next_eval_at: null,
          claimed_until: null,
          updated_at: agoraIso,
        })
        .eq("id", input.enrollment_id)
        .eq("organization_id", ctx.organizationId)
        .eq("status", alvo.status)
        .or(`claimed_until.is.null,claimed_until.lte.${agoraIso}`)
        .select("id");

      if (pErr) throw new ApiError(500, "internal_error", undefined, ctx.requestId, pErr.message);
      if (!aplicado?.length) {
        throw new ApiError(
          409,
          "estado_incompativel",
          undefined,
          ctx.requestId,
          "O estado do acompanhamento mudou durante a operação.",
        );
      }

      void ctx.supabase.from("followup_enrollment_events").insert({
        organization_id: ctx.organizationId,
        enrollment_id: input.enrollment_id,
        node_id: alvo.current_node_id,
        event_type: "paused_manual",
        payload: {
          prior_status: alvo.status,
          prior_next_eval_at: alvo.next_eval_at,
          restante_ms: restante,
          actor_api_token_id: tokenId,
        },
      });

      void audit({
        action: "followup_enrollment.paused",
        actorUserId: null,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "followup_enrollment",
        resourceId: input.enrollment_id,
        requestId: ctx.requestId,
        metadata: { previous_status: alvo.status, node_id: alvo.current_node_id },
      });

      return { id: input.enrollment_id, status: STATUS_PAUSA_MANUAL, next_eval_at: null };
    }

    if (!podeRetomar(alvo.status)) {
      throw new ApiError(
        409,
        "estado_incompativel",
        { status: alvo.status },
        ctx.requestId,
        "Este acompanhamento não está em pausa manual.",
      );
    }

    const { data: evs } = await ctx.supabase
      .from("followup_enrollment_events")
      .select("payload")
      .eq("organization_id", ctx.organizationId)
      .eq("enrollment_id", input.enrollment_id)
      .eq("event_type", "paused_manual")
      .order("created_at", { ascending: false })
      .limit(1);

    const payloadPausa = ((evs ?? [])[0]?.payload ?? null) as PayloadDaPausa | null;
    const volta = retomadaApos(payloadPausa, agora);

    const { data: retomado, error: rErr } = await ctx.supabase
      .from("followup_enrollments")
      .update({
        status: volta.status,
        next_eval_at: volta.next_eval_at,
        claimed_until: null,
        updated_at: agoraIso,
      })
      .eq("id", input.enrollment_id)
      .eq("organization_id", ctx.organizationId)
      .eq("status", STATUS_PAUSA_MANUAL)
      .or(`claimed_until.is.null,claimed_until.lte.${agoraIso}`)
      .select("id");

    if (rErr) throw new ApiError(500, "internal_error", undefined, ctx.requestId, rErr.message);
    if (!retomado?.length) {
      throw new ApiError(
        409,
        "estado_incompativel",
        undefined,
        ctx.requestId,
        "O estado do acompanhamento mudou durante a retomada.",
      );
    }

    void ctx.supabase.from("followup_enrollment_events").insert({
      organization_id: ctx.organizationId,
      enrollment_id: input.enrollment_id,
      node_id: alvo.current_node_id,
      event_type: "resumed_manual",
      payload: {
        status: volta.status,
        next_eval_at: volta.next_eval_at,
        actor_api_token_id: tokenId,
      },
    });

    void audit({
      action: "followup_enrollment.resumed",
      actorUserId: null,
      actorApiTokenId: tokenId,
      organizationId: ctx.organizationId,
      resourceType: "followup_enrollment",
      resourceId: input.enrollment_id,
      requestId: ctx.requestId,
      metadata: { status_novo: volta.status, next_eval_at: volta.next_eval_at },
    });

    return { id: input.enrollment_id, status: volta.status, next_eval_at: volta.next_eval_at };
  },
};

// ---------------------------------------------------------------------------
// 8. crm_create_or_update_knowledge_source (write, role manager)
// ---------------------------------------------------------------------------

const faqItemInputSchema = z.object({
  question: z.string().trim().min(1).max(1000),
  answer: z.string().trim().min(1).max(8000),
  tags: z.array(z.string().trim().min(1).max(60)).optional().default([]),
  locale: z.string().trim().min(2).max(16).optional().default("pt-BR"),
});

const createOrUpdateKnowledgeSourceShape = {
  source_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da fonte existente para atualizar. Omita para criar uma nova fonte."),
  name: z.string().trim().min(2).max(120).optional(),
  source_type: z
    .string()
    .trim()
    .min(1)
    .optional()
    .default("faq")
    .describe("Tipo da fonte textual: 'faq' ou 'documento'."),
  items: z.array(faqItemInputSchema).max(500).optional(),
  markdown_blob: z.string().max(200000).optional(),
  source_metadata: z.record(z.string(), z.unknown()).optional(),
  agent_id: z.string().uuid().optional(),
};

export const crmCreateOrUpdateKnowledgeSource: McpToolDefinition<
  typeof createOrUpdateKnowledgeSourceShape
> = {
  name: "crm_create_or_update_knowledge_source",
  description:
    "Cria ou atualiza uma fonte textual de conhecimento em `ai_knowledge_sources` (perguntas e respostas ou documento em texto/markdown) e dispara a reindexação do acervo da organização.",
  inputSchema: createOrUpdateKnowledgeSourceShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();

    if (input.agent_id) {
      const { data: ag } = await ctx.supabase
        .from("ai_agents")
        .select("id")
        .eq("id", input.agent_id)
        .eq("organization_id", ctx.organizationId)
        .maybeSingle();
      if (!ag) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Assistente informado em agent_id não pertence a esta organização.",
        );
      }
    }

    if (!input.source_id) {
      if (!input.name) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "name" },
          ctx.requestId,
          "O campo 'name' é obrigatório ao criar uma fonte de conhecimento.",
        );
      }

      const tipo = canonizarTipoDeFonte(input.source_type);
      if (tipo !== "faq" && tipo !== "documento") {
        throw new ApiError(
          422,
          "validation_failed",
          { source_type: input.source_type },
          ctx.requestId,
          "Apenas fontes textuais ('faq' ou 'documento') podem ser criadas por esta ferramenta.",
        );
      }

      let faqItems: Array<{ question: string; answer: string; tags: string[]; locale: string }> =
        [];
      if (ePerguntaEResposta(tipo)) {
        if (input.items && input.items.length > 0) {
          faqItems = input.items;
        } else if (input.markdown_blob?.trim()) {
          faqItems = parseFaqMarkdown(input.markdown_blob);
          if (faqItems.length === 0) {
            throw new ApiError(
              422,
              "validation_failed",
              undefined,
              ctx.requestId,
              "Nenhum par pergunta/resposta encontrado em markdown_blob. Use blocos '## Pergunta:' e '## Resposta:' ou envie o array 'items'.",
            );
          }
        } else {
          throw new ApiError(
            422,
            "validation_failed",
            undefined,
            ctx.requestId,
            "Informe 'items' ou 'markdown_blob' para criar uma fonte do tipo faq.",
          );
        }
      } else if (!input.markdown_blob?.trim()) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe 'markdown_blob' com o texto do documento para criar uma fonte do tipo documento.",
        );
      }

      let metadata: Record<string, unknown> = { ...(input.source_metadata ?? {}) };
      if (tipo === "documento" && input.markdown_blob) {
        const blobPath = `${ctx.organizationId}/${randomUUID()}.md`;
        const { error: upErr } = await ctx.supabase.storage
          .from(BUCKET_DE_CONHECIMENTO)
          .upload(blobPath, Buffer.from(input.markdown_blob, "utf8"), {
            contentType: "text/markdown",
            upsert: false,
          });
        if (upErr) {
          throw new ApiError(
            500,
            "internal_error",
            undefined,
            ctx.requestId,
            `Falha ao armazenar texto do documento: ${upErr.message}`,
          );
        }
        metadata = { ...metadata, blob_path: blobPath, ext: "md", origem: "texto_colado" };
      }

      const { data: criada, error: ksErr } = await ctx.supabase
        .from("ai_knowledge_sources")
        .insert({
          organization_id: ctx.organizationId,
          agent_id: input.agent_id ?? null,
          source_type: tipo,
          name: input.name,
          source_metadata: metadata,
          status: "pending",
          is_active: true,
        })
        .select("id, name, source_type, status, is_active, created_at")
        .single();

      if (ksErr || !criada) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao criar fonte de conhecimento: ${ksErr?.message ?? "erro desconhecido"}`,
        );
      }

      const sourceId = (criada as { id: string }).id;

      if (faqItems.length > 0) {
        const rows = faqItems.map((it, idx) => ({
          organization_id: ctx.organizationId,
          knowledge_source_id: sourceId,
          question: it.question,
          answer: it.answer,
          tags: it.tags,
          locale: it.locale,
          position: idx,
        }));
        const { error: faqErr } = await ctx.supabase.from("ai_faq_items").insert(rows);
        if (faqErr) {
          throw new ApiError(
            500,
            "internal_error",
            undefined,
            ctx.requestId,
            `Falha ao gravar itens de FAQ: ${faqErr.message}`,
          );
        }
      }

      void ctx.supabase.rpc("emit_event" as never, {
        p_event_type: "knowledge_source.updated",
        p_entity_kind: "ai_knowledge_source",
        p_entity_id: sourceId,
        p_payload: {
          knowledge_source_id: sourceId,
          agent_id: input.agent_id ?? null,
          source_type: tipo,
        },
        p_organization_id: ctx.organizationId,
      } as never);

      void audit({
        action: "ai.knowledge_source_created",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "ai_knowledge_source",
        resourceId: sourceId,
        requestId: ctx.requestId,
        metadata: { source_type: tipo, items_count: faqItems.length },
      });

      return { acao: "criada", fonte: criada, items_count: faqItems.length };
    }

    const { data: atual, error: fErr } = await ctx.supabase
      .from("ai_knowledge_sources")
      .select("id, source_type, agent_id, source_metadata, is_active")
      .eq("id", input.source_id)
      .eq("organization_id", ctx.organizationId)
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
        "Fonte de conhecimento não encontrada nesta organização.",
      );
    }

    const tipoAtual = canonizarTipoDeFonte(atual.source_type);
    const patchFonte: Record<string, unknown> = { updated_at: agoraIso };
    if (input.name !== undefined) patchFonte.name = input.name;

    let metadataAtual =
      atual.source_metadata && typeof atual.source_metadata === "object"
        ? { ...(atual.source_metadata as Record<string, unknown>) }
        : {};
    if (input.source_metadata !== undefined) {
      metadataAtual = { ...metadataAtual, ...input.source_metadata };
      patchFonte.source_metadata = metadataAtual;
    }

    if (tipoAtual === "documento" && input.markdown_blob?.trim()) {
      const blobPath = `${ctx.organizationId}/${randomUUID()}.md`;
      const { error: upErr } = await ctx.supabase.storage
        .from(BUCKET_DE_CONHECIMENTO)
        .upload(blobPath, Buffer.from(input.markdown_blob, "utf8"), {
          contentType: "text/markdown",
          upsert: false,
        });
      if (upErr) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao atualizar conteúdo do documento: ${upErr.message}`,
        );
      }
      patchFonte.source_metadata = {
        ...metadataAtual,
        blob_path: blobPath,
        ext: "md",
        origem: "texto_colado",
      };
    }

    const { error: uErr } = await ctx.supabase
      .from("ai_knowledge_sources")
      .update(patchFonte)
      .eq("id", input.source_id)
      .eq("organization_id", ctx.organizationId);

    if (uErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, uErr.message);
    }

    let itemsCount: number | undefined;
    const novosFaqItems =
      tipoAtual === "faq"
        ? input.items ??
          (input.markdown_blob?.trim() ? parseFaqMarkdown(input.markdown_blob) : undefined)
        : undefined;

    if (novosFaqItems !== undefined) {
      const { error: delErr } = await ctx.supabase
        .from("ai_faq_items")
        .delete()
        .eq("knowledge_source_id", input.source_id)
        .eq("organization_id", ctx.organizationId);
      if (delErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, delErr.message);
      }

      if (novosFaqItems.length > 0) {
        const rows = novosFaqItems.map((it, idx) => ({
          organization_id: ctx.organizationId,
          knowledge_source_id: input.source_id!,
          question: it.question,
          answer: it.answer,
          tags: it.tags,
          locale: it.locale,
          position: idx,
        }));
        const { error: insErr } = await ctx.supabase.from("ai_faq_items").insert(rows);
        if (insErr) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, insErr.message);
        }
      }
      itemsCount = novosFaqItems.length;
    }

    void ctx.supabase.rpc("emit_event" as never, {
      p_event_type: "knowledge_source.updated",
      p_entity_kind: "ai_knowledge_source",
      p_entity_id: input.source_id,
      p_payload: {
        knowledge_source_id: input.source_id,
        agent_id: atual.agent_id,
        source_type: atual.source_type,
      },
      p_organization_id: ctx.organizationId,
    } as never);

    void audit({
      action: "ai.knowledge_source_updated",
      actorUserId: userId,
      actorApiTokenId: tokenId,
      organizationId: ctx.organizationId,
      resourceType: "ai_knowledge_source",
      resourceId: input.source_id,
      requestId: ctx.requestId,
      metadata: {
        source_type: atual.source_type,
        campos: Object.keys(patchFonte),
        ...(itemsCount !== undefined ? { items_count: itemsCount } : {}),
      },
    });

    return {
      acao: "atualizada",
      id: input.source_id,
      ...(itemsCount !== undefined ? { items_count: itemsCount } : {}),
    };
  },
};

// ---------------------------------------------------------------------------
// 9. crm_delete_knowledge_source (write, role manager)
// ---------------------------------------------------------------------------

const deleteKnowledgeSourceShape = {
  source_id: z.string().uuid(),
};

export const crmDeleteKnowledgeSource: McpToolDefinition<typeof deleteKnowledgeSourceShape> = {
  name: "crm_delete_knowledge_source",
  description:
    "Desativa e arquiva uma fonte de conhecimento em `ai_knowledge_sources` (`status = 'archived'`, `is_active = false`), retirando seu conteúdo das próximas respostas da IA.",
  inputSchema: deleteKnowledgeSourceShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { data: existente, error: fErr } = await ctx.supabase
      .from("ai_knowledge_sources")
      .select("id, status, is_active")
      .eq("id", input.source_id)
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
        "Fonte de conhecimento não encontrada nesta organização.",
      );
    }

    const { error: uErr } = await ctx.supabase
      .from("ai_knowledge_sources")
      .update({
        status: "archived",
        is_active: false,
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.source_id)
      .eq("organization_id", ctx.organizationId);

    if (uErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, uErr.message);
    }

    void audit({
      action: "ai.knowledge_source_archived",
      actorUserId: atorUsuarioId(ctx),
      actorApiTokenId: atorTokenId(ctx),
      organizationId: ctx.organizationId,
      resourceType: "ai_knowledge_source",
      resourceId: input.source_id,
      requestId: ctx.requestId,
    });

    return { id: input.source_id, status: "archived", is_active: false };
  },
};

// ---------------------------------------------------------------------------
// 10. crm_manage_org_memory_entries (write, role manager)
// ---------------------------------------------------------------------------

const manageOrgMemoryEntriesShape = {
  operacao: z.enum(["criar", "atualizar", "arquivar", "reativar", "remover"]),
  entry_id: z.string().uuid().optional().describe("Obrigatório exceto em 'criar'."),
  title: z.string().trim().min(3).max(200).optional(),
  body: z.string().trim().min(10).max(4000).optional(),
  valid_until: z
    .string()
    .date()
    .nullable()
    .optional()
    .describe("Data limite YYYY-MM-DD ou null para remover validade."),
};

export const crmManageOrgMemoryEntries: McpToolDefinition<typeof manageOrgMemoryEntriesShape> = {
  name: "crm_manage_org_memory_entries",
  description:
    "Cria, atualiza, arquiva, reativa ou remove entradas específicas em `org_memory_entries` da organização.",
  inputSchema: manageOrgMemoryEntriesShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const agoraIso = new Date().toISOString();

    if (input.operacao === "criar") {
      if (!input.title || !input.body) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe 'title' e 'body' para criar uma entrada de memória.",
        );
      }

      const { data: criada, error } = await ctx.supabase
        .from("org_memory_entries")
        .insert({
          organization_id: ctx.organizationId,
          title: input.title,
          body: input.body,
          source: userId ? "manual" : "agent",
          status: "active",
          valid_until: input.valid_until ?? null,
          created_by: userId,
        })
        .select("id, title, body, source, status, valid_until, created_at, updated_at")
        .single();

      if (error || !criada) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          `Falha ao criar entrada de memória: ${error?.message ?? "erro desconhecido"}`,
        );
      }

      void audit({
        action: "ai.org_memory_entry_created",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "org_memory_entries",
        resourceId: (criada as { id: string }).id,
        requestId: ctx.requestId,
        metadata: { valid_until: input.valid_until ?? null },
      });

      return { acao: "criada", entrada: criada };
    }

    if (!input.entry_id) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "entry_id" },
        ctx.requestId,
        "Informe 'entry_id' para operar sobre uma entrada existente.",
      );
    }

    if (input.operacao === "remover") {
      const { data: removida, error } = await ctx.supabase
        .from("org_memory_entries")
        .delete()
        .eq("id", input.entry_id)
        .eq("organization_id", ctx.organizationId)
        .select("id, title")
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
          "Entrada de memória não encontrada nesta organização.",
        );
      }

      void audit({
        action: "ai.org_memory_entry_updated",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "org_memory_entries",
        resourceId: input.entry_id,
        requestId: ctx.requestId,
        metadata: { deleted: true },
      });

      return { acao: "removida", id: input.entry_id };
    }

    const patch: Record<string, unknown> = { updated_at: agoraIso };
    if (input.operacao === "arquivar") patch.status = "archived";
    if (input.operacao === "reativar") patch.status = "active";
    if (input.operacao === "atualizar") {
      if (input.title !== undefined) patch.title = input.title;
      if (input.body !== undefined) patch.body = input.body;
      if (input.valid_until !== undefined) patch.valid_until = input.valid_until;
    }

    const { data: atualizada, error } = await ctx.supabase
      .from("org_memory_entries")
      .update(patch)
      .eq("id", input.entry_id)
      .eq("organization_id", ctx.organizationId)
      .select("id, title, body, source, status, valid_until, updated_at")
      .maybeSingle();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (!atualizada) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Entrada de memória não encontrada nesta organização.",
      );
    }

    void audit({
      action: "ai.org_memory_entry_updated",
      actorUserId: userId,
      actorApiTokenId: tokenId,
      organizationId: ctx.organizationId,
      resourceType: "org_memory_entries",
      resourceId: input.entry_id,
      requestId: ctx.requestId,
      metadata: { operacao: input.operacao, campos: Object.keys(patch) },
    });

    return { acao: input.operacao, entrada: atualizada };
  },
};

// ---------------------------------------------------------------------------
// 11. crm_update_ai_budget (write, role admin)
// ---------------------------------------------------------------------------

const DEGRAU_ORCAMENTO: Record<ModoDeOrcamento, number> = {
  off: 0,
  avisar: 1,
  bloquear: 2,
};

const CARENCIA_ORCAMENTO_HORAS = 72;

const updateAiBudgetShape = {
  monthly_limit_cents: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Teto mensal em centavos de USD (0 = sem teto quando modo = 'off')."),
  alarm_threshold_pct: z.number().int().min(50).max(99).optional(),
  enforcement_mode: z.enum(["off", "avisar", "bloquear"]).optional(),
  confirmar_imediato: z
    .boolean()
    .optional()
    .describe("Quando true ao armar 'bloquear', dispensa a carência padrão de 72 horas."),
};

export const crmUpdateAiBudget: McpToolDefinition<typeof updateAiBudgetShape> = {
  name: "crm_update_ai_budget",
  description:
    "Configura ou atualiza o teto mensal de gastos com IA, o percentual de alerta e o modo de proteção (`off`, `avisar`, `bloquear`) em `ai_budgets`, respeitando a escada de transição segura e o piso mínimo.",
  inputSchema: updateAiBudgetShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (
      input.monthly_limit_cents === undefined &&
      input.alarm_threshold_pct === undefined &&
      input.enforcement_mode === undefined
    ) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe ao menos um campo: monthly_limit_cents, alarm_threshold_pct ou enforcement_mode.",
      );
    }

    const { data: existing, error: rErr } = await ctx.supabase
      .from("ai_budgets")
      .select(
        "monthly_limit_cents, alarm_threshold_pct, enforcement_mode, enforcement_effective_at",
      )
      .eq("organization_id", ctx.organizationId)
      .maybeSingle();

    if (rErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, rErr.message);
    }

    const modoAntes = normalizarModoDeOrcamento(existing?.enforcement_mode ?? null);
    const tetoAntes = Number(existing?.monthly_limit_cents ?? 0);
    const limiarAntes = Number(existing?.alarm_threshold_pct ?? 80);

    const modoDepois = input.enforcement_mode ?? modoAntes;
    const tetoDepois = input.monthly_limit_cents ?? tetoAntes;
    const limiarDepois = input.alarm_threshold_pct ?? limiarAntes;

    const armando = modoDepois === "bloquear" && modoAntes !== "bloquear";
    const desarmando = modoAntes === "bloquear" && modoDepois !== "bloquear";

    if (armando && modoAntes === "off") {
      throw new ApiError(
        422,
        "invalid_state_transition",
        { de: modoAntes, para: modoDepois, degrau_faltante: "avisar" },
        ctx.requestId,
        "Transição direta de 'off' para 'bloquear' não é permitida. Ative primeiro o modo 'avisar'.",
      );
    }

    if (modoDepois !== "off" && tetoDepois < PISO_DE_TETO_CENTS) {
      throw new ApiError(
        422,
        "unprocessable_entity",
        { piso_cents: PISO_DE_TETO_CENTS, teto_cents: tetoDepois, modo: modoDepois },
        ctx.requestId,
        `Para usar os modos 'avisar' ou 'bloquear', o limite mensal deve ser de pelo menos ${PISO_DE_TETO_CENTS} centavos de dólar (US$ 1,00).`,
      );
    }

    const agoraIso = new Date().toISOString();
    const patch: Record<string, unknown> = { updated_at: agoraIso };
    if (input.monthly_limit_cents !== undefined) {
      patch.monthly_limit_cents = input.monthly_limit_cents;
    }
    if (input.alarm_threshold_pct !== undefined) {
      patch.alarm_threshold_pct = input.alarm_threshold_pct;
    }
    if (input.enforcement_mode !== undefined) {
      patch.enforcement_mode = input.enforcement_mode;
    }

    const efetivoEm = armando
      ? new Date(
          Date.now() +
            (input.confirmar_imediato ? 0 : CARENCIA_ORCAMENTO_HORAS * 60 * 60 * 1000),
        ).toISOString()
      : null;

    if (armando) patch.enforcement_effective_at = efetivoEm;
    if (desarmando) patch.enforcement_effective_at = null;

    if (existing) {
      const { error: uErr } = await ctx.supabase
        .from("ai_budgets")
        .update(patch)
        .eq("organization_id", ctx.organizationId);
      if (uErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, uErr.message);
      }
    } else {
      const { error: iErr } = await ctx.supabase.from("ai_budgets").insert({
        organization_id: ctx.organizationId,
        monthly_limit_cents: tetoDepois,
        ...patch,
      });
      if (iErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, iErr.message);
      }
    }

    void audit({
      action: armando
        ? "ai.budget_enforcement_armed"
        : desarmando
          ? "ai.budget_enforcement_disarmed"
          : "ai.budget_limit_changed",
      actorUserId: atorUsuarioId(ctx),
      actorApiTokenId: atorTokenId(ctx),
      organizationId: ctx.organizationId,
      resourceType: "ai_budgets",
      resourceId: ctx.organizationId,
      requestId: ctx.requestId,
      metadata: {
        enforcement_mode: { antes: modoAntes, depois: modoDepois },
        monthly_limit_cents: { antes: tetoAntes, depois: tetoDepois },
        alarm_threshold_pct: { antes: limiarAntes, depois: limiarDepois },
        ...(armando
          ? {
              enforcement_effective_at: efetivoEm,
              confirmar_imediato: input.confirmar_imediato === true,
            }
          : {}),
      },
    });

    const status = await getBudgetStatus(ctx.organizationId);
    const limiarCents =
      status.monthly_limit_cents > 0
        ? (status.monthly_limit_cents * status.alarm_threshold_pct) / 100
        : Number.POSITIVE_INFINITY;
    const afrouxou =
      DEGRAU_ORCAMENTO[modoDepois] < DEGRAU_ORCAMENTO[modoAntes] ||
      status.current_month_consumed_cents < limiarCents;

    if (afrouxou) {
      const { data: fechados } = await ctx.supabase
        .from("agent_inbox_items")
        .update({ status: "resolved", resolved_at: agoraIso })
        .eq("organization_id", ctx.organizationId)
        .in("kind", ["budget_exceeded", "budget_warning"])
        .or("ref_kind.is.null,ref_kind.eq.ai_budget")
        .eq("status", "open")
        .select("id");

      if ((fechados?.length ?? 0) > 0) {
        return { ...status, blocked_now: false };
      }
    }

    return status;
  },
};

// ---------------------------------------------------------------------------
// 12. crm_list_and_resolve_ai_alerts (write, role manager)
// ---------------------------------------------------------------------------

const listAndResolveAiAlertsShape = {
  operacao: z.enum(["listar", "atualizar_status", "resolver_em_lote"]),
  status_filtro: z.enum(["open", "ack", "resolved", "todos"]).optional().default("open"),
  severity_filtro: z.string().trim().min(1).max(32).optional(),
  kind_filtro: z.string().trim().min(1).max(64).optional(),
  limite: z.number().int().min(1).max(100).optional().default(30),
  item_id: z.string().uuid().optional().describe("Obrigatório em 'atualizar_status'."),
  item_ids: z
    .array(z.string().uuid())
    .min(1)
    .max(100)
    .optional()
    .describe("Obrigatório em 'resolver_em_lote'."),
  novo_status: z.enum(["open", "ack", "resolved"]).optional().default("resolved"),
};

export const crmListAndResolveAiAlerts: McpToolDefinition<typeof listAndResolveAiAlertsShape> = {
  name: "crm_list_and_resolve_ai_alerts",
  description:
    "Lista alertas operacionais em `agent_inbox_items` ou altera seu status (`ack`, `resolved`, `open`) individualmente ou em lote, com auditoria.",
  inputSchema: listAndResolveAiAlertsShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const userId = atorUsuarioId(ctx);
    const tokenId = atorTokenId(ctx);
    const filtroVisibilidade = userId ? avisoVisivelPara(userId) : "para_user_id.is.null";

    if (input.operacao === "listar") {
      let query = ctx.supabase
        .from("agent_inbox_items")
        .select(
          "id, kind, severity, status, title, body, ref_kind, ref_id, resolved_at, created_at",
        )
        .eq("organization_id", ctx.organizationId)
        .or(filtroVisibilidade)
        .order("created_at", { ascending: false })
        .limit(input.limite);

      if (input.status_filtro !== "todos") {
        query = query.eq("status", input.status_filtro);
      }
      if (input.severity_filtro) {
        query = query.eq("severity", input.severity_filtro);
      }
      if (input.kind_filtro) {
        query = query.eq("kind", input.kind_filtro);
      }

      const { data, error } = await query;
      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }

      return { alertas: data ?? [] };
    }

    const agoraIso = new Date().toISOString();

    if (input.operacao === "atualizar_status") {
      if (!input.item_id) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "item_id" },
          ctx.requestId,
          "Informe 'item_id' para atualizar o status de um alerta.",
        );
      }

      const { data, error } = await ctx.supabase
        .from("agent_inbox_items")
        .update({
          status: input.novo_status,
          resolved_at: input.novo_status === "resolved" ? agoraIso : null,
        })
        .eq("id", input.item_id)
        .eq("organization_id", ctx.organizationId)
        .or(filtroVisibilidade)
        .select("id, kind, severity, status, title, resolved_at, created_at")
        .maybeSingle();

      if (error) {
        if (error.code === "23505") {
          throw new ApiError(
            409,
            "state_conflict",
            undefined,
            ctx.requestId,
            "Já existe um alerta idêntico aberto nesta organização.",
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
          "Alerta não encontrado nesta organização.",
        );
      }

      void audit({
        action: "ai.inbox_item_status_changed",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "agent_inbox_items",
        resourceId: input.item_id,
        requestId: ctx.requestId,
        metadata: { status: input.novo_status },
      });

      return { alerta: data };
    }

    if (!input.item_ids || input.item_ids.length === 0) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "item_ids" },
        ctx.requestId,
        "Informe 'item_ids' para resolver alertas em lote.",
      );
    }

    const { data: resolvidos, error } = await ctx.supabase
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: agoraIso })
      .eq("organization_id", ctx.organizationId)
      .or(filtroVisibilidade)
      .in("id", input.item_ids)
      .select("id");

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    const idsAfetados = ((resolvidos ?? []) as Array<{ id: string }>).map((r) => r.id);
    for (const id of idsAfetados) {
      void audit({
        action: "ai.inbox_item_status_changed",
        actorUserId: userId,
        actorApiTokenId: tokenId,
        organizationId: ctx.organizationId,
        resourceType: "agent_inbox_items",
        resourceId: id,
        requestId: ctx.requestId,
        metadata: { status: "resolved", batch: true },
      });
    }

    return { resolvidos_count: idsAfetados.length, ids: idsAfetados };
  },
};

export const TOOLS_HANDLER_MAESTRO_ARQUITETURA_IA: ReadonlyArray<McpToolDefinition> = [
  crmListAndInspectAiAgents,
  crmListFollowupFlows,
  crmGetAiUsageAndBudget,
  crmCreateOrUpdateAiAgentDraft,
  crmPublishOrPauseAiAgent,
  crmListAndManageAiRouters,
  crmControlFollowupEnrollment,
  crmCreateOrUpdateKnowledgeSource,
  crmDeleteKnowledgeSource,
  crmManageOrgMemoryEntries,
  crmUpdateAiBudget,
  crmListAndResolveAiAlerts,
] as unknown as ReadonlyArray<McpToolDefinition>;
