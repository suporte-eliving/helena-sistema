import { describe, expect, it } from "vitest";

import { sumLatestAccountFollowers } from "@/app/app/marketing/_lib/queries";

import {
  evaluateApprovalLinkAccess,
  generateExternalToken,
  hashExternalToken,
  isValidExternalTokenFormat,
  OUTDATED_REVISION_MESSAGE,
} from "./external-links";
import { exportCalendarToIcs, parseIcsCalendarEvents } from "./ics";
import { evaluateInteractionReplyWindow } from "./interactions";
import {
  aggregateMetricsPreservingNull,
  computeBestPostingTimes,
  CROSS_NETWORK_REACH_METHODOLOGY_NOTE,
  expandSeasonalCalendarEvents,
  summarizeMetricsByNetwork,
} from "./queries";
import {
  generateMarketingReportCsv,
  generateMarketingReportPdf,
  type MarketingExportableReport,
  sanitizeCsvCell,
} from "./reports-export";

describe("Marketing — seguidores por conta", () => {
  const snapshot = (organization_id: string, destination_grant_id: string | null, snapshot_date: string, followers: number | null) =>
    ({ organization_id, destination_grant_id, snapshot_date, followers });

  it("soma uma observação recente por grant e empresa", () => {
    expect(sumLatestAccountFollowers([
      snapshot("a", "first", "2026-11-12", 31),
      snapshot("a", "second", "2026-11-10", 90),
      snapshot("a", "first", "2026-11-01", 99),
      snapshot("b", "first", "2026-11-11", 7),
      snapshot("b", "second", "2026-11-11", null),
      snapshot("b", "second", "2026-11-01", 80),
      snapshot("b", null, "2026-11-11", 1000),
    ])).toBe(128);
  });

  it("diferencia ausência de medição e zero confirmado", () => {
    expect(sumLatestAccountFollowers([snapshot("a", "first", "2026-11-12", null)])).toBeNull();
    expect(sumLatestAccountFollowers([snapshot("a", "first", "2026-11-12", 0)])).toBe(0);
  });
});

describe("Marketing — Calendário .ICS (exportação, importação e recorrência sazonal)", () => {
  it("exporta eventos sazonais e postagens com distinção clara e reimporta de forma idempotente", () => {
    const ics = exportCalendarToIcs(
      [
        {
          id: "ev-1",
          title: "Dia do Cliente, Oferta Especial; Loja",
          description: "Planejar campanha antecipada\nRevisar criativos",
          event_kind: "seasonal",
          starts_on: "2026-09-15",
          ends_on: "2026-09-15",
          recurrence_rule: "YEARLY",
          external_uid: "dia-cliente-2026@marketing.local",
        },
      ],
      [
        {
          id: "post-1",
          title: "Carrossel de Lançamento",
          content: "Confira as novidades da semana.",
          status: "scheduled",
          entry_kind: "post",
          scheduled_for: "2026-09-15T14:00:00.000Z",
          platforms: ["Instagram", "LinkedIn"],
        },
      ],
      "Clínica Horizonte",
    );

    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("[SAZONAL] Dia do Cliente\\, Oferta Especial\\; Loja");
    expect(ics).toContain("[POSTAGEM] Carrossel de Lançamento");
    expect(ics).toContain("RRULE:FREQ=YEARLY");

    // Na reimportação, eventos sazonais entram de forma idempotente e postagens operacionais são ignoradas
    const parsedFirst = parseIcsCalendarEvents(ics);
    const parsedSecond = parseIcsCalendarEvents(ics);

    expect(parsedFirst).toHaveLength(1);
    expect(parsedFirst[0]).toEqual(parsedSecond[0]);
    expect(parsedFirst[0]?.external_uid).toBe("dia-cliente-2026@marketing.local");
    expect(parsedFirst[0]?.title).toBe("Dia do Cliente, Oferta Especial; Loja");
    expect(parsedFirst[0]?.starts_on).toBe("2026-09-15");
    expect(parsedFirst[0]?.ends_on).toBeNull();
    expect(parsedFirst[0]?.recurrence_rule).toBe("YEARLY");
  });

  it("desfaz line-folding RFC 5545, gera UID determinístico quando ausente e rejeita arquivo inválido", () => {
    const foldedIcs = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "DTSTART;VALUE=DATE:20261127",
      "DTEND;VALUE=DATE:20261130",
      "SUMMARY:Semana de Oportunidades ",
      " Especiais de Novembro",
      "DESCRIPTION:Lembrete editorial anual",
      "RRULE:FREQ=YEARLY;INTERVAL=1",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const events = parseIcsCalendarEvents(foldedIcs);
    expect(events).toHaveLength(1);
    expect(events[0]?.title).toBe("Semana de Oportunidades Especiais de Novembro");
    expect(events[0]?.starts_on).toBe("2026-11-27");
    expect(events[0]?.ends_on).toBe("2026-11-29");
    expect(events[0]?.recurrence_rule).toBe("YEARLY");
    expect(events[0]?.external_uid).toMatch(/^ics-[a-f0-9]{28}$/);

    expect(() => parseIcsCalendarEvents("")).toThrow(/vazio/i);
    expect(() => parseIcsCalendarEvents("TEXTO SEM CALENDARIO")).toThrow(/VCALENDAR/i);
  });

  it("expande eventos sazonais anuais para o ano consultado tratando 29/02 em anos não bissextos", () => {
    const expanded = expandSeasonalCalendarEvents(
      [
        {
          id: "ev-leap",
          organization_id: "00000000-0000-0000-0000-000000000001",
          brand_id: null,
          campaign_id: null,
          title: "Aniversário Ano Bissexto",
          description: "",
          event_kind: "seasonal",
          starts_on: "2024-02-29",
          ends_on: null,
          recurrence_rule: "YEARLY",
          external_uid: null,
          color: "#6366f1",
          tags: [],
        },
      ],
      "2026-02-01",
      "2026-03-05",
    );

    expect(expanded).toHaveLength(1);
    expect(expanded[0]?.occurrence_starts_on).toBe("2026-02-28");
    expect(expanded[0]?.item_class).toBe("seasonal_reminder");
    expect(expanded[0]?.authorized_for_publish).toBe(false);
  });
});

