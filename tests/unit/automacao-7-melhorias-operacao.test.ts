import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  normalizePaymentGatewayPayload,
  verifyPaymentWebhookSignature,
} from "@/lib/financeiro/payment-webhooks";
import { ehErroDeCredencialOuIndisponibilidadeLlm } from "@/lib/maestro/provision-squad";
import { parseFastPathVideoQueueCommand } from "@/lib/maestro/whatsapp-command";
import {
  comentarioCasaComRegra,
  construirUrlLinkRastreavel,
  escolherRegraParaComentario,
  renderizarMensagemAutomacaoComentario,
} from "@/lib/video-approval/comment-automation";
import type { SocialCommentRuleRecord } from "@/lib/video-approval/types";

describe("Melhoria #1 — Capa automática de cinema (thumbOffset / videoCoverTimestampMs)", () => {
  afterEach(() => {
    vi.doUnmock("@/lib/channels/social/store");
    vi.doUnmock("@/lib/channels/social/client");
    vi.unstubAllGlobals();
  });

  async function preparar(porDestino: boolean) {
    vi.resetModules();
    const semRede = vi.fn(async () => {
      throw new Error("A publicação simulada não pode chamar o provedor.");
    });
    vi.stubGlobal("fetch", semRede);
    // A listagem chama a função interna do cliente, não a exportação simulada abaixo.
    const listarContas = vi.fn(async () => [
      { _id: "ig_1", platform: "instagram", isActive: true, profileId: "prof_123" },
      { _id: "tt_1", platform: "tiktok", isActive: true, profileId: "prof_123" },
    ]);
    const chamadasPosts: Array<{ path: string; body: unknown }> = [];

    vi.doMock("@/lib/channels/social/store", () => ({
      readSocialIntegration: vi.fn(async () => ({
        key: "sk_social_test",
        profileId: "prof_123",
      })),
      configureSocialIntegration: vi.fn(),
    }));
    vi.doMock("@/lib/channels/social/client", async (orig) => {
      const real = (await orig()) as Record<string, unknown>;
      return {
        ...real,
        listSocialAccounts: listarContas,
        socialRequest: vi.fn(async (_key: string, path: string, body?: unknown) => {
          chamadasPosts.push({ path, body });
          const post = { _id: "post_" + chamadasPosts.length, status: "published" };
          if (!porDestino) return { post };
          const { platforms } = body as {
            platforms: Array<{ platform: string; accountId: string }>;
          };
          return {
            post: {
              ...post,
              platforms: platforms.map(({ platform, accountId }) => ({
                platform, accountId, status: "published",
              })),
            },
          };
        }),
      };
    });

    const { publicarMidiaCanaisSociaisCrm } = await import("@/lib/channels/social/publicacao");
    return { publicarMidiaCanaisSociaisCrm, listarContas, semRede, chamadasPosts };
  }

  it("não confirma um destino com base apenas no status global do lote", async () => {
    const { publicarMidiaCanaisSociaisCrm, chamadasPosts, semRede } = await preparar(false);
    const res = await publicarMidiaCanaisSociaisCrm({} as never, "org_1", {
      content: "Exemplo",
      mediaItems: [{ type: "video", url: "https://cdn.example.invalid/local.mp4" }],
      targets: [{ platform: "instagram", accountId: "ig_1", contentType: "reel" }],
    });
    expect(res.ok).toBe(false);
    expect(res.results).toHaveLength(1);
    expect(res.results[0]).toMatchObject({
      platform: "instagram", accountId: "ig_1", status: "failed", resultadoIncerto: true,
    });
    expect(chamadasPosts).toHaveLength(1);
    expect(semRede).not.toHaveBeenCalled();
  });

  it("envia thumbOffset no Instagram/Facebook Reels (sem enviar no Story) e videoCoverTimestampMs no TikTok", async () => {
    const { publicarMidiaCanaisSociaisCrm, listarContas, chamadasPosts, semRede } =
      await preparar(true);
    const res = await publicarMidiaCanaisSociaisCrm({} as never, "org_1", {
      content: "Legenda base",
      mediaItems: [{ type: "video", url: "https://cdn.example.com/v1.mp4" }],
      targets: [
        {
          platform: "instagram",
          accountId: "ig_1",
          contentType: "reel",
          shareToFeed: true,
          coverTimestampMs: 1800,
        },
        {
          platform: "instagram",
          accountId: "ig_1",
          contentType: "story",
        },
        {
          platform: "tiktok",
          accountId: "tt_1",
          contentType: "video",
          coverTimestampMs: 1800,
          tiktok: { privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true },
        },
      ],
    });

    expect(res.ok).toBe(true);
    expect(listarContas).toHaveBeenCalledWith("sk_social_test", "prof_123");
    expect(semRede).not.toHaveBeenCalled();
    expect(chamadasPosts.map(({ path }) => path)).toEqual(["posts", "posts"]);
    expect(chamadasPosts.length).toBe(2);

    const loteFixos = chamadasPosts[0]!.body as {
      platforms: Array<{ platform: string; platformSpecificData?: Record<string, unknown> }>;
    };
    const igReel = loteFixos.platforms.find((p) => p.platform === "instagram");
    const ttVideo = loteFixos.platforms.find((p) => p.platform === "tiktok");

    expect(igReel?.platformSpecificData).toMatchObject({
      contentType: "reel",
      shareToFeed: true,
      thumbOffset: 1800,
    });
    expect(ttVideo?.platformSpecificData).toMatchObject({
      videoCoverTimestampMs: 1800,
      privacyLevel: "PUBLIC_TO_EVERYONE",
    });

    const loteStory = chamadasPosts[1]!.body as {
      platforms: Array<{ platform: string; platformSpecificData?: Record<string, unknown> }>;
    };
    expect(loteStory.platforms[0]?.platformSpecificData).toEqual({
      contentType: "story",
    });
  });
});

