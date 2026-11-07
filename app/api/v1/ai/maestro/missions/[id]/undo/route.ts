/**
 * POST /api/v1/ai/maestro/missions/[id]/undo — Reverte passos reversíveis (undo) de uma missão do Maestro.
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
import { undoMaestroStep } from "@/lib/maestro";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const paramsSchema = z.object({
  id: z.string().uuid("Identificador da missão inválido."),
});

const undoBodySchema = z
  .object({
    step_id: z.string().uuid().optional(),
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

  const parsedBody = undoBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return fail(
      "validation_failed",
      parsedBody.error.issues[0]?.message ?? "Parâmetros de reversão inválidos.",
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
    logger.error("[maestro/undo] erro ao buscar missão", {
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
      "Apenas o solicitante ou um gerente pode desfazer passos desta missão.",
      403,
      { requestId },
    );
  }

  try {
    let stepIdsToUndo: string[] = [];

    if (parsedBody.data.step_id) {
      stepIdsToUndo = [parsedBody.data.step_id];
    } else {
      const { data: reversibleSteps } = await admin
        .from("maestro_mission_steps")
        .select("id")
        .eq("organization_id", authz.org.orgId)
        .eq("mission_id", missionId)
        .eq("undo_status", "available")
        .order("wave_index", { ascending: false })
        .order("created_at", { ascending: false });

      stepIdsToUndo = (reversibleSteps ?? []).map((s) => s.id);
    }

    if (stepIdsToUndo.length === 0) {
      return fail(
        "unprocessable_entity",
        "Nenhum passo reversível disponível para desfazer nesta missão.",
        422,
        { requestId },
      );
    }

    const details: string[] = [];
    for (const targetId of stepIdsToUndo) {
      const stepRes = await undoMaestroStep({
        organizationId: authz.org.orgId,
        missionId,
        stepId: targetId,
        userId: authz.user.id,
        userRole: authz.org.role,
        isPlatformAdmin: escreveComoPlatformAdmin(authz.user),
      });
      details.push(stepRes.message);
    }

    void audit({
      action: "ai_agent.reverted",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "maestro_mission",
      resourceId: missionId,
      requestId,
      bypassedRls: true,
      metadata: {
        subsystem: "maestro",
        event: "step_undone",
        step_id: parsedBody.data.step_id ?? null,
        undone_count: details.length,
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

    return ok(
      {
        undoneCount: details.length,
        details,
        mission: missionRes.data
          ? { ...missionRes.data, steps: stepsRes.data ?? [] }
          : null,
      },
      { requestId },
    );
  } catch (err) {
    logger.error("[maestro/undo] erro ao desfazer passo da missão", {
      requestId,
      organization_id: authz.org.orgId,
      mission_id: missionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail(
      "unprocessable_entity",
      err instanceof Error ? err.message : "Não foi possível desfazer a ação selecionada.",
      422,
      { requestId },
    );
  }
}
