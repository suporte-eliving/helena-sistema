/**
 * Contrato canônico bidirecional v1 entre NewLauncher e o CRM.
 *
 * Regras críticas:
 *  - Autenticação por HMAC-SHA256 sobre `<ts>.<delivery>.<rawBody>` com janela
 *    anti-replay de 300s e comparação em tempo constante (`timingSafeEqual`).
 *  - Hash anti-loop determinístico (`computeSyncHash`) idêntico nos dois lados.
 *  - A Launcher/VPN é um serviço auxiliar de controle do mesmo cliente de TV:
 *    desvincular ou remover o cadastro na Launcher NUNCA cancela a assinatura
 *    de TV no CRM (`customer.deleted` e `customer.unlinked`).
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export const SYNC_HEADER_ORIGIN = "X-Sync-Origin";
export const SYNC_HEADER_DELIVERY = "X-Sync-Delivery";
export const SYNC_HEADER_TIMESTAMP = "X-Sync-Timestamp";
export const SYNC_HEADER_SIGNATURE = "X-Sync-Signature";
export const SYNC_REPLAY_WINDOW_SEC = 300;

export type SyncOrigin = "crm" | "newlauncher";

export type NewLauncherCustomerStatus = "ACTIVE" | "SUSPENDED" | "ARCHIVED";

export type NewLauncherStageSlug =
  | "cancelado"
  | "vencido"
  | "vence-hoje-3-dias"
  | "vence-4-7-dias"
  | "vence-8-15-dias"
  | "ativo-16-mais-dias";

export type NewLauncherOutboundEvent =
  | "lead.created"
  | "lead.updated"
  | "lead.paid"
  | "lead.cancelled";

export interface SyncHashInput {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  status?: string | null;
  tv_username?: string | null;
  tv_password?: string | null;
  monthly_price_brl?: number | string | null;
  next_due_date?: string | null;
  notes?: string | null;
}

export interface CrmLeadSyncPayload {
  crm_lead_id: string;
  crm_contact_id: string | null;
  newlauncher_customer_id: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  status: NewLauncherCustomerStatus;
  tv_username: string | null;
  tv_password: string | null;
  monthly_price_brl: number | null;
  next_due_date: string | null;
  billing_due_day?: number | null;
  notes: string | null;
  stage_slug: string | null;
  tags: string[];
  sync_hash: string;
  lock_devices?: boolean;
  options: {
    lock_tv_on_cancel: boolean;
  };
}

/** Remove tudo que não for dígito. Nulo/vazio → "". */
export function normalizePhoneDigits(raw: string | null | undefined): string {
  if (!raw) return "";
  return String(raw).replace(/\D/g, "");
}

/** Extrai data calendário `YYYY-MM-DD` de string ISO/date. Inválido → "". */
export function normalizeDateYmd(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (match?.[1]) return match[1];
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 10);
}

function normalizePriceTwoDecimals(raw: number | string | null | undefined): string {
  if (raw === null || raw === undefined || raw === "") return "";
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(",", "."));
  if (!Number.isFinite(n)) return "";
  return n.toFixed(2);
}

/**
 * Hash SHA-256 hex determinístico para trava anti-loop bidirecional.
 *
 * Formato exato do contrato v1:
 * [name, normalizePhoneDigits(phone), email, status, tv_username, tv_password,
 *  monthly_price_brl_rounded_2, next_due_date_ymd, notes].join("|")
 */
export function computeSyncHash(input: SyncHashInput): string {
  const parts = [
    (input.name ?? "").trim(),
    normalizePhoneDigits(input.phone),
    (input.email ?? "").trim().toLowerCase(),
    (input.status ?? "").trim().toUpperCase(),
    (input.tv_username ?? "").trim(),
    input.tv_password ?? "",
    normalizePriceTwoDecimals(input.monthly_price_brl),
    normalizeDateYmd(input.next_due_date),
    (input.notes ?? "").trim(),
  ];
  return createHash("sha256").update(parts.join("|"), "utf8").digest("hex");
}

