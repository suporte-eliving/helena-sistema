import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Ambiente from "@/lib/env";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireSupportWrite: vi.fn(),
  seEstudioDesligado: vi.fn(),
  garantirEstudioRodando: vi.fn(),
  marcaDaSaida: vi.fn(),
  audit: vi.fn(),
  createAdminClient: vi.fn(),
  createClient: vi.fn(),
  sendMessageHandler: vi.fn(),
  assumirConversaAposEnvio: vi.fn(),
  generateText: vi.fn(),
  loadCredential: vi.fn(),
  createDefaultRegistry: vi.fn(),
  readSocialIntegration: vi.fn(),
  configureSocialIntegration: vi.fn(),
  valorDaInstalacao: vi.fn(),
  listAuthorizedDestinationsForOrg: vi.fn(),
  isMarketingDriveMode: vi.fn(),
  garantirBucketMidiaSocial: vi.fn(),
  findExistingEstudioMarketingAsset: vi.fn(),
  registerEstudioMarketingAsset: vi.fn(),
  queueEstudioMarketingPublication: vi.fn(),
}));

vi.mock("@/lib/video-approval/publisher", () => ({
  garantirBucketMidiaSocial: mocks.garantirBucketMidiaSocial,
}));

vi.mock("@/lib/marketing/drive", () => ({ readDriveAsset: vi.fn() }));
vi.mock("@/lib/marketing/drive-delivery", () => ({ createDriveDeliveryUrl: vi.fn() }));

vi.mock("@/lib/marketing/drive-mode", () => ({
  isMarketingDriveMode: mocks.isMarketingDriveMode,
  DRIVE_ONLY_MESSAGE: "Envie o vídeo à pasta do Google Drive e aprove-o em Marketing → Mídias.",
}));

vi.mock("@/lib/channels/marketing/store", () => ({
  listAuthorizedDestinationsForOrg: mocks.listAuthorizedDestinationsForOrg,
}));

vi.mock("@/lib/channels/marketing/service", () => ({
  MarketingServiceError: class extends Error {},
  estudioMarketingAssetIdentity: () => ({ id: "55555555-5555-4555-8555-555555555555", objectKey: "a".repeat(64) }),
  findExistingEstudioMarketingAsset: mocks.findExistingEstudioMarketingAsset,
  registerEstudioMarketingAsset: mocks.registerEstudioMarketingAsset,
  queueEstudioMarketingPublication: mocks.queueEstudioMarketingPublication,
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: mocks.requireRole,
}));

vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof Ambiente>();
  return {
    ...real,
    env: { ...real.env, ESTUDIO_PROXY_SECRET: "assinatura-sintetica-de-teste-local-0001" },
  };
});

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: mocks.requireSupportWrite,
}));

vi.mock("@/lib/estudio/modulo", () => ({
  seEstudioDesligado: mocks.seEstudioDesligado,
}));

vi.mock("@/lib/estudio/supervisor", () => ({
  garantirEstudioRodando: mocks.garantirEstudioRodando,
}));

vi.mock("@/lib/branding/saida", () => ({
  marcaDaSaida: mocks.marcaDaSaida,
}));

vi.mock("@/lib/audit", () => ({
  audit: mocks.audit,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: mocks.createClient,
}));

vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: mocks.sendMessageHandler,
}));

vi.mock("@/lib/inbox/assumir-conversa-apos-envio", () => ({
  assumirConversaAposEnvio: mocks.assumirConversaAposEnvio,
}));

vi.mock("ai", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  return {
    ...real,
    generateText: mocks.generateText,
  };
});

vi.mock("@/lib/ai/credentials", () => ({
  loadCredential: mocks.loadCredential,
}));

vi.mock("@/lib/agent-engine/edge/llm/providers", () => ({
  createDefaultRegistry: mocks.createDefaultRegistry,
}));

vi.mock("@/lib/channels/social/store", () => ({
  readSocialIntegration: mocks.readSocialIntegration,
  configureSocialIntegration: mocks.configureSocialIntegration,
}));

vi.mock("@/lib/instalacao/config", () => ({
  valorDaInstalacao: mocks.valorDaInstalacao,
}));

import { POST as postEstudioAi } from "@/app/api/v1/estudio/ai/route";
import { GET as getPublicMedia } from "@/app/api/v1/estudio/public-media/[token]/route";
import { GET as getEstudioSocial, POST as postEstudioSocial } from "@/app/api/v1/estudio/social/route";
import { GET as getEstudioStatus } from "@/app/api/v1/estudio/status/route";
import {
  GET as getWhatsappDestinos,
  POST as postWhatsappDestinos,
} from "@/app/api/v1/estudio/whatsapp-destinos/route";
import { isPublicPath } from "@/lib/auth/public-paths";
import {
  consultarStatusPostCrm,
  gerarLinkConexaoPublicacaoCrm,
  listarContasPublicacaoCrm,
  publicarMidiaCanaisSociaisCrm,
} from "@/lib/channels/social/publicacao";
import { cabecalhosAssinadosDoEstudio, segredoDoProxyEstudio } from "@/lib/estudio/assinatura-proxy";
import { POST as postEstudioUi } from "@/app/api/v1/estudio/ui/[[...path]]/route";
import {
  gerarCopySocialMultiRede,
  truncarEmFronteiraDePalavra,
} from "@/lib/estudio/social-copy-ai";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const CONV_ID_1 = "33333333-3333-4333-8333-333333333333";
const CONV_ID_2 = "44444444-4444-4444-8444-444444444444";

const destino = (network: string, remoteDestinationId: string) => ({
  id: "id-" + remoteDestinationId, grantId: "grant-" + remoteDestinationId, network,
  organizationId: ORG_ID, remoteDestinationId, connectionEnabled: true, grantEnabled: true, brandId: null,
});

