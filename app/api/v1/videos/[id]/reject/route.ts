import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { alterarVideoDaFila } from "@/lib/video-approval/edicao";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { rejectVideoSchema } from "@/lib/video-approval/types";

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

  const rawBody = req.body ? await req.json().catch(() => null) : {};
  const parsed = rejectVideoSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return fail("validation_failed", "Motivo de reprovação inválido.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const reason = parsed.data.reason.trim();
  const admin = createAdminClient();

  const r = await alterarVideoDaFila(admin, authz.org.orgId, id, {
    status: "rejected", rejected_reason: reason || null, scheduled_for: null,
    next_retry_at: null, updated_at: new Date().toISOString(),
  }, parsed.data.expectedUpdatedAt);
  if (!r.ok) return fail(r.code, r.message, r.status, { requestId });
  const updated = r.item;

  await audit({
    action: "video_approval.rejected",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "social_video_queue",
    resourceId: id,
    requestId,
    metadata: {
      has_reason: Boolean(reason),
      character_name: updated.character_name,
    },
  });

  return ok({ item: updated }, { requestId });
}
