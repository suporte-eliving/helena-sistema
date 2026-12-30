// @vitest-environment node
import { createHash } from "node:crypto";
import { ReadableStream } from "node:stream/web";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketingMediaReference } from "./contracts";
import { MediaInspectionError, resolveMediaForDelivery } from "./media-inspector";

const config = vi.hoisted(() => ({ NEXT_PUBLIC_SUPABASE_URL: "https://arquivos.invalid" }));
vi.mock("@/lib/env", () => ({ env: config }));
vi.mock("@/lib/marketing/drive", () => ({ readDriveAsset: vi.fn() }));
vi.mock("@/lib/marketing/drive-delivery", () => ({ createDriveDeliveryUrl: vi.fn() }));
vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({ assertUrlDeMidiaSegura: vi.fn() }));

const origem = "https://arquivos.invalid";
const empresa = "empresa";
const marca = "marca";
const id = "9647384a-0431-478e-8253-236353818a95";
const caminho = empresa + "/marketing/2026-12-22/" + id + ".jpg";
const mensal = empresa + "/marketing/2026-12/" + id + "-arquivo.jpg";
const bucket = "whatsapp-media";
const objeto = "/storage/v1/object/sign/" + bucket + "/";
const link = (f: string, base = origem) => base + objeto + f + "?token=abc.def.ghi";
const jpeg = Buffer.from("ffd8ffc0000b080546043801011100ffda0008010100003f0001ffd9", "hex");
const trocada = Buffer.from(jpeg);
trocada[trocada.length - 3] = 2; // mesmo tamanho, assinatura e dimensões
const ref: MarketingMediaReference = { type: "image", asset_id: id };
const cadastro = {
  id, organization_id: empresa, brand_id: marca, media_type: "image", source_kind: "upload",
  storage_path: caminho, storage_bucket: bucket, archived_at: null, mime_type: "image/jpeg",
  alt_text: null, width: 1080, height: 1350, duration_seconds: null, size_bytes: jpeg.length,
  sha256_hash: createHash("sha256").update(jpeg).digest("hex"), updated_at: "2026-12-23",
  external_url: null, thumbnail_storage_path: null, thumbnail_url: null, estudio_export_ref: null,
  estudio_project_id: null, parent_asset_id: null, target_network_variant: null, drive_file_id: null,
  drive_version: null, drive_source_revision: null,
};

function preparar(opcoes: {
  drive?: boolean;
  arquivo?: Buffer | null;
  url?: string;
  dados?: Record<string, unknown>;
  capa?: boolean;
  suspensa?: boolean;
  falhaAssinatura?: boolean;
} = {}) {
  const foto = { ...cadastro, ...opcoes.dados };
  const video = { ...cadastro, id: "video", media_type: "video", mime_type: "video/mp4",
    storage_path: empresa + "/marketing/filme.mp4", thumbnail_storage_path: caminho };
  const download = vi.fn((f: string) => ({
    asStream: async () => {
      if (opcoes.arquivo === null || f !== foto.storage_path) return { error: new Error("ausente"), data: null };
      const bytes = opcoes.arquivo ?? jpeg;
      return { error: null, data: new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(bytes.subarray(0, 4)); c.enqueue(bytes.subarray(4)); c.close(); },
      }) };
    },
  }));
  const assinar = vi.fn(async (f: string) => {
    if (opcoes.falhaAssinatura) throw new Error("resposta privada " + link(f));
    return { data: { signedUrl: opcoes.url ?? link(f) }, error: null };
  });
  const db = {
    from(tabela: string) {
      const filtros: Record<string, unknown> = {};
      const q = {
        select: () => q,
        eq(coluna: string, valor: unknown) { filtros[coluna] = valor; return q; },
        is(coluna: string, valor: unknown) { filtros[coluna] = valor; return q; },
        async maybeSingle() {
          if (tabela === "marketing_drive_sources") return { data: opcoes.drive ? { organization_id: empresa } : null };
          if (tabela === "organizations") return { data: { status: opcoes.suspensa ? "suspended" : "active" } };
          if (tabela !== "marketing_media_assets" || filtros.organization_id !== empresa ||
              filtros.archived_at !== null) return { data: null, error: new Error("escopo") };
          return { data: opcoes.capa && filtros.id === "video" ? video : foto, error: null };
        },
      };
      return q;
    },
    storage: { from(b: string) {
      if (b !== bucket) throw new Error("bucket");
      return { download, createSignedUrl: assinar };
    } },
  } as unknown as SupabaseClient;
  const resolver = (item: MarketingMediaReference = ref) => resolveMediaForDelivery(db, empresa, item, marca);
  return { resolver, assinar, download };
}

const rede = vi.fn<typeof fetch>();
beforeEach(() => {
  config.NEXT_PUBLIC_SUPABASE_URL = origem;
  rede.mockReset();
  vi.stubGlobal("fetch", rede);
});
afterEach(() => {
  vi.unstubAllGlobals();
  expect(rede).not.toHaveBeenCalled();
});

