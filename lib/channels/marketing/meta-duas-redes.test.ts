// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchDelivery, pollDelivery, publishDestination, type PublishMediaInput } from "./publisher";
import { validateDeliveryFormat, type Delivery, type MarketingDraft, type WorkflowTarget } from "./workflow-model";

vi.mock("../zernio/credentials", () => ({ zernioBaseUrl: () => "https://editor.invalid" }));
vi.mock("./media-inspector", () => ({ validateExternalMediaUrl: vi.fn() }));

const rede = vi.fn<typeof fetch>();
beforeEach(() => {
  rede.mockReset();
  vi.stubGlobal("fetch", rede);
});
afterEach(() => { vi.unstubAllGlobals(); });

const ig: WorkflowTarget = {
  provider: "zernio", platform: "instagram", account_type: "business",
  connection_id: "11111111-1111-4111-8111-111111111111", destination_id: "perfil",
};
const fb: WorkflowTarget = { ...ig, platform: "facebook", account_type: "page", destination_id: "pagina" };
function entrega(alvo: WorkflowTarget): Delivery {
  return {
    ...alvo, id: "entrega-" + alvo.platform, post_id: "post", organization_id: "empresa",
    status: "sending", revision: 1, created_at: "2026-12-30T00:00:00Z", remote_id: null,
    permalink: null, error: null, metrics: null, metrics_at: null,
    logical_dispatch_key: "chave-" + alvo.platform,
  };
}
const fotos = [1, 2, 3].map((n) => ({
  type: "image" as const, url: "https://midia.invalid/" + n + ".jpg",
  mimeType: "image/jpeg", width: 1080, height: 1920,
}));
const video = { type: "video" as const, url: "https://midia.invalid/primeiro.mp4" };
const proximo = { ...video, url: "https://midia.invalid/segundo.mp4" };
function post(tipo: "feed" | "story" | "reel", midias: PublishMediaInput[]): MarketingDraft {
  return {
    title: "Teste interno", content: tipo === "story" ? "" : "Legenda aprovada",
    targets: [ig, fb].map((alvo) => ({ ...alvo, content_type: tipo })),
    media_items: midias.map(({ type, url }) => ({ type, url })),
  };
}
function recibo(alvo: WorkflowTarget, plataforma = alvo.platform) {
  return Response.json({ post: {
    _id: "externo-" + alvo.platform, externalId: entrega(alvo).id,
    platforms: [{ accountId: alvo.destination_id, platform: plataforma, status: "published", platformPostId: "nativo" }],
  } });
}

describe("Mesma revisão, dois destinos explícitos e transporte simulado", () => {
  it.each([
    ["foto no feed", "feed", fotos.slice(0, 1)],
    ["carrossel de fotos", "feed", fotos],
    ["vídeo no feed", "feed", [video]],
    ["Reel", "reel", [video]],
    ["Story com foto", "story", fotos.slice(0, 1)],
    ["Story com vídeo", "story", [video]],
  ] as const)("preserva %s nas duas redes", async (_, tipo, itens) => {
    const midias = [...itens];
    const versao = post(tipo, midias);
    validateDeliveryFormat(versao);
    for (const alvo of [ig, fb]) {
      rede.mockResolvedValueOnce(recibo(alvo));
      const d = entrega(alvo);
      await expect(dispatchDelivery("teste", d, versao, midias)).resolves.toMatchObject({
        status: "published", remote_id: "externo-" + alvo.platform,
      });
      const [url, opcoes] = rede.mock.calls.at(-1)!;
      expect(url).toBe("https://editor.invalid/v1/posts");
      expect(new Headers(opcoes?.headers).get("Idempotency-Key")).toBe(d.logical_dispatch_key);
      const dados = JSON.parse(String(opcoes?.body));
      expect(dados.content).toBe(versao.content);
      expect(dados.publishNow).toBe(true);
      expect(dados.mediaItems).toEqual(midias.map(({ type, url }) => ({ type, url })));
      expect(dados.platforms).toMatchObject([{ platform: alvo.platform, accountId: alvo.destination_id }]);
      if (tipo !== "feed") expect(dados.platforms[0].platformSpecificData.contentType).toBe(tipo);
    }
    expect(rede).toHaveBeenCalledTimes(2);
  });

  it("impede agendamento explícito duplicado com compartilhamento nativo da Meta", () => {
    const versao = post("story", [video]);
    expect(() => validateDeliveryFormat({ ...versao, crosspost_policy: "meta_native_ig_to_fb" })).toThrow(/duplicada/);
    expect(rede).not.toHaveBeenCalled();
  });
});

