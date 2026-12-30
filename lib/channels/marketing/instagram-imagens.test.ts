// @vitest-environment node
import { createHash } from "node:crypto";
import { ReadableStream } from "node:stream/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { validateDriveMediaReferences } from "@/lib/marketing/drive-mode";
import type { FotoMedida } from "@/lib/marketing/foto-da-biblioteca";
import { estudioMarketingAssetIdentity } from "./arquivo-do-estudio";
import { validarFotosInstagram } from "./validar-fotos-instagram";
import { resolveMediaForDelivery } from "./media-inspector";
import { formatarImagensInstagram, formatoDeFotosDoDestino, impedimentoDoFormatoInstagram } from "./instagram-imagens";
import { dispatchDelivery, fetchDeliveryMetrics, pollDelivery, type PublishMediaInput } from "./publisher";
import { resolveEffectiveTargetPayload, type Delivery, type MarketingDraft } from "./workflow-model";

vi.mock("@/lib/channels/zernio/credentials", () => ({ zernioBaseUrl: () => "https://api.invalid" }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: "https://arquivos.invalid" } }));
vi.mock("@/lib/marketing/drive", () => ({ readDriveAsset: vi.fn() }));
vi.mock("@/lib/marketing/drive-delivery", () => ({ createDriveDeliveryUrl: vi.fn() }));
vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({ assertUrlDeMidiaSegura: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

const alvo = {
  connection_id: "11111111-1111-4111-8111-111111111111",
  destination_id: "conta",
  platform: "instagram",
  provider: "zernio",
  account_type: "business",
} as const;
const entrega: Delivery = {
  ...alvo, id: "33333333-3333-4333-8333-333333333333", post_id: "post", revision: 2,
  organization_id: "empresa", status: "sending", created_at: "2026-01-01T00:00:00Z",
  remote_id: null, permalink: null, error: null, metrics: null, metrics_at: null,
};
const asset = "22222222-2222-4222-8222-222222222222";
const ref = { type: "image" as const, asset_id: asset };
const versao: MarketingDraft = { title: "Foto", content: "", targets: [alvo], media_items: [ref] };
const foto: PublishMediaInput = {
  type: "image", url: "https://arquivos.invalid/foto.jpeg", mimeType: "image/jpeg",
  assetId: asset, width: 1080, height: 1350, sizeBytes: 8_000_000,
};
const efetivo = resolveEffectiveTargetPayload(versao, alvo);

describe("Formato de imagens do Instagram", () => {
  it("restringe os formatos de foto pelo destino, sem depender do tipo de conta", () => {
    const formato = formatoDeFotosDoDestino({ provider: "zernio", platform: "instagram" });
    expect(formato?.aceita("feed", 1)).toBe(true);
    expect(formato?.aceita("feed", 2)).toBe(true);
    expect(formato?.aceita("story", 1)).toBe(true);
    expect(formato?.aceita("story", 2)).toBe(false);
    expect(formato?.aceita("reel", 1)).toBe(false);
    expect(formato?.impedimento(efetivo)).toBeNull();
    expect(formato?.impedimento({ ...efetivo, contentType: "reel" })).toMatch(/Reel exige vídeo/);
    expect(formatoDeFotosDoDestino({ provider: "zernio", platform: "facebook" })).toBeNull();
    expect(formatoDeFotosDoDestino({ provider: "maton", platform: "instagram" })).toBeNull();
  });

  it("mostra o impedimento no idioma da revisão e mantém a regra do servidor", () => {
    const semFotos = { ...efetivo, mediaItems: [] };
    const original = "As fotos disponíveis não correspondem à versão aprovada. Revise a seleção.";
    expect(impedimentoDoFormatoInstagram(semFotos)).toBe(original);
    expect(impedimentoDoFormatoInstagram(semFotos, (texto) =>
      texto === original ? "Revise las fotos." : texto,
    )).toBe("Revise las fotos.");
    expect(impedimentoDoFormatoInstagram(efetivo, () => "erro")).toBeNull();
  });

  it.each([[9, 16], [1080, 1350], [1080, 1080], [1910, 1000]])(
    "aceita %i × %i sem alterar o enquadramento ou a URL", (width, height) => {
      expect(formatarImagensInstagram(efetivo, [{ ...foto, width, height }])).toMatchObject({
        mediaItems: [{ type: "image", url: foto.url }],
      });
    },
  );

  it.each([
    { width: 0 }, { height: 0 }, { width: 1911, height: 1000 }, { width: 8, height: 16 },
    { sizeBytes: 8_000_001 }, { sizeBytes: 0 }, { assetId: "outro" }, { mimeType: "image/gif" },
    { url: "https://arquivos.invalid/arte.webp" }, { url: "https://arquivos.invalid/arte.png" },
    { altText: "a".repeat(1001) },
  ])("recusa metadados incompatíveis no arquivo %#", (mudanca) => {
    expect(typeof formatarImagensInstagram(efetivo, [{ ...foto, ...mudanca }])).toBe("string");
  });

  it("recusa origens ambíguas, alterações da versão e legenda longa", () => {
    for (const mudanca of [
      { url: foto.url }, { storage_path: "empresa/outra.jpeg" }, { estudio_export_ref: "export" },
      { drive_version: "video" }, { width: 540 }, { height: 600 }, { mime_type: "image/png" },
    ]) {
      const destino = { ...efetivo, mediaItems: [{ ...ref, ...mudanca }] };
      expect(typeof formatarImagensInstagram(destino, [foto])).toBe("string");
    }
    expect(typeof formatarImagensInstagram({ ...efetivo, content: "a".repeat(2201) }, [foto])).toBe("string");
    const outraUrl = { type: "image" as const, url: "https://arquivos.invalid/outra.jpeg" };
    expect(typeof formatarImagensInstagram({ ...efetivo, mediaItems: [outraUrl] }, [foto])).toBe("string");
  });

  it("mantém a ordem e a descrição de cada foto no carrossel e respeita a matriz local", () => {
    const outra = { ...foto, assetId: "b", url: "https://arquivos.invalid/b.jpeg" };
    const destino = { ...efetivo, mediaItems: [
      { ...ref, alt_text: "Primeira" }, { ...ref, asset_id: "b", alt_text: "Segunda" },
    ] };
    expect(formatarImagensInstagram(destino, [foto, outra])).toEqual({
      content: "", platformSpecificData: {}, mediaItems: [
        { type: "image", url: foto.url, altText: "Primeira" },
        { type: "image", url: outra.url, altText: "Segunda" },
      ],
    });
    const excesso = efetivo.capability!.maxMediaItems + 1;
    expect(typeof formatarImagensInstagram(
      { ...efetivo, mediaItems: Array.from({ length: excesso }, () => ref) },
      Array.from({ length: excesso }, () => foto),
    )).toBe("string");
  });

  it("distingue o Story de uma foto sem descartar silenciosamente outra foto, legenda ou comentário", () => {
    const story = { ...efetivo, contentType: "story" as const };
    const vertical = { ...foto, height: 1920, altText: "Texto da biblioteca" };
    expect(formatarImagensInstagram(story, [vertical])).toEqual({
      content: "", platformSpecificData: { contentType: "story" }, mediaItems: [{ type: "image", url: foto.url }],
    });
    expect(typeof formatarImagensInstagram(story, [foto])).toBe("string");
    expect(typeof formatarImagensInstagram({ ...story, content: "Legenda" }, [vertical])).toBe("string");
    expect(typeof formatarImagensInstagram({ ...story, firstComment: "Oi" }, [vertical])).toBe("string");
    expect(typeof formatarImagensInstagram({ ...story, mediaItems: [ref, ref] }, [vertical, vertical])).toBe("string");
  });
});

describe("Da biblioteca ao recibo com serviços simulados", () => {
  const path = "empresa/marketing/2026-12-22/2e33b64e-a1d6-4d0c-9bed-445c6489af22.jpg";
  // Quadro sintético com dimensões de 1080 × 1350 para a inspeção do conteúdo da biblioteca.
  const bytes = Buffer.from("ffd8ffc0000b080546043801011100ffda0008010100003f0001ffd9", "hex");

  function biblioteca(drive: boolean, corpo = bytes, cadastro: Record<string, unknown> = {}) {
    const sign = vi.fn(async (object: string, ttl: number) => ({
      data: { signedUrl: "https://arquivos.invalid/storage/v1/object/sign/whatsapp-media/" + object + "?token=simulado-" + ttl }, error: null,
    }));
    const download = vi.fn(() => ({
      asStream: async () => ({
        error: null,
        data: new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(corpo); controller.close(); },
        }),
      }),
    }));
    const rows: Record<string, unknown> = {
      organizations: { status: "active" },
      marketing_drive_sources: drive ? { organization_id: "empresa" } : null,
      marketing_media_assets: {
        id: asset, organization_id: "empresa", brand_id: null, archived_at: null, updated_at: "2026-12-23",
        source_kind: "upload", media_type: "image", mime_type: "image/jpeg", storage_bucket: "whatsapp-media",
        storage_path: path, size_bytes: corpo.length, sha256_hash: createHash("sha256").update(corpo).digest("hex"),
        width: 1080, height: 1350, alt_text: "Imagem da biblioteca",
        external_url: null, thumbnail_url: null, thumbnail_storage_path: null,
        parent_asset_id: null, target_network_variant: null, estudio_export_ref: null, estudio_project_id: null,
        drive_file_id: null, drive_source_revision: null, drive_version: null, ...cadastro,
      },
    };
    const db = {
      from: (table: string) => {
        const query = {
          select: () => query, eq: () => query, is: () => query,
          maybeSingle: async () => ({ error: null, data: rows[table] ?? null }),
        };
        return query;
      },
      storage: { from: () => ({ createSignedUrl: sign, download }) },
    } as unknown as SupabaseClient;
    return { db, sign, download };
  }

  const historia = { ...alvo, content_type: "story" as const };
  const postagem: MarketingDraft = { ...versao, targets: [historia] };

  it.each([true, false])("recusa o 9:16 declarado sobre uma foto 4:5 no agendamento e na entrega, Drive %s", async (drive) => {
    const { db, sign, download } = biblioteca(drive, bytes, { width: 1080, height: 1920 });
    const medidas = new Map<string, FotoMedida>();
    const rede = vi.fn();
    vi.stubGlobal("fetch", rede);
    await validateDriveMediaReferences(db, "empresa", [ref], null, medidas);
    // A aprovação no Feed do primeiro destino não pode liberar a mesma foto no Story do segundo.
    const dois = { ...postagem, targets: [{ ...alvo, destination_id: "principal" }, historia] };
    await expect(validarFotosInstagram(db, "empresa", dois, medidas)).rejects.toThrow(/9:16/);
    expect(download).toHaveBeenCalledOnce();
    await expect(resolveMediaForDelivery(db, "empresa", ref, null, { medirStory: true }))
      .rejects.toThrow(/9:16/);
    expect(download).toHaveBeenCalledTimes(2);
    expect(sign).not.toHaveBeenCalled();
    expect(rede).not.toHaveBeenCalled();
  });

  it.each([true, false])("lê o Story privado sem medidas antigas em cada etapa, Drive %s", async (drive) => {
    const vertical = Buffer.from(bytes);
    vertical.writeUInt16BE(1920, 7);
    const { db, sign, download } = biblioteca(drive, vertical, { width: null, height: null });
    const medidas = new Map<string, FotoMedida>();
    await validateDriveMediaReferences(db, "empresa", [ref], null, medidas);
    await expect(validarFotosInstagram(db, "empresa", postagem, medidas)).resolves.toBeUndefined();
    expect(download).toHaveBeenCalledOnce();
    expect(sign).not.toHaveBeenCalled();
    const arquivo = await resolveMediaForDelivery(db, "empresa", ref, null, { medirStory: true });
    expect(download).toHaveBeenCalledTimes(2);
    expect(sign).toHaveBeenCalledOnce();
    expect(arquivo).toMatchObject({ assetId: asset, width: 1080, height: 1920 });
    expect(formatarImagensInstagram(resolveEffectiveTargetPayload(postagem, historia), [arquivo])).toEqual({
      content: "", platformSpecificData: { contentType: "story" }, mediaItems: [{ type: "image", url: arquivo.url }],
    });
  });

  it.each(["estudio_export", "derived_variant"])("examina a mídia privada de %s só com a marca autorizada", async (origem) => {
    const identidade = estudioMarketingAssetIdentity("empresa", "arte");
    const cadastro = origem === "estudio_export" ? {
      id: identidade.id, storage_path: "empresa/marketing/estudio/" + identidade.objectKey + ".jpg",
      estudio_export_ref: "arte",
    } : { id: asset, storage_path: "empresa/marketing/2026-03/variante.jpg" };
    const { db, sign, download } = biblioteca(false, bytes, {
      ...cadastro, source_kind: origem, brand_id: "marca", width: 1080, height: 1920,
    });
    const selecionada = { ...ref, asset_id: cadastro.id };
    const post = { ...postagem, media_items: [selecionada], brand_id: "marca" };
    await expect(validarFotosInstagram(db, "empresa", { ...post, brand_id: "outra" })).rejects.toThrow(/marca/);
    expect(download).not.toHaveBeenCalled();
    await expect(validarFotosInstagram(db, "empresa", post)).rejects.toThrow(/9:16/);
    await expect(resolveMediaForDelivery(db, "empresa", selecionada, "marca", { medirStory: true }))
      .rejects.toThrow(/9:16/);
    expect(download).toHaveBeenCalledTimes(2);
    expect(sign).not.toHaveBeenCalled();
  });

  it("exige medidas válidas no link de Story sem consultar a URL nem restringir o Feed", async () => {
    const { db, sign, download } = biblioteca(false);
    const rede = vi.fn();
    vi.stubGlobal("fetch", rede);
    const link = { type: "image" as const, url: "https://arquivos.invalid/externa.jpeg", mime_type: "image/jpeg" };
    const porUrl = { ...postagem, media_items: [link] };
    await expect(validarFotosInstagram(db, "empresa", porUrl)).rejects.toThrow(/9:16/);
    await expect(validarFotosInstagram(db, "empresa", { ...porUrl, targets: [alvo] })).resolves.toBeUndefined();
    await expect(validarFotosInstagram(db, "empresa", {
      ...porUrl, media_items: [{ ...link, width: 1080, height: 1920 }],
    })).resolves.toBeUndefined();
    await expect(validateDriveMediaReferences(biblioteca(true).db, "empresa", [link], null, new Map()))
      .rejects.toThrow(/biblioteca/);
    expect(rede).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });

  it.each([0, 8_000_000])("trata o tamanho de link da biblioteca como na URL direta (%s bytes)", async (size) => {
    const rede = vi.fn();
    vi.stubGlobal("fetch", rede);
    const url = "https://arquivos.invalid/vertical.jpeg";
    const { db, sign, download } = biblioteca(false, bytes, {
      source_kind: "external_https", external_url: url, storage_path: null,
      storage_bucket: size === 0 ? "whatsapp-media" : null, sha256_hash: null, size_bytes: size, height: 1920,
    });
    await expect(validarFotosInstagram(db, "empresa", postagem)).resolves.toBeUndefined();
    const arquivo = await resolveMediaForDelivery(db, "empresa", ref, null, { medirStory: true });
    expect(arquivo).toMatchObject({ assetId: asset, width: 1080, height: 1920, sizeBytes: size || null, url });
    expect(formatarImagensInstagram(resolveEffectiveTargetPayload(postagem, historia), [arquivo])).toMatchObject({
      platformSpecificData: { contentType: "story" }, mediaItems: [{ type: "image", url }],
    });
    expect(rede).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it.each([-1, 8_000_001])("continua recusando o tamanho declarado inválido %s no link da biblioteca", async (size) => {
    const { db, sign, download } = biblioteca(false, bytes, {
      source_kind: "external_https", external_url: "https://arquivos.invalid/vertical.jpeg",
      storage_path: null, storage_bucket: null, size_bytes: size, sha256_hash: null, height: 1920,
    });
    await expect(validarFotosInstagram(db, "empresa", postagem)).rejects.toThrow(/8 MB/);
    const arquivo = await resolveMediaForDelivery(db, "empresa", ref, null, { medirStory: true });
    expect(arquivo.sizeBytes).toBe(size);
    expect(formatarImagensInstagram(resolveEffectiveTargetPayload(postagem, historia), [arquivo])).toMatch(/8 MB/);
    expect(download).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
  });

  it("não interpreta como link o upload de tamanho zero", async () => {
    const { db, download } = biblioteca(false, bytes, { size_bytes: 0, height: 1920 });
    await expect(validarFotosInstagram(db, "empresa", versao)).rejects.toThrow(/8 MB/);
    await expect(validarFotosInstagram(db, "empresa", postagem)).rejects.toThrow(/confirmar a foto/);
    // O cadastro tem hash e precisa de tamanho coerente para liberar a leitura do arquivo.
    expect(download).not.toHaveBeenCalled();
  });

  it("recusa o tamanho acima do limite do Instagram antes de chamar qualquer transporte", async () => {
    // Dublê com o tamanho declarado e o marcador final do quadro sintético.
    const grande = Buffer.alloc(8_000_001, 1);
    bytes.copy(grande, 0, 0, bytes.length - 2);
    bytes.copy(grande, grande.length - 2, bytes.length - 2);
    const { db } = biblioteca(false, grande);
    const rede = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", rede);
    const arquivo = await resolveMediaForDelivery(db, "empresa", ref);
    expect(arquivo.sizeBytes).toBe(8_000_001);
    await expect(dispatchDelivery("simulado", entrega, versao, [arquivo]))
      .rejects.toMatchObject({ outcome: "failed", code: "marketing_midia_invalida" });
    expect(rede).not.toHaveBeenCalled();
  });

  it.each([false, true])("assina o original na entrega, consulta a mesma conta e preserva métrica ausente, Drive %s", async (drive) => {
    const { db, sign, download } = biblioteca(drive);
    const post = (status: string) => ({ post: {
      _id: "remoto", externalId: entrega.id, platforms: [
        { platform: "instagram", accountId: { _id: "conta" }, status,
          platformPostUrl: "https://www.instagram.com/p/sintetico/?origem=privada" },
      ],
    } });
    const rede = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(post("pending"), { status: 207 }))
      .mockResolvedValueOnce(Response.json(post("published")))
      .mockResolvedValueOnce(Response.json({ syncStatus: "synced", analytics: { likes: 0, reach: 25 } }));
    vi.stubGlobal("fetch", rede);
    await expect(resolveMediaForDelivery(db, "outra", ref)).rejects.toThrow(/empresa/);
    expect(sign).not.toHaveBeenCalled();
    const arquivo = await resolveMediaForDelivery(db, "empresa", ref);
    expect(sign).toHaveBeenCalledWith(path, 86400);
    expect(download).toHaveBeenCalledTimes(1);
    expect(arquivo).toMatchObject({ assetId: asset, sizeBytes: bytes.length, width: 1080, height: 1350 });
    const aceito = await dispatchDelivery("simulado", entrega, versao, [arquivo]);
    expect(aceito).toMatchObject({ status: "submitted", remote_id: "remoto", permalink: null });
    expect(JSON.parse(String(rede.mock.calls[0]![1]?.body)).mediaItems).toEqual([
      { type: "image", url: arquivo.url, altText: "Imagem da biblioteca" },
    ]);
    const pendente = { ...entrega, remote_id: aceito.remote_id, status: "submitted" };
    const retorno = await pollDelivery("simulado", pendente, versao);
    expect(retorno).toMatchObject({ status: "published", permalink: "https://www.instagram.com/p/sintetico/" });
    const metricas = await fetchDeliveryMetrics("simulado", { ...pendente, status: "published" });
    expect(metricas).toMatchObject({ likes: 0, reach: 25, saves: null });
    expect(rede.mock.calls.map(([, opts]) => opts?.method)).toEqual(["POST", "GET", "GET"]);
    expect(String(rede.mock.calls[2]![0])).toContain("analytics?postId=remoto&accountId=conta");
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("mantém o vídeo no transporte anterior e bloqueia foto no lugar do vídeo aprovado", async () => {
    const rede = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ post: { _id: "video", status: "publishing" } }));
    vi.stubGlobal("fetch", rede);
    const video: MarketingDraft = {
      ...versao, targets: [{ ...alvo, content_type: "reel" }],
      media_items: [{ type: "video", asset_id: asset, drive_version: "v1" }],
    };
    await expect(dispatchDelivery("simulado", entrega, video, [foto])).rejects.toMatchObject({ outcome: "failed" });
    expect(rede).not.toHaveBeenCalled();
    await expect(dispatchDelivery("simulado", entrega, video, [{ type: "video", assetId: asset, url: "https://arquivos.invalid/video.mp4" }]))
      .resolves.toMatchObject({ status: "awaiting_reconciliation", remote_id: "video" });
    expect(JSON.parse(String(rede.mock.calls[0]![1]?.body))).toEqual({
      content: "", publishNow: true,
      mediaItems: [{ type: "video", url: "https://arquivos.invalid/video.mp4" }],
      platforms: [{ platform: "instagram", accountId: "conta", platformSpecificData: { contentType: "reel" } }],
    });
  });
});

