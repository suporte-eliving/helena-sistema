import { conferirFotoDaBiblioteca } from "./foto-da-biblioteca";
vi.mock("./foto-da-biblioteca", () => ({ conferirFotoDaBiblioteca: vi.fn() }));
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { validateDriveMediaReferences } from "./drive-mode";
import { readDriveAsset } from "./drive";
vi.mock("./drive", () => ({ readDriveAsset: vi.fn() }));

const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { organization_id: "org" }, error: null }) }) }) }) } as unknown as SupabaseClient;
const approved = { id: "asset", name: "video.mp4", version: "version-1", reviewStatus: "approved" as const,
  reviewNote: null, reviewedAt: null, mimeType: "video/mp4", sizeBytes: 100, modifiedAt: null, previewUrl: "", driveUrl: "" };
const media = { asset_id: "asset", drive_version: "version-1", type: "video" as const };
beforeEach(() => vi.mocked(readDriveAsset).mockResolvedValue(approved));
describe("Drive media before scheduling", () => {
  it("accepts only the approved content version", async () => {
    await expect(validateDriveMediaReferences(db, "org", [media])).resolves.toBeUndefined();
    await expect(validateDriveMediaReferences(db, "org", [{ ...media, drive_version: "old" }])).rejects.toThrow();
    vi.mocked(readDriveAsset).mockResolvedValue({ ...approved, reviewStatus: "rejected" });
    await expect(validateDriveMediaReferences(db, "org", [media])).rejects.toThrow();
    vi.mocked(readDriveAsset).mockResolvedValue(null);
    await expect(validateDriveMediaReferences(db, "other-org", [media])).rejects.toThrow();
  });
  it("rejects alternative bytes and missing fingerprints", async () => {
    for (const extra of [{ url: "https://example.com/other.mp4" }, { storage_path: "org/old.mp4" }, { cover_url: "https://example.com/cover.png" }, { drive_version: undefined }]) {
      await expect(validateDriveMediaReferences(db, "org", [{ ...media, ...extra }])).rejects.toThrow();
    }
  });
});

describe("Drive e fotos da biblioteca da empresa", () => {
  const foto = { asset_id: "foto-local", type: "image" as const };
  it("valida a foto pela marca e mantém a validação da versão do vídeo", async () => {
    vi.mocked(conferirFotoDaBiblioteca).mockResolvedValue(undefined);
    await validateDriveMediaReferences(db, "org", [foto, media], "marca");
    expect(conferirFotoDaBiblioteca).toHaveBeenCalledWith(db, "org", foto, "marca");
    expect(readDriveAsset).toHaveBeenCalledWith(db, "org", media.asset_id);
    await expect(validateDriveMediaReferences(db, "org", [foto, { ...media, drive_version: "outra" }], "marca")).rejects.toThrow();
  });
  it("recusa fotos não verificadas e documentos travestidos de vídeos", async () => {
    vi.mocked(conferirFotoDaBiblioteca).mockRejectedValueOnce(new Error("Conteúdo alterado"));
    await expect(validateDriveMediaReferences(db, "org", [media, foto], "marca")).rejects.toThrow("Conteúdo alterado");
    await expect(validateDriveMediaReferences(db, "org", [{ ...media, type: "document" }])).rejects.toThrow();
  });
  it("não presume que a fonte está inativa se o banco falhar", async () => {
    const erro = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: "bloqueado" } }) }) }) }) } as unknown as SupabaseClient;
    await expect(validateDriveMediaReferences(erro, "org", [foto], "marca")).rejects.toThrow("fonte de mídias");
  });
});
