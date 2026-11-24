import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readSocialIntegration: vi.fn(),
  configureSocialIntegration: vi.fn(),
  chaveDaInstalacao: vi.fn(),
  decryptWebhookSecret: vi.fn(),
}));

vi.mock("./store", () => ({
  readSocialIntegration: mocks.readSocialIntegration,
  configureSocialIntegration: mocks.configureSocialIntegration,
}));

vi.mock("../zernio/credentials", () => ({
  chaveDaInstalacao: mocks.chaveDaInstalacao,
  zernioBaseUrl: () => "https://zernio.example.test/api",
}));

vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: mocks.decryptWebhookSecret,
}));

import {
  consultarMetricasPostsSociaisCrm,
  consultarStatusPostCrm,
  enviarDmPrivadaDeComentarioCrm,
  listarComentariosPostSocialCrm,
  listarContasPublicacaoCrm,
  publicarMidiaCanaisSociaisCrm,
  responderComentarioPostSocialCrm,
  validarContasPublicacaoDaOrg,
} from "./publicacao";
import { SocialError } from "./client";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";

function criarDbMarketing(opts: {
  connections: Array<Record<string, unknown>>;
  destinationsByOrg?: Record<string, Array<Record<string, unknown>>>;
  destinationsError?: { code?: string; message: string } | null;
}) {
  const filtrosDestinos: Array<Record<string, unknown>> = [];

  const db = {
    from: (table: string) => {
      if (table === "marketing_provider_connections") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({ data: opts.connections, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === "marketing_remote_destinations") {
        const filtros: Record<string, unknown> = {};
        const chain = {
          select: () => chain,
          eq: (col: string, val: unknown) => {
            filtros[col] = val;
            return chain;
          },
          limit: async () => {
            filtrosDestinos.push({ ...filtros });
            if (opts.destinationsError) {
              return { data: null, error: opts.destinationsError };
            }
            const orgKey = typeof filtros.organization_id === "string" ? filtros.organization_id : "*";
            return { data: opts.destinationsByOrg?.[orgKey] ?? [], error: null };
          },
        };
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };

  return { db: db as never, filtrosDestinos };
}

describe("publicacao.ts — isolamento multi-tenant Zernio, alinhamento de IDs e comentários", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mocks.readSocialIntegration.mockResolvedValue(null);
    mocks.chaveDaInstalacao.mockResolvedValue(null);
    mocks.decryptWebhookSecret.mockResolvedValue("sk_zernio_shared");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("falha fechado (retorna configured=false e nunca usa profiles[0]) quando org não tem perfil próprio", async () => {
    const { db, filtrosDestinos } = criarDbMarketing({
      connections: [
        {
          id: "conn-shared",
          credential_encrypted: "enc_key",
          scope_mode: "all",
          allowed_organization_ids: null,
        },
      ],
      destinationsByOrg: {
        [ORG_A]: [{ remote_connection_ref: "prof_org_a", metadata: {} }],
        [ORG_B]: [],
      },
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/profiles")) {
        return new Response(
          JSON.stringify({
            profiles: [{ _id: "prof_org_a", name: `Clinica A · ${ORG_A}` }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Org B não possui destino nem perfil terminado em ` · ORG_B`: deve falhar fechado!
    const estadoB = await listarContasPublicacaoCrm(db, ORG_B);
    expect(estadoB.configured).toBe(false);
    expect(estadoB.profileId).toBeNull();
    expect(estadoB.accounts).toEqual([]);
    expect(filtrosDestinos[0]?.organization_id).toBe(ORG_B);

    // Tentativa de publicar pela Org B também falha fechado (422)
    await expect(
      publicarMidiaCanaisSociaisCrm(db, ORG_B, {
        content: "Teste",
        mediaItems: [{ type: "video", url: "https://cdn.example.com/a.mp4" }],
        targets: [{ platform: "instagram", accountId: "acc_a" }],
      }),
    ).rejects.toThrow("Configure a integração social primeiro.");

    // Comentários e métricas também falham fechado para Org B
    expect(
      await listarComentariosPostSocialCrm(db, ORG_B, { postId: "post_1", accountId: "acc_a" }),
    ).toEqual([]);
    expect((await consultarMetricasPostsSociaisCrm(db, ORG_B, ["post_1"])).size).toBe(0);
  });

  it("não lê marketing_remote_destinations sem organization_id em conexão compartilhada quando coluna não existe", async () => {
    const { db, filtrosDestinos } = criarDbMarketing({
      connections: [
        {
          id: "conn-shared",
          credential_encrypted: "enc_key",
          scope_mode: "all",
          allowed_organization_ids: null,
        },
      ],
      destinationsError: { code: "42703", message: 'column "organization_id" does not exist' },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/v1/profiles")) {
          return new Response(
            JSON.stringify({
              profiles: [
                { _id: "prof_a", name: `Org A · ${ORG_A}` },
                { _id: "prof_b", name: `Org B · ${ORG_B}` },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/v1/accounts?profileId=prof_b")) {
          return new Response(
            JSON.stringify({
              accounts: [
                {
                  _id: "acc_b",
                  platform: "instagram",
                  username: "orgb",
                  displayName: "Org B",
                  isActive: true,
                  profileId: "prof_b",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    const estadoB = await listarContasPublicacaoCrm(db, ORG_B);
    expect(estadoB.configured).toBe(true);
    expect(estadoB.profileId).toBe("prof_b");
    expect(estadoB.accounts.map((a) => a.accountId)).toEqual(["acc_b"]);
    // Tentou apenas 1 query (com organization_id), sem fallback unscoped em conexão compartilhada
    expect(filtrosDestinos).toHaveLength(1);
    expect(filtrosDestinos[0]?.organization_id).toBe(ORG_B);
  });

  it("alinha postId raiz do Zernio vs platformPostId em publicação e métricas multi-formato", async () => {
    mocks.readSocialIntegration.mockResolvedValue({
      key: "sk_org_a",
      profileId: "prof_a",
    });

    let postCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/v1/accounts?profileId=prof_a")) {
          return new Response(
            JSON.stringify({
              accounts: [
                {
                  _id: "ig_1",
                  platform: "instagram",
                  username: "org_a_ig",
                  displayName: "Org A",
                  isActive: true,
                  profileId: "prof_a",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts") && init?.method === "POST") {
          postCount += 1;
          const body = JSON.parse(String(init.body)) as {
            platforms: Array<{
              platform: string;
              accountId: string;
              platformSpecificData?: { contentType?: string };
            }>;
          };
          return new Response(
            JSON.stringify({
              post: {
                _id: `zernio_root_${postCount}`,
                status: "submitted",
                platforms: body.platforms.map((p) => ({
                  platform: p.platform,
                  accountId: p.accountId,
                  contentType: p.platformSpecificData?.contentType,
                  status: "submitted",
                  platformPostId: `native_${p.platform}_${postCount}`,
                })),
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/v1/analytics?profileId=prof_a")) {
          return new Response(
            JSON.stringify({
              posts: [
                {
                  _id: "zernio_root_1",
                  platform: "instagram",
                  accountId: "ig_1",
                  contentType: "reel",
                  platformPostId: "native_instagram_1",
                  metrics: { views: 1200, likes: 90, comments: 15, shares: 8, saves: 12 },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    const pub = await publicarMidiaCanaisSociaisCrm({} as never, ORG_A, {
      content: "Legenda Reel",
      mediaItems: [{ type: "video", url: "https://cdn.example.com/v.mp4" }],
      targets: [
        { platform: "instagram", accountId: "ig_1", contentType: "reel" },
        { platform: "instagram", accountId: "ig_1", contentType: "story" },
      ],
    });

    expect(pub.ok).toBe(true);
    // Cada placement recebe o Zernio root `_id` do seu lote (não o platformPostId nativo)
    expect(pub.results[0]).toMatchObject({
      platform: "instagram",
      accountId: "ig_1",
      contentType: "reel",
      postId: "zernio_root_1",
      platformPostId: "native_instagram_1",
    });
    expect(pub.results[1]).toMatchObject({
      platform: "instagram",
      accountId: "ig_1",
      contentType: "story",
      postId: "zernio_root_2",
      platformPostId: "native_instagram_2",
    });

    // Consulta de métricas encontra por Zernio root _id e por platformPostId com chave exata por placement
    const metricas = await consultarMetricasPostsSociaisCrm({} as never, ORG_A, [
      "zernio_root_1",
      "native_instagram_1",
    ]);
    expect(metricas.get("zernio_root_1::instagram::ig_1::reel")?.views).toBe(1200);
    expect(metricas.get("native_instagram_1::instagram::ig_1::reel")?.likes).toBe(90);
  });

  it("pagina comentários até 3 páginas e identifica comentários da própria conta por flags e handle", async () => {
    mocks.readSocialIntegration.mockResolvedValue({
      key: "sk_org_a",
      profileId: "prof_a",
    });

    const urlsChamadas: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/v1/accounts?profileId=prof_a")) {
          return new Response(
            JSON.stringify({
              accounts: [
                {
                  _id: "ig_acc_1",
                  platform: "instagram",
                  username: "marca.oficial",
                  displayName: "Marca Oficial",
                  isActive: true,
                  profileId: "prof_a",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        urlsChamadas.push(url);
        if (!url.includes("cursor=")) {
          return new Response(
            JSON.stringify({
              comments: [
                { id: "c1", text: "Quero!", author: { id: "u1", username: "cliente1" } },
                { id: "c2", text: "Resposta da página", author: { id: "u_page", username: "marca.oficial" } },
              ],
              nextCursor: "cur_2",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("cursor=cur_2")) {
          return new Response(
            JSON.stringify({
              comments: [
                { id: "c3", text: "Eu também", isFromPage: true, author: { id: "u3", username: "outra" } },
                { id: "c4", text: "Me chama", author: { id: "u4", username: "cliente2" } },
              ],
              nextCursor: "cur_3",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            comments: [{ id: "c5", text: "Página 3", author: { id: "u5", username: "cliente3" } }],
            nextCursor: "cur_4", // 4ª página deve ser cortada pelo limite de 3
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const comentarios = await listarComentariosPostSocialCrm({} as never, ORG_A, {
      postId: "post_1",
      accountId: "ig_acc_1",
      accountHandle: "@marca.oficial",
    });

    expect(urlsChamadas).toHaveLength(3);
    expect(comentarios).toHaveLength(5);
    expect(comentarios.find((c) => c.commentId === "c1")?.isOwnReply).toBe(false);
    expect(comentarios.find((c) => c.commentId === "c2")?.isOwnReply).toBe(true);
    expect(comentarios.find((c) => c.commentId === "c3")?.isOwnReply).toBe(true);
    expect(comentarios.find((c) => c.commentId === "c4")?.isOwnReply).toBe(false);
    expect(comentarios.find((c) => c.commentId === "c5")?.isOwnReply).toBe(false);
  });

  it("bloqueia IDOR cross-tenant (403) em accountId fora do profileId da org na publicação, comentários e DM", async () => {
    mocks.readSocialIntegration.mockResolvedValue({
      key: "sk_shared_install",
      profileId: "prof_org_b",
    });

    const urlsChamadas: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        urlsChamadas.push(url);
        if (url.includes("/v1/accounts?profileId=prof_org_b")) {
          return new Response(
            JSON.stringify({
              accounts: [
                {
                  _id: "acc_org_b",
                  platform: "instagram",
                  username: "orgb",
                  displayName: "Org B",
                  isActive: true,
                  profileId: "prof_org_b",
                },
                {
                  // Mesmo que o provedor vazasse outra conta na lista, listSocialAccounts filtra por profileId
                  _id: "acc_org_a",
                  platform: "instagram",
                  username: "orga",
                  displayName: "Org A",
                  isActive: true,
                  profileId: "prof_org_a",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    // Publicação com accountId da Org A deve falhar com 403 sem nunca chamar POST /v1/posts
    await expect(
      publicarMidiaCanaisSociaisCrm({} as never, ORG_B, {
        content: "Invasão",
        mediaItems: [{ type: "video", url: "https://cdn.example.com/v.mp4" }],
        targets: [{ platform: "instagram", accountId: "acc_org_a" }],
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Leitura/resposta de comentários e DM privada com accountId da Org A também devem falhar com 403
    await expect(
      listarComentariosPostSocialCrm({} as never, ORG_B, {
        postId: "post_a",
        accountId: "acc_org_a",
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      responderComentarioPostSocialCrm({} as never, ORG_B, {
        postId: "post_a",
        accountId: "acc_org_a",
        commentId: "c_1",
        message: "oi",
      }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      enviarDmPrivadaDeComentarioCrm({} as never, ORG_B, {
        postId: "post_a",
        accountId: "acc_org_a",
        commentId: "c_1",
        message: "dm",
      }),
    ).rejects.toMatchObject({ status: 403 });

    // Helper exportado valida posse e plataforma
    await expect(
      validarContasPublicacaoDaOrg({} as never, ORG_B, [
        { platform: "instagram", accountId: "acc_org_b" },
      ]),
    ).resolves.toBeUndefined();

    await expect(
      validarContasPublicacaoDaOrg({} as never, ORG_B, [
        { platform: "instagram", accountId: "acc_org_a" },
      ]),
    ).rejects.toSatisfy((err: unknown) => err instanceof SocialError && err.status === 403);

    await expect(
      validarContasPublicacaoDaOrg({} as never, ORG_B, [
        { platform: "tiktok", accountId: "acc_org_b" },
      ]),
    ).rejects.toSatisfy((err: unknown) => err instanceof SocialError && err.status === 422);

    expect(urlsChamadas.some((u) => u.includes("/v1/posts"))).toBe(false);
    expect(urlsChamadas.some((u) => u.includes("/v1/inbox/comments"))).toBe(false);
  });

  it("consulta marketing_provider_connections quando chaveDaInstalacao existe mas não possui perfil da org", async () => {
    mocks.chaveDaInstalacao.mockResolvedValue("sk_install_global");
    mocks.decryptWebhookSecret.mockResolvedValue("sk_mkt_org_b");

    const { db } = criarDbMarketing({
      connections: [
        {
          id: "conn-mkt-b",
          credential_encrypted: "enc_mkt_b",
          scope_mode: "selected",
          allowed_organization_ids: [ORG_B],
        },
      ],
      destinationsByOrg: {
        [ORG_B]: [{ remote_connection_ref: "prof_mkt_b", metadata: {} }],
      },
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const auth = new Headers(init?.headers).get("authorization");
        if (url.endsWith("/v1/profiles") && auth === "Bearer sk_install_global") {
          return new Response(
            JSON.stringify({
              profiles: [{ _id: "prof_outra", name: `Outra · ${ORG_A}` }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/v1/accounts?profileId=prof_mkt_b") && auth === "Bearer sk_mkt_org_b") {
          return new Response(
            JSON.stringify({
              accounts: [
                {
                  _id: "acc_mkt_b",
                  platform: "instagram",
                  username: "eliving.oficial",
                  displayName: "eLiving",
                  isActive: true,
                  profileId: "prof_mkt_b",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    const estadoB = await listarContasPublicacaoCrm(db, ORG_B);
    expect(estadoB.configured).toBe(true);
    expect(estadoB.profileId).toBe("prof_mkt_b");
    expect(estadoB.accounts.map((a) => a.accountId)).toEqual(["acc_mkt_b"]);
  });

  it("valida posse de profileId e contas da org em consultarStatusPostCrm (anti-IDOR cross-tenant)", async () => {
    mocks.readSocialIntegration.mockResolvedValue({
      key: "sk_shared_install",
      profileId: "prof_org_b",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/v1/accounts?profileId=prof_org_b")) {
          return new Response(
            JSON.stringify({
              accounts: [
                {
                  _id: "acc_org_b",
                  platform: "instagram",
                  username: "orgb",
                  displayName: "Org B",
                  isActive: true,
                  profileId: "prof_org_b",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts/post_cross_profile")) {
          return new Response(
            JSON.stringify({
              post: {
                _id: "post_cross_profile",
                profileId: "prof_org_a",
                status: "published",
                platforms: [{ platform: "instagram", accountId: "acc_org_a", status: "published" }],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts/post_cross_profile_obj")) {
          return new Response(
            JSON.stringify({
              post: {
                _id: "post_cross_profile_obj",
                profileId: { _id: "prof_org_a", name: "Org A" },
                status: "published",
                platforms: [{ platform: "instagram", accountId: "acc_org_a", status: "published" }],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts/post_cross_account_no_profile")) {
          return new Response(
            JSON.stringify({
              post: {
                _id: "post_cross_account_no_profile",
                status: "published",
                platforms: [{ platform: "instagram", accountId: "acc_org_a", status: "published" }],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts/post_unattributed")) {
          return new Response(
            JSON.stringify({
              post: {
                _id: "post_unattributed",
                status: "published",
                platforms: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts/post_own_profile")) {
          return new Response(
            JSON.stringify({
              post: {
                _id: "post_own_profile",
                profileId: "prof_org_b",
                status: "published",
                platforms: [
                  { platform: "instagram", accountId: "acc_desconectada", status: "published" },
                ],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/v1/posts/post_own_account_no_profile")) {
          return new Response(
            JSON.stringify({
              post: {
                _id: "post_own_account_no_profile",
                status: "published",
                platforms: [{ platform: "instagram", accountId: "acc_org_b", status: "published" }],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }),
    );

    await expect(
      consultarStatusPostCrm({} as never, ORG_B, "post_cross_profile"),
    ).rejects.toSatisfy((err: unknown) => err instanceof SocialError && err.status === 403);

    await expect(
      consultarStatusPostCrm({} as never, ORG_B, "post_cross_profile_obj"),
    ).rejects.toSatisfy((err: unknown) => err instanceof SocialError && err.status === 403);

    await expect(
      consultarStatusPostCrm({} as never, ORG_B, "post_cross_account_no_profile"),
    ).rejects.toSatisfy((err: unknown) => err instanceof SocialError && err.status === 403);

    await expect(
      consultarStatusPostCrm({} as never, ORG_B, "post_unattributed"),
    ).rejects.toSatisfy((err: unknown) => err instanceof SocialError && err.status === 403);

    const ownByProfile = await consultarStatusPostCrm({} as never, ORG_B, "post_own_profile");
    expect(ownByProfile.status).toBe("published");
    expect(ownByProfile.postId).toBe("post_own_profile");

    const ownByAccount = await consultarStatusPostCrm(
      {} as never,
      ORG_B,
      "post_own_account_no_profile",
    );
    expect(ownByAccount.status).toBe("published");
    expect(ownByAccount.results[0]?.accountId).toBe("acc_org_b");
  });
});
