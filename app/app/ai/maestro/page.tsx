import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import type { Database, Json } from "@/lib/database.types";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import {
  DEFAULT_MAESTRO_MODEL,
  DEFAULT_MAESTRO_PROVIDER,
  MAESTRO_ORCHESTRATOR_META,
  MAESTRO_SPECIALISTS,
} from "@/lib/maestro";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  MaestroConsoleClient,
  type MaestroInitialVoiceSnapshot,
  type MaestroMissionWithSteps,
  type MaestroOpenAiCredentialItem,
  type MaestroOperatorMemoryItem,
  type MaestroSessionItem,
  type MaestroSpecialistCatalogItem,
  type MaestroSquadAgentItem,
} from "./_components/MaestroConsoleClient";

export const dynamic = "force-dynamic";

type MissionRow = Database["public"]["Tables"]["maestro_missions"]["Row"];
type MissionStepRow = Database["public"]["Tables"]["maestro_mission_steps"]["Row"];

const SQUAD_AGENT_COLUMNS =
  "id, name, description, model, is_active, published_version_id, paused_at, archived_at, config, updated_at, " +
  "versao_publicada:ai_agent_versions!ai_agents_published_version_id_fkey(id, version_number, provider, model, credential_id, status)";

function normalizarCatalogoEspecialistas(raw: unknown): MaestroSpecialistCatalogItem[] {
  if (!raw) return [];
  const entries: Array<[string, unknown]> = Array.isArray(raw)
    ? raw.map((item, idx) => [String(idx), item])
    : typeof raw === "object"
      ? Object.entries(raw as Record<string, unknown>)
      : [];

  const items: MaestroSpecialistCatalogItem[] = [];
  for (const [fallbackKey, val] of entries) {
    if (!val || typeof val !== "object") continue;
    const obj = val as Record<string, unknown>;
    const key =
      typeof obj.key === "string"
        ? obj.key
        : typeof obj.role === "string"
          ? obj.role
          : fallbackKey;
    const name =
      typeof obj.agentName === "string"
        ? obj.agentName
        : typeof obj.name === "string"
          ? obj.name
          : typeof obj.title === "string"
            ? obj.title
            : key;
    const description =
      typeof obj.description === "string"
        ? obj.description
        : typeof obj.summary === "string"
          ? obj.summary
          : "";
    items.push({ key, name, description });
  }
  return items;
}

function extrairVoiceSnapshotInicial(
  settings: Json | null | undefined,
  credentials: MaestroOpenAiCredentialItem[],
): MaestroInitialVoiceSnapshot {
  const googleCred = credentials.find((c) => c.provider === "google") ?? null;
  const openAiCred = credentials.find((c) => c.provider === "openai") ?? null;

  let voiceObj: Record<string, unknown> = {};
  if (settings && typeof settings === "object" && !Array.isArray(settings)) {
    const root = settings as Record<string, unknown>;
    const candidate =
      root.maestro_voice ?? root.maestroVoice ?? root.voice_config ?? root.maestro;
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      voiceObj = candidate as Record<string, unknown>;
    }
  }

  return {
    voice_name:
      typeof voiceObj.voice_name === "string" && voiceObj.voice_name.trim().length > 0
        ? voiceObj.voice_name.trim()
        : "Kore",
    speaking_rate:
      typeof voiceObj.speaking_rate === "number" && Number.isFinite(voiceObj.speaking_rate)
        ? voiceObj.speaking_rate
        : 1.0,
    auto_listen: typeof voiceObj.auto_listen === "boolean" ? voiceObj.auto_listen : false,
    always_speak: typeof voiceObj.always_speak === "boolean" ? voiceObj.always_speak : false,
    has_google_key: Boolean(googleCred),
    google_key_label: googleCred?.label ?? null,
    google_key_last4: googleCred?.api_key_last4 ?? null,
    google_key_validated: Boolean(googleCred?.validated_at),
    has_openai_fallback: Boolean(openAiCred),
  };
}

const UUID_PARAM_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function primeiroParametroTexto(valor: string | string[] | undefined): string | undefined {
  if (typeof valor === "string") return valor;
  if (Array.isArray(valor) && typeof valor[0] === "string") return valor[0];
  return undefined;
}

function extrairContextoInicialDosParametros(
  params: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const ctx: Record<string, string> = {};
  const pares: Array<[string, string[]]> = [
    ["lead_id", ["lead_id", "leadId", "lead"]],
    ["contact_id", ["contact_id", "contactId", "contact"]],
    ["conversation_id", ["conversation_id", "conversationId", "conversation"]],
    ["pipeline_id", ["pipeline_id", "pipelineId", "pipeline"]],
  ];
  for (const [chaveCanonica, candidatos] of pares) {
    for (const c of candidatos) {
      const val = primeiroParametroTexto(params[c])?.trim();
      if (val && UUID_PARAM_RE.test(val)) {
        ctx[chaveCanonica] = val;
        break;
      }
    }
  }
  return ctx;
}

