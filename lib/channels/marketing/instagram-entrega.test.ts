// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchDelivery, pollDelivery, publishDestination, type PublishMediaInput } from "./publisher";
import type { Delivery, MarketingDraft, WorkflowTarget } from "./workflow-model";

vi.mock("../zernio/credentials", () => ({ zernioBaseUrl: () => "https://provedor.invalid" }));
vi.mock("./media-inspector", () => ({ validateExternalMediaUrl: vi.fn() }));

const rede = vi.fn<typeof fetch>();
beforeEach(() => {
  rede.mockReset();
  vi.stubGlobal("fetch", rede);
});
afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const destino: WorkflowTarget = {
  connection_id: id(1), destination_id: "perfil", provider: "zernio",
  platform: "instagram", account_type: "business", content_type: "feed",
};
const entrega: Delivery = {
  ...destino, id: id(2), organization_id: id(3), post_id: id(4), revision: 1,
  status: "sending", created_at: "2026-01-01T00:00:00Z", remote_id: null,
  permalink: null, error: null, metrics: null, metrics_at: null,
};
const foto = (n: number): PublishMediaInput => ({
  type: "image", assetId: id(n), mimeType: "image/jpeg",
  url: "https://midia.invalid/" + n + ".jpg", width: 1080, height: 1350,
});
const quatro = [10, 11, 12, 13].map(foto);
const base: MarketingDraft = {
  title: "Sequência", content: "Legenda", targets: [destino],
  media_items: [10, 11, 12, 13].map((n) => ({ type: "image", asset_id: id(n) })),
};
const story: MarketingDraft = {
  ...base, content: "", targets: [{ ...destino, content_type: "story" }],
  media_items: [{ type: "image", asset_id: id(10) }],
};
const vertical = { ...foto(10), height: 1920 };
const reel: MarketingDraft = {
  ...base, targets: [{ ...destino, content_type: "reel" }],
  media_items: [{ type: "video", asset_id: id(20), drive_version: "v2" }],
};
const video: PublishMediaInput = {
  type: "video", assetId: id(20),
  url: "https://app.invalid/api/v1/marketing/drive/" + id(20) + "/delivery/simulado",
};
const link = "https://www.instagram.com/p/sintetico/";
const resposta = (url = link) => Response.json({ post: {
  _id: "remoto", externalId: entrega.id, platforms: [{
    accountId: destino.destination_id, platform: "instagram", status: "published", platformPostUrl: url,
  }],
} });

const recusas: [string, MarketingDraft, PublishMediaInput[]][] = [
  ["Story sem mídia", story, []],
  ["Story com posição vazia", story, new Array<PublishMediaInput>(1)],
  ["Story sem ID do ativo", story, [{ ...vertical, assetId: null }]],
  ["Story de outro ativo", story, [{ ...vertical, assetId: id(11) }]],
  ["Story com foto extra", story, [vertical, vertical]],
  ["carrossel incompleto", base, quatro.slice(0, 3)],
  ["carrossel fora de ordem", base, [...quatro].reverse()],
  ["carrossel com ID ausente na última foto", base, [...quatro.slice(0, 3), { ...foto(13), assetId: null }]],
  ["carrossel com a terceira foto no lugar da quarta", base, [...quatro.slice(0, 3), foto(12)]],
  ["vídeo do Drive ausente", reel, []],
  ["vídeo do Drive trocado", reel, [{ ...video, assetId: id(21) }]],
  ["vídeo do Drive sem ID", reel, [{ ...video, assetId: null }]],
  ["vídeo a mais", reel, [video, video]],
  ["foto no lugar do vídeo", reel, [foto(20)]],
  ["vídeo sem endereço", reel, [{ ...video, url: "" }]],
  ["vídeo com endereço relativo", reel, [{ ...video, url: "video.mp4" }]],
  ["vídeo com capa privada", reel, [{ ...video, coverUrl: "https://127.0.0.1/capa.jpg" }]],
  ["vídeo com URL diferente da aprovada", {
    ...reel, media_items: [{ type: "video", url: "https://midia.invalid/original.mp4" }],
  }, [{ type: "video", url: "https://midia.invalid/outro.mp4" }]],
];