/** Gera assinatura `t=<ts>,v1=<hex>` usando HMAC-SHA256 sobre `<ts>.<delivery>.<rawBody>`. */
export function signSyncPayload(
  secret: string,
  timestamp: number | string,
  deliveryId: string,
  rawBody: string,
): string {
  const ts = String(timestamp);
  const signedContent = `${ts}.${deliveryId}.${rawBody}`;
  const mac = createHmac("sha256", secret).update(signedContent, "utf8").digest("hex");
  return `t=${ts},v1=${mac}`;
}

type HeadersLike = Headers | Record<string, string | null | undefined>;

function readHeader(headers: HeadersLike, name: string): string | null {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name);
  }
  const lowered = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, string | null | undefined>)) {
    if (k.toLowerCase() === lowered) {
      return v ?? null;
    }
  }
  return null;
}

export type VerifySyncSignatureResult =
  | { ok: true; deliveryId: string; timestamp: number }
  | {
      ok: false;
      reason:
        | "missing_secret"
        | "missing_headers"
        | "invalid_signature_format"
        | "timestamp_mismatch"
        | "timestamp_out_of_window"
        | "signature_mismatch";
    };

/**
 * Valida cabeçalhos HMAC-SHA256 e janela anti-replay (<= 300s) em tempo constante.
 */
export function verifySyncSignature(
  secret: string,
  headers: HeadersLike,
  rawBody: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): VerifySyncSignatureResult {
  if (!secret || !secret.trim()) {
    return { ok: false, reason: "missing_secret" };
  }

  const signatureHeader = readHeader(headers, SYNC_HEADER_SIGNATURE)?.trim() ?? "";
  const deliveryId = readHeader(headers, SYNC_HEADER_DELIVERY)?.trim() ?? "";
  const timestampHeader = readHeader(headers, SYNC_HEADER_TIMESTAMP)?.trim() ?? "";

  if (!signatureHeader || !deliveryId) {
    return { ok: false, reason: "missing_headers" };
  }

  const parts = signatureHeader.split(",").map((p) => p.trim());
  let tPart: string | null = null;
  let v1Part: string | null = null;
  for (const part of parts) {
    if (part.startsWith("t=")) tPart = part.slice(2).trim();
    else if (part.startsWith("v1=")) v1Part = part.slice(3).trim();
  }

  if (!tPart || !v1Part || !/^\d+$/.test(tPart) || !/^[0-9a-f]{64}$/i.test(v1Part)) {
    return { ok: false, reason: "invalid_signature_format" };
  }

  if (timestampHeader && timestampHeader !== tPart) {
    return { ok: false, reason: "timestamp_mismatch" };
  }

  const ts = Number(tPart);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > SYNC_REPLAY_WINDOW_SEC) {
    return { ok: false, reason: "timestamp_out_of_window" };
  }

  const expectedMac = createHmac("sha256", secret)
    .update(`${tPart}.${deliveryId}.${rawBody}`, "utf8")
    .digest("hex");

  const expectedBuf = Buffer.from(expectedMac, "hex");
  const receivedBuf = Buffer.from(v1Part.toLowerCase(), "hex");
  if (expectedBuf.length !== receivedBuf.length || !timingSafeEqual(expectedBuf, receivedBuf)) {
    return { ok: false, reason: "signature_mismatch" };
  }

  return { ok: true, deliveryId, timestamp: ts };
}

/**
 * Calcula a diferença em dias inteiros (UTC) entre `dueYmd` e `refDate`.
 */
export function daysRemainingUntilDue(
  nextDueDateIso: string | null | undefined,
  refDate: Date = new Date(),
): number | null {
  const ymd = normalizeDateYmd(nextDueDateIso);
  if (!ymd) return null;
  const [yearStr, monthStr, dayStr] = ymd.split("-");
  const dueUtc = Date.UTC(Number(yearStr), Number(monthStr) - 1, Number(dayStr));
  const refUtc = Date.UTC(refDate.getUTCFullYear(), refDate.getUTCMonth(), refDate.getUTCDate());
  return Math.floor((dueUtc - refUtc) / 86_400_000);
}

