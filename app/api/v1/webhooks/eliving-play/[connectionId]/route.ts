import { z } from "zod";
import { fail, ok } from "@/lib/api/wrappers";
import { env } from "@/lib/env";
import { decodePlay, playSettings } from "@/lib/eliving-play/contract";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
const limit = 32 * 1024;
async function readLimited(request: Request) {
  if (!request.body || Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// Webhook independente de cookies. O único guard de escrita é a conexão assinada.
// A organização é fixa no servidor. O payload só pode confirmar o alias definido no servidor.
export async function POST(request: Request, ctx: { params: Promise<{ connectionId: string }> }) {
  const cfg = playSettings.safeParse(env);
  const path = z.object({ connectionId: z.uuidv4() }).safeParse(await ctx.params);
  if (
    !cfg.success ||
    !path.success ||
    cfg.data.ELIVING_PLAY_CONNECTION_ID !== path.data.connectionId
  )
    return fail("not_found", "Conexão indisponível.", 404);
  const unavailable = () =>
    fail("upstream_unavailable", "Não foi possível registrar o evento.", 503);
  try {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? ""))
      return fail("invalid_input", "Esperado JSON.", 415);
    const bytes = await readLimited(request);
    if (!bytes) return fail("invalid_input", "Corpo ausente ou acima do limite.", 413);
    const cutover = cfg.data.ELIVING_PLAY_RECEIVER === "production-registrations"
      ? cfg.data.ELIVING_PLAY_CUTOVER_AT : undefined;
    const decoded = decodePlay(request.headers, bytes, cfg.data.ELIVING_PLAY_WEBHOOK_SECRET, Date.now(), cutover);
    if (decoded.status !== 200)
      return fail(
        decoded.status === 401 ? "unauthorized" : "invalid_input",
        "Entrega inválida.",
        decoded.status,
      );
    const { data, error } = await createAdminClient().rpc(cutover ? "fn_play_registration_receive" : "fn_play_receive", {
      p_org: cfg.data.ELIVING_PLAY_ORG_ID,
      p_connection: path.data.connectionId,
      p_event: decoded.event,
    });
    if (error || !data) return unavailable();
    if (data.result === "conflict")
      return fail("conflict", "O identificador já pertence a outro evento.", 409);
    if (!data.receipt_id || !["accepted", "duplicate"].includes(data.result)) return unavailable();
    return ok(
      { receiptId: data.receipt_id, eventId: decoded.event.eventId },
      { status: data.result === "accepted" ? 202 : 200 },
    );
  } catch {
    return unavailable();
  }
}
