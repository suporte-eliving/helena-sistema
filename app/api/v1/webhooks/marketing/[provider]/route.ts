import { limitarAcessoEditorial } from "@/lib/marketing/limite-publico";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { processMarketingProviderWebhook } from "@/lib/channels/marketing/webhooks";

export const dynamic = "force-dynamic";

const MAX_WEBHOOK_BYTES = 1_048_576; // 1 MB

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ provider: string }> },
): Promise<Response> {
  const bloqueio = await limitarAcessoEditorial(req, "evento");
  if (bloqueio) return bloqueio;
  const requestId = randomUUID();
  const { provider } = await context.params;

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return fail("invalid_request", "Não foi possível ler o corpo da requisição.", 400, {
      requestId,
    });
  }

  if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BYTES) {
    return fail("payload_too_large", "Evento de webhook excede o limite permitido.", 413, {
      requestId,
    });
  }

  try {
    const result = await processMarketingProviderWebhook({
      provider,
      rawBody,
      headers: req.headers,
      requestId,
    });

    if (!result.ok) {
      return fail(
        result.code ?? "invalid_request",
        result.message ?? "Evento de webhook recusado.",
        result.httpStatus,
        { requestId },
      );
    }

    return ok(
      {
        received: true,
        duplicate: Boolean(result.duplicate),
        ignored_out_of_order: Boolean(result.ignoredOutOfOrder),
        event_id: result.eventId ?? null,
      },
      { requestId },
    );
  } catch {
    return fail(
      "upstream_unavailable",
      "Não foi possível concluir o processamento do webhook de Marketing.",
      503,
      { requestId },
    );
  }
}
