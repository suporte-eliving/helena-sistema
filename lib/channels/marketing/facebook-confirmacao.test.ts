// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchDelivery, pollDelivery, publishDestination } from "./publisher";
import type { Delivery, MarketingDraft, WorkflowTarget } from "./workflow-model";

vi.mock("../zernio/credentials", () => ({ zernioBaseUrl: () => "https://editor.invalid" }));
vi.mock("./media-inspector", () => ({ validateExternalMediaUrl: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); });

const pagina: WorkflowTarget = {
  provider: "zernio", platform: "facebook", account_type: "page",
  connection_id: "11111111-1111-4111-8111-111111111111", destination_id: "pagina",
};
const entrega: Delivery = {
  ...pagina, id: "entrega", organization_id: "empresa", post_id: "post", revision: 9,
  status: "sending", created_at: "2027-01-10T15:00:00Z", remote_id: null, permalink: null,
  error: null, metrics: null, metrics_at: null, logical_dispatch_key: "chave-logica",
};
const comId = { ...entrega, remote_id: "protocolo" };
const fotos = [1, 2, 3, 4].map((i) => ({
  type: "image" as const, url: "https://midia.invalid/foto-" + i + ".jpg",
}));
const feed: MarketingDraft = {
  title: "Álbum", content: "Teste", media_items: fotos, targets: [{ ...pagina, content_type: "feed" }],
};
const link = "https://www.facebook.com/loja/posts/123";
const alvo = { platform: "facebook", accountId: "pagina", status: "published",
  platformPostId: "nativo", platformPostUrl: link + "?ref=teste" };
const post = { _id: "protocolo", externalId: "entrega", platforms: [alvo] };
const legado = { _id: "protocolo", idempotencyKey: "chave-logica", platforms: [alvo] };
const publicada = { status: "published", remote_id: "protocolo", permalink: link };
const incerta = { status: "awaiting_reconciliation", remote_id: null, permalink: null };
const vazia = { posts: [], pagination: { page: 1, pages: 0, total: 0 } };
const chave = "teste";
function simular(...respostas: Array<[unknown, number?]>) {
  const api = vi.fn<typeof fetch>();
  for (const [corpo, status = 200] of respostas) api.mockResolvedValueOnce(Response.json(corpo, { status }));
  vi.stubGlobal("fetch", api);
  return api;
}

