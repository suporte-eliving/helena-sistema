/**
 * GET  /api/v1/ai/maestro/missions — Lista missões do Maestro na organização ativa.
 * POST /api/v1/ai/maestro/missions — Cria e dispara uma nova missão do Maestro (texto ou áudio).
 */
import { randomUUID } from "node:crypto";
import { after, type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin, roleAtLeast } from "@/lib/auth/types";
import type { Database } from "@/lib/database.types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { executeMaestroMission, resolveOrCreateMaestroSession } from "@/lib/maestro";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

type MissionRow = Database["public"]["Tables"]["maestro_missions"]["Row"];
type MissionStepRow = Database["public"]["Tables"]["maestro_mission_steps"]["Row"];

function higienizarMissao<T extends { final_voice_path?: string | null }>(missao: T): T {
  if (
    typeof missao.final_voice_path === "string" &&
    missao.final_voice_path.startsWith("data:")
  ) {
    return { ...missao, final_voice_path: "inline:legacy" };
  }
  return missao;
}

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  session_id: z.string().uuid().optional(),
  status: z
    .enum([
      "queued",
      "planning",
      "running",
      "awaiting_confirmation",
      "reviewing",
      "completed",
      "partial",
      "failed",
      "cancelled",
      "undone",
    ])
    .optional(),
});

const activeContextSchema = z
  .object({
    pathname: z.string().max(500).optional(),
    screen_module: z.string().max(120).optional(),
    screenModule: z.string().max(120).optional(),
    lead_id: z.string().uuid().optional(),
    contact_id: z.string().uuid().optional(),
    conversation_id: z.string().uuid().optional(),
    pipeline_id: z.string().uuid().optional(),
    proposal_id: z.string().uuid().optional(),
    product_id: z.string().uuid().optional(),
    agent_id: z.string().uuid().optional(),
    company_id: z.string().uuid().optional(),
    leadId: z.string().uuid().optional(),
    contactId: z.string().uuid().optional(),
    conversationId: z.string().uuid().optional(),
    pipelineId: z.string().uuid().optional(),
    proposalId: z.string().uuid().optional(),
    productId: z.string().uuid().optional(),
    agentId: z.string().uuid().optional(),
    companyId: z.string().uuid().optional(),
  })
  .optional()
  .default({});

const createMissionSchema = z
  .object({
    text: z.string().trim().min(1).max(8000).optional(),
    raw_text: z.string().trim().min(1).max(8000).optional(),
    session_id: z.string().uuid().nullable().optional(),
    new_session: z.boolean().optional(),
    input_mode: z.enum(["text", "audio"]).optional().default("text"),
    reply_with_voice: z.boolean().optional().default(false),
    active_context: activeContextSchema,
    run_sync: z.boolean().optional().default(true),
  })
  .refine((d) => Boolean((d.text && d.text.length > 0) || (d.raw_text && d.raw_text.length > 0)), {
    message: "Informe o comando para o Maestro.",
  });

const SYNC_EXECUTION_TIMEOUT_MS = 55_000;

