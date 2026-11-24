import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { processPaymentGatewayWebhook } from "@/lib/financeiro/payment-webhooks";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const RATE_LIMIT_PER_MIN = 60;
const MAX_BODY_BYTES = 262_144; // 256 KB

type RouteContext = {
  params: Promise<{ token: string }>;
};

export async function POST(req: NextRequest, context: RouteContext) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const { token } = await context.params;
  const pathToken = (token ?? "").trim();

  if (!pathToken || pathToken.length < 8 || pathToken.length > 160) {
    return fail("not_found", "Endpoint de webhook não encontrado.", 404, { requestId });
  }

  const rl = await checkRateLimit(`webhook_payment:${pathToken}`, RATE_LIMIT_PER_MIN, 60);
  if (!rl.allowed) {
    return fail("rate_limited", "Muitas requisições para este webhook. Tente novamente em instantes.", 429, {
      requestId,
      headers: { "Retry-After": "60" },
    });
  }

  const contentLength = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return fail("payload_too_large", "Corpo do webhook excede o limite permitido.", 413, {
      requestId,
    });
  }

  const rawBody = await req.text().catch(() => "");
  if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
    return fail("payload_too_large", "Corpo do webhook excede o limite permitido.", 413, {
      requestId,
    });
  }

  let parsedBody: unknown = null;
  if (rawBody.trim().startsWith("{") || rawBody.trim().startsWith("[")) {
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return fail("validation_failed", "JSON inválido no corpo do webhook.", 400, { requestId });
    }
  } else if (rawBody.includes("=")) {
    const sp = new URLSearchParams(rawBody);
    parsedBody = Object.fromEntries(sp.entries());
  }

  try {
    const admin = createAdminClient();
    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken,
      rawBody,
      parsedBody,
      headers: req.headers,
      requestId,
    });

    if (res.status === 404) {
      return fail("not_found", "Endpoint de webhook não encontrado.", 404, { requestId });
    }
    if (res.status === 401) {
      return fail("unauthorized", "Assinatura do webhook inválida.", 401, { requestId });
    }
    if (res.status === 403) {
      return fail("org_suspended", "Organização suspensa ou inativa.", 403, { requestId });
    }
    if (res.status >= 400) {
      return fail("validation_failed", res.body.reason ?? "Payload inválido.", res.status, {
        requestId,
      });
    }

    return ok(res.body, { requestId });
  } catch (err) {
    logger.error("webhooks.payment: erro ao processar notificacao de pagamento", {
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Erro interno ao processar confirmação de pagamento.", 500, {
      requestId,
    });
  }
}
