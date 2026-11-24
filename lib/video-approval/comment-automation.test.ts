import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listarComentariosPostSocialCrm: vi.fn(),
  enviarDmPrivadaDeComentarioCrm: vi.fn(),
  responderComentarioPostSocialCrm: vi.fn(),
  idsDeOrgsParadas: vi.fn(),
}));

vi.mock("@/lib/channels/social/publicacao", () => ({
  listarComentariosPostSocialCrm: mocks.listarComentariosPostSocialCrm,
  enviarDmPrivadaDeComentarioCrm: mocks.enviarDmPrivadaDeComentarioCrm,
  responderComentarioPostSocialCrm: mocks.responderComentarioPostSocialCrm,
}));

vi.mock("@/lib/organizacao/operante", () => ({
  idsDeOrgsParadas: mocks.idsDeOrgsParadas,
}));

import { SocialError } from "@/lib/channels/social/client";

import {
  construirUrlLinkRastreavel,
  ehUrlPublicaSegura,
  processarAutomacaoComentariosSociais,
} from "./comment-automation";
import type { SocialCommentRuleRecord } from "./types";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const VIDEO_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINK_ACTIVE = "22222222-2222-4222-8222-222222222222";
const LINK_DISABLED = "33333333-3333-4333-8333-333333333333";

function regraBase(overrides?: Partial<SocialCommentRuleRecord>): SocialCommentRuleRecord {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    organization_id: ORG_A,
    name: "Regra Geral",
    keywords: ["quero"],
    match_mode: "contains",
    character_filter: null,
    public_reply_template: "Mandei no direct!",
    dm_reply_template: "Oi {{nome}}! {{tracking_url}}",
    tracking_link_id: LINK_ACTIVE,
    is_active: true,
    triggers_count: 0,
    last_triggered_at: null,
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-11-20T00:00:00Z",
    ...overrides,
  };
}

