import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { env } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { processarAutomacaoComentariosSociais } from "@/lib/video-approval/comment-automation";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest) {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }
  if (env.MARKETING_PUBLICATION_FLOW !== "videos") {
    return ok({ skipped: true, reason: "inactive_publication_flow" }, { requestId });
  }

  const admin = createAdminClient();
  const resumo = await processarAutomacaoComentariosSociais(admin);

  if (resumo.dmsEnviadas + resumo.respostasPublicasEnviadas > 0) {
    await audit({
      action: "video_approval.comments_automated",
      actorUserId: null,
      bypassedRls: true,
      resourceType: "social_comment_rules",
      requestId,
      metadata: { ...resumo },
    });
  }

  return ok(resumo, { requestId });
}

export const GET = handle;
export const POST = handle;
