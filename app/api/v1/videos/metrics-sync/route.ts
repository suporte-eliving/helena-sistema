import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { sincronizarMetricasVideosDaOrg } from "@/lib/video-approval/metrics";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_video_queue",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  try {
    const admin = createAdminClient();
    const res = await sincronizarMetricasVideosDaOrg(admin, authz.org.orgId);

    if (res.videosAtualizados > 0) {
      await audit({
        action: "video_approval.metrics_synced",
        actorUserId: authz.user.id,
        organizationId: authz.org.orgId,
        resourceType: "social_video_queue",
        requestId,
        metadata: { ...res },
      });
    }

    return ok(res, { requestId });
  } catch (err) {
    logger.error("video_approval.metrics_sync: falha ao sincronizar metricas", {
      requestId,
      organizationId: authz.org.orgId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Não foi possível sincronizar as métricas agora.", 500, {
      requestId,
    });
  }
}
