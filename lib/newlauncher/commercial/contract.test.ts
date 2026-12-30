import { describe, it, expect } from "vitest";
import {
  connectionSchema,
  localPilotDatabase,
  message,
  notification,
  response,
  termsSchema,
  validateReceipt,
} from "./contract";

const terms = termsSchema.parse({
  version: "v2",
  company_id: "empresa-teste",
  reseller_id: "revenda-piloto",
  order_id: "pedido-a",
  amount_cents: 1234,
  currency: "BRL",
  billing_origin: "HELENA",
  product: "CREDITS",
  quantity: 3,
});
const refs = { transaction_id: "tx-a", ledger_entry_id: "baixa-a" };
const proof = {
  ...refs,
  receipt_id: "recibo-a",
  delivered_at: "2026-12-30T12:04:00.000Z",
  credit_transaction_id: "movimento-a",
  quantity: 3,
};
const notice = { ...terms, event: "fulfillment.delivered", event_id: "evento-a", receipt: proof };

describe("NewLauncher • canal comercial isolado", () => {
  it("só aceita o banco local e a origem de teste", () => {
    expect(localPilotDatabase("postgresql://127.0.0.1:5439/piloto")).toBe(true);
    expect(localPilotDatabase("postgresql://exemplo.invalid:5432/erp")).toBe(false);
    expect(localPilotDatabase("postgresql://127.0.0.1:5432/piloto?host=externo.invalid")).toBe(
      false,
    );
    expect(connectionSchema.shape.origin.safeParse("http://127.0.0.1:8123").success).toBe(true);
    expect(
      connectionSchema.shape.origin.safeParse("http://127.0.0.1:8123@externo.invalid").success,
    ).toBe(false);
  });
  it.each([
    { amount_cents: -1 },
    { amount_cents: 1.1 },
    { quantity: 0 },
    { tv_password: null },
    { customer_id: "tv" },
    { currency: "USD" },
    { product: "TV" },
  ])("recusa termos incompatíveis %j", (patch) => {
    expect(termsSchema.safeParse({ ...terms, ...patch }).success).toBe(false);
  });
  it("separa a confirmação do pedido e do estorno", () => {
    expect(() => message(terms, "payment.confirmed")).toThrow();
    expect(message(terms, "payment.confirmed", refs)).toEqual({
      ...terms,
      event: "payment.confirmed",
      ...refs,
      financial_status: "SETTLED",
      reconciled: true,
    });
    expect(message(terms, "payment.refunded", refs)).toEqual({
      ...terms,
      event: "payment.refunded",
      ...refs,
    });
    expect(message(terms, "payment.pending")).not.toHaveProperty("reconciled");
  });
  it("exige recibo e os termos da compra mesmo com sucesso HTTP", () => {
    const data = { ...terms, state: "DELIVERED", receipt: proof };
    expect(response({ success: true, data }, terms, "payment.confirmed").receipt).toEqual(
      notification(notice).receipt,
    );
    for (const patch of [
      { receipt: null },
      { state: "PENDING" },
      { order_id: "outro" },
      { reseller_id: "outro" },
      { amount_cents: 1 },
    ])
      expect(() =>
        response({ success: true, data: { ...data, ...patch } }, terms, "payment.confirmed"),
      ).toThrow();
    for (const patch of [
      { quantity: 33 },
      { ledger_entry_id: "outra" },
      { transaction_id: "outra" },
    ])
      expect(() => validateReceipt(terms, refs, { ...proof, ...patch })).toThrow();
  });
  it("não aceita recibo de créditos como licença nem prazo em licença vitalícia", () => {
    const base = { ...terms, quantity: undefined };
    Reflect.deleteProperty(base, "quantity");
    const license = termsSchema.parse({
      ...base,
      product: "LICENSE",
      plan_type: "LIFETIME",
      device_id: "tv-1",
    });
    expect(() => validateReceipt(license, refs, proof)).toThrow();
    const receipt = {
      ...refs,
      receipt_id: "r",
      delivered_at: proof.delivered_at,
      license_id: "l",
      expires_at: null,
    };
    expect(validateReceipt(license, refs, receipt)).toEqual(receipt);
    expect(() =>
      validateReceipt(license, refs, { ...receipt, expires_at: proof.delivered_at }),
    ).toThrow();
  });
});