describe("Carrossel misto do Instagram", () => {
  const video = { type: "video" as const, url: "https://arquivos.invalid/video.mp4" };
  const midias = [{ ...video, coverUrl: "https://arquivos.invalid/capa.jpg" }, foto];
  const carrossel: MarketingDraft = {
    ...versao, media_items: [video, { ...ref, alt_text: "Segunda mídia" }],
    targets: [{ ...alvo, content_type: "feed" }],
  };
  const plataforma = { platform: "instagram", status: "published", accountId: "conta" };
  const post = { _id: "post-remoto", externalId: entrega.id, platforms: [plataforma] };

  it("mantém capa, ordem, legenda alternativa e chave estável, com referência para a consulta", async () => {
    const rede = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ post }));
    vi.stubGlobal("fetch", rede);
    const d = { ...entrega, logical_dispatch_key: "chave-da-versao" };
    await expect(dispatchDelivery("simulado", d, carrossel, midias)).resolves.toMatchObject({
      status: "published", remote_id: post._id,
    });
    const init = rede.mock.calls[0]![1]!;
    expect(new Headers(init.headers).get("Idempotency-Key")).toBe("chave-da-versao");
    expect(JSON.parse(String(init.body))).toEqual({
      content: "", mediaItems: [midias[0], { type: "image", url: foto.url, altText: "Segunda mídia" }],
      publishNow: true, externalId: entrega.id,
      platforms: [{ platform: "instagram", accountId: "conta", platformSpecificData: {} }],
    });
  });

  it.each([
    { ...post, platforms: [{ ...plataforma, accountId: "outra" }] },
    { ...post, platforms: [{ status: "published", platform: "instagram" }] },
    { ...post, externalId: "outra-entrega" }, { ...post, platforms: [plataforma, plataforma] },
  ])("não confirma recebimento incompatível no envio nem na consulta %#", async (incorreto) => {
    const rede = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ post: incorreto }))
      .mockResolvedValueOnce(Response.json({ post: incorreto }));
    vi.stubGlobal("fetch", rede);
    const pendente = { status: "awaiting_reconciliation", error_code: "instagram_unconfirmed" };
    await expect(dispatchDelivery("simulado", entrega, carrossel, midias)).resolves.toMatchObject(pendente);
    await expect(pollDelivery("simulado", { ...entrega, remote_id: post._id }, carrossel))
      .resolves.toMatchObject(pendente);
    expect(rede.mock.calls.map(([, opts]) => opts?.method)).toEqual(["POST", "GET"]);
  });

  it.each([202, 408, 409, 429])("distingue resultado incerto e limitação HTTP %s", async (status) => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({}, { status })));
    await expect(dispatchDelivery("simulado", entrega, carrossel, midias)).rejects.toMatchObject(
      status === 429 ? { outcome: "retryable" } : { outcome: "unknown", code: "instagram_unconfirmed" },
    );
  });

  it("barra troca, falta ou alteração de foto e vídeo antes da transmissão", async () => {
    const rede = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", rede);
    for (const divergente of [
      [video], [video, video], [{ ...video, url: "https://arquivos.invalid/outro.mp4" }, foto],
      [video, { ...foto, sizeBytes: 8_000_001 }], [video, { ...foto, assetId: "outra" }],
    ]) {
      await expect(dispatchDelivery("simulado", entrega, carrossel, divergente))
        .rejects.toMatchObject({ code: "marketing_midia_invalida" });
    }
    expect(rede).not.toHaveBeenCalled();
  });
});