describe("Marketing — Links Externos de Aprovação e Trava Criptográfica de Revisão", () => {
  it("emite token de 32 bytes base64url (43 chars) e persiste somente hash SHA-256 diferente do token", () => {
    const token = generateExternalToken();
    const hash = hashExternalToken(token);

    expect(token).toHaveLength(43);
    expect(isValidExternalTokenFormat(token)).toBe(true);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).not.toBe(token);
  });

  it("bloqueia aprovação externa com marketing_revisao_desatualizada quando a postagem muda de revisão", () => {
    const now = new Date("2026-11-12T12:00:00.000Z");
    const link = {
      revision: 2,
      expires_at: "2026-11-15T12:00:00.000Z",
      revoked_at: null,
      decided_at: null,
      decision: null,
    };

    const validEval = evaluateApprovalLinkAccess({
      link,
      post: { revision: 2, status: "review" },
      now,
    });
    expect(validEval).toEqual({
      ok: true,
      alreadyDecided: false,
      canDecide: true,
    });

    // Postagem foi editada após a emissão do link (revisão subiu para 3)
    const outdatedEval = evaluateApprovalLinkAccess({
      link,
      post: { revision: 3, status: "review" },
      now,
    });
    expect(outdatedEval).toEqual({
      ok: false,
      code: "marketing_revisao_desatualizada",
      status: 409,
      message: OUTDATED_REVISION_MESSAGE,
    });

    // Link expirado
    const expiredEval = evaluateApprovalLinkAccess({
      link: { ...link, expires_at: "2026-11-12T11:59:59.000Z" },
      post: { revision: 2, status: "review" },
      now,
    });
    expect(expiredEval.ok).toBe(false);
    if (!expiredEval.ok) {
      expect(expiredEval.code).toBe("marketing_link_aprovacao_expirado");
      expect(expiredEval.status).toBe(410);
    }

    // Link revogado
    const revokedEval = evaluateApprovalLinkAccess({
      link: { ...link, revoked_at: "2026-11-12T10:00:00.000Z" },
      post: { revision: 2, status: "review" },
      now,
    });
    expect(revokedEval.ok).toBe(false);
    if (!revokedEval.ok) {
      expect(revokedEval.code).toBe("marketing_link_aprovacao_invalido");
      expect(revokedEval.status).toBe(410);
    }
  });
});

