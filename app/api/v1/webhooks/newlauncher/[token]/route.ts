/**
 * POST /api/v1/webhooks/newlauncher/[token]
 *
 * Receptor assinado (HMAC-SHA256 + anti-replay <= 300s) da integração
 * bidirecional NewLauncher → CRM.
 *
 * Segurança:
 *  - Rate limit 120 req/min por path token (`checkRateLimit`).
 *  - `organization_id` resolvido exclusivamente pelo `webhook_path_token` no banco
 *    (nunca pelo body).
 *  - Verificação HMAC fail-closed com `crypto.timingSafeEqual`.
 *  - NUNCA dispara sincronização de saída (anti-loop).
 */
import { createHash, randomUUID } from "node:crypto";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { env } from "@/lib/env";
import { pilot } from "@/lib/newlauncher/commercial/contract";
import { commercialWebhook } from "@/lib/newlauncher/commercial/http";
import type { NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";
import {
  findOrgByNewLauncherWebhookToken,
  updateNewLauncherSyncTelemetry,
} from "@/lib/newlauncher/config";
import { decryptNewLauncherSecret } from "@/lib/newlauncher/crypto";
import {
  newLauncherWebhookEventSchema,
  verifySyncSignature,
} from "@/lib/newlauncher/protocol";
import { processNewLauncherInboundEvent } from "@/lib/newlauncher/sync-inbound";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const RATE_LIMIT_PER_MIN = 120;

interface RouteCtx {
  params: Promise<{ token: string }>;
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const { token } = await ctx.params;

  const bucket = token.startsWith("nl2_") ? createHash("sha256").update(token).digest("hex") : token;
  const rl = await checkRateLimit(`webhook_newlauncher:${bucket}`, RATE_LIMIT_PER_MIN, 60);
  if (!rl.allowed) {
    return fail("rate_limited", "Limite de requisições excedido para este webhook.", 429, {
      requestId,
      headers: {
        "Retry-After": String(rl.window_sec),
        "X-RateLimit-Limit": String(rl.limit),
        "X-RateLimit-Remaining": "0",
      },
    });
  }

  if (token.startsWith("nl2_")) {
    return commercialWebhook(req, token, pilot(env.NEWLAUNCHER_SALES_PILOT), getRequestPool, requestId);
  }

  const rawBody = await req.text();
  const admin = createAdminClient();

  const match = await findOrgByNewLauncherWebhookToken(admin, token);
  if (!match) {
    return fail("not_found", "Webhook não encontrado.", 404, { requestId });
  }

  const { organizationId, config } = match;
  if (!config.enabled || !config.sync_inbound) {
    return fail(
      "forbidden",
      "Sincronização de entrada do NewLauncher está desativada para esta organização.",
      403,
      { requestId },
    );
  }

  const secret = await decryptNewLauncherSecret(admin, config.shared_secret_enc);
  if (!secret) {
    logger.warn("[webhooks.newlauncher] segredo compartilhado ausente ou ilegível (fail-closed)", {
      requestId,
      organizationId,
    });
    return fail("unauthorized", "Segredo compartilhado da integração não configurado.", 401, {
      requestId,
    });
  }

  const verification = verifySyncSignature(secret, req.headers, rawBody);
  if (!verification.ok) {
    logger.warn("[webhooks.newlauncher] assinatura HMAC rejeitada", {
      requestId,
      organizationId,
      reason: verification.reason,
    });
    void audit({
      action: "newlauncher.webhook_invalid_signature",
      organizationId,
      resourceType: "organization",
      resourceId: organizationId,
      requestId,
      bypassedRls: true,
      metadata: { reason: verification.reason },
    });
    return fail("unauthorized", "Assinatura HMAC inválida ou fora da janela permitida.", 401, {
      requestId,
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    return fail("validation_failed", "Corpo JSON inválido.", 422, { requestId });
  }

  if (parsedJson && typeof parsedJson === "object" && "version" in parsedJson && parsedJson.version === "v2") {
    return fail("forbidden", "Use o canal comercial da revenda.", 403, { requestId });
  }
  const parsedEvent = newLauncherWebhookEventSchema.safeParse(parsedJson);
  if (!parsedEvent.success) {
    return fail("validation_failed", "Payload do evento NewLauncher inválido.", 422, {
      requestId,
      details: parsedEvent.error.flatten(),
    });
  }

  try {
    const result = await processNewLauncherInboundEvent(
      admin,
      organizationId,
      config,
      parsedEvent.data,
      { requestId },
    );

    await updateNewLauncherSyncTelemetry(admin, organizationId, {
      last_sync_status: "ok",
      last_sync_error: null,
      last_sync_direction: "inbound",
    });

    return ok(result, { status: 200, requestId });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error("[webhooks.newlauncher] falha ao processar evento de entrada", {
      requestId,
      organizationId,
      event: parsedEvent.data.event,
      error: message,
    });
    await updateNewLauncherSyncTelemetry(admin, organizationId, {
      last_sync_status: "error",
      last_sync_error: message,
      last_sync_direction: "inbound",
    });
    return fail("internal_error", "Falha ao processar evento de sincronização.", 500, {
      requestId,
    });
  }
}
