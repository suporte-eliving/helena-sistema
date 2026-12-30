import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { signSyncPayload, verifySyncSignature } from "../protocol";
import { check, Conflict, connectionSchema, id, type Connection } from "./contract";
import { binding, dispatch, receive } from "./store";

async function readJsonBytes(request: Request | Response) {
  const max = 32768;
  if (!request.body || Number(request.headers.get("content-length")) > max) return null;
  const reader = request.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks);
  const text = bytes.toString("utf8");
  return Buffer.from(text, "utf8").equals(bytes) ? text : null;
}

export async function commercialWebhook(
  request: Request,
  token: string,
  c: Connection | null,
  db: () => Pool,
  requestId: string,
) {
  if (
    !c ||
    !/^nl2_[0-9a-f]{64}$/.test(token) ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(c.token))
  ) {
    return fail("not_found", "Conexão ausente.", 404, { requestId });
  }
  if (!c.inbound) return fail("forbidden", "Canal comercial desligado.", 403, { requestId });
  try {
    const raw = await readJsonBytes(request);
    if (!raw)
      return fail("validation_failed", "Mensagem vazia ou acima do limite.", 413, { requestId });
    const v = verifySyncSignature(c.secret, request.headers, raw);
    if (
      !v.ok ||
      !id.safeParse(v.deliveryId).success ||
      request.headers.get("x-sync-origin") !== "newlauncher" ||
      !request.headers.get("x-sync-timestamp")
    ) {
      return fail("unauthorized", "Assinatura ou origem inválida.", 401, { requestId });
    }
    const data = JSON.parse(raw);
    // O ping do Master usa apenas event e sent_at, sem version ou company_id.
    if (data?.event === "sync.ping") {
      z.strictObject({ event: z.literal("sync.ping"), sent_at: z.iso.datetime() }).parse(data);
      await binding(db(), c);
      return ok(
        { pong: true, organization_id: c.organization, pipeline_id: c.pipeline },
        { requestId, success: true },
      );
    }
    if (data?.company_id !== c.organization || data?.reseller_id !== c.reseller)
      return fail("forbidden", "Vínculo divergente.", 403, { requestId });
    const ack = await receive(db(), c, raw, v.deliveryId);
    return ok(ack, { requestId, success: true });
  } catch (error) {
    if (error instanceof Conflict)
      return fail("conflict", "Pedido ou recibo divergente.", 409, { requestId });
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return fail("validation_failed", "Formato comercial inválido.", 422, { requestId });
    return fail("upstream_unavailable", "Falha ao gravar o recibo.", 503, { requestId });
  }
}

async function post(c: Connection, raw: string, delivery: string) {
  const ts = Math.floor(Date.now() / 1000);
  const result = await fetch(
    c.origin + "/api/v1/integrations/crm/sync/" + encodeURIComponent(c.slug),
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      body: raw,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Sync-Origin": "crm",
        "X-Sync-Timestamp": String(ts),
        "X-Sync-Delivery": delivery,
        "X-Sync-Signature": signSyncPayload(c.secret, ts, delivery, raw),
      },
    },
  );
  const text = await readJsonBytes(result);
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      /* o estado HTTP e a ausência de recibo determinam a revisão */
    }
  }
  return { status: result.status, body };
}

export async function ping(pool: Pool, connection: Connection) {
  const c = connectionSchema.parse(connection);
  check(c.outbound);
  await binding(pool, c);
  const result = await post(
    c,
    JSON.stringify({
      event: "sync.ping",
      version: "v2",
      company_id: c.organization,
      reseller_id: c.reseller,
    }),
    randomUUID(),
  );
  check(result.status === 200);
  return z
    .object({
      success: z.literal(true),
      data: z.object({
        pong: z.literal(true),
        event: z.literal("sync.ping"),
        version: z.literal("v2"),
        tenant_slug: z.literal(c.slug),
        enabled: z.literal(true),
        sync_inbound: z.literal(true),
      }),
    })
    .parse(result.body).data;
}

export async function dispatchOne(pool: Pool, connection: Connection) {
  const c = connectionSchema.parse(connection);
  return dispatch(pool, c, (body, delivery) => post(c, body, delivery));
}
