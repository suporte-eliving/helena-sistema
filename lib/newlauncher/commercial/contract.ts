import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

export const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const integer = z.int().positive().max(2147483647);
const date = z.iso.datetime({ precision: 3 });
const license = z.enum(["MONTHLY", "ANNUAL", "LIFETIME"]);

const items = [
  { product: z.literal("CREDITS"), quantity: integer },
  { product: z.literal("LICENSE"), device_id: id, plan_type: license },
  { product: z.literal("LICENSE_RENEWAL"), license_id: id },
  { product: z.literal("RESELLER_PLAN"), plan_id: id, max_clients: integer, expires_at: date },
] as const;
const base = {
  version: z.literal("v2"),
  company_id: id,
  reseller_id: id,
  order_id: id,
  amount_cents: integer,
  currency: z.literal("BRL"),
  billing_origin: z.literal("HELENA"),
};
export const termsSchema = z.discriminatedUnion("product", [
  z.strictObject({ ...base, ...items[0] }),
  z.strictObject({ ...base, ...items[1] }),
  z.strictObject({ ...base, ...items[2] }),
  z.strictObject({ ...base, ...items[3] }),
]);
export type Terms = z.infer<typeof termsSchema>;

export const connectionSchema = z.strictObject({
  organization: z.uuid(),
  pipeline: z.uuid(),
  contact: z.uuid(),
  reseller: id,
  slug: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,119}$/i),
  token: z.string().regex(/^nl2_[a-f0-9]{64}$/),
  secret: z.string().min(32).max(256),
  inbound: z.boolean(),
  outbound: z.boolean(),
  // Origem provisionada pelo operador. O piloto só conversa com o servidor local.
  origin: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/)
    .refine((s) => Number(s.split(":").at(-1)) <= 65535),
});
export type Connection = z.infer<typeof connectionSchema>;

export function localPilotDatabase(connectionString?: string) {
  if (!connectionString) return false;
  try {
    const url = new URL(connectionString);
    return (
      ["postgres:", "postgresql:"].includes(url.protocol) &&
      url.hostname === "127.0.0.1" &&
      !url.search &&
      !url.hash &&
      Boolean(url.port)
    );
  } catch {
    return false;
  }
}

export function pilot(raw?: string): Connection | null {
  if (
    !raw ||
    !["test", "development"].includes(process.env.NODE_ENV ?? "") ||
    !localPilotDatabase(process.env.SUPABASE_DB_URL)
  )
    return null;
  try {
    return connectionSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export const references = z.strictObject({ transaction_id: id, ledger_entry_id: id });
export type References = z.infer<typeof references>;
export const events = z.enum([
  "order.created",
  "payment.pending",
  "payment.confirmed",
  "order.cancelled",
  "payment.refunded",
]);
export type Action = z.infer<typeof events>;

export function message(terms: Terms, event: Action, refs?: References) {
  const fixed = termsSchema.parse(terms);
  if (event === "payment.confirmed" || event === "payment.refunded") {
    return {
      ...fixed,
      event,
      ...references.parse(refs),
      ...(event === "payment.confirmed" ? { financial_status: "SETTLED", reconciled: true } : {}),
    };
  }
  return { ...fixed, event };
}

const proof = { receipt_id: id, ...references.shape, delivered_at: date };
const creditReceipt = z.strictObject({ ...proof, credit_transaction_id: id, quantity: integer });
const planReceipt = z.strictObject({ ...proof, plan_id: id, expires_at: date });
const licenseReceipt = z.strictObject({ ...proof, license_id: id, expires_at: date.nullable() });
const proofSchema = z.union([creditReceipt, planReceipt, licenseReceipt]);
export type Receipt = z.infer<typeof proofSchema>;

export class Conflict extends Error {}
export function check(ok: unknown): asserts ok {
  if (!ok) throw new Conflict("Divergência na operação comercial.");
}

export function validateReceipt(terms: Terms, refs: References, raw: unknown): Receipt {
  const receipt = proofSchema.parse(raw);
  check(
    receipt.transaction_id === refs.transaction_id &&
      receipt.ledger_entry_id === refs.ledger_entry_id,
  );
  switch (terms.product) {
    case "CREDITS":
      check("credit_transaction_id" in receipt && receipt.quantity === terms.quantity);
      break;
    case "RESELLER_PLAN":
      check(
        "plan_id" in receipt &&
          receipt.plan_id === terms.plan_id &&
          receipt.expires_at === terms.expires_at,
      );
      break;
    case "LICENSE_RENEWAL":
      check(
        "license_id" in receipt && receipt.license_id === terms.license_id && !!receipt.expires_at,
      );
      break;
    case "LICENSE":
      check(
        "license_id" in receipt &&
          (terms.plan_type === "LIFETIME" ? receipt.expires_at === null : !!receipt.expires_at),
      );
      break;
  }
  return receipt;
}

export function notification(raw: unknown) {
  const { event, event_id, receipt, ...terms } = z
    .looseObject({
      event: z.literal("fulfillment.delivered"),
      event_id: id,
      receipt: proofSchema,
    })
    .parse(raw);
  return { event, event_id, receipt, terms: termsSchema.parse(terms) };
}

export function response(raw: unknown, sent: Terms, action: Action) {
  const body = z
    .object({
      success: z.literal(true),
      data: z.looseObject({
        state: z.string(),
        receipt: proofSchema.nullish(),
      }),
    })
    .parse(raw);
  const { state, receipt, ...terms } = body.data;
  const expected = {
    "order.created": "CREATED",
    "payment.pending": "PENDING",
    "payment.confirmed": "DELIVERED",
    "order.cancelled": "CANCELLED",
    "payment.refunded": "REFUND_REVIEW",
  } as const;
  check(isDeepStrictEqual(termsSchema.parse(terms), sent) && state === expected[action]);
  if (action === "payment.confirmed") check(receipt);
  if (action !== "payment.confirmed" && action !== "payment.refunded") check(!receipt);
  return { state, receipt };
}
