// @vitest-environment node
import { createHmac } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  decrypt: vi.fn(),
  audit: vi.fn(async () => undefined),
  moedaDaOrganizacao: vi.fn(async () => "BRL"),
  encerraDemanda: vi.fn(async () => undefined),
  sendMessageHandler: vi.fn(async () => undefined),
}));

vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: h.decrypt,
}));
vi.mock("@/lib/audit", () => ({
  audit: h.audit,
}));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({
  moedaDaOrganizacao: h.moedaDaOrganizacao,
}));
vi.mock("@/lib/leads/encerramento", () => ({
  encerraDemanda: h.encerraDemanda,
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: h.sendMessageHandler,
}));

import { processPaymentGatewayWebhook } from "@/lib/financeiro/payment-webhooks";
import { logger } from "@/lib/logger";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const ENDPOINT_ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "44444444-4444-4444-8444-444444444444";
const RECEIPT_ID = "55555555-5555-4555-8555-555555555555";
const SEGREDO = "segredo-super-forte-webhook-pagamento";

interface FakeDbOpts {
  secretEncrypted?: string | null;
  orgStatus?: string | null;
  orgError?: { message: string } | null;
  isActive?: boolean;
}

function makeFakeAdmin(opts: FakeDbOpts = {}) {
  const insertedTables: string[] = [];
  const endpoint = {
    id: ENDPOINT_ID,
    organization_id: ORG_ID,
    name: "PagSeguro Principal",
    gateway_provider: "pagseguro",
    secret_encrypted: opts.secretEncrypted !== undefined ? opts.secretEncrypted : "\\xc30d0407",
    account_id: ACCOUNT_ID,
    account_plan_id: null,
    pipeline_id: null,
    won_stage_id: null,
    send_welcome_whatsapp: false,
    welcome_template: "",
    is_active: opts.isActive ?? true,
    events_processed: 0,
  };

  function chain(table: string, mode: "select" | "insert" | "update" | "delete" = "select"): unknown {
    let result: { data: unknown; error: { message: string; code?: string } | null } = {
      data: null,
      error: null,
    };

    if (mode === "select") {
      if (table === "payment_webhook_endpoints") {
        result = { data: endpoint, error: null };
      } else if (table === "organizations") {
        result = opts.orgError
          ? { data: null, error: opts.orgError }
          : { data: opts.orgStatus === null ? null : { status: opts.orgStatus ?? "active" }, error: null };
      } else if (table === "payment_webhook_receipts") {
        result = { data: null, error: null };
      } else if (table === "financial_accounts") {
        result = { data: { id: ACCOUNT_ID, currency: "BRL", is_active: true }, error: null };
      }
    } else if (mode === "insert") {
      if (table === "payment_webhook_receipts") {
        result = { data: { id: RECEIPT_ID }, error: null };
      } else if (table === "financial_entries") {
        result = { data: { id: ENTRY_ID }, error: null };
      }
    }

    const proxy: unknown = new Proxy(() => undefined, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (v: unknown) => unknown) => resolve(result);
        if (prop === "insert") {
          return () => {
            insertedTables.push(table);
            return chain(table, "insert");
          };
        }
        if (prop === "update") return () => chain(table, "update");
        if (prop === "delete") return () => chain(table, "delete");
        return () => proxy;
      },
    });
    return proxy;
  }

  return {
    insertedTables,
    admin: {
      from: (table: string) => chain(table),
    } as unknown as SupabaseClient,
  };
}

const PAID_PAYLOAD = {
  id: "chg_001",
  status: "PAID",
  amount: { value: 9900 },
  description: "Assinatura mensal",
};
const RAW_BODY = JSON.stringify(PAID_PAYLOAD);
const sign = (secret: string) => createHmac("sha256", secret).update(RAW_BODY, "utf8").digest("hex");

beforeEach(() => {
  h.decrypt.mockReset();
  h.audit.mockClear();
  vi.spyOn(logger, "error").mockImplementation(() => undefined);
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
});

describe("processPaymentGatewayWebhook — fail-closed na descriptografia e org operante", () => {
  it("recusa com 401 + audit quando secret_encrypted existe e decryptWebhookSecret retorna null (NUNCA pula HMAC)", async () => {
    h.decrypt.mockResolvedValueOnce(null);
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: "\\xc30d0407" });

    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken: "ps_token_12345678",
      rawBody: RAW_BODY,
      parsedBody: PAID_PAYLOAD,
      headers: new Headers({ "x-pagbank-signature": sign(SEGREDO) }),
      requestId: "req-1",
    });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, reason: "secret_decrypt_failed" });
    expect(insertedTables).toEqual([]);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "webhook.inbound_invalid_signature",
        organizationId: ORG_ID,
        resourceType: "payment_webhook_endpoints",
        resourceId: ENDPOINT_ID,
        metadata: expect.objectContaining({ reason: "secret_decrypt_failed" }),
      }),
    );
    expect(logger.error).toHaveBeenCalled();
  });

  it("recusa com 401 + audit quando decryptWebhookSecret retorna string vazia", async () => {
    h.decrypt.mockResolvedValueOnce("");
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: "\\xc30d0407" });

    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken: "ps_token_12345678",
      rawBody: RAW_BODY,
      parsedBody: PAID_PAYLOAD,
      headers: new Headers(),
      requestId: "req-empty-secret",
    });

    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("secret_decrypt_failed");
    expect(insertedTables).toEqual([]);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("recusa com 401 + audit quando assinatura HMAC não confere", async () => {
    h.decrypt.mockResolvedValueOnce(SEGREDO);
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: "\\xc30d0407" });

    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken: "ps_token_12345678",
      rawBody: RAW_BODY,
      parsedBody: PAID_PAYLOAD,
      headers: new Headers({ "x-pagbank-signature": sign("outro-segredo") }),
      requestId: "req-bad-sig",
    });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, reason: "invalid_signature" });
    expect(insertedTables).toEqual([]);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "webhook.inbound_invalid_signature",
        metadata: expect.objectContaining({ reason: "invalid_signature" }),
      }),
    );
  });

  it.each(["suspended", "redacted", "archived", null] as const)(
    "bloqueia com 403 quando a organização não é operante (status=%s)",
    async (orgStatus) => {
      h.decrypt.mockResolvedValueOnce(SEGREDO);
      const { admin, insertedTables } = makeFakeAdmin({
        secretEncrypted: "\\xc30d0407",
        orgStatus,
      });

      const res = await processPaymentGatewayWebhook({
        admin,
        pathToken: "ps_token_12345678",
        rawBody: RAW_BODY,
        parsedBody: PAID_PAYLOAD,
        headers: new Headers({ "x-pagbank-signature": sign(SEGREDO) }),
        requestId: `req-org-${String(orgStatus)}`,
      });

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ ok: false, ignored: true, reason: "organization_inactive" });
      expect(insertedTables).toEqual([]);
    },
  );

  it("controle positivo: assinatura válida + organização active liquida entrada financeira", async () => {
    h.decrypt.mockResolvedValueOnce(SEGREDO);
    const { admin, insertedTables } = makeFakeAdmin({
      secretEncrypted: "\\xc30d0407",
      orgStatus: "active",
    });

    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken: "ps_token_12345678",
      rawBody: RAW_BODY,
      parsedBody: PAID_PAYLOAD,
      headers: new Headers({ "x-pagbank-signature": sign(SEGREDO) }),
      requestId: "req-ok",
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, financialEntryId: ENTRY_ID });
    expect(insertedTables).toContain("payment_webhook_receipts");
    expect(insertedTables).toContain("financial_entries");
  });
});