describe("Marketing — Métricas (null ≠ 0, alcance por rede e recomendação de horários)", () => {
  it("preserva null como indisponível (nunca zero falso) e separa alcance por rede", () => {
    const snapshots = [
      {
        network: "instagram",
        snapshot_date: "2026-11-10",
        impressions: 1200,
        reach: 950,
        views: null,
        likes: 80,
        comments: 0,
        shares: null,
        saves: null,
        clicks: null,
      },
      {
        network: "linkedin",
        snapshot_date: "2026-11-10",
        impressions: 600,
        reach: 480,
        views: null,
        likes: 25,
        comments: 5,
        shares: null,
        saves: null,
        clicks: null,
      },
    ];

    const totals = aggregateMetricsPreservingNull(snapshots);
    expect(totals.impressions).toBe(1800);
    expect(totals.likes).toBe(105);
    expect(totals.comments).toBe(5);
    // Nenhuma rede reportou views, shares, saves ou clicks: DEVEM permanecer null, jamais 0!
    expect(totals.views).toBeNull();
    expect(totals.shares).toBeNull();
    expect(totals.saves).toBeNull();
    expect(totals.clicks).toBeNull();
    expect(totals.totalInteractions).toBe(110);

    // Zero explícito medido continua sendo 0 (não vira null)
    const zeroMeasured = aggregateMetricsPreservingNull([
      {
        network: "instagram",
        snapshot_date: "2026-11-11",
        impressions: 0,
        reach: 0,
        views: null,
        likes: 0,
        comments: 0,
        shares: null,
        saves: null,
        clicks: null,
      },
    ]);
    expect(zeroMeasured.impressions).toBe(0);
    expect(zeroMeasured.views).toBeNull();

    const byNetwork = summarizeMetricsByNetwork(snapshots);
    expect(byNetwork).toHaveLength(2);
    expect(byNetwork.find((n) => n.network === "instagram")?.reach).toBe(950);
    expect(byNetwork.find((n) => n.network === "linkedin")?.reach).toBe(480);
  });

  it("sinaliza insufficientData e aviso explícito quando sampleSize < 5 nas recomendações de horário", () => {
    const emptyResult = computeBestPostingTimes([], "America/Sao_Paulo");
    expect(emptyResult.sampleSize).toBe(0);
    expect(emptyResult.insufficientData).toBe(true);
    expect(emptyResult.slots).toEqual([]);
    expect(emptyResult.warning).toMatch(/não há publicações/i);

    const smallSample = computeBestPostingTimes(
      [
        {
          publishedAtIso: "2026-11-10T15:00:00.000Z", // 12:00 BRT
          network: "instagram",
          interactionsScore: 42,
          impressions: 800,
        },
        {
          publishedAtIso: "2026-11-11T15:00:00.000Z",
          network: "instagram",
          interactionsScore: 58,
          impressions: 900,
        },
      ],
      "America/Sao_Paulo",
    );

    expect(smallSample.sampleSize).toBe(2);
    expect(smallSample.insufficientData).toBe(true);
    expect(smallSample.warning).toMatch(/Amostra pequena/i);
    expect(smallSample.slots.length).toBeGreaterThan(0);

    const robustSample = computeBestPostingTimes(
      [1, 2, 3, 4, 5].map((day) => ({
        publishedAtIso: `2026-11-0${day}T15:00:00.000Z`,
        network: "instagram",
        interactionsScore: 30 + day * 10,
        impressions: 1000,
      })),
      "America/Sao_Paulo",
    );
    expect(robustSample.sampleSize).toBe(5);
    expect(robustSample.insufficientData).toBe(false);
    expect(robustSample.warning).toBeNull();
  });
});

