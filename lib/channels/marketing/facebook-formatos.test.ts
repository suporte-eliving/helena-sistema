// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { aceitaFormatoDePagina, impedimentoDaPagina } from "./facebook-formatos";
import { dispatchDelivery, publishDestination, type PublishMediaInput } from "./publisher";
import {
  resolveEffectiveTargetPayload, validateDeliveryFormat, type Delivery, type MarketingDraft,
  type WorkflowTarget,
} from "./workflow-model";

vi.mock("../zernio/credentials", () => ({ zernioBaseUrl: () => "https://editor.invalid" }));
vi.mock("./media-inspector", () => ({ validateExternalMediaUrl: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); });

const pagina: WorkflowTarget = {
  provider: "zernio", platform: "facebook", account_type: "page",
  connection_id: "11111111-1111-4111-8111-111111111111", destination_id: "pagina-fixture",
};
const envio: Delivery = {
  ...pagina, id: "entrega", organization_id: "empresa", post_id: "post", revision: 9,
  status: "sending", created_at: "2027-01-10T15:00:00Z", remote_id: null, permalink: null,
  error: null, metrics: null, metrics_at: null, logical_dispatch_key: "identidade-editorial",
};
const fotos = Array.from({ length: 4 }, (_, i) => ({
  type: "image" as const, url: "https://midia.invalid/foto-" + (i + 1) + ".jpg",
}));
const foto = fotos[0]!;
const video = { type: "video" as const, url: "https://midia.invalid/clip.mp4" };
const primeira = {
  title: "Sequência", content: "Legenda da sequência", media_items: fotos,
  targets: [{ ...pagina, content_type: "feed" as const }],
} satisfies MarketingDraft;

function redeSimulada() {
  const chamadas = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({
    post: { _id: "protocolo", platforms: [{ accountId: pagina.destination_id, platform: "facebook",
      status: "published", platformPostId: "retorno" }] },
  }));
  vi.stubGlobal("fetch", chamadas);
  return chamadas;
}

function story(): MarketingDraft {
  return {
    ...primeira, content: "", media_items: [foto],
    targets: [{ ...pagina, content_type: "story" }],
  };
}

