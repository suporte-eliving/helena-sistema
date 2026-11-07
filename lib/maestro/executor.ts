/**
 * Executor em Ondas Paralelas do Maestro + Confirmação de Risco Crítico + Reversão (Undo).
 *
 * Executa o DAG onda por onda (`wave_index` 0, 1, 2...) com `Promise.all`,
 * pausa apenas ramos dependentes de passos `critico` não confirmados,
 * monta ferramentas reais filtradas pelo papel do solicitante (sem `contatoDoTurno`),
 * captura `before_snapshot` e `undo_action` automáticos antes de mutações,
 * registra telemetria em `llm_calls` (`purpose: "maestro_especialista"`) e
 * submete o resultado ao Inspetor de Duas Camadas.
 */
import { randomUUID } from "node:crypto";
import { generateText, jsonSchema, stepCountIs, tool, type Tool, type ToolSet } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { computeCostCents } from "@/lib/ai/runtime/cost";
import { shapeToZodObject } from "@/lib/ai/runtime/tools";
import { registrarChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";
import { sintetizarVozDoMaestro } from "@/lib/ai/voz/sintetizar-google-chirp3";
import { textoFalavel } from "@/lib/ai/voz/texto-falavel";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { logger } from "@/lib/logger";
import { auditMcpToolCall } from "@/lib/mcp/audit";
import { allTools } from "@/lib/mcp/tools";
import { deCapacidadeDesligada, deModuloDesligado } from "@/lib/mcp/tools/catalog";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";
import { higienizarUuidsDeAterro } from "@/lib/mcp/uuid-de-aterro";
import { createAdminClient } from "@/lib/supabase/admin";

import { loadTenantOperationalBlueprint } from "./blueprint";
import { planMissionDag } from "./dag-planner";
import { resolveEntitiesForCommand } from "./entity-resolver";
import { inspectMissionExecution } from "./inspector";
import {
  consolidateMissionIntoContinuousMemory,
  formatUnifiedMemoryForPrompt,
  loadMaestroUnifiedMemory,
} from "./memory";
import {
  buildMaestroFastProviderOptions,
  resolveMaestroModelForOrg,
  temperaturaCompativelMaestro,
  verificarPlatformAdmin,
} from "./provision-squad";
import {
  MAESTRO_ORCHESTRATOR_META,
  buildMaestroTemporalContextBlock,
  classifyMaestroExecutionMode,
  getSpecialistMeta,
  selectReadToolsForMaestroDirectQuery,
  selectToolsForSpecialistStep,
} from "./specialists";
import {
  SPECIALIST_KEYS,
  type ConfirmMaestroStepInput,
  type ExecuteMaestroMissionOptions,
  type ExecuteMaestroMissionResult,
  type InspectorVerdict,
  type MaestroActiveContext,
  type MaestroDagStep,
  type MaestroMissionRow,
  type MaestroMissionStatus,
  type MaestroMissionStepRow,
  type MaestroMissionWithSteps,
  type MaestroRiskLevel,
  type MaestroStepStatus,
  type MaestroToolCallReceipt,
  type MaestroUndoAction,
  type MaestroUndoOperation,
  type MaestroUndoStatus,
  type MaestroUnifiedMemory,
  type MaestroVoiceEngineUsed,
  type ResolvedEntities,
  type SpecialistKey,
  type TenantOperationalBlueprint,
  type UndoMaestroStepInput,
  type UndoMaestroStepResult,
  type UndoSupportedTable,
} from "./types";

function temperaturaCompativel(modelId: string): number | undefined {
  return temperaturaCompativelMaestro(modelId);
}

const TOOLS_OPERACIONAIS_ATENDENTE_MAESTRO = new Set<string>([
  "crm_list_tasks",
  "crm_create_task",
  "crm_update_or_complete_task",
  "crm_delete_task",
  "crm_apply_task_checklist",
  "crm_list_conversation_notes",
  "crm_add_conversation_note",
  "crm_close_conversation",
  "crm_snooze_conversation",
  "crm_pause_ai_in_conversation",
  "crm_mark_conversation_read",
  "crm_retry_failed_message",
  "crm_reply_human_case",
  "crm_list_voice_calls",
  "crm_get_contact_360_timeline",
  "crm_find_duplicate_contacts",
  "crm_create_contact",
  "crm_update_contact",
  "crm_win_or_lose_lead",
  "crm_manage_lead_notes_and_next_action",
  "crm_list_and_get_proposals",
  "crm_update_proposal_items_and_terms",
  "crm_list_comandas_and_orders",
  "crm_manage_comanda",
  "crm_list_financial_entries",
  "crm_create_financial_entry",
  "crm_list_financial_catalog_and_accounts",
  "crm_get_financial_executive_summary",
]);

/**
 * Permite que operadores humanos com papel `agent` invoquem ferramentas `ai_operator`
 * e ferramentas operacionais cotidianas do Maestro (que declaram `manager` no catálogo
 * `apenasHumano: true` apenas para ficarem fora do alcance do agente de atendimento externo),
 * preservando integralmente a barreira de `manager` e `admin` nas ferramentas de gestão/configuração.
 */
export function operadorAtendePapelDaTool(
  missionRole: Role,
  toolRole: Role,
  toolName?: string,
): boolean {
  if (roleAtLeast(missionRole, toolRole)) return true;
  if (missionRole === "agent" && toolRole === "ai_operator") return true;
  if (
    missionRole === "agent" &&
    toolRole === "manager" &&
    toolName &&
    TOOLS_OPERACIONAIS_ATENDENTE_MAESTRO.has(toolName)
  ) {
    return true;
  }
  return false;
}

function construirContextoMcp(params: {
  organizationId: string;
  userId: string;
  role: Role;
  tokenScopes: readonly string[];
  supabase: SupabaseClient;
}): McpContext {
  return {
    organizationId: params.organizationId,
    role: params.role,
    actor: {
      type: "user",
      id: params.userId,
      role: params.role,
    },
    apiTokenId: undefined as unknown as McpContext["apiTokenId"],
    tokenScopes: params.tokenScopes,
    requestId: randomUUID(),
    supabase: params.supabase,
  };
}

const SUBMAPAS_JSON_SCHEMA = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
]);

/**
 * Limpa recursivamente `$schema` e `propertyNames` de um JSON Schema gerado pelo Zod 4,
 * garantindo compatibilidade total com `gpt-6.1-sol` e demais modelos da API da OpenAI.
 */
export function sanitizeJsonSchemaForOpenAI(node: unknown): Record<string, unknown> {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return { type: "object", properties: {} };
  }

  const limparNo = (valor: unknown): unknown => {
    if (Array.isArray(valor)) return valor.map(limparNo);
    if (!valor || typeof valor !== "object") return valor;
    const entrada = valor as Record<string, unknown>;
    const saida: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(entrada)) {
      if (k === "$schema" || k === "propertyNames") continue;
      if (SUBMAPAS_JSON_SCHEMA.has(k) && v && typeof v === "object" && !Array.isArray(v)) {
        const subMapa: Record<string, unknown> = {};
        for (const [propName, propSchema] of Object.entries(v as Record<string, unknown>)) {
          subMapa[propName] = limparNo(propSchema);
        }
        saida[k] = subMapa;
      } else {
        saida[k] = limparNo(v);
      }
    }
    return saida;
  };

  const limpo = limparNo(node) as Record<string, unknown>;
  if (!limpo.type) {
    limpo.type = "object";
  }
  if (limpo.type === "object" && !limpo.properties) {
    limpo.properties = {};
  }
  return limpo;
}

/**
 * Constrói o `inputSchema` compatível com o AI SDK e a API da OpenAI (`gpt-6.1-sol`),
 * usando `z.object({})` para ferramentas sem argumentos (evitando `z.record` com
 * `propertyNames`) e preservando a validação original do Zod no `validate`.
 */
export function buildMaestroToolInputSchema(rawShape: Record<string, z.ZodTypeAny>) {
  const zodObj =
    Object.keys(rawShape).length === 0 ? z.object({}) : shapeToZodObject(rawShape);
  const bruto = z.toJSONSchema(zodObj, { unrepresentable: "any" });
  const limpo = sanitizeJsonSchemaForOpenAI(bruto);
  return jsonSchema<Record<string, unknown>>(limpo as Parameters<typeof jsonSchema>[0], {
    validate: (value) => {
      const parsed = zodObj.safeParse(value ?? {});
      if (parsed.success) {
        return { success: true, value: parsed.data as Record<string, unknown> };
      }
      return { success: false, error: parsed.error };
    },
  });
}

const VALID_ROLES: readonly Role[] = [
  "admin",
  "manager",
  "ai_operator",
  "agent",
  "viewer",
];

function normalizarPapel(rawRole: string): Role {
  if (rawRole === "owner") return "admin";
  if ((VALID_ROLES as readonly string[]).includes(rawRole)) {
    return rawRole as Role;
  }
  return "viewer";
}

function normalizarSpecialistKey(rawKey: string): SpecialistKey {
  if ((SPECIALIST_KEYS as readonly string[]).includes(rawKey)) {
    return rawKey as SpecialistKey;
  }
  return "esp_governanca_dados";
}

function normalizarRiskLevel(rawRisk: string): MaestroRiskLevel {
  if (rawRisk === "seguro" || rawRisk === "atencao" || rawRisk === "critico") {
    return rawRisk;
  }
  return "atencao";
}

function higienizarCaminhoDeVoz(rawPath: unknown): string | null {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) return null;
  if (rawPath.startsWith("data:")) return "inline:legacy";
  return rawPath;
}

function parseMissionRow(raw: Record<string, unknown>): MaestroMissionRow {
  return {
    id: String(raw.id),
    organization_id: String(raw.organization_id),
    session_id: typeof raw.session_id === "string" ? raw.session_id : null,
    requested_by_user_id: String(raw.requested_by_user_id),
    requested_by_role: String(raw.requested_by_role),
    origin_channel: String(raw.origin_channel ?? "web"),
    input_mode: String(raw.input_mode ?? "text"),
    raw_text: String(raw.raw_text ?? ""),
    audio_storage_path:
      typeof raw.audio_storage_path === "string" ? raw.audio_storage_path : null,
    reply_with_voice: Boolean(raw.reply_with_voice),
    active_context:
      raw.active_context && typeof raw.active_context === "object" && !Array.isArray(raw.active_context)
        ? (raw.active_context as MaestroActiveContext)
        : {},
    resolved_entities:
      raw.resolved_entities && typeof raw.resolved_entities === "object" && !Array.isArray(raw.resolved_entities)
        ? (raw.resolved_entities as Record<string, unknown>)
        : {},
    dag_plan: Array.isArray(raw.dag_plan) ? (raw.dag_plan as MaestroDagStep[]) : [],
    status: (raw.status as MaestroMissionStatus) ?? "queued",
    inspector_verdict:
      raw.inspector_verdict && typeof raw.inspector_verdict === "object" && !Array.isArray(raw.inspector_verdict)
        ? (raw.inspector_verdict as Record<string, unknown>)
        : {},
    final_summary: typeof raw.final_summary === "string" ? raw.final_summary : null,
    final_voice_path: higienizarCaminhoDeVoz(raw.final_voice_path),
    error_message: typeof raw.error_message === "string" ? raw.error_message : null,
    cost_cents: Number(raw.cost_cents ?? 0),
    tokens_in: Number(raw.tokens_in ?? 0),
    tokens_out: Number(raw.tokens_out ?? 0),
    attempts: Number(raw.attempts ?? 0),
    locked_by: typeof raw.locked_by === "string" ? raw.locked_by : null,
    locked_at: typeof raw.locked_at === "string" ? raw.locked_at : null,
    created_at: String(raw.created_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? new Date().toISOString()),
    completed_at: typeof raw.completed_at === "string" ? raw.completed_at : null,
  };
}

