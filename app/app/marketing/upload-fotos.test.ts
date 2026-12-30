import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  auth: vi.fn(), support: vi.fn(), db: vi.fn(), sign: vi.fn(), preview: vi.fn(), audit: vi.fn(),
  drive: vi.fn(), verificar: vi.fn(), validarURL: vi.fn(), insert: vi.fn(), marca: vi.fn(),
  filtro: vi.fn(), lista: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.auth }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: m.support }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.db }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/marketing/drive-mode", () => ({
  isMarketingDriveMode: m.drive, DRIVE_ONLY_MESSAGE: "Use o Drive para vídeos.",
}));
vi.mock("@/lib/marketing/foto-da-biblioteca", () => ({ medirUploadDeFoto: m.verificar }));
vi.mock("@/lib/channels/marketing/media-inspector", () => ({
  computeAspectRatioLabel: (w: number, h: number) => w === 1080 && h === 1920 ? "9:16" : null,
  validateExternalMediaUrl: m.validarURL, assertOrganizationStoragePath: vi.fn(),
}));
vi.mock("@/lib/marketing/queries", () => ({}));
vi.mock("@/lib/marketing/report-schedule", () => ({}));
vi.mock("@/lib/email/roteador", () => ({}));
vi.mock("@/lib/marketing/external-links", () => ({}));
vi.mock("@/lib/marketing/interactions", () => ({}));
vi.mock("@/lib/channels/marketing/store", () => ({}));
vi.mock("@/app/app/marketing/_lib/context", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createSignedMediaUploadAction, registerMediaAssetAction } from "./actions";

const org = "693bea27-3924-4987-8bcd-6434c6187a33";
const marca = "1e2ee004-a30c-4445-a577-1a82e3518499";
const outra = "8b61cbf3-af4d-4dda-97ce-6efba70d05a4";
const hash = "ab".repeat(32);
const caminho = org + "/marketing/2026-12-28/237dfd53-07df-4262-aa4f-a0460394d27f.jpg";
const pedido = { orgIdDaAba: org, brandId: marca, fileName: "foto.mp4", mimeType: "image/jpeg", fileSizeBytes: 120 };
const foto = {
  orgIdDaAba: org, brandId: marca, mimeType: "image/jpeg", fileSizeBytes: 120, sourceKind: "upload",
  title: "Imagem simulada", mediaType: "image", storageBucket: "whatsapp-media", storagePath: caminho,
};
const db = {
  storage: { from: vi.fn(() => ({ createSignedUploadUrl: m.sign, createSignedUrl: m.preview })) },
  from(table: string) {
    if (table === "marketing_brands") return {
      select() { return this; },
      eq(k: string, v: string) { m.filtro(k, v); return this; },
      maybeSingle: m.marca, limit: m.lista,
    };
    if (table === "marketing_media_assets") return { insert: m.insert };
    throw new Error("Tabela inesperada");
  },
};
beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockResolvedValue({ ok: true, user: { id: outra }, org: { orgId: org } });
  m.support.mockReturnValue(null);
  m.lista.mockReset();
  m.db.mockReturnValue(db);
  m.marca.mockResolvedValue({ data: { id: marca, organization_id: org } });
  m.drive.mockResolvedValue(true);
  m.verificar.mockResolvedValue({ sha256: hash, medidas: null });
  m.sign.mockImplementation((path: string) => ({
    data: { path, signedUrl: "https://storage.invalid/upload", token: "simulado" },
  }));
  m.preview.mockResolvedValue({ data: { signedUrl: "https://storage.invalid/previa" } });
  m.insert.mockImplementation((row: unknown) => ({
    select: () => ({ single: () => ({ data: row }) }),
  }));
});

