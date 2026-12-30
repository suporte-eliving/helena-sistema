// @vitest-environment node
import { createHash } from "node:crypto";
import { ReadableStream } from "node:stream/web";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { MarketingMediaReference } from "@/lib/channels/marketing/contracts";
import { conferirFotoDaBiblioteca, conferirUploadDeFoto, fotoDaBibliotecaValida, medirUploadDeFoto } from "./foto-da-biblioteca";

const org = "a5c6100a-c6e7-470b-9869-39d82fee4612";
const brand = "31d9a82e-d108-41f8-92e1-c92aaf47a825";
const asset = "c9c82b4d-a72a-4f07-a356-a0dbcdab1733";
const id = "9647384a-0431-478e-8253-236353818a95";
const path = org + "/marketing/2026-12-22/" + id + ".png";
const item: MarketingMediaReference = { type: "image", asset_id: asset };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
// Quadros sintéticos mínimos para testar o leitor de assinaturas e segmentos.
const jpeg = Buffer.from("ffd8ffc0000b080001000101011100ffda0008010100003f0001ffd9", "hex");
const webp = Buffer.from("524946461a000000574542505650384c0d0000002f00000010071011118888fe0700", "hex");
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const row = {
  id: asset, organization_id: org, brand_id: brand, archived_at: null, updated_at: "2026-12-23T10:30:00Z",
  source_kind: "upload", media_type: "image", mime_type: "image/png", size_bytes: png.length,
  sha256_hash: hash(png), storage_bucket: "whatsapp-media", storage_path: path,
  parent_asset_id: null, target_network_variant: null, external_url: null, estudio_export_ref: null,
  thumbnail_storage_path: null, thumbnail_url: null, estudio_project_id: null,
  drive_file_id: null, drive_version: null, drive_source_revision: null,
};

function setup(opts: {
  bytes?: Buffer;
  record?: Record<string, unknown> | null;
  status?: string;
  fail?: "organizations" | "marketing_media_assets" | "storage" | "read";
  keepOpen?: boolean;
} = {}) {
  const filters: Record<string, Record<string, unknown>> = {};
  const cancel = vi.fn();
  const download = vi.fn(() => ({
    asStream: async () => {
      if (opts.fail === "storage") return { data: null, error: new Error("privado") };
      const data = new ReadableStream<Uint8Array>({
        start(controller) {
          if (opts.fail === "read") return controller.error(new Error("privado"));
          const bytes = opts.bytes ?? png;
          controller.enqueue(bytes.subarray(0, 4));
          controller.enqueue(bytes.subarray(4));
          if (!opts.keepOpen) controller.close();
        },
        cancel,
      });
      return { data, error: null };
    },
  }));
  const bucket = vi.fn(() => ({ download }));
  const from = vi.fn((table: string) => {
    const where: Record<string, unknown> = {};
    filters[table] = where;
    const q = {
      select: (columns: string) => {
        if (table === "marketing_media_assets") {
          expect(columns.split(",")).toEqual(expect.arrayContaining(Object.keys(row)));
        }
        return q;
      },
      eq: (column: string, value: unknown) => { where[column] = value; return q; },
      is: (column: string, value: unknown) => { where[column] = value; return q; },
      maybeSingle: async () => ({
        data: table === "organizations" ? { status: opts.status ?? "active" } :
          opts.record === undefined ? row : opts.record,
        error: opts.fail === table ? new Error("privado") : null,
      }),
    };
    return q;
  });
  const db = { from, storage: { from: bucket } } as unknown as SupabaseClient;
  return { db, from, bucket, download, cancel, filters };
}

