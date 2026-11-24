import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  metaSessionByWebhookToken: vi.fn(),
  appDaMeta: vi.fn(),
  ingestMetaInbound: vi.fn(),
}));

vi.mock("@/lib/channels/meta/session", () => ({
  metaSessionByWebhookToken: mocks.metaSessionByWebhookToken,
}));

vi.mock("@/lib/channels/meta/app", () => ({
  appDaMeta: mocks.appDaMeta,
}));

vi.mock("@/lib/channels/meta/ingest", () => ({
  ingestMetaInbound: mocks.ingestMetaInbound,
  ingestMetaEcho: vi.fn(async () => ({ status: "ingested" })),
  ingestMetaAppContactSync: vi.fn(async () => ({ status: "ingested" })),
  ingestMetaReaction: vi.fn(async () => ({ status: "ingested" })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({}),
}));

import { GET, POST } from "./route";

const CTX = { params: Promise.resolve({ token: "tok-sess-1" }) } as never;

describe("app/api/v1/webhooks/meta/[token]/route — validação estrita de assinatura e verify_token", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.metaSessionByWebhookToken.mockResolvedValue({
      id: "sess-1",
      organizationId: "org-1",
      wabaId: "waba-1",
    });
    mocks.appDaMeta.mockResolvedValue({
      appSecret: "app-secret-rota-teste",
      verifyToken: "verify-token-rota-teste",
    });
    mocks.ingestMetaInbound.mockResolvedValue({ status: "ingested" });
  });

  it("POST devolve 401 (e nunca 500 RangeError) para assinatura não-hex de 64 chars", async () => {
    const rawBody = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const req = {
      text: async () => rawBody,
      headers: new Headers({
        "x-hub-signature-256": `sha256=${"g".repeat(64)}`,
      }),
    } as never;

    const res = await POST(req, CTX);
    expect(res.status).toBe(401);
    const json = (await res.json()) as { error?: { message?: string } };
    expect(json.error?.message).toBe("invalid_signature");
  });

  it("POST devolve 200 com assinatura HMAC SHA-256 válida", async () => {
    const rawBody = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const sig = createHmac("sha256", "app-secret-rota-teste").update(rawBody, "utf8").digest("hex");
    const req = {
      text: async () => rawBody,
      headers: new Headers({ "x-hub-signature-256": `sha256=${sig}` }),
    } as never;

    const res = await POST(req, CTX);
    expect(res.status).toBe(200);
  });

  it("GET devolve 200 texto puro para verify_token válido e 403 para token divergente", async () => {
    const okReq = {
      nextUrl: {
        searchParams: new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.verify_token": "verify-token-rota-teste",
          "hub.challenge": "challenge-999",
        }),
      },
    } as never;
    const okRes = await GET(okReq, CTX);
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("challenge-999");

    const badReq = {
      nextUrl: {
        searchParams: new URLSearchParams({
          "hub.mode": "subscribe",
          "hub.verify_token": "verify-token-rota-testx",
          "hub.challenge": "challenge-999",
        }),
      },
    } as never;
    const badRes = await GET(badReq, CTX);
    expect(badRes.status).toBe(403);
  });
});
