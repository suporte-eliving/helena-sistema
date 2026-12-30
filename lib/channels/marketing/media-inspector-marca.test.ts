import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MarketingMediaReference } from "./contracts";
import { estudioMarketingAssetIdentity } from "./arquivo-do-estudio";
import { MediaInspectionError, resolveMediaForDelivery } from "./media-inspector";

const fake = vi.hoisted(() => ({
  local: vi.fn(), drive: vi.fn(), inspect: vi.fn(), approved: vi.fn(), driveUrl: vi.fn(), publicUrl: vi.fn(),
}));
vi.mock("@/lib/marketing/drive-mode", () => ({ isMarketingDriveMode: fake.drive, DRIVE_ONLY_MESSAGE: "Drive" }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: "https://arquivos.invalid" } }));
vi.mock("@/lib/marketing/foto-da-biblioteca", () => ({
  conferirFotoDaBiblioteca: fake.inspect, conferirFotoDeUploadNaEntrega: fake.local,
}));
vi.mock("@/lib/marketing/drive", () => ({ readDriveAsset: fake.approved }));
vi.mock("@/lib/marketing/drive-delivery", () => ({ createDriveDeliveryUrl: fake.driveUrl }));
vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({ assertUrlDeMidiaSegura: fake.publicUrl }));

const org = "empresa", brand = "marca";
const path = "empresa/marketing/2026-12-22/2e33b64e-a1d6-4d0c-9bed-445c6489af22.png";
const image = {
  organization_id: org, brand_id: brand, id: "foto", media_type: "image", archived_at: null,
  source_kind: "upload", storage_bucket: "whatsapp-media", storage_path: path, mime_type: "image/png",
  external_url: null, thumbnail_storage_path: null, thumbnail_url: null, estudio_export_ref: null,
  width: 1080, height: 1080, size_bytes: 2345, sha256_hash: "a".repeat(64), updated_at: "2026-12-23",
};
const imageRef: MarketingMediaReference = { type: "image", asset_id: image.id };
const video = {
  ...image, id: "filme", media_type: "video", mime_type: "video/mp4", storage_path: "empresa/marketing/filme.mp4",
};
const videoRef: MarketingMediaReference = { type: "video", asset_id: video.id };

function assinatura(objeto: string, bucket = "whatsapp-media") {
  return "https://arquivos.invalid/storage/v1/object/sign/" + bucket + "/" + objeto + "?token=simulado";
}

function session(...rows: (Record<string, unknown> | null)[]) {
  let bucketAtual = "";
  const sign = vi.fn(async (objeto: string) => ({
    data: { signedUrl: assinatura(objeto, bucketAtual) }, error: null,
  }));
  const filters: Record<string, unknown>[] = [];
  const db = {
    from: (table: string) => {
      expect(table).toBe("marketing_media_assets");
      const where: Record<string, unknown> = {};
      filters.push(where);
      const query = {
        select: (cols: string) => {
          expect(cols.split(",")).toEqual(expect.arrayContaining(["organization_id", "brand_id", "archived_at", "storage_path"]));
          return query;
        },
        eq: (k: string, v: unknown) => { where[k] = v; return query; },
        is: (k: string, v: unknown) => { where[k] = v; return query; },
        maybeSingle: async () => ({ data: rows.shift(), error: null }),
      };
      return query;
    },
    storage: { from: (bucket: string) => {
      bucketAtual = bucket;
      return { createSignedUrl: sign };
    } },
  } as unknown as SupabaseClient;
  return { db, sign, filters };
}

beforeEach(() => {
  vi.resetAllMocks();
  fake.drive.mockResolvedValue(false);
  fake.inspect.mockResolvedValue(undefined);
  fake.approved.mockResolvedValue({ version: "v1", reviewStatus: "approved", mimeType: "video/mp4", sizeBytes: 6789 });
  fake.driveUrl.mockReturnValue("video-aprovado");
});