async function carregarMissaoComPassos(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  missionId: string,
): Promise<(MissionRow & { steps: MissionStepRow[] }) | null> {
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

  if (missionRes.error || !missionRes.data) {
    return null;
  }

  return {
    ...higienizarMissao(missionRes.data),
    steps: stepsRes.data ?? [],
  };
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const parsedQuery = listQuerySchema.safeParse({
    limit: req.nextUrl.searchParams.get("limit") ?? undefined,
    session_id: req.nextUrl.searchParams.get("session_id") ?? undefined,
    status: req.nextUrl.searchParams.get("status") ?? undefined,
  });
  if (!parsedQuery.success) {
    return fail(
      "validation_failed",
      parsedQuery.error.issues[0]?.message ?? "Parâmetros de consulta inválidos.",
      400,
      { requestId, details: parsedQuery.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "maestro_missions",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  let query = admin
    .from("maestro_missions")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .order("created_at", { ascending: false })
    .limit(parsedQuery.data.limit);

  if (parsedQuery.data.session_id) {
    query = query.eq("session_id", parsedQuery.data.session_id);
  }

  if (parsedQuery.data.status) {
    query = query.eq("status", parsedQuery.data.status);
  }

  if (!roleAtLeast(authz.org.role, "manager")) {
    query = query.eq("requested_by_user_id", authz.user.id);
  }

  const { data: missions, error } = await query;
  if (error) {
    logger.error("[maestro/missions] erro ao listar missões", {
      requestId,
      organization_id: authz.org.orgId,
      error: error.message,
    });
    return fail("internal_error", "Não foi possível carregar as missões do Maestro.", 500, {
      requestId,
    });
  }

  const rows = missions ?? [];
  if (rows.length === 0) {
    return ok({ missions: [] }, { requestId });
  }

  const missionIds = rows.map((m) => m.id);
  const { data: stepsData, error: stepsErr } = await admin
    .from("maestro_mission_steps")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .in("mission_id", missionIds)
    .order("wave_index", { ascending: true })
    .order("created_at", { ascending: true });

  if (stepsErr) {
    logger.error("[maestro/missions] erro ao listar passos das missões", {
      requestId,
      organization_id: authz.org.orgId,
      error: stepsErr.message,
    });
  }

  const stepsByMission = new Map<string, MissionStepRow[]>();
  for (const step of stepsData ?? []) {
    const list = stepsByMission.get(step.mission_id) ?? [];
    list.push(step);
    stepsByMission.set(step.mission_id, list);
  }

  const enriched = rows.map((m) => ({
    ...higienizarMissao(m),
    steps: stepsByMission.get(m.id) ?? [],
  }));

  return ok({ missions: enriched }, { requestId });
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const supportErr = await requireSupportWrite();
  if (supportErr) return supportErr;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = createMissionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados da missão inválidos.",
      400,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "maestro_missions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const podeAdminPlataforma = escreveComoPlatformAdmin(authz.user);
  const comandoTexto = (parsed.data.raw_text ?? parsed.data.text ?? "").trim();

  const ctxIn = parsed.data.active_context ?? {};
  const normalizedActiveContext = {
    ...(ctxIn.pathname ? { pathname: ctxIn.pathname } : {}),
    ...(ctxIn.screenModule ?? ctxIn.screen_module
      ? { screenModule: ctxIn.screenModule ?? ctxIn.screen_module }
      : {}),
    ...(ctxIn.leadId ?? ctxIn.lead_id ? { leadId: ctxIn.leadId ?? ctxIn.lead_id } : {}),
    ...(ctxIn.contactId ?? ctxIn.contact_id
      ? { contactId: ctxIn.contactId ?? ctxIn.contact_id }
      : {}),
    ...(ctxIn.conversationId ?? ctxIn.conversation_id
      ? { conversationId: ctxIn.conversationId ?? ctxIn.conversation_id }
      : {}),
    ...(ctxIn.pipelineId ?? ctxIn.pipeline_id
      ? { pipelineId: ctxIn.pipelineId ?? ctxIn.pipeline_id }
      : {}),
    ...(ctxIn.proposalId ?? ctxIn.proposal_id
      ? { proposalId: ctxIn.proposalId ?? ctxIn.proposal_id }
      : {}),
    ...(ctxIn.productId ?? ctxIn.product_id
      ? { productId: ctxIn.productId ?? ctxIn.product_id }
      : {}),
    ...(ctxIn.agentId ?? ctxIn.agent_id
      ? { agentId: ctxIn.agentId ?? ctxIn.agent_id }
      : {}),
    ...(ctxIn.companyId ?? ctxIn.company_id
      ? { companyId: ctxIn.companyId ?? ctxIn.company_id }
      : {}),
  };

  const admin = createAdminClient();
  const session = await resolveOrCreateMaestroSession(admin, {
    organizationId: authz.org.orgId,
    userId: authz.user.id,
    originChannel: "web",
    requestedSessionId: parsed.data.session_id ?? null,
    forceNewSession: Boolean(parsed.data.new_session),
    initialTitleHint: comandoTexto,
    canReadAllOrgSessions: roleAtLeast(authz.org.role, "manager") || podeAdminPlataforma,
  });

  const agoraLockIso = new Date().toISOString();
  const { data: inserted, error: insertError } = await admin
    .from("maestro_missions")
    .insert({
      organization_id: authz.org.orgId,
      session_id: session.id,
      requested_by_user_id: authz.user.id,
      requested_by_role: authz.org.role,
      origin_channel: "web",
      input_mode: parsed.data.input_mode,
      raw_text: comandoTexto,
      reply_with_voice: parsed.data.reply_with_voice,
      active_context: normalizedActiveContext,
      status: "queued",
      locked_by: `web:${requestId}`,
      locked_at: agoraLockIso,
    })
    .select("*")
    .single();

  if (insertError || !inserted) {
    logger.error("[maestro/missions] falha ao criar missão", {
      requestId,
      organization_id: authz.org.orgId,
      error: insertError?.message ?? "sem linha retornada",
    });
    return fail("internal_error", "Não foi possível iniciar a missão do Maestro.", 500, {
      requestId,
    });
  }

  void audit({
    action: "ai_agent.run_started",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "maestro_mission",
    resourceId: inserted.id,
    requestId,
    bypassedRls: true,
    metadata: {
      subsystem: "maestro",
      session_id: session.id,
      input_mode: parsed.data.input_mode,
      reply_with_voice: parsed.data.reply_with_voice,
      has_active_context: Object.keys(normalizedActiveContext).length > 0,
    },
  });

  if (parsed.data.run_sync === false) {
    after(async () => {
      try {
        await executeMaestroMission({
          organizationId: authz.org.orgId,
          missionId: inserted.id,
          isPlatformAdmin: podeAdminPlataforma,
        });
      } catch (err) {
        logger.error("[maestro/missions] erro assíncrono na execução da missão", {
          requestId,
          organization_id: authz.org.orgId,
          mission_id: inserted.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    const missionQueued = { ...higienizarMissao(inserted), steps: [] as MissionStepRow[] };
    return ok(
      {
        ...missionQueued,
        mission: missionQueued,
        session_id: session.id,
      },
      { status: 201, requestId },
    );
  }

  let voiceAudioBase64: string | null = null;
  let voiceMimeType: string | null = null;
  let voiceEngineUsed: string | null = null;
  let voiceNameUsed: string | null = null;

  const executionPromise = executeMaestroMission({
    organizationId: authz.org.orgId,
    missionId: inserted.id,
    isPlatformAdmin: podeAdminPlataforma,
  })
    .then((execRes) => {
      voiceAudioBase64 = execRes.voiceAudioBase64 ?? null;
      voiceMimeType = execRes.voiceMimeType ?? null;
      voiceEngineUsed = execRes.voiceEngineUsed ?? null;
      voiceNameUsed = execRes.voiceNameUsed ?? null;
    })
    .catch((err) => {
      logger.error("[maestro/missions] erro durante execução síncrona da missão", {
        requestId,
        organization_id: authz.org.orgId,
        mission_id: inserted.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });

  // Garante que a execução não seja encerrada abruptamente caso estoure o timeout síncrono de 55s.
  after(() => executionPromise);

  let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    executionPromise,
    new Promise<void>((resolve) => {
      timeoutTimer = setTimeout(resolve, SYNC_EXECUTION_TIMEOUT_MS);
    }),
  ]);
  if (timeoutTimer) clearTimeout(timeoutTimer);

  const atualizada = await carregarMissaoComPassos(admin, authz.org.orgId, inserted.id);
  const missionFinal = atualizada ?? {
    ...higienizarMissao(inserted),
    steps: [] as MissionStepRow[],
  };

  return ok(
    {
      ...missionFinal,
      mission: missionFinal,
      session_id: session.id,
      voice_audio_base64: voiceAudioBase64,
      voice_mime_type: voiceMimeType,
      voice_engine_used: voiceEngineUsed,
      voice_name_used: voiceNameUsed,
    },
    { status: 201, requestId },
  );
}
