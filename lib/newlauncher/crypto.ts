/**
 * Cifra/decifra do segredo compartilhado da integração NewLauncher.
 *
 * Estratégia em duas camadas (ambas fail-closed):
 *  1. `pgcrypto:` — usa `encryptWebhookSecret`/`decryptWebhookSecret`
 *     (`lib/webhooks/secrets.ts`, RPCs `fn_encrypt_oauth`/`fn_decrypt_oauth`).
 *  2. `aes256gcm:` — fallback local AES-256-GCM derivado de
 *     `SHA256(process.env.INTERNAL_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || "")`
 *     para ambientes onde a GUC `app.nuvemshop_oauth_key` não está definida.
 *
 * Sem chave utilizável no ambiente, retorna `null` (nunca grava nem aceita
 * plaintext nem ignora assinatura).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";

const PREFIX_PGCRYPTO = "pgcrypto:";
const PREFIX_AES_GCM = "aes256gcm:";

function deriveLocalAesKey(): Buffer | null {
  const raw =
    (process.env.INTERNAL_SECRET ?? "").trim() ||
    (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!raw || raw.startsWith("PLACEHOLDER")) return null;
  return createHash("sha256").update(raw, "utf8").digest();
}

function encryptWithLocalAes(plaintext: string): string | null {
  const key = deriveLocalAesKey();
  if (!key) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX_AES_GCM}${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

function decryptWithLocalAes(payload: string): string | null {
  const key = deriveLocalAesKey();
  if (!key) return null;
  const parts = payload.split(":");
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) return null;
  try {
    const iv = Buffer.from(ivHex, "hex");
    const tag = Buffer.from(tagHex, "hex");
    const encrypted = Buffer.from(dataHex, "hex");
    if (iv.length !== 12 || tag.length !== 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Cifra o segredo compartilhado. Retorna `null` em falha (fail-closed). */
export async function encryptNewLauncherSecret(
  admin: SupabaseClient,
  plaintext: string,
): Promise<string | null> {
  const clean = plaintext.trim();
  if (!clean) return null;

  try {
    const pgEnc = await encryptWebhookSecret(admin, clean);
    if (pgEnc) {
      return `${PREFIX_PGCRYPTO}${pgEnc.replace(/^\\x/, "")}`;
    }
  } catch (err) {
    logger.warn("[newlauncher.crypto] pgcrypto indisponível; tentando AES-256-GCM local", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  const localEnc = encryptWithLocalAes(clean);
  if (!localEnc) {
    logger.error("[newlauncher.crypto] nenhuma chave de cifra disponível (fail-closed)");
    return null;
  }
  return localEnc;
}

/** Decifra o segredo compartilhado armazenado. Retorna `null` em falha (fail-closed). */
export async function decryptNewLauncherSecret(
  admin: SupabaseClient,
  stored: string | null | undefined,
): Promise<string | null> {
  if (!stored || typeof stored !== "string") return null;

  if (stored.startsWith(PREFIX_PGCRYPTO)) {
    const hex = stored.slice(PREFIX_PGCRYPTO.length);
    if (!hex) return null;
    try {
      return await decryptWebhookSecret(admin, hex);
    } catch {
      return null;
    }
  }

  if (stored.startsWith(PREFIX_AES_GCM)) {
    return decryptWithLocalAes(stored.slice(PREFIX_AES_GCM.length));
  }

  return null;
}
