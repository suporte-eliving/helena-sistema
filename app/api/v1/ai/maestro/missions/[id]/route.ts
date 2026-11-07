/**
 * GET /api/v1/ai/maestro/missions/[id] — Detalhe completo de uma missão do Maestro e seus passos.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const paramsSchema = z.object({
  id: z.string().uuid("Identificador da missão inválido."),
});

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const rawParams = await context.params;
  const parsedParams = paramsSchema.safeParse(rawParams);
  if (!parsedParams.success) {
    return fail("validation_failed", "Identificador da missão inválido.", 400, { requestId });
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "maestro_missions",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const missionId = parsedParams.data.id;

  const { data: mission, error } = await admin
    .from("maestro_missions")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .eq("id", missionId)
    .maybeSingle();

  if (error) {
    logger.error("[maestro/missions/id] erro ao carregar missão", {
      requestId,
      organization_id: authz.org.orgId,
      mission_id: missionId,
      error: error.message,
    });
    return fail("internal_error", "Erro ao consultar a missão.", 500, { requestId });
  }

  if (!mission) {
    return fail("not_found", "Missão não encontrada.", 404, { requestId });
  }

  if (!roleAtLeast(authz.org.role, "manager") && mission.requested_by_user_id !== authz.user.id) {
    return fail("not_found", "Missão não encontrada.", 404, { requestId });
  }

  const { data: steps, error: stepsErr } = await admin
    .from("maestro_mission_steps")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .eq("mission_id", missionId)
    .order("wave_index", { ascending: true })
    .order("created_at", { ascending: true });

  if (stepsErr) {
    logger.error("[maestro/missions/id] erro ao carregar passos da missão", {
      requestId,
      organization_id: authz.org.orgId,
      mission_id: missionId,
      error: stepsErr.message,
    });
  }

  return ok(
    {
      mission: {
        ...mission,
        steps: steps ?? [],
      },
    },
    { requestId },
  );
}