/**
 * Mapeia status + data de vencimento para o slug canônico da etapa no funil de assinaturas.
 */
export function stageSlugPorVencimento(
  status: string | null | undefined,
  nextDueDateIso: string | null | undefined,
  refDate: Date = new Date(),
): NewLauncherStageSlug | null {
  const normalizedStatus = (status ?? "").trim().toUpperCase();
  if (normalizedStatus === "SUSPENDED" || normalizedStatus === "ARCHIVED") {
    return "cancelado";
  }
  const daysRemaining = daysRemainingUntilDue(nextDueDateIso, refDate);
  if (daysRemaining === null) return null;
  if (daysRemaining < 0) return "vencido";
  if (daysRemaining <= 3) return "vence-hoje-3-dias";
  if (daysRemaining <= 7) return "vence-4-7-dias";
  if (daysRemaining <= 15) return "vence-8-15-dias";
  return "ativo-16-mais-dias";
}

// ---------------------------------------------------------------------------
// Schemas Zod
// ---------------------------------------------------------------------------

export const newLauncherConfigPatchSchema = z
  .object({
    expected_updated_at: z.string().min(1).max(64).nullable().optional(),
    enabled: z.boolean().optional(),
    base_url: z
      .string()
      .trim()
      .max(500)
      .nullable()
      .optional()
      .refine(
        (v) => v === undefined || v === null || v === "" || /^https?:\/\/\S+$/i.test(v),
        "Informe uma URL válida iniciando com http:// ou https://",
      ),
    tenant_slug: z
      .string()
      .trim()
      .max(120)
      .nullable()
      .optional()
      .refine(
        (v) => v === undefined || v === null || v === "" || /^[a-z0-9][a-z0-9_-]*$/i.test(v),
        "Slug do tenant deve conter apenas letras, números, hífen ou sublinhado",
      ),
    pipeline_id: z.string().uuid().nullable().optional(),
    sync_inbound: z.boolean().optional(),
    sync_outbound: z.boolean().optional(),
    auto_move_stage: z.boolean().optional(),
    complete_tasks_on_paid: z.boolean().optional(),
    lock_tv_on_cancel: z.boolean().optional(),
    shared_secret: z.string().trim().min(16).max(256).optional(),
    generate_secret: z.boolean().optional(),
    regenerate_token: z.boolean().optional(),
  })
  .strict();

export type NewLauncherConfigPatchInput = z.infer<typeof newLauncherConfigPatchSchema>;

export const newLauncherCustomerSchema = z.object({
  id: z.string().trim().min(1).max(160),
  name: z.string().trim().min(1).max(240),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().max(240).nullable().optional(),
  status: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .pipe(z.enum(["ACTIVE", "SUSPENDED", "ARCHIVED"]))
    .default("ACTIVE"),
  tv_username: z.string().trim().max(160).nullable().optional(),
  tv_password: z.string().max(160).nullable().optional(),
  monthly_price_brl: z
    .union([z.number(), z.string()])
    .nullable()
    .optional()
    .transform((v) => {
      if (v === null || v === undefined || v === "") return null;
      const num = typeof v === "number" ? v : Number(String(v).replace(",", "."));
      return Number.isFinite(num) ? Number(num.toFixed(2)) : null;
    }),
  next_due_date: z.string().trim().max(64).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  crm_lead_id: z.string().uuid().nullable().optional(),
  crm_contact_id: z.string().uuid().nullable().optional(),
  quick_code: z.string().trim().max(64).nullable().optional(),
  quick_install_code: z.string().trim().max(64).nullable().optional(),
  pix_cent_code: z.union([z.string().trim().max(32), z.number()]).nullable().optional(),
  devices_count: z.number().int().min(0).max(500).nullable().optional(),
  devices: z
    .array(
      z
        .object({
          id: z.string().optional(),
          launcher_locked: z.boolean().optional(),
        })
        .passthrough(),
    )
    .optional(),
  locked: z.boolean().nullable().optional(),
  sos: z.boolean().nullable().optional(),
});