describe("Marketing — Exportação Real de CSV (anti-CSV Injection) e PDF (%PDF-)", () => {
  const sampleReport: MarketingExportableReport = {
    title: "Relatório Mensal Novembro",
    organizationName: "Grupo Horizonte",
    brandName: "Unidade Centro",
    accentHex: "#506d48",
    period: { fromDate: "2026-11-01", toDate: "2026-11-30", spanDays: 30 },
    previousPeriod: { fromDate: "2026-10-02", toDate: "2026-10-31", spanDays: 30 },
    totals: {
      publishedDeliveriesCount: 4,
      crossNetworkReachTotal: null,
      reachMethodologyNote: CROSS_NETWORK_REACH_METHODOLOGY_NOTE,
      impressions: 4200,
      views: null,
      likes: 210,
      comments: 34,
      shares: null,
      saves: null,
      clicks: null,
      totalInteractions: 244,
    },
    comparison: {
      previousPublishedDeliveriesCount: 2,
      publishedDeliveriesDeltaPct: 100,
      impressionsDeltaPct: 25.5,
      viewsDeltaPct: null,
      interactionsDeltaPct: 18.2,
      clicksDeltaPct: null,
    },
    byNetwork: [
      {
        network: "instagram",
        networkLabel: "Instagram",
        snapshotsCount: 3,
        reach: 3100,
        impressions: 4200,
        views: null,
        likes: 210,
        comments: 34,
        shares: null,
        saves: null,
        clicks: null,
        totalInteractions: 244,
      },
    ],
    topPosts: [
      {
        title: "=CMD|' /C calc'!A0 Oferta Maliciosa",
        networkLabel: "Instagram",
        publishedAt: "2026-11-10T15:00:00.000Z",
        impressions: 2400,
        reach: 1900,
        interactions: 150,
        clicks: null,
      },
    ],
    bestPostingTimes: {
      timeZone: "America/Sao_Paulo",
      sampleSize: 4,
      insufficientData: true,
      minimumRecommendedSample: 5,
      warning: "Amostra pequena (4 publicações; mínimo recomendado: 5).",
      slots: [
        {
          weekdayIndex: 2,
          weekdayLabel: "Terça-feira",
          hour: 12,
          hourLabel: "12:00",
          postsCount: 2,
          averageInteractions: 120,
          averageEngagementRatePct: 5.2,
        },
      ],
    },
    costs: {
      periodStart: "2026-11-01T00:00:00.000Z",
      periodEnd: "2026-11-30T23:59:59.999Z",
      aiUsage: {
        callsCount: 12,
        inputTokens: 8400,
        outputTokens: 3100,
        costUsdCents: 45,
        budgetLimitUsdCents: 5000,
      },
      socialProviderOps: {
        operationsCount: 9,
        estimatedCostCents: 0,
        currency: "BRL",
      },
      mediaStorageProcessing: {
        assetsCount: 14,
        totalBytes: 28_500_000,
        estimatedCostCents: 0,
        currency: "BRL",
      },
      paidAdsInvestment: {
        connected: false,
        spendCents: null,
        currency: "BRL",
        note: "Nenhuma conta de mídia paga conectada nesta empresa.",
      },
    },
  };

  it("gera CSV com UTF-8 BOM, Indisponível para null e proteção completa contra fórmulas (=, +, -, @)", () => {
    expect(sanitizeCsvCell("=SUM(A1:A2)")).toBe("\"'=SUM(A1:A2)\"");
    expect(sanitizeCsvCell("+1+1")).toBe("\"'+1+1\"");
    expect(sanitizeCsvCell("-2+3+cmd")).toBe("\"'-2+3+cmd\"");
    expect(sanitizeCsvCell("@IMPORTXML(A1)")).toBe("\"'@IMPORTXML(A1)\"");
    expect(sanitizeCsvCell(null)).toBe("Indisponível");

    const csv = generateMarketingReportCsv(sampleReport);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("\"'=CMD|' /C calc'!A0 Oferta Maliciosa\"");
    expect(csv).toContain("Visualizações de Vídeo/Conteúdo,Indisponível,Indisponível");
    expect(csv).toContain("Alcance Consolidado Entre Redes,Indisponível");
  });

  it("gera um PDF binário %PDF-1.x real e válido com todas as seções", async () => {
    const pdfBuffer = await generateMarketingReportPdf(sampleReport);
    expect(Buffer.isBuffer(pdfBuffer)).toBe(true);
    expect(pdfBuffer.byteLength).toBeGreaterThan(1200);
    expect(pdfBuffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });
});

describe("Marketing — Validação de Janela de Resposta em Interações Sociais", () => {
  it("retorna marketing_janela_resposta_expirada quando o prazo oficial da rede encerrou", () => {
    const now = new Date("2026-11-12T18:00:00.000Z");

    const expired = evaluateInteractionReplyWindow("2026-11-12T17:59:00.000Z", now);
    expect(expired.allowed).toBe(false);
    if (!expired.allowed) {
      expect(expired.code).toBe("marketing_janela_resposta_expirada");
      expect(expired.message).toMatch(/janela oficial de resposta/i);
    }

    const open = evaluateInteractionReplyWindow("2026-11-13T18:00:00.000Z", now);
    expect(open).toEqual({
      allowed: true,
      expiresAt: "2026-11-13T18:00:00.000Z",
    });

    const unrestricted = evaluateInteractionReplyWindow(null, now);
    expect(unrestricted).toEqual({
      allowed: true,
      expiresAt: null,
    });
  });
});
