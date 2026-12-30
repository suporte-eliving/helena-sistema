import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { classifyMetricsSyncError, loadMetricsSyncDiagnostics } from "@/lib/channels/marketing/metrics-diagnostics";

describe("marketing metrics diagnostics", () => {
  it("never persists remote bodies, credentials or arbitrary codes", () => {
    expect(classifyMetricsSyncError({ message: "Bearer private-token", code: "secret" })).toBe("metrics_sync_failed");
    expect(classifyMetricsSyncError({ httpStatus: 403 })).toBe("analytics_access_required");
    expect(classifyMetricsSyncError({ status: 429 })).toBe("rate_limited");
    expect(classifyMetricsSyncError({ httpStatus: 401 })).toBe("authentication_required");
    expect(classifyMetricsSyncError({ code: "metrics_unsupported" })).toBe("metrics_unsupported");
  });

  it("does not query without an authorized organization", async () => {
    const from = vi.fn();
    expect(await loadMetricsSyncDiagnostics({ from } as unknown as SupabaseClient, [])).toEqual([]);
    expect(from).not.toHaveBeenCalled();
  });

  it("scopes both sources and exposes controlled diagnostics without secrets", async () => {
    const scoped = vi.fn();
    const builder = {
      select: vi.fn().mockReturnThis(), in: scoped.mockReturnThis(),
      not: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [{ id: "id", metrics_sync_error: "rate_limited", metrics_sync_attempted_at: null }], error: null }),
    };
    const db = { from: vi.fn(() => builder) } as unknown as SupabaseClient;
    const result = await loadMetricsSyncDiagnostics(db, ["authorized-org"]);
    expect(scoped).toHaveBeenCalledTimes(2);
    expect(scoped).toHaveBeenCalledWith("organization_id", ["authorized-org"]);
    expect(result.map((x) => x.scope)).toEqual(["delivery", "account"]);
    expect(result[0]).toEqual({ id: "id", label: "id", code: "rate_limited", attemptedAt: null, scope: "delivery" });
  });

  it("does not turn database failures into a healthy empty list", async () => {
    const builder = {
      select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
      not: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: null, error: new Error("db unavailable") }),
    };
    await expect(loadMetricsSyncDiagnostics({ from: () => builder } as unknown as SupabaseClient, ["org"])).rejects.toThrow("db unavailable");
  });
});
