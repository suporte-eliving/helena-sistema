import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { estudioMarketingAssetIdentity, bucketDeLeituraDaMidia } from "./arquivo-do-estudio";
import { findExistingEstudioMarketingAsset, registerEstudioMarketingAsset } from "./service";
import { origemDaMidia } from "@/lib/marketing/previa-da-midia";

const org = "empresa-1";
const ref = "export-1";
const marker = estudioMarketingAssetIdentity(org, ref);
const file = {
  id: marker.id, organization_id: org, estudio_export_ref: ref, source_kind: "estudio_export",
  archived_at: null, media_type: "video", mime_type: "video/mp4", storage_bucket: "social-media",
  storage_path: `${org}/marketing/estudio/${marker.objectKey}.mp4`,
};
function session(data: Record<string, unknown> | null, error = false) {
  const filters: Record<string, unknown> = {};
  const query = {
    select: () => query,
    eq: (k: string, v: unknown) => { filters[k] = v; return query; },
    is: (k: string, v: unknown) => { filters[k] = v; return query; },
    maybeSingle: async () => ({ data, error: error ? { message: "offline" } : null }),
  };
  return { db: { from: () => query } as unknown as SupabaseClient, filters };
}

describe("identidade dos arquivos do Estúdio no Marketing", () => {
  it.each(["social-media", "whatsapp-media"])("confere caminho e local de armazenamento em %s", async (storage_bucket) => {
    const row = { ...file, storage_bucket };
    const { db, filters } = session(row);
    expect(await findExistingEstudioMarketingAsset(db, org, ref)).toEqual({
      id: marker.id, storageBucket: storage_bucket, storagePath: file.storage_path,
      mediaKind: "video", mimeType: "video/mp4",
    });
    expect(filters).toEqual({ id: marker.id, organization_id: org, estudio_export_ref: ref, source_kind: "estudio_export", archived_at: null });
    expect(origemDaMidia(org, row)).toMatchObject({ storage_bucket, storage_path: file.storage_path });
  });

  it.each([
    { id: "outro" }, { organization_id: "outra" }, { source_kind: "upload" }, { estudio_export_ref: "diferente" },
    { storage_bucket: "privado" }, { storage_path: "empresa-1/mensagens/conversa.mp4" },
    { storage_path: file.storage_path + "/../outro" }, { media_type: "image" },
    { storage_path: file.storage_path + "%2Foutro" },
  ])("recusa referências incompatíveis %#", async (patch) => {
    const row = { ...file, ...patch };
    const { db } = session(row);
    await expect(findExistingEstudioMarketingAsset(db, org, ref)).rejects.toThrow();
    expect(bucketDeLeituraDaMidia(org, row)).toBeNull();
    expect(origemDaMidia(org, row).storage_path).toBeNull();
  });

  it("recusa arquivo arquivado ou consulta inconclusiva", async () => {
    await expect(findExistingEstudioMarketingAsset(session({ ...file, archived_at: "2026-01-01" }).db, org, ref)).rejects.toThrow();
    await expect(findExistingEstudioMarketingAsset(session(file, true).db, org, ref)).rejects.toThrow();
    await expect(findExistingEstudioMarketingAsset(session(null).db, org, ref)).resolves.toBeNull();
  });

  it("grava a origem conferida e evita cadastrar nomes arbitrários", async () => {
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const db = { from: () => ({ upsert }) } as unknown as SupabaseClient;
    const params = {
      organizationId: org, assetId: ref, mediaKind: "video" as const, mimeType: "video/mp4",
      storageBucket: "social-media" as const, storagePath: file.storage_path, sizeBytes: 123, actorUserId: "operador",
    };
    await registerEstudioMarketingAsset(db, params);
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ storage_bucket: "social-media", id: marker.id }), { onConflict: "id", ignoreDuplicates: true });
    await expect(registerEstudioMarketingAsset(db, { ...params, storagePath: `${org}/outro.mp4` })).rejects.toThrow();
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});