function parseStepRow(raw: Record<string, unknown>): MaestroMissionStepRow {
  return {
    id: String(raw.id),
    mission_id: String(raw.mission_id),
    organization_id: String(raw.organization_id),
    step_key: String(raw.step_key),
    wave_index: Number(raw.wave_index ?? 0),
    specialist_key: normalizarSpecialistKey(String(raw.specialist_key)),
    agent_id: typeof raw.agent_id === "string" ? raw.agent_id : null,
    title: String(raw.title ?? ""),
    instruction: String(raw.instruction ?? ""),
    depends_on: Array.isArray(raw.depends_on)
      ? raw.depends_on.filter((x): x is string => typeof x === "string")
      : [],
    risk_level: normalizarRiskLevel(String(raw.risk_level ?? "seguro")),
    status: (raw.status as MaestroStepStatus) ?? "pending",
    confirmation_code:
      typeof raw.confirmation_code === "string" ? raw.confirmation_code : null,
    confirmation_preview:
      typeof raw.confirmation_preview === "string" ? raw.confirmation_preview : null,
    confirmed_by_user_id:
      typeof raw.confirmed_by_user_id === "string" ? raw.confirmed_by_user_id : null,
    confirmed_at: typeof raw.confirmed_at === "string" ? raw.confirmed_at : null,
    tool_calls: Array.isArray(raw.tool_calls)
      ? (raw.tool_calls as MaestroToolCallReceipt[])
      : [],
    output_data:
      raw.output_data && typeof raw.output_data === "object" && !Array.isArray(raw.output_data)
        ? (raw.output_data as Record<string, unknown>)
        : {},
    before_snapshot:
      raw.before_snapshot && typeof raw.before_snapshot === "object" && !Array.isArray(raw.before_snapshot)
        ? (raw.before_snapshot as Record<string, unknown>)
        : null,
    undo_action:
      raw.undo_action && typeof raw.undo_action === "object" && !Array.isArray(raw.undo_action)
        ? (raw.undo_action as MaestroUndoAction)
        : null,
    undo_status: (raw.undo_status as MaestroUndoStatus) ?? "not_applicable",
    undone_at: typeof raw.undone_at === "string" ? raw.undone_at : null,
    summary: typeof raw.summary === "string" ? raw.summary : null,
    error_message: typeof raw.error_message === "string" ? raw.error_message : null,
    created_at: String(raw.created_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? new Date().toISOString()),
  };
}

export async function loadMaestroMissionWithSteps(
  organizationId: string,
  missionId: string,
  supabaseClient?: SupabaseClient,
): Promise<MaestroMissionWithSteps | null> {
  const admin = supabaseClient ?? createAdminClient();
  const [missionRes, stepsRes] = await Promise.all([
    admin
      .from("maestro_missions")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("id", missionId)
      .maybeSingle(),
    admin
      .from("maestro_mission_steps")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("mission_id", missionId)
      .order("wave_index", { ascending: true })
      .order("created_at", { ascending: true }),
  ]);

  if (!missionRes.data) return null;
  const mission = parseMissionRow(missionRes.data as Record<string, unknown>);
  const steps = ((stepsRes.data ?? []) as Array<Record<string, unknown>>).map((r) =>
    parseStepRow(r),
  );

  return { ...mission, steps };
}

function truncarResultadoParaRecibo(valor: unknown): unknown {
  if (valor === null || valor === undefined) return null;
  try {
    const serializado = JSON.stringify(valor);
    if (serializado.length <= 2400) return valor;
    return {
      resumo_truncado: `${serializado.slice(0, 2200)}...`,
      tamanho_original_bytes: serializado.length,
    };
  } catch {
    return String(valor).slice(0, 1000);
  }
}

export function detectarRecusaLogicaDoHandler(resultado: unknown): string | null {
  if (!resultado || typeof resultado !== "object" || Array.isArray(resultado)) return null;
  const rec = resultado as Record<string, unknown>;
  if (rec.permitido === false) {
    const motivo = typeof rec.motivo === "string" ? rec.motivo : "acao_recusada";
    const mensagem = typeof rec.mensagem === "string" ? rec.mensagem : motivo;
    return `${motivo}: ${mensagem}`;
  }
  if (rec.ok === false) {
    if (typeof rec.error === "string" && rec.error.trim().length > 0) {
      return rec.error.trim();
    }
    if (typeof rec.erro === "string" && rec.erro.trim().length > 0) {
      return rec.erro.trim();
    }
    if (typeof rec.message === "string" && rec.message.trim().length > 0) {
      return rec.message.trim();
    }
    return "operacao_recusada";
  }
  if (rec.ok !== true && typeof rec.error === "string" && rec.error.trim().length > 0) {
    return rec.error.trim();
  }
  if (rec.ok !== true && typeof rec.erro === "string" && rec.erro.trim().length > 0) {
    return rec.erro.trim();
  }
  return null;
}

const CHAVES_IDS_PROPAGAVEIS = [
  "id",
  "contact_id",
  "lead_id",
  "proposal_id",
  "appointment_id",
  "task_id",
  "entry_id",
  "financial_entry_id",
  "conversation_id",
  "case_id",
  "pipeline_id",
  "stage_id",
  "product_id",
  "comanda_id",
  "order_id",
  "campaign_id",
] as const;

export interface ExtractedStepEntityId {
  key: string;
  id: string;
  label?: string;
  sourceTool: string;
}

/**
 * Extrai todos os pares de UUIDs retornados nos `tool_calls` bem-sucedidos de um passo
 * concluído (ou de `evidence_json.tool_calls` quando presente), viabilizando propagação
 * determinística entre passos encadeados por `depends_on`.
 */
export function extractStepOutputIds(
  step: Pick<MaestroMissionStepRow, "tool_calls"> & {
    evidence_json?: unknown;
  },
): ExtractedStepEntityId[] {
  const encontrados: ExtractedStepEntityId[] = [];
  const jaVistos = new Set<string>();

  const chamadasDiretas = Array.isArray(step.tool_calls) ? step.tool_calls : [];
  const chamadasEvidence =
    step.evidence_json &&
    typeof step.evidence_json === "object" &&
    !Array.isArray(step.evidence_json) &&
    Array.isArray((step.evidence_json as { tool_calls?: unknown }).tool_calls)
      ? ((step.evidence_json as { tool_calls: MaestroToolCallReceipt[] }).tool_calls ?? [])
      : [];

  const todasChamadas = [...chamadasDiretas, ...chamadasEvidence];

  const varrerResultado = (nodo: unknown, sourceTool: string, profundidade: number) => {
    if (!nodo || typeof nodo !== "object" || profundidade > 4 || encontrados.length >= 40) return;
    if (Array.isArray(nodo)) {
      for (const item of nodo.slice(0, 15)) {
        varrerResultado(item, sourceTool, profundidade + 1);
      }
      return;
    }

    const obj = nodo as Record<string, unknown>;
    const rotuloRaw =
      (typeof obj.name === "string" && obj.name.trim()) ||
      (typeof obj.display_name === "string" && obj.display_name.trim()) ||
      (typeof obj.title === "string" && obj.title.trim()) ||
      (typeof obj.nome === "string" && obj.nome.trim()) ||
      (typeof obj.description === "string" && obj.description.trim().slice(0, 60)) ||
      undefined;

    for (const chave of CHAVES_IDS_PROPAGAVEIS) {
      const val = obj[chave];
      if (typeof val === "string" && UUID_CHECK.test(val.trim())) {
        const uuid = val.trim();
        const dedup = `${chave}:${uuid}`;
        if (!jaVistos.has(dedup)) {
          jaVistos.add(dedup);
          encontrados.push({
            key: chave,
            id: uuid,
            ...(rotuloRaw ? { label: rotuloRaw } : {}),
            sourceTool,
          });
        }
      }
    }

    for (const valorSub of Object.values(obj)) {
      if (valorSub && typeof valorSub === "object") {
        varrerResultado(valorSub, sourceTool, profundidade + 1);
      }
    }
  };

  for (const tc of todasChamadas) {
    if (!tc || tc.ok !== true) continue;
    varrerResultado(tc.result_preview, tc.tool_name, 0);
  }

  return encontrados;
}

/**
 * Monta o texto explícito de `"Contexto de passos anteriores já concluídos"` injetando
 * todos os `extracted_ids` em destaque para que o especialista dependente receba os
 * UUIDs exatos sem precisar adivinhar.
 */
export function formatCompletedParentsContext(
  completedParents: ReadonlyArray<
    Pick<MaestroMissionStepRow, "step_key" | "title" | "summary" | "tool_calls"> & {
      evidence_json?: unknown;
    }
  >,
): string {
  if (completedParents.length === 0) {
    return "(nenhum passo anterior — execução direta)";
  }

  const blocos = completedParents.map((p) => {
    const idsExtraidos = extractStepOutputIds(p);
    const linhaIds =
      idsExtraidos.length > 0
        ? `  IDs extraídos (extracted_ids — use estes UUIDs exatos): ${idsExtraidos
            .map(
              (item) =>
                `${item.key}=${item.id}${item.label ? ` ("${item.label}")` : ""} [via ${item.sourceTool}]`,
            )
            .join("; ")}`
        : "  IDs extraídos (extracted_ids): (nenhum UUID retornado)";

    const recibosOk = (p.tool_calls ?? [])
      .filter((tc) => tc.ok === true)
      .map((tc) => ({
        tool: tc.tool_name,
        ok: tc.ok,
        result: tc.result_preview,
      }));

    return [
      `- [${p.step_key}] ${p.title}:`,
      `  Resumo: ${p.summary ?? "(sem resumo)"}`,
      linhaIds,
      `  Recibos: ${JSON.stringify(recibosOk)}`,
    ].join("\n");
  });

  return `Contexto de passos anteriores já concluídos:\n${blocos.join("\n")}`;
}

const UUID_CHECK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extrairUuidDeCampo(obj: Record<string, unknown>, chaves: readonly string[]): string | null {
  for (const ch of chaves) {
    const val = obj[ch];
    if (typeof val === "string" && UUID_CHECK.test(val.trim())) {
      return val.trim();
    }
  }
  return null;
}

