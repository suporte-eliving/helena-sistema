import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { driveContentVersion, reviewMarketingDriveAsset, streamDriveAsset, syncDueMarketingDriveSources, syncMarketingDriveSource } from "./drive";

vi.mock("@/lib/webhooks/secrets", () => ({ decryptWebhookSecret: vi.fn(async () => "fixture-key") }));

const organizationId = "org-test";
const source = {
  organization_id: organizationId, connection_id: "local-maton",
  remote_connection_id: "remote-drive", folder_id: "folder-root", folder_name: "Videos",
  revision: "source-revision", scan_id: null, lease_id: null, lease_until: null,
};
const video = {
  id: "movie", name: "movie.mp4", mimeType: "video/mp4", parents: [source.folder_id],
  version: "51", size: "128", md5Checksum: "7af3038dd857a11c116412562937b7b9",
  modifiedTime: "2026-11-13T01:00:00.000Z",
};
const asset = {
  id: "asset-test", title: video.name, mime_type: video.mimeType, size_bytes: 128,
  drive_file_id: video.id, drive_version: driveContentVersion(video),
  drive_modified_at: video.modifiedTime, drive_review_status: "approved",
  drive_review_note: null, drive_reviewed_at: null,
};
const root = {
  id: source.folder_id, name: source.folder_name,
  mimeType: "application/vnd.google-apps.folder", parents: [],
};

function fixture(options?: {
  providerVideo?: typeof video; authorized?: boolean; reviewStatus?: string; sync?: boolean;
  change?: "folder" | "suspended" | "grant" | "approval" | "file";
}) {
  let opened = false;
  const cancel = vi.fn();
  const requests: Array<{ url: URL; method: string; body: unknown }> = [];
  const dbFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ url, method, body });
    switch (url.pathname.split("/").at(-1)) {
      case "organizations": return Response.json([{ status: opened && options?.change === "suspended" ? "suspended" : "active" }]);
      case "marketing_drive_sources": return Response.json([source]);
      case "marketing_provider_connections": return Response.json([{
        provider: "maton", enabled: true, connection_state: "account_connected", scope_mode: "selected",
        allowed_organization_ids: options?.authorized === false || (opened && options?.change === "grant") ? ["other-org"] : [organizationId],
        credential_encrypted: "ciphertext",
      }]);
      case "marketing_drive_scan_folders":
        return Response.json([{ folder_id: source.folder_id, next_page_token: null }]);
      case "fn_marketing_drive_apply_page":
        return Response.json(false);
      case "marketing_media_assets":
        return Response.json([{
          ...asset,
          drive_file_id: opened && options?.change === "file" ? "other" : asset.drive_file_id,
          drive_review_status: opened && options?.change === "approval" ? "rejected" : options?.reviewStatus ?? asset.drive_review_status,
        }]);
      default: return new Response(null, { status: 404 });
    }
  });
  const gateway = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.searchParams.get("alt") === "media") {
      opened = true;
      if (options?.change) return new Response(new ReadableStream({ cancel }));
      const range = new Headers(init?.headers).get("range");
      return new Response("x", {
        status: range ? 206 : 200,
        headers: { "content-range": "bytes 0-0/128", "content-length": "1", "set-cookie": "private-cookie" },
      });
    }
    const fileId = url.pathname.split("/").at(-1);
    if (fileId === video.id && opened && options?.change === "folder")
      return Response.json({ ...video, parents: [] });
    if (fileId === root.id) return Response.json(root);
    if (fileId === video.id) return Response.json(options?.providerVideo ?? video, { headers: { etag: '"fixture-etag"' } });
    if (options?.sync) return Response.json({ files: [
      video,
      { id: "nested", name: "Nested", mimeType: root.mimeType, parents: [root.id] },
      { ...video, id: "outside", parents: ["other"] },
      { ...video, id: "link", mimeType: "application/vnd.google-apps.shortcut" },
    ] });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", gateway);
  const db = createClient("https://db.example", "fixture-service-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: dbFetch },
  });
  return { db, gateway, requests, cancel };
}

