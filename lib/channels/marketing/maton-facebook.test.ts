// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchDelivery, publishDestination, type PublishMediaInput } from "./publisher";
import { validateDeliveryFormat, type Delivery, type MarketingDraft } from "./workflow-model";

vi.mock("../zernio/credentials", () => ({ zernioBaseUrl: vi.fn() }));
vi.mock("./media-inspector", () => ({ validateExternalMediaUrl: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
});

const pagina = {
  provider: "maton", platform: "facebook", account_type: "page",
  connection_id: "11111111-1111-4111-8111-111111111111",
  destination_id: "maton:facebook-page:simulada:118",
} as const;
const entrega: Delivery = {
  ...pagina, id: "entrega", organization_id: "empresa", post_id: "post", revision: 2,
  status: "sending", created_at: "2026-01-01T00:00:00Z", remote_id: null, permalink: null,
  error: null, metrics: null, metrics_at: null,
};
const foto = { type: "image", url: "https://arquivos.invalid/foto.png" } as const;
const outra = { ...foto, url: "https://arquivos.invalid/outra.png" };
const video = { type: "video", url: "https://arquivos.invalid/video.mp4" } as const;
const documento = { type: "document", url: "https://arquivos.invalid/doc.pdf" } as const;
const ativo = { type: "image", asset_id: "22222222-2222-4222-8222-222222222222" } as const;
const link = "https://exemplo.invalid/publicacao";
const versao: MarketingDraft = {
  title: "Teste", content: "Legenda", targets: [pagina], media_items: [foto],
};

function transporte(recibo: Record<string, string> = { post_id: "118_105" }) {
  const chamadas = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [{ id: "118", access_token: "simulado" }] }))
    .mockResolvedValueOnce(Response.json(recibo));
  vi.stubGlobal("fetch", chamadas);
  return chamadas;
}

describe("Maton na Página do Facebook", () => {
  it.each(["story", "reel", "short", "document"] as const)(
    "recusa a foto em %s tanto no compositor quanto na fila e no envio legado",
    async (formato) => {
      const chamadas = transporte();
      const post = { ...versao, targets: [{ ...pagina, content_type: formato }] };
      expect(() => validateDeliveryFormat(post)).toThrow(/Maton no Facebook/);
      for (const enviar of [dispatchDelivery, publishDestination]) {
        await expect(enviar("teste", entrega, post, [foto])).rejects.toMatchObject({
          outcome: "failed", code: "marketing_midia_invalida",
        });
      }
      expect(chamadas).not.toHaveBeenCalled();
    },
  );

  const divergencias: [string, MarketingDraft["media_items"], PublishMediaInput[]][] = [
    ["carrossel", [foto, outra], [foto, outra]],
    ["seleção truncada", [foto, outra], [foto]],
    ["foto extra", [foto], [foto, outra]],
    ["foto ausente", [foto], []],
    ["texto convertido em foto", [], [foto]],
    ["tipo alterado", [video], [foto]],
    ["documento", [documento], [documento]],
    ["URL trocada", [foto], [outra]],
    ["URL vazia", [ativo], [{ ...foto, assetId: ativo.asset_id, url: " " }]],
    ["ativo trocado", [ativo], [{ ...foto, assetId: "33333333-3333-4333-8333-333333333333" }]],
    ["ativo sem identificação", [ativo], [foto]],
  ];
  it.each(divergencias)("recusa %s antes de consultar a página", async (_, aprovadas, arquivos) => {
    const chamadas = transporte();
    const post = { ...versao, media_items: aprovadas };
    await expect(dispatchDelivery("teste", entrega, post, arquivos)).rejects.toMatchObject({
      outcome: "failed", code: "marketing_midia_invalida",
    });
    expect(chamadas).not.toHaveBeenCalled();
  });

  it("usa a seleção aprovada para a página mesmo quando a seleção geral é outra", async () => {
    const chamadas = transporte();
    const post = {
      ...versao, media_items: [foto, video],
      target_overrides: { [pagina.destination_id]: { media_items: [outra] } },
    };
    expect(() => validateDeliveryFormat(post)).not.toThrow();
    await expect(dispatchDelivery("teste", entrega, post, [foto])).rejects.toMatchObject({
      outcome: "failed", code: "marketing_midia_invalida",
    });
    expect(chamadas).not.toHaveBeenCalled();
    await expect(dispatchDelivery("teste", entrega, post, [outra])).resolves.toMatchObject({
      status: "published", remote_id: "118_105",
    });
    expect(chamadas).toHaveBeenCalledTimes(2);
  });

  const validas: [string, Partial<MarketingDraft>, PublishMediaInput[], string, object][] = [
    ["texto", { media_items: [] }, [], "feed", { message: "Legenda" }],
    ["link", { media_items: [], target_overrides: { facebook: { link_url: link } } },
      [], "feed", { message: "Legenda", link }],
    ["foto", { targets: [{ ...pagina, content_type: "feed" }] },
      [foto], "photos", { caption: "Legenda", url: foto.url }],
    ["foto da biblioteca", { media_items: [ativo] },
      [{ ...foto, assetId: ativo.asset_id }], "photos", { url: foto.url }],
    ["vídeo", { media_items: [video] }, [video], "videos", { file_url: video.url }],
  ];
  it.each(validas)("preserva %s", async (_, dados, arquivos, recurso, corpo) => {
    const chamadas = transporte();
    const post = { ...versao, ...dados };
    expect(() => validateDeliveryFormat(post)).not.toThrow();
    await expect(dispatchDelivery("teste", entrega, post, arquivos)).resolves.toMatchObject({
      status: "published", remote_id: "118_105",
    });
    expect(chamadas).toHaveBeenCalledTimes(2);
    const [url, opcoes] = chamadas.mock.calls[1]!;
    expect(new URL(String(url)).pathname.endsWith(`/118/${recurso}`)).toBe(true);
    expect(opcoes?.method).toBe("POST");
    expect(JSON.parse(String(opcoes?.body))).toMatchObject(corpo);
  });

  it("mantém pendente o aceite sem identificador, sem repetir a publicação", async () => {
    const chamadas = transporte({});
    await expect(dispatchDelivery("teste", entrega, versao, [foto])).resolves.toMatchObject({
      status: "awaiting_reconciliation", remote_id: null, error_code: "missing_remote_id",
    });
    expect(chamadas).toHaveBeenCalledTimes(2);
    const legado = transporte({});
    await expect(publishDestination("teste", entrega, versao, [foto])).resolves.toMatchObject({
      status: "unknown", remote_id: null, error_code: "missing_remote_id",
    });
    expect(legado).toHaveBeenCalledTimes(2);
  });

  it("não habilita o Instagram nem permite trocar a rede de uma entrega", async () => {
    const chamadas = transporte();
    const post = { ...versao, targets: [{ ...pagina, platform: "instagram" }] };
    expect(() => validateDeliveryFormat(post)).toThrow(/Maton/);
    await expect(dispatchDelivery("teste", { ...entrega, platform: "instagram" }, post, [foto]))
      .rejects.toMatchObject({ outcome: "failed" });
    await expect(dispatchDelivery("teste", entrega, post, [foto]))
      .rejects.toMatchObject({ outcome: "failed", code: "maton_destination_mismatch" });
    expect(chamadas).not.toHaveBeenCalled();
  });
});
