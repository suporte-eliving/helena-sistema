import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { env } from "@/lib/env";

const payloadSchema = z.object({
  org: z.string().uuid(), asset: z.string().uuid(),
  version: z.string().min(1).max(200), exp: z.number().int().positive(),
}).strict();
const PURPOSE = "marketing-drive-delivery:v1:";

export function signDriveDeliveryToken(
  input: { org: string; asset: string; version: string },
  secret: string,
  now = Date.now(),
): string {
  if (!secret) throw new Error("Entrega do Drive sem segredo configurado.");
  const payload = payloadSchema.parse({ ...input, exp: Math.floor(now / 1000) + 86400 });
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${createHmac("sha256", secret).update(PURPOSE + encoded).digest("hex")}`;
}

export function verifyDriveDeliveryToken(token: string, secret: string, now = Date.now()) {
  if (!secret || token.length > 1600) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined ||
    !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[a-f0-9]{64}$/.test(signature)) return null;
  const expected = createHmac("sha256", secret).update(PURPOSE + payload).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return null;
  try {
    const parsed = payloadSchema.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString()));
    const seconds = Math.floor(now / 1000);
    return parsed.success && parsed.data.exp > seconds && parsed.data.exp <= seconds + 86400 ? parsed.data : null;
  } catch { return null; }
}

export function createDriveDeliveryUrl(org: string, asset: string, version: string): string {
  const origin = new URL(env.NEXT_PUBLIC_APP_URL);
  if (origin.protocol !== "https:") throw new Error("Configure o endereço HTTPS público para entregar os vídeos do Drive.");
  const token = signDriveDeliveryToken({ org, asset, version }, env.INTERNAL_CRON_SECRET);
  const url = new URL(`/api/v1/marketing/drive/${asset}/delivery/${token}`, origin.origin);
  return url.toString();
}