function criarDbComentarios(opts: {
  rules: SocialCommentRuleRecord[];
  trackingLinks?: Array<{ id: string; enabled: boolean }>;
  videoTrackingLinkId?: string | null;
  existingDispatches?: string[];
  conflictCommentIds?: string[];
}) {
  const insertedClaims: Array<Record<string, unknown>> = [];
  const deletedClaims: string[] = [];
  const updatedClaims: Array<{ id: string; patch: Record<string, unknown> }> = [];
  let claimSeq = 0;

  const db = {
    from: (table: string) => {
      if (table === "social_comment_rules") {
        const chain: Record<string, unknown> = {};
        chain.select = () => chain;
        chain.eq = () => chain;
        chain.order = () => chain;
        chain.then = (resolve: (v: unknown) => void) =>
          resolve({ data: opts.rules, error: null });
        chain.update = () => ({
          eq: () => ({
            eq: async () => ({ error: null }),
          }),
        });
        return chain;
      }
      if (table === "social_publish_jobs") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                in: () => ({
                  neq: () => ({
                    not: () => ({
                      order: () => ({
                        limit: async () => ({
                          data: [
                            {
                              id: "job_1",
                              video_id: VIDEO_1,
                              platform: "instagram",
                              account_id: "ig_acc_1",
                              account_label: "@clinica.oficial",
                              content_type: "reel",
                              external_post_id: "post_1",
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          }),
          update: () => ({
            eq: () => ({
              eq: async () => ({ error: null }),
            }),
          }),
        };
      }
      if (table === "social_video_queue") {
        return {
          select: () => ({
            eq: () => ({
              in: async () => ({
                data: [
                  {
                    id: VIDEO_1,
                    title: "Vídeo Teste",
                    character_name: "Ana",
                    tracking_link_id: opts.videoTrackingLinkId ?? null,
                  },
                ],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "ad_tracking_links") {
        return {
          select: () => ({
            eq: () => ({
              in: async () => ({
                data: opts.trackingLinks ?? [{ id: LINK_ACTIVE, enabled: true }],
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "social_comment_dispatches") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                in: async () => ({
                  data: (opts.existingDispatches ?? []).map((id) => ({
                    external_comment_id: id,
                  })),
                  error: null,
                }),
              }),
            }),
          }),
          insert: (row: Record<string, unknown>) => ({
            select: () => ({
              single: async () => {
                const commentId = String(row.external_comment_id);
                if (opts.conflictCommentIds?.includes(commentId)) {
                  return {
                    data: null,
                    error: { code: "23505", message: "duplicate key value violates unique constraint" },
                  };
                }
                claimSeq += 1;
                const id = `claim_${claimSeq}`;
                insertedClaims.push({ ...row, id });
                return { data: { id }, error: null };
              },
            }),
          }),
          update: (patch: Record<string, unknown>) => ({
            eq: () => ({
              eq: async (_col: string, id: string) => {
                updatedClaims.push({ id, patch });
                return { error: null };
              },
            }),
          }),
          delete: () => ({
            eq: () => ({
              eq: async (_col: string, id: string) => {
                deletedClaims.push(id);
                return { error: null };
              },
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };

  return { db: db as never, insertedClaims, deletedClaims, updatedClaims };
}

describe("comment-automation.ts — URL segura, links desativados, TOCTOU, retry transitório e 429", () => {
  const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.idsDeOrgsParadas.mockResolvedValue([]);
    mocks.enviarDmPrivadaDeComentarioCrm.mockResolvedValue(undefined);
    mocks.responderComentarioPostSocialCrm.mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (prevAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;
    }
  });

  it("ehUrlPublicaSegura rejeita localhost, loopback, 0.0.0.0, [::1] e protocolos não http(s)", () => {
    expect(ehUrlPublicaSegura("https://app.helena.com.br")).toBe(true);
    expect(ehUrlPublicaSegura("http://localhost:3000")).toBe(false);
    expect(ehUrlPublicaSegura("http://127.0.0.1:3000")).toBe(false);
    expect(ehUrlPublicaSegura("http://0.0.0.0:3000")).toBe(false);
    expect(ehUrlPublicaSegura("http://[::1]:3000")).toBe(false);
    expect(ehUrlPublicaSegura("javascript:alert(1)")).toBe(false);
    expect(ehUrlPublicaSegura("ftp://app.helena.com.br")).toBe(false);
    expect(construirUrlLinkRastreavel("http://localhost:3000", LINK_ACTIVE)).toBeNull();
  });

  it("nunca envia URL localhost nem link rastreável desativado (enabled=false) na DM", async () => {
    delete process.env.NEXT_PUBLIC_APP_URL;

    mocks.listarComentariosPostSocialCrm.mockResolvedValue([
      {
        commentId: "c_1",
        postId: "post_1",
        authorId: "u_1",
        authorHandle: "maria",
        authorName: "Maria",
        text: "Quero saber mais!",
        createdAt: null,
        isOwnReply: false,
      },
    ]);

    // Caso 1: baseUrl localhost
    const c1 = criarDbComentarios({
      rules: [regraBase({ tracking_link_id: LINK_ACTIVE })],
      trackingLinks: [{ id: LINK_ACTIVE, enabled: true }],
    });

    await processarAutomacaoComentariosSociais(c1.db, {
      orgId: ORG_A,
      baseUrl: "http://localhost:3000",
    });

    expect(mocks.enviarDmPrivadaDeComentarioCrm).toHaveBeenCalledTimes(1);
    const dmLocalhost = mocks.enviarDmPrivadaDeComentarioCrm.mock.calls[0]?.[2]?.message as string;
    expect(dmLocalhost).not.toContain("localhost");
    expect(dmLocalhost).not.toContain("/api/v1/rastreio/");

    // Caso 2: baseUrl pública segura, porém link desativado (`enabled: false`)
    mocks.enviarDmPrivadaDeComentarioCrm.mockClear();
    const c2 = criarDbComentarios({
      rules: [regraBase({ tracking_link_id: LINK_DISABLED })],
      trackingLinks: [{ id: LINK_DISABLED, enabled: false }],
    });

    await processarAutomacaoComentariosSociais(c2.db, {
      orgId: ORG_A,
      baseUrl: "https://app.helena.com.br",
    });

    expect(mocks.enviarDmPrivadaDeComentarioCrm).toHaveBeenCalledTimes(1);
    const dmDisabled = mocks.enviarDmPrivadaDeComentarioCrm.mock.calls[0]?.[2]?.message as string;
    expect(dmDisabled).not.toContain(LINK_DISABLED);
    expect(dmDisabled).not.toContain("/api/v1/rastreio/");
  });

  it("previne spam TOCTOU pulando envio quando insert/claim retorna 23505", async () => {
    mocks.listarComentariosPostSocialCrm.mockResolvedValue([
      {
        commentId: "c_race",
        postId: "post_1",
        authorId: "u_1",
        authorHandle: "joao",
        authorName: "João",
        text: "Quero!",
        createdAt: null,
        isOwnReply: false,
      },
    ]);

    const { db } = criarDbComentarios({
      rules: [regraBase()],
      conflictCommentIds: ["c_race"],
    });

    const res = await processarAutomacaoComentariosSociais(db, {
      orgId: ORG_A,
      baseUrl: "https://app.helena.com.br",
    });

    expect(res.dmsEnviadas).toBe(0);
    expect(res.respostasPublicasEnviadas).toBe(0);
    expect(mocks.enviarDmPrivadaDeComentarioCrm).not.toHaveBeenCalled();
    expect(mocks.responderComentarioPostSocialCrm).not.toHaveBeenCalled();
  });

  it("libera claim (DELETE) em falha transitória 5xx para retry e mantém claim em erro permanente 403", async () => {
    mocks.listarComentariosPostSocialCrm.mockResolvedValue([
      {
        commentId: "c_transient",
        postId: "post_1",
        authorId: "u_1",
        authorHandle: "lead1",
        authorName: "Lead 1",
        text: "Quero!",
        createdAt: null,
        isOwnReply: false,
      },
      {
        commentId: "c_permanent",
        postId: "post_1",
        authorId: "u_2",
        authorHandle: "lead2",
        authorName: "Lead 2",
        text: "Quero!",
        createdAt: null,
        isOwnReply: false,
      },
    ]);

    mocks.enviarDmPrivadaDeComentarioCrm
      .mockRejectedValueOnce(new SocialError("HTTP 503", 502, 503))
      .mockRejectedValueOnce(new SocialError("Forbidden", 502, 403));
    mocks.responderComentarioPostSocialCrm
      .mockRejectedValueOnce(new SocialError("HTTP 502", 502, 502))
      .mockRejectedValueOnce(new SocialError("Forbidden", 502, 403));

    const { db, deletedClaims, updatedClaims } = criarDbComentarios({
      rules: [regraBase()],
    });

    await processarAutomacaoComentariosSociais(db, {
      orgId: ORG_A,
      baseUrl: "https://app.helena.com.br",
    });

    // c_transient (claim_1) foi liberado para próximo cron retentar
    expect(deletedClaims).toEqual(["claim_1"]);
    // c_permanent (claim_2) foi mantido com error_message para não entrar em loop infinito
    expect(updatedClaims).toHaveLength(1);
    expect(updatedClaims[0]?.id).toBe("claim_2");
    expect(updatedClaims[0]?.patch.dm_sent).toBe(false);
    expect(updatedClaims[0]?.patch.public_replied).toBe(false);
  });

  it("aciona circuit breaker imediato em HTTP 429 e libera o claim do comentário afetado", async () => {
    mocks.listarComentariosPostSocialCrm.mockResolvedValue([
      {
        commentId: "c_1",
        postId: "post_1",
        authorId: "u_1",
        authorHandle: "lead1",
        authorName: "Lead 1",
        text: "Quero!",
        createdAt: null,
        isOwnReply: false,
      },
      {
        commentId: "c_2",
        postId: "post_1",
        authorId: "u_2",
        authorHandle: "lead2",
        authorName: "Lead 2",
        text: "Quero!",
        createdAt: null,
        isOwnReply: false,
      },
    ]);

    mocks.enviarDmPrivadaDeComentarioCrm.mockRejectedValueOnce(
      new SocialError("Rate limit", 429, 429),
    );

    const { db, insertedClaims, deletedClaims } = criarDbComentarios({
      rules: [regraBase()],
    });

    const res = await processarAutomacaoComentariosSociais(db, {
      orgId: ORG_A,
      baseUrl: "https://app.helena.com.br",
    });

    // Parou imediatamente no primeiro 429: não tentou resposta pública nem o 2º comentário
    expect(insertedClaims).toHaveLength(1);
    expect(deletedClaims).toEqual(["claim_1"]);
    expect(mocks.responderComentarioPostSocialCrm).not.toHaveBeenCalled();
    expect(res.erros).toBe(1);
  });

  it("respeita o orçamento máximo de comentários processados por rodada", async () => {
    mocks.listarComentariosPostSocialCrm.mockResolvedValue([
      {
        commentId: "c_1",
        postId: "post_1",
        authorId: "u_1",
        authorHandle: "l1",
        authorName: "L1",
        text: "Quero!",
        createdAt: null,
        isOwnReply: false,
      },
      {
        commentId: "c_2",
        postId: "post_1",
        authorId: "u_2",
        authorHandle: "l2",
        authorName: "L2",
        text: "Quero!",
        createdAt: null,
        isOwnReply: false,
      },
      {
        commentId: "c_3",
        postId: "post_1",
        authorId: "u_3",
        authorHandle: "l3",
        authorName: "L3",
        text: "Quero!",
        createdAt: null,
        isOwnReply: false,
      },
    ]);

    const { db, insertedClaims } = criarDbComentarios({
      rules: [regraBase()],
    });

    const res = await processarAutomacaoComentariosSociais(db, {
      orgId: ORG_A,
      baseUrl: "https://app.helena.com.br",
      maxCommentsPerRun: 2,
    });

    expect(insertedClaims).toHaveLength(2);
    expect(res.dmsEnviadas).toBe(2);
    expect(res.respostasPublicasEnviadas).toBe(2);
  });

  it("filtra jaProcessados antes de aplicar limite de 40 comentários novos por post e consulta dispatches em lotes", async () => {
    // 55 comentários retornados pelas páginas 1..3: os 45 primeiros já foram processados anteriormente,
    // e os 10 últimos (c_46..c_55) são novos leads que NÃO podem ser descartados por .slice(0, 40) prematuro.
    const comentarios = Array.from({ length: 55 }, (_, i) => ({
      commentId: `c_${i + 1}`,
      postId: "post_1",
      authorId: `u_${i + 1}`,
      authorHandle: `lead_${i + 1}`,
      authorName: `Lead ${i + 1}`,
      text: "Quero saber mais!",
      createdAt: null,
      isOwnReply: false,
    }));

    mocks.listarComentariosPostSocialCrm.mockResolvedValue(comentarios);

    const jaProcessadosIds = Array.from({ length: 45 }, (_, i) => `c_${i + 1}`);
    const { db, insertedClaims } = criarDbComentarios({
      rules: [regraBase()],
      existingDispatches: jaProcessadosIds,
    });

    const res = await processarAutomacaoComentariosSociais(db, {
      orgId: ORG_A,
      baseUrl: "https://app.helena.com.br",
    });

    expect(insertedClaims).toHaveLength(10);
    expect(insertedClaims.map((c) => c.external_comment_id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `c_${i + 46}`),
    );
    expect(res.dmsEnviadas).toBe(10);
    expect(res.respostasPublicasEnviadas).toBe(10);
  });

  it("consulta social_comment_dispatches em chunks e limita a 40 novos comentários por post após filtrar jaProcessados", async () => {
    // 130 comentários: 45 já processados + 85 novos -> deve consultar em chunks (<=100) e processar 40 novos
    const comentarios = Array.from({ length: 130 }, (_, i) => ({
      commentId: `c_${i + 1}`,
      postId: "post_1",
      authorId: `u_${i + 1}`,
      authorHandle: `lead_${i + 1}`,
      authorName: `Lead ${i + 1}`,
      text: "Quero!",
      createdAt: null,
      isOwnReply: false,
    }));
    mocks.listarComentariosPostSocialCrm.mockResolvedValue(comentarios);

    const existingSet = new Set(Array.from({ length: 45 }, (_, i) => `c_${i + 1}`));
    const tamanhosChunksIn: number[] = [];
    const insertedIds: string[] = [];

    const db = {
      from: (table: string) => {
        if (table === "social_comment_rules") {
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.eq = () => chain;
          chain.order = () => chain;
          chain.then = (resolve: (v: unknown) => void) =>
            resolve({ data: [regraBase()], error: null });
          chain.update = () => ({ eq: () => ({ eq: async () => ({ error: null }) }) });
          return chain;
        }
        if (table === "social_publish_jobs") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  in: () => ({
                    neq: () => ({
                      not: () => ({
                        order: () => ({
                          limit: async () => ({
                            data: [
                              {
                                id: "job_1",
                                video_id: VIDEO_1,
                                platform: "instagram",
                                account_id: "ig_acc_1",
                                account_label: "@clinica.oficial",
                                content_type: "reel",
                                external_post_id: "post_1",
                              },
                            ],
                            error: null,
                          }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        }
        if (table === "social_video_queue") {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({
                  data: [{ id: VIDEO_1, title: "V1", character_name: "Ana", tracking_link_id: null }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "ad_tracking_links") {
          return {
            select: () => ({
              eq: () => ({
                in: async () => ({
                  data: [{ id: LINK_ACTIVE, enabled: true }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "social_comment_dispatches") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  in: async (_col: string, ids: string[]) => {
                    tamanhosChunksIn.push(ids.length);
                    return {
                      data: ids
                        .filter((id) => existingSet.has(id))
                        .map((external_comment_id) => ({ external_comment_id })),
                      error: null,
                    };
                  },
                }),
              }),
            }),
            insert: (row: Record<string, unknown>) => ({
              select: () => ({
                single: async () => {
                  insertedIds.push(String(row.external_comment_id));
                  return { data: { id: `claim_${insertedIds.length}` }, error: null };
                },
              }),
            }),
            update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    const res = await processarAutomacaoComentariosSociais(db, {
      orgId: ORG_A,
      baseUrl: "https://app.helena.com.br",
    });

    expect(tamanhosChunksIn.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...tamanhosChunksIn)).toBeLessThanOrEqual(100);
    expect(insertedIds).toHaveLength(40);
    expect(insertedIds[0]).toBe("c_46");
    expect(insertedIds[39]).toBe("c_85");
    expect(res.dmsEnviadas).toBe(40);
  });
});
