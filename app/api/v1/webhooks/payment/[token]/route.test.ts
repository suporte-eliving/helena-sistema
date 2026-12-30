// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  processPaymentGatewayWebhook: vi.fn(),
}));

vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  checkRateLimit: h.checkRateLimit,
}));
vi.mock("@/lib/financeiro/payment-webhooks", () => ({
  processPaymentGatewayWebhook: h.processPaymentGatewayWebhook,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({}),
}));

import { POST } from "@/app/api/v1/webhooks/payment/[token]/route";

const TOKEN = "ps_valid_token_1234567890";

beforeEach(() => {
  h.checkRateLimit.mockReset().mockResolvedValue({ allowed: true, count: 1, limit: 60 });
  h.processPaymentGatewayWebhook.mockReset().mockResolvedValue({
    status: 200,
    body: { ok: true, financialEntryId: "entry-1", leadId: null, welcomeSent: false },
  });
});

describe("POST /api/v1/webhooks/payment/[token] — rate limit, body limit e status codes", () => {
  it("retorna 429 com Retry-After quando o rate limit é excedido", async () => {
    h.checkRateLimit.mockResolvedValueOnce({ allowed: false, count: 61, limit: 60 });

    const req = new NextRequest(`http://localhost/api/v1/webhooks/payment/${TOKEN}`, {
      method: "POST",
      body: JSON.stringify({ id: "c1", status: "PAID", amount: { value: 1000 } }),
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req, { params: Promise.resolve({ token: TOKEN }) });

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(h.processPaymentGatewayWebhook).not.toHaveBeenCalled();
  });

  it("retorna 413 quando content-length excede 256 KB", async () => {
    const req = new NextRequest(`http://localhost/api/v1/webhooks/payment/${TOKEN}`, {
      method: "POST",
      body: JSON.stringify({ ok: true }),
      headers: {
        "content-type": "application/json",
        "content-length": String(300 * 1024),
      },
    });
    const res = await POST(req, { params: Promise.resolve({ token: TOKEN }) });

    expect(res.status).toBe(413);
    expect(h.processPaymentGatewayWebhook).not.toHaveBeenCalled();
  });

  it("retorna 413 quando o corpo real UTF-8 excede 256 KB mesmo sem content-length", async () => {
    const oversized = JSON.stringify({ data: "x".repeat(270 * 1024) });
    const req = new NextRequest(`http://localhost/api/v1/webhooks/payment/${TOKEN}`, {
      method: "POST",
      body: oversized,
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req, { params: Promise.resolve({ token: TOKEN }) });

    expect(res.status).toBe(413);
    expect(h.processPaymentGatewayWebhook).not.toHaveBeenCalled();
  });

  it("traduz status 403 (organização suspensa/inativa) para erro org_suspended 403", async () => {
    h.processPaymentGatewayWebhook.mockResolvedValueOnce({
      status: 403,
      body: { ok: false, ignored: true, reason: "organization_inactive" },
    });

    const req = new NextRequest(`http://localhost/api/v1/webhooks/payment/${TOKEN}`, {
      method: "POST",
      body: JSON.stringify({ id: "c1", status: "PAID", amount: { value: 1000 } }),
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req, { params: Promise.resolve({ token: TOKEN }) });
    const json = (await res.json()) as { error?: { code?: string } };

    expect(res.status).toBe(403);
    expect(json.error?.code).toBe("org_suspended");
  });

  it("controle positivo: dentro do limite de taxa e tamanho encaminha ao processador e retorna 200", async () => {
    const req = new NextRequest(`http://localhost/api/v1/webhooks/payment/${TOKEN}`, {
      method: "POST",
      body: JSON.stringify({ id: "c1", status: "PAID", amount: { value: 1000 } }),
      headers: { "content-type": "application/json" },
    });
    const res = await POST(req, { params: Promise.resolve({ token: TOKEN }) });

    expect(res.status).toBe(200);
    expect(h.checkRateLimit).toHaveBeenCalledWith(`webhook_payment:${TOKEN}`, 60, 60);
    expect(h.processPaymentGatewayWebhook).toHaveBeenCalledTimes(1);
  });
});

it.each([409, 503])("preserva HTTP %i sem sucesso quando falta confirmação financeira", async (status) => {
  h.processPaymentGatewayWebhook.mockResolvedValueOnce({
    status, body: { ok: false, reason: "payment_not_confirmed" },
  });
  const req = new NextRequest("http://localhost/api/v1/webhooks/payment/" + TOKEN, {
    method: "POST", body: "{}", headers: { "content-type": "application/json" },
  });
  const res = await POST(req, { params: Promise.resolve({ token: TOKEN }) });
  expect(res.status).toBe(status);
  expect((await res.json()).error).toBeDefined();
  expect(h.processPaymentGatewayWebhook).toHaveBeenCalledTimes(1);
});
