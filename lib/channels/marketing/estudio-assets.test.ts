import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { estudioMarketingAssetIdentity, registerEstudioMarketingAsset, validateAndEnrichAuthorizedTargets } from "./service";

describe("Studio import idempotency", () => {
  it("shares an immutable identity across callers while isolating organizations", () => {
    expect(estudioMarketingAssetIdentity("org-a", "asset-1")).toEqual(estudioMarketingAssetIdentity("org-a", "asset-1"));
    expect(estudioMarketingAssetIdentity("org-a", "asset-1")).not.toEqual(estudioMarketingAssetIdentity("org-b", "asset-1"));
    expect(estudioMarketingAssetIdentity("org-a", "asset-1").id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/);
  });
  it("uses a stable primary key with ignoreDuplicates for concurrent registrations", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const db = { from: vi.fn(() => ({ upsert })) } as unknown as SupabaseClient;
    const asset = { organizationId: "org-a", assetId: "export-1", storagePath: "org-a/marketing/asset.mp4",
      mediaKind: "video" as const, mimeType: "video/mp4", sizeBytes: 123, actorUserId: null };
    await Promise.all([registerEstudioMarketingAsset(db, asset), registerEstudioMarketingAsset(db, asset)]);
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(upsert.mock.calls[0]).toEqual(upsert.mock.calls[1]);
    expect(upsert.mock.calls[0]![1]).toEqual({ onConflict: "id", ignoreDuplicates: true });
  });
  it("does not register media outside the organization", async () => {
    const from = vi.fn();
    await expect(registerEstudioMarketingAsset({ from } as unknown as SupabaseClient, {
      organizationId: "org-a", assetId: "export-1", storagePath: "org-b/secret.mp4",
      mediaKind: "video", mimeType: "video/mp4", sizeBytes: 123, actorUserId: null,
    })).rejects.toThrow();
    expect(from).not.toHaveBeenCalled();
  });
});


describe("trusted social identity", () => {
  it("does not retain a client identity when the remote destination has no native identity", async () => {
    const rows: Record<string, unknown> = {
      marketing_destination_grants: { id: "grant", connection_id: "connection", destination_uuid: "destination",
        enabled: true, min_role: "agent", allowed_user_ids: null, native_target_override: null },
      marketing_provider_connections: { id: "connection", provider: "zernio", connection_state: "connected",
        scope_mode: "selected", allowed_organization_ids: ["org"], enabled: true },
      marketing_remote_destinations: { id: "destination", provider: "zernio", network: "facebook",
        account_type: "page", canonical_identity_key: null, remote_status: "ACTIVE" },
    };
    const db = { from: (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: rows[table], error: null }),
      };
      return query;
    } } as unknown as SupabaseClient;
    const targets = await validateAndEnrichAuthorizedTargets(db, {
      organizationId: "org", actorUserId: "user", actorRole: "admin",
    }, [{ connection_id: "connection", destination_id: "remote", platform: "facebook", provider: "zernio",
      canonical_identity_key: "facebook:page:FORGED" }]);
    expect(targets[0]?.canonical_identity_key).toBeNull();
    expect(targets[0]?.grant_id).toBe("grant");
  });
});