export type NewLauncherCustomerPayload = z.infer<typeof newLauncherCustomerSchema>;

const customerRefSchema = z.object({
  id: z.string().trim().min(1).max(160),
  name: z.string().trim().max(240).nullable().optional(),
  tv_username: z.string().trim().max(160).nullable().optional(),
  crm_lead_id: z.string().uuid().nullable().optional(),
  crm_contact_id: z.string().uuid().nullable().optional(),
  devices_count: z.number().int().min(0).max(500).nullable().optional(),
});

const pingEventSchema = z.object({
  event: z.literal("sync.ping"),
  timestamp: z.union([z.string(), z.number()]).optional(),
});

const paymentMetaSchema = z
  .object({
    amount_brl: z.number().nullable().optional(),
    paid_at: z.string().nullable().optional(),
    method: z.string().max(64).nullable().optional(),
    source: z.string().max(64).nullable().optional(),
    reference: z.string().max(160).nullable().optional(),
  })
  .optional();

const customerCreatedEventSchema = z.object({
  event: z.literal("customer.created"),
  customer: newLauncherCustomerSchema,
  payment: paymentMetaSchema,
});

const customerUpdatedEventSchema = z.object({
  event: z.literal("customer.updated"),
  customer: newLauncherCustomerSchema,
  payment: paymentMetaSchema,
});

const customerPaidEventSchema = z.object({
  event: z.literal("customer.paid"),
  customer: newLauncherCustomerSchema,
  payment: paymentMetaSchema,
});

const customerDeletedEventSchema = z.object({
  event: z.literal("customer.deleted"),
  customer: customerRefSchema.optional(),
  customer_id: z.string().trim().min(1).max(160).optional(),
  crm_lead_id: z.string().uuid().nullable().optional(),
  tv_username: z.string().trim().max(160).nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
});

const customerUnlinkedEventSchema = z.object({
  event: z.literal("customer.unlinked"),
  customer: customerRefSchema.optional(),
  customer_id: z.string().trim().min(1).max(160).optional(),
  crm_lead_id: z.string().uuid().nullable().optional(),
  tv_username: z.string().trim().max(160).nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
});

const deviceStatusChangedEventSchema = z.object({
  event: z.literal("device.status_changed"),
  customer: customerRefSchema.optional(),
  customer_id: z.string().trim().min(1).max(160).optional(),
  crm_lead_id: z.string().uuid().nullable().optional(),
  tv_username: z.string().trim().max(160).nullable().optional(),
  device_id: z.string().trim().max(160).nullable().optional(),
  device_label: z.string().trim().max(160).nullable().optional(),
  locked: z.boolean().optional(),
  sos: z.boolean().optional(),
  devices_count: z.number().int().min(0).max(500).nullable().optional(),
  reason: z.string().trim().max(500).nullable().optional(),
  device_event: z
    .object({
      device_id: z.string().trim().max(160).nullable().optional(),
      locked: z.boolean().optional(),
      lock_message: z.string().trim().max(500).nullable().optional(),
      sos: z.boolean().optional(),
      reason: z.string().trim().max(500).nullable().optional(),
    })
    .optional(),
});

const batchEventSchema = z.object({
  event: z.literal("sync.batch"),
  customers: z.array(newLauncherCustomerSchema).max(200),
});

export const newLauncherWebhookEventSchema = z.discriminatedUnion("event", [
  pingEventSchema,
  customerCreatedEventSchema,
  customerUpdatedEventSchema,
  customerPaidEventSchema,
  customerDeletedEventSchema,
  customerUnlinkedEventSchema,
  deviceStatusChangedEventSchema,
  batchEventSchema,
]);

export type NewLauncherWebhookEvent = z.infer<typeof newLauncherWebhookEventSchema>;

export const newLauncherSyncPushSchema = z
  .object({
    mode: z.enum(["only_linked", "all"]).optional(),
    only_linked: z.boolean().optional(),
  })
  .optional()
  .default({});