describe("conferência do arquivo enviado", () => {
  it("lê as medidas do PNG e seu hash na mesma transferência", async () => {
    const { db, download } = setup();
    await expect(medirUploadDeFoto(db, org, path, "image/png", png.length)).resolves.toEqual({
      sha256: hash(png), medidas: { width: 1, height: 1 },
    });
    expect(download).toHaveBeenCalledOnce();
  });

  it("aplica a orientação da foto JPEG sem expor o EXIF", async () => {
    // Quadro de 1920 × 1080. O visor deve apresentar a orientação 6 como 1080 × 1920.
    const bytes = Buffer.from("ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000" +
      "ffc0000b080438078001011100ffda0008010100003f0001ffd9", "hex");
    const { db } = setup({ bytes });
    await expect(medirUploadDeFoto(db, org, path.replace(".png", ".jpg"), "image/jpeg", bytes.length))
      .resolves.toEqual({ sha256: hash(bytes), medidas: { width: 1080, height: 1920 } });
  });

  it("mantém o cadastro legado com EXIF ambíguo sem atestar uma orientação", async () => {
    const bytes = Buffer.from("ffd8ffe1000a4578696600004949ffc0000b080780043801011100ffda0008010100003f0001ffd9", "hex");
    const { db } = setup({ bytes });
    await expect(medirUploadDeFoto(db, org, path.replace(".png", ".jpg"), "image/jpeg", bytes.length))
      .resolves.toEqual({ sha256: hash(bytes), medidas: null });
  });

  it.each([
    { bytes: png, mime: "image/png", ext: ".png" },
    { bytes: jpeg, mime: "image/jpeg", ext: ".jpg" },
    { bytes: webp, mime: "image/webp", ext: ".webp" },
  ])("confere os bytes de $mime e retorna a impressão digital", async ({ bytes, mime, ext }) => {
    const { db, bucket, download, filters } = setup({ bytes });
    const file = path.replace(".png", ext);
    await expect(conferirUploadDeFoto(db, org, file, mime, bytes.length)).resolves.toBe(hash(bytes));
    expect(filters.organizations).toEqual({ id: org });
    expect(bucket).toHaveBeenCalledWith("whatsapp-media");
    expect(download).toHaveBeenCalledWith(file, {}, expect.objectContaining({ signal: expect.anything(), cache: "no-store" }));
  });

  it.each([
    path.replace(org, "empresa-b"), path.replace("marketing", "conversas"),
    path.replace("2026-12-22", "2026-02-30"), path.replace("2026-12-22", "2026-12"),
    path.replace(id, "nao-e-uuid"), path.replace("-478e-", "-178e-"),
    path.replace(id, "../" + id), path.replace(id, "%2e%2e%2f" + id),
    path + "#nome", path + "?v=1", path + ".jpg", path.replace(".png", ".webp"),
  ])("não consulta o armazenamento com caminho ou extensão incompatível %#", async (file) => {
    const { db, download } = setup();
    await expect(conferirUploadDeFoto(db, org, file, "image/png", png.length)).rejects.toThrow();
    expect(download).not.toHaveBeenCalled();
  });

  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 8 * 1024 * 1024 + 1])(
    "rejeita tamanho declarado fora dos limites %#", async (size) => {
      const { db, download } = setup();
      await expect(conferirUploadDeFoto(db, org, path, "image/png", size)).rejects.toThrow();
      expect(download).not.toHaveBeenCalled();
    },
  );

  it.each(["image/gif", "image/svg+xml", "image/jpg", "video/mp4"])("nega o tipo %s", async (mime) => {
    const { db, download } = setup();
    await expect(conferirUploadDeFoto(db, org, path, mime, png.length)).rejects.toThrow();
    expect(download).not.toHaveBeenCalled();
  });

  it.each([
    { bytes: png.subarray(0, -1), mime: "image/png", ext: ".png" },
    { bytes: jpeg.subarray(0, -2), mime: "image/jpeg", ext: ".jpg" },
    { bytes: webp.subarray(0, -2), mime: "image/webp", ext: ".webp" },
    { bytes: jpeg, mime: "image/png", ext: ".png" },
    { bytes: png, mime: "image/jpeg", ext: ".jpg" },
    { bytes: Buffer.from("arquivo sem imagem"), mime: "image/webp", ext: ".webp" },
  ])("rejeita formato incompatível ou truncado %#", async ({ bytes, mime, ext }) => {
    const { db } = setup({ bytes });
    await expect(conferirUploadDeFoto(db, org, path.replace(".png", ext), mime, bytes.length)).rejects.toThrow();
  });

  it("interrompe o fluxo ao ultrapassar o tamanho declarado e também rejeita arquivo menor", async () => {
    const larger = setup({ keepOpen: true });
    await expect(conferirUploadDeFoto(larger.db, org, path, "image/png", png.length - 1)).rejects.toThrow();
    expect(larger.cancel).toHaveBeenCalledTimes(1);
    await expect(conferirUploadDeFoto(setup().db, org, path, "image/png", png.length + 1)).rejects.toThrow();
  });

  it.each(["organizations", "storage", "read"] as const)("falha sem expor detalhes internos em %s", async (fail) => {
    const { db, download } = setup({ fail });
    await expect(conferirUploadDeFoto(db, org, path, "image/png", png.length)).rejects.toThrow("Não foi possível confirmar");
    if (fail === "organizations") expect(download).not.toHaveBeenCalled();
  });
});

