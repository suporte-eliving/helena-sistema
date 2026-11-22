import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { rejectVideoSchema, type SocialVideoQueueRecord } from "@/lib/video-approval/types";

export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function POST(req: NextRequest, context: RouteContext) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_video_queue",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return fail("validation_failed", "Identificador de vídeo inválido.", 400, { requestId });
  }

  const rawBody = await req.json().catch(() => ({}));
  const parsed = rejectVideoSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return fail("validation_failed", "Motivo de reprovação inválido.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const reason = parsed.data.reason.trim();
  const admin = createAdminClient();

  const { data: updated, error } = await admin
    .from("social_video_queue")
    .update({
      status: "rejected",
      rejected_reason: reason || null,
      scheduled_for: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .select("*")
    .maybeSingle();

  if (error) {
    logger.error("video_approval.reject: erro ao reprovar video", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: error.message,
    });
    return fail("internal_error", "Não foi possível reprovar o vídeo.", 500, { requestId });
  }

  if (!updated) {
    return fail("not_found", "Vídeo não encontrado nesta organização.", 404, { requestId });
  }

  await audit({
    action: "video_approval.rejected",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "social_video_queue",
    resourceId: id,
    requestId,
    metadata: {
      has_reason: Boolean(reason),
      character_name: (updated as SocialVideoQueueRecord).character_name,
    },
  });

  return ok({ item: updated as SocialVideoQueueRecord }, { requestId });
}
