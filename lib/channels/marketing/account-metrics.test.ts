import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseZernioFollowerStats, syncDailyMarketingAccountMetrics } from "./account-metrics";

const { resolveMarketingDestination } = vi.hoisted(() => ({ resolveMarketingDestination: vi.fn() }));
vi.mock("./store", () => ({ resolveMarketingDestination }));

const now = Date.parse("2026-11-12T21:30:00.000Z");
const grant = {
  id: "grant-a",
  organization_id: "org-a",
  connection_id: "connection-a",
  remote_destination_id: "account-a",
  brand_id: "brand-a",
};
const response = {
  stats: {
    "account-a": [
      { date: "2026-11-12T00:00:00.000Z", followers: 12 },
      { date: "2026-11-11", followers: 0 },
      { date: "2026-11-09", followers: 24 },
      { date: "2026-08-01", followers: 20 },
    ],
    "account-b": [{ date: "2026-11-12", followers: 999 }],
  },
};

function setup({ claimed = true, providerStatus = 200 } = {}) {
  const requests: Array<{ url: URL; method: string; body: Record<string, unknown> | unknown[] }> = [];
  const dbFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = JSON.parse(String(init?.body ?? "{}"));
    requests.push({ url, method, body });
    if (url.pathname.endsWith("marketing_destination_grants")) {
      if (method === "GET") return Response.json([grant]);
      if (body.metrics_sync_attempted_at) return Response.json(claimed ? [grant] : []);
      return new Response(null, { status: 204 });
    }
    if (method === "GET") {
      return Response.json([{
        id: "existing-day",
        brand_id: "brand-a",
        snapshot_date: "2026-11-12",
        followers: 10,
        followers_delta: 10,
      }]);
    }
    return new Response(null, { status: 204 });
  });
  const providerFetch = vi.fn(async () => Response.json(
    providerStatus === 200 ? response : { error: "private upstream data" },
    { status: providerStatus },
  ));
  vi.stubGlobal("fetch", providerFetch);
  const db = createClient("https://db.example", "test-service-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: dbFetch },
  });
  return { db, requests, providerFetch };
}

beforeEach(() => {
  resolveMarketingDestination.mockReset().mockResolvedValue({
    provider: "zernio",
    key: "test-provider-key",
    grantId: grant.id,
    destination: { id: grant.remote_destination_id, platform: "instagram" },
  });
  vi.stubEnv("ZERNIO_API_BASE_URL", "https://zernio.example/api/v1");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("série diária do Zernio", () => {
  it("mantém zero real, ordena datas e não calcula delta atravessando lacunas", () => {
    expect(parseZernioFollowerStats(response, "account-a", "2026-11-01", "2026-11-12")).toEqual([
      { date: "2026-11-09", followers: 24, delta: null },
      { date: "2026-11-11", followers: 0, delta: null },
      { date: "2026-11-12", followers: 12, delta: 12 },
    ]);
  });

  it("distingue série vazia de conta ausente e rejeita pontos contraditórios", () => {
    expect(parseZernioFollowerStats({ stats: { a: [] } }, "a", "2026-11-01", "2026-11-12")).toEqual([]);
    expect(() => parseZernioFollowerStats(response, "account-missing", "2026-11-01", "2026-11-12"))
      .toThrow("Invalid Zernio follower statistics response.");
    expect(() => parseZernioFollowerStats({
      stats: { a: [{ date: "2026-11-11", followers: 2 }, { date: "2026-11-11", followers: 3 }] },
    }, "a", "2026-11-01", "2026-11-12")).toThrow("Invalid Zernio follower statistics response.");
  });
});

describe("coleta diária de contas no worker", () => {
  it("revalida acesso, limita coleta e grava só o grant e a conta solicitados", async () => {
    const { db, requests, providerFetch } = setup();
    await expect(syncDailyMarketingAccountMetrics(db, now)).resolves.toBe(1);
    expect(requests[0]?.url.searchParams.get("organizations.status")).toBe("eq.active");
    expect(requests[0]?.url.searchParams.get("connection.provider")).toBe("eq.zernio");
    expect(requests[0]?.url.searchParams.get("destination.remote_status")).toBe("eq.ACTIVE");
    expect(requests[0]?.url.searchParams.get("limit")).toBe("4");
    expect(requests[1]?.url.searchParams.get("or")).toContain("metrics_sync_attempted_at.lte.2026-11-11T21:30:00.000Z");
    expect(requests[1]?.url.searchParams.get("organization_id")).toBe("eq.org-a");
    expect(resolveMarketingDestination).toHaveBeenCalledWith(db, "org-a", "connection-a", "account-a");
    expect(providerFetch).toHaveBeenCalledWith(
      "https://zernio.example/api/v1/accounts/follower-stats?accountIds=account-a&fromDate=2026-08-14&toDate=2026-11-12&granularity=daily",
      expect.objectContaining({ redirect: "error", headers: { Authorization: "Bearer test-provider-key" } }),
    );
    const snapshotRequests = requests.filter(({ url }) => url.pathname.endsWith("marketing_metric_snapshots"));
    const update = snapshotRequests.find(({ method }) => method === "PATCH");
    expect(update?.url.searchParams.get("organization_id")).toBe("eq.org-a");
    expect(update?.url.searchParams.get("destination_grant_id")).toBe("eq.grant-a");
    expect(update?.body).toMatchObject({ followers: 12, followers_delta: 12 });
    expect(snapshotRequests.find(({ method }) => method === "POST")?.body).toEqual([
      expect.objectContaining({ organization_id: "org-a", destination_grant_id: "grant-a", scope_kind: "account_daily", snapshot_date: "2026-11-09", followers: 24, followers_delta: null }),
      expect.objectContaining({ organization_id: "org-a", destination_grant_id: "grant-a", scope_kind: "account_daily", snapshot_date: "2026-11-11", followers: 0, followers_delta: null }),
    ]);
    expect(requests.at(-1)?.body).toEqual({ metrics_sync_error: null });
  });

  it("não chama o provedor quando outra rodada obteve o grant ou a permissão foi revogada", async () => {
    const contested = setup({ claimed: false });
    await expect(syncDailyMarketingAccountMetrics(contested.db, now)).resolves.toBe(0);
    expect(resolveMarketingDestination).not.toHaveBeenCalled();
    expect(contested.providerFetch).not.toHaveBeenCalled();

    resolveMarketingDestination.mockRejectedValueOnce(new Error("Acesso revogado"));
    const revoked = setup();
    await expect(syncDailyMarketingAccountMetrics(revoked.db, now)).resolves.toBe(0);
    expect(revoked.providerFetch).not.toHaveBeenCalled();
    expect(revoked.requests.at(-1)?.body).toEqual({ metrics_sync_error: "metrics_sync_failed" });
  });

  it("preserva snapshots anteriores e registra somente código seguro quando falta Analytics", async () => {
    const { db, requests } = setup({ providerStatus: 403 });
    await expect(syncDailyMarketingAccountMetrics(db, now)).resolves.toBe(0);
    expect(requests.some(({ url }) => url.pathname.endsWith("marketing_metric_snapshots"))).toBe(false);
    expect(requests.at(-1)?.body).toEqual({ metrics_sync_error: "analytics_access_required" });
  });
});