export default async function MaestroPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!roleAtLeast(activeOrg.role, "agent") && !user.is_platform_admin) {
    redirect("/403");
  }

  const resolvedParams = searchParams ? await searchParams : {};
  const rawMissionParam = primeiroParametroTexto(resolvedParams.mission);
  const rawPromptParam = primeiroParametroTexto(resolvedParams.prompt);
  const rawSessionParam =
    primeiroParametroTexto(resolvedParams.session) ??
    primeiroParametroTexto(resolvedParams.session_id);
  const focusedMissionId =
    rawMissionParam && rawMissionParam.trim().length > 0 ? rawMissionParam.trim() : null;
  const requestedSessionId =
    rawSessionParam && UUID_PARAM_RE.test(rawSessionParam.trim())
      ? rawSessionParam.trim()
      : null;
  const initialPrompt = rawPromptParam ? rawPromptParam.trim() : "";
  const initialActiveContext = extrairContextoInicialDosParametros(resolvedParams);

  const admin = createAdminClient();
  const orgId = activeOrg.orgId;
  const podeVerTodasDaOrg = roleAtLeast(activeOrg.role, "manager") || user.is_platform_admin;

  let missionsQuery = admin
    .from("maestro_missions")
    .select("*")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .limit(20);

  if (!podeVerTodasDaOrg) {
    missionsQuery = missionsQuery.eq("requested_by_user_id", user.id);
  }

  const requestedSessionQuery = requestedSessionId
    ? (() => {
        let q = admin
          .from("maestro_sessions")
          .select("*")
          .eq("organization_id", orgId)
          .eq("id", requestedSessionId);
        if (!podeVerTodasDaOrg) {
          q = q.eq("user_id", user.id);
        }
        return q.maybeSingle();
      })()
    : Promise.resolve({ data: null as MaestroSessionItem | null, error: null });

  const [
    missionsRes,
    squadAgentsRes,
    credsRes,
    activeSessionRes,
    requestedSessionRes,
    sessionsRes,
    operatorMemoriesRes,
    orgSettingsRes,
  ] = await Promise.all([
    missionsQuery,
    admin
      .from("ai_agents")
      .select(SQUAD_AGENT_COLUMNS)
      .eq("organization_id", orgId)
      .is("archived_at", null)
      .not("config->>maestro_role", "is", null)
      .order("created_at", { ascending: true }),
    admin
      .from("ai_provider_credentials_safe")
      .select("id, label, provider, api_key_last4, validated_at")
      .eq("organization_id", orgId)
      .eq("is_active", true)
      .order("validated_at", { ascending: false }),
    admin
      .from("maestro_sessions")
      .select("*")
      .eq("organization_id", orgId)
      .eq("user_id", user.id)
      .eq("origin_channel", "web")
      .eq("status", "active")
      .order("last_mission_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    requestedSessionQuery,
    admin
      .from("maestro_sessions")
      .select("*")
      .eq("organization_id", orgId)
      .eq("user_id", user.id)
      .neq("status", "archived")
      .order("last_mission_at", { ascending: false })
      .limit(8),
    admin
      .from("maestro_operator_memories")
      .select("*")
      .eq("organization_id", orgId)
      .eq("user_id", user.id)
      .eq("status", "active")
      .order("updated_at", { ascending: false })
      .limit(40),
    admin.from("organizations").select("settings").eq("id", orgId).maybeSingle(),
  ]);

  if (missionsRes.error) {
    logger.error("[ai/maestro] falha ao carregar missões iniciais", {
      organization_id: orgId,
      detail: missionsRes.error.message.slice(0, 200),
    });
  }

  const requestedSessionRow: MaestroSessionItem | null = requestedSessionRes.data ?? null;
  const missionRows: MissionRow[] = [...(missionsRes.data ?? [])];

  if (
    requestedSessionRow &&
    !missionRows.some((m) => m.session_id === requestedSessionRow.id)
  ) {
    let sessionMissionsQuery = admin
      .from("maestro_missions")
      .select("*")
      .eq("organization_id", orgId)
      .eq("session_id", requestedSessionRow.id)
      .order("created_at", { ascending: false })
      .limit(10);

    if (!podeVerTodasDaOrg) {
      sessionMissionsQuery = sessionMissionsQuery.eq("requested_by_user_id", user.id);
    }

    const { data: sessionMissions } = await sessionMissionsQuery;
    if (Array.isArray(sessionMissions) && sessionMissions.length > 0) {
      const existingIds = new Set(missionRows.map((m) => m.id));
      const novas = sessionMissions.filter((row) => !existingIds.has(row.id));
      if (novas.length > 0) {
        missionRows.unshift(...novas);
      }
    }
  }

  if (
    focusedMissionId &&
    !missionRows.some((m) => m.id === focusedMissionId) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      focusedMissionId,
    )
  ) {
    let focusedQuery = admin
      .from("maestro_missions")
      .select("*")
      .eq("organization_id", orgId)
      .eq("id", focusedMissionId);

    if (!podeVerTodasDaOrg) {
      focusedQuery = focusedQuery.eq("requested_by_user_id", user.id);
    }

    const { data: focusedRow } = await focusedQuery.maybeSingle();
    if (focusedRow) {
      missionRows.unshift(focusedRow);
    }
  }

  let stepsRows: MissionStepRow[] = [];
  if (missionRows.length > 0) {
    const { data: loadedSteps } = await admin
      .from("maestro_mission_steps")
      .select("*")
      .eq("organization_id", orgId)
      .in(
        "mission_id",
        missionRows.map((m) => m.id),
      )
      .order("wave_index", { ascending: true })
      .order("created_at", { ascending: true });
    stepsRows = loadedSteps ?? [];
  }

  const stepsByMission = new Map<string, MissionStepRow[]>();
  for (const step of stepsRows) {
    const arr = stepsByMission.get(step.mission_id) ?? [];
    arr.push(step);
    stepsByMission.set(step.mission_id, arr);
  }

  const initialMissions: MaestroMissionWithSteps[] = missionRows.map((m) => ({
    ...m,
    steps: stepsByMission.get(m.id) ?? [],
  }));

  const initialSquadAgents = (squadAgentsRes.data ?? []) as unknown as MaestroSquadAgentItem[];
  const initialCredentials = (credsRes.data ?? [])
    .filter((c): c is NonNullable<typeof c> & { id: string; label: string; provider: string } =>
      Boolean(c.id && c.label && c.provider),
    )
    .map((c) => ({
      id: c.id,
      label: c.label,
      provider: c.provider,
      api_key_last4: c.api_key_last4 ?? null,
      validated_at: c.validated_at ?? null,
    }));

  const baseSessions: MaestroSessionItem[] = sessionsRes.data ?? [];
  const initialSessions: MaestroSessionItem[] =
    requestedSessionRow && !baseSessions.some((s) => s.id === requestedSessionRow.id)
      ? [requestedSessionRow, ...baseSessions]
      : baseSessions;
  const initialActiveSession: MaestroSessionItem | null =
    requestedSessionRow ?? activeSessionRes.data ?? initialSessions[0] ?? null;
  const initialSelectedMissionId =
    focusedMissionId ??
    (requestedSessionRow
      ? initialMissions.find((m) => m.session_id === requestedSessionRow.id)?.id
      : undefined) ??
    initialMissions[0]?.id ??
    null;
  const initialOperatorMemories: MaestroOperatorMemoryItem[] =
    operatorMemoriesRes.data ?? [];
  const initialVoiceSnapshot = extrairVoiceSnapshotInicial(
    orgSettingsRes.data?.settings,
    initialCredentials,
  );

  const specialistCatalog = normalizarCatalogoEspecialistas([
    {
      key: "orchestrator",
      agentName: MAESTRO_ORCHESTRATOR_META.agentName,
      description: MAESTRO_ORCHESTRATOR_META.description,
    },
    ...MAESTRO_SPECIALISTS,
  ]);
  const canManageSquad = roleAtLeast(activeOrg.role, "admin") || user.is_platform_admin;
  const idioma = user.idioma;

  return (
    <div className="mx-auto flex h-full w-full max-w-[1400px] flex-col gap-5">
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-border/80 pb-4">
        <div className="min-w-0 space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-text [text-wrap:balance]">
            {traduzir("Maestro & Esquadrão Autônomo", idioma)}
          </h1>
          <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">
            {traduzir(
              "Comande operações completas por texto ou voz com delegação em ondas, revisão do Inspetor e reversão segura.",
              idioma,
            )}
          </p>
        </div>
      </header>

      <MaestroConsoleClient
        initialMissions={initialMissions}
        initialSquadAgents={initialSquadAgents}
        initialCredentials={initialCredentials}
        specialistCatalog={specialistCatalog}
        defaultProvider={String(DEFAULT_MAESTRO_PROVIDER || "openai")}
        defaultModel={String(DEFAULT_MAESTRO_MODEL || "gpt-6.1-sol")}
        canManageSquad={canManageSquad}
        canManageOrgMemory={podeVerTodasDaOrg}
        initialSelectedMissionId={initialSelectedMissionId}
        initialPrompt={initialPrompt}
        initialActiveContext={initialActiveContext}
        initialActiveSession={initialActiveSession}
        initialSessions={initialSessions}
        initialOperatorMemories={initialOperatorMemories}
        initialVoiceSnapshot={initialVoiceSnapshot}
      />
    </div>
  );
}
