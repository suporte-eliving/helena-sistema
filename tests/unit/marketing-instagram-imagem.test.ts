// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dispatchDelivery,
  pollDelivery,
  publishDestination,
  type PublishMediaInput,
} from "@/lib/channels/marketing/publisher";
import type { Delivery, MarketingDraft } from "@/lib/channels/marketing/workflow-model";

vi.mock("@/lib/channels/zernio/credentials", () => ({
  zernioBaseUrl: () => "https://provedor.invalid",
}));
vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({
  assertUrlDeMidiaSegura: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/marketing/drive", () => ({ readDriveAsset: vi.fn() }));
vi.mock("@/lib/marketing/drive-delivery", () => ({ createDriveDeliveryUrl: vi.fn() }));

const rede = vi.fn<typeof fetch>();
const conexao = "11111111-1111-4111-8111-111111111111";
const conta = "conta-instagram";
const publicacao = "post-provedor";
const endereco = "https://midia.invalid/assinada/foto?assinatura=valor-sintetico";
const permalink = "https://www.instagram.com/p/sintetico/";
const chave = "simulacao-offline";

beforeEach(() => {
  rede.mockReset();
  vi.stubGlobal("fetch", rede);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function exemplo(mimeType = "image/jpeg") {
  const entrega: Delivery = {
    id: "33333333-3333-4333-8333-333333333333",
    organization_id: "empresa",
    post_id: "post",
    revision: 3,
    connection_id: conexao,
    destination_id: conta,
    provider: "zernio",
    platform: "instagram",
    logical_dispatch_key: "post:rev3:perfil",
    status: "sending",
    created_at: "2026-01-01T00:00:00.000Z",
    remote_id: null,
    permalink: null,
    error: null,
    metrics: null,
    metrics_at: null,
  };
  const versao: MarketingDraft = {
    title: "Título interno",
    content: "Legenda da foto",
    media_items: [{
      type: "image",
      asset_id: "22222222-2222-4222-8222-222222222222",
      width: 1080,
      height: 1350,
      mime_type: mimeType,
      alt_text: "Foto da biblioteca",
    }],
    targets: [{
      connection_id: conexao,
      destination_id: conta,
      provider: "zernio",
      platform: "instagram",
      account_type: "business",
      content_type: "feed",
    }],
  };
  const foto: PublishMediaInput = {
    type: "image",
    url: endereco,
    assetId: versao.media_items[0]!.asset_id,
    mimeType,
    altText: "Foto da biblioteca",
  };
  return { entrega, versao, foto };
}

function recibo(accountId = conta, status = "published") {
  return {
    post: {
      _id: publicacao,
      platforms: [{
        platform: "instagram", accountId, status,
        platformPostId: "id-nativo", platformPostUrl: permalink,
      }],
    },
  };
}

describe("Uma foto no feed do Instagram via Zernio", () => {
  for (const [nome, enviar] of [
    ["dispatchDelivery", dispatchDelivery],
    ["publishDestination", publishDestination],
  ] as const) {
    it(`${nome} envia uma foto, com a legenda e a descrição aprovadas para a conta`, async () => {
      const { entrega, versao, foto } = exemplo();
      versao.target_overrides = {
        instagram: { custom_content: "Texto genérico" },
        [`${conexao}:${conta}`]: {
          custom_content: "Legenda da conta",
          alt_text: "Descrição da conta",
          first_comment: "Comentário aprovado",
          cover_timestamp_ms: 500,
          media_items: versao.media_items,
        },
      };
      versao.media_items = [];
      foto.coverUrl = "https://midia.invalid/miniatura.jpg";
      rede.mockResolvedValueOnce(Response.json(recibo(), { status: 201 }));
      const retorno = await enviar(chave, entrega, versao, [foto]);
      expect(retorno).toMatchObject({ status: "published", remote_id: publicacao, permalink });
      expect(rede).toHaveBeenCalledTimes(1);
      const [url, opcoes] = rede.mock.calls[0]!;
      expect(url).toBe("https://provedor.invalid/v1/posts");
      expect(opcoes).toMatchObject({ method: "POST", redirect: "error" });
      expect(new Headers(opcoes?.headers).get("Idempotency-Key")).toBe(entrega.logical_dispatch_key);
      expect(JSON.parse(String(opcoes?.body))).toEqual({
        content: "Legenda da conta",
        mediaItems: [{ type: "image", url: endereco, altText: "Descrição da conta" }],
        externalId: entrega.id,
        publishNow: true,
        platforms: [{
          platform: "instagram",
          accountId: conta,
          platformSpecificData: { firstComment: "Comentário aprovado" },
        }],
      });
    });

    it(`${nome} recusa WebP sem chamar o provedor`, async () => {
      const { entrega, versao, foto } = exemplo("image/webp");
      await expect(enviar(chave, entrega, versao, [foto])).rejects.toMatchObject({
        name: "PublishError", outcome: "failed", message: expect.stringMatching(/JPEG|JPG|PNG/i),
      });
      expect(rede).not.toHaveBeenCalled();
    });
  }

  it("trata o feed implícito com PNG e conserva o texto alternativo da foto", async () => {
    const { entrega, versao, foto } = exemplo("image/png");
    delete versao.targets[0]!.content_type;
    rede.mockResolvedValueOnce(Response.json(recibo()));
    await dispatchDelivery(chave, entrega, versao, [foto]);
    expect(rede).toHaveBeenCalledTimes(1);
    const corpo = JSON.parse(String(rede.mock.calls[0]![1]?.body));
    expect(corpo.mediaItems).toEqual([{ type: "image", url: endereco, altText: foto.altText }]);
    expect(corpo.platforms[0].platformSpecificData ?? {}).toEqual({});
    expect(corpo.content).toBe(versao.content);
  });

  it.each([
    "sem MIME", "MIME desconhecido", "URL privada", "tipo alterado", "sem foto",
    "foto extra", "reel com foto", "proporção incompatível",
  ])("recusa antes da rede quando há %s", async (caso) => {
    const { entrega, versao, foto } = exemplo();
    const resolvidas = [foto];
    switch (caso) {
      case "sem MIME": foto.mimeType = null; break;
      case "MIME desconhecido": foto.mimeType = "application/octet-stream"; break;
      case "URL privada": foto.url = "https://127.0.0.1/foto.jpg"; break;
      case "tipo alterado": foto.type = "video"; foto.mimeType = "video/mp4"; break;
      case "sem foto": resolvidas.length = 0; break;
      case "foto extra": resolvidas.push({ ...foto }); break;
      case "reel com foto": versao.targets[0]!.content_type = "reel"; break;
      case "proporção incompatível": versao.media_items[0]!.height = 2400; break;
    }
    await expect(dispatchDelivery(chave, entrega, versao, resolvidas)).rejects.toMatchObject({
      name: "PublishError", outcome: "failed",
    });
    expect(rede).not.toHaveBeenCalled();
  });

  it.each([
    ["status global", { post: { _id: publicacao, status: "published", platformPostUrl: permalink } }],
    ["destino ausente", { post: { _id: publicacao, platforms: [{ status: "published" }] } }],
    ["outra conta", { post: { ...recibo("conta-diferente").post, platformPostUrl: permalink } }],
    ["só ID nativo", { post: { platforms: recibo().post.platforms } }],
  ] as const)("exige reconciliação diante de %s", async (_caso, resposta) => {
    const { entrega, versao, foto } = exemplo();
    rede.mockResolvedValueOnce(Response.json(resposta));
    const retorno = await dispatchDelivery(chave, entrega, versao, [foto]);
    expect(retorno).toMatchObject({ status: "awaiting_reconciliation", permalink: null });
    expect(retorno.remote_id).not.toBe("id-nativo");
    expect(rede).toHaveBeenCalledTimes(1);
  });

  it("consulta o post sem reenviar a foto e não aceita confirmação para outra conta", async () => {
    const { entrega, versao } = exemplo();
    entrega.remote_id = publicacao;
    rede.mockResolvedValueOnce(Response.json(recibo("conta-diferente")));
    const retorno = await pollDelivery(chave, entrega, versao);
    expect(retorno).toMatchObject({ status: "awaiting_reconciliation", permalink: null });
    expect(rede).toHaveBeenCalledTimes(1);
    expect(rede).toHaveBeenCalledWith(
      `https://provedor.invalid/v1/posts/${publicacao}`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("sem ID, confirma o único resultado com externalId, plataforma e conta da entrega", async () => {
    const { entrega, versao } = exemplo();
    const posts = [{ ...recibo().post, externalId: entrega.id }];
    const pagination = { total: 1, page: 1, pages: 1, limit: 2, nextCursor: null };
    rede.mockResolvedValueOnce(Response.json({ posts, pagination }));
    const retorno = await pollDelivery(chave, entrega, versao);
    expect(retorno).toMatchObject({ status: "published", remote_id: publicacao, permalink });
    expect(rede).toHaveBeenCalledTimes(1);
    const [url, opcoes] = rede.mock.calls[0]!;
    const consulta = new URL(String(url));
    expect(consulta.origin + consulta.pathname).toBe("https://provedor.invalid/v1/posts");
    expect(Object.fromEntries(consulta.searchParams)).toEqual({
      accountId: conta, externalId: entrega.id, limit: "2",
    });
    expect(opcoes?.method).toBe("GET");
  });

  it.each([
    "chave de idempotência sem externalId", "outro externalId", "outra plataforma", "outra conta",
    "post sem ID", "duplicata", "mais páginas", "cursor em aberto",
  ])("sem ID remoto, não confirma uma lista com %s nem faz outro POST", async (caso) => {
    const { entrega, versao } = exemplo();
    const post = {
      ...recibo().post,
      externalId: entrega.id,
      idempotencyKey: entrega.logical_dispatch_key,
    };
    const pagination = { total: 1, page: 1, pages: 1, limit: 2, nextCursor: null as string | null };
    const posts = [post];
    switch (caso) {
      case "chave de idempotência sem externalId": Reflect.deleteProperty(post, "externalId"); break;
      case "outro externalId": post.externalId = "outra-entrega"; break;
      case "outra plataforma": post.platforms[0]!.platform = "facebook"; break;
      case "outra conta": post.platforms[0]!.accountId = "outra-conta"; break;
      case "post sem ID": Reflect.deleteProperty(post, "_id"); break;
      case "duplicata": posts.push({ ...post, _id: "outro-post" }); pagination.total = 2; break;
      case "mais páginas": pagination.pages = 2; pagination.total = 3; break;
      case "cursor em aberto": pagination.nextCursor = "proximo"; break;
    }
    rede.mockResolvedValueOnce(Response.json({ posts, pagination }));
    const retorno = await pollDelivery(chave, entrega, versao);
    expect(retorno).toMatchObject({ status: "awaiting_reconciliation", permalink: null });
    expect(rede).toHaveBeenCalledTimes(1);
    expect(rede).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: "GET" }));
  });

  it.each([
    [400, "failed"], [409, "unknown"], [429, "retryable"], [503, "unknown"],
  ] as const)("HTTP %i preserva a classificação e oculta a URL assinada", async (status, outcome) => {
    const { entrega, versao, foto } = exemplo();
    rede.mockResolvedValueOnce(Response.json(
      { error: { message: `Falha ao processar ${endereco}` } },
      { status, headers: { "Retry-After": "90" } },
    ));
    await expect(dispatchDelivery(chave, entrega, versao, [foto])).rejects.toMatchObject({
      name: "PublishError", outcome, httpStatus: status,
      message: expect.not.stringMatching(/midia\.invalid|valor-sintetico/),
      ...(status === 429 ? { retryAfterSeconds: 90 } : {}),
    });
    expect(rede).toHaveBeenCalledTimes(1);
  });

  it("a falha parcial da conta não persiste o link temporário na mensagem", async () => {
    const { entrega, versao, foto } = exemplo();
    const post = {
      _id: publicacao,
      platforms: [{ accountId: conta, platform: "instagram", status: "failed", error: `Falha: ${endereco}` }],
    };
    rede.mockResolvedValueOnce(Response.json({ post }, { status: 207 }));
    const retorno = await dispatchDelivery(chave, entrega, versao, [foto]);
    expect(retorno).toMatchObject({ status: "failed", http_status: 207 });
    expect(retorno.error).toEqual(expect.any(String));
    expect(retorno.error).not.toMatch(/midia\.invalid|valor-sintetico/);
  });
});
