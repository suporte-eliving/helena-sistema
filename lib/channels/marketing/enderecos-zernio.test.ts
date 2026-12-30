import { afterEach, describe, expect, it, vi } from "vitest";

import { zernioBaseUrl } from "../zernio/credentials";
import { resolveZernioApiV1BaseUrl } from "./providers";
import { dispatchDelivery, pollDelivery } from "./publisher";
import type { Delivery, MarketingDraft } from "./workflow-model";

const chave = "ZERNIO_API_BASE_URL";
const padrao = "https://zernio.com/api";
const raiz = "https://api.example.invalid/proxy/api";

const destino = {
  provider: "zernio", platform: "facebook", connection_id: "conexao", destination_id: "pagina",
} as const;
const entrega = {
  ...destino, id: "entrega", logical_dispatch_key: "operacao-da-pagina", remote_id: null,
} as Delivery;
const versao: MarketingDraft = {
  title: "Conferência", content: "Texto de teste", targets: [destino], media_items: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Endereço da Zernio em conexão, publicação e consulta", () => {
  it.each([
    [undefined, padrao],
    [" ", padrao],
    [raiz, raiz],
    [raiz + "/", raiz],
    ["  " + raiz + "/v1/  ", raiz],
    [raiz + "/v1", raiz],
    ["http://127.0.0.1:4569/v1", "http://127.0.0.1:4569"],
    [raiz + "/versao-v1", raiz + "/versao-v1"],
  ] as const)("mantém a mesma raiz para %s", (configurada, esperada) => {
    vi.stubEnv(chave, configurada);
    expect(zernioBaseUrl()).toBe(esperada);
    expect(resolveZernioApiV1BaseUrl()).toBe(esperada + "/v1");
    expect(zernioBaseUrl() + "/v1/inbox/conversations").toBe(esperada + "/v1/inbox/conversations");
  });

  it.each([
    "/", "sem-protocolo/api", raiz + "?opcao=1", raiz + "#parte", raiz + "/v2",
    raiz + "/v1/v1", "https://perfil@api.example.invalid/api",
  ])("recusa uma substituição inválida sem trocar de host ou chamar a rede (%s)", (configurada) => {
    const fetchSimulado = vi.fn();
    vi.stubGlobal("fetch", fetchSimulado);
    vi.stubEnv(chave, configurada);
    expect(zernioBaseUrl).toThrow(/^Confira o endereço configurado para a API da Zernio\.$/);
    expect(resolveZernioApiV1BaseUrl).toThrow(/^Confira o endereço configurado para a API da Zernio\.$/);
    expect(fetchSimulado).not.toHaveBeenCalled();
  });

  it("posta e consulta pela mesma base que já terminava em /v1/", async () => {
    vi.stubEnv(chave, raiz + "/v1/");
    const saida = vi.fn(async (_url: string, _opcoes: RequestInit) => new Response(
      JSON.stringify({ post: {
        _id: "postagem", externalId: "entrega", status: "scheduled",
        platforms: [{ platform: "facebook", accountId: "pagina", status: "pending" }],
      } }), { status: 200, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", saida);
    await dispatchDelivery("simulado", entrega, versao, []);
    await pollDelivery("simulado", { ...entrega, remote_id: "postagem" }, versao);
    expect(saida.mock.calls.map(([url, config]) => [config.method, url])).toEqual([
      ["POST", raiz + "/v1/posts"],
      ["GET", raiz + "/v1/posts/postagem"],
    ]);
    expect(new Headers(saida.mock.calls[0]![1].headers).get("Idempotency-Key")).toBe(entrega.logical_dispatch_key);
  });
});