describe("Confiança no endereço de leitura do Storage", () => {
  it.each([
    "assinada", "", objeto + caminho + "?token=x", link(caminho, "http://arquivos.invalid"),
    link(caminho, "https://outra.invalid"), link(caminho, "https://arquivos.invalid:9443"),
    link(caminho, "https://usuario@arquivos.invalid"), link(caminho, "https://127.0.0.1"),
    link(caminho).replace("/object/sign/", "/object/public/"),
    link(caminho).replace("/object/sign/", "/object/upload/sign/"),
    link(caminho).replace(bucket, "social-media"), link(caminho.replace("empresa/", "outra/")),
    link(caminho.replace(id, "outra")), link("pasta/../" + caminho), link(caminho.replace("/", "%2f")),
    link(caminho).split("?")[0]!, link(caminho).replace("abc.def.ghi", ""),
    link(caminho).replace("abc.def.ghi", "%20"), link(caminho) + "&token=outro",
    link(caminho) + "&download=1", link(caminho) + "#fragmento",
  ])("recusa antes do transporte o endereço divergente %#", async (url) => {
    const { resolver, assinar } = preparar({ url });
    await expect(resolver()).rejects.toThrow(MediaInspectionError);
    expect(assinar).toHaveBeenCalledExactlyOnceWith(caminho, 86400);
  });

  it.each([false, true])("aceita base pública com prefixo e porta, Drive %s", async (drive) => {
    const base = origem + ":9443/proxy";
    config.NEXT_PUBLIC_SUPABASE_URL = base + "/";
    const url = link(caminho, base);
    const { resolver, assinar, download } = preparar({ drive, url });
    await expect(resolver()).resolves.toMatchObject({ assetId: id, url, sizeBytes: jpeg.length });
    expect(download).toHaveBeenCalledTimes(1);
    expect(assinar).toHaveBeenCalledExactlyOnceWith(caminho, 86400);
    expect(download.mock.invocationCallOrder[0]!).toBeLessThan(assinar.mock.invocationCallOrder[0]!);
  });

  it("recusa outro objeto também no Drive", async () => {
    const { resolver, assinar } = preparar({ drive: true, url: link("empresa/marketing/outra.jpg") });
    await expect(resolver()).rejects.toThrow(MediaInspectionError);
    expect(assinar).toHaveBeenCalledTimes(1);
  });

  it("retira o endereço temporário do erro do serviço", async () => {
    const { resolver } = preparar({ falhaAssinatura: true });
    await expect(resolver()).rejects.toMatchObject({
      code: "marketing_midia_invalida",
      message: "Não foi possível assinar o arquivo de mídia no armazenamento para publicação.",
    });
  });
});

describe("Upload cadastrado e capa", () => {
  it.each([false, true])("interrompe antes da assinatura se o arquivo mudou ou desapareceu, Drive %s", async (drive) => {
    for (const arquivo of [null, trocada, jpeg.subarray(0, -1), Buffer.concat([jpeg, jpeg])]) {
      const { resolver, download, assinar } = preparar({ drive, arquivo });
      await expect(resolver()).rejects.toThrow(MediaInspectionError);
      expect(download).toHaveBeenCalledTimes(1);
      expect(assinar).not.toHaveBeenCalled();
    }
  });

  it("nega empresa suspensa antes do download", async () => {
    const { resolver, download, assinar } = preparar({ suspensa: true });
    await expect(resolver()).rejects.toThrow(MediaInspectionError);
    expect(download).not.toHaveBeenCalled();
    expect(assinar).not.toHaveBeenCalled();
  });

  it("preserva o formato mensal da API e confere o hash quando registrado", async () => {
    const dados = { storage_path: mensal };
    const item = { type: "image" as const, storage_path: mensal };
    const valido = preparar({ dados });
    await expect(valido.resolver(item)).resolves.toMatchObject({ url: link(mensal), sourceKind: "storage" });
    const alterado = preparar({ dados, arquivo: trocada });
    await expect(alterado.resolver(item)).rejects.toThrow(MediaInspectionError);
    expect(alterado.assinar).not.toHaveBeenCalled();
  });

  it("preserva imagem histórica sem hash e não assina arquivo ausente ou vazio", async () => {
    const dados = { storage_path: mensal, sha256_hash: null, size_bytes: 0 };
    await expect(preparar({ dados }).resolver()).resolves.toMatchObject({ url: link(mensal) });
    for (const arquivo of [null, Buffer.alloc(0)]) {
      const { resolver, assinar } = preparar({ dados, arquivo });
      await expect(resolver()).rejects.toThrow(MediaInspectionError);
      expect(assinar).not.toHaveBeenCalled();
    }
  });

  it("nega a capa alterada ou o endereço da capa trocado antes de assinar o vídeo", async () => {
    const item: MarketingMediaReference = { type: "video", asset_id: "video" };
    const alterada = preparar({ capa: true, arquivo: trocada });
    await expect(alterada.resolver(item)).rejects.toThrow(MediaInspectionError);
    expect(alterada.assinar).not.toHaveBeenCalled();
    const outra = preparar({ capa: true, url: link("empresa/marketing/outra.jpg") });
    await expect(outra.resolver(item)).rejects.toThrow(MediaInspectionError);
    expect(outra.assinar).toHaveBeenCalledExactlyOnceWith(caminho, 86400);
  });
});