function extrairIdCriadoDoResultado(
  resultado: unknown,
  chavesPreferidas: readonly string[],
): string | null {
  if (!resultado || typeof resultado !== "object" || Array.isArray(resultado)) return null;
  const rec = resultado as Record<string, unknown>;

  const direto = extrairUuidDeCampo(rec, [...chavesPreferidas, "id"]);
  if (direto) return direto;

  for (const subChave of [
    "lead",
    "negocio",
    "task",
    "tarefa",
    "contact",
    "contato",
    "entry",
    "lancamento",
    "note",
    "nota",
    "appointment",
    "compromisso",
    "data",
  ]) {
    const sub = rec[subChave];
    if (sub && typeof sub === "object" && !Array.isArray(sub)) {
      const achado = extrairUuidDeCampo(sub as Record<string, unknown>, [
        ...chavesPreferidas,
        "id",
      ]);
      if (achado) return achado;
    }
  }

  return null;
}

interface SnapshotPreEscrita {
  table: UndoSupportedTable;
  recordId: string;
  previousValues: Record<string, unknown>;
  description: string;
}

/**
 * Captura o estado anterior no banco antes de uma ferramenta de atualização ou
 * movimentação alterar o registro, viabilizando reversão segura em 1 clique.
 */
async function capturarSnapshotAntesDaEscrita(
  admin: SupabaseClient,
  organizationId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<SnapshotPreEscrita | null> {
  try {
    // 1. Movimentação ou atualização de negócio (crm_leads)
    if (
      toolName === "crm_move_lead_stage" ||
      toolName === "crm_update_lead" ||
      toolName === "crm_retomar_lead" ||
      /^crm_.*(update|move|assign|win|lose|close)_lead/i.test(toolName)
    ) {
      const leadId = extrairUuidDeCampo(args, ["lead_id", "id"]);
      if (!leadId) return null;
      const { data } = await admin
        .from("crm_leads")
        .select(
          "title, description, stage_id, pipeline_id, status, value_cents, currency, owner_user_id, expected_close_date, lost_reason, won_reason, tags, custom_fields",
        )
        .eq("organization_id", organizationId)
        .eq("id", leadId)
        .maybeSingle();
      if (!data) return null;
      return {
        table: "crm_leads",
        recordId: leadId,
        previousValues: data as Record<string, unknown>,
        description: `Restaurar estado anterior do negócio ${(data as { title?: string }).title ?? leadId}`,
      };
    }

    // 2. Atualização de contato (contacts)
    if (/^crm_.*update_contact/i.test(toolName)) {
      const contactId = extrairUuidDeCampo(args, ["contact_id", "id"]);
      if (!contactId) return null;
      const { data } = await admin
        .from("contacts")
        .select("name, display_name, email, phone_number, tags, custom_fields, carteira_user_id")
        .eq("organization_id", organizationId)
        .eq("id", contactId)
        .maybeSingle();
      if (!data) return null;
      return {
        table: "contacts",
        recordId: contactId,
        previousValues: data as Record<string, unknown>,
        description: `Restaurar dados anteriores do contato ${contactId}`,
      };
    }

    // 3. Atualização ou conclusão de tarefa (crm_tasks)
    if (/^crm_.*(update|complete|reopen)_task/i.test(toolName)) {
      const taskId = extrairUuidDeCampo(args, ["task_id", "id"]);
      if (!taskId) return null;
      const { data } = await admin
        .from("crm_tasks")
        .select("title, description, status, priority, due_date, assigned_to, lead_id, contact_id")
        .eq("organization_id", organizationId)
        .eq("id", taskId)
        .maybeSingle();
      if (!data) return null;
      return {
        table: "crm_tasks",
        recordId: taskId,
        previousValues: data as Record<string, unknown>,
        description: `Restaurar estado anterior da tarefa ${taskId}`,
      };
    }

    // 4. Remarcação, cancelamento, confirmação ou desfecho de compromisso (calendar_appointments)
    if (
      toolName === "crm_reschedule_appointment" ||
      toolName === "crm_cancel_appointment" ||
      toolName === "crm_confirm_appointment" ||
      toolName === "crm_set_appointment_outcome"
    ) {
      const appointmentId = extrairUuidDeCampo(args, ["appointment_id", "id"]);
      if (!appointmentId) return null;
      const { data } = await admin
        .from("calendar_appointments")
        .select("status, starts_at, ends_at, cancellation_reason, notes")
        .eq("organization_id", organizationId)
        .eq("id", appointmentId)
        .maybeSingle();
      if (!data) return null;
      return {
        table: "calendar_appointments",
        recordId: appointmentId,
        previousValues: data as Record<string, unknown>,
        description: `Restaurar estado anterior do compromisso ${appointmentId}`,
      };
    }

    // 5. Atualização/baixa de lançamento financeiro (financial_entries)
    if (/^crm_.*(update|settle|pay)_financial_entry/i.test(toolName)) {
      const entryId = extrairUuidDeCampo(args, ["entry_id", "financial_entry_id", "id"]);
      if (!entryId) return null;
      const { data } = await admin
        .from("financial_entries")
        .select("status, paid_at, amount_cents, description, due_date, account_plan_id")
        .eq("organization_id", organizationId)
        .eq("id", entryId)
        .maybeSingle();
      if (!data) return null;
      return {
        table: "financial_entries",
        recordId: entryId,
        previousValues: data as Record<string, unknown>,
        description: `Restaurar lançamento financeiro ${entryId}`,
      };
    }
  } catch (err) {
    logger.warn("[maestro:executor] falha ao capturar before_snapshot", {
      tool: toolName,
      erro: err instanceof Error ? err.message : String(err),
    });
  }
  return null;
}

/**
 * Constrói a operação de reversão correspondente após uma escrita concluída com sucesso.
 */
function derivarOperacaoDeUndoPosEscrita(
  toolName: string,
  snapshotAnterior: SnapshotPreEscrita | null,
  resultado: unknown,
): MaestroUndoOperation | null {
  if (snapshotAnterior) {
    return {
      kind: "restore_row",
      table: snapshotAnterior.table,
      record_id: snapshotAnterior.recordId,
      previous_values: snapshotAnterior.previousValues,
      description: snapshotAnterior.description,
    };
  }

  // Criações reversíveis por exclusão segura filtrada por `organization_id`
  if (toolName === "crm_create_lead" || /^crm_.*create_lead/i.test(toolName)) {
    const id = extrairIdCriadoDoResultado(resultado, ["lead_id"]);
    if (id) {
      return {
        kind: "delete_row",
        table: "crm_leads",
        record_id: id,
        description: `Remover negócio recém-criado (${id})`,
      };
    }
  }

  if (/^crm_.*create_task/i.test(toolName)) {
    const id = extrairIdCriadoDoResultado(resultado, ["task_id"]);
    if (id) {
      return {
        kind: "delete_row",
        table: "crm_tasks",
        record_id: id,
        description: `Remover tarefa recém-criada (${id})`,
      };
    }
  }

  if (/^crm_.*create_contact/i.test(toolName)) {
    const id = extrairIdCriadoDoResultado(resultado, ["contact_id"]);
    if (id) {
      return {
        kind: "delete_row",
        table: "contacts",
        record_id: id,
        description: `Remover contato recém-criado (${id})`,
      };
    }
  }

  if (/^crm_.*create_financial_entry/i.test(toolName)) {
    const id = extrairIdCriadoDoResultado(resultado, ["entry_id", "financial_entry_id"]);
    if (id) {
      return {
        kind: "delete_row",
        table: "financial_entries",
        record_id: id,
        description: `Remover lançamento financeiro recém-criado (${id})`,
      };
    }
  }

  if (/^crm_.*(create|add)_conversation_note/i.test(toolName)) {
    const id = extrairIdCriadoDoResultado(resultado, ["note_id"]);
    if (id) {
      return {
        kind: "delete_row",
        table: "conversation_notes",
        record_id: id,
        description: `Remover nota interna da conversa (${id})`,
      };
    }
  }

  if (/^crm_.*(create|add)_lead_note/i.test(toolName)) {
    const id = extrairIdCriadoDoResultado(resultado, ["note_id"]);
    if (id) {
      return {
        kind: "delete_row",
        table: "lead_notes",
        record_id: id,
        description: `Remover anotação da ficha (${id})`,
      };
    }
  }

  if (toolName === "crm_book_appointment" || toolName === "crm_find_and_book_appointment") {
    const id = extrairIdCriadoDoResultado(resultado, ["appointment_id"]);
    if (id) {
      return {
        kind: "restore_row",
        table: "calendar_appointments",
        record_id: id,
        previous_values: {
          status: "cancelled",
          cancellation_reason: "Desfeito pelo Maestro a pedido do usuário",
        },
        description: `Cancelar compromisso recém-agendado (${id})`,
      };
    }
  }

  return null;
}

function montarPreviaDeConfirmacao(
  step: MaestroMissionStepRow,
   dagStepReason?: string | null,
): string {
  const especialista = getSpecialistMeta(step.specialist_key);
  const motivo = dagStepReason?.trim()
    ? ` Motivo do alerta: ${dagStepReason.trim()}`
    : "";
  return `Confirmação necessária (${especialista.agentName}): ${step.title}.${motivo} Responda ou confirme com "${step.confirmation_code ?? "SIM"}" para autorizar.`;
}

interface ExecutarPassoOutput {
  stepAtualizado: MaestroMissionStepRow;
  tokensIn: number;
  tokensOut: number;
  costCents: number;
}

async function executarPassoDoEspecialista(params: {
  admin: SupabaseClient;
  mission: MaestroMissionRow;
  step: MaestroMissionStepRow;
  missionRole: Role;
  isPlatformAdmin: boolean;
  blueprint: TenantOperationalBlueprint;
  unifiedMemory?: MaestroUnifiedMemory | null;
  completedParents: ReadonlyArray<MaestroMissionStepRow>;
  availableToolsSource: ReadonlyArray<McpToolDefinition>;
}): Promise<ExecutarPassoOutput> {
  const {
    admin,
    mission,
    step,
    missionRole,
    isPlatformAdmin,
    blueprint,
    unifiedMemory,
    completedParents,
    availableToolsSource,
  } = params;

  const agoraInicioIso = new Date().toISOString();
  await admin
    .from("maestro_mission_steps")
    .update({ status: "running", updated_at: agoraInicioIso })
    .eq("organization_id", mission.organization_id)
    .eq("id", step.id);

  let runtimeModel: Awaited<ReturnType<typeof resolveMaestroModelForOrg>>;
  try {
    runtimeModel = await resolveMaestroModelForOrg({
      admin,
      organizationId: mission.organization_id,
      pointId: "maestro_especialista",
      specialistKey: step.specialist_key,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const falho: MaestroMissionStepRow = {
      ...step,
      status: "failed",
      error_message: msg,
      updated_at: new Date().toISOString(),
    };
    await admin
      .from("maestro_mission_steps")
      .update({
        status: "failed",
        error_message: msg,
        updated_at: falho.updated_at,
      })
      .eq("organization_id", mission.organization_id)
      .eq("id", step.id);
    return { stepAtualizado: falho, tokensIn: 0, tokensOut: 0, costCents: 0 };
  }

  // Filtra ferramentas reais autorizadas para o papel do solicitante, módulos e capacidades
  const toolsElegiveis = availableToolsSource.filter((def) => {
    if (!operadorAtendePapelDaTool(missionRole, def.requiresRole, def.name)) return false;
    if (
      (def.name.startsWith("platform_") || step.specialist_key === "esp_plataforma_saas") &&
      !isPlatformAdmin
    ) {
      return false;
    }
    if (deModuloDesligado(def.name, blueprint.enabledModules)) return false;
    if (deCapacidadeDesligada(def.name, blueprint.enabledCapabilities)) return false;
    return true;
  });

  const toolsDoEspecialista = selectToolsForSpecialistStep(
    step.specialist_key,
    `${step.title} ${step.instruction}`,
    toolsElegiveis,
    24,
  );

  // União: preserva 100% das tools elegíveis do especialista + eventuais tools extras habilitadas pelo usuário em `publishedToolIds`
  const toolsSelecionadas = [...toolsDoEspecialista];
  if (runtimeModel.publishedToolIds && runtimeModel.publishedToolIds.length > 0) {
    const jaIncluidas = new Set(toolsSelecionadas.map((t) => t.name));
    for (const extraId of runtimeModel.publishedToolIds) {
      if (jaIncluidas.has(extraId)) continue;
      const extraDef = toolsElegiveis.find((t) => t.name === extraId);
      if (extraDef) {
        toolsSelecionadas.push(extraDef);
        jaIncluidas.add(extraId);
      }
    }
  }

  // Contexto MCP de escopo organizacional do gestor (sem `contatoDoTurno` e sem string vazia em `apiTokenId`)
  const mcpCtx = construirContextoMcp({
    organizationId: mission.organization_id,
    userId: mission.requested_by_user_id,
    role: missionRole,
    tokenScopes: ["mcp:read", "mcp:write"],
    supabase: admin,
  });

  const recibos: MaestroToolCallReceipt[] = [];
  const snapshotsCapturados: Record<string, unknown> = {};
  const operacoesUndo: MaestroUndoOperation[] = [];

  const toolSet: ToolSet = {};
  for (const def of toolsSelecionadas) {
    const inputSchema = buildMaestroToolInputSchema(
      def.inputSchema as Record<string, z.ZodTypeAny>,
    );
    const wrappedTool: Tool = tool({
      description: def.description,
      inputSchema,
      execute: async (rawArgs: unknown) => {
        const t0 = Date.now();
        const higiene = higienizarUuidsDeAterro(
          def.inputSchema as Record<string, z.ZodTypeAny>,
          (rawArgs ?? {}) as Record<string, unknown>,
        );
        const argsRecord = higiene.limpos;
        const argsAudit = def.redigirParaAuditoria
          ? def.redigirParaAuditoria(argsRecord)
          : argsRecord;

        const snapshotPre =
          def.category !== "read"
            ? await capturarSnapshotAntesDaEscrita(
                admin,
                mission.organization_id,
                def.name,
                argsRecord,
              )
            : null;

        if (snapshotPre) {
          snapshotsCapturados[`${snapshotPre.table}:${snapshotPre.recordId}`] =
            snapshotPre.previousValues;
        }

        try {
          const resultado = await def.handler(argsRecord as never, mcpCtx);
          const recusa = detectarRecusaLogicaDoHandler(resultado);
          const sucesso = recusa === null;
          const duracaoMs = Date.now() - t0;

          void auditMcpToolCall({
            ctx: mcpCtx,
            toolName: def.name,
            args: argsAudit,
            durationMs: duracaoMs,
            success: sucesso,
            errorMessage: recusa ?? undefined,
          });

          recibos.push({
            tool_name: def.name,
            category: def.category,
            args: argsAudit,
            ok: sucesso,
            result_preview: truncarResultadoParaRecibo(resultado),
            error_message: recusa,
            duration_ms: duracaoMs,
            executed_at: new Date().toISOString(),
          });

          if (sucesso && def.category !== "read") {
            const undoOp = derivarOperacaoDeUndoPosEscrita(def.name, snapshotPre, resultado);
            if (undoOp) {
              operacoesUndo.push(undoOp);
            }
          }

          return resultado;
        } catch (err) {
          const msgErro = err instanceof Error ? err.message : String(err);
          const duracaoMs = Date.now() - t0;

          void auditMcpToolCall({
            ctx: mcpCtx,
            toolName: def.name,
            args: argsAudit,
            durationMs: duracaoMs,
            success: false,
            errorMessage: msgErro,
          });

          recibos.push({
            tool_name: def.name,
            category: def.category,
            args: argsAudit,
            ok: false,
            result_preview: null,
            error_message: msgErro,
            duration_ms: duracaoMs,
            executed_at: new Date().toISOString(),
          });

          return {
            ok: false,
            error: msgErro,
          };
        }
      },
    });

    toolSet[def.name] = wrappedTool;
  }

  const metaEspecialista = getSpecialistMeta(step.specialist_key);
  const baseSystemPrompt = runtimeModel.systemPromptOverride ?? metaEspecialista.systemPrompt;
  const blocoMemoriaEspecialista = formatUnifiedMemoryForPrompt(unifiedMemory, "specialist");
  const systemPrompt = blocoMemoriaEspecialista
    ? `${baseSystemPrompt}\n\n${blocoMemoriaEspecialista}`
    : baseSystemPrompt;

  const contextoPais = formatCompletedParentsContext(completedParents);

  const promptPasso = [
    `EMPRESA: ${blueprint.organizationName} | Fuso horário: ${blueprint.timezone} | Moeda: ${blueprint.currency}`,
    buildMaestroTemporalContextBlock(blueprint.timezone),
    `PEDIDO GLOBAL DO SOLICITANTE: "${mission.raw_text}"`,
    `PASSO ATUAL [${step.step_key}] (${step.risk_level}): ${step.title}`,
    `INSTRUÇÃO DO PASSO:\n${step.instruction}`,
    `RESULTADOS DOS PASSOS ANTERIORES DEPENDENTES:\n${contextoPais}`,
    `ENTIDADES RESOLVIDAS DA MISSÃO:\n${JSON.stringify(mission.resolved_entities)}`,
    `FUNIS E ETAPAS ATIVOS:\n${JSON.stringify(
      blueprint.pipelines.map((p) => ({
        id: p.id,
        name: p.name,
        vocabulary: p.vocabulary,
        stages: p.stages.map((s) => ({ id: s.id, name: s.name })),
      })),
    )}`,
    `CONTAS FINANCEIRAS ATIVAS: ${JSON.stringify(blueprint.financialAccounts)}`,
  ].join("\n\n");

  const inicioLlmMs = Date.now();
  try {
    const resposta = await generateText({
      model: runtimeModel.model,
      system: systemPrompt,
      prompt: promptPasso,
      tools: Object.keys(toolSet).length > 0 ? toolSet : undefined,
      stopWhen: stepCountIs(Math.min(runtimeModel.maxSteps, 12)),
      temperature: temperaturaCompativel(runtimeModel.modelId),
      providerOptions: buildMaestroFastProviderOptions(
        runtimeModel.provider,
        runtimeModel.modelId,
      ),
      maxRetries: 1,
    });

    let tokensIn = resposta.totalUsage?.inputTokens ?? 0;
    let tokensOut = resposta.totalUsage?.outputTokens ?? 0;
    if (tokensIn === 0 && tokensOut === 0 && Array.isArray(resposta.steps)) {
      for (const s of resposta.steps) {
        tokensIn += s.usage?.inputTokens ?? 0;
        tokensOut += s.usage?.outputTokens ?? 0;
      }
    }

    const costCents =
      (await computeCostCents({
        provider: runtimeModel.provider,
        model: runtimeModel.modelId,
        inputTokens: tokensIn,
        outputTokens: tokensOut,
      })) ?? 0;

    await registrarChamadaDeIa(admin, {
      organization_id: mission.organization_id,
      agent_id: runtimeModel.agentId,
      purpose: "maestro_especialista",
      provider: runtimeModel.provider,
      model: runtimeModel.modelId,
      input_tokens: tokensIn,
      output_tokens: tokensOut,
      cost_cents: costCents,
      latency_ms: Date.now() - inicioLlmMs,
    });

    const beforeSnapshotFinal =
      Object.keys(snapshotsCapturados).length > 0 ? snapshotsCapturados : null;
    const undoActionFinal: MaestroUndoAction | null =
      operacoesUndo.length > 0 ? { operations: operacoesUndo } : null;
    const undoStatusFinal: MaestroUndoStatus =
      operacoesUndo.length > 0 ? "available" : "not_applicable";
    const resumoPasso =
      resposta.text.trim() ||
      (recibos.length > 0
        ? `Executadas ${recibos.filter((r) => r.ok).length}/${recibos.length} chamadas de ferramentas.`
        : "Passo concluído.");

    const agoraFim = new Date().toISOString();
    const idsExtraidosDoPasso = extractStepOutputIds({ tool_calls: recibos });
    const outputData: Record<string, unknown> = {
      text: resumoPasso,
      tool_calls_count: recibos.length,
      successful_writes: recibos.filter((r) => r.category !== "read" && r.ok).length,
      extracted_ids: idsExtraidosDoPasso,
    };

    await admin
      .from("maestro_mission_steps")
      .update({
        agent_id: runtimeModel.agentId,
        status: "completed",
        tool_calls: recibos,
        output_data: outputData,
        before_snapshot: beforeSnapshotFinal,
        undo_action: undoActionFinal,
        undo_status: undoStatusFinal,
        summary: resumoPasso,
        error_message: null,
        updated_at: agoraFim,
      })
      .eq("organization_id", mission.organization_id)
      .eq("id", step.id);

    return {
      stepAtualizado: {
        ...step,
        agent_id: runtimeModel.agentId,
        status: "completed",
        tool_calls: recibos,
        output_data: outputData,
        before_snapshot: beforeSnapshotFinal,
        undo_action: undoActionFinal,
        undo_status: undoStatusFinal,
        summary: resumoPasso,
        error_message: null,
        updated_at: agoraFim,
      },
      tokensIn,
      tokensOut,
      costCents,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await registrarChamadaDeIa(admin, {
      organization_id: mission.organization_id,
      agent_id: runtimeModel.agentId,
      purpose: "maestro_especialista",
      provider: runtimeModel.provider,
      model: runtimeModel.modelId,
      input_tokens: 0,
      output_tokens: 0,
      cost_cents: 0,
      latency_ms: Date.now() - inicioLlmMs,
      erro: { message: msg },
    });

    const agoraErro = new Date().toISOString();
    const beforeSnapshotParcial =
      Object.keys(snapshotsCapturados).length > 0 ? snapshotsCapturados : null;
    const undoActionParcial: MaestroUndoAction | null =
      operacoesUndo.length > 0 ? { operations: operacoesUndo } : null;
    const undoStatusParcial: MaestroUndoStatus =
      operacoesUndo.length > 0 ? "available" : "not_applicable";

    await admin
      .from("maestro_mission_steps")
      .update({
        agent_id: runtimeModel.agentId,
        status: "failed",
        tool_calls: recibos,
        before_snapshot: beforeSnapshotParcial,
        undo_action: undoActionParcial,
        undo_status: undoStatusParcial,
        error_message: msg.slice(0, 800),
        updated_at: agoraErro,
      })
      .eq("organization_id", mission.organization_id)
      .eq("id", step.id);

    return {
      stepAtualizado: {
        ...step,
        agent_id: runtimeModel.agentId,
        status: "failed",
        tool_calls: recibos,
        before_snapshot: beforeSnapshotParcial,
        undo_action: undoActionParcial,
        undo_status: undoStatusParcial,
        error_message: msg.slice(0, 800),
        updated_at: agoraErro,
      },
      tokensIn: 0,
      tokensOut: 0,
      costCents: 0,
    };
  }
}

async function sintetizarResumoFinalSePedido(params: {
  admin: SupabaseClient;
  organizationId: string;
  missionId: string;
  originChannel: string;
  textoResumo: string;
  uploadVoice?: (audio: Buffer, mimeType: string, missionId: string) => Promise<string>;
}): Promise<{
  finalVoicePath: string | null;
  voiceAudioBase64: string | null;
  voiceMimeType: string | null;
  voiceEngineUsed: MaestroVoiceEngineUsed | null;
  voiceNameUsed: string | null;
}> {
  const { admin, organizationId, missionId, originChannel, textoResumo, uploadVoice } = params;
  try {
    const textoLimpo = textoFalavel(textoResumo, 900);
    if (!textoLimpo) {
      return {
        finalVoicePath: null,
        voiceAudioBase64: null,
        voiceMimeType: null,
        voiceEngineUsed: null,
        voiceNameUsed: null,
      };
    }

    const voz = await sintetizarVozDoMaestro(admin, organizationId, {
      texto: textoLimpo,
      formatoPreferido: originChannel === "whatsapp" ? "ogg_opus" : "mp3",
    });

    if (!voz) {
      return {
        finalVoicePath: null,
        voiceAudioBase64: null,
        voiceMimeType: null,
        voiceEngineUsed: null,
        voiceNameUsed: null,
      };
    }

    const base64 = voz.audio.toString("base64");
    const finalVoicePath = uploadVoice
      ? await uploadVoice(voz.audio, voz.mimeType, missionId)
      : `inline:${voz.engineUsed}:${voz.voiceName}`;

    return {
      finalVoicePath,
      voiceAudioBase64: base64,
      voiceMimeType: voz.mimeType,
      voiceEngineUsed: voz.engineUsed,
      voiceNameUsed: voz.voiceName,
    };
  } catch (err) {
    logger.warn("[maestro:voz] falha não-fatal ao sintetizar resumo em voz", {
      organization_id: organizationId,
      mission_id: missionId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return {
      finalVoicePath: null,
      voiceAudioBase64: null,
      voiceMimeType: null,
      voiceEngineUsed: null,
      voiceNameUsed: null,
    };
  }
}

const ENSINO_DE_MEMORIA_DURAVEL_RE =
  /\b(?:sempre|nunca|prefir[oa]|preferencia|regra|politica|padrao|lembre|lembrar|guarde|guardar|memorize|a\s+partir\s+de\s+agora|toda\s+vez)\b/i;

function pedidoContemEnsinoDuravel(rawText: string): boolean {
  const semAcento = rawText.normalize("NFD").replace(/\p{Diacritic}/gu, "");
  return ENSINO_DE_MEMORIA_DURAVEL_RE.test(semAcento);
}

/**
 * Via Expressa de Consulta Direta (`direct_read`) do próprio Maestro:
 * responde perguntas, diagnósticos e resumos operacionais em 1 única chamada LLM
 * equipada apenas com ferramentas de leitura (`category === "read"`), sem precisar
 * delegar aos especialistas nem acionar o Inspetor LLM.
 */
async function executarConsultaDiretaPeloMaestro(params: {
  admin: SupabaseClient;
  mission: MaestroMissionRow;
  missionRole: Role;
  isPlatformAdmin: boolean;
  blueprint: TenantOperationalBlueprint;
  resolvedEntities: ResolvedEntities;
  unifiedMemory: MaestroUnifiedMemory;
  availableToolsSource: ReadonlyArray<McpToolDefinition>;
  uploadVoice?: (audio: Buffer, mimeType: string, missionId: string) => Promise<string>;
}): Promise<ExecuteMaestroMissionResult> {
  const {
    admin,
    mission,
    missionRole,
    isPlatformAdmin,
    blueprint,
    resolvedEntities,
    unifiedMemory,
    availableToolsSource,
    uploadVoice,
  } = params;

  const runtimeModel = await resolveMaestroModelForOrg({
    admin,
    organizationId: mission.organization_id,
    pointId: "maestro_planejador",
    preferOrchestratorAgent: true,
  });

  const toolsLeituraElegiveis = availableToolsSource.filter((def) => {
    if (def.category !== "read") return false;
    if (!operadorAtendePapelDaTool(missionRole, def.requiresRole, def.name)) return false;
    if (def.name.startsWith("platform_") && !isPlatformAdmin) return false;
    if (deModuloDesligado(def.name, blueprint.enabledModules)) return false;
    if (deCapacidadeDesligada(def.name, blueprint.enabledCapabilities)) return false;
    return true;
  });

  const toolsSelecionadas = selectReadToolsForMaestroDirectQuery(
    mission.raw_text,
    toolsLeituraElegiveis,
    16,
  );

  const mcpCtx = construirContextoMcp({
    organizationId: mission.organization_id,
    userId: mission.requested_by_user_id,
    role: missionRole,
    tokenScopes: ["mcp:read"],
    supabase: admin,
  });

  const recibos: MaestroToolCallReceipt[] = [];
  const toolSet: ToolSet = {};

  for (const def of toolsSelecionadas) {
    const inputSchema = buildMaestroToolInputSchema(
      def.inputSchema as Record<string, z.ZodTypeAny>,
    );
    toolSet[def.name] = tool({
      description: def.description,
      inputSchema,
      execute: async (rawArgs: unknown) => {
        const t0 = Date.now();
        const higiene = higienizarUuidsDeAterro(
          def.inputSchema as Record<string, z.ZodTypeAny>,
          (rawArgs ?? {}) as Record<string, unknown>,
        );
        const argsRecord = higiene.limpos;
        const argsAudit = def.redigirParaAuditoria
          ? def.redigirParaAuditoria(argsRecord)
          : argsRecord;

        try {
          const resultado = await def.handler(argsRecord as never, mcpCtx);
          const recusa = detectarRecusaLogicaDoHandler(resultado);
          const sucesso = recusa === null;
          const duracaoMs = Date.now() - t0;

          void auditMcpToolCall({
            ctx: mcpCtx,
            toolName: def.name,
            args: argsAudit,
            durationMs: duracaoMs,
            success: sucesso,
            errorMessage: recusa ?? undefined,
          });

          recibos.push({
            tool_name: def.name,
            category: def.category,
            args: argsAudit,
            ok: sucesso,
            result_preview: truncarResultadoParaRecibo(resultado),
            error_message: recusa,
            duration_ms: duracaoMs,
            executed_at: new Date().toISOString(),
          });

          return resultado;
        } catch (err) {
          const msgErro = err instanceof Error ? err.message : String(err);
          const duracaoMs = Date.now() - t0;

          void auditMcpToolCall({
            ctx: mcpCtx,
            toolName: def.name,
            args: argsAudit,
            durationMs: duracaoMs,
            success: false,
            errorMessage: msgErro,
          });

          recibos.push({
            tool_name: def.name,
            category: def.category,
            args: argsAudit,
            ok: false,
            result_preview: null,
            error_message: msgErro,
            duration_ms: duracaoMs,
            executed_at: new Date().toISOString(),
          });

          return { ok: false, error: msgErro };
        }
      },
    });
  }

  const blocoMemoria = formatUnifiedMemoryForPrompt(unifiedMemory, "planner");
  const systemDirect = [
    MAESTRO_ORCHESTRATOR_META.systemPrompt,
    "MODO CONSULTA DIRETA EXPRESSA (SEM DELEGAÇÃO):",
    "- Esta solicitação é uma consulta/diagnóstico de leitura: responda VOCÊ MESMO agora consultando diretamente as ferramentas de leitura disponíveis.",
    "- Utilize exatamente as datas de 'hoje', 'semana corrente' ou 'mês corrente' informadas na REFERÊNCIA TEMPORAL VERIFICADA quando o usuário pedir períodos relativos ('desta semana', 'hoje', 'este mês').",
    "- Nunca invente valores, saldos ou quantidades: consulte a ferramenta correspondente primeiro e baseie sua resposta 100% nos dados reais retornados (se estiver zerado ou sem lançamentos no período, informe com transparência e naturalidade).",
    "- Responda em português do Brasil claro, direto, executivo e sem jargão técnico nem UUIDs crus.",
    blocoMemoria,
  ]
    .filter(Boolean)
    .join("\n\n");

  const promptDirect = [
    `EMPRESA: ${blueprint.organizationName} | Fuso horário: ${blueprint.timezone} | Moeda: ${blueprint.currency}`,
    buildMaestroTemporalContextBlock(blueprint.timezone),
    `PAPEL DO SOLICITANTE: ${missionRole} | Admin de plataforma: ${isPlatformAdmin ? "sim" : "não"}`,
    `CONTEXTO DA TELA ABERTA: ${JSON.stringify(mission.active_context ?? {})}`,
    `ENTIDADES JÁ IDENTIFICADAS: ${JSON.stringify(resolvedEntities)}`,
    `FUNIS E ETAPAS ATIVOS: ${JSON.stringify(
      blueprint.pipelines.map((p) => ({
        id: p.id,
        name: p.name,
        vocabulary: p.vocabulary,
        stages: p.stages.map((s) => ({ id: s.id, name: s.name })),
      })),
    )}`,
    `CONTAS FINANCEIRAS ATIVAS: ${JSON.stringify(blueprint.financialAccounts)}`,
    `CONSULTA DO USUÁRIO:\n"""\n${mission.raw_text}\n"""`,
  ].join("\n\n");

  const inicioLlmMs = Date.now();
  const resposta = await generateText({
    model: runtimeModel.model,
    system: systemDirect,
    prompt: promptDirect,
    tools: Object.keys(toolSet).length > 0 ? toolSet : undefined,
    stopWhen: stepCountIs(6),
    temperature: temperaturaCompativel(runtimeModel.modelId),
    providerOptions: buildMaestroFastProviderOptions(
      runtimeModel.provider,
      runtimeModel.modelId,
    ),
    maxRetries: 1,
  });

  let tokensIn = resposta.totalUsage?.inputTokens ?? 0;
  let tokensOut = resposta.totalUsage?.outputTokens ?? 0;
  if (tokensIn === 0 && tokensOut === 0 && Array.isArray(resposta.steps)) {
    for (const s of resposta.steps) {
      tokensIn += s.usage?.inputTokens ?? 0;
      tokensOut += s.usage?.outputTokens ?? 0;
    }
  }

  const costCents =
    (await computeCostCents({
      provider: runtimeModel.provider,
      model: runtimeModel.modelId,
      inputTokens: tokensIn,
      outputTokens: tokensOut,
    })) ?? 0;

  await registrarChamadaDeIa(admin, {
    organization_id: mission.organization_id,
    agent_id: runtimeModel.agentId,
    purpose: "maestro_planejador",
    provider: runtimeModel.provider,
    model: runtimeModel.modelId,
    input_tokens: tokensIn,
    output_tokens: tokensOut,
    cost_cents: costCents,
    latency_ms: Date.now() - inicioLlmMs,
  });

  const resumoFinal =
    resposta.text.trim() ||
    (recibos.length > 0
      ? `Consulta concluída (${recibos.filter((r) => r.ok).length} leitura(s) realizada(s)).`
      : "Consulta concluída.");

  const vereditoDireto: InspectorVerdict & {
    direct_read?: boolean;
    tool_calls?: MaestroToolCallReceipt[];
  } = {
    approved: true,
    score: 100,
    deterministic_passed: true,
    discrepancies: [],
    missing_receipt_steps: [],
    executive_summary: resumoFinal,
    inspected_at: new Date().toISOString(),
    direct_read: true,
    tool_calls: recibos,
  };

  const vozRes = mission.reply_with_voice
    ? await sintetizarResumoFinalSePedido({
        admin,
        organizationId: mission.organization_id,
        missionId: mission.id,
        originChannel: mission.origin_channel,
        textoResumo: resumoFinal,
        uploadVoice,
      })
    : {
        finalVoicePath: null,
        voiceAudioBase64: null,
        voiceMimeType: null,
        voiceEngineUsed: null,
        voiceNameUsed: null,
      };

  const totalTokensIn = mission.tokens_in + tokensIn;
  const totalTokensOut = mission.tokens_out + tokensOut;
  const totalCostCents = mission.cost_cents + costCents;
  const agoraConclusao = new Date().toISOString();

  await admin
    .from("maestro_missions")
    .update({
      status: "completed",
      resolved_entities: resolvedEntities as unknown as Record<string, unknown>,
      dag_plan: [],
      inspector_verdict: vereditoDireto as unknown as Record<string, unknown>,
      final_summary: resumoFinal,
      final_voice_path: vozRes.finalVoicePath,
      error_message: null,
      tokens_in: totalTokensIn,
      tokens_out: totalTokensOut,
      cost_cents: Math.round(totalCostCents),
      completed_at: agoraConclusao,
      locked_by: null,
      locked_at: null,
      updated_at: agoraConclusao,
    })
    .eq("organization_id", mission.organization_id)
    .eq("id", mission.id);

  void audit({
    action: "ai_agent.run_completed",
    organizationId: mission.organization_id,
    actorUserId: mission.requested_by_user_id,
    resourceType: "maestro_mission",
    resourceId: mission.id,
    metadata: {
      direct_read: true,
      tool_calls_count: recibos.length,
      score: 100,
    },
  });

  const missaoFinal = await loadMaestroMissionWithSteps(
    mission.organization_id,
    mission.id,
    admin,
  );

  if (missaoFinal) {
    await consolidateMissionIntoContinuousMemory(admin, {
      organizationId: mission.organization_id,
      mission: missaoFinal,
      userRole: missionRole,
      isPlatformAdmin,
      unifiedMemory,
      skipLlmExtraction: !pedidoContemEnsinoDuravel(mission.raw_text),
    });
  }

  return {
    mission: missaoFinal!,
    voiceAudioBase64: vozRes.voiceAudioBase64,
    voiceMimeType: vozRes.voiceMimeType,
    voiceEngineUsed: vozRes.voiceEngineUsed,
    voiceNameUsed: vozRes.voiceNameUsed,
  };
}

/**
 * Executa (ou retoma) uma missão do Maestro onda por onda em paralelo (`Promise.all`),
 * aplicando gates de confirmação para passos críticos e revisão final pelo Inspetor.
 */
export async function executeMaestroMission(
  options: ExecuteMaestroMissionOptions,
): Promise<ExecuteMaestroMissionResult> {
  const admin = createAdminClient();
  const carregada = await loadMaestroMissionWithSteps(
    options.organizationId,
    options.missionId,
    admin,
  );

  if (!carregada) {
    throw new Error(`Missão do Maestro não encontrada: ${options.missionId}`);
  }

  if (
    carregada.status === "completed" ||
    carregada.status === "cancelled" ||
    carregada.status === "undone"
  ) {
    return { mission: carregada };
  }

  const missionRole = normalizarPapel(carregada.requested_by_role);
  const isPlatformAdmin =
    options.isPlatformAdmin ??
    (await verificarPlatformAdmin(admin, carregada.requested_by_user_id));

  let totalTokensIn = carregada.tokens_in;
  let totalTokensOut = carregada.tokens_out;
  let totalCostCents = carregada.cost_cents;

  void audit({
    action: "ai_agent.run_started",
    organizationId: options.organizationId,
    actorUserId: carregada.requested_by_user_id,
    resourceType: "maestro_mission",
    resourceId: carregada.id,
    metadata: {
      origin_channel: carregada.origin_channel,
      input_mode: carregada.input_mode,
      session_id: carregada.session_id ?? null,
    },
  });

  try {
    const blueprint = await loadTenantOperationalBlueprint(options.organizationId, admin);
    const unifiedMemory = await loadMaestroUnifiedMemory(admin, {
      organizationId: options.organizationId,
      userId: carregada.requested_by_user_id,
      sessionId: carregada.session_id ?? null,
      excludeMissionId: carregada.id,
      timezone: blueprint.timezone,
    });

    let steps = [...carregada.steps];
    let dagPlan = [...carregada.dag_plan];
    let resolvedEntitiesObj = carregada.resolved_entities;
    let goalSummary: string | null = null;

    // 1. Planejamento inicial (ou Via Expressa de Consulta Direta) quando a missão ainda não possui passos materializados
    if (steps.length === 0) {
      const modoExecucao = classifyMaestroExecutionMode(carregada.raw_text);

      await admin
        .from("maestro_missions")
        .update({
          status: modoExecucao === "direct_read" ? "running" : "planning",
          attempts: carregada.attempts + 1,
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", options.organizationId)
        .eq("id", carregada.id);

      const resolved: ResolvedEntities = await resolveEntitiesForCommand({
        organizationId: options.organizationId,
        rawText: carregada.raw_text,
        activeContext: carregada.active_context,
        workingContext: unifiedMemory.session?.working_context ?? null,
        blueprint,
        supabase: admin,
      });

      resolvedEntitiesObj = resolved;

      if (modoExecucao === "direct_read") {
        return await executarConsultaDiretaPeloMaestro({
          admin,
          mission: carregada,
          missionRole,
          isPlatformAdmin,
          blueprint,
          resolvedEntities: resolved,
          unifiedMemory,
          availableToolsSource: options.availableToolsOverride ?? allTools,
          uploadVoice: options.uploadVoice,
        });
      }

      const plan = await planMissionDag({
        organizationId: options.organizationId,
        rawText: carregada.raw_text,
        requestedByRole: missionRole,
        isPlatformAdmin,
        activeContext: carregada.active_context,
        blueprint,
        resolvedEntities: resolved,
        unifiedMemory,
        supabase: admin,
      });

      totalTokensIn += plan.tokens_in;
      totalTokensOut += plan.tokens_out;
      totalCostCents += plan.cost_cents;
      dagPlan = plan.steps;
      goalSummary = plan.goal_summary;

      await admin
        .from("maestro_missions")
        .update({
          resolved_entities: resolved as unknown as Record<string, unknown>,
          dag_plan: dagPlan as unknown as Record<string, unknown>[],
          tokens_in: totalTokensIn,
          tokens_out: totalTokensOut,
          cost_cents: Math.round(totalCostCents),
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", options.organizationId)
        .eq("id", carregada.id);

      if (plan.steps.length === 0) {
        const resumoDireto =
          plan.direct_answer?.trim() || plan.goal_summary || "Solicitação concluída.";
        const vereditoDireto: InspectorVerdict = {
          approved: true,
          score: 100,
          deterministic_passed: true,
          discrepancies: [],
          missing_receipt_steps: [],
          executive_summary: resumoDireto,
          inspected_at: new Date().toISOString(),
        };

        const vozRes = carregada.reply_with_voice
          ? await sintetizarResumoFinalSePedido({
              admin,
              organizationId: options.organizationId,
              missionId: carregada.id,
              originChannel: carregada.origin_channel,
              textoResumo: resumoDireto,
              uploadVoice: options.uploadVoice,
            })
          : {
              finalVoicePath: null,
              voiceAudioBase64: null,
              voiceMimeType: null,
              voiceEngineUsed: null,
              voiceNameUsed: null,
            };

        const agoraConclusao = new Date().toISOString();
        await admin
          .from("maestro_missions")
          .update({
            status: "completed",
            inspector_verdict: vereditoDireto as unknown as Record<string, unknown>,
            final_summary: resumoDireto,
            final_voice_path: vozRes.finalVoicePath,
            tokens_in: totalTokensIn,
            tokens_out: totalTokensOut,
            cost_cents: Math.round(totalCostCents),
            completed_at: agoraConclusao,
            locked_by: null,
            locked_at: null,
            updated_at: agoraConclusao,
          })
          .eq("organization_id", options.organizationId)
          .eq("id", carregada.id);

        void audit({
          action: "ai_agent.run_completed",
          organizationId: options.organizationId,
          actorUserId: carregada.requested_by_user_id,
          resourceType: "maestro_mission",
          resourceId: carregada.id,
          metadata: { direct_answer: true, score: 100 },
        });

        const missaoFinal = await loadMaestroMissionWithSteps(
          options.organizationId,
          carregada.id,
          admin,
        );

        if (missaoFinal) {
          await consolidateMissionIntoContinuousMemory(admin, {
            organizationId: options.organizationId,
            mission: missaoFinal,
            userRole: missionRole,
            isPlatformAdmin,
            unifiedMemory,
            skipLlmExtraction: !pedidoContemEnsinoDuravel(carregada.raw_text),
          });
        }

        return {
          mission: missaoFinal!,
          voiceAudioBase64: vozRes.voiceAudioBase64,
          voiceMimeType: vozRes.voiceMimeType,
          voiceEngineUsed: vozRes.voiceEngineUsed,
          voiceNameUsed: vozRes.voiceNameUsed,
        };
      }

      if (plan.steps.length > 0) {
        const payloadInsert = plan.steps.map((st) => ({
          mission_id: carregada.id,
          organization_id: options.organizationId,
          step_key: st.step_key,
          wave_index: st.wave_index,
          specialist_key: st.specialist_key,
          title: st.title,
          instruction: st.instruction,
          depends_on: st.depends_on,
          risk_level: st.risk_level,
          status: "pending",
          confirmation_code: st.risk_level === "critico" ? "SIM" : null,
          confirmation_preview:
            st.risk_level === "critico" && st.requires_confirmation_reason
              ? st.requires_confirmation_reason
              : null,
        }));

        const { data: inseridos, error: erroInsertSteps } = await admin
          .from("maestro_mission_steps")
          .upsert(payloadInsert, { onConflict: "mission_id,step_key" })
          .select("*");

        if (erroInsertSteps) {
          throw new Error(`Falha ao gravar passos da missão: ${erroInsertSteps.message}`);
        }

        steps = ((inseridos ?? []) as Array<Record<string, unknown>>)
          .map((r) => parseStepRow(r))
          .sort((a, b) => a.wave_index - b.wave_index);
      }
    }

    // 2. Execução Onda por Onda (`wave_index` 0, 1, 2...)
    await admin
      .from("maestro_missions")
      .update({
        status: "running",
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", options.organizationId)
      .eq("id", carregada.id);

    const missaoEmMemoria: MaestroMissionRow = {
      ...carregada,
      resolved_entities: resolvedEntitiesObj,
      dag_plan: dagPlan,
    };

    const stepsPorChave = new Map<string, MaestroMissionStepRow>(
      steps.map((s) => [s.step_key, s]),
    );
    const dagReasonPorChave = new Map<string, string | null>(
      dagPlan.map((d) => [d.step_key, d.requires_confirmation_reason ?? null]),
    );

    const ondasOrdenadas = [...new Set(steps.map((s) => s.wave_index))].sort((a, b) => a - b);
    const availableToolsSource = options.availableToolsOverride ?? allTools;

    for (const waveIndex of ondasOrdenadas) {
      const passosDaOnda = [...stepsPorChave.values()].filter((s) => s.wave_index === waveIndex);

      const resultadosDaOnda = await Promise.all(
        passosDaOnda.map(async (passo): Promise<ExecutarPassoOutput> => {
          if (
            passo.status === "completed" ||
            passo.status === "skipped" ||
            passo.status === "undone"
          ) {
            return { stepAtualizado: passo, tokensIn: 0, tokensOut: 0, costCents: 0 };
          }

          // Inspeciona o estado das dependências deste passo
          const pais = passo.depends_on
            .map((depKey) => stepsPorChave.get(depKey))
            .filter((p): p is MaestroMissionStepRow => p !== undefined);

          const algumPaiFalhou = pais.some(
            (p) => p.status === "failed" || p.status === "skipped",
          );
          if (algumPaiFalhou) {
            const agoraSkip = new Date().toISOString();
            const motivoSkip =
              "Passo pulado porque uma etapa anterior da qual dependia não foi concluída.";
            await admin
              .from("maestro_mission_steps")
              .update({
                status: "skipped",
                summary: motivoSkip,
                updated_at: agoraSkip,
              })
              .eq("organization_id", options.organizationId)
              .eq("id", passo.id);
            return {
              stepAtualizado: {
                ...passo,
                status: "skipped",
                summary: motivoSkip,
                updated_at: agoraSkip,
              },
              tokensIn: 0,
              tokensOut: 0,
              costCents: 0,
            };
          }

          const algumPaiAguardandoConfirmacao = pais.some(
            (p) => p.status === "awaiting_confirmation" || p.status === "pending",
          );
          if (algumPaiAguardandoConfirmacao) {
            // Pausa apenas este ramo dependente, mantendo-o `pending` para rodar após confirmação!
            return { stepAtualizado: passo, tokensIn: 0, tokensOut: 0, costCents: 0 };
          }

          // Gate de risco crítico: exige confirmação explícita antes de executar
          if (passo.risk_level === "critico" && passo.confirmed_at === null) {
            const codigo = passo.confirmation_code?.trim() || "SIM";
            const previa = montarPreviaDeConfirmacao(
              { ...passo, confirmation_code: codigo },
              dagReasonPorChave.get(passo.step_key) ?? passo.confirmation_preview,
            );
            const agoraWait = new Date().toISOString();
            await admin
              .from("maestro_mission_steps")
              .update({
                status: "awaiting_confirmation",
                confirmation_code: codigo,
                confirmation_preview: previa,
                updated_at: agoraWait,
              })
              .eq("organization_id", options.organizationId)
              .eq("id", passo.id);

            return {
              stepAtualizado: {
                ...passo,
                status: "awaiting_confirmation",
                confirmation_code: codigo,
                confirmation_preview: previa,
                updated_at: agoraWait,
              },
              tokensIn: 0,
              tokensOut: 0,
              costCents: 0,
            };
          }

          return executarPassoDoEspecialista({
            admin,
            mission: missaoEmMemoria,
            step: passo,
            missionRole,
            isPlatformAdmin,
            blueprint,
            unifiedMemory,
            completedParents: pais.filter((p) => p.status === "completed"),
            availableToolsSource,
          });
        }),
      );

      for (const res of resultadosDaOnda) {
        stepsPorChave.set(res.stepAtualizado.step_key, res.stepAtualizado);
        totalTokensIn += res.tokensIn;
        totalTokensOut += res.tokensOut;
        totalCostCents += res.costCents;
      }
    }

    const passosConsolidados = [...stepsPorChave.values()].sort(
      (a, b) => a.wave_index - b.wave_index,
    );

    const aguardandoConfirmacao = passosConsolidados.filter(
      (s) => s.status === "awaiting_confirmation",
    );

    if (aguardandoConfirmacao.length > 0) {
      const concluidosAteAqui = passosConsolidados.filter((s) => s.status === "completed");
      const linhasResumo: string[] = [];
      if (concluidosAteAqui.length > 0) {
        linhasResumo.push(
          `Passos concluídos imediatamente (${concluidosAteAqui.length}): ${concluidosAteAqui.map((s) => s.title).join("; ")}.`,
        );
      }
      for (const pendente of aguardandoConfirmacao) {
        linhasResumo.push(
          pendente.confirmation_preview ??
            `Confirmação pendente para "${pendente.title}" — responda SIM para autorizar.`,
        );
      }

      const resumoPausa = linhasResumo.join("\n");
      const vozPausa =
        carregada.reply_with_voice && resumoPausa
          ? await sintetizarResumoFinalSePedido({
              admin,
              organizationId: options.organizationId,
              missionId: carregada.id,
              originChannel: carregada.origin_channel,
              textoResumo: resumoPausa,
              uploadVoice: options.uploadVoice,
            })
          : {
              finalVoicePath: null,
              voiceAudioBase64: null,
              voiceMimeType: null,
              voiceEngineUsed: null,
              voiceNameUsed: null,
            };

      const agoraPausa = new Date().toISOString();
      await admin
        .from("maestro_missions")
        .update({
          status: "awaiting_confirmation",
          final_summary: resumoPausa,
          final_voice_path: vozPausa.finalVoicePath,
          tokens_in: totalTokensIn,
          tokens_out: totalTokensOut,
          cost_cents: Math.round(totalCostCents),
          locked_by: null,
          locked_at: null,
          updated_at: agoraPausa,
        })
        .eq("organization_id", options.organizationId)
        .eq("id", carregada.id);

      const missaoPausada = await loadMaestroMissionWithSteps(
        options.organizationId,
        carregada.id,
        admin,
      );

      if (missaoPausada) {
        await consolidateMissionIntoContinuousMemory(admin, {
          organizationId: options.organizationId,
          mission: missaoPausada,
          userRole: missionRole,
          isPlatformAdmin,
          unifiedMemory,
          skipLlmExtraction: true,
        });
      }

      return {
        mission: missaoPausada!,
        voiceAudioBase64: vozPausa.voiceAudioBase64,
        voiceMimeType: vozPausa.voiceMimeType,
        voiceEngineUsed: vozPausa.voiceEngineUsed,
        voiceNameUsed: vozPausa.voiceNameUsed,
      };
    }

    // 3. Inspeção de Duas Camadas (Recibos Reais + Revisão Semântica)
    await admin
      .from("maestro_missions")
      .update({
        status: "reviewing",
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", options.organizationId)
      .eq("id", carregada.id);

    const inspecao = await inspectMissionExecution({
      organizationId: options.organizationId,
      rawText: carregada.raw_text,
      goalSummary,
      steps: passosConsolidados,
      unifiedMemory,
      supabase: admin,
    });

    totalTokensIn += inspecao.tokensIn;
    totalTokensOut += inspecao.tokensOut;
    totalCostCents += inspecao.costCents;

    const qtdConcluidos = passosConsolidados.filter((s) => s.status === "completed").length;
    const qtdFalhos = passosConsolidados.filter((s) => s.status === "failed").length;

    let statusFinal: MaestroMissionStatus;
    if (qtdConcluidos === 0 && qtdFalhos > 0) {
      statusFinal = "failed";
    } else if (!inspecao.verdict.approved || qtdFalhos > 0) {
      statusFinal = qtdConcluidos > 0 ? "partial" : "failed";
    } else {
      statusFinal = "completed";
    }

    const vozRes =
      carregada.reply_with_voice && inspecao.verdict.executive_summary
        ? await sintetizarResumoFinalSePedido({
            admin,
            organizationId: options.organizationId,
            missionId: carregada.id,
            originChannel: carregada.origin_channel,
            textoResumo: inspecao.verdict.executive_summary,
            uploadVoice: options.uploadVoice,
          })
        : {
            finalVoicePath: null,
            voiceAudioBase64: null,
            voiceMimeType: null,
            voiceEngineUsed: null,
            voiceNameUsed: null,
          };

    const agoraFinal = new Date().toISOString();
    await admin
      .from("maestro_missions")
      .update({
        status: statusFinal,
        inspector_verdict: inspecao.verdict as unknown as Record<string, unknown>,
        final_summary: inspecao.verdict.executive_summary,
        final_voice_path: vozRes.finalVoicePath,
        error_message:
          statusFinal === "failed"
            ? (inspecao.verdict.discrepancies[0] ?? "A missão não pôde ser concluída.")
            : null,
        tokens_in: totalTokensIn,
        tokens_out: totalTokensOut,
        cost_cents: Math.round(totalCostCents),
        completed_at: agoraFinal,
        locked_by: null,
        locked_at: null,
        updated_at: agoraFinal,
      })
      .eq("organization_id", options.organizationId)
      .eq("id", carregada.id);

    void audit({
      action: statusFinal === "failed" ? "ai_agent.run_failed" : "ai_agent.run_completed",
      organizationId: options.organizationId,
      actorUserId: carregada.requested_by_user_id,
      resourceType: "maestro_mission",
      resourceId: carregada.id,
      metadata: {
        status: statusFinal,
        approved: inspecao.verdict.approved,
        score: inspecao.verdict.score,
        steps_count: passosConsolidados.length,
      },
    });

    const missaoConcluida = await loadMaestroMissionWithSteps(
      options.organizationId,
      carregada.id,
      admin,
    );

    if (missaoConcluida && (statusFinal === "completed" || statusFinal === "partial")) {
      await consolidateMissionIntoContinuousMemory(admin, {
        organizationId: options.organizationId,
        mission: missaoConcluida,
        userRole: missionRole,
        isPlatformAdmin,
        unifiedMemory,
        skipLlmExtraction: !pedidoContemEnsinoDuravel(carregada.raw_text),
      });
    }

    return {
      mission: missaoConcluida!,
      voiceAudioBase64: vozRes.voiceAudioBase64,
      voiceMimeType: vozRes.voiceMimeType,
      voiceEngineUsed: vozRes.voiceEngineUsed,
      voiceNameUsed: vozRes.voiceNameUsed,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const agoraFalha = new Date().toISOString();

    await admin
      .from("maestro_missions")
      .update({
        status: "failed",
        error_message: msg.slice(0, 800),
        tokens_in: totalTokensIn,
        tokens_out: totalTokensOut,
        cost_cents: Math.round(totalCostCents),
        locked_by: null,
        locked_at: null,
        updated_at: agoraFalha,
      })
      .eq("organization_id", options.organizationId)
      .eq("id", carregada.id);

    void audit({
      action: "ai_agent.run_failed",
      organizationId: options.organizationId,
      actorUserId: carregada.requested_by_user_id,
      resourceType: "maestro_mission",
      resourceId: carregada.id,
      metadata: { error: msg.slice(0, 200) },
    });

    const missaoFalha = await loadMaestroMissionWithSteps(
      options.organizationId,
      carregada.id,
      admin,
    );
    if (missaoFalha) {
      return { mission: missaoFalha };
    }
    throw err;
  }
}

/**
 * Confirma um passo `critico` pendente (`awaiting_confirmation`) validando a
 * permissão do usuário e retoma a missão imediatamente até concluir e passar pelo Inspetor.
 */
export async function confirmMaestroStep(
  input: ConfirmMaestroStepInput,
): Promise<ExecuteMaestroMissionResult> {
  const admin = createAdminClient();
  const carregada = await loadMaestroMissionWithSteps(
    input.organizationId,
    input.missionId,
    admin,
  );

  if (!carregada) {
    throw new Error("Missão não encontrada nesta organização.");
  }

  const passo = carregada.steps.find((s) => s.id === input.stepId);
  if (!passo) {
    throw new Error("Passo não encontrado nesta missão.");
  }

  if (passo.status !== "awaiting_confirmation") {
    throw new Error(`Este passo não aguarda confirmação (status atual: ${passo.status}).`);
  }

  const ehAutorDaMissao = carregada.requested_by_user_id === input.userId;
  const ehGestor = roleAtLeast(input.userRole, "manager");
  if (!ehAutorDaMissao && !ehGestor) {
    throw new Error(
      "Apenas quem solicitou a missão ou um gestor da organização pode confirmar este passo crítico.",
    );
  }

  if (!roleAtLeast(input.userRole, "agent")) {
    throw new Error("Seu papel atual não possui permissão de escrita para confirmar ações.");
  }

  const isPlatformAdmin =
    input.isPlatformAdmin ?? (await verificarPlatformAdmin(admin, input.userId));
  if (passo.specialist_key === "esp_plataforma_saas" && !isPlatformAdmin) {
    throw new Error("Apenas administradores de plataforma podem confirmar ações globais de SaaS.");
  }

  if (input.confirmationCode && passo.confirmation_code) {
    const enviado = input.confirmationCode.trim().toUpperCase();
    const esperado = passo.confirmation_code.trim().toUpperCase();
    if (enviado !== esperado && enviado !== "SIM" && enviado !== "CONFIRMAR") {
      throw new Error(`Código de confirmação inválido. Digite "${passo.confirmation_code}".`);
    }
  }

  const agoraIso = new Date().toISOString();
  const { error: erroUpdate } = await admin
    .from("maestro_mission_steps")
    .update({
      confirmed_by_user_id: input.userId,
      confirmed_at: agoraIso,
      status: "pending",
      updated_at: agoraIso,
    })
    .eq("organization_id", input.organizationId)
    .eq("mission_id", input.missionId)
    .eq("id", input.stepId);

  if (erroUpdate) {
    throw new Error(`Não foi possível registrar a confirmação: ${erroUpdate.message}`);
  }

  await admin
    .from("maestro_missions")
    .update({
      status: "running",
      updated_at: agoraIso,
    })
    .eq("organization_id", input.organizationId)
    .eq("id", input.missionId);

  return executeMaestroMission({
    organizationId: input.organizationId,
    missionId: input.missionId,
    isPlatformAdmin,
    uploadVoice: input.uploadVoice,
  });
}

/**
 * Reverte com segurança um passo concluído que possua `undo_action` / `before_snapshot`,
 * restaurando os campos anteriores ou removendo o registro recém-criado sempre com
 * filtro estrito de `organization_id`.
 */
export async function undoMaestroStep(
  input: UndoMaestroStepInput,
): Promise<UndoMaestroStepResult> {
  const admin = createAdminClient();
  const carregada = await loadMaestroMissionWithSteps(
    input.organizationId,
    input.missionId,
    admin,
  );

  if (!carregada) {
    throw new Error("Missão não encontrada nesta organização.");
  }

  const passo = carregada.steps.find((s) => s.id === input.stepId);
  if (!passo) {
    throw new Error("Passo não encontrado nesta missão.");
  }

  const ehAutor = carregada.requested_by_user_id === input.userId;
  const ehGestor = roleAtLeast(input.userRole, "manager");
  if (!ehAutor && !ehGestor) {
    throw new Error(
      "Apenas quem solicitou a missão ou um gestor da organização pode desfazer este passo.",
    );
  }

  if (passo.undo_status === "undone" || passo.status === "undone") {
    return {
      step: passo,
      missionStatus: carregada.status,
      revertedOperations: 0,
      message: "Este passo já foi desfeito anteriormente.",
    };
  }

  const operacoes = passo.undo_action?.operations ?? [];
  if (passo.undo_status !== "available" || operacoes.length === 0) {
    throw new Error("Este passo não possui operação automática reversível disponível.");
  }

  const emOrdemReversa = [...operacoes].reverse();
  let revertidas = 0;

  try {
    for (const op of emOrdemReversa) {
      if (op.kind === "restore_row") {
        const { error } = await admin
          .from(op.table)
          .update(op.previous_values)
          .eq("organization_id", input.organizationId)
          .eq("id", op.record_id);

        if (error) {
          throw new Error(`Falha ao restaurar registro em ${op.table}: ${error.message}`);
        }
        revertidas += 1;
      } else if (op.kind === "delete_row") {
        const { error } = await admin
          .from(op.table)
          .delete()
          .eq("organization_id", input.organizationId)
          .eq("id", op.record_id);

        if (error) {
          throw new Error(`Falha ao remover registro criado em ${op.table}: ${error.message}`);
        }
        revertidas += 1;
      }
    }

    const agoraIso = new Date().toISOString();
    const { data: stepSalvo, error: erroStep } = await admin
      .from("maestro_mission_steps")
      .update({
        status: "undone",
        undo_status: "undone",
        undone_at: agoraIso,
        updated_at: agoraIso,
      })
      .eq("organization_id", input.organizationId)
      .eq("id", passo.id)
      .select("*")
      .single();

    if (erroStep || !stepSalvo) {
      throw new Error(erroStep?.message ?? "Falha ao atualizar status de reversão do passo.");
    }

    const demaisPassosComEscritaAtiva = carregada.steps.filter(
      (s) =>
        s.id !== passo.id &&
        s.status === "completed" &&
        (s.risk_level !== "seguro" || s.undo_status === "available"),
    );

    let novoStatusMissao = carregada.status;
    if (demaisPassosComEscritaAtiva.length === 0) {
      novoStatusMissao = "undone";
      await admin
        .from("maestro_missions")
        .update({
          status: "undone",
          updated_at: agoraIso,
        })
        .eq("organization_id", input.organizationId)
        .eq("id", carregada.id);
    }

    void audit({
      action: "ai_agent.reverted",
      organizationId: input.organizationId,
      actorUserId: input.userId,
      resourceType: "maestro_step",
      resourceId: passo.id,
      metadata: {
        mission_id: carregada.id,
        step_key: passo.step_key,
        reverted_operations: revertidas,
      },
    });

    return {
      step: parseStepRow(stepSalvo as Record<string, unknown>),
      missionStatus: novoStatusMissao,
      revertedOperations: revertidas,
      message: `Ação "${passo.title}" desfeita com sucesso (${revertidas} operação(ões) revertida(s)).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await admin
      .from("maestro_mission_steps")
      .update({
        undo_status: "failed",
        error_message: msg.slice(0, 600),
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", input.organizationId)
      .eq("id", passo.id);
    throw err;
  }
}

/**
 * Reivindica e executa missões pendentes (`queued` ou travadas há mais de 10 minutos
 * com menos de 3 tentativas) em lote controlado por worker/cron.
 */
export async function claimAndRunPendingMaestroMissions(options?: {
  limit?: number;
  workerId?: string;
}): Promise<{
  claimed: number;
  completed: number;
  awaitingConfirmation: number;
  failed: number;
}> {
  const admin = createAdminClient();
  const teto = Math.max(1, Math.min(options?.limit ?? 5, 25));
  const workerId = options?.workerId ?? `maestro-worker-${randomUUID().slice(0, 8)}`;
  const expiraLockIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();

  const { data: candidatasRaw } = await admin
    .from("maestro_missions")
    .select("id, organization_id, status, attempts, locked_at")
    .in("status", ["queued", "planning", "running"])
    .lt("attempts", 3)
    .or(`locked_at.is.null,locked_at.lt.${expiraLockIso}`)
    .order("created_at", { ascending: true })
    .limit(teto);

  const candidatas = (candidatasRaw ?? []) as Array<{
    id: string;
    organization_id: string;
    status: string;
    attempts: number;
    locked_at: string | null;
  }>;

  let claimed = 0;
  let completed = 0;
  let awaitingConfirmation = 0;
  let failed = 0;

  for (const cand of candidatas) {
    const agoraIso = new Date().toISOString();
    let lockQuery = admin
      .from("maestro_missions")
      .update({
        locked_by: workerId,
        locked_at: agoraIso,
        updated_at: agoraIso,
      })
      .eq("organization_id", cand.organization_id)
      .eq("id", cand.id);

    if (cand.locked_at === null) {
      lockQuery = lockQuery.is("locked_at", null);
    } else {
      lockQuery = lockQuery.eq("locked_at", cand.locked_at);
    }

    const { data: travada } = await lockQuery.select("id").maybeSingle();
    if (!travada) continue;

    claimed += 1;
    try {
      const res = await executeMaestroMission({
        organizationId: cand.organization_id,
        missionId: cand.id,
      });
      if (res.mission.status === "awaiting_confirmation") {
        awaitingConfirmation += 1;
      } else if (res.mission.status === "failed") {
        failed += 1;
      } else {
        completed += 1;
      }
    } catch (err) {
      failed += 1;
      logger.warn("[maestro:worker] erro ao processar missão reivindicada", {
        organization_id: cand.organization_id,
        mission_id: cand.id,
        erro: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { claimed, completed, awaitingConfirmation, failed };
}