describe("Segurança de vídeos no Instagram", () => {
  it.each(["story", "reel"] as const)("recusa dois vídeos no mesmo %s antes de reservar e de enviar", async (tipo) => {
    const versao = post(tipo, [video, proximo]);
    versao.targets = versao.targets.slice(0, 1);
    expect(() => validateDeliveryFormat(versao)).toThrow(/único vídeo/);
    for (const enviar of [dispatchDelivery, publishDestination]) {
      await expect(enviar("teste", entrega(ig), versao, [video, proximo])).rejects.toMatchObject({
        code: "marketing_midia_invalida",
      });
    }
    expect(rede).not.toHaveBeenCalled();
  });

  it("aceita os dois vídeos juntos no feed quando o destino é só Instagram", () => {
    const versao = post("feed", [video, proximo]);
    versao.targets = versao.targets.slice(0, 1);
    expect(() => validateDeliveryFormat(versao)).not.toThrow();
  });

  it("não confirma um Reel com o recibo de outra rede, inclusive na consulta", async () => {
    const d = entrega(ig);
    const versao = post("reel", [video]);
    for (const enviar of [dispatchDelivery, publishDestination]) {
      rede.mockResolvedValueOnce(recibo(ig, "facebook"));
      await expect(enviar("teste", d, versao, [video])).resolves.toMatchObject({
        status: "awaiting_reconciliation", remote_id: null, permalink: null,
      });
    }
    rede.mockResolvedValueOnce(recibo(ig, "facebook"));
    await expect(pollDelivery("teste", { ...d, remote_id: "externo-instagram" }, versao))
      .resolves.toMatchObject({ status: "awaiting_reconciliation", remote_id: "externo-instagram" });
    expect(rede.mock.calls.map(([, opcoes]) => opcoes?.method)).toEqual(["POST", "POST", "GET"]);
  });
});

describe("Reconciliação de vídeo sem reenvio", () => {
  const d = entrega(ig);
  const versao = post("reel", [video]);
  const alvo = { accountId: ig.destination_id, platform: ig.platform, status: "published" };
  const enviar = () => dispatchDelivery("teste", d, versao, [video]);

  it.each([200, 202])("preserva só o protocolo enquanto falta confirmação por conta no HTTP %i", async (status) => {
    rede.mockResolvedValueOnce(Response.json({ post: { _id: "post", status: "published" } }, { status }));
    const resultado = await enviar();
    expect(resultado).toMatchObject({ status: "awaiting_reconciliation", remote_id: "post", permalink: null });
    rede.mockResolvedValueOnce(Response.json({ post: { platforms: [{ ...alvo, platformPostId: "nativo" }] } }));
    await expect(pollDelivery("teste", { ...d, remote_id: resultado.remote_id }, versao))
      .resolves.toMatchObject({ status: "published", remote_id: "post" });
    expect(rede.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "GET"]);
    expect(rede.mock.calls[1]?.[0]).toBe("https://editor.invalid/v1/posts/post");
  });

  it.each([
    { isDraft: true }, { status: "draft" }, { idempotencyKey: "outra" }, { externalId: "outra" },
    { platforms: [alvo, alvo] }, { platforms: [{ ...alvo, account_id: "outra" }] },
    { platforms: [{ ...alvo, accountId: "outra" }] },
  ])("não aceita recibo contraditório %#", async (campos) => {
    rede.mockResolvedValueOnce(Response.json({ post: { _id: "novo", platforms: [alvo], ...campos } }));
    await expect(enviar()).resolves.toMatchObject({ status: "awaiting_reconciliation", remote_id: null });
  });

  it("não grava mensagens do provedor nem links temporários de erro ao reconciliar uma falha parcial", async () => {
    const mensagem = "https://midia.invalid/privado?codigo=amostra";
    rede.mockResolvedValueOnce(Response.json({
      message: mensagem,
      post: { _id: "post", platforms: [{ ...alvo, status: "failed", error: mensagem }] },
    }, { status: 207 }));
    const r = await enviar();
    expect(r).toMatchObject({ remote_id: "post", status: "failed", permalink: null });
    expect(JSON.stringify(r)).not.toContain("amostra");
  });

  it.each([400, 403, 409, 500])("protege o texto livre em resposta HTTP %i", async (status) => {
    rede.mockResolvedValueOnce(Response.json({ message: "amostra confidencial" }, { status }));
    await expect(enviar()).rejects.toMatchObject({ message: expect.not.stringContaining("amostra") });
    expect(rede).toHaveBeenCalledOnce();
  });
});
