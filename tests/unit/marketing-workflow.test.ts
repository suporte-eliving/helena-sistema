import { describe, it, expect, vi, afterEach } from "vitest";
import {
  draftSchema,
  publicMediaUrl,
  validateDeliveryFormat,
  aggregateDeliveryStatus,
  type Delivery,
  type MarketingDraft,
} from "@/lib/channels/marketing/workflow-model";
import { normalizeZernio, publishDestination } from "@/lib/channels/marketing/publisher";
const draft: MarketingDraft = {
  title: "Teste",
  content: "Legenda",
  media_items: [],
  targets: [
    {
      connection_id: "11111111-1111-4111-8111-111111111111",
      destination_id: "a",
      platform: "linkedin",
      provider: "zernio",
    },
  ],
};
const delivery = {
  id: "job",
  provider: "zernio",
  platform: "linkedin",
  destination_id: "a",
  connection_id: draft.targets[0]!.connection_id,
  remote_id: null,
} as Delivery;
afterEach(() => vi.unstubAllGlobals());
describe("Marketing operacional", () => {
  it("preserva a versão aprovada do Drive entre o rascunho e o worker", () => {
    const media = { asset_id: "11111111-1111-4111-8111-111111111111", type: "video", drive_version: "a".repeat(64) };
    const persisted = JSON.parse(JSON.stringify(draftSchema.parse({ ...draft, media_items: [media] })));
    expect(draftSchema.parse(persisted).media_items[0]?.drive_version).toBe(media.drive_version);
  });
  it("não confirma publicação sem identificador remoto", () =>
    expect(normalizeZernio({ status: "published" }, "a").status).toBe("unknown"));
  it("recusa conteúdo vazio e destinos repetidos", () => {
    expect(draftSchema.safeParse({ ...draft, content: "" }).success).toBe(false);
    expect(
      draftSchema.safeParse({ ...draft, targets: [...draft.targets, ...draft.targets] }).success,
    ).toBe(false);
  });
  it.each([
    "http://example.com/a",
    "https://127.0.0.1/a",
    "https://192.168.1.1/a",
    "https://[::1]/a",
    "https://user:pass@example.com/a",
  ])("recusa mídia privada/insegura %s", (url) => expect(publicMediaUrl(url)).toBe(false));
  it("aceita URL HTTPS pública", () =>
    expect(publicMediaUrl("https://example.com/video.mp4")).toBe(true));
  it("Instagram exige mídia", () =>
    expect(() =>
      validateDeliveryFormat({
        ...draft,
        targets: [{ ...draft.targets[0]!, platform: "instagram" }],
      }),
    ).toThrow("mídia"));
  it("YouTube exige vídeo", () =>
    expect(() =>
      validateDeliveryFormat({
        ...draft,
        media_items: [{ type: "image", url: "https://example.com/a.jpg" }],
        targets: [{ ...draft.targets[0]!, platform: "youtube" }],
      }),
    ).toThrow("vídeo"));
  it("não promete formatos Maton sem adaptador", () =>
    expect(() =>
      validateDeliveryFormat({
        ...draft,
        targets: [{ ...draft.targets[0]!, provider: "maton", platform: "instagram" }],
      }),
    ).toThrow("Maton"));
  it("Maton Telegram exige chat explícito", () =>
    expect(() =>
      validateDeliveryFormat({
        ...draft,
        targets: [{ ...draft.targets[0]!, provider: "maton", platform: "telegram" }],
      }),
    ).toThrow());
  it("aceitação com ID não é publicação", () =>
    expect(normalizeZernio({ post: { _id: "remote", status: "publishing" } }, "a").status).toBe(
      "submitted",
    ));
  it("não atribui status de outro destino", () =>
    expect(
      normalizeZernio(
        {
          post: {
            _id: "remote",
            status: "published",
            platforms: [{ accountId: "b", status: "published" }],
          },
        },
        "a",
      ).status,
    ).toBe("submitted"));
  it("status publicado do destino é confirmado", () =>
    expect(
      normalizeZernio(
        {
          post: {
            _id: "remote",
            platforms: [
              { accountId: "a", status: "published", platformPostUrl: "https://example.com/p" },
            ],
          },
        },
        "a",
      ),
    ).toMatchObject({ status: "published", permalink: "https://example.com/p" }));
  it("resposta sem ID é inconclusiva", () =>
    expect(normalizeZernio({}, "a").status).toBe("unknown"));
  it.each([
    ["published,failed", "partial"],
    ["published,submitted", "processing"],
    ["unknown,published", "unknown"],
    ["published,published", "published"],
    ["failed", "failed"],
  ])("agrega %s como %s", (states, status) =>
    expect(aggregateDeliveryStatus(states.split(","))).toBe(status),
  );
  it("envio Zernio usa chave de idempotência estável por entrega", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ post: { _id: "remote", status: "publishing" } }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetch);
    expect((await publishDestination("secret", delivery, draft, [])).status).toBe("submitted");
    const options = fetch.mock.calls[0]![1];
    expect(options.headers["Idempotency-Key"]).toBe("job");
    expect(options.redirect).toBe("error");
    expect(JSON.parse(options.body).publishNow).toBe(true);
  });
  it("timeout não é tratado como falha segura para repetir", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("timeout")));
    await expect(publishDestination("secret", delivery, draft, [])).rejects.toMatchObject({
      outcome: "unknown",
    });
  });
});