for (const [nome, enviar] of [
  ["fila", dispatchDelivery],
  ["compatibilidade", publishDestination],
] as const) {
  describe("Instagram na entrega por " + nome, () => {
    it.each(recusas)("recusa %s antes do transporte", async (_, versao, arquivos) => {
      await expect(enviar("simulacao", entrega, versao, arquivos)).rejects.toMatchObject({
        outcome: "failed", code: "marketing_midia_invalida",
      });
      expect(rede).not.toHaveBeenCalled();
    });

    it("usa a mídia da variação da conta e envia somente a foto vertical do Story", async () => {
      const variacao = {
        ...story, media_items: base.media_items,
        target_overrides: { [destino.connection_id + ":" + destino.destination_id]: {
          media_items: story.media_items,
        } },
      };
      rede.mockResolvedValueOnce(resposta("https://www.instagram.com/stories/perfil/123/"));
      await expect(enviar("simulacao", entrega, variacao, [vertical])).resolves.toMatchObject({
        status: "published", remote_id: "remoto",
      });
      expect(rede).toHaveBeenCalledOnce();
      const corpo = JSON.parse(String(rede.mock.calls[0]![1]?.body));
      expect(corpo.mediaItems).toEqual([{ type: "image", url: vertical.url }]);
      expect(corpo.platforms[0].platformSpecificData).toEqual({ contentType: "story" });
    });

    it("leva as quatro fotos na ordem aprovada e descarta o link de outro domínio", async () => {
      rede.mockResolvedValueOnce(resposta("https://midia.invalid/foto.jpg"));
      await expect(enviar("simulacao", entrega, base, quatro)).resolves.toMatchObject({
        status: "published", remote_id: "remoto", permalink: null,
      });
      expect(rede).toHaveBeenCalledOnce();
      const corpo = JSON.parse(String(rede.mock.calls[0]![1]?.body));
      expect(corpo.mediaItems).toEqual(quatro.map(({ type, url }) => ({ type, url })));
      expect(corpo.externalId).toBe(entrega.id);
    });

    it("preserva o transporte do Reel aprovado do Drive e o link anterior válido", async () => {
      const anterior = "https://www.instagram.com/reel/abc/";
      rede.mockResolvedValueOnce(resposta("https://midia.invalid/video.mp4"));
      await expect(enviar("simulacao", { ...entrega, permalink: anterior }, reel, [video]))
        .resolves.toMatchObject({ status: "published", permalink: anterior });
      expect(rede).toHaveBeenCalledOnce();
      expect(JSON.parse(String(rede.mock.calls[0]![1]?.body))).toEqual({
        content: base.content, mediaItems: [{ type: "video", url: video.url }], publishNow: true,
        platforms: [{ platform: "instagram", accountId: "perfil", platformSpecificData: { contentType: "reel" } }],
      });
    });

    it("recusa outra rede na versão de vídeo", async () => {
      const alterada = { ...reel, targets: [{ ...destino, platform: "linkedin" }] };
      await expect(enviar("simulacao", entrega, alterada, [video])).rejects.toMatchObject({
        outcome: "failed", code: "marketing_destino_nao_autorizado",
      });
      expect(rede).not.toHaveBeenCalled();
    });
  });
}

it("consulta uma foto já enviada sem resolver a mídia de novo nem aceitar o novo link incorreto", async () => {
  rede.mockResolvedValueOnce(resposta("https://midia.invalid/foto.jpg"));
  await expect(pollDelivery("simulacao", { ...entrega, remote_id: "remoto", permalink: link }, base))
    .resolves.toMatchObject({ status: "published", remote_id: "remoto", permalink: link });
  expect(rede).toHaveBeenCalledOnce();
  expect(rede.mock.calls[0]![1]?.method).toBe("GET");
});

for (const [platform, provider] of [
  ["instagram", "zernio"], ["facebook", "zernio"], ["facebook", "maton"],
] as const) {
  const alvo: WorkflowTarget = {
    ...destino, platform, provider, account_type: platform === "instagram" ? "business" : "page",
    destination_id: provider === "maton" ? "maton:facebook-page:simulada:119" : destino.destination_id,
  };
  const postagem: MarketingDraft = { ...base, targets: [alvo], media_items: [base.media_items[0]!] };
  describe("Endereço da foto de biblioteca em " + platform + " por " + provider, () => {
    it.each([
      "", " ", "assinada", "https:incompleta", "http://midia.invalid/foto.jpg",
      "https://127.0.0.1/foto.jpg", "https://midia.invalid/foto.jpg ",
    ])("bloqueia endereço incorreto antes da chamada ao canal %#", async (url) => {
      for (const enviar of [dispatchDelivery, publishDestination]) {
        await expect(enviar("simulacao", { ...entrega, ...alvo }, postagem, [{ ...foto(10), url }]))
          .rejects.toMatchObject({ outcome: "failed", code: "marketing_midia_invalida" });
      }
      expect(rede).not.toHaveBeenCalled();
    });
  });
}

it("mantém o vídeo do Drive no carrossel misto e recusa sua substituição silenciosa", async () => {
  const misto: MarketingDraft = { ...base, media_items: [...reel.media_items, ...story.media_items] };
  await expect(dispatchDelivery("simulacao", entrega, misto, [{ ...video, assetId: null }, foto(10)]))
    .rejects.toMatchObject({ outcome: "failed", code: "marketing_midia_invalida" });
  expect(rede).not.toHaveBeenCalled();
  rede.mockResolvedValueOnce(resposta());
  await expect(dispatchDelivery("simulacao", entrega, misto, [video, foto(10)]))
    .resolves.toMatchObject({ status: "published", permalink: link });
  expect(JSON.parse(String(rede.mock.calls[0]![1]?.body)).mediaItems).toEqual([
    { type: "video", url: video.url }, { type: "image", url: foto(10).url },
  ]);
});

it("não associa o link geral de um recibo de várias contas ao Reel sem link próprio", async () => {
  rede.mockResolvedValueOnce(Response.json({ post: {
    _id: "remoto", platformPostUrl: "https://www.instagram.com/reel/geral/",
    platforms: [
      { platform: "instagram", accountId: "outra", status: "published" },
      { platform: "instagram", accountId: destino.destination_id, status: "published" },
    ],
  } }));
  await expect(dispatchDelivery("simulacao", entrega, reel, [video]))
    .resolves.toMatchObject({ status: "published", remote_id: "remoto", permalink: null });
});