describe("Confirmação na Página do Facebook", () => {
  it("vincula o identificador da entrega nos dois caminhos sem alterar o formato", async () => {
    for (const enviar of [dispatchDelivery, publishDestination]) {
      for (const formato of ["feed", "story"] as const) {
        const media = formato === "story" ? fotos.slice(0, 1) : fotos;
        const draft = { ...feed, content: formato === "story" ? "" : feed.content, media_items: media,
          targets: [{ ...pagina, content_type: formato }] };
        const api = simular([{ post }, 201]);
        await expect(enviar(chave, entrega, draft, media)).resolves.toMatchObject(publicada);
        expect(api).toHaveBeenCalledTimes(1);
        const [url, init] = api.mock.calls[0]!;
        expect(url).toBe("https://editor.invalid/v1/posts");
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(entrega.logical_dispatch_key);
        expect(JSON.parse(String(init?.body))).toEqual({
          externalId: entrega.id, content: draft.content, mediaItems: media, publishNow: true,
          platforms: [{ platform: pagina.platform, accountId: pagina.destination_id,
            platformSpecificData: formato === "story" ? { contentType: "story" } : {} }],
        });
      }
    }
  });

  it("conserva o protocolo de gravação em andamento sem confirmar a entrega", async () => {
    for (const corpo of [{ postId: "protocolo" }, { post }]) {
      const api = simular([corpo, 202]);
      const r = await dispatchDelivery(chave, entrega, feed, fotos).catch(() => ({}));
      expect(r).toMatchObject({ ...incerta, remote_id: "protocolo", http_status: 202 });
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  it("não importa o ID de outra página nem assume sucesso no aceite sem protocolo", async () => {
    for (const corpo of [{}, { requestId: "pedido" }, { _id: "pedido" }, { postId: "protocolo", accountId: "outra" },
      { post: { ...post, externalId: "outra" } }, { postId: "outro", post }]) {
      const api = simular([corpo, 202]);
      const r = await dispatchDelivery(chave, entrega, feed, fotos).catch(() => ({}));
      expect(r).toMatchObject(incerta);
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  it("trata 408 e 409 como inconclusivos sem adotar o ID de um conteúdo parecido", async () => {
    for (const status of [408, 409]) {
      const api = simular([{ existingPostId: "outro", error: "texto do canal" }, status]);
      await expect(dispatchDelivery(chave, entrega, feed, fotos)).rejects.toMatchObject({
        outcome: "unknown", code: "facebook_unconfirmed", httpStatus: status,
      });
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  it("busca por conta e entrega sem usar a legenda ou a posição na lista", async () => {
    const api = simular([{ posts: [post], pagination: { total: 1, page: 1, pages: 1 } }]);
    await expect(pollDelivery(chave, entrega, feed)).resolves.toMatchObject(publicada);
    expect(api).toHaveBeenCalledTimes(1);
    expect(api).toHaveBeenCalledWith(
      "https://editor.invalid/v1/posts?accountId=pagina&externalId=entrega&limit=2",
      expect.objectContaining({ method: "GET", redirect: "error" }),
    );
  });

  it("exige identidade inequívoca e consulta completa antes de considerar o legado", async () => {
    const exato = { ...legado, externalId: entrega.id };
    for (const corpo of [
      { posts: [legado] }, { posts: [exato, exato] }, { posts: [{ ...exato, externalId: "outra" }] },
      { posts: [exato], pagination: { total: 2 } }, { posts: [exato], pagination: { page: 2 } },
      { posts: [exato], pagination: { nextCursor: "mais" } }, { posts: [], pagination: { hasMore: true } },
      { posts: [exato], pagination: { pages: 2 } }, { posts: [], pagination: "inválida" }, {},
      { posts: [{ ...exato, idempotencyKey: "outra" }] },
    ]) {
      const api = simular([corpo], [{ posts: [legado] }]);
      await expect(pollDelivery(chave, entrega, feed)).resolves.toMatchObject(incerta);
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  it("recupera o legado pela chave exata após pesquisa vazia e preserva recusa definitiva", async () => {
    for (const status of ["published", "failed"]) {
      const anterior = { ...legado, platforms: [{ ...alvo, status }] };
      const api = simular([vazia], [{ data: [anterior] }]);
      await expect(pollDelivery(chave, entrega, feed)).resolves.toMatchObject({
        status, remote_id: "protocolo", permalink: status === "published" ? link : null,
      });
      expect(api).toHaveBeenCalledTimes(2);
      expect(api.mock.calls.map((c) => c[1]?.method)).toEqual(["GET", "GET"]);
      expect(api.mock.calls[1]?.[0]).toBe("https://editor.invalid/v1/posts?accountId=pagina&limit=10");
    }
  });

  it("recusa coincidências duplas ou de outro destino na leitura antiga", async () => {
    for (const corpo of [
      { posts: [legado, legado] }, { posts: [legado], pagination: { hasMore: true } },
      { posts: [{ ...legado, externalId: "outra" }] }, { posts: [{ ...legado, _id: null }] },
      { posts: [{ ...legado, platforms: [{ ...alvo, accountId: "outra" }] }] },
      { posts: [{ ...legado, platforms: [{ ...alvo, platform: "instagram" }] }] },
      { posts: [{ ...legado, idempotencyKey: "diferente", content: feed.content }] },
    ]) {
      const api = simular([vazia], [corpo]);
      await expect(pollDelivery(chave, entrega, feed)).resolves.toMatchObject(incerta);
      expect(api.mock.calls.map((c) => c[1]?.method)).toEqual(["GET", "GET"]);
    }
  });

  it("recusa ID, conta, rede ou recibo contraditórios mesmo com estado global publicado", async () => {
    for (const incompleto of [
      { ...post, _id: "outro" }, { ...post, _id: undefined }, { ...post, externalId: "outra" },
      { ...post, platforms: [] }, { ...post, platforms: [alvo, alvo] },
      { ...post, platforms: [alvo, { ...alvo, accountId: "outra" }] },
      { ...post, platforms: [{ ...alvo, accountId: "outra" }] },
      { ...post, platforms: [{ ...alvo, account_id: "outra" }] },
      { ...post, platforms: [{ ...alvo, platform: "instagram" }] },
      { ...post, platforms: [{ ...alvo, accountId: null }] },
      { ...post, facebookSettings: { draft: true } },
    ]) {
      const api = simular([{ post: { status: "published", ...incompleto } }]);
      await expect(pollDelivery(chave, comId, feed)).resolves.toMatchObject({ ...incerta, remote_id: comId.remote_id });
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  it("não registra o ID nativo nem o link de outra conta como recibo da submissão", async () => {
    for (const item of [{ platforms: [alvo] }, { ...post, externalId: "outra" },
      { ...post, platforms: [{ ...alvo, accountId: "outra" }] }]) {
      const api = simular([{ post: item }]);
      await expect(dispatchDelivery(chave, entrega, feed, fotos)).resolves.toMatchObject(incerta);
      expect(api).toHaveBeenCalledTimes(1);
    }
  });

  it("preserva a confirmação pelo protocolo histórico de várias contas e apenas o link da Página", async () => {
    const outro = { ...alvo, accountId: "segunda", platformPostUrl: "https://www.facebook.com/outra/posts/456" };
    const api = simular([{ post: { ...legado, platforms: [outro, { ...alvo, accountId: { _id: "pagina" } }] } }, 207]);
    await expect(pollDelivery(chave, comId, feed)).resolves.toMatchObject(publicada);
    expect(api).toHaveBeenCalledWith("https://editor.invalid/v1/posts/protocolo", expect.objectContaining({ method: "GET" }));
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("mantém 429 como limitação e 5xx como incerteza sem repetir a chamada", async () => {
    for (const status of [429, 503]) {
      const api = simular([{}, status]);
      await expect(dispatchDelivery(chave, entrega, feed, fotos)).rejects.toMatchObject({
        outcome: status === 429 ? "retryable" : "unknown", httpStatus: status,
      });
      expect(api).toHaveBeenCalledTimes(1);
    }
  });
});
