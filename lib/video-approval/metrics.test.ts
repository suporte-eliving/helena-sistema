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

import { extrairVideoIdDeQueryOuUtm, sincronizarMetricasVideosDaOrg } from "./metrics";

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
});