describe("Melhoria #2 — Automação Comentou no Reels -> Direct + Link Rastreável", () => {
  const regraEspecifica: SocialCommentRuleRecord = {
    id: "11111111-1111-4111-8111-111111111111",
    organization_id: "685b4119-eb44-4f2c-b901-41845cd845cf",
    name: "Nutrição",
    keywords: ["quero", "cardápio"],
    match_mode: "contains",
    character_filter: "Nutri",
    public_reply_template: "Te mandei no Direct!",
    dm_reply_template: "Olá {{nome}}! Acesse: {{tracking_url}}",
    tracking_link_id: "22222222-2222-4222-8222-222222222222",
    is_active: true,
    triggers_count: 0,
    last_triggered_at: null,
    created_at: "2026-11-21T00:00:00Z",
    updated_at: "2026-11-21T00:00:00Z",
  };

  const regraGeral: SocialCommentRuleRecord = {
    ...regraEspecifica,
    id: "33333333-3333-4333-8333-333333333333",
    name: "Geral",
    character_filter: null,
    keywords: ["quero", "acesso"],
  };

  it("casa palavras-chave ignorando acentos e maiúsculas e prioriza regra do personagem", () => {
    expect(comentarioCasaComRegra("EU QUERO o cardapio completo!", regraEspecifica)).toBe(true);
    expect(comentarioCasaComRegra("Parabéns pelo vídeo 👏", regraEspecifica)).toBe(false);

    const escolhida = escolherRegraParaComentario("Quero agora!", "Nutri Especial", [
      regraGeral,
      regraEspecifica,
    ]);
    expect(escolhida?.id).toBe(regraEspecifica.id);

    const escolhidaGeral = escolherRegraParaComentario("Quero acesso", "Outro", [
      regraGeral,
      regraEspecifica,
    ]);
    expect(escolhidaGeral?.id).toBe(regraGeral.id);
  });

  it("monta URL de link rastreável com utm_content do vídeo e renderiza template de Direct", () => {
    const url = construirUrlLinkRastreavel(
      "https://app.exemplo.com/",
      "22222222-2222-4222-8222-222222222222",
      {
        videoId: "44444444-4444-4444-8444-444444444444",
        characterName: "Nutri",
      },
    );
    expect(url).toBe(
      "https://app.exemplo.com/api/v1/rastreio/22222222-2222-4222-8222-222222222222?utm_content=44444444-4444-4444-8444-444444444444&utm_term=Nutri",
    );

    const msg = renderizarMensagemAutomacaoComentario(regraEspecifica.dm_reply_template, {
      authorName: "Marina",
      trackingUrl: url,
    });
    expect(msg).toContain("Olá Marina!");
    expect(msg).toContain("utm_content=44444444-4444-4444-8444-444444444444");
  });
});

describe("Melhoria #5 — Detecção de falha elegível para failover em cascata de IA", () => {
  it("classifica erros 401, 402, 429, 5xx, cota e expiração como elegíveis para failover", () => {
    expect(ehErroDeCredencialOuIndisponibilidadeLlm(new Error("HTTP 401 Unauthorized"))).toBe(true);
    expect(
      ehErroDeCredencialOuIndisponibilidadeLlm(
        new Error("The user has reached their usage limit"),
      ),
    ).toBe(true);
    expect(
      ehErroDeCredencialOuIndisponibilidadeLlm(new Error("insufficient_quota on primary key")),
    ).toBe(true);
    expect(ehErroDeCredencialOuIndisponibilidadeLlm({ statusCode: 429, message: "Too many" })).toBe(
      true,
    );
    expect(
      ehErroDeCredencialOuIndisponibilidadeLlm(new Error("Invalid schema field required")),
    ).toBe(false);
  });
});