describe("Permissão da importação local de carrossel", () => {
  const carrosselLocal = { usuarioIdDaAba: outra };
  const assinar = () => createSignedMediaUploadAction({ ...pedido, brandId: null, carrosselLocal });
  const registrar = () => registerMediaAssetAction({ ...foto, brandId: null, carrosselLocal });

  it("recusa outra sessão gerente da mesma empresa nas duas etapas", async () => {
    m.auth.mockResolvedValue({ ok: true, user: { id: "845852f1-7623-4ec0-a078-8634ed95d75b" }, org: { orgId: org } });
    expect((await assinar()).ok).toBe(false);
    expect((await registrar()).ok).toBe(false);
    expect(m.db).not.toHaveBeenCalled();
    expect(m.sign).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });

  it.each([
    { caso: "há marca", resposta: { data: [{ id: marca }], error: null } },
    { caso: "erro", resposta: { data: [], error: { message: "falha" } } },
    { caso: "sem dados", resposta: { data: null, error: null } },
  ])("sem marca selecionada, recusa nas duas etapas se $caso", async ({ resposta }) => {
    m.lista.mockResolvedValue(resposta);
    expect((await assinar()).ok).toBe(false);
    expect((await registrar()).ok).toBe(false);
    expect(m.lista).toHaveBeenCalledTimes(2);
    expect(m.filtro).toHaveBeenCalledWith("organization_id", org);
    expect(m.sign).not.toHaveBeenCalled();
    expect(m.verificar).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("aceita ausência confirmada e verifica de novo ao cadastrar", async () => {
    m.lista.mockResolvedValue({ data: [], error: null });
    const res = await assinar();
    if (!res.ok) throw new Error(res.error);
    expect((await registerMediaAssetAction({
      ...foto, brandId: null, carrosselLocal, storagePath: res.data.storagePath,
    })).ok).toBe(true);
    expect(m.lista).toHaveBeenCalledTimes(2);
    expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({ brand_id: null, created_by: outra }));
  });
});

describe("Biblioteca e aprovação pelo Drive", () => {
  it("recusa clientes sem a empresa da aba antes de abrir o cliente administrativo", async () => {
    const semAba = { ...pedido };
    Reflect.deleteProperty(semAba, "orgIdDaAba");
    const resposta = { ok: false, error: "Confira a empresa e a marca antes de enviar a mídia." };
    expect(await createSignedMediaUploadAction(semAba)).toEqual(resposta);
    expect(await registerMediaAssetAction({ ...foto, orgIdDaAba: undefined })).toEqual(resposta);
    expect(m.db).not.toHaveBeenCalled();
    expect(m.sign).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });
  it("recusa uma aba anterior mesmo sem marca ou caminho da empresa antiga", async () => {
    m.drive.mockResolvedValue(false);
    m.auth.mockResolvedValue({ ok: true, user: { id: outra }, org: { orgId: outra } });
    const imagem = { orgIdDaAba: org, brandId: null, title: foto.title, mediaType: "image", mimeType: "image/jpeg" };
    expect((await createSignedMediaUploadAction({ ...pedido, brandId: null })).ok).toBe(false);
    expect((await registerMediaAssetAction({
      ...imagem, sourceKind: "external_url", publicUrl: "https://storage.invalid/a.jpg",
    })).ok).toBe(false);
    expect((await registerMediaAssetAction({
      ...imagem, sourceKind: "estudio_export", estudioExportRef: "exportacao-simulada",
    })).ok).toBe(false);
    expect(m.db).not.toHaveBeenCalled();
    expect(m.sign).not.toHaveBeenCalled();
    expect(m.validarURL).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
  it("recusa o cadastro se a troca de empresa ocorrer depois da assinatura", async () => {
    const autorizacao = await createSignedMediaUploadAction({ ...pedido, brandId: null });
    if (!autorizacao.ok) throw new Error(autorizacao.error);
    m.auth.mockResolvedValue({ ok: true, user: { id: outra }, org: { orgId: outra } });
    expect(await registerMediaAssetAction({
      ...foto, brandId: null, storagePath: autorizacao.data.storagePath,
    })).toEqual({ ok: false, error: "Confira a empresa e a marca antes de enviar a mídia." });
    expect(m.sign).toHaveBeenCalledOnce();
    expect(m.db).toHaveBeenCalledOnce();
    expect(m.verificar).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
    expect(m.preview).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
  it("mantém o cadastro sem marca na empresa correta", async () => {
    m.lista.mockRejectedValue(new Error("A importação comum não depende da listagem de marcas."));
    const autorizacao = await createSignedMediaUploadAction({ ...pedido, brandId: null });
    if (!autorizacao.ok) throw new Error(autorizacao.error);
    const res = await registerMediaAssetAction({ ...foto, brandId: null, storagePath: autorizacao.data.storagePath });
    expect(res.ok).toBe(true);
    expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({ organization_id: org, brand_id: null }));
  });
  it.each([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"]] as const)(
    "usa a extensão do tipo autorizado para %s e confere o conteúdo antes da gravação",
    async (mimeType, ext) => {
      const assinado = await createSignedMediaUploadAction({ ...pedido, mimeType });
      expect(assinado.ok).toBe(true);
      if (!assinado.ok) throw new Error(assinado.error);
      const { bucket, storagePath } = assinado.data;
      expect(bucket).toBe("whatsapp-media");
      expect(storagePath).toMatch(new RegExp("^" + org + "/marketing/\\d{4}-\\d\\d-\\d\\d/[a-f0-9-]{36}\\." + ext + "$"));
      const resposta = await registerMediaAssetAction({ ...foto, mimeType, storagePath });
      expect(resposta).toMatchObject({ ok: true, data: { previewUrl: "https://storage.invalid/previa" } });
      expect(m.auth).toHaveBeenCalledWith("manager");
      expect(m.verificar).toHaveBeenCalledWith(db, org, storagePath, mimeType, 120);
      expect(m.insert).toHaveBeenCalledOnce();
      expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({
        organization_id: org, brand_id: marca, storage_path: storagePath,
        storage_bucket: bucket, sha256_hash: hash, source_kind: "upload",
      }));
      expect(m.audit).toHaveBeenCalledOnce();
    },
  );
  it("cadastra e devolve as dimensões aferidas no arquivo em vez dos números do navegador", async () => {
    m.verificar.mockResolvedValueOnce({ sha256: hash, medidas: { width: 1080, height: 1920 } });
    const res = await registerMediaAssetAction({ ...foto, width: 512, height: 512, aspectRatio: "1:1" });
    expect(res).toMatchObject({ ok: true, data: { width: 1080, height: 1920 } });
    expect(m.verificar).toHaveBeenCalledTimes(1);
    expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({
      width: 1080, height: 1920, aspect_ratio: "9:16", sha256_hash: hash,
    }));
  });
  it.each(["image/gif", "application/pdf", "video/mp4", "video/webm", "video/quicktime"])(
    "não concede a assinatura de %s no Drive",
    async (mimeType) => {
      expect((await createSignedMediaUploadAction({ ...pedido, mimeType })).ok).toBe(false);
      expect(m.sign).not.toHaveBeenCalled();
    },
  );
  it("recusa o caminho trocado pelo serviço de armazenamento", async () => {
    m.sign.mockResolvedValueOnce({ data: { path: caminho, signedUrl: "https://storage.invalid/", token: "outro" } });
    expect((await createSignedMediaUploadAction(pedido)).ok).toBe(false);
  });
  it("conserva o upload de vídeo no fluxo sem Drive e relê o modo antes da inclusão", async () => {
    m.drive.mockResolvedValueOnce(false);
    const res = await createSignedMediaUploadAction({ ...pedido, mimeType: "video/mp4" });
    if (!res.ok) throw new Error(res.error);
    const video = { ...foto, mediaType: "video", mimeType: "video/mp4", storagePath: res.data.storagePath };
    expect((await registerMediaAssetAction(video)).ok).toBe(false);
    expect(m.insert).not.toHaveBeenCalled();
    m.drive.mockResolvedValueOnce(false);
    expect((await registerMediaAssetAction(video)).ok).toBe(true);
    expect(m.verificar).not.toHaveBeenCalled();
    expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({ sha256_hash: null, media_type: "video" }));
  });
  it.each([
    { width: 1080 }, { height: 1920 }, { width: 0, height: 1920 },
    { width: 1080, height: 32769 }, { width: 9.5, height: 16 },
  ])("confere o par da foto por URL no servidor antes da consulta de segurança %#", async (medidas) => {
    m.drive.mockResolvedValue(false);
    const resposta = await registerMediaAssetAction({
      orgIdDaAba: org, title: foto.title, mediaType: "image", mimeType: "image/jpeg",
      sourceKind: "external_url", publicUrl: "https://storage.invalid/a.jpg", ...medidas,
    });
    expect(resposta.ok).toBe(false);
    expect(m.validarURL).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });

  it.each([0, 8_000_000, 8_000_001])("grava a dimensão declarada sem fingir que leu o conteúdo ou tamanho da URL (%s)", async (peso) => {
    m.drive.mockResolvedValueOnce(false);
    const link = "https://storage.invalid/exemplo.png";
    m.validarURL.mockResolvedValueOnce(link);
    const resposta = await registerMediaAssetAction({
      orgIdDaAba: org, title: foto.title, mediaType: "image", mimeType: "image/png",
      sourceKind: "external_url", publicUrl: link, width: 1080, height: 1920, aspectRatio: "1:1",
      ...(peso ? { fileSizeBytes: peso } : {}),
    });
    expect(resposta.ok).toBe(true);
    expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({
      source_kind: "external_https", external_url: link, storage_path: null, sha256_hash: null,
      size_bytes: peso, width: 1080, height: 1920, aspect_ratio: "9:16",
    }));
    expect(m.validarURL).toHaveBeenCalledExactlyOnceWith(link);
    expect(m.verificar).not.toHaveBeenCalled();
    expect(m.preview).not.toHaveBeenCalled();
  });
  it("não consulta uma URL externa quando o Drive está ativo", async () => {
    const url = { orgIdDaAba: org, title: foto.title, mediaType: "image", mimeType: "image/jpeg", sourceKind: "external_url",
      publicUrl: "https://storage.invalid/a.jpg" };
    expect((await registerMediaAssetAction(url)).ok).toBe(false);
    expect(m.drive).toHaveBeenCalledWith(db, org);
    expect(m.validarURL).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });
  it.each([
    { fileSizeBytes: 8 * 1024 * 1024 + 1 }, { fileSizeBytes: 0 }, { orgIdDaAba: outra },
    { storagePath: outra + "/marketing/imagem.jpg" }, { storageBucket: "outro" }, { storagePath: null },
    { publicUrl: "https://storage.invalid/outra.jpg" }, { parentAssetId: outra },
    { drive_version: "anterior" }, { sha256_hash: hash }, { estudioExportRef: "outra" },
    { mediaType: "video" }, { mimeType: "image/png" }, { sourceKind: "external_url" },
  ])("não cadastra uma origem inválida ou ambígua %#", async (dados) => {
    expect((await registerMediaAssetAction({ ...foto, ...dados })).ok).toBe(false);
    expect(m.insert).not.toHaveBeenCalled();
    expect(m.verificar).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
  it("recusa empresa trocada, limite excedido e marca alheia antes da assinatura", async () => {
    expect((await createSignedMediaUploadAction({ ...pedido, orgIdDaAba: outra })).ok).toBe(false);
    expect((await createSignedMediaUploadAction({ ...pedido, fileSizeBytes: 8 * 1024 * 1024 + 1 })).ok).toBe(false);
    m.marca.mockResolvedValue({ data: { id: marca, organization_id: outra } });
    expect((await createSignedMediaUploadAction(pedido)).ok).toBe(false);
    expect((await registerMediaAssetAction(foto)).ok).toBe(false);
    expect(m.sign).not.toHaveBeenCalled();
    expect(m.verificar).not.toHaveBeenCalled();
  });
  it("preserva a restrição de papel e o bloqueio de suporte", async () => {
    m.auth.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: false });
    expect((await createSignedMediaUploadAction(pedido)).ok).toBe(false);
    expect((await registerMediaAssetAction(foto)).ok).toBe(false);
    m.support.mockReturnValue("Suporte sem escrita.");
    expect((await createSignedMediaUploadAction(pedido)).ok).toBe(false);
    expect((await registerMediaAssetAction(foto)).ok).toBe(false);
    expect(m.db).not.toHaveBeenCalled();
  });
  it("não insere imagem rejeitada por bytes nem recibo de hash inválido", async () => {
    m.verificar.mockRejectedValueOnce(new Error("bytes inválidos")).mockResolvedValueOnce("inválido");
    expect((await registerMediaAssetAction(foto)).ok).toBe(false);
    expect((await registerMediaAssetAction(foto)).ok).toBe(false);
    expect(m.insert).not.toHaveBeenCalled();
  });
  it("não declara sucesso sem o recibo de gravação idêntico", async () => {
    m.insert.mockImplementationOnce((row: Record<string, unknown>) => ({
      select: () => ({ single: () => ({ data: { ...row, sha256_hash: null } }) }),
    }));
    expect((await registerMediaAssetAction(foto)).ok).toBe(false);
    expect(m.insert).toHaveBeenCalledOnce();
    expect(m.audit).not.toHaveBeenCalled();
    expect(m.preview).not.toHaveBeenCalled();
  });
  it("não perde o recibo legítimo se a prévia não puder ser assinada", async () => {
    m.preview.mockRejectedValueOnce(new Error("indisponível"));
    expect(await registerMediaAssetAction(foto)).toMatchObject({ ok: true, data: { previewUrl: null } });
    expect(m.insert).toHaveBeenCalledOnce();
  });
});
