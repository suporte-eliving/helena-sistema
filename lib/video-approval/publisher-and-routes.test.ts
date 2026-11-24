import { access, writeFile, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  publicarMidiaCanaisSociaisCrm: vi.fn(),
  consultarStatusPostCrm: vi.fn(),
  listarContasPublicacaoCrm: vi.fn(),
  validarContasPublicacaoDaOrg: vi.fn(),
  baixarBufferArquivoDrive: vi.fn(),
  baixarArquivoDriveParaTemporario: vi.fn(),
  configuracaoOAuthDrive: vi.fn(),
  temDriveConectadoViaMaton: vi.fn(),
  idsDeOrgsParadas: vi.fn(),
  dispararAlertaOperacionalParaEquipe: vi.fn(),
  requireRole: vi.fn(),
  requireSupportWrite: vi.fn(),
  createAdminClient: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/channels/social/publicacao", () => ({
  publicarMidiaCanaisSociaisCrm: mocks.publicarMidiaCanaisSociaisCrm,
  consultarStatusPostCrm: mocks.consultarStatusPostCrm,
  listarContasPublicacaoCrm: mocks.listarContasPublicacaoCrm,
  validarContasPublicacaoDaOrg: mocks.validarContasPublicacaoDaOrg,
}));

vi.mock("./google-drive", () => ({
  CAMINHO_CALLBACK_DRIVE: "/api/v1/videos/drive/callback",
  baixarBufferArquivoDrive: mocks.baixarBufferArquivoDrive,
  baixarArquivoDriveParaTemporario: mocks.baixarArquivoDriveParaTemporario,
  configuracaoOAuthDrive: mocks.configuracaoOAuthDrive,
  temDriveConectadoViaMaton: mocks.temDriveConectadoViaMaton,
}));

vi.mock("@/lib/organizacao/operante", () => ({
  idsDeOrgsParadas: mocks.idsDeOrgsParadas,
}));

vi.mock("@/lib/escalacao/alerta-operacional-equipe", () => ({
  dispararAlertaOperacionalParaEquipe: mocks.dispararAlertaOperacionalParaEquipe,
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: mocks.requireRole,
}));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: mocks.requireSupportWrite,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/audit", () => ({
  audit: mocks.audit,
}));

import { SocialError } from "@/lib/channels/social/client";
import { PATCH as patchVideo } from "@/app/api/v1/videos/[id]/route";
import { POST as approveVideo } from "@/app/api/v1/videos/[id]/approve/route";
import { POST as bulkApproveVideos } from "@/app/api/v1/videos/bulk-approve/route";
import { PUT as putConfig } from "@/app/api/v1/videos/config/route";

import { processarPublicacoesPendentes, publicarVideoDaFila } from "./publisher";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const VIDEO_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VIDEO_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TRACKING_OTHER_ORG = "99999999-9999-4999-8999-999999999999";
const TRACKING_DISABLED = "88888888-8888-4888-8888-888888888888";