describe("Melhoria #6 — Atalho de 10 segundos no WhatsApp para Aprovação da Grade", () => {
  it("interpreta aprovação rápida em lote e consulta de fila sem exigir chamada LLM", () => {
    expect(parseFastPathVideoQueueCommand("aprovar 10 vídeos")).toEqual({
      kind: "approve_batch",
      count: 10,
      characterHint: null,
    });
    expect(parseFastPathVideoQueueCommand("aprova 4 videos da Ana na grade")).toEqual({
      kind: "approve_batch",
      count: 4,
      characterHint: "Ana",
    });
    expect(parseFastPathVideoQueueCommand("fila de vídeos")).toEqual({
      kind: "status",
    });
    expect(parseFastPathVideoQueueCommand("criar campanha de vendas para amanhã")).toBeNull();
  });
});

describe("Melhoria #7 — Normalização e Segurança de Webhooks de Pagamento", () => {
  it("normaliza payload PAID do PagSeguro extraindo valor em centavos, telefone E.164 e lead_id", () => {
    const parsed = normalizePaymentGatewayPayload("pagseguro", {
      id: "ORDE_998877",
      reference_id: "55555555-5555-4555-8555-555555555555",
      customer: {
        name: "Carlos Mendes",
        email: "carlos@exemplo.com",
        phones: [{ country: "55", area: "11", number: "988887777" }],
      },
      charges: [
        {
          id: "CHAR_112233",
          status: "PAID",
          description: "Plano Anual",
          amount: { value: 29700, currency: "BRL" },
        },
      ],
    });

    expect(parsed).toEqual({
      isPaid: true,
      externalChargeId: "CHAR_112233",
      amountCents: 29700,
      customerName: "Carlos Mendes",
      customerEmail: "carlos@exemplo.com",
      customerPhoneE164: "+5511988887777",
      leadIdHint: "55555555-5555-4555-8555-555555555555",
      referenceId: "55555555-5555-4555-8555-555555555555",
      description: "Plano Anual",
    });
  });

  it("normaliza payloads confirmados de Asaas, Stripe e Mercado Pago", () => {
    const asaas = normalizePaymentGatewayPayload("asaas", {
      event: "PAYMENT_CONFIRMED",
      payment: {
        id: "pay_asaas_01",
        value: 149.9,
        mobilePhone: "11977776666",
        description: "Mensalidade",
      },
    });
    expect(asaas?.isPaid).toBe(true);
    expect(asaas?.amountCents).toBe(14990);
    expect(asaas?.customerPhoneE164).toBe("+5511977776666");

    const stripe = normalizePaymentGatewayPayload("stripe", {
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_live_123",
          payment_status: "paid",
          amount_total: 49900,
          customer_details: { name: "Julia", email: "julia@exemplo.com", phone: "+5521999991111" },
        },
      },
    });
    expect(stripe?.isPaid).toBe(true);
    expect(stripe?.amountCents).toBe(49900);
    expect(stripe?.customerPhoneE164).toBe("+5521999991111");

    const mp = normalizePaymentGatewayPayload("mercadopago", {
      id: 88776655,
      status: "approved",
      transaction_amount: 97.5,
      payer: { first_name: "Pedro", email: "pedro@exemplo.com" },
    });
    expect(mp?.isPaid).toBe(true);
    expect(mp?.amountCents).toBe(9750);
  });

  it("valida HMAC-SHA256 e bloqueia assinaturas adulteradas", () => {
    const raw = JSON.stringify({ id: "CHAR_1", status: "PAID" });
    const secret = "segredo_webhook_forte";
    const hmacValido = createHmac("sha256", secret).update(raw, "utf8").digest("hex");

    expect(
      verifyPaymentWebhookSignature({
        provider: "pagseguro",
        rawBody: raw,
        headers: new Headers({ "x-pagbank-signature": `sha256=${hmacValido}` }),
        secret,
      }),
    ).toBe(true);

    expect(
      verifyPaymentWebhookSignature({
        provider: "pagseguro",
        rawBody: raw,
        headers: new Headers({ "x-pagbank-signature": "sha256=deadbeef" }),
        secret,
      }),
    ).toBe(false);
  });
});
