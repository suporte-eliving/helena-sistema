import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { processarPublicacoesPendentes } from "@/lib/video-approval/publisher";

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
  const resumo = await processarPublicacoesPendentes(admin, { limite: 5 });

  if (resumo.publicados + resumo.statusAtualizados > 0) {
    await audit({
      action: "video_approval.published",
      actorUserId: null,
      bypassedRls: true,
      resourceType: "social_video_queue",
      requestId,
      metadata: { ...resumo },
    });
  }

  if (resumo.falhas > 0) {
    logger.warn("cron.social_publish: rodada concluida com falhas", {
      requestId,
      falhas: resumo.falhas,
      processados: resumo.processados,
    });
  }

  return ok(resumo, { requestId });
}

export const GET = handle;
export const POST = handle;
