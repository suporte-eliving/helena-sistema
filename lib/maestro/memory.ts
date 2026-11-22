/**
 * Motor de Memória Contínua em 4 Camadas do Maestro.
 *
 * Unifica em uma única leitura paralela:
 *   1. Política Principal Versionada da Empresa (`org_memory_pointers` -> `org_memory_versions`);
 *   2. Regras e Fatos Operacionais Ativos (`org_memory_entries`);
 *   3. Memória e Preferências Pessoais do Operador (`maestro_operator_memories`);
 *   4. Sessão Contínua Multi-Turno (`maestro_sessions` + `working_context` + últimos 8 turnos).
 *
 * Ao término de cada missão, atualiza deterministicamente as entidades em foco
 * (`working_context`) e sintetiza o resumo evolutivo da conversa (`rolling_summary`),
 * aprendendo preferências duráveis do operador e políticas institucionais ensinadas por gestores.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { computeCostCents } from "@/lib/ai/runtime/cost";
import { registrarChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { logger } from "@/lib/logger";

import {
  resolveMaestroModelForOrg,
  runMaestroGenerateObject,
} from "./provision-squad";
import type {
  BlueprintOrgMemory,
  MaestroActiveContext,
  MaestroMissionStepRow,
  MaestroMissionWithSteps,
  MaestroOperatorMemoryCategory,
  MaestroOperatorMemoryRow,
  MaestroOriginChannel,
  MaestroSessionRow,
  MaestroSessionTurnDigest,
  MaestroToolCallReceipt,
  MaestroUnifiedMemory,
  MaestroWorkingContext,
  MaestroWorkingEntityRef,
  ResolvedEntities,
} from "./types";

export const DEFAULT_MAESTRO_SESSION_TITLE = "Conversa contínua com o Maestro";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CONTINUITY_WINDOW_MS: Readonly<Record<MaestroOriginChannel, number>> = {
  web: 12 * 60 * 60 * 1000,
  api: 12 * 60 * 60 * 1000,
  whatsapp: 6 * 60 * 60 * 1000,
};

const VALID_OPERATOR_CATEGORIES: ReadonlySet<MaestroOperatorMemoryCategory> = new Set([
  "preferencia",
  "rotina",
  "apelido_atalho",
  "contexto_pessoal",
]);

const continuousConsolidationSchema = z.object({
  updated_rolling_summary: z
    .string()
    .max(900)
    .describe(
      "Resumo cumulativo e objetivo em português do Brasil (até 900 caracteres) sintetizando toda a linha da conversa até este turno, decisões tomadas, pendências e entidades principais",
    ),
  learned_operator_memories: z
    .array(
      z.object({
        category: z.enum(["preferencia", "rotina", "apelido_atalho", "contexto_pessoal"]),
        title: z.string().min(2).max(120),
        content: z.string().min(3).max(600),
      }),
    )
    .max(3)
    .describe(
      "Preencha SOMENTE se o operador expressou preferência pessoal durável (ex.: tom direto para áudio, formato de resumo), rotina recorrente ou apelido/atalho próprio. Caso contrário, retorne []",
    ),
  learned_org_memories: z
    .array(
      z.object({
        title: z.string().min(2).max(140),
        body: z.string().min(3).max(800),
      }),
    )
    .max(2)
    .describe(
      "Preencha SOMENTE se o usuário ensinou explicitamente fato institucional, regra comercial, política de desconto/atendimento ou processo durável da empresa. Caso contrário, retorne []",
    ),
});

function ehUuidValido(valor: unknown): valor is string {
  return typeof valor === "string" && UUID_REGEX.test(valor.trim());
}

function limparTituloDeSessao(hint: string | null | undefined): string {
  if (!hint || typeof hint !== "string") return DEFAULT_MAESTRO_SESSION_TITLE;
  const limpo = hint.replace(/\s+/g, " ").trim();
  if (!limpo) return DEFAULT_MAESTRO_SESSION_TITLE;
  return limpo.length > 64 ? `${limpo.slice(0, 61).trimEnd()}...` : limpo;
}

function normalizarTituloParaUpsert(titulo: string): string {
  return titulo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function dataIsoHojeNoFuso(timezone = "America/Sao_Paulo"): string {
  try {
    const partes = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const ano = partes.find((p) => p.type === "year")?.value;
    const mes = partes.find((p) => p.type === "month")?.value;
    const dia = partes.find((p) => p.type === "day")?.value;
    if (ano && mes && dia) return `${ano}-${mes}-${dia}`;
  } catch {
    // Recai em data UTC quando o fuso não puder ser resolvido.
  }
  return new Date().toISOString().slice(0, 10);
}

function parseEntityRefList(raw: unknown): MaestroWorkingEntityRef[] {
  if (!Array.isArray(raw)) return [];
  const refs: MaestroWorkingEntityRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (!ehUuidValido(rec.id)) continue;
    const label =
      typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : rec.id.trim();
    refs.push({
      id: rec.id.trim(),
      label,
      extra: typeof rec.extra === "string" ? rec.extra : null,
      touchedAt:
        typeof rec.touchedAt === "string" && rec.touchedAt
          ? rec.touchedAt
          : new Date().toISOString(),
    });
  }
  return refs;
}

export function parseMaestroWorkingContext(raw: unknown): MaestroWorkingContext {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;

  let lastActiveContext: MaestroActiveContext | null = null;
  if (
    obj.lastActiveContext &&
    typeof obj.lastActiveContext === "object" &&
    !Array.isArray(obj.lastActiveContext)
  ) {
    const act = obj.lastActiveContext as Record<string, unknown>;
    lastActiveContext = {
      pathname: typeof act.pathname === "string" ? act.pathname : null,
      leadId: ehUuidValido(act.leadId) ? act.leadId.trim() : null,
      contactId: ehUuidValido(act.contactId) ? act.contactId.trim() : null,
      conversationId: ehUuidValido(act.conversationId) ? act.conversationId.trim() : null,
      pipelineId: ehUuidValido(act.pipelineId) ? act.pipelineId.trim() : null,
    };
  }

  return {
    lastActiveContext,
    recentContacts: parseEntityRefList(obj.recentContacts),
    recentLeads: parseEntityRefList(obj.recentLeads),
    recentPipelines: parseEntityRefList(obj.recentPipelines),
    recentProposals: parseEntityRefList(obj.recentProposals),
    recentTasks: parseEntityRefList(obj.recentTasks),
    recentAppointments: parseEntityRefList(obj.recentAppointments),
    recentFinancialEntries: parseEntityRefList(obj.recentFinancialEntries),
    recentProducts: parseEntityRefList(obj.recentProducts),
    recentSuppliers: parseEntityRefList(obj.recentSuppliers),
    lastTopic: typeof obj.lastTopic === "string" ? obj.lastTopic : null,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : undefined,
  } as MaestroWorkingContext;
}

export function parseMaestroSessionRow(raw: Record<string, unknown>): MaestroSessionRow {
  const ch = String(raw.origin_channel ?? "web");
  const originChannel: MaestroOriginChannel =
    ch === "whatsapp" || ch === "api" ? ch : "web";
  const st = String(raw.status ?? "active");
  const status: "active" | "archived" = st === "archived" ? "archived" : "active";

  return {
    id: String(raw.id),
    organization_id: String(raw.organization_id),
    user_id: String(raw.user_id),
    origin_channel: originChannel,
    title:
      typeof raw.title === "string" && raw.title.trim()
        ? raw.title.trim()
        : DEFAULT_MAESTRO_SESSION_TITLE,
    rolling_summary: typeof raw.rolling_summary === "string" ? raw.rolling_summary : "",
    working_context: parseMaestroWorkingContext(raw.working_context),
    status,
    turn_count: Number(raw.turn_count ?? 0),
    last_mission_at: String(raw.last_mission_at ?? new Date().toISOString()),
    created_at: String(raw.created_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? new Date().toISOString()),
  };
}

export function parseMaestroOperatorMemoryRow(
  raw: Record<string, unknown>,
): MaestroOperatorMemoryRow {
  const catRaw = String(raw.category ?? "preferencia") as MaestroOperatorMemoryCategory;
  const category: MaestroOperatorMemoryCategory = VALID_OPERATOR_CATEGORIES.has(catRaw)
    ? catRaw
    : "preferencia";
  const status: "active" | "archived" = raw.status === "archived" ? "archived" : "active";

  return {
    id: String(raw.id),
    organization_id: String(raw.organization_id),
    user_id: String(raw.user_id),
    category,
    title: String(raw.title ?? ""),
    content: String(raw.content ?? ""),
    source_mission_id: typeof raw.source_mission_id === "string" ? raw.source_mission_id : null,
    status,
    created_at: String(raw.created_at ?? new Date().toISOString()),
    updated_at: String(raw.updated_at ?? new Date().toISOString()),
  };
}

export interface ResolveOrCreateMaestroSessionParams {
  organizationId: string;
  userId: string;
  originChannel: MaestroOriginChannel;
  requestedSessionId?: string | null;
  forceNewSession?: boolean;
  initialTitleHint?: string | null;
  canReadAllOrgSessions?: boolean;
}

/**
 * Resolve uma sessão contínua existente do Maestro ou cria uma nova respeitando a
 * janela temporal de continuidade (12h para web/api, 6h para WhatsApp).
 */
