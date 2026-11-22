import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { sincronizarPastaDrive } from "@/lib/video-approval/google-drive";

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

  const admin = createAdminClient();
  try {
    const resumo = await sincronizarPastaDrive(admin, authz.org.orgId);

    await audit({
      action: "video_approval.drive_synced",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "social_video_queue",
      requestId,
      metadata: {
        encontrados: resumo.encontrados,
        inseridos: resumo.inseridos,
        atualizados: resumo.atualizados,
        personagens: resumo.personagens.length,
      },
    });

    return ok(resumo, { requestId });
  } catch (err) {
    const message =
      err instanceof Error && err.message.trim().length > 0
        ? err.message
        : "Falha ao sincronizar vídeos do Google Drive.";
    logger.warn("video_approval.sync: falha ao sincronizar pasta", {
      requestId,
      organizationId: authz.org.orgId,
      error: message,
    });
    return fail("unprocessable_entity", message, 422, { requestId });
  }
}