describe("publisher.ts — bloqueio de link desativado/localhost e recuperação de deadlock >2h", () => {
  const prevAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.idsDeOrgsParadas.mockResolvedValue([]);
    mocks.dispararAlertaOperacionalParaEquipe.mockResolvedValue({
      inboxCreated: false,
      whatsappSentCount: 0,
    });
    mocks.baixarBufferArquivoDrive.mockResolvedValue({
      buffer: Buffer.from("mp4bytes"),
      contentType: "video/mp4",
      sizeBytes: 8,
    });
    mocks.baixarArquivoDriveParaTemporario.mockImplementation(async () => {
      const filePath = path.join(
        os.tmpdir(),
        `helena-test-video-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`,
      );
      await writeFile(filePath, Buffer.from("mp4bytes"));
      return {
        filePath,
        contentType: "video/mp4",
        sizeBytes: 8,
        cleanup: async () => {
          await unlink(filePath).catch(() => undefined);
        },
      };
    });
    mocks.validarContasPublicacaoDaOrg.mockResolvedValue(undefined);
    mocks.temDriveConectadoViaMaton.mockResolvedValue(false);
    mocks.publicarMidiaCanaisSociaisCrm.mockResolvedValue({
      ok: true,
      postId: "post_root_1",
      submittedAt: new Date().toISOString(),
      results: [
        {
          platform: "facebook",
          accountId: "fb_1",
          contentType: "reel",
          status: "published",
          postId: "post_root_1",
          permalink: "https://fb.example.com/1",
          error: null,
        },
      ],
    });
  });

  afterEach(() => {
    if (prevAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = prevAppUrl;
    }
  });

  function criarDbPublicacao(opts: { trackingEnabled: boolean }) {
    const db = {
      storage: {
        getBucket: async () => ({ data: { id: "social-media" }, error: null }),
        from: () => ({
          upload: async () => ({ error: null }),
          createSignedUrl: async () => ({
            data: { signedUrl: "https://storage.example.com/signed.mp4" },
            error: null,
          }),
          remove: async () => ({ error: null }),
        }),
      },
      from: (table: string) => {
        if (table === "social_video_queue") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: VIDEO_1,
                      organization_id: ORG_A,
                      drive_file_id: "drive_1",
                      drive_file_name: "v1.mp4",
                      character_name: "Ana",
                      title: "Título Vídeo",
                      caption_instagram: "Legenda base",
                      caption_tiktok: "Legenda TikTok",
                      status: "approved",
                      publish_mode: "immediate",
                      target_accounts: [
                        { platform: "facebook", accountId: "fb_1", contentType: "reel" },
                      ],
                      tiktok_options: {},
                      cover_timestamp_ms: 1800,
                      tracking_link_id: TRACKING_DISABLED,
                      scheduled_for: null,
                      retry_count: 0,
                      next_retry_at: null,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                eq: () => ({
                  in: () => ({
                    select: () => ({
                      maybeSingle: async () => ({ data: { id: VIDEO_1 }, error: null }),
                    }),
                  }),
                  then: (resolve: (v: unknown) => void) => resolve({ error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    default_targets: [],
                    character_targets: {},
                    default_tiktok_options: {},
                    default_cover_timestamp_ms: 1800,
                    auto_append_tracking_link: true,
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "social_publish_jobs") {
          let selectCalls = 0;
          return {
            upsert: async () => ({ error: null }),
            select: () => ({
              eq: () => ({
                eq: async () => {
                  selectCalls += 1;
                  if (selectCalls === 1) {
                    return {
                      data: [
                        {
                          id: "job_fb",
                          organization_id: ORG_A,
                          video_id: VIDEO_1,
                          platform: "facebook",
                          account_id: "fb_1",
                          content_type: "reel",
                          status: "queued",
                          attempts: 0,
                        },
                      ],
                      error: null,
                    };
                  }
                  return {
                    data: [{ status: "published", error_message: null }],
                    error: null,
                  };
                },
              }),
            }),
            update: () => {
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.then = (resolve: (v: unknown) => void) => resolve({ error: null });
              return chain;
            },
          };
        }
        if (table === "ad_tracking_links") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { id: TRACKING_DISABLED, enabled: opts.trackingEnabled },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    return db as never;
  }

  it("omite link rastreável da legenda quando ad_tracking_links.enabled=false ou NEXT_PUBLIC_APP_URL é localhost", async () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.helena.com.br";
    await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: false }), ORG_A, VIDEO_1);
    const captionDisabled = mocks.publicarMidiaCanaisSociaisCrm.mock.calls[0]?.[2]
      ?.captionsByPlatform?.facebook as string;
    expect(captionDisabled).toBe("Legenda base");
    expect(captionDisabled).not.toContain("/api/v1/rastreio/");

    mocks.publicarMidiaCanaisSociaisCrm.mockClear();
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    await publicarVideoDaFila(criarDbPublicacao({ trackingEnabled: true }), ORG_A, VIDEO_1);
    const captionLocalhost = mocks.publicarMidiaCanaisSociaisCrm.mock.calls[0]?.[2]
      ?.captionsByPlatform?.facebook as string;
    expect(captionLocalhost).toBe("Legenda base");
    expect(captionLocalhost).not.toContain("localhost");
  });

  it("encerra deadlock de jobs submitted há >2h (external_post_id=null e erro persistente 404/5xx) e limpa storage", async () => {
    const tresHorasAtras = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
    const removedPaths: string[] = [];
    const jobUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    const videoUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];

    mocks.consultarStatusPostCrm.mockRejectedValue(new Error("HTTP 404 Not Found"));

    let jobSelectStage = 0;
    const db = {
      storage: {
        from: () => ({
          remove: async (paths: string[]) => {
            removedPaths.push(...paths);
            return { error: null };
          },
        }),
      },
      from: (table: string) => {
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols.includes("retry_count, updated_at")) {
                return {
                  eq: () => ({
                    lte: () => ({
                      limit: () => ({
                        eq: async () => ({
                          data: [
                            {
                              id: VIDEO_1,
                              organization_id: ORG_A,
                              retry_count: 0,
                              updated_at: tresHorasAtras,
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                };
              }
              if (cols === "retry_count") {
                return {
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({ data: { retry_count: 1 }, error: null }),
                    }),
                  }),
                };
              }
              const chain: Record<string, unknown> = {};
              chain.in = () => chain;
              chain.eq = () => chain;
              chain.or = () => chain;
              chain.lt = () => chain;
              chain.lte = () => chain;
              chain.order = () => chain;
              chain.limit = () => chain;
              chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
              return chain;
            },
            update: (patch: Record<string, unknown>) => {
              let targetId = "";
              const chain: Record<string, unknown> = {};
              chain.eq = (col: string, val: string) => {
                if (col === "id") targetId = val;
                return chain;
              };
              chain.then = (resolve: (v: unknown) => void) => {
                videoUpdates.push({ id: targetId, patch });
                resolve({ error: null });
              };
              return chain;
            },
          };
        }
        if (table === "social_publish_jobs") {
          return {
            select: (cols: string) => {
              jobSelectStage += 1;
              if (cols.includes("external_post_id, submitted_at") && jobSelectStage === 1) {
                // travado VIDEO_1 com external_post_id = null há 3h
                return {
                  eq: () => ({
                    eq: async () => ({
                      data: [
                        {
                          id: "job_null_post",
                          status: "submitted",
                          external_post_id: null,
                          submitted_at: tresHorasAtras,
                          updated_at: tresHorasAtras,
                        },
                      ],
                      error: null,
                    }),
                  }),
                };
              }
              if (cols.includes("submitted_at, created_at, updated_at") && !cols.includes("platform")) {
                // queryJobsSemPostId
                const chain: Record<string, unknown> = {};
                chain.eq = () => chain;
                chain.is = () => chain;
                chain.lte = () => chain;
                chain.limit = () => chain;
                chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
                return chain;
              }
              if (cols.includes("external_post_id, permalink")) {
                // queryJobs com external_post_id travado em 404 há 3h (VIDEO_2)
                const chain: Record<string, unknown> = {};
                chain.eq = () => chain;
                chain.not = () => chain;
                chain.order = () => chain;
                chain.limit = () => chain;
                chain.then = (resolve: (v: unknown) => void) =>
                  resolve({
                    data: [
                      {
                        id: "job_404_post",
                        organization_id: ORG_A,
                        video_id: VIDEO_2,
                        platform: "instagram",
                        account_id: "ig_1",
                        content_type: "reel",
                        external_post_id: "post_missing",
                        permalink: null,
                        status: "submitted",
                        submitted_at: tresHorasAtras,
                        updated_at: tresHorasAtras,
                      },
                    ],
                    error: null,
                  });
                return chain;
              }
              // videosAfetados check para VIDEO_2
              return {
                eq: () => ({
                  eq: async () => ({
                    data: [
                      {
                        status: "failed",
                        error_message: "Falha persistente ao consultar status da publicação após 2h",
                      },
                    ],
                    error: null,
                  }),
                }),
              };
            },
            update: (patch: Record<string, unknown>) => {
              let targetId = "";
              const chain: Record<string, unknown> = {};
              chain.eq = (col: string, val: string) => {
                if (col === "id") targetId = val;
                return chain;
              };
              chain.then = (resolve: (v: unknown) => void) => {
                jobUpdates.push({ id: targetId, patch });
                resolve({ error: null });
              };
              return chain;
            },
          };
        }
        if (table === "social_drive_sources") {
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.gt = () => chain;
          chain.eq = () => chain;
          chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
          return chain;
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    const res = await processarPublicacoesPendentes(db, { orgId: ORG_A });

    expect(res.falhas).toBe(2);
    expect(res.statusAtualizados).toBe(2);
    expect(jobUpdates.map((u) => [u.id, u.patch.status])).toEqual([
      ["job_null_post", "failed"],
      ["job_404_post", "failed"],
    ]);
    expect(videoUpdates.map((u) => [u.id, u.patch.status])).toEqual([
      [VIDEO_1, "failed"],
      [VIDEO_2, "failed"],
    ]);
    // Ambos os arquivos temporários MP4 foram limpos do storage
    expect(removedPaths).toContain(`${ORG_A}/video-approval/${VIDEO_1}.mp4`);
    expect(removedPaths).toContain(`${ORG_A}/video-approval/${VIDEO_2}.mp4`);
  });

  it("exclui orgsParadas no SQL em queryVencidos, queryRetries, queryJobsSemPostId e queryJobs para evitar starvation global", async () => {
    const ORG_SUSPENDED = "99999999-9999-4999-8999-999999999991";
    mocks.idsDeOrgsParadas.mockResolvedValue([ORG_SUSPENDED]);

    const filtrosNotInAplicados: Array<{ tabela: string; valor: string }> = [];
    const videosVencidosBanco = [
      ...Array.from({ length: 5 }, (_, i) => ({
        id: `vid_susp_${i}`,
        organization_id: ORG_SUSPENDED,
      })),
      { id: VIDEO_1, organization_id: ORG_A },
    ];

    const db = {
      storage: {
        getBucket: async () => ({ data: { id: "social-media" }, error: null }),
        from: () => ({
          upload: async () => ({ error: null }),
          createSignedUrl: async () => ({
            data: { signedUrl: "https://storage.example.com/signed.mp4" },
            error: null,
          }),
          remove: async () => ({ error: null }),
        }),
      },
      from: (table: string) => {
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols.includes("drive_file_id")) {
                return {
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data: {
                          id: VIDEO_1,
                          organization_id: ORG_A,
                          drive_file_id: "drive_1",
                          drive_file_name: "v1.mp4",
                          character_name: "Ana",
                          title: "Vídeo Org A",
                          caption_instagram: "Legenda",
                          caption_tiktok: "Legenda",
                          status: "scheduled",
                          publish_mode: "auto_grid",
                          target_accounts: [
                            { platform: "facebook", accountId: "fb_1", contentType: "reel" },
                          ],
                          tiktok_options: {},
                          cover_timestamp_ms: 1800,
                          tracking_link_id: null,
                          scheduled_for: new Date(Date.now() - 60_000).toISOString(),
                          retry_count: 0,
                          next_retry_at: null,
                        },
                        error: null,
                      }),
                    }),
                  }),
                };
              }
              let excludedIds = new Set<string>();
              let lim = 20;
              let isVencidos = false;
              let isRetries = false;
              const chain: Record<string, unknown> = {};
              chain.in = (col: string, vals: string[]) => {
                if (col === "status" && vals.includes("scheduled")) isVencidos = true;
                return chain;
              };
              chain.eq = (col: string, val: string) => {
                if (col === "status" && val === "failed") isRetries = true;
                return chain;
              };
              chain.or = () => chain;
              chain.lt = () => chain;
              chain.lte = () => chain;
              chain.order = () => chain;
              chain.limit = (n: number) => {
                lim = n;
                return chain;
              };
              chain.not = (col: string, op: string, val: string) => {
                if (col === "organization_id" && op === "in") {
                  filtrosNotInAplicados.push({
                    tabela: isRetries ? "social_video_queue:retries" : "social_video_queue:vencidos",
                    valor: val,
                  });
                  excludedIds = new Set(val.replace(/^\(|\)$/g, "").split(",").filter(Boolean));
                }
                return chain;
              };
              chain.then = (resolve: (v: unknown) => void) => {
                if (isVencidos) {
                  const filtrados = videosVencidosBanco
                    .filter((v) => !excludedIds.has(v.organization_id))
                    .slice(0, lim);
                  resolve({ data: filtrados, error: null });
                  return;
                }
                resolve({ data: [], error: null });
              };
              return chain;
            },
            update: () => ({
              eq: () => ({
                eq: () => ({
                  in: () => ({
                    select: () => ({
                      maybeSingle: async () => ({ data: { id: VIDEO_1 }, error: null }),
                    }),
                  }),
                  then: (resolve: (v: unknown) => void) => resolve({ error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "social_drive_sources") {
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.eq = () => ({
            maybeSingle: async () => ({
              data: {
                default_targets: [],
                character_targets: {},
                default_tiktok_options: {},
                default_cover_timestamp_ms: 1800,
                auto_append_tracking_link: false,
              },
              error: null,
            }),
          });
          chain.gt = () => chain;
          chain.not = () => chain;
          chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
          return chain;
        }
        if (table === "social_publish_jobs") {
          let jobSelectForVideo = 0;
          return {
            upsert: async () => ({ error: null }),
            select: (cols: string) => {
              if (cols.includes("external_post_id, permalink, error_message")) {
                jobSelectForVideo += 1;
                return {
                  eq: () => ({
                    eq: async () => ({
                      data:
                        jobSelectForVideo === 1
                          ? [
                              {
                                id: "job_fb",
                                organization_id: ORG_A,
                                video_id: VIDEO_1,
                                platform: "facebook",
                                account_id: "fb_1",
                                content_type: "reel",
                                status: "queued",
                                attempts: 0,
                              },
                            ]
                          : [{ status: "published", error_message: null }],
                      error: null,
                    }),
                  }),
                };
              }
              if (cols === "status, error_message") {
                return {
                  eq: () => ({
                    eq: async () => ({
                      data: [{ status: "published", error_message: null }],
                      error: null,
                    }),
                  }),
                };
              }
              const isOrfaos = cols.includes("submitted_at, created_at, updated_at") && !cols.includes("platform");
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.is = () => chain;
              chain.lte = () => chain;
              chain.order = () => chain;
              chain.limit = () => chain;
              chain.not = (col: string, op: string, val: string) => {
                if (col === "organization_id" && op === "in") {
                  filtrosNotInAplicados.push({
                    tabela: isOrfaos ? "social_publish_jobs:sem_post_id" : "social_publish_jobs:polling",
                    valor: val,
                  });
                }
                return chain;
              };
              chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
              return chain;
            },
            update: () => {
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.then = (resolve: (v: unknown) => void) => resolve({ error: null });
              return chain;
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    const resumo = await processarPublicacoesPendentes(db, { limite: 5 });

    // Org A NÃO sofreu starvation apesar de 5 vídeos vencidos da ORG_SUSPENDED
    expect(resumo.processados).toBe(1);
    expect(resumo.publicados).toBe(1);
    expect(filtrosNotInAplicados).toEqual([
      { tabela: "social_video_queue:vencidos", valor: `(${ORG_SUSPENDED})` },
      { tabela: "social_video_queue:retries", valor: `(${ORG_SUSPENDED})` },
      { tabela: "social_publish_jobs:sem_post_id", valor: `(${ORG_SUSPENDED})` },
      { tabela: "social_publish_jobs:polling", valor: `(${ORG_SUSPENDED})` },
    ]);
  });

  it("faz upload via streaming com duplex='half', limpa arquivo temporário em erro e serializa uploads pesados pelo semáforo", async () => {
    const tempFilesCriados: string[] = [];
    const corposUpload: unknown[] = [];
    const opcoesUpload: Array<Record<string, unknown>> = [];
    let uploadsAtivos = 0;
    let picoUploadsAtivos = 0;

    mocks.baixarArquivoDriveParaTemporario.mockImplementation(async () => {
      const filePath = path.join(
        os.tmpdir(),
        `helena-stream-test-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`,
      );
      await writeFile(filePath, Buffer.from("conteudo-stream-mp4"));
      tempFilesCriados.push(filePath);
      return {
        filePath,
        contentType: "video/mp4",
        sizeBytes: 19,
        cleanup: async () => {
          await unlink(filePath).catch(() => undefined);
        },
      };
    });

    const criarDbUpload = (opts: { falharUpload?: boolean; atrasoMs?: number }) => {
      const base = criarDbPublicacao({ trackingEnabled: false }) as unknown as {
        from: (t: string) => unknown;
        storage: Record<string, unknown>;
      };
      return {
        from: (table: string) => {
          if (table === "social_publish_jobs") {
            return {
              upsert: async () => ({ error: null }),
              select: (cols: string) => ({
                eq: () => ({
                  eq: async () => ({
                    data:
                      cols === "status, error_message"
                        ? [{ status: "published", error_message: null }]
                        : [
                            {
                              id: "job_fb",
                              organization_id: ORG_A,
                              video_id: VIDEO_1,
                              platform: "facebook",
                              account_id: "fb_1",
                              content_type: "reel",
                              status: "queued",
                              attempts: 0,
                            },
                          ],
                    error: null,
                  }),
                }),
              }),
              update: () => {
                const chain: Record<string, unknown> = {};
                chain.eq = () => chain;
                chain.then = (resolve: (v: unknown) => void) => resolve({ error: null });
                return chain;
              },
            };
          }
          return base.from(table);
        },
        storage: {
          getBucket: async () => ({ data: { id: "social-media" }, error: null }),
          from: () => ({
            upload: async (_path: string, body: unknown, options?: Record<string, unknown>) => {
              uploadsAtivos += 1;
              picoUploadsAtivos = Math.max(picoUploadsAtivos, uploadsAtivos);
              corposUpload.push(body);
              opcoesUpload.push(options ?? {});
              if (opts.atrasoMs) {
                await new Promise((r) => setTimeout(r, opts.atrasoMs));
              }
              uploadsAtivos -= 1;
              if (opts.falharUpload) {
                return { error: { message: "storage falhou" } };
              }
              return { error: null };
            },
            createSignedUrl: async () => ({
              data: { signedUrl: "https://storage.example.com/signed.mp4" },
              error: null,
            }),
            remove: async () => ({ error: null }),
          }),
        },
      } as never;
    };

    // Duas publicações concorrentes no mesmo processo devem ser serializadas (pico === 1)
    const [r1, r2] = await Promise.all([
      publicarVideoDaFila(criarDbUpload({ atrasoMs: 30 }), ORG_A, VIDEO_1),
      publicarVideoDaFila(criarDbUpload({ atrasoMs: 30 }), ORG_A, VIDEO_1),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(picoUploadsAtivos).toBe(1);
    expect(corposUpload[0]).toBeInstanceOf(ReadableStream);
    expect(opcoesUpload[0]?.duplex).toBe("half");

    // Em falha no upload ao Storage, o arquivo temporário em disco DEVE ser apagado no finally
    const rFail = await publicarVideoDaFila(criarDbUpload({ falharUpload: true }), ORG_A, VIDEO_1);
    expect(rFail.ok).toBe(false);
    expect(tempFilesCriados).toHaveLength(3);
    for (const filePath of tempFilesCriados) {
      await expect(access(filePath)).rejects.toThrow();
    }
  });
});

describe("API Routes — proteção IDOR em trackingLinkId e limite diário incluindo publicados de hoje", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    mocks.requireSupportWrite.mockResolvedValue(null);
    mocks.requireRole.mockResolvedValue({
      ok: true,
      user: { id: USER_ID, idioma: "pt-BR" },
      org: { orgId: ORG_A, role: "admin" },
    });
    mocks.audit.mockResolvedValue(undefined);
    mocks.validarContasPublicacaoDaOrg.mockResolvedValue(undefined);
    mocks.temDriveConectadoViaMaton.mockResolvedValue(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("bloqueia IDOR cross-tenant (404) ao informar trackingLinkId de outra org em PATCH /videos/[id] e POST /videos/[id]/approve", async () => {
    const db = {
      from: (table: string) => {
        if (table === "ad_tracking_links") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          };
        }
        if (table === "social_video_queue") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: VIDEO_1,
                      organization_id: ORG_A,
                      character_name: "Ana",
                      status: "pending_approval",
                      target_accounts: [{ platform: "instagram", accountId: "ig_1" }],
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    daily_limit: 4,
                    timezone: "America/Sao_Paulo",
                    publish_slots: ["09:00", "14:00"],
                    default_targets: [{ platform: "instagram", accountId: "ig_1" }],
                    character_targets: {},
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    mocks.createAdminClient.mockReturnValue(db);

    const patchReq = new NextRequest(`https://app.helena.com.br/api/v1/videos/${VIDEO_1}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trackingLinkId: TRACKING_OTHER_ORG }),
    });
    const patchRes = await patchVideo(patchReq, { params: Promise.resolve({ id: VIDEO_1 }) });
    expect(patchRes.status).toBe(404);

    const approveReq = new NextRequest(
      `https://app.helena.com.br/api/v1/videos/${VIDEO_1}/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto_grid", trackingLinkId: TRACKING_OTHER_ORG }),
      },
    );
    const approveRes = await approveVideo(approveReq, {
      params: Promise.resolve({ id: VIDEO_1 }),
    });
    expect(approveRes.status).toBe(404);
  });

  it("respeita daily_limit contando vídeos já publicados hoje em approve e bulk-approve (auto_grid)", async () => {
    // 2026-11-20 12:00 BRT = 15:00 UTC. daily_limit = 2, slots = 09:00, 11:30, 14:00, 16:30.
    // Hoje já há 2 vídeos publicados (09:00 BRT e 11:30 BRT): novo vídeo DEVE ir para amanhã (21/11 09:00 BRT = 12:00Z)!
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-20T15:00:00.000Z"));

    const publishedToday = [
      {
        id: "vid_pub_1",
        status: "published",
        scheduled_for: "2026-11-20T12:00:00.000Z",
        published_at: "2026-11-20T12:01:00.000Z",
      },
      {
        id: "vid_pub_2",
        status: "published",
        scheduled_for: "2026-11-20T14:30:00.000Z",
        published_at: "2026-11-20T14:31:00.000Z",
      },
    ];

    let savedScheduledForSingle = "";
    const savedScheduledForBulk: string[] = [];

    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    daily_limit: 2,
                    timezone: "America/Sao_Paulo",
                    publish_slots: ["09:00", "11:30", "14:00", "16:30"],
                    interleave_characters: true,
                    default_targets: [{ platform: "instagram", accountId: "ig_1" }],
                    character_targets: {},
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols === "*") {
                return {
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data: {
                          id: VIDEO_1,
                          organization_id: ORG_A,
                          title: "Vídeo 1",
                          character_name: "Ana",
                          status: "pending_approval",
                          target_accounts: [{ platform: "instagram", accountId: "ig_1" }],
                        },
                        error: null,
                      }),
                    }),
                    in: () => ({
                      in: () => ({
                        order: async () => ({
                          data: [
                            {
                              id: VIDEO_2,
                              organization_id: ORG_A,
                              title: "Vídeo 2",
                              character_name: "Ana",
                              status: "pending_approval",
                              target_accounts: [{ platform: "instagram", accountId: "ig_1" }],
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                };
              }
              // Consulta da grade existente (tanto approve quanto bulk-approve)
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.in = () => chain;
              chain.or = () => chain;
              chain.neq = () => chain;
              chain.then = (resolve: (v: unknown) => void) =>
                resolve({ data: publishedToday, error: null });
              return chain;
            },
            update: (patch: Record<string, unknown>) => ({
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    single: async () => {
                      savedScheduledForSingle = String(patch.scheduled_for);
                      return {
                        data: { id: VIDEO_1, scheduled_for: patch.scheduled_for },
                        error: null,
                      };
                    },
                  }),
                  then: (resolve: (v: unknown) => void) => {
                    savedScheduledForBulk.push(String(patch.scheduled_for));
                    resolve({ error: null });
                  },
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    mocks.createAdminClient.mockReturnValue(db);

    const approveReq = new NextRequest(
      `https://app.helena.com.br/api/v1/videos/${VIDEO_1}/approve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto_grid" }),
      },
    );
    const approveRes = await approveVideo(approveReq, {
      params: Promise.resolve({ id: VIDEO_1 }),
    });
    expect(approveRes.status).toBe(200);
    expect(savedScheduledForSingle).toBe("2026-11-21T12:00:00.000Z");

    const bulkReq = new NextRequest("https://app.helena.com.br/api/v1/videos/bulk-approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ videoIds: [VIDEO_2], mode: "auto_grid" }),
    });
    const bulkRes = await bulkApproveVideos(bulkReq);
    expect(bulkRes.status).toBe(200);
    expect(savedScheduledForBulk).toEqual(["2026-11-21T12:00:00.000Z"]);
  });

  it("bloqueia IDOR cross-tenant (403) em accountId nas 4 rotas de escrita (config, [id], approve, bulk-approve)", async () => {
    mocks.validarContasPublicacaoDaOrg.mockRejectedValue(
      new SocialError("Uma ou mais contas sociais informadas não pertencem a esta organização.", 403),
    );

    const escritasBanco: string[] = [];
    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    daily_limit: 4,
                    timezone: "America/Sao_Paulo",
                    publish_slots: ["09:00"],
                    default_targets: [],
                    character_targets: {},
                  },
                  error: null,
                }),
              }),
            }),
            upsert: () => {
              escritasBanco.push("social_drive_sources:upsert");
              return { select: () => ({ single: async () => ({ data: { id: "s1" }, error: null }) }) };
            },
          };
        }
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols === "*") {
                return {
                  eq: () => ({
                    eq: () => ({
                      maybeSingle: async () => ({
                        data: {
                          id: VIDEO_1,
                          organization_id: ORG_A,
                          title: "Vídeo 1",
                          character_name: "Ana",
                          status: "pending_approval",
                          target_accounts: [],
                        },
                        error: null,
                      }),
                    }),
                    in: () => ({
                      in: () => ({
                        order: async () => ({
                          data: [
                            {
                              id: VIDEO_1,
                              organization_id: ORG_A,
                              title: "Vídeo 1",
                              character_name: "Ana",
                              status: "pending_approval",
                              target_accounts: [],
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                };
              }
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.in = () => chain;
              chain.or = () => chain;
              chain.neq = () => chain;
              chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
              return chain;
            },
            update: () => {
              escritasBanco.push("social_video_queue:update");
              return {
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      maybeSingle: async () => ({ data: { id: VIDEO_1 }, error: null }),
                      single: async () => ({ data: { id: VIDEO_1 }, error: null }),
                    }),
                    then: (resolve: (v: unknown) => void) => resolve({ error: null }),
                  }),
                }),
              };
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    mocks.createAdminClient.mockReturnValue(db);

    const contaAlheia = [{ platform: "instagram", accountId: "acc_org_estrangeira" }];

    // 1. PUT /api/v1/videos/config (defaultTargets)
    const configRes = await putConfig(
      new NextRequest("https://app.helena.com.br/api/v1/videos/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaultTargets: contaAlheia }),
      }),
    );
    expect(configRes.status).toBe(403);

    // 1b. PUT /api/v1/videos/config (characterTargets)
    const configCharRes = await putConfig(
      new NextRequest("https://app.helena.com.br/api/v1/videos/config", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ characterTargets: { Ana: contaAlheia } }),
      }),
    );
    expect(configCharRes.status).toBe(403);

    // 2. PATCH /api/v1/videos/[id]
    const patchRes = await patchVideo(
      new NextRequest(`https://app.helena.com.br/api/v1/videos/${VIDEO_1}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetAccounts: contaAlheia }),
      }),
      { params: Promise.resolve({ id: VIDEO_1 }) },
    );
    expect(patchRes.status).toBe(403);

    // 3. POST /api/v1/videos/[id]/approve
    const approveRes = await approveVideo(
      new NextRequest(`https://app.helena.com.br/api/v1/videos/${VIDEO_1}/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto_grid", targetAccounts: contaAlheia }),
      }),
      { params: Promise.resolve({ id: VIDEO_1 }) },
    );
    expect(approveRes.status).toBe(403);

    // 4. POST /api/v1/videos/bulk-approve
    const bulkRes = await bulkApproveVideos(
      new NextRequest("https://app.helena.com.br/api/v1/videos/bulk-approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          videoIds: [VIDEO_1],
          mode: "auto_grid",
          targetAccounts: contaAlheia,
        }),
      }),
    );
    expect(bulkRes.status).toBe(403);

    // Nenhuma escrita no banco ou publicação ocorreu
    expect(escritasBanco).toEqual([]);
    expect(mocks.publicarMidiaCanaisSociaisCrm).not.toHaveBeenCalled();
  });

  it("bulk-approve reseta retry_count/next_retry_at ao reaprovar failed e grava cover_timestamp_ms quando informado", async () => {
    const patchesGravados: Array<Record<string, unknown>> = [];

    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    daily_limit: 4,
                    timezone: "America/Sao_Paulo",
                    publish_slots: ["09:00", "14:00"],
                    interleave_characters: false,
                    default_targets: [{ platform: "instagram", accountId: "ig_1" }],
                    character_targets: {},
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === "social_video_queue") {
          return {
            select: (cols: string) => {
              if (cols === "*") {
                return {
                  eq: () => ({
                    in: () => ({
                      in: () => ({
                        order: async () => ({
                          data: [
                            {
                              id: VIDEO_1,
                              organization_id: ORG_A,
                              title: "Vídeo Failed",
                              character_name: "Ana",
                              status: "failed",
                              retry_count: 3,
                              next_retry_at: null,
                              target_accounts: [{ platform: "instagram", accountId: "ig_1" }],
                            },
                          ],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                };
              }
              const chain: Record<string, unknown> = {};
              chain.eq = () => chain;
              chain.in = () => chain;
              chain.or = () => chain;
              chain.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
              return chain;
            },
            update: (patch: Record<string, unknown>) => ({
              eq: () => ({
                eq: async () => {
                  patchesGravados.push(patch);
                  return { error: null };
                },
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    };
    mocks.createAdminClient.mockReturnValue(db);

    const resComCapa = await bulkApproveVideos(
      new NextRequest("https://app.helena.com.br/api/v1/videos/bulk-approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          videoIds: [VIDEO_1],
          mode: "auto_grid",
          coverTimestampMs: 4200,
        }),
      }),
    );
    expect(resComCapa.status).toBe(200);
    expect(patchesGravados[0]).toMatchObject({
      retry_count: 0,
      next_retry_at: null,
      cover_timestamp_ms: 4200,
    });

    const resSemCapa = await bulkApproveVideos(
      new NextRequest("https://app.helena.com.br/api/v1/videos/bulk-approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          videoIds: [VIDEO_1],
          mode: "auto_grid",
        }),
      }),
    );
    expect(resSemCapa.status).toBe(200);
    expect(patchesGravados[1]).toMatchObject({
      retry_count: 0,
      next_retry_at: null,
    });
    expect("cover_timestamp_ms" in (patchesGravados[1] ?? {})).toBe(false);
  });
});