export async function resolveOrCreateMaestroSession(
  admin: SupabaseClient,
  params: ResolveOrCreateMaestroSessionParams,
): Promise<MaestroSessionRow> {
  const {
    organizationId,
    userId,
    originChannel,
    requestedSessionId,
    forceNewSession = false,
    initialTitleHint,
    canReadAllOrgSessions = false,
  } = params;

  const agoraMs = Date.now();
  const agoraIso = new Date(agoraMs).toISOString();

  if (!forceNewSession && ehUuidValido(requestedSessionId)) {
    let queryEspecifica = admin
      .from("maestro_sessions")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("id", requestedSessionId.trim());

    if (!canReadAllOrgSessions) {
      queryEspecifica = queryEspecifica.eq("user_id", userId);
    }

    const { data: encontrada } = await queryEspecifica.maybeSingle();
    if (encontrada) {
      return parseMaestroSessionRow(encontrada as Record<string, unknown>);
    }
  }

  if (forceNewSession) {
    await admin
      .from("maestro_sessions")
      .update({
        status: "archived",
        updated_at: agoraIso,
      })
      .eq("organization_id", organizationId)
      .eq("user_id", userId)
      .eq("origin_channel", originChannel)
      .eq("status", "active");
  } else {
    const { data: recenteRaw } = await admin
      .from("maestro_sessions")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("user_id", userId)
      .eq("origin_channel", originChannel)
      .eq("status", "active")
      .order("last_mission_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (recenteRaw) {
      const sessaoAtiva = parseMaestroSessionRow(recenteRaw as Record<string, unknown>);
      const ultimaMs = Date.parse(sessaoAtiva.last_mission_at);
      const janelaMs = CONTINUITY_WINDOW_MS[originChannel] ?? CONTINUITY_WINDOW_MS.web;

      if (!Number.isNaN(ultimaMs) && agoraMs - ultimaMs <= janelaMs) {
        return sessaoAtiva;
      }

      // Sessão expirada fora da janela: arquiva silenciosamente antes de iniciar uma nova
      await admin
        .from("maestro_sessions")
        .update({ status: "archived", updated_at: agoraIso })
        .eq("organization_id", organizationId)
        .eq("id", sessaoAtiva.id);
    }
  }

  const tituloInicial = limparTituloDeSessao(initialTitleHint);
  const { data: criada, error: erroInsert } = await admin
    .from("maestro_sessions")
    .insert({
      organization_id: organizationId,
      user_id: userId,
      origin_channel: originChannel,
      title: tituloInicial,
      rolling_summary: "",
      working_context: {},
      status: "active",
      turn_count: 0,
      last_mission_at: agoraIso,
      updated_at: agoraIso,
    })
    .select("*")
    .single();

  if (erroInsert || !criada) {
    throw new Error(
      `Não foi possível iniciar sessão contínua do Maestro: ${erroInsert?.message ?? "sem retorno"}`,
    );
  }

  return parseMaestroSessionRow(criada as Record<string, unknown>);
}

/**
 * Verifica se o membro da equipe possui uma sessão ativa do Maestro via WhatsApp
 * atualizada nos últimos `withinMinutes` minutos (padrão: 20 min) para continuidade
 * natural de conversa sem exigir repetir o prefixo `"Maestro"`.
 */
