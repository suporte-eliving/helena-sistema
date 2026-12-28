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
import { segredoDoProxyEstudio } from "@/lib/estudio/assinatura-proxy";
import {
  gerarCopySocialMultiRede,
  truncarEmFronteiraDePalavra,
} from "@/lib/estudio/social-copy-ai";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const CONV_ID_1 = "33333333-3333-4333-8333-333333333333";
const CONV_ID_2 = "44444444-4444-4444-8444-444444444444";

describe("Estúdio de Conteúdo — canais sociais unificados, WhatsApp destinos e copy IA", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mocks.requireSupportWrite.mockResolvedValue(null);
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

    it("publica ativo do Estúdio via POST /api/v1/estudio/social gerando Signed URL no bucket whatsapp-media", async () => {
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
      const perfil = "65f1a2b3c4d5e6f7a8b9c0d1";
      const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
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
      expect(corpo.data.postId).toBe("post-img-1");
      expect(uploadMock).toHaveBeenCalledTimes(1);
      expect(String(uploadMock.mock.calls[0]?.[0])).toMatch(
        new RegExp(`^${ORG_ID}/social-posts/.+\\.png$`),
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