describe("Página do Facebook, escolha de mídia e formato", () => {
  it.each([
    ["feed", fotos, true], ["story", fotos, false], ["story", [foto], true],
    ["reel", [foto], false], ["reel", [video], true], ["story", [video], true],
    ["document", [foto], false], ["short", [video], false],
  ] as const)("mostra a opção %s conforme o destino e os anexos", (formato, itens, aceito) => {
    expect(aceitaFormatoDePagina(pagina, formato, itens)).toBe(aceito);
    expect(aceitaFormatoDePagina({ ...pagina, provider: "maton" }, formato, itens)).toBe(formato === "feed");
  });

  it("não deixa uma opção de outra rede limitar a seleção no editor", () => {
    expect(aceitaFormatoDePagina({ ...pagina, platform: "instagram" }, "story", fotos)).toBe(true);
  });

  it("avisa a pessoa antes de agendar várias fotos em uma conta de mídia única", () => {
    const alvo = { ...pagina, provider: "maton" as const };
    const efetivo = resolveEffectiveTargetPayload(primeira, alvo);
    expect(impedimentoDaPagina(alvo, efetivo)).toContain("uma foto ou um vídeo");
    expect(impedimentoDaPagina(alvo, efetivo, () => "traduzida")).toBe("traduzida");
  });

  it("usa o texto e os arquivos da variação da página para o Story", async () => {
    const post: MarketingDraft = {
      ...primeira,
      targets: story().targets,
      target_overrides: {
        [pagina.connection_id + ":" + pagina.destination_id]: { custom_content: "", media_items: [foto] },
      },
    };
    const chamadas = redeSimulada();
    expect(() => validateDeliveryFormat(post)).not.toThrow();
    const r = await dispatchDelivery("simulada", envio, post, [{ ...foto, altText: "Do acervo" }]);
    expect(r.status).toBe("published");
    expect(chamadas).toHaveBeenCalledTimes(1);
    const sent = JSON.parse(String(chamadas.mock.calls[0]?.[1]?.body));
    expect(sent.content).toEqual("");
    expect(sent.mediaItems).toEqual([foto]);
    expect(sent.platforms).toEqual([{ platform: "facebook", accountId: pagina.destination_id,
      platformSpecificData: { contentType: "story" } }]);
  });

  it.each([
    { first_comment: "Primeiro comentário" }, { alt_text: "Texto de outra versão" },
    { link_url: "https://site.invalid/post" },
  ])("impede campos que o Story não exibe", async (campos) => {
    const post: MarketingDraft = { ...story(), target_overrides: { facebook: campos } };
    const chamadas = redeSimulada();
    expect(() => validateDeliveryFormat(post)).toThrow(/Story do Facebook/);
    await expect(dispatchDelivery("simulada", envio, post, [foto])).rejects.toMatchObject({ outcome: "failed" });
    expect(chamadas).not.toHaveBeenCalled();
  });

  it("mantém uma entrega, quatro fotos e uma legenda na ordem aprovada, sem selecionar Story ou Reel", async () => {
    const chamadas = redeSimulada();
    expect(() => validateDeliveryFormat(primeira)).not.toThrow();
    await expect(dispatchDelivery("simulada", envio, primeira, fotos)).resolves.toMatchObject({ status: "published" });
    expect(chamadas).toHaveBeenCalledTimes(1);
    const [url, init] = chamadas.mock.calls[0]!;
    const sent = JSON.parse(String(init?.body));
    expect(url).toBe("https://editor.invalid/v1/posts");
    expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(envio.logical_dispatch_key);
    expect(sent.publishNow).toBe(true);
    expect(sent.content).toBe(primeira.content);
    expect(sent.mediaItems).toEqual(fotos);
    expect(sent.platforms).toEqual([{ platform: "facebook", accountId: pagina.destination_id, platformSpecificData: {} }]);
  });

  it("valida o formato antes de entregar e preserva o vídeo único de Reel", async () => {
    const post: MarketingDraft = {
      ...primeira, media_items: [video], targets: [{ ...pagina, content_type: "reel" }],
    };
    const chamadas = redeSimulada();
    expect(() => validateDeliveryFormat(post)).not.toThrow();
    await publishDestination("simulada", envio, post, [video]);
    expect(JSON.parse(String(chamadas.mock.calls[0]?.[1]?.body)).platforms[0].platformSpecificData)
      .toEqual({ contentType: "reel" });
  });

  for (const [nome, post, midias] of [
    ["Story sem imagem", { ...story(), media_items: [] }, []],
    ["Story com texto", { ...story(), content: "Legenda que sumiria" }, [foto]],
    ["Story com várias fotos", { ...story(), media_items: fotos }, fotos],
    ["Reel com foto", { ...primeira, targets: [{ ...pagina, content_type: "reel" }] }, fotos],
    ["mistura foto e vídeo", { ...primeira, media_items: [foto, video] }, [foto, video]],
    ["dois vídeos", { ...primeira, media_items: [video, video] }, [video, video]],
    ["documento", { ...primeira, targets: [{ ...pagina, content_type: "document" }] }, fotos],
    ["onze fotos", { ...primeira, media_items: Array(11).fill(foto) }, Array(11).fill(foto)],
  ] satisfies [string, MarketingDraft, PublishMediaInput[]][]) {
    it("recusa " + nome + " antes de reservar e nos dois caminhos de entrega", async () => {
      const chamadas = redeSimulada();
      expect(() => validateDeliveryFormat(post)).toThrow();
      for (const enviar of [dispatchDelivery, publishDestination]) {
        await expect(enviar("simulada", envio, post, midias)).rejects.toMatchObject({ outcome: "failed" });
      }
      expect(chamadas).not.toHaveBeenCalled();
    });
  }

  for (const [nome, midias] of [
    ["lista vazia", []], ["lista parcial", fotos.slice(0, 3)],
    ["ordem invertida", [...fotos].reverse()], ["anexo extra", [...fotos, foto]],
    ["arquivo trocado", [video, ...fotos.slice(1)]],
  ] satisfies [string, PublishMediaInput[]][]) {
    it("bloqueia uma entrega divergente da revisão por " + nome, async () => {
      const chamadas = redeSimulada();
      await expect(dispatchDelivery("simulada", envio, primeira, midias)).rejects.toMatchObject({
        outcome: "failed", code: "marketing_midia_invalida",
      });
      expect(chamadas).not.toHaveBeenCalled();
    });
  }

  it("compara o identificador do ativo mesmo quando uma URL temporária foi gerada", async () => {
    const chamadas = redeSimulada();
    const post: MarketingDraft = { ...primeira, media_items: [{ type: "image", asset_id: "referencia" }] };
    await expect(dispatchDelivery("simulada", envio, post, [{ ...foto, assetId: "outro" }]))
      .rejects.toMatchObject({ code: "marketing_midia_invalida" });
    expect(chamadas).not.toHaveBeenCalled();
    await dispatchDelivery("simulada", envio, post, [{ ...foto, assetId: "referencia" }]);
    expect(chamadas).toHaveBeenCalledTimes(1);
  });

  it("confere a conta e o canal mesmo em aprovações antigas", async () => {
    const chamadas = redeSimulada();
    const post: MarketingDraft = { ...primeira, targets: [{ ...pagina, platform: "instagram" }] };
    await expect(dispatchDelivery("simulada", envio, post, fotos))
      .rejects.toMatchObject({ code: "marketing_destino_nao_autorizado" });
    expect(chamadas).not.toHaveBeenCalled();
  });
});