export async function hasRecentWhatsappMaestroSession(
  admin: SupabaseClient,
  organizationId: string,
  userId: string,
  withinMinutes = 20,
): Promise<MaestroSessionRow | null> {
  const limiteIso = new Date(Date.now() - Math.max(1, withinMinutes) * 60 * 1000).toISOString();
  const { data } = await admin
    .from("maestro_sessions")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("user_id", userId)
    .eq("origin_channel", "whatsapp")
    .eq("status", "active")
    .gte("last_mission_at", limiteIso)
    .order("last_mission_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!data) return null;
  return parseMaestroSessionRow(data as Record<string, unknown>);
}

/**
 * Arquiva uma sessão do Maestro filtrando estritamente por `organization_id` (e `user_id` se informado).
 */
export async function archiveMaestroSession(
  admin: SupabaseClient,
  organizationId: string,
  sessionId: string,
  userId?: string,
): Promise<boolean> {
  if (!ehUuidValido(sessionId)) return false;
  const agoraIso = new Date().toISOString();

  let query = admin
    .from("maestro_sessions")
    .update({
      status: "archived",
      updated_at: agoraIso,
    })
    .eq("organization_id", organizationId)
    .eq("id", sessionId.trim());

  if (userId) {
    query = query.eq("user_id", userId);
  }

  const { data, error } = await query.select("id");
  if (error) {
    logger.warn("[maestro:memory] falha ao arquivar sessão", {
      organization_id: organizationId,
      session_id: sessionId,
      erro: error.message,
    });
    return false;
  }

  return Array.isArray(data) && data.length > 0;
}

function extrairIdsResumoDoRecibo(tc: MaestroToolCallReceipt): string {
  const idsEncontrados: string[] = [];
  const inspecionar = (obj: unknown, profundidade = 0) => {
    if (!obj || typeof obj !== "object" || profundidade > 2 || idsEncontrados.length >= 4) return;
    if (Array.isArray(obj)) {
      for (const item of obj.slice(0, 4)) {
        inspecionar(item, profundidade + 1);
      }
      return;
    }
    const rec = obj as Record<string, unknown>;
    const rotulo =
      (typeof rec.name === "string" && rec.name.trim()) ||
      (typeof rec.display_name === "string" && rec.display_name.trim()) ||
      (typeof rec.title === "string" && rec.title.trim()) ||
      (typeof rec.nome === "string" && rec.nome.trim()) ||
      null;

    for (const chave of [
      "id",
      "contact_id",
      "lead_id",
      "proposal_id",
      "task_id",
      "appointment_id",
      "conversation_id",
      "pipeline_id",
      "entry_id",
      "financial_entry_id",
      "account_id",
      "account_plan_id",
      "product_id",
      "supplier_id",
    ]) {
      const val = rec[chave];
      if (ehUuidValido(val)) {
        const formatado = rotulo && chave === "id" ? `${rotulo} (${val})` : `${chave}=${val}`;
        if (!idsEncontrados.includes(formatado)) {
          idsEncontrados.push(formatado);
        }
        if (idsEncontrados.length >= 4) break;
      }
    }

    if (profundidade < 2 && idsEncontrados.length < 4) {
      for (const sub of Object.values(rec)) {
        if (sub && typeof sub === "object") {
          inspecionar(sub, profundidade + 1);
        }
      }
    }
  };

  inspecionar(tc.args, 0);
  inspecionar(tc.result_preview, 0);

  const sufixoIds = idsEncontrados.length > 0 ? ` [${idsEncontrados.join(", ")}]` : "";
  return `${tc.tool_name} (${tc.ok ? "ok" : "falha"})${sufixoIds}`;
}

export interface LoadMaestroUnifiedMemoryParams {
  organizationId: string;
  userId: string;
  sessionId?: string | null;
  excludeMissionId?: string | null;
  timezone?: string;
}

/**
 * Carrega em paralelo (`Promise.all`) as 4 camadas de memória do Maestro:
 * Política institucional versionada, entradas ativas da empresa, preferências pessoais
 * do operador e contexto contínuo da sessão com os últimos 8 turnos.
 */
export async function loadMaestroUnifiedMemory(
  admin: SupabaseClient,
  params: LoadMaestroUnifiedMemoryParams,
): Promise<MaestroUnifiedMemory> {
  const { organizationId, userId, sessionId, excludeMissionId, timezone } = params;
  const hojeIso = dataIsoHojeNoFuso(timezone);

  const carregarPoliticaInstitucional = async (): Promise<{
    content: string | null;
    versionNumber: number | null;
  }> => {
    try {
      const { data: ptr } = await admin
        .from("org_memory_pointers")
        .select("version_id")
        .eq("organization_id", organizationId)
        .maybeSingle();

      const versionId = (ptr as { version_id?: string | null } | null)?.version_id;
      if (!ehUuidValido(versionId)) {
        return { content: null, versionNumber: null };
      }

      const { data: ver } = await admin
        .from("org_memory_versions")
        .select("content, version_number")
        .eq("organization_id", organizationId)
        .eq("id", versionId)
        .maybeSingle();

      if (!ver) return { content: null, versionNumber: null };
      const row = ver as { content?: string | null; version_number?: number | null };
      return {
        content: typeof row.content === "string" && row.content.trim() ? row.content.trim() : null,
        versionNumber: typeof row.version_number === "number" ? row.version_number : null,
      };
    } catch {
      return { content: null, versionNumber: null };
    }
  };

  const carregarEntradasDaOrg = async (): Promise<BlueprintOrgMemory[]> => {
    try {
      const { data } = await admin
        .from("org_memory_entries")
        .select("id, title, body, source, valid_until")
        .eq("organization_id", organizationId)
        .eq("status", "active")
        .order("updated_at", { ascending: false })
        .limit(40);

      return (
        (data ?? []) as Array<{
          id: string;
          title: string;
          body: string;
          source: string;
          valid_until: string | null;
        }>
      )
        .filter((m) => m.valid_until === null || m.valid_until >= hojeIso)
        .map((m) => ({
          id: m.id,
          title: m.title,
          body: m.body,
          source: m.source,
          validUntil: m.valid_until,
        }));
    } catch {
      return [];
    }
  };

  const carregarMemoriasDoOperador = async (): Promise<MaestroOperatorMemoryRow[]> => {
    if (!ehUuidValido(userId)) return [];
    try {
      const { data } = await admin
        .from("maestro_operator_memories")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("user_id", userId)
        .eq("status", "active")
        .order("updated_at", { ascending: false })
        .limit(30);

      return ((data ?? []) as Array<Record<string, unknown>>).map((r) =>
        parseMaestroOperatorMemoryRow(r),
      );
    } catch {
      return [];
    }
  };

  const carregarSessaoETurnos = async (): Promise<{
    session: MaestroSessionRow | null;
    recentTurns: MaestroSessionTurnDigest[];
  }> => {
    if (!ehUuidValido(sessionId)) {
      return { session: null, recentTurns: [] };
    }

    try {
      let missoesQuery = admin
        .from("maestro_missions")
        .select("id, created_at, raw_text, status, final_summary, inspector_verdict")
        .eq("organization_id", organizationId)
        .eq("session_id", sessionId.trim())
        .in("status", ["completed", "partial", "awaiting_confirmation"])
        .order("created_at", { ascending: false })
        .limit(8);

      if (ehUuidValido(excludeMissionId)) {
        missoesQuery = missoesQuery.neq("id", excludeMissionId.trim());
      }

      const [sessRes, missoesRes] = await Promise.all([
        admin
          .from("maestro_sessions")
          .select("*")
          .eq("organization_id", organizationId)
          .eq("id", sessionId.trim())
          .maybeSingle(),
        missoesQuery,
      ]);

      const session = sessRes.data
        ? parseMaestroSessionRow(sessRes.data as Record<string, unknown>)
        : null;

      const missoesBrutas = (
        (missoesRes.data ?? []) as Array<{
          id: string;
          created_at: string;
          raw_text: string;
          status: string;
          final_summary: string | null;
          inspector_verdict?: Record<string, unknown> | null;
        }>
      ).reverse();

      if (missoesBrutas.length === 0) {
        return { session, recentTurns: [] };
      }

      const idsMissoes = missoesBrutas.map((m) => m.id);
      const { data: stepsRaw } = await admin
        .from("maestro_mission_steps")
        .select("mission_id, specialist_key, tool_calls")
        .eq("organization_id", organizationId)
        .in("mission_id", idsMissoes)
        .order("wave_index", { ascending: true })
        .order("created_at", { ascending: true });

      const passosPorMissao = new Map<
        string,
        Array<{ specialist_key: string; tool_calls: MaestroToolCallReceipt[] }>
      >();

      for (const st of (stepsRaw ?? []) as Array<{
        mission_id: string;
        specialist_key: string;
        tool_calls: unknown;
      }>) {
        const lista = passosPorMissao.get(st.mission_id) ?? [];
        lista.push({
          specialist_key: String(st.specialist_key),
          tool_calls: Array.isArray(st.tool_calls)
            ? (st.tool_calls as MaestroToolCallReceipt[])
            : [],
        });
        passosPorMissao.set(st.mission_id, lista);
      }

      const recentTurns: MaestroSessionTurnDigest[] = missoesBrutas.map((m) => {
        const passos = passosPorMissao.get(m.id) ?? [];
        const specialistKeys = [...new Set(passos.map((p) => p.specialist_key))];
        const keyReceipts: string[] = [];

        if (passos.length > 0) {
          for (const p of passos) {
            for (const tc of p.tool_calls) {
              if (keyReceipts.length >= 6) break;
              keyReceipts.push(extrairIdsResumoDoRecibo(tc));
            }
            if (keyReceipts.length >= 6) break;
          }
        } else {
          const directToolCalls = Array.isArray(
            (m.inspector_verdict as { tool_calls?: unknown } | null)?.tool_calls,
          )
            ? ((m.inspector_verdict as { tool_calls: MaestroToolCallReceipt[] }).tool_calls ?? [])
            : [];
          for (const tc of directToolCalls) {
            if (keyReceipts.length >= 6) break;
            if (tc && typeof tc.tool_name === "string") {
              keyReceipts.push(extrairIdsResumoDoRecibo(tc));
            }
          }
        }

        return {
          missionId: m.id,
          createdAt: m.created_at,
          rawText: m.raw_text,
          status: m.status,
          finalSummary: m.final_summary,
          specialistKeys,
          keyReceipts,
        };
      });

      return { session, recentTurns };
    } catch {
      return { session: null, recentTurns: [] };
    }
  };

  const [politica, entradasOrg, memoriasOperador, sessaoData] = await Promise.all([
    carregarPoliticaInstitucional(),
    carregarEntradasDaOrg(),
    carregarMemoriasDoOperador(),
    carregarSessaoETurnos(),
  ]);

  return {
    session: sessaoData.session,
    recentTurns: sessaoData.recentTurns,
    orgPolicyDocument: politica.content,
    orgPolicyVersionNumber: politica.versionNumber,
    orgMemoryEntries: entradasOrg,
    operatorMemories: memoriasOperador,
  };
}

function formatarListaRefs(
  titulo: string,
  refs: ReadonlyArray<MaestroWorkingEntityRef> | undefined,
): string {
  if (!refs || refs.length === 0) return "";
  const itens = refs
    .slice(0, 8)
    .map((r) => `${r.label} [id=${r.id}]${r.extra ? ` (${r.extra})` : ""}`)
    .join("; ");
  return `  * ${titulo}: ${itens}`;
}

/**
 * Formata o bloco unificado das 4 camadas de memória para injeção nos prompts do
 * Planejador (`planner`), Especialistas (`specialist`) e Inspetor (`inspector`).
 */
export function formatUnifiedMemoryForPrompt(
  memory: MaestroUnifiedMemory | null | undefined,
  target: "planner" | "specialist" | "inspector",
): string {
  if (!memory) return "";

  const secoes: string[] = [];
  const tetoPolitica = target === "inspector" ? 1200 : 2500;

  if (memory.orgPolicyDocument && memory.orgPolicyDocument.trim()) {
    const doc = memory.orgPolicyDocument.trim();
    const cortado =
      doc.length > tetoPolitica ? `${doc.slice(0, tetoPolitica).trimEnd()}...` : doc;
    const sufixoVersao =
      memory.orgPolicyVersionNumber != null ? ` (v${memory.orgPolicyVersionNumber})` : "";
    secoes.push(`POLÍTICA PRINCIPAL DA EMPRESA${sufixoVersao}:\n${cortado}`);
  }

  if (memory.orgMemoryEntries.length > 0) {
    const limiteEntradas = target === "inspector" ? 12 : 25;
    const linhas = memory.orgMemoryEntries
      .slice(0, limiteEntradas)
      .map((e) => `- ${e.title}: ${e.body.slice(0, 260)}`);
    secoes.push(`MEMÓRIAS E REGRAS OPERACIONAIS DA EMPRESA:\n${linhas.join("\n")}`);
  }

  if (memory.operatorMemories.length > 0) {
    const linhasOp = memory.operatorMemories
      .slice(0, 20)
      .map((op) => `- [${op.category}] ${op.title}: ${op.content.slice(0, 260)}`);
    secoes.push(
      `PREFERÊNCIAS PESSOAIS DO OPERADOR ATUAL (respeite idioma, tom, atalhos e rotinas preferidas):\n${linhasOp.join("\n")}`,
    );
  }

  const wc = memory.session?.working_context as
    | (MaestroWorkingContext & {
        recentFinancialEntries?: MaestroWorkingEntityRef[];
        recentProducts?: MaestroWorkingEntityRef[];
        recentSuppliers?: MaestroWorkingEntityRef[];
      })
    | undefined;
  const possuiEntidadesEmFoco = Boolean(
    wc &&
      ((wc.recentContacts && wc.recentContacts.length > 0) ||
        (wc.recentLeads && wc.recentLeads.length > 0) ||
        (wc.recentPipelines && wc.recentPipelines.length > 0) ||
        (wc.recentProposals && wc.recentProposals.length > 0) ||
        (wc.recentTasks && wc.recentTasks.length > 0) ||
        (wc.recentAppointments && wc.recentAppointments.length > 0) ||
        (wc.recentFinancialEntries && wc.recentFinancialEntries.length > 0) ||
        (wc.recentProducts && wc.recentProducts.length > 0) ||
        (wc.recentSuppliers && wc.recentSuppliers.length > 0) ||
        wc.lastActiveContext?.contactId ||
        wc.lastActiveContext?.leadId),
  );

  if (memory.session || memory.recentTurns.length > 0 || possuiEntidadesEmFoco) {
    const partesSessao: string[] = [];
    if (memory.session?.title) {
      partesSessao.push(`Sessão ativa: "${memory.session.title}" (turno #${memory.session.turn_count + 1})`);
    }
    if (memory.session?.rolling_summary?.trim()) {
      partesSessao.push(`Resumo acumulado da conversa: ${memory.session.rolling_summary.trim()}`);
    }

    if (wc) {
      const linhasFoco = [
        wc.lastActiveContext &&
        (wc.lastActiveContext.contactId ||
          wc.lastActiveContext.leadId ||
          wc.lastActiveContext.conversationId ||
          wc.lastActiveContext.pipelineId)
          ? `  * Último contexto ativo: ${JSON.stringify(wc.lastActiveContext)}`
          : "",
        formatarListaRefs("Contatos recentes em foco", wc.recentContacts),
        formatarListaRefs("Negócios/leads recentes em foco", wc.recentLeads),
        formatarListaRefs("Funis recentes", wc.recentPipelines),
        formatarListaRefs("Propostas recentes", wc.recentProposals),
        formatarListaRefs("Tarefas recentes", wc.recentTasks),
        formatarListaRefs("Compromissos recentes", wc.recentAppointments),
        formatarListaRefs("Lançamentos financeiros recentes", wc.recentFinancialEntries),
        formatarListaRefs("Produtos recentes", wc.recentProducts),
        formatarListaRefs("Fornecedores recentes", wc.recentSuppliers),
      ].filter(Boolean);

      if (linhasFoco.length > 0) {
        partesSessao.push(`Entidades em foco nesta conversa (UUIDs reais):\n${linhasFoco.join("\n")}`);
      }
    }

    if (memory.recentTurns.length > 0) {
      const turnosTexto = memory.recentTurns
        .map((t, idx) => {
          const recibosTxt =
            t.keyReceipts.length > 0 ? `\n    Recibos/IDs: ${t.keyReceipts.join(" | ")}` : "";
          const resumoTxt = t.finalSummary
            ? `\n    Resposta do Maestro: ${t.finalSummary.slice(0, 320)}`
            : "";
          return `  Turno ${idx + 1} [${t.status}]: Operador disse "${t.rawText.slice(0, 220)}"${recibosTxt}${resumoTxt}`;
        })
        .join("\n");
      partesSessao.push(`Últimos turnos desta sessão:\n${turnosTexto}`);
    }

    partesSessao.push(
      "DIRETRIZ DE CONTINUIDADE: Se o operador usar pronomes ou referências implícitas ('ele', 'ela', 'os três', 'esse negócio', 'manda proposta pra ele', 'agenda retorno'), resolva usando as entidades em foco e os turnos anteriores desta sessão.",
    );

    secoes.push(`CONTEXTO CONTÍNUO DA CONVERSA ATUAL:\n${partesSessao.join("\n")}`);
  }

  return secoes.join("\n\n");
}

function mesclarEntidadesUnicas(
  novas: ReadonlyArray<MaestroWorkingEntityRef>,
  atuais: ReadonlyArray<MaestroWorkingEntityRef> | undefined,
  limite = 12,
): MaestroWorkingEntityRef[] {
  const resultado: MaestroWorkingEntityRef[] = [];
  const vistos = new Set<string>();

  for (const item of [...novas, ...(atuais ?? [])]) {
    if (!ehUuidValido(item.id)) continue;
    const idNorm = item.id.trim();
    if (vistos.has(idNorm)) continue;
    vistos.add(idNorm);
    resultado.push({
      id: idNorm,
      label: item.label?.trim() || idNorm,
      extra: item.extra ?? null,
      touchedAt: item.touchedAt,
    });
    if (resultado.length >= limite) break;
  }

  return resultado;
}

function extrairReferenciasDaMissao(
  mission: MaestroMissionWithSteps,
  agoraIso: string,
): {
  contacts: MaestroWorkingEntityRef[];
  leads: MaestroWorkingEntityRef[];
  pipelines: MaestroWorkingEntityRef[];
  proposals: MaestroWorkingEntityRef[];
  tasks: MaestroWorkingEntityRef[];
  appointments: MaestroWorkingEntityRef[];
  financialEntries: MaestroWorkingEntityRef[];
  products: MaestroWorkingEntityRef[];
  suppliers: MaestroWorkingEntityRef[];
  lastContextPatch: Partial<MaestroActiveContext>;
} {
  const contacts: MaestroWorkingEntityRef[] = [];
  const leads: MaestroWorkingEntityRef[] = [];
  const pipelines: MaestroWorkingEntityRef[] = [];
  const proposals: MaestroWorkingEntityRef[] = [];
  const tasks: MaestroWorkingEntityRef[] = [];
  const appointments: MaestroWorkingEntityRef[] = [];
  const financialEntries: MaestroWorkingEntityRef[] = [];
  const products: MaestroWorkingEntityRef[] = [];
  const suppliers: MaestroWorkingEntityRef[] = [];

  const empilhar = (
    lista: MaestroWorkingEntityRef[],
    id: unknown,
    label?: string | null,
    extra?: string | null,
  ) => {
    if (!ehUuidValido(id)) return;
    lista.push({
      id: id.trim(),
      label: label?.trim() || id.trim(),
      extra: extra ?? null,
      touchedAt: agoraIso,
    });
  };

  // 1. Varre tool_calls dos passos executados ou de `inspector_verdict.tool_calls` (direct_read)
  const inspecionarPayloadDeTool = (toolName: string, payload: unknown, profundidade = 0) => {
    if (!payload || typeof payload !== "object" || profundidade > 3) return;
    if (Array.isArray(payload)) {
      for (const item of payload.slice(0, 12)) {
        inspecionarPayloadDeTool(toolName, item, profundidade + 1);
      }
      return;
    }

    const rec = payload as Record<string, unknown>;
    const nome =
      (typeof rec.display_name === "string" && rec.display_name.trim()) ||
      (typeof rec.name === "string" && rec.name.trim()) ||
      (typeof rec.title === "string" && rec.title.trim()) ||
      (typeof rec.nome === "string" && rec.nome.trim()) ||
      (typeof rec.description === "string" && rec.description.trim().slice(0, 80)) ||
      null;

    if (ehUuidValido(rec.contact_id)) {
      empilhar(
        contacts,
        rec.contact_id,
        typeof rec.contact_name === "string" ? rec.contact_name : null,
      );
    }
    if (ehUuidValido(rec.lead_id)) {
      empilhar(leads, rec.lead_id, typeof rec.lead_title === "string" ? rec.lead_title : null);
    }
    if (ehUuidValido(rec.pipeline_id)) {
      empilhar(
        pipelines,
        rec.pipeline_id,
        typeof rec.pipeline_name === "string" ? rec.pipeline_name : null,
      );
    }
    if (ehUuidValido(rec.proposal_id)) {
      empilhar(proposals, rec.proposal_id, nome);
    }
    if (ehUuidValido(rec.task_id)) {
      empilhar(tasks, rec.task_id, nome);
    }
    if (ehUuidValido(rec.appointment_id)) {
      empilhar(appointments, rec.appointment_id, nome);
    }
    if (ehUuidValido(rec.entry_id)) {
      empilhar(financialEntries, rec.entry_id, nome);
    }
    if (ehUuidValido(rec.financial_entry_id)) {
      empilhar(financialEntries, rec.financial_entry_id, nome);
    }
    if (ehUuidValido(rec.product_id)) {
      empilhar(
        products,
        rec.product_id,
        typeof rec.product_name === "string" ? rec.product_name : nome,
      );
    }
    if (ehUuidValido(rec.supplier_id)) {
      empilhar(
        suppliers,
        rec.supplier_id,
        typeof rec.supplier_name === "string" ? rec.supplier_name : nome,
      );
    }

    if (ehUuidValido(rec.id)) {
      const tn = toolName.toLowerCase();
      if (tn.includes("contact") || "phone_number" in rec) {
        empilhar(
          contacts,
          rec.id,
          nome,
          typeof rec.phone_number === "string" ? rec.phone_number : null,
        );
      } else if (tn.includes("lead") || ("stage_id" in rec && "pipeline_id" in rec)) {
        empilhar(
          leads,
          rec.id,
          nome,
          typeof rec.status === "string" ? rec.status : null,
        );
      } else if (tn.includes("pipeline")) {
        empilhar(pipelines, rec.id, nome);
      } else if (tn.includes("proposal") || tn.includes("proposta")) {
        empilhar(proposals, rec.id, nome);
      } else if (tn.includes("task")) {
        empilhar(tasks, rec.id, nome);
      } else if (tn.includes("appointment") || "starts_at" in rec) {
        empilhar(
          appointments,
          rec.id,
          nome,
          typeof rec.starts_at === "string" ? rec.starts_at : null,
        );
      } else if (
        tn.includes("financial_entry") ||
        tn.includes("financial_entries") ||
        ("amount_cents" in rec && ("due_date" in rec || "direction" in rec))
      ) {
        empilhar(
          financialEntries,
          rec.id,
          nome,
          typeof rec.status === "string" ? rec.status : null,
        );
      } else if (tn.includes("product") || "preco_cents" in rec) {
        empilhar(
          products,
          rec.id,
          nome,
          typeof rec.codigo === "string" ? rec.codigo : null,
        );
      } else if (
        tn.includes("supplier") ||
        tn.includes("fornecedor") ||
        (tn.includes("erp_entity") && rec.entity === "supplier")
      ) {
        empilhar(
          suppliers,
          rec.id,
          nome,
          typeof rec.document === "string" ? rec.document : null,
        );
      }
    }

    if (profundidade < 3) {
      for (const [k, v] of Object.entries(rec)) {
        if (!v || typeof v !== "object") continue;
        // Sugere contexto pelo nome da coleção retornada (ex.: contacts, leads, tasks)
        const contextoSub =
          k === "contacts" || k === "contact" || k === "contato"
            ? "contact"
            : k === "leads" || k === "lead" || k === "negocio"
              ? "lead"
              : k === "proposals" || k === "proposal" || k === "proposta"
                ? "proposal"
                : k === "tasks" || k === "task" || k === "tarefa"
                  ? "task"
                  : k === "appointments" || k === "appointment" || k === "compromisso"
                    ? "appointment"
                    : k === "pipelines" || k === "pipeline"
                      ? "pipeline"
                      : k === "entries" ||
                          k === "entry" ||
                          k === "financial_entries" ||
                          k === "lancamentos" ||
                          k === "lancamento"
                        ? "financial_entry"
                        : k === "products" ||
                            k === "product" ||
                            k === "produtos" ||
                            k === "produto"
                          ? "product"
                          : k === "suppliers" ||
                              k === "supplier" ||
                              k === "fornecedores" ||
                              k === "fornecedor"
                            ? "supplier"
                            : toolName;
        inspecionarPayloadDeTool(contextoSub, v, profundidade + 1);
      }
    }
  };

  const recibosMissao: MaestroToolCallReceipt[] =
    mission.steps.length > 0
      ? (mission.steps as ReadonlyArray<MaestroMissionStepRow>).flatMap(
          (step) => step.tool_calls ?? [],
        )
      : Array.isArray(
            (mission.inspector_verdict as { tool_calls?: MaestroToolCallReceipt[] } | null)
              ?.tool_calls,
          )
        ? ((mission.inspector_verdict as { tool_calls?: MaestroToolCallReceipt[] }).tool_calls ??
            [])
        : [];

  for (const tc of recibosMissao) {
    if (!tc || !tc.ok) continue;
    inspecionarPayloadDeTool(tc.tool_name, tc.result_preview, 0);
    inspecionarPayloadDeTool(tc.tool_name, tc.args, 0);
  }

  // 2. Entidades resolvidas no início da missão
  const resolved = mission.resolved_entities as Partial<ResolvedEntities> | undefined;
  if (resolved) {
    if (resolved.activeContact && ehUuidValido(resolved.activeContact.id)) {
      empilhar(
        contacts,
        resolved.activeContact.id,
        resolved.activeContact.displayName ?? resolved.activeContact.name,
        resolved.activeContact.phoneNumber,
      );
    }
    if (resolved.activeLead && ehUuidValido(resolved.activeLead.id)) {
      empilhar(
        leads,
        resolved.activeLead.id,
        resolved.activeLead.title,
        resolved.activeLead.stageName,
      );
    }
    if (Array.isArray(resolved.contacts)) {
      for (const c of resolved.contacts.slice(0, 6)) {
        if (c && ehUuidValido(c.id)) {
          empilhar(contacts, c.id, c.displayName ?? c.name, c.phoneNumber);
        }
      }
    }
    if (Array.isArray(resolved.openLeads)) {
      for (const l of resolved.openLeads.slice(0, 6)) {
        if (l && ehUuidValido(l.id)) {
          empilhar(leads, l.id, l.title, l.stageName);
        }
      }
    }
    if (Array.isArray(resolved.products)) {
      for (const p of resolved.products.slice(0, 6)) {
        if (p && ehUuidValido(p.id)) {
          empilhar(products, p.id, p.nome, p.codigo);
        }
      }
    }
  }

  // 3. Contexto ativo da tela aberta
  const act = mission.active_context ?? {};
  if (ehUuidValido(act.contactId)) empilhar(contacts, act.contactId);
  if (ehUuidValido(act.leadId)) empilhar(leads, act.leadId);
  if (ehUuidValido(act.pipelineId)) empilhar(pipelines, act.pipelineId);

  const lastContextPatch: Partial<MaestroActiveContext> = {
    ...(act.pathname ? { pathname: act.pathname } : {}),
    ...(contacts[0]?.id
      ? { contactId: contacts[0].id }
      : ehUuidValido(act.contactId)
        ? { contactId: act.contactId }
        : {}),
    ...(leads[0]?.id
      ? { leadId: leads[0].id }
      : ehUuidValido(act.leadId)
        ? { leadId: act.leadId }
        : {}),
    ...(ehUuidValido(act.conversationId)
      ? { conversationId: act.conversationId }
      : resolved?.activeConversation && ehUuidValido(resolved.activeConversation.id)
        ? { conversationId: resolved.activeConversation.id }
        : {}),
    ...(pipelines[0]?.id
      ? { pipelineId: pipelines[0].id }
      : ehUuidValido(act.pipelineId)
        ? { pipelineId: act.pipelineId }
        : resolved?.activePipelineId && ehUuidValido(resolved.activePipelineId)
          ? { pipelineId: resolved.activePipelineId }
          : {}),
  };

  return {
    contacts,
    leads,
    pipelines,
    proposals,
    tasks,
    appointments,
    financialEntries,
    products,
    suppliers,
    lastContextPatch,
  };
}

function construirRollingSummaryDeterministico(
  anterior: string,
  rawText: string,
  finalSummary: string | null,
): string {
  const pedido = rawText.replace(/\s+/g, " ").trim().slice(0, 180);
  const resposta = (finalSummary ?? "concluído").replace(/\s+/g, " ").trim().slice(0, 220);
  const novoTrecho = `• Operador: "${pedido}" → Maestro: ${resposta}`;
  const combinado = anterior.trim() ? `${anterior.trim()}\n${novoTrecho}` : novoTrecho;
  return combinado.length <= 900 ? combinado : `...${combinado.slice(combinado.length - 897)}`;
}

export interface ConsolidateMissionMemoryParams {
  organizationId: string;
  mission: MaestroMissionWithSteps;
  userRole: Role;
  isPlatformAdmin?: boolean;
  unifiedMemory?: MaestroUnifiedMemory | null;
  /**
   * Quando `true`, persiste imediatamente o resumo determinístico, `working_context`,
   * `turn_count` e `last_mission_at` na sessão (< 30ms), pulando a chamada LLM extra
   * de extração pós-missão — ideal para consultas rápidas (`direct_read`) sem ensino de regra.
   */
  skipLlmExtraction?: boolean;
}

/**
 * Consolida o turno concluído/pausado na memória contínua:
 *   Passo 1 (determinístico): atualiza `working_context`, `turn_count`, `title` e `last_mission_at`;
 *   Passo 2 (semântico via `maestro_inspetor`): atualiza `rolling_summary` e extrai aprendizados
 *   duráveis do operador (`maestro_operator_memories`) e da empresa (`org_memory_entries`).
 *
 * Nunca lança erro para o chamador.
 */
export async function consolidateMissionIntoContinuousMemory(
  admin: SupabaseClient,
  params: ConsolidateMissionMemoryParams,
): Promise<void> {
  const { organizationId, mission, userRole, isPlatformAdmin = false, unifiedMemory } = params;

  if (
    mission.status !== "completed" &&
    mission.status !== "partial" &&
    mission.status !== "awaiting_confirmation"
  ) {
    return;
  }

  try {
    const agoraIso = new Date().toISOString();
    const sessionId = ehUuidValido(mission.session_id) ? mission.session_id.trim() : null;

    let sessaoAtual: MaestroSessionRow | null = unifiedMemory?.session ?? null;
    if (sessionId && (!sessaoAtual || sessaoAtual.id !== sessionId)) {
      const { data: sessRaw } = await admin
        .from("maestro_sessions")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("id", sessionId)
        .maybeSingle();
      if (sessRaw) {
        sessaoAtual = parseMaestroSessionRow(sessRaw as Record<string, unknown>);
      }
    }

    const extraidas = extrairReferenciasDaMissao(mission, agoraIso);
    let rollingSummaryBase = sessaoAtual?.rolling_summary ?? "";

    if (sessaoAtual) {
      const wcAnt = (sessaoAtual.working_context ?? {}) as MaestroWorkingContext & {
        recentFinancialEntries?: MaestroWorkingEntityRef[];
        recentProducts?: MaestroWorkingEntityRef[];
        recentSuppliers?: MaestroWorkingEntityRef[];
      };
      const novoWorkingContext = {
        lastActiveContext: {
          ...(wcAnt.lastActiveContext ?? {}),
          ...extraidas.lastContextPatch,
        },
        recentContacts: mesclarEntidadesUnicas(extraidas.contacts, wcAnt.recentContacts, 12),
        recentLeads: mesclarEntidadesUnicas(extraidas.leads, wcAnt.recentLeads, 12),
        recentPipelines: mesclarEntidadesUnicas(extraidas.pipelines, wcAnt.recentPipelines, 12),
        recentProposals: mesclarEntidadesUnicas(extraidas.proposals, wcAnt.recentProposals, 12),
        recentTasks: mesclarEntidadesUnicas(extraidas.tasks, wcAnt.recentTasks, 12),
        recentAppointments: mesclarEntidadesUnicas(
          extraidas.appointments,
          wcAnt.recentAppointments,
          12,
        ),
        recentFinancialEntries: mesclarEntidadesUnicas(
          extraidas.financialEntries,
          wcAnt.recentFinancialEntries,
          12,
        ),
        recentProducts: mesclarEntidadesUnicas(extraidas.products, wcAnt.recentProducts, 12),
        recentSuppliers: mesclarEntidadesUnicas(extraidas.suppliers, wcAnt.recentSuppliers, 12),
        lastTopic: mission.raw_text.replace(/\s+/g, " ").trim().slice(0, 160) || wcAnt.lastTopic || null,
        updatedAt: agoraIso,
      } as MaestroWorkingContext;

      rollingSummaryBase = construirRollingSummaryDeterministico(
        sessaoAtual.rolling_summary,
        mission.raw_text,
        mission.final_summary,
      );

      const tituloAtualizado =
        (!sessaoAtual.title || sessaoAtual.title === DEFAULT_MAESTRO_SESSION_TITLE) &&
        mission.raw_text.trim().length > 0
          ? limparTituloDeSessao(mission.raw_text)
          : sessaoAtual.title;

      await admin
        .from("maestro_sessions")
        .update({
          title: tituloAtualizado,
          rolling_summary: rollingSummaryBase,
          working_context: novoWorkingContext as unknown as Record<string, unknown>,
          turn_count: (sessaoAtual.turn_count ?? 0) + 1,
          last_mission_at: agoraIso,
          updated_at: agoraIso,
        })
        .eq("organization_id", organizationId)
        .eq("id", sessaoAtual.id);
    }

    if (params.skipLlmExtraction) {
      return;
    }

    // Passo 2 — Extração Inteligente Contínua Pós-Missão
    let runtimeModel: Awaited<ReturnType<typeof resolveMaestroModelForOrg>> | null = null;
    try {
      runtimeModel = await resolveMaestroModelForOrg({
        admin,
        organizationId,
        pointId: "maestro_inspetor",
      });
    } catch {
      return;
    }

    if (!runtimeModel) return;

    const titulosOperadorExistentes = (unifiedMemory?.operatorMemories ?? [])
      .slice(0, 25)
      .map((m) => m.title);
    const titulosOrgExistentes = (unifiedMemory?.orgMemoryEntries ?? [])
      .slice(0, 25)
      .map((m) => m.title);

    const inicioLlmMs = Date.now();
    try {
      const extracao = await runMaestroGenerateObject({
        model: runtimeModel.model,
        provider: runtimeModel.provider,
        modelId: runtimeModel.modelId,
        schema: continuousConsolidationSchema,
        system: [
          "Você é o consolidador de memória contínua do Maestro.",
          "Sua tarefa é atualizar o resumo cumulativo da conversa (`updated_rolling_summary`, até 900 caracteres) preservando nomes, decisões, pendências e contexto útil para os próximos turnos.",
          "Extraia `learned_operator_memories` SOMENTE quando o usuário declarar uma preferência pessoal durável (ex.: como gosta de receber respostas/áudios, rotina diária, apelidos/atalhos pessoais). Não grave pedidos pontuais de uma única tarefa como preferência permanente.",
          "Extraia `learned_org_memories` SOMENTE quando o usuário ensinar explicitamente uma regra de negócio, política comercial, condição de preço/desconto ou processo institucional durável da empresa.",
        ].join("\n"),
        prompt: [
          `RESUMO ANTERIOR DA SESSÃO:\n${sessaoAtual?.rolling_summary?.trim() || "(início da conversa)"}`,
          `COMANDO ATUAL DO OPERADOR:\n"""\n${mission.raw_text.trim()}\n"""`,
          `STATUS DA MISSÃO: ${mission.status}`,
          `RESUMO FINAL DO MAESTRO:\n"""\n${(mission.final_summary ?? "").trim()}\n"""`,
          titulosOperadorExistentes.length > 0
            ? `TÍTULOS DE PREFERÊNCIAS DO OPERADOR JÁ SALVOS (reutilize o mesmo título se for atualização): ${JSON.stringify(titulosOperadorExistentes)}`
            : "",
          titulosOrgExistentes.length > 0
            ? `TÍTULOS DE REGRAS DA EMPRESA JÁ SALVOS (reutilize o mesmo título se for atualização): ${JSON.stringify(titulosOrgExistentes)}`
            : "",
        ].filter(Boolean).join("\n\n"),
        maxRetries: 1,
      });

      const tokensIn = extracao.usage?.inputTokens ?? 0;
      const tokensOut = extracao.usage?.outputTokens ?? 0;
      const costCents =
        (await computeCostCents({
          provider: runtimeModel.provider,
          model: runtimeModel.modelId,
          inputTokens: tokensIn,
          outputTokens: tokensOut,
        })) ?? 0;

      await registrarChamadaDeIa(admin, {
        organization_id: organizationId,
        agent_id: runtimeModel.agentId,
        purpose: "maestro_inspetor",
        provider: runtimeModel.provider,
        model: runtimeModel.modelId,
        input_tokens: tokensIn,
        output_tokens: tokensOut,
        cost_cents: costCents,
        latency_ms: Date.now() - inicioLlmMs,
      });

      const obj = extracao.object;
      if (sessaoAtual && obj.updated_rolling_summary.trim()) {
        await admin
          .from("maestro_sessions")
          .update({
            rolling_summary: obj.updated_rolling_summary.trim().slice(0, 900),
            updated_at: new Date().toISOString(),
          })
          .eq("organization_id", organizationId)
          .eq("id", sessaoAtual.id);
      }

      if (
        obj.learned_operator_memories.length > 0 &&
        ehUuidValido(mission.requested_by_user_id)
      ) {
        const { data: existentesOpRaw } = await admin
          .from("maestro_operator_memories")
          .select("id, title")
          .eq("organization_id", organizationId)
          .eq("user_id", mission.requested_by_user_id)
          .eq("status", "active");

        const mapaOpPorTitulo = new Map<string, string>();
        for (const row of (existentesOpRaw ?? []) as Array<{ id: string; title: string }>) {
          mapaOpPorTitulo.set(normalizarTituloParaUpsert(row.title), row.id);
        }

        for (const item of obj.learned_operator_memories) {
          const chave = normalizarTituloParaUpsert(item.title);
          if (!chave) continue;
          const idExistente = mapaOpPorTitulo.get(chave);
          const carimbo = new Date().toISOString();

          if (idExistente) {
            await admin
              .from("maestro_operator_memories")
              .update({
                category: item.category,
                title: item.title.trim(),
                content: item.content.trim(),
                source_mission_id: mission.id,
                updated_at: carimbo,
              })
              .eq("organization_id", organizationId)
              .eq("user_id", mission.requested_by_user_id)
              .eq("id", idExistente);
          } else {
            const { data: inseridaOp } = await admin
              .from("maestro_operator_memories")
              .insert({
                organization_id: organizationId,
                user_id: mission.requested_by_user_id,
                category: item.category,
                title: item.title.trim(),
                content: item.content.trim(),
                source_mission_id: mission.id,
                status: "active",
                updated_at: carimbo,
              })
              .select("id")
              .maybeSingle();

            const novoId = (inseridaOp as { id?: string } | null)?.id;
            if (novoId) {
              mapaOpPorTitulo.set(chave, novoId);
            }
          }
        }
      }

      const podeGravarMemoriaInstitucional =
        roleAtLeast(userRole, "manager") || Boolean(isPlatformAdmin);

      if (podeGravarMemoriaInstitucional && obj.learned_org_memories.length > 0) {
        const { data: existentesOrgRaw } = await admin
          .from("org_memory_entries")
          .select("id, title, source")
          .eq("organization_id", organizationId)
          .eq("status", "active");

        const mapaOrgPorTitulo = new Map<string, { id: string; source: string | null }>();
        for (const row of (existentesOrgRaw ?? []) as Array<{
          id: string;
          title: string;
          source?: string | null;
        }>) {
          mapaOrgPorTitulo.set(normalizarTituloParaUpsert(row.title), {
            id: row.id,
            source: typeof row.source === "string" ? row.source : null,
          });
        }

        const temUsuarioHumanoValido = ehUuidValido(mission.requested_by_user_id);
        const sourceNovoRegistro = temUsuarioHumanoValido ? "manual" : "agent";

        for (const item of obj.learned_org_memories) {
          const chave = normalizarTituloParaUpsert(item.title);
          if (!chave) continue;
          const existenteOrg = mapaOrgPorTitulo.get(chave);
          const carimbo = new Date().toISOString();

          if (existenteOrg) {
            // Nunca rebaixa `manual` ou `flywheel` para `agent` — garante que
            // `concessaoSemLastroGate` continue confiando em regras institucionais.
            const sourcePreservado =
              existenteOrg.source === "manual" || existenteOrg.source === "flywheel"
                ? existenteOrg.source
                : sourceNovoRegistro;

            await admin
              .from("org_memory_entries")
              .update({
                title: item.title.trim(),
                body: item.body.trim(),
                source: sourcePreservado,
                updated_at: carimbo,
              })
              .eq("organization_id", organizationId)
              .eq("id", existenteOrg.id);
            mapaOrgPorTitulo.set(chave, {
              id: existenteOrg.id,
              source: sourcePreservado,
            });
          } else {
            const { data: inseridaOrg } = await admin
              .from("org_memory_entries")
              .insert({
                organization_id: organizationId,
                title: item.title.trim(),
                body: item.body.trim(),
                source: sourceNovoRegistro,
                status: "active",
                created_by: temUsuarioHumanoValido ? mission.requested_by_user_id : null,
                updated_at: carimbo,
              })
              .select("id")
              .maybeSingle();

            const novoId = (inseridaOrg as { id?: string } | null)?.id;
            if (novoId) {
              mapaOrgPorTitulo.set(chave, {
                id: novoId,
                source: sourceNovoRegistro,
              });
            }
          }
        }
      }
    } catch (llmErr) {
      const msg = llmErr instanceof Error ? llmErr.message : String(llmErr);
      await registrarChamadaDeIa(admin, {
        organization_id: organizationId,
        agent_id: runtimeModel.agentId,
        purpose: "maestro_inspetor",
        provider: runtimeModel.provider,
        model: runtimeModel.modelId,
        input_tokens: 0,
        output_tokens: 0,
        cost_cents: 0,
        latency_ms: Date.now() - inicioLlmMs,
        erro: { message: msg },
      }).catch(() => undefined);
    }
  } catch (err) {
    logger.warn("[maestro:memory] falha não-fatal ao consolidar memória contínua da missão", {
      organization_id: organizationId,
      mission_id: mission.id,
      erro: err instanceof Error ? err.message : String(err),
    });
  }
}
