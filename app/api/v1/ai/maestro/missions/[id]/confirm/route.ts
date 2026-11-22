/**
 * POST /api/v1/ai/maestro/missions/[id]/confirm — Confirma passo crítico aguardando autorização humana.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin, roleAtLeast } from "@/lib/auth/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { confirmMaestroStep } from "@/lib/maestro";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const paramsSchema = z.object({
  id: z.string().uuid("Identificador da missão inválido."),
});

const confirmBodySchema = z
  .object({
    step_id: z.string().uuid().optional(),
    confirmation_code: z.string().trim().max(32).optional(),
  })
  .optional()
  .default({});

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const supportErr = await requireSupportWrite();
  if (supportErr) return supportErr;

  const parsedParams = paramsSchema.safeParse(await context.params);
  if (!parsedParams.success) {
    return fail("validation_failed", "Identificador da missão inválido.", 400, { requestId });
  }

  let rawBody: unknown = {};
  try {
    const text = await req.text();
    if (text.trim().length > 0) {
      rawBody = JSON.parse(text);
    }
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsedBody = confirmBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return fail(
      "validation_failed",
      parsedBody.error.issues[0]?.message ?? "Parâmetros de confirmação inválidos.",
      400,
      { requestId, details: parsedBody.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "maestro_missions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const missionId = parsedParams.data.id;

  const { data: existing, error: fetchErr } = await admin
    .from("maestro_missions")
    .select("id, requested_by_user_id")
    .eq("organization_id", authz.org.orgId)
    .eq("id", missionId)
    .maybeSingle();

  if (fetchErr) {
    logger.error("[maestro/confirm] erro ao buscar missão", {
      requestId,
      organization_id: authz.org.orgId,
      mission_id: missionId,
      error: fetchErr.message,
    });
    return fail("internal_error", "Erro ao consultar a missão.", 500, { requestId });
  }

  if (!existing) {
    return fail("not_found", "Missão não encontrada.", 404, { requestId });
  }

  if (
    !roleAtLeast(authz.org.role, "manager") &&
    existing.requested_by_user_id !== authz.user.id
  ) {
    return fail(
      "forbidden_role",
      "Apenas o solicitante ou um gerente pode confirmar passos desta missão.",
      403,
      { requestId },
    );
  }

  try {
    const podeAdminPlataforma = escreveComoPlatformAdmin(authz.user);
    const codigoEnviado = (parsedBody.data.confirmation_code ?? "SIM").trim().toUpperCase();
    let targetStepId = parsedBody.data.step_id;
    let confirmedCount = 1;

    if (!targetStepId) {
      const { data: awaitingSteps } = await admin
        .from("maestro_mission_steps")
        .select("id, specialist_key, confirmation_code")
        .eq("organization_id", authz.org.orgId)
        .eq("mission_id", missionId)
        .eq("status", "awaiting_confirmation")
        .order("wave_index", { ascending: true })
        .order("created_at", { ascending: true });

      const pendingList = (awaitingSteps ?? []) as Array<{
        id: string;
        specialist_key: string | null;
        confirmation_code: string | null;
      }>;
      if (pendingList.length === 0) {
        return fail(
          "unprocessable_entity",
          "Nenhum passo aguarda confirmação nesta missão.",
          422,
          { requestId },
        );
      }

      for (const stepPendente of pendingList) {
        if (stepPendente.specialist_key === "esp_plataforma_saas" && !podeAdminPlataforma) {
          return fail(
            "forbidden_role",
            "Apenas administradores de plataforma podem confirmar ações globais de SaaS.",
            403,
            { requestId },
          );
        }
        if (stepPendente.confirmation_code) {
          const esperado = stepPendente.confirmation_code.trim().toUpperCase();
          if (
            codigoEnviado !== esperado &&
            codigoEnviado !== "SIM" &&
            codigoEnviado !== "CONFIRMAR"
          ) {
            return fail(
              "validation_failed",
              `Código de confirmação inválido. Digite "${stepPendente.confirmation_code}".`,
              422,
              { requestId },
            );
          }
        }
      }

      confirmedCount = pendingList.length;
      if (pendingList.length > 1) {
        const agoraIso = new Date().toISOString();
        const extraIds = pendingList.slice(0, -1).map((s) => s.id);
        await admin
          .from("maestro_mission_steps")
          .update({
            confirmed_by_user_id: authz.user.id,
            confirmed_at: agoraIso,
            status: "pending",
            updated_at: agoraIso,
          })
          .eq("organization_id", authz.org.orgId)
          .eq("mission_id", missionId)
          .in("id", extraIds);
      }

      targetStepId = pendingList[pendingList.length - 1]!.id;
    }

    if (!targetStepId) {
      return fail(
        "unprocessable_entity",
        "Nenhum passo aguarda confirmação nesta missão.",
        422,
        { requestId },
      );
    }

    const execResult = await confirmMaestroStep({
      organizationId: authz.org.orgId,
      missionId,
      stepId: targetStepId,
      userId: authz.user.id,
      userRole: authz.org.role,
      isPlatformAdmin: escreveComoPlatformAdmin(authz.user),
      confirmationCode: parsedBody.data.confirmation_code ?? "SIM",
    });

    void audit({
      action: "ai_agent.run_completed",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "maestro_mission",
      resourceId: missionId,
      requestId,
      bypassedRls: true,
      metadata: {
        subsystem: "maestro",
        event: "step_confirmed",
        step_id: targetStepId,
        confirmed_count: confirmedCount,
        resumed: true,
      },
    });

    const [missionRes, stepsRes] = await Promise.all([
      admin
        .from("maestro_missions")
        .select("*")
        .eq("organization_id", authz.org.orgId)
        .eq("id", missionId)
        .maybeSingle(),
      admin
        .from("maestro_mission_steps")
        .select("*")
        .eq("organization_id", authz.org.orgId)
        .eq("mission_id", missionId)
        .order("wave_index", { ascending: true })
        .order("created_at", { ascending: true }),
    ]);

    const missionPayload = missionRes.data
      ? {
          ...missionRes.data,
          final_voice_path:
            typeof missionRes.data.final_voice_path === "string" &&
            missionRes.data.final_voice_path.startsWith("data:")
              ? "inline:legacy"
              : missionRes.data.final_voice_path,
          steps: stepsRes.data ?? [],
        }
      : null;

    return ok(
      {
        ...(missionPayload ?? {}),
        resumed: true,
        confirmedCount,
        session_id: missionPayload?.session_id ?? null,
        voice_audio_base64: execResult.voiceAudioBase64 ?? null,
        voice_mime_type: execResult.voiceMimeType ?? null,
        voice_engine_used: execResult.voiceEngineUsed ?? null,
        voice_name_used: execResult.voiceNameUsed ?? null,
        mission: missionPayload,
      },
      { requestId },
    );
  } catch (err) {
    logger.error("[maestro/confirm] erro ao confirmar passo da missão", {
      requestId,
      organization_id: authz.org.orgId,
      mission_id: missionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail(
      "unprocessable_entity",
      err instanceof Error ? err.message : "Não foi possível confirmar o passo da missão.",
      422,
      { requestId },
    );
  }
}
