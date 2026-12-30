// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enviarCarrossel, type CarrosselLido } from "./enviar-carrossel";

const a = vi.hoisted(() => ({ assinar: vi.fn(), cadastrar: vi.fn(), put: vi.fn() }));
vi.mock("@/app/app/marketing/actions", () => ({
  createSignedMediaUploadAction: a.assinar,
  registerMediaAssetAction: a.cadastrar,
}));

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const escopo = { orgIdDaAba: id(100), usuarioIdDaAba: id(300), brandId: id(200) };
const naAcao = { orgIdDaAba: id(100), brandId: id(200), carrosselLocal: { usuarioIdDaAba: id(300) } };
const base = "https://midia.example.invalid/storage/v1/object/";
const caminho = (n: number) => id(100) + "/marketing/2027-01-01/" + id(n) + ".jpg";
const previa = (n: number) => base + "sign/whatsapp-media/" + caminho(n) + "?token=simulado";
function assinatura(n: number) {
  return {
    bucket: "whatsapp-media",
    storagePath: caminho(n),
    signedUploadUrl: base + "upload/sign/whatsapp-media/" + caminho(n) + "?token=simulado",
    token: "simulado",
  };
}

function dados(): CarrosselLido {
  return {
    titulo: "A01 — Exemplo", legenda: "Texto para revisão",
    fotos: [1, 2, 3, 4].map((n) => new File([String(n)], "0" + n + "-foto.jpg", { type: "image/jpeg" })),
    dimensoes: [1, 2, 3, 4].map(() => ({ width: 1080, height: 1350 })),
  };
}
beforeEach(() => {
  vi.stubGlobal("fetch", a.put);
  let n = 0;
  let salvo = 0;
  a.assinar.mockImplementation(async () => ({ ok: true, data: assinatura(++n) }));
  a.put.mockResolvedValue({ ok: true });
  a.cadastrar.mockImplementation(async () => ({
    ok: true, data: { assetId: id(++salvo + 10), previewUrl: previa(salvo) },
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe("Envio do carrossel local para a biblioteca privada", () => {
  it("mantém ordem, escopo e uma mídia por vez, sem gravar URLs nas referências", async () => {
    const entrada = dados();
    const { signal } = new AbortController();
    const saida = await enviarCarrossel(entrada, escopo, signal);
    expect(saida).toHaveLength(4);
    for (const [i, foto] of entrada.fotos.entries()) {
      const n = i + 1;
      expect(a.assinar).toHaveBeenNthCalledWith(n, {
        ...naAcao, fileName: foto.name, mimeType: "image/jpeg", fileSizeBytes: foto.size,
      });
      expect(a.put).toHaveBeenNthCalledWith(n, assinatura(n).signedUploadUrl, expect.objectContaining({
        body: foto, signal, credentials: "omit", redirect: "error", method: "PUT",
      }));
      expect(a.cadastrar).toHaveBeenNthCalledWith(n, expect.objectContaining({
        ...naAcao, sourceKind: "upload", storageBucket: "whatsapp-media", storagePath: caminho(n),
        mimeType: "image/jpeg", mediaType: "image", fileSizeBytes: foto.size, ...entrada.dimensoes[i],
      }));
      if (i > 0) expect(a.cadastrar.mock.invocationCallOrder[i - 1]!).toBeLessThan(a.assinar.mock.invocationCallOrder[i]!);
      expect(saida[i]).toEqual({
        id: id(11 + i), previa: previa(n), referencia: {
          asset_id: id(11 + i), type: "image", mime_type: "image/jpeg", order: i, ...entrada.dimensoes[i],
        },
      });
    }
    expect(JSON.stringify(saida.map((x) => x.referencia))).not.toContain("token");
  });

  it("recusa o contexto sem usuário válido da aba antes de assinar", async () => {
    const invalido = { ...escopo, usuarioIdDaAba: "" };
    await expect(enviarCarrossel(dados(), invalido, new AbortController().signal)).rejects.toThrow();
    expect(a.assinar).not.toHaveBeenCalled();
    expect(a.put).not.toHaveBeenCalled();
    expect(a.cadastrar).not.toHaveBeenCalled();
  });

  it.each([
    { bucket: "public" },
    { storagePath: caminho(1).replace(id(100), id(101)) },
    { signedUploadUrl: assinatura(2).signedUploadUrl },
    { signedUploadUrl: assinatura(1).signedUploadUrl.replace("https:", "http:") },
    { token: "incorreto" },
  ])("recusa assinatura divergente antes do PUT, exemplo %#", async (troca) => {
    a.assinar.mockResolvedValueOnce({ ok: true, data: { ...assinatura(1), ...troca } });
    await expect(enviarCarrossel(dados(), escopo, new AbortController().signal)).rejects.toThrow();
    expect(a.put).not.toHaveBeenCalled();
    expect(a.cadastrar).not.toHaveBeenCalled();
  });

  it("não continua quando a conta perde permissão", async () => {
    a.assinar.mockResolvedValueOnce({ ok: false, error: "recusado" });
    await expect(enviarCarrossel(dados(), escopo, new AbortController().signal)).rejects.toThrow();
    expect(a.put).not.toHaveBeenCalled();
  });

  it("rejeita a ordem invertida antes de solicitar uma assinatura", async () => {
    const entrada = dados();
    entrada.fotos.reverse();
    await expect(enviarCarrossel(entrada, escopo, new AbortController().signal)).rejects.toThrow();
    expect(a.assinar).not.toHaveBeenCalled();
  });

  it("recusa o nome longo da última foto antes da primeira assinatura", async () => {
    const entrada = dados();
    entrada.fotos[3] = new File(["4"], "04-" + "a".repeat(194) + ".jpg", { type: "image/jpeg" });
    await expect(enviarCarrossel(entrada, escopo, new AbortController().signal)).rejects.toThrow();
    expect(a.assinar).not.toHaveBeenCalled();
  });

  it("interrompe os cadastros e não anexa o conjunto quando o segundo PUT falha", async () => {
    a.put.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
    await expect(enviarCarrossel(dados(), escopo, new AbortController().signal)).rejects.toThrow();
    expect(a.cadastrar).toHaveBeenCalledTimes(1);
    expect(a.assinar).toHaveBeenCalledTimes(2);
  });

  it("interrompe na primeira confirmação ausente", async () => {
    a.cadastrar.mockResolvedValueOnce({ ok: false, error: "sem recibo" });
    await expect(enviarCarrossel(dados(), escopo, new AbortController().signal)).rejects.toThrow();
    expect(a.put).toHaveBeenCalledTimes(1);
  });

  it("não aceita o mesmo ativo duas vezes", async () => {
    a.cadastrar.mockResolvedValue({ ok: true, data: { assetId: id(1), previewUrl: null } });
    await expect(enviarCarrossel(dados(), escopo, new AbortController().signal)).rejects.toThrow();
    expect(a.cadastrar).toHaveBeenCalledTimes(2);
  });

  it("não usa prévia de outra mídia nem grava seu endereço", async () => {
    a.cadastrar.mockResolvedValueOnce({ ok: true, data: { assetId: id(88), previewUrl: previa(7) } });
    const recibos = await enviarCarrossel(dados(), escopo, new AbortController().signal);
    expect(recibos[0]?.previa).toBeNull();
  });

  it("cancela no retorno de uma assinatura se a aba mudou", async () => {
    const controle = new AbortController();
    a.assinar.mockImplementationOnce(async () => {
      controle.abort();
      return { ok: true, data: assinatura(1) };
    });
    await expect(enviarCarrossel(dados(), escopo, controle.signal)).rejects.toThrow();
    expect(a.put).not.toHaveBeenCalled();
  });
});