describe("entrega de mídia da biblioteca", () => {
  it("confere a foto exata antes de assinar mesmo com a biblioteca de vídeo no Drive", async () => {
    fake.drive.mockResolvedValue(true);
    const { db, sign, filters } = session(image);
    await expect(resolveMediaForDelivery(db, org, imageRef, brand)).resolves.toMatchObject({
      type: "image", assetId: image.id, url: assinatura(path), coverUrl: null, sizeBytes: 2345, width: 1080, height: 1080,
    });
    expect(filters).toEqual([{ id: image.id, organization_id: org, archived_at: null }]);
    expect(fake.inspect).toHaveBeenCalledWith(db, org, imageRef, brand, image);
    expect(fake.inspect.mock.invocationCallOrder[0]!).toBeLessThan(sign.mock.invocationCallOrder[0]!);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(sign).toHaveBeenCalledWith(path, expect.any(Number));
    expect(fake.driveUrl).not.toHaveBeenCalled();
    expect(fake.local).not.toHaveBeenCalled();
  });

  it("preserva os dados do cadastro para a regra de cada destino, inclusive fora do Drive", async () => {
    const { db } = session({ ...image, size_bytes: 8_000_001, height: 1920 });
    const ref = { ...imageRef, storage_path: path, width: 200, height: 200 };
    await expect(resolveMediaForDelivery(db, org, ref, brand)).resolves.toMatchObject({
      assetId: image.id, sizeBytes: 8_000_001, mimeType: "image/png", width: 1080, height: 1920,
    });
    expect(fake.inspect).not.toHaveBeenCalled();
    expect(fake.local).toHaveBeenCalledWith(db, org, brand, expect.objectContaining({ id: image.id, storage_path: path }));
  });

  it("não assina a foto recusada pela conferência do conteúdo", async () => {
    fake.drive.mockResolvedValue(true);
    fake.inspect.mockRejectedValue(new Error("arquivo divergente"));
    const { db, sign } = session(image);
    await expect(resolveMediaForDelivery(db, org, imageRef, brand)).rejects.toThrow(MediaInspectionError);
    expect(sign).not.toHaveBeenCalled();
  });

  it.each([
    { url: "https://example.com/foto.png" }, { storage_path: path }, { storage_path: "" }, { cover_storage_path: path },
    { estudio_export_ref: "arquivo" }, { cover_url: "https://example.com/capa.png" }, { drive_version: "v1" },
  ])("recusa origem adicional na foto com Drive %#", async (extra) => {
    fake.drive.mockResolvedValue(true);
    const { db, sign } = session(image);
    await expect(resolveMediaForDelivery(db, org, { ...imageRef, ...extra }, brand)).rejects.toThrow(MediaInspectionError);
    expect(sign).not.toHaveBeenCalled();
    expect(fake.inspect).not.toHaveBeenCalled();
  });

  it.each([
    { organization_id: "outra" }, { brand_id: "outra" }, { archived_at: "2026-01-01" },
    { media_type: "video" }, { storage_path: "outra/marketing/foto.png" },
    { storage_path: "empresa/conversas/foto.png" }, { storage_bucket: "privado" }, { id: "arquivo-trocado" },
  ])("nega empresa, marca, tipo ou arquivo divergente %#", async (change) => {
    const { db, sign } = session({ ...image, ...change });
    await expect(resolveMediaForDelivery(db, org, imageRef, brand)).rejects.toThrow(MediaInspectionError);
    expect(sign).not.toHaveBeenCalled();
  });

  it.each([
    { url: "https://example.com/foto.png" }, { storage_path: path + "-outra" },
    { cover_storage_path: path }, { estudio_export_ref: "referência" },
  ])("nega substituição de foto privada por parâmetros do post %#", async (extra) => {
    const { db, sign } = session(image);
    await expect(resolveMediaForDelivery(db, org, { ...imageRef, ...extra }, brand)).rejects.toThrow(MediaInspectionError);
    expect(sign).not.toHaveBeenCalled();
  });

  it("mantém caminhos antigos registrados, sem autorizar marca específica em post sem marca", async () => {
    const { db, sign } = session(image, { ...image, brand_id: null }, image);
    const ref: MarketingMediaReference = { type: "image", storage_path: path };
    await expect(resolveMediaForDelivery(db, org, ref)).rejects.toThrow(MediaInspectionError);
    expect(sign).not.toHaveBeenCalled();
    await expect(resolveMediaForDelivery(db, org, ref)).resolves.toMatchObject({ sourceKind: "storage" });
    await expect(resolveMediaForDelivery(db, org, { ...imageRef, storage_path: path }, brand))
      .resolves.toMatchObject({ sourceKind: "asset" });
    expect(sign).toHaveBeenCalledTimes(2);
  });

  it.each([null, { ...image, brand_id: "outra" }, { ...image, organization_id: "outra" }, video])(
    "não assina o vídeo nem a capa não autorizada %#", async (cover) => {
      const { db, sign } = session(video, cover);
      await expect(resolveMediaForDelivery(db, org, { ...videoRef, cover_storage_path: path }, brand))
        .rejects.toThrow(MediaInspectionError);
      expect(sign).not.toHaveBeenCalled();
    },
  );

  it("confere inclusive a miniatura implícita e admite uma capa ativa da mesma marca", async () => {
    const file = { ...video, thumbnail_storage_path: path };
    const { db, sign } = session(file, { ...image, brand_id: "outra" }, file, image);
    await expect(resolveMediaForDelivery(db, org, videoRef, brand)).rejects.toThrow(MediaInspectionError);
    expect(sign).not.toHaveBeenCalled();
    await expect(resolveMediaForDelivery(db, org, videoRef, brand)).resolves.toMatchObject({ coverUrl: assinatura(path) });
    expect(sign).toHaveBeenCalledTimes(2);
    expect(fake.local).toHaveBeenCalledExactlyOnceWith(db, org, brand, image);
  });

  it.each(["whatsapp-media", "social-media"])("preserva o Estúdio identificado em %s", async (storage_bucket) => {
    const identity = estudioMarketingAssetIdentity(org, "export");
    const row = { ...video, source_kind: "estudio_export", id: identity.id, estudio_export_ref: "export",
      storage_bucket, storage_path: org + "/marketing/estudio/" + identity.objectKey + ".mp4" };
    const { db, sign } = session({ ...row, id: "errado" }, { ...row, brand_id: "outra" }, row);
    const ref: MarketingMediaReference = { type: "video", estudio_export_ref: "export", storage_path: row.storage_path };
    await expect(resolveMediaForDelivery(db, org, ref, brand)).rejects.toThrow(MediaInspectionError);
    await expect(resolveMediaForDelivery(db, org, ref, brand)).rejects.toThrow(MediaInspectionError);
    expect(sign).not.toHaveBeenCalled();
    await expect(resolveMediaForDelivery(db, org, ref, brand)).resolves.toMatchObject({ sourceKind: "estudio_ref" });
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("não usa caminho ou referência sem registro como atalho para assinar", async () => {
    const { db, sign } = session(null, null);
    await expect(resolveMediaForDelivery(db, org, { type: "image", storage_path: path }, brand)).rejects.toThrow();
    await expect(resolveMediaForDelivery(db, org, { type: "image", estudio_export_ref: path }, brand)).rejects.toThrow();
    expect(sign).not.toHaveBeenCalled();
  });

  it("mantém revisão e versão do Drive obrigatórias, sem admitir vídeos de upload", async () => {
    fake.drive.mockResolvedValue(true);
    const fromDrive = { ...video, source_kind: "google_drive", storage_path: null, storage_bucket: null };
    const { db, sign } = session(video, video, fromDrive, fromDrive, fromDrive);
    await expect(resolveMediaForDelivery(db, org, videoRef, brand)).rejects.toThrow();
    await expect(resolveMediaForDelivery(db, org, { ...videoRef, type: "image" }, brand)).rejects.toThrow();
    const ref = { ...videoRef, drive_version: "v1" };
    fake.approved.mockResolvedValueOnce({ version: "v1", reviewStatus: "pending" });
    await expect(resolveMediaForDelivery(db, org, ref, brand)).rejects.toThrow();
    await expect(resolveMediaForDelivery(db, org, { ...ref, drive_version: "v0" }, brand)).rejects.toThrow();
    await expect(resolveMediaForDelivery(db, org, ref, brand)).resolves.toMatchObject({ url: "video-aprovado", sizeBytes: 6789 });
    expect(fake.driveUrl).toHaveBeenCalledTimes(1);
    expect(fake.inspect).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });
});