describe("Métricas da foto no Instagram", () => {
  const publicada = { ...entrega, status: "published", remote_id: "identificador" };
  const linha = {
    platform: "instagram", accountId: "conta", status: "published", syncStatus: "synced",
    analytics: { likes: 0, reach: 42 },
  };
  const base = {
    mediaType: "image", postId: publicada.remote_id, syncStatus: "synced",
    analytics: { likes: 99, reach: 150 },
  };
  it("interpreta HTTP 202 de Analytics como sincronização pendente", async () => {
    const rede = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({ syncStatus: "pending" }, { status: 202 }),
    );
    vi.stubGlobal("fetch", rede);
    await expect(fetchDeliveryMetrics("simulado", publicada)).rejects.toMatchObject({
      code: "metrics_pending", httpStatus: 202, outcome: "retryable",
    });
    expect(rede.mock.calls[0]![1]?.method).toBe("GET");
  });

  it("usa o retrato da conta, preserva zero e não soma outra conta", async () => {
    const data = {
      ...base, platformAnalytics: [linha, { ...linha, accountId: "outra", analytics: { likes: 99 } }],
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(data)));
    await expect(fetchDeliveryMetrics("simulado", publicada)).resolves.toMatchObject({
      likes: 0, reach: 42, comments: null,
    });
  });

  it.each([
    { postId: "outro", platformAnalytics: [linha] },
    { platformAnalytics: [] },
    { platformAnalytics: [linha, linha] },
    { platformAnalytics: [{ ...linha, accountId: "outra" }] },
    { platformAnalytics: [{ ...linha, platform: "facebook" }] },
    { platformAnalytics: [{ ...linha, status: "failed" }] },
    { platformAnalytics: [{ ...linha, syncStatus: "pending" }] },
  ])("recusa métrica agregada sem atribuição segura à foto %#", async (alteracao) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ ...base, ...alteracao })));
    await expect(fetchDeliveryMetrics("simulado", publicada)).rejects.toMatchObject({
      code: "metrics_invalid_response",
    });
  });
});