beforeEach(() => vi.stubEnv("MATON_API_BASE_URL", "https://maton.example"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("vídeos privados do Marketing no Drive", () => {
  it("vincula aprovação a versão, checksum e data sem confiar no nome do arquivo", () => {
    const backgroundMetadataUpdate = { ...video, version: "52" };
    expect(driveContentVersion(backgroundMetadataUpdate)).toBe(asset.drive_version);
    expect(driveContentVersion({ ...video, md5Checksum: "changed" })).not.toBe(asset.drive_version);
    expect(driveContentVersion({ ...video, modifiedTime: "2026-11-14T01:00:00.000Z" })).not.toBe(asset.drive_version);
    expect(() => driveContentVersion({ ...video, md5Checksum: undefined })).toThrow();
  });

  it.each(["folder", "suspended", "grant", "approval", "file"] as const)(
    "cancela o corpo se o acesso mudar após abrir o fluxo (%s)",
    async (change) => {
      const { db, cancel } = fixture({ change });
      await expect(streamDriveAsset(db, organizationId, asset.id, {
        requireApproved: true, expectedVersion: asset.drive_version,
      })).rejects.toThrow();
      expect(cancel).toHaveBeenCalledTimes(1);
    },
  );

  it("transmite Range autenticado sem divulgar cabeçalhos do Maton", async () => {
    const { db, gateway } = fixture();
    const result = await streamDriveAsset(db, organizationId, asset.id, {
      requireApproved: true, expectedVersion: asset.drive_version, range: "bytes=0-0",
    });
    expect(result.status).toBe(206);
    expect(result.headers.get("content-range")).toBe("bytes 0-0/128");
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    expect(result.headers.get("set-cookie")).toBeNull();
    expect(await result.text()).toBe("x");
    const media = gateway.mock.calls.find(([url]) => String(url).includes("alt=media"));
    expect(new Headers(media?.[1]?.headers).get("maton-connection")).toBe("remote-drive");
    expect(new Headers(media?.[1]?.headers).get("if-match")).toBe('"fixture-etag"');
  });

  it("recusa conexão de outra empresa antes de chamar o Maton", async () => {
    const { db, gateway } = fixture({ authorized: false });
    await expect(streamDriveAsset(db, organizationId, asset.id)).rejects.toMatchObject({ status: 403 });
    expect(gateway).not.toHaveBeenCalled();
  });

  it("recusa revisão da versão antiga e vídeo pendente para entrega", async () => {
    const changed = fixture({ providerVideo: { ...video, version: "52", md5Checksum: "new-checksum" } });
    await expect(reviewMarketingDriveAsset(changed.db, organizationId, "user", {
      assetId: asset.id, version: asset.drive_version, decision: "approved",
    })).rejects.toMatchObject({ code: "drive_version_changed" });
    expect(changed.requests.some(({ method }) => method === "PATCH")).toBe(false);
    const pending = fixture({ reviewStatus: "pending" });
    await expect(streamDriveAsset(pending.db, organizationId, asset.id, { requireApproved: true }))
      .rejects.toMatchObject({ code: "drive_not_approved" });
    expect(pending.gateway.mock.calls.some(([url]) => String(url).includes("alt=media"))).toBe(false);
  });

  it("enumera a pasta com lease e importa só metadados de vídeos da fonte", async () => {
    const { db, gateway, requests } = fixture({ sync: true });
    await expect(syncMarketingDriveSource(db, organizationId, { manual: true }))
      .resolves.toEqual({ processed: 1, hasMore: false });
    const write = requests.find(({ url }) => url.pathname.endsWith("/fn_marketing_drive_apply_page"));
    expect(write?.body).toMatchObject({
      p_org: organizationId, p_revision: source.revision, p_folder: root.id,
      p_children: ["nested"], p_files: [{ file_id: video.id, version: asset.drive_version }],
    });
    expect(gateway.mock.calls.some(([url]) => String(url).includes("alt=media"))).toBe(false);
  });

  it("consulta fontes vencidas pela FK explícita da empresa ativa", async () => {
    const { db, requests } = fixture({ sync: true });
    await expect(syncDueMarketingDriveSources(db)).resolves.toBe(1);
    const query = requests[0]?.url.searchParams;
    expect(query?.get("select")).toBe(
      "organization_id,organization:organizations!marketing_drive_sources_organization_id_fkey!inner(status)",
    );
    expect(query?.get("organization.status")).toBe("eq.active");
    expect(query?.get("next_sync_at")).toMatch(/^lte\./);
  });
});
