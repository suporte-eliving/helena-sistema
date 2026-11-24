import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consultarMetricasPostsSociaisCrm: vi.fn(),
  idsDeOrgsParadas: vi.fn(),
}));

vi.mock("@/lib/channels/social/publicacao", () => ({
  consultarMetricasPostsSociaisCrm: mocks.consultarMetricasPostsSociaisCrm,
}));

vi.mock("@/lib/organizacao/operante", () => ({
  idsDeOrgsParadas: mocks.idsDeOrgsParadas,
}));

import type { MetricasPostSocialCrm } from "@/lib/channels/social/publicacao";

import {
  extrairVideoIdDeQueryOuUtm,
  sincronizarMetricasVideosDaOrg,
  sincronizarMetricasVideosTodasOrgs,
} from "./metrics";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const VIDEO_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VIDEO_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("metrics.ts — extração JSONB, google_ads_click_refs sem utm, paginação e deduplicação", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.idsDeOrgsParadas.mockResolvedValue([]);
  });

  it("extrai video_id de utm JSONB, query_raw JSONB (utm_content / video_id) e string fallback", () => {
    expect(extrairVideoIdDeQueryOuUtm({ utm_content: VIDEO_1 }, null)).toBe(VIDEO_1);
    expect(extrairVideoIdDeQueryOuUtm(null, { utm_content: VIDEO_1, gclid: "abc" })).toBe(VIDEO_1);
    expect(extrairVideoIdDeQueryOuUtm(null, { video_id: VIDEO_2 })).toBe(VIDEO_2);
    expect(
      extrairVideoIdDeQueryOuUtm(null, JSON.stringify({ utm_content: VIDEO_1 })),
    ).toBe(VIDEO_1);
    expect(
      extrairVideoIdDeQueryOuUtm(null, `?utm_source=ig&utm_content=${VIDEO_2}&utm_term=Nutri`),
    ).toBe(VIDEO_2);
    expect(extrairVideoIdDeQueryOuUtm(null, `video_id=${VIDEO_1}`)).toBe(VIDEO_1);
    expect(extrairVideoIdDeQueryOuUtm(null, { utm_content: "nao-e-uuid" })).toBeNull();
  });

  it("consulta google_ads_click_refs sem coluna utm, pagina >1000 refs e evita contagem dupla Reels + Story", async () => {
    const selectsPorTabela: Record<string, string[]> = {};
    const rangesPorTabela: Record<string, Array<[number, number]>> = {};
    const updatesQueue: Array<{ videoId: string; patch: Record<string, unknown> }> = [];

    // 1.002 meta refs (2 páginas) + 1 google ref com query_raw JSONB
    const metaPage1 = Array.from({ length: 1000 }, (_, i) => ({
      contact_id: `contact_meta_${i}`,
      tracking_link_id: "tl_1",
      utm: i === 0 ? { utm_content: VIDEO_1 } : {},
      query_raw: {},
    }));
    const metaPage2 = [
      {
        contact_id: "contact_meta_1000",
        tracking_link_id: "tl_1",
        utm: {},
        query_raw: { utm_content: VIDEO_1 },
      },
      {
        contact_id: "contact_sem_lead",
        tracking_link_id: "tl_1",
        utm: { utm_content: VIDEO_1 },
        query_raw: {},
      },
    ];
    const googlePage1 = [
      {
        contact_id: "contact_google_1",
        tracking_link_id: "tl_1",
        query_raw: { utm_content: VIDEO_1, gclid: "gclid_123" },
      },
    ];

    const leadsExistentes = new Set([
      "contact_meta_0",
      "contact_meta_1000",
      "contact_google_1",
    ]);

    // Dois jobs do mesmo vídeo compartilhando o mesmo ID externo de post social (fallback sem quebra por placement)
    // + um job TikTok distinto para o mesmo vídeo
    const jobs = [
      {
        id: "job_ig_reel",
        video_id: VIDEO_1,
        platform: "instagram",
        account_id: "ig_acc_1",
        content_type: "reel",
        external_post_id: "post_shared",
        status: "published",
      },
      {
        id: "job_ig_story",
        video_id: VIDEO_1,
        platform: "instagram",
        account_id: "ig_acc_1",
        content_type: "story",
        external_post_id: "post_shared",
        status: "published",
      },
      {
        id: "job_tt",
        video_id: VIDEO_1,
        platform: "tiktok",
        account_id: "tt_acc_1",
        content_type: "video",
        external_post_id: "post_tt",
        status: "published",
      },
    ];

    const metricaIg: MetricasPostSocialCrm = {
      postId: "post_shared",
      platform: "instagram",
      accountId: "ig_acc_1",
      contentType: null,
      views: 500,
      likes: 40,
      comments: 10,
      shares: 5,
      saves: 7,
      reach: 450,
      impressions: 520,
    };
    const metricaTt: MetricasPostSocialCrm = {
      postId: "post_tt",
      platform: "tiktok",
      accountId: "tt_acc_1",
      contentType: "video",
      views: 300,
      likes: 20,
      comments: 3,
      shares: 2,
      saves: 1,
      reach: 280,
      impressions: 310,
    };

    mocks.consultarMetricasPostsSociaisCrm.mockResolvedValue(
      new Map<string, MetricasPostSocialCrm>([
        ["post_shared::instagram", metricaIg],
        ["post_shared", metricaIg],
        ["post_tt::tiktok::tt_acc_1::video", metricaTt],
        ["post_tt::tiktok", metricaTt],
        ["post_tt", metricaTt],
      ]),
    );

    const db = {
      from: (table: string) => {
        if (table === "social_publish_jobs") {
          return {
            select: () => ({
              eq: () => ({
                in: () => ({
                  not: () => ({
                    order: () => ({
                      limit: async () => ({ data: jobs, error: null }),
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
        if (table === "meta_ads_click_refs" || table === "google_ads_click_refs") {
          return {
            select: (cols: string) => {
              selectsPorTabela[table] = [...(selectsPorTabela[table] ?? []), cols];
              return {
                eq: () => ({
                  not: () => ({
                    order: () => ({
                      order: () => ({
                        range: async (from: number, to: number) => {
                          rangesPorTabela[table] = [...(rangesPorTabela[table] ?? []), [from, to]];
                          if (table === "meta_ads_click_refs") {
                            return { data: from === 0 ? metaPage1 : metaPage2, error: null };
                          }
                          return { data: from === 0 ? googlePage1 : [], error: null };
                        },
                      }),
                    }),
                  }),
                }),
              };
            },
          };
        }
        if (table === "crm_leads") {
          return {
            select: () => ({
              eq: () => ({
                in: (_col: string, chunk: string[]) => ({
                  order: () => ({
                    order: () => ({
                      range: async () => ({
                        data: chunk
                          .filter((id) => leadsExistentes.has(id))
                          .map((contact_id) => ({ contact_id })),
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "social_video_queue") {
          return {
            update: (patch: Record<string, unknown>) => ({
              eq: () => ({
                eq: async (_col: string, videoId: string) => {
                  updatesQueue.push({ videoId, patch });
                  return { error: null };
                },
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    const res = await sincronizarMetricasVideosDaOrg(db, ORG_A);

    expect(res).toEqual({ videosAtualizados: 1, jobsConsultados: 3 });

    // google_ads_click_refs NUNCA pede coluna `utm` inexistente
    expect(selectsPorTabela.google_ads_click_refs?.[0]).toBe(
      "contact_id, tracking_link_id, query_raw",
    );
    expect(selectsPorTabela.google_ads_click_refs?.[0]).not.toContain("utm");

    // meta_ads_click_refs paginou além da barreira silenciosa de 1.000 linhas
    expect(rangesPorTabela.meta_ads_click_refs).toEqual([
      [0, 999],
      [1000, 1999],
    ]);

    // Views somadas SEM contagem dupla de `post_shared` (500 IG uma vez + 300 TikTok = 800, não 1300)
    // Leads atribuídos = 3 (meta página 1 + meta página 2 + google JSONB; `contact_sem_lead` excluído)
    expect(updatesQueue).toHaveLength(1);
    expect(updatesQueue[0]?.videoId).toBe(VIDEO_1);
    expect(updatesQueue[0]?.patch).toMatchObject({
      views_count: 800,
      likes_count: 60,
      comments_count: 13,
      shares_count: 7,
      saves_count: 8,
      leads_count: 3,
    });
  });

  it("sincronizarMetricasVideosTodasOrgs descobre todas as orgs ativas sem starvation por LIMIT 500 e exclui orgsParadas no SQL", async () => {
    const ORG_B = "22222222-2222-4222-8222-222222222222";
    const ORG_SUSPENDED = "33333333-3333-4333-8333-333333333333";
    mocks.idsDeOrgsParadas.mockResolvedValue([ORG_SUSPENDED]);
    mocks.consultarMetricasPostsSociaisCrm.mockResolvedValue(new Map());

    const orgsSincronizadas: string[] = [];
    const filtrosNotInDriveSources: string[] = [];

    // Simula Org A com 600 jobs publicados (> LIMIT 500 antigo) + Org B com 1 job + Org S suspensa
    const jobsPorOrg: Record<string, Array<Record<string, unknown>>> = {
      [ORG_A]: Array.from({ length: 600 }, (_, i) => ({
        id: `job_a_${i}`,
        organization_id: ORG_A,
        video_id: VIDEO_1,
        platform: "instagram",
        account_id: "ig_a",
        content_type: "reel",
        external_post_id: `post_a_${i}`,
        status: "published",
      })),
      [ORG_B]: [
        {
          id: "job_b_1",
          organization_id: ORG_B,
          video_id: VIDEO_2,
          platform: "instagram",
          account_id: "ig_b",
          content_type: "reel",
          external_post_id: "post_b_1",
          status: "published",
        },
      ],
      [ORG_SUSPENDED]: [
        {
          id: "job_s_1",
          organization_id: ORG_SUSPENDED,
          video_id: VIDEO_1,
          platform: "instagram",
          account_id: "ig_s",
          content_type: "reel",
          external_post_id: "post_s_1",
          status: "published",
        },
      ],
    };

    const driveSourcesRows = [
      { organization_id: ORG_A },
      { organization_id: ORG_B },
      { organization_id: ORG_SUSPENDED },
    ];

    const db = {
      from: (table: string) => {
        if (table === "social_drive_sources") {
          let excludedIds = new Set<string>();
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.not = (col: string, op: string, val: string) => {
            if (col === "organization_id" && op === "in") {
              filtrosNotInDriveSources.push(val);
              excludedIds = new Set(val.replace(/^\(|\)$/g, "").split(",").filter(Boolean));
            }
            return chain;
          };
          chain.order = () => chain;
          chain.range = async (from: number, to: number) => ({
            data: driveSourcesRows
              .filter((r) => !excludedIds.has(r.organization_id))
              .slice(from, to + 1),
            error: null,
          });
          chain.then = (resolve: (v: unknown) => void) =>
            resolve({
              data: driveSourcesRows.filter((r) => !excludedIds.has(r.organization_id)),
              error: null,
            });
          return chain;
        }
        if (table === "social_publish_jobs") {
          let eqOrg: string | null = null;
          let excludedIds = new Set<string>();
          let lim = 1000;
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.eq = (col: string, val: string) => {
            if (col === "organization_id") eqOrg = val;
            return chain;
          };
          chain.in = () => chain;
          chain.not = (col: string, op: string, val: string) => {
            if (col === "organization_id" && op === "in") {
              excludedIds = new Set(val.replace(/^\(|\)$/g, "").split(",").filter(Boolean));
            }
            return chain;
          };
          chain.order = () => chain;
          chain.limit = (n: number) => {
            lim = n;
            return chain;
          };
          chain.then = (resolve: (v: unknown) => void) => {
            if (eqOrg) {
              orgsSincronizadas.push(eqOrg);
              resolve({ data: (jobsPorOrg[eqOrg] ?? []).slice(0, lim), error: null });
              return;
            }
            const todos = [
              ...jobsPorOrg[ORG_SUSPENDED]!,
              ...jobsPorOrg[ORG_A]!,
              ...jobsPorOrg[ORG_B]!,
            ].filter((r) => !excludedIds.has(String(r.organization_id)));
            resolve({ data: todos.slice(0, lim), error: null });
          };
          return chain;
        }
        if (table === "meta_ads_click_refs" || table === "google_ads_click_refs") {
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.eq = () => chain;
          chain.not = () => chain;
          chain.order = () => chain;
          chain.range = async () => ({ data: [], error: null });
          return chain;
        }
        if (table === "crm_leads") {
          const chain: Record<string, unknown> = {};
          chain.select = () => chain;
          chain.eq = () => chain;
          chain.in = () => chain;
          chain.order = () => chain;
          chain.range = async () => ({ data: [], error: null });
          return chain;
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as never;

    const resumo = await sincronizarMetricasVideosTodasOrgs(db);

    expect(resumo.orgsProcessadas).toBe(2);
    expect(orgsSincronizadas).toContain(ORG_A);
    expect(orgsSincronizadas).toContain(ORG_B);
    expect(orgsSincronizadas).not.toContain(ORG_SUSPENDED);
    expect(filtrosNotInDriveSources).toEqual([`(${ORG_SUSPENDED})`]);
  });
});
