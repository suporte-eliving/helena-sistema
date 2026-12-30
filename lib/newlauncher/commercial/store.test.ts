// @vitest-environment node
import type { Pool } from "pg";
import { expect, it, vi } from "vitest";

import { Conflict, connectionSchema } from "./contract";
import { queueDecision } from "./store";

// Apenas dublês em memória. Nenhum cliente, conta, dispositivo ou banco real.
const c = connectionSchema.parse({
  organization: "10000000-0000-4000-8000-000000000001",
  pipeline: "20000000-0000-4000-8000-000000000001",
  contact: "30000000-0000-4000-8000-000000000001",
  slug: "new-launcher",
  reseller: "revenda-sintetica",
  token: "nl2_" + "a".repeat(64),
  secret: "s".repeat(32),
  inbound: true,
  outbound: true,
  origin: "http://127.0.0.1:8123",
});
const order = "pedido-sintetico";
const terms = {
  version: "v2",
  company_id: c.organization,
  reseller_id: c.reseller,
  order_id: order,
  amount_cents: 1234,
  currency: "BRL",
  billing_origin: "HELENA",
  product: "CREDITS",
  quantity: 3,
};

function bancada(
  opts: {
    amount?: string;
    currency?: string;
    company?: string;
    reversal?: "full" | "partial";
    paid?: boolean;
  } = {},
) {
  const write = vi.fn();
  const release = vi.fn();
  const query = vi.fn(async (sql: string, values: unknown[] = []) => {
    if (["BEGIN", "ROLLBACK", "COMMIT"].includes(sql)) return;
    if (sql.includes("from public.organizations")) {
      expect(values).toEqual([c.organization, c.pipeline, c.contact]);
      return { rowCount: 1 };
    }
    if (sql.includes("select * from newlauncher_sales.orders")) {
      expect(values).toEqual([c.organization, c.reseller, order]);
      return {
        rows: [{
          order_id: order,
          contact_id: c.contact,
          pipeline_id: c.pipeline,
          lead_id: "lead-sintetico",
          gateway_provider: "local",
          external_charge_id: "cobranca-sintetica",
          terms: { ...terms, company_id: opts.company ?? terms.company_id },
          state: "PENDING",
        }],
      };
    }
    if (sql.includes("from public.payment_webhook_receipts")) {
      expect(values.slice(0, 7)).toEqual([
        c.organization, "lead-sintetico", c.contact, c.pipeline, "local", "cobranca-sintetica", 1234,
      ]);
      return {
        rows: opts.paid === false ? [] : [{
          payment: "pagamento-sintetico",
          entry: "baixa-sintetica",
          lead_currency: opts.currency ?? "BRL",
          lead_amount: opts.amount ?? "1234",
        }],
      };
    }
    if (sql.includes("from public.financial_entries")) {
      const rows = opts.reversal ? [{ id: "estorno", full: opts.reversal === "full" }] : [];
      return { rows, rowCount: rows.length };
    }
    if (sql.includes("update newlauncher_sales.orders")) return write(values);
    if (sql.includes("insert into newlauncher_sales.history")) return;
    throw new Error("Operação inesperada na bancada");
  });
  const pool = { connect: async () => ({ query, release }) } as unknown as Pool;
  return { pool, write, query, release };
}

it.each([
  { amount: "1200" },
  { currency: "USD" },
  { company: "outra-empresa" },
  { paid: false },
  { reversal: "full" },
] as const)("bloqueia confirmação comercial divergente %j", async (opts) => {
  const b = bancada(opts);
  await expect(queueDecision(b.pool, c, order, "payment.confirmed")).rejects.toThrow(Conflict);
  expect(b.write).not.toHaveBeenCalled();
  expect(b.query).toHaveBeenLastCalledWith("ROLLBACK");
  expect(b.release).toHaveBeenCalledOnce();
});

it("enfileira uma confirmação v2 com a baixa sintética da mesma empresa", async () => {
  const b = bancada();
  await queueDecision(b.pool, c, order, "payment.confirmed");
  expect(b.write).toHaveBeenCalledOnce();
  const values = b.write.mock.calls[0]![0];
  expect(values.slice(0, 3)).toEqual([c.organization, c.reseller, order]);
  expect(JSON.parse(values[5])).toEqual({
    ...terms,
    event: "payment.confirmed",
    transaction_id: "local:cobranca-sintetica",
    ledger_entry_id: "baixa-sintetica",
    financial_status: "SETTLED",
    reconciled: true,
  });
  expect(b.query).toHaveBeenLastCalledWith("COMMIT");
});

it("aceita estorno integral após edição do lead e retém o parcial", async () => {
  const integral = bancada({ amount: "1200", reversal: "full" });
  await queueDecision(integral.pool, c, order, "payment.refunded");
  expect(integral.write.mock.calls[0]![0][4]).toBe("payment.refunded");
  const parcial = bancada({ reversal: "partial" });
  await expect(queueDecision(parcial.pool, c, order, "payment.refunded")).rejects.toThrow(Conflict);
  expect(parcial.write).not.toHaveBeenCalled();
});