describe("foto escolhida no cadastro da empresa", () => {
  it("reconsulta o ativo previamente lido e o arquivo integral da marca correta", async () => {
    const { db, filters, download } = setup();
    await expect(conferirFotoDaBiblioteca(db, org, { ...item, alt_text: "Foto", mime_type: "image/png" }, brand, row))
      .resolves.toBeUndefined();
    expect(filters.marketing_media_assets).toEqual({ id: asset, organization_id: org, archived_at: null });
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("aceita uma foto sem marca e recusa a de outra marca, inclusive num post sem marca", async () => {
    const { db } = setup({ record: { ...row, brand_id: null } });
    await expect(conferirFotoDaBiblioteca(db, org, item, brand)).resolves.toBeUndefined();
    expect(fotoDaBibliotecaValida(row, org)).toBe(false);
    expect(fotoDaBibliotecaValida(row, org, "outra")).toBe(false);
    expect(fotoDaBibliotecaValida(row, org, brand)).toBe(true);
  });

  it.each([
    { asset_id: "" }, { type: "video" as const }, { type: "document" as const },
    { url: "https://example.com/a" }, { storage_path: path }, { storage_path: "" },
    { drive_version: "v1" }, { estudio_export_ref: "abc" }, { cover_url: "https://example.com/c" },
    { cover_storage_path: path },
  ])("não aceita origem adicional ou tipo diferente %#", async (change) => {
    const { db, from } = setup();
    await expect(conferirFotoDaBiblioteca(db, org, { ...item, ...change }, brand)).rejects.toThrow();
    expect(from).not.toHaveBeenCalled();
  });

  it.each([
    { organization_id: "outra" }, { brand_id: "outra" }, { archived_at: "ontem" },
    { source_kind: "estudio_export" }, { media_type: "video" }, { storage_bucket: "outro" },
    { mime_type: "image/jpeg" }, { size_bytes: 0 }, { sha256_hash: null }, { sha256_hash: "inválido" },
    { parent_asset_id: id }, { target_network_variant: "destino" }, { estudio_export_ref: "ref" },
    { estudio_project_id: "ref" }, { external_url: "https://example.com/a" }, { thumbnail_storage_path: path },
    { thumbnail_url: "https://example.com/c" }, { drive_file_id: "ref" }, { drive_version: "v1" },
    { drive_source_revision: id }, { storage_path: path.replace(org, "outra") },
  ])("descarta também no seletor uma linha incompatível %#", async (change) => {
    const record = { ...row, ...change };
    const { db, download } = setup({ record });
    expect(fotoDaBibliotecaValida(record, org, brand)).toBe(false);
    await expect(conferirFotoDaBiblioteca(db, org, item, brand)).rejects.toThrow();
    expect(download).not.toHaveBeenCalled();
  });

  it.each([{ id }, { updated_at: "mudou" }, { storage_path: "outro" }, { sha256_hash: "outro" }, { brand_id: null }])(
    "não assina uma versão diferente da que o worker vai utilizar %#", async (change) => {
      const { db, download } = setup();
      await expect(conferirFotoDaBiblioteca(db, org, item, brand, { ...row, ...change })).rejects.toThrow();
      expect(download).not.toHaveBeenCalled();
    },
  );

  it("não aceita falha de leitura, ausência, identidade trocada ou empresa suspensa", async () => {
    for (const source of [
      setup({ fail: "marketing_media_assets" }), setup({ record: null }),
      setup({ record: { ...row, id } }), setup({ status: "suspended" }),
    ]) {
      await expect(conferirFotoDaBiblioteca(source.db, org, item, brand)).rejects.toThrow();
      expect(source.download).not.toHaveBeenCalled();
    }
  });

  it("recusa hash diferente mesmo se os bytes tiverem o tamanho e o formato declarados", async () => {
    const { db, download } = setup({ record: { ...row, sha256_hash: "0".repeat(64) } });
    await expect(conferirFotoDaBiblioteca(db, org, item, brand)).rejects.toThrow("alterada");
    expect(download).toHaveBeenCalledTimes(1);
  });
});