describe("Estúdio de Conteúdo — canais sociais unificados, WhatsApp destinos e copy IA", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mocks.requireSupportWrite.mockResolvedValue(null);
    mocks.listAuthorizedDestinationsForOrg.mockResolvedValue([
      destino("instagram", "destino"), destino("instagram", "acc-ig"),
      destino("instagram", "ig"), destino("tiktok", "tt"), destino("youtube", "yt"),
    ]);
    mocks.isMarketingDriveMode.mockResolvedValue(false);
    mocks.garantirBucketMidiaSocial.mockResolvedValue("social-media");
    mocks.findExistingEstudioMarketingAsset.mockResolvedValue(null);
    mocks.registerEstudioMarketingAsset.mockResolvedValue(undefined);
    mocks.queueEstudioMarketingPublication.mockResolvedValue({
      ok: true, postId: CONV_ID_1, post_id: CONV_ID_1, action: "review", status: "review", queued: false,
    });
    mocks.seEstudioDesligado.mockResolvedValue(null);
    mocks.garantirEstudioRodando.mockResolvedValue({
      online: true,
      mode: "external",
      detail: "ok",
    });
    mocks.marcaDaSaida.mockResolvedValue({
      nome: "Marca Teste",
      accent: "#10b981",
      logoUrl: null,
    });
    mocks.requireRole.mockResolvedValue({
      ok: true,
      user: { id: USER_ID, idioma: "pt-BR" },
      org: { orgId: ORG_ID, role: "admin" },
    });
    mocks.valorDaInstalacao.mockResolvedValue({ valor: null, fonte: "ausente" });
  });

  describe("gerarCopySocialMultiRede e limites estritos por rede", () => {
    it("aplica fallback determinístico em PT-BR sem erro 500 quando não há credencial LLM e respeita limites", async () => {
      mocks.createAdminClient.mockReturnValue({
        from: () => ({
          select: () => ({
            eq: () => ({
              in: () => ({
                eq: () => ({
                  order: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          }),
        }),
      });

      const tituloLongo =
        "Como estruturar processos comerciais previsíveis para escalar vendas recorrentes com atendimento consultivo rápido em todas as etapas";
      const resultado = await gerarCopySocialMultiRede({
        orgId: ORG_ID,
        title: tituloLongo,
        brief:
          "Mostramos os 3 pilares práticos de qualificação, cadência de retorno e fechamento sem perder agilidade na operação diária.",
        platforms: ["instagram", "twitter", "bluesky", "threads", "youtube", "whatsapp", "linkedin"],
      });

      expect(resultado.source).toBe("fallback");
      expect(resultado.youtubeTitle.length).toBeLessThanOrEqual(95);
      expect(resultado.byPlatform.twitter!.length).toBeLessThanOrEqual(280);
      expect(resultado.byPlatform.bluesky!.length).toBeLessThanOrEqual(300);
      expect(resultado.byPlatform.threads!.length).toBeLessThanOrEqual(500);
      expect(resultado.byPlatform.whatsapp!.length).toBeLessThanOrEqual(1024);
      expect(resultado.byPlatform.whatsapp).not.toMatch(/#[a-zA-Z0-9_]+/);
      expect(resultado.byPlatform.instagram).toMatch(/#[a-zA-Z0-9_]+/);
    });

    it("trunca em fronteira de palavra textos da IA que excedam 280/300/500/95 caracteres", async () => {
      mocks.createAdminClient.mockReturnValue({
        from: () => ({
          select: () => ({
            eq: () => ({
              in: () => ({
                eq: () => ({
                  order: async () => ({
                    data: [
                      {
                        id: "cred-1",
                        organization_id: ORG_ID,
                        provider: "openai",
                        is_active: true,
                        validated_at: "2026-10-01T00:00:00Z",
                        validation_error: null,
                        models_available: ["gpt-4.1-mini"],
                      },
                    ],
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        }),
      });
      mocks.loadCredential.mockResolvedValue({ apiKey: "sk-test-valid" });
      mocks.createDefaultRegistry.mockReturnValue({
        openai: () => "mock-model",
      });

      const fraseRepetida = "Estratégia sólida de vendas consultivas com acompanhamento diário ";
      mocks.generateText.mockResolvedValue({
        text: JSON.stringify({
          baseCaption: fraseRepetida.repeat(8),
          youtubeTitle: fraseRepetida.repeat(3),
          byPlatform: {
            twitter: fraseRepetida.repeat(7),
            bluesky: fraseRepetida.repeat(8),
            threads: fraseRepetida.repeat(12),
            whatsapp: `Oi! Veja este vídeo novo ${fraseRepetida.repeat(3)} #vendas #promo`,
          },
        }),
      });

      const copia = await gerarCopySocialMultiRede({
        orgId: ORG_ID,
        title: "Estratégia Comercial",
        platforms: ["twitter", "bluesky", "threads", "whatsapp", "youtube"],
      });

      expect(copia.source).toBe("ai");
      expect(copia.youtubeTitle.length).toBeLessThanOrEqual(95);
      expect(copia.byPlatform.twitter!.length).toBeLessThanOrEqual(280);
      expect(copia.byPlatform.bluesky!.length).toBeLessThanOrEqual(300);
      expect(copia.byPlatform.threads!.length).toBeLessThanOrEqual(500);
      expect(copia.byPlatform.whatsapp).not.toContain("#vendas");
      expect(truncarEmFronteiraDePalavra("um dois tres quatro cinco", 14)).toBe("um dois tres…");
    });
  });

  describe("listarContasPublicacaoCrm, publicarMidiaCanaisSociaisCrm e status", () => {
    it("retorna configured=false quando nem a empresa nem a instalação possuem integração social", async () => {
      mocks.readSocialIntegration.mockResolvedValue(null);
      mocks.valorDaInstalacao.mockResolvedValue({ valor: null, fonte: "ausente" });

      const estado = await listarContasPublicacaoCrm({} as never, ORG_ID);
      expect(estado.configured).toBe(false);
      expect(estado.profileId).toBeNull();
      expect(estado.accounts).toEqual([]);
      expect(estado.networks.length).toBeGreaterThanOrEqual(10);
    });

    it("lista contas ativas como provider crm_social e agrupa publicações por legenda efetiva com timeout de 60s", async () => {
      mocks.readSocialIntegration.mockResolvedValue({
        key: "social-key-test",
        profileId: "65f1a2b3c4d5e6f7a8b9c0d1",
      });

      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/v1/accounts")) {
          return new Response(
            JSON.stringify({
              accounts: [
                {
                  _id: "acc-ig",
                  platform: "instagram",
                  username: "marca.oficial",
                  displayName: "Marca Oficial",
                  isActive: true,
                  profileId: "65f1a2b3c4d5e6f7a8b9c0d1",
                },
                {
                  _id: "acc-yt",
                  platform: "youtube",
                  username: "canalmarca",
                  displayName: "Canal Marca",
                  isActive: true,
                  profileId: "65f1a2b3c4d5e6f7a8b9c0d1",
                },
                {
                  _id: "acc-inativa",
                  platform: "tiktok",
                  username: "antiga",
                  isActive: false,
                  profileId: "65f1a2b3c4d5e6f7a8b9c0d1",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts") && init?.method === "POST") {
          const parsedBody = JSON.parse(String(init.body)) as {
            platforms: Array<{ platform: string; accountId: string }>;
          };
          return new Response(
            JSON.stringify({
              post: {
                _id: "post-123",
                status: "published",
                platforms: parsedBody.platforms.map((p) => ({
                  platform: p.platform,
                  accountId: p.accountId,
                  status: "published",
                  platformPostId: `remote-${p.platform}`,
                  platformPostUrl: `https://social.example.com/${p.platform}/1`,
                })),
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts/post-123")) {
          return new Response(
            JSON.stringify({
              post: {
                _id: "post-123",
                status: "published",
                publishedAt: "2026-11-06T20:00:00Z",
                platforms: [
                  {
                    platform: "instagram",
                    accountId: "acc-ig",
                    status: "published",
                    platformPostUrl: "https://social.example.com/instagram/1",
                  },
                ],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/v1/connect/instagram")) {
          return new Response(
            JSON.stringify({ authUrl: "https://oauth.social.example.com/authorize?state=xyz" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const contas = await listarContasPublicacaoCrm({} as never, ORG_ID);
      expect(contas.configured).toBe(true);
      expect(contas.accounts).toEqual([
        {
          accountId: "acc-ig",
          platform: "instagram",
          username: "marca.oficial",
          displayName: "Marca Oficial",
          canPost: true,
          provider: "crm_social",
        },
        {
          accountId: "acc-yt",
          platform: "youtube",
          username: "canalmarca",
          displayName: "Canal Marca",
          canPost: true,
          provider: "crm_social",
        },
      ]);

      const link = await gerarLinkConexaoPublicacaoCrm(
        {} as never,
        ORG_ID,
        "Empresa Demo",
        "Marca Demo",
        "instagram",
        "https://crm.example.com/auth/social-return",
      );
      expect(link.authUrl).toBe("https://oauth.social.example.com/authorize?state=xyz");

      const publicacao = await publicarMidiaCanaisSociaisCrm({} as never, ORG_ID, {
        content: "Legenda padrão",
        captionsByPlatform: {
          instagram: "Legenda exclusiva IG #reels",
          youtube: "Descrição completa para Shorts",
        },
        mediaItems: [{ type: "video", url: "https://storage.example.com/signed.mp4" }],
        targets: [
          { platform: "instagram", accountId: "acc-ig" },
          { platform: "youtube", accountId: "acc-yt", youtubeTitle: "Título Curto Shorts" },
        ],
      });

      expect(publicacao.ok).toBe(true);
      expect(publicacao.postId).toBe("post-123");
      expect(publicacao.results).toHaveLength(2);
      expect(publicacao.results[0]?.permalink).toBe("https://social.example.com/instagram/1");

      const chamadasPost = fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/v1/posts"));
      expect(chamadasPost).toHaveLength(2);
      const corpoYoutube = JSON.parse(String(chamadasPost[1]?.[1]?.body)) as {
        publishNow?: boolean;
        platforms: Array<{ platformSpecificData?: { title?: string } }>;
      };
      expect(corpoYoutube.publishNow).toBe(true);
      expect(corpoYoutube.platforms[0]?.platformSpecificData?.title).toBe("Título Curto Shorts");

      const status = await consultarStatusPostCrm({} as never, ORG_ID, "post-123");
      expect(status.status).toBe("published");
      expect(status.results[0]?.permalink).toBe("https://social.example.com/instagram/1");
    });
  });

  describe("public-media com imagens e rotas canônicas do Estúdio", () => {
    it("aceita extensões de imagem em public-paths e na rota public-media, bloqueando extensões inválidas", async () => {
      const hex = "b".repeat(64);
      expect(isPublicPath(`/api/v1/estudio/public-media/${hex}.png`)).toBe(true);
      expect(isPublicPath(`/api/v1/estudio/public-media/${hex}.jpg`)).toBe(true);
      expect(isPublicPath(`/api/v1/estudio/public-media/${hex}.jpeg`)).toBe(true);
      expect(isPublicPath(`/api/v1/estudio/public-media/${hex}.webp`)).toBe(true);
      expect(isPublicPath(`/api/v1/estudio/public-media/${hex}.svg`)).toBe(false);
      expect(isPublicPath("/api/v1/estudio/ai")).toBe(true);
      expect(isPublicPath("/api/v1/estudio/social")).toBe(true);
      expect(isPublicPath("/api/v1/estudio/whatsapp-destinos")).toBe(true);
      expect(isPublicPath("/api/v1/estudio/social/extra")).toBe(false);

      const fetchUpstream = vi.fn(
        async (_input: string | URL | Request) =>
          new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
            status: 200,
            headers: { "content-type": "image/png" },
          }),
      );
      vi.stubGlobal("fetch", fetchUpstream);

      const req = new NextRequest(`https://crm.example.com/api/v1/estudio/public-media/${hex}.png`);
      const res = await getPublicMedia(req, { params: Promise.resolve({ token: `${hex}.png` }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(String(fetchUpstream.mock.calls[0]?.[0])).toContain(`/public-media/${hex}`);
    });

    it("executa generate_social_copy em POST /api/v1/estudio/ai com HMAC interno", async () => {
      mocks.createAdminClient.mockReturnValue({
        from: () => ({
          select: () => ({
            eq: () => ({
              in: () => ({
                eq: () => ({
                  order: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          }),
        }),
      });

      const ts = String(Date.now());
      const sig = createHmac("sha256", segredoDoProxyEstudio())
        .update(`mcp-bridge:v1:${ts}`)
        .digest("hex");

      const req = new NextRequest("http://localhost:3000/api/v1/estudio/ai", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-estudio-org-id": ORG_ID,
          "x-estudio-mcp-ts": ts,
          "x-estudio-mcp-sig": sig,
        },
        body: JSON.stringify({
          action: "generate_social_copy",
          title: "Bastidores da operação comercial",
          platforms: ["instagram", "twitter", "whatsapp"],
        }),
      });

      const res = await postEstudioAi(req);
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        data: { source: string; byPlatform: Record<string, string> };
      };
      expect(json.data.source).toBe("fallback");
      expect(json.data.byPlatform.twitter!.length).toBeLessThanOrEqual(280);
    });

    const pngDeTeste = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );

    describe("revisão do Estúdio pelo Marketing", () => {
      const storagePath = `${ORG_ID}/marketing/estudio/${"a".repeat(64)}.png`;
      const existente = {
        id: "55555555-5555-4555-8555-555555555555", storageBucket: "social-media",
        storagePath, mediaKind: "image", mimeType: "image/png",
      };
      function cenario(opcoes: { resposta?: Response } = {}) {
        const upload = vi.fn().mockResolvedValue({ error: null });
        const assinar = vi.fn().mockResolvedValue({ data: { signedUrl: "https://storage.invalid/conteudo" }, error: null });
        const bucket = vi.fn(() => ({ upload, createSignedUrl: assinar }));
        mocks.createAdminClient.mockReturnValue({ storage: { from: bucket } });
        const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
          if (!String(input).includes("/workspace/assets")) throw new Error("Chamada fora do Estúdio");
          return opcoes.resposta ?? new Response(pngDeTeste, {
            headers: { "content-type": "image/png" },
          });
        });
        vi.stubGlobal("fetch", fetchMock);
        const executar = (extra: Record<string, unknown> = {}) => postEstudioSocial(
          new NextRequest("https://crm.invalid/api/v1/estudio/social", {
            method: "POST", body: JSON.stringify({
              action: "publish", asset_id: "arte-1", content: "Conferir",
              targets: [{ platform: "instagram", account_id: "destino" }], ...extra,
            }),
          }),
        );
        return { executar, fetchMock, bucket, upload, assinar };
      }

      const body = { action: "publish", asset_id: "arte-1", targets: [{ platform: "instagram", account_id: "destino" }] };
      const proxy = (payload: Record<string, unknown> | null, userId = USER_ID, role = "admin") => {
        const req = new NextRequest("https://crm.invalid/api/v1/estudio/social?accounts=1", {
          method: payload ? "POST" : "GET",
          headers: cabecalhosAssinadosDoEstudio({ orgId: ORG_ID, userId, role }),
          ...(payload ? { body: JSON.stringify(payload) } : {}),
        });
        return payload ? postEstudioSocial(req) : getEstudioSocial(req);
      };
      const adminProxy = (role: string | null, status = "active", revogado: string | null = null, falha = false) => {
        const eq = vi.fn();
        const is = vi.fn();
        const from = vi.fn((tabela: string) => {
          const row = tabela === "organizations" ? { status } : role ? { role, revoked_at: revogado } : null;
          const q = {
            select: () => q,
            eq: (k: string, v: string) => { eq(tabela, k, v); return q; },
            is: (k: string, v: null) => { is(tabela, k, v); return q; },
            maybeSingle: async () => ({ data: row, error: falha ? { message: "indisponível" } : null }),
          };
          return q;
        });
        const storage = { from: vi.fn(() => ({
          createSignedUrl: async () => ({ data: { signedUrl: "https://storage.invalid/midia" }, error: null }),
        })) };
        mocks.createAdminClient.mockReturnValue({ from, storage });
        return { from, eq, is, storage };
      };

      it.each([
        [null, "active", null], ["viewer", "active", null], ["owner", "active", null],
        ["admin", "suspended", null], ["agent", "active", "2026-12-01"],
      ] as const)("nega o proxy sem vínculo vigente (%s, %s, %s)", async (role, status, revogado) => {
        const { eq, is, storage } = adminProxy(role, status, revogado);
        for (const pedido of [null, { action: "accounts" }, body]) {
          expect((await proxy(pedido)).status).toBe(403);
        }
        expect(eq).toHaveBeenCalledWith("organizations", "id", ORG_ID);
        expect(eq).toHaveBeenCalledWith("user_organizations", "organization_id", ORG_ID);
        expect(eq).toHaveBeenCalledWith("user_organizations", "user_id", USER_ID);
        expect(is).toHaveBeenCalledWith("user_organizations", "revoked_at", null);
        expect(mocks.listAuthorizedDestinationsForOrg).not.toHaveBeenCalled();
        expect(storage.from).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it("não transfere permissões de administrador por cabeçalho ou por erro na releitura", async () => {
        adminProxy("agent");
        expect((await proxy({ action: "authorize", platform: "instagram" })).status).toBe(403);
        mocks.findExistingEstudioMarketingAsset.mockResolvedValueOnce(existente);
        expect((await proxy(body)).status).toBe(200);
        expect(mocks.listAuthorizedDestinationsForOrg).toHaveBeenCalledWith(ORG_ID,
          expect.objectContaining({ userId: USER_ID, userRole: "agent" }));
        expect(mocks.queueEstudioMarketingPublication.mock.calls[0]?.[0]).toMatchObject({
          actorRole: "agent", actorUserId: USER_ID, organizationId: ORG_ID,
        });
        adminProxy("admin", "active", null, true);
        expect((await proxy(body)).status).toBe(503);
        expect(mocks.queueEstudioMarketingPublication).toHaveBeenCalledTimes(1);
      });

      it("sem identidade de operador não lista contas nem cria revisão nem nova conexão", async () => {
        const { from } = adminProxy("admin");
        for (const pedido of [body, null, { action: "accounts" }, { action: "authorize", platform: "instagram" }]) {
          expect((await proxy(pedido, "00000000-0000-0000-0000-000000000000")).status).toBe(403);
        }
        expect(from).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it("não permite vinculação durante acompanhamento com escrita, inclusive no primeiro salto do Estúdio", async () => {
        mocks.requireRole.mockResolvedValue({
          ok: true, user: { id: USER_ID, support: { status: "active", access_mode: "full", organization_id: ORG_ID } },
          org: { orgId: ORG_ID, role: "admin" },
        });
        adminProxy("admin");
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        const direto = await postEstudioSocial(new NextRequest("https://crm.invalid/api/v1/estudio/social", {
          method: "POST", body: JSON.stringify({ action: "authorize", platform: "instagram" }),
        }));
        expect(direto.status).toBe(403);
        for (const action of ["social_connect_link", "social_disconnect"]) {
          const req = new NextRequest("https://crm.invalid/api/v1/estudio/ui/api/workspace", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action, provider: "crm_social", platform: "instagram" }),
          });
          expect((await postEstudioUi(req, { params: Promise.resolve({ path: ["api", "workspace"] }) })).status).toBe(403);
        }
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mocks.garantirEstudioRodando).not.toHaveBeenCalled();
      });

      it.each(["agent", "manager", "admin"])("lista só a conta autorizada em GET e POST sem recursão de snapshots para %s", async (role) => {
        adminProxy(role);
        const perfil = "65f1a2b3c4d5e6f7a8b9c0d1";
        mocks.readSocialIntegration.mockResolvedValue({ key: "social-key-test", profileId: perfil });
        mocks.listAuthorizedDestinationsForOrg.mockResolvedValue([destino("instagram", "destino")]);
        const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
          if (!String(input).endsWith("/v1/accounts?profileId=" + perfil)) throw new Error("Chamada inesperada");
          return Response.json({ accounts: ["destino", "privada"].map((_id) => ({
            _id, username: _id, platform: "instagram", isActive: true, profileId: perfil,
          })) });
        });
        vi.stubGlobal("fetch", fetchMock);
        for (const pedido of [null, { action: "accounts" }]) {
          const resposta = await proxy(pedido);
          const json = await resposta.json();
          expect(resposta.status).toBe(200);
          expect(json.data.accounts).toEqual([expect.objectContaining({ accountId: "destino", canPost: true })]);
          expect(json.data.canOpenMarketing).toBe(role !== "agent");
          expect(JSON.stringify(json)).not.toContain("privada");
          expect(json.data.studio).toBeUndefined();
        }
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(mocks.garantirEstudioRodando).not.toHaveBeenCalled();
      });

      it.each([
        [], [destino("facebook", "destino")],
        [destino("instagram", "destino"), destino("instagram", "destino")],
        [{ ...destino("instagram", "destino"), organizationId: USER_ID }],
        [{ ...destino("instagram", "destino"), connectionEnabled: false }],
      ].map((destinos) => ({ destinos })))("não lê o arquivo sem uma concessão única e válida", async ({ destinos }) => {
        const { executar, fetchMock } = cenario();
        mocks.listAuthorizedDestinationsForOrg.mockResolvedValueOnce(destinos);
        expect((await executar()).status).toBe(403);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mocks.findExistingEstudioMarketingAsset).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it("aceita uma marca e um destino livre, recusando duas marcas antes de carregar a mídia", async () => {
        const { executar, fetchMock } = cenario();
        const targets = [{ platform: "instagram", accountId: "destino" }, { platform: "youtube", accountId: "yt" }];
        const a = { ...destino("instagram", "destino"), brandId: CONV_ID_1 };
        const b = destino("youtube", "yt");
        mocks.listAuthorizedDestinationsForOrg.mockResolvedValueOnce([a, { ...b, brandId: CONV_ID_2 }]);
        const erro = await executar({ targets, brandId: CONV_ID_1 });
        expect(erro.status).toBe(422);
        expect((await erro.json()).error.message).toContain("marcas diferentes");
        expect(fetchMock).not.toHaveBeenCalled();
        mocks.listAuthorizedDestinationsForOrg.mockResolvedValueOnce([a, b]);
        expect((await executar({ targets, brandId: CONV_ID_2 })).status).toBe(200);
        expect(mocks.queueEstudioMarketingPublication).toHaveBeenCalledTimes(1);
        expect(mocks.queueEstudioMarketingPublication.mock.calls[0]?.[1]).not.toHaveProperty("brandId");
      });

      it.each(["agent", "manager", "admin"])("exige revisão sem disparo para %s e assina o bucket da mídia existente", async (role) => {
        mocks.requireRole.mockResolvedValueOnce({ ok: true, user: { id: USER_ID }, org: { orgId: ORG_ID, role } });
        mocks.findExistingEstudioMarketingAsset.mockResolvedValueOnce({ ...existente, storageBucket: "whatsapp-media" });
        const { executar, fetchMock, upload, bucket, assinar } = cenario();
        const res = await executar();
        expect(res.status).toBe(200);
        expect((await res.json()).data).toMatchObject({ ok: true, action: "review", status: "review", queued: false });
        expect(mocks.findExistingEstudioMarketingAsset).toHaveBeenCalledWith(expect.anything(), ORG_ID, "arte-1");
        expect(mocks.queueEstudioMarketingPublication).toHaveBeenCalledWith(
          expect.objectContaining({ actorUserId: USER_ID, organizationId: ORG_ID, actorRole: role }),
          expect.objectContaining({ storagePath, assetId: "arte-1" }),
        );
        expect(bucket).toHaveBeenCalledWith("whatsapp-media");
        expect(assinar).toHaveBeenCalledWith(storagePath, 7200);
        expect(upload).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it("recusa mídia da empresa em modo Drive antes da leitura do arquivo ou upload", async () => {
        const { executar, fetchMock, bucket } = cenario();
        mocks.isMarketingDriveMode.mockResolvedValueOnce(true);
        const resposta = await executar();
        expect(resposta.status).toBe(422);
        expect((await resposta.json()).error.message).toMatch(/Google Drive/);
        expect(mocks.isMarketingDriveMode).toHaveBeenCalledWith(expect.anything(), ORG_ID);
        expect(mocks.findExistingEstudioMarketingAsset).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(bucket).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it.each([
        { media_items: [{ type: "image", url: "https://exemplo.invalid/foto" }] },
        { mediaUrl: "https://exemplo.invalid/foto" },
        { assetId: "outro" },
        { asset_id: undefined, mediaItems: [{ type: "video", url: "https://exemplo.invalid/video" }] },
      ])("ignora caminhos ou URLs indicados pelo cliente e interrompe o pedido %j", async (extra) => {
        const { executar, fetchMock, bucket } = cenario();
        expect((await executar(extra)).status).toBe(422);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(bucket).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it("não tenta upload ou revisão diante de falha de busca ou ativo de outra empresa", async () => {
        const { executar, fetchMock, bucket } = cenario();
        mocks.findExistingEstudioMarketingAsset.mockRejectedValueOnce(new Error("consulta indisponível"))
          .mockResolvedValueOnce({ ...existente, storagePath: storagePath.replace(ORG_ID, USER_ID) });
        expect((await executar()).ok).toBe(false);
        expect((await executar()).ok).toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(bucket).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it.each([null, { ...existente, id: CONV_ID_2 }, { ...existente, storageBucket: "whatsapp-media" }])(
        "não usa um 409 como comprovante de gravação %j", async (row) => {
          const { executar, upload, assinar } = cenario();
          upload.mockResolvedValueOnce({ error: { statusCode: "409", message: "Duplicate" } });
          mocks.findExistingEstudioMarketingAsset.mockResolvedValueOnce(null).mockResolvedValueOnce(row);
          const res = await executar();
          expect(res.status).toBe(409);
          expect(assinar).not.toHaveBeenCalled();
          expect(mocks.registerEstudioMarketingAsset).not.toHaveBeenCalled();
          expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
        },
      );

      it("reaproveita após 409 apenas o registro correspondente à mesma exportação", async () => {
        const { executar, upload, assinar } = cenario();
        upload.mockResolvedValueOnce({ error: { statusCode: "409", message: "Duplicate" } });
        mocks.findExistingEstudioMarketingAsset.mockResolvedValueOnce(null).mockResolvedValueOnce(existente);
        expect((await executar()).status).toBe(200);
        expect(assinar).toHaveBeenCalledWith(storagePath, 7200);
        expect(mocks.registerEstudioMarketingAsset).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).toHaveBeenCalledTimes(1);
      });

      it.each([["social-media", 150], ["whatsapp-media", 50]] as const)("respeita o teto do bucket %s", async (nome, mib) => {
        const { executar, upload } = cenario({
          resposta: new Response(new Uint8Array([0]), {
            headers: { "content-length": String(mib * 1024 * 1024 + 1), "content-type": "video/mp4" },
          }),
        });
        mocks.garantirBucketMidiaSocial.mockResolvedValueOnce(nome);
        expect((await executar()).status).toBe(413);
        expect(upload).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it.each([
        new Response("arquivo", { headers: { "content-type": "video/mp4" } }),
        new Response(pngDeTeste, { headers: { "content-type": "image/jpeg" } }),
      ])("recusa mídia falsa ou com MIME divergente", async (resposta) => {
        const { executar, upload } = cenario({ resposta });
        expect((await executar()).status).toBe(422);
        expect(upload).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it("não classifica áudio como vídeo", async () => {
        const { executar, upload } = cenario({ resposta: new Response("arquivo", { headers: { "content-type": "audio/mpeg" } }) });
        expect((await executar()).status).toBe(422);
        expect(upload).not.toHaveBeenCalled();
      });

      it("preserva opções de visibilidade, destino e privacidade da fila humana", async () => {
        const { executar } = cenario();
        const res = await executar({ targets: [
          { platform: "youtube", accountId: "yt", youtube: { title: "Título", privacyStatus: "private" } },
          { platform: "tiktok", accountId: "tt", tiktok: { privacyLevel: "SELF_ONLY", allowComment: true } },
          { platform: "instagram", accountId: "ig", instagram: { contentType: "story" } },
        ] });
        expect(res.status).toBe(200);
        expect(mocks.queueEstudioMarketingPublication.mock.calls[0]?.[1].targets).toMatchObject([
          { accountId: "yt", youtubeTitle: "Título", youtubeVisibility: "private" },
          { accountId: "tt", privacyLevel: "SELF_ONLY" },
          { accountId: "ig", instagramContentType: "story" },
        ]);
      });

      it.each([
        { platform: "tiktok", tiktok: { allowComment: false } },
        { platform: "tiktok", tiktok: { allow_duet: false } },
        { platform: "tiktok", tiktok: { allowStitch: false } },
        { platform: "tiktok", tiktok: { videoMadeWithAi: true } },
        { platform: "youtube", youtube: { madeForKids: true, title: "Infantil" } },
        { platform: "telegram", telegram: { chatId: "-1001234" } },
      ])("interrompe antes da cópia se a restrição não chegar ao canal %j", async (target) => {
        const { executar, fetchMock } = cenario();
        const res = await executar({ targets: [{ accountId: "conta", ...target }] });
        expect(res.status).toBe(422);
        expect((await res.json()).error.message).toContain("Marketing");
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mocks.queueEstudioMarketingPublication).not.toHaveBeenCalled();
      });

      it("devolve o ID do rascunho ao perder a confirmação da solicitação de revisão", async () => {
        const { executar } = cenario();
        const draft = { ok: false, postId: CONV_ID_1, post_id: CONV_ID_1, status: "draft", action: "draft", queued: false };
        mocks.queueEstudioMarketingPublication.mockResolvedValueOnce(draft);
        const res = await executar();
        expect((await res.json()).data).toEqual(draft);
        expect(mocks.queueEstudioMarketingPublication).toHaveBeenCalledTimes(1);
      });

      it.each([null, { ok: true }, { ok: true, postId: CONV_ID_1, post_id: CONV_ID_2, status: "review", action: "review", queued: false }])(
        "não anuncia êxito diante de recibo inválido %j", async (receipt) => {
          const { executar } = cenario();
          mocks.queueEstudioMarketingPublication.mockResolvedValueOnce(receipt);
          expect((await executar()).status).toBe(502);
          expect(mocks.queueEstudioMarketingPublication).toHaveBeenCalledTimes(1);
        },
      );
    });

    it("cria revisão de ativo em Marketing com storage assinado sem disparar ao provedor", async () => {
      const uploadMock = vi.fn().mockResolvedValue({ error: null });
      const createSignedUrlMock = vi.fn().mockResolvedValue({
        data: { signedUrl: "https://storage.supabase.co/object/sign/whatsapp-media/post.png" },
        error: null,
      });

      mocks.createAdminClient.mockReturnValue({
        storage: {
          from: () => ({
            upload: uploadMock,
            createSignedUrl: createSignedUrlMock,
          }),
        },
      });
      mocks.readSocialIntegration.mockResolvedValue({
        key: "social-key-test",
        profileId: "65f1a2b3c4d5e6f7a8b9c0d1",
      });

      let falhaNaListagem = false;
      const providerPost = vi.fn();
      const perfil = "65f1a2b3c4d5e6f7a8b9c0d1";
      const pngHeader = pngDeTeste;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith(`/v1/accounts?profileId=${perfil}`)) {
            if (falhaNaListagem) return Response.json({ erro: "indisponível" }, { status: 502 });
            return Response.json({
              accounts: [{ _id: "acc-ig", platform: "instagram", isActive: true, profileId: perfil }],
            });
          }
          if (url.includes("/workspace/assets")) {
            return new Response(pngHeader, {
              status: 200,
              headers: { "content-type": "image/png" },
            });
          }
          if (!url.endsWith("/v1/posts")) throw new Error("Requisição social inesperada no teste");
          providerPost();
          return new Response(
            JSON.stringify({
              post: {
                _id: "post-img-1",
                status: "scheduled",
                platforms: [
                  {
                    platform: "instagram",
                    accountId: "acc-ig",
                    status: "scheduled",
                  },
                ],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }),
      );

      const req = new NextRequest("https://crm.example.com/api/v1/estudio/social", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "publish",
          asset_id: "asset-arte-1",
          content: "Nova arte pronta",
          targets: [{ platform: "instagram", account_id: "acc-ig" }],
          scheduled_for: "2026-12-01T14:00:00-03:00",
        }),
      });

      const res = await postEstudioSocial(req);
      expect(res.status).toBe(200);
      const corpo = (await res.json()) as { data: { ok: boolean; postId: string } };
      expect(corpo.data.ok).toBe(true);
      expect(corpo.data.postId).toBe(CONV_ID_1);
      expect(providerPost).not.toHaveBeenCalled();
      expect(mocks.registerEstudioMarketingAsset).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        organizationId: ORG_ID, storageBucket: "social-media", assetId: "asset-arte-1", actorUserId: USER_ID,
        mediaKind: "image", mimeType: "image/png", sizeBytes: pngHeader.length,
      }));
      expect(mocks.queueEstudioMarketingPublication).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        assetId: "asset-arte-1", scheduledFor: "2026-12-01T14:00:00-03:00", content: "Nova arte pronta",
        mediaItems: [{ type: "image", url: "https://storage.supabase.co/object/sign/whatsapp-media/post.png" }],
      }));
      expect(uploadMock).toHaveBeenCalledTimes(1);
      expect(String(uploadMock.mock.calls[0]?.[0])).toMatch(
        new RegExp(`^${ORG_ID}/marketing/estudio/a{64}\\.png$`),
      );
      expect(createSignedUrlMock).toHaveBeenCalledWith(expect.any(String), 7200);

      falhaNaListagem = true;
      const getRes = await getEstudioSocial(
        new NextRequest("https://crm.example.com/api/v1/estudio/social"),
      );
      expect(getRes.status).toBe(502);
    });

    it("lista conversas filtradas e envia mídia para múltiplas conversas em /api/v1/estudio/whatsapp-destinos e enriquece /status", async () => {
      const uploadMock = vi.fn().mockResolvedValue({ error: null });
      mocks.createAdminClient.mockReturnValue({
        from: (table: string) => {
          if (table === "conversations") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => ({
                    neq: () => ({
                      order: () => ({
                        limit: async () => ({
                          data: [
                            {
                              id: CONV_ID_1,
                              status: "open",
                              updated_at: "2026-11-06T21:00:00Z",
                              is_group: false,
                              metadata: {},
                              contacts: {
                                name: "Ana Clínica",
                                phone_number: "+5511999991111",
                              },
                            },
                            {
                              id: CONV_ID_2,
                              status: "open",
                              updated_at: "2026-11-06T20:00:00Z",
                              is_group: false,
                              metadata: {},
                              contacts: {
                                name: "Carlos Imóveis",
                                phone_number: "+5511988882222",
                              },
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                  in: async () => ({
                    data: [
                      { id: CONV_ID_1, channel: "whatsapp" },
                      { id: CONV_ID_2, channel: "whatsapp" },
                    ],
                    error: null,
                  }),
                }),
              }),
            };
          }
          return {};
        },
        storage: {
          from: () => ({
            upload: uploadMock,
          }),
        },
      });
      mocks.createClient.mockResolvedValue({});
      mocks.sendMessageHandler.mockImplementation(
        async (_db: unknown, _ctx: unknown, input: { conversation_id: string; type: string }) => ({
          id: `msg-${input.conversation_id.slice(0, 4)}`,
          conversation_id: input.conversation_id,
          status: "sent",
          type: input.type,
        }),
      );
      mocks.assumirConversaAposEnvio.mockResolvedValue(undefined);
      mocks.readSocialIntegration.mockResolvedValue(null);

      const getReq = new NextRequest(
        "https://crm.example.com/api/v1/estudio/whatsapp-destinos?q=ana",
      );
      const getRes = await getWhatsappDestinos(getReq);
      expect(getRes.status).toBe(200);
      const listaJson = (await getRes.json()) as {
        data: { conversations: Array<{ id: string; title: string; phone: string }> };
      };
      expect(listaJson.data.conversations).toHaveLength(1);
      expect(listaJson.data.conversations[0]?.title).toBe("Ana Clínica");

      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.includes("/workspace/assets")) {
            return new Response(pngBytes, {
              status: 200,
              headers: { "content-type": "image/png" },
            });
          }
          return new Response(
            JSON.stringify({
              assets: [
                { id: "exp-1", name: "reel.mp4", kind: "export", bytes: 1024 },
                { id: "img-1", name: "capa.png", kind: "image", bytes: 512 },
              ],
              engines: { ffmpeg: true },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }),
      );

      const requisicao = () => new NextRequest("https://crm.example.com/api/v1/estudio/whatsapp-destinos", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          conversation_ids: [CONV_ID_1, CONV_ID_2],
          asset_id: "img-1",
          caption: "Confira a nova arte!",
        }),
      });
      const pendentes = requisicao();
      const recusas = requisicao();
      const estranhos = requisicao();
      const postRes = await postWhatsappDestinos(requisicao());
      expect(postRes.status).toBe(200);
      const envioJson = (await postRes.json()) as {
        data: { sent_count: number; failed_count: number; media_type: string };
      };
      expect(envioJson.data.sent_count).toBe(2);
      expect(envioJson.data.failed_count).toBe(0);
      expect(envioJson.data.media_type).toBe("image");
      expect(mocks.sendMessageHandler).toHaveBeenCalledTimes(2);
      expect(mocks.audit).toHaveBeenCalledTimes(2);

      mocks.sendMessageHandler
        .mockResolvedValueOnce({ id: "a", conversation_id: CONV_ID_1, status: "queued" })
        .mockResolvedValueOnce({ id: "b", conversation_id: CONV_ID_2, status: "failed", error_code: "timeout" });
      const parcial = await (await postWhatsappDestinos(pendentes)).json();
      expect(parcial.data).toMatchObject({
        sent_count: 0, queued_count: 1, pending_count: 1, failed_count: 0,
        results: [
          { conversation_id: CONV_ID_1, message_id: "a", ok: false, status: "queued" },
          { conversation_id: CONV_ID_2, message_id: "b", ok: false, status: "failed", confirmation_required: true },
        ],
      });
      mocks.sendMessageHandler
        .mockResolvedValueOnce({ id: "c", conversation_id: CONV_ID_1, status: "failed", error_code: "pre_go_live" })
        .mockResolvedValueOnce({ id: "d", conversation_id: CONV_ID_2, status: "failed", error_code: "pre_go_live", external_id: "externo" });
      const misto = await (await postWhatsappDestinos(recusas)).json();
      expect(misto.data).toMatchObject({
        sent_count: 0, queued_count: 0, pending_count: 1, failed_count: 1,
        results: [{ confirmation_required: false }, { confirmation_required: true }],
      });
      expect(JSON.stringify(misto)).not.toContain("externo");
      mocks.sendMessageHandler
        .mockResolvedValueOnce({ id: "alheio", conversation_id: CONV_ID_2, status: "sent" })
        .mockRejectedValueOnce(new Error("Timeout"));
      const incerto = await (await postWhatsappDestinos(estranhos)).json();
      expect(incerto.data).toMatchObject({
        sent_count: 0, queued_count: 0, pending_count: 2, failed_count: 0,
        results: [{ message_id: null, confirmation_required: true }, { message_id: null, confirmation_required: true }],
      });
      expect(mocks.audit.mock.calls.filter(([a]) => a.action === "estudio.whatsapp_sent")).toHaveLength(2);
      expect(mocks.audit.mock.calls.filter(([a]) => a.action === "estudio.whatsapp_queued")).toHaveLength(1);
      expect(mocks.sendMessageHandler).toHaveBeenCalledTimes(8);

      const statusRes = await getEstudioStatus();
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        data: {
          media_assets: Array<{ id: string; media_type: string }>;
          social_accounts_count: number;
        };
      };
      expect(statusJson.data.media_assets).toHaveLength(2);
      expect(statusJson.data.social_accounts_count).toBe(0);
    });
  });
});
