import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { env } from "@/lib/env";
import { runMarketingWorker } from "@/lib/channels/marketing/worker";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("unauthenticated", "Acesso não autorizado.", 401, { requestId });
  }
  if (env.MARKETING_PUBLICATION_FLOW !== "editorial") {
    return ok({ skipped: true, reason: "inactive_publication_flow" }, { requestId });
  }
  try {
    const summary = await runMarketingWorker();
    return ok(summary, { requestId });
  } catch {
    return fail("upstream_unavailable", "A fila de Marketing não concluiu esta rodada.", 503, {
      requestId,
    });
  }
}

// O agendador nativo usa GET; chamadas administrativas/locais também podem usar POST.
export const GET = POST;
