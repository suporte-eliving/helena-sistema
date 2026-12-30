"use client";

import { metricsSyncErrorLabel, type MetricsSyncDiagnostic } from "@/lib/channels/marketing/metrics-diagnostics";

import { copyToClipboard as copyText } from "@/lib/clipboard";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

import {
  createShareableReportAction,
  revokeShareableReportAction,
  saveReportScheduleAction,
} from "@/app/app/marketing/actions";
import type {
  MarketingPerformanceData,
  MarketingReportScheduleRecord,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import { formatMarketingDateOnly, formatMarketingDateTime } from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { getNetworkLabel, isValidIanaTimeZone } from "@/lib/channels/marketing/contracts";
import {
  CalendarCheck,
  ChartBar,
  ChartLineUp,
  Check,
  CheckCircle,
  Clock,
  Copy,
  DownloadSimple,
  EnvelopeSimple,
  Info,
  LinkIcon,
  PencilSimple,
  PlugsConnected,
  Warning,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

type SeriesMetricKey = "impressions" | "views" | "interactions" | "clicks";

const WEEKDAY_NAMES_PT = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
] as const;

function formatHonestNumber(value: number | null | undefined, localeTag: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "Indisponível";
  }
  return new Intl.NumberFormat(localeTag).format(Math.round(value));
}

function describeComparativeDelta(
  current: number | null,
  previous: number | null,
  localeTag: string,
): {
  label: string;
  tone: "positive" | "negative" | "neutral";
} {
  if (current === null) {
    return {
      label: "Métrica não retornada pelas redes conectadas",
      tone: "neutral",
    };
  }
  if (previous === null) {
    return {
      label: "Período anterior indisponível para comparação",
      tone: "neutral",
    };
  }
  if (previous === 0) {
    if (current === 0) {
      return { label: "Estável (0 no período anterior)", tone: "neutral" };
    }
    return {
      label: `+${new Intl.NumberFormat(localeTag).format(current)} ante 0 no período anterior`,
      tone: "positive",
    };
  }
  const pct = ((current - previous) / previous) * 100;
  const sign = pct > 0 ? "+" : "";
  const formattedPrev = new Intl.NumberFormat(localeTag).format(previous);
  return {
    label: `${sign}${pct.toFixed(1).replace(".", ",")}% (anterior: ${formattedPrev})`,
    tone: pct > 0 ? "positive" : pct < 0 ? "negative" : "neutral",
  };
}

export function MarketingPerformanceView({
  ctx,
  performance,
  renderedAtIso,
  metricsDiagnostics = [],
  metricsDiagnosticsUnavailable = false,
}: {
  ctx: MarketingWorkspaceContext;
  performance: MarketingPerformanceData;
  renderedAtIso: string;
  metricsDiagnostics?: MetricsSyncDiagnostic[];
  metricsDiagnosticsUnavailable?: boolean;
}) {
  const t = useT();
  const localeTag = useTagDeIdioma();
  const router = useRouter();
  const tz = ctx.activeOrg.timezone;
  const referenceNowMs = Date.parse(renderedAtIso);

  const [seriesMetric, setSeriesMetric] = useState<SeriesMetricKey>("impressions");

  // Estado para relatório salvo compartilhável
  const [reportTitle, setReportTitle] = useState(
    () => `Relatório de Marketing (${performance.periodStart} a ${performance.periodEnd})`,
  );
  const [reportExpiresDays, setReportExpiresDays] = useState<number>(14);
  const [createdShareLink, setCreatedShareLink] = useState<{
    reportId: string;
    publicUrl: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Estado para agendamento recorrente semanal/mensal
  const [editingScheduleId, setEditingScheduleId] = useState<string | undefined>(undefined);
  const [schedTitle, setSchedTitle] = useState("Resumo executivo de Marketing");
  const [schedCadence, setSchedCadence] = useState<"weekly" | "monthly">("weekly");
  const [schedDayOfWeek, setSchedDayOfWeek] = useState<number>(1);
  const [schedDayOfMonth, setSchedDayOfMonth] = useState<number>(1);
  const [schedTimezone, setSchedTimezone] = useState<string>(tz || "America/Sao_Paulo");
  const [schedEmailsRaw, setSchedEmailsRaw] = useState("");
  const [schedEnabled, setSchedEnabled] = useState<boolean>(true);

  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  function buildPeriodHref(days: 7 | 30 | 90): string {
    const sp = new URLSearchParams();
    sp.set("dias", String(days));
    if (ctx.selectedBrandId) sp.set("marca", ctx.selectedBrandId);
    if (ctx.consolidatedMode) sp.set("consolidado", "1");
    return `/app/marketing/desempenho?${sp.toString()}`;
  }

  const kpiCards = useMemo(() => {
    const tot = performance.totals;
    return [
      {
        id: "posts",
        label: t("Postagens publicadas"),
        current: tot.postsPublished,
        previous: tot.previousPostsPublished,
      },
      {
        id: "impressions",
        label: t("Impressões"),
        current: tot.impressions,
        previous: tot.previousImpressions,
      },
      {
        id: "views",
        label: t("Visualizações"),
        current: tot.views,
        previous: tot.previousViews,
      },
      {
        id: "interactions",
        label: t("Interações"),
        current: tot.interactions,
        previous: tot.previousInteractions,
      },
      {
        id: "clicks",
        label: t("Cliques"),
        current: tot.clicks,
        previous: tot.previousClicks,
      },
    ];
  }, [performance.totals, t]);

  const seriesComputed = useMemo(() => {
    const metricTotal =
      seriesMetric === "impressions"
        ? performance.totals.impressions
        : seriesMetric === "views"
          ? performance.totals.views
          : seriesMetric === "interactions"
            ? performance.totals.interactions
            : performance.totals.clicks;

    const points = performance.series.map((pt) => {
      const value =
        seriesMetric === "impressions"
          ? pt.impressions
          : seriesMetric === "views"
            ? pt.views
            : seriesMetric === "interactions"
              ? pt.likes + pt.comments + pt.shares + pt.saves
              : pt.clicks;
      return { date: pt.date, value };
    });

    const maxVal = points.reduce((acc, p) => (p.value > acc ? p.value : acc), 0);
    return {
      isMetricUnavailable: metricTotal === null,
      points,
      maxVal,
    };
  }, [performance.series, performance.totals, seriesMetric]);

  function handleCreateReport(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);

    const title = reportTitle.trim();
    if (title.length < 2) {
      setFeedback({ kind: "error", text: t("Informe um título válido para o relatório.") });
      return;
    }

    const activeNetworks = performance.reachByNetwork.map((r) => r.network);
    const summaryPayload: Record<string, unknown> = {
      title,
      organizationName: ctx.activeOrg.displayName,
      generatedAtIso: new Date().toISOString(),
      period: {
        fromDate: performance.periodStart,
        toDate: performance.periodEnd,
        spanDays: performance.periodDays,
      },
      previousPeriod: {
        fromDate: performance.previousStart,
        toDate: performance.previousEnd,
        spanDays: performance.periodDays,
      },
      totals: {
        impressions: performance.totals.impressions,
        views: performance.totals.views,
        totalInteractions: performance.totals.interactions,
        clicks: performance.totals.clicks,
        publishedDeliveriesCount: performance.totals.postsPublished,
        crossNetworkReachTotal: null,
        reachMethodologyNote:
          "Alcance único apresentado individualmente por rede social, sem soma cruzada entre plataformas distintas.",
      },
      byNetwork: performance.reachByNetwork.map((n) => ({
        network: n.network,
        networkLabel: n.networkLabel,
        reach: n.reach,
        impressions: n.impressions,
        totalInteractions: n.engagementTotal,
        clicks: null,
      })),
      topPosts: performance.topPosts.map((p) => ({
        title: p.title,
        networkLabel: getNetworkLabel(p.platform),
        publishedAt: p.publishedAt ?? performance.periodEnd,
        impressions: p.impressions,
        reach: p.reach,
        interactions:
          p.likes !== null || p.comments !== null || p.shares !== null
            ? (p.likes ?? 0) + (p.comments ?? 0) + (p.shares ?? 0)
            : null,
        clicks: p.clicks,
      })),
      bestPostingTimes: {
        sampleSize: performance.totalSampleSize,
        warning:
          performance.totalSampleSize < 5
            ? `Amostra reduzida (n = ${performance.totalSampleSize}). Utilize apenas como referência inicial.`
            : null,
        slots: performance.bestHours.map((slot) => ({
          dayOfWeek: slot.weekday,
          dayLabelPt: WEEKDAY_NAMES_PT[slot.weekday] ?? "Dia",
          hour: slot.hour,
          sampleCount: slot.sampleCount,
          averageInteractions: slot.avgEngagement,
        })),
      },
    };

    startTransition(async () => {
      const res = await createShareableReportAction({
        title,
        brandId: ctx.selectedBrandId,
        periodStart: performance.periodStart,
        periodEnd: performance.periodEnd,
        networks: activeNetworks,
        summaryPayload,
        expiresInDays: Math.min(Math.max(Math.round(reportExpiresDays) || 14, 1), 90),
      });

      if (!res.ok) {
        setFeedback({ kind: "error", text: res.error });
        return;
      }

      const origin = typeof window !== "undefined" ? window.location.origin : "";
      setCreatedShareLink({
        reportId: res.data.reportId,
        publicUrl: `${origin}/relatorio/marketing/${res.data.shareToken}`,
      });
      setFeedback({
        kind: "ok",
        text: t("Relatório salvo com sucesso! Link público, CSV e PDF liberados."),
      });
      router.refresh();
    });
  }

  function handleRevokeReport(reportId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await revokeShareableReportAction({ reportId });
      if (!res.ok) {
        setFeedback({ kind: "error", text: res.error });
        return;
      }
      if (createdShareLink?.reportId === reportId) {
        setCreatedShareLink(null);
      }
      setFeedback({ kind: "ok", text: t("Link público do relatório revogado.") });
      router.refresh();
    });
  }

  function loadScheduleForEdit(sched: MarketingReportScheduleRecord) {
    setEditingScheduleId(sched.id);
    setSchedTitle(sched.title);
    setSchedCadence(sched.cadence);
    setSchedDayOfWeek(sched.dayOfWeek ?? 1);
    setSchedDayOfMonth(sched.dayOfMonth ?? 1);
    setSchedTimezone(sched.timezone || tz);
    setSchedEmailsRaw(sched.recipientEmails.join(", "));
    setSchedEnabled(sched.enabled);
  }

  function resetScheduleForm() {
    setEditingScheduleId(undefined);
    setSchedTitle("Resumo executivo de Marketing");
    setSchedCadence("weekly");
    setSchedDayOfWeek(1);
    setSchedDayOfMonth(1);
    setSchedTimezone(tz || "America/Sao_Paulo");
    setSchedEmailsRaw("");
    setSchedEnabled(true);
  }

  function handleSaveSchedule(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);

    if (!isValidIanaTimeZone(schedTimezone.trim())) {
      setFeedback({
        kind: "error",
        text: t("Informe um fuso horário IANA válido (ex.: America/Sao_Paulo)."),
      });
      return;
    }

    const emails = schedEmailsRaw
      .split(/[,;\n]+/)
      .map((em) => em.trim())
      .filter((em) => em.length > 0);

    if (emails.length === 0) {
      setFeedback({
        kind: "error",
        text: t("Informe pelo menos um endereço de e-mail destinatário."),
      });
      return;
    }

    startTransition(async () => {
      const res = await saveReportScheduleAction({
        id: editingScheduleId,
        brandId: ctx.selectedBrandId,
        title: schedTitle.trim(),
        cadence: schedCadence,
        dayOfWeek: schedCadence === "weekly" ? schedDayOfWeek : null,
        dayOfMonth: schedCadence === "monthly" ? schedDayOfMonth : null,
        timezone: schedTimezone.trim(),
        recipientEmails: emails,
        enabled: schedEnabled,
      });

      if (!res.ok) {
        setFeedback({ kind: "error", text: res.error });
        return;
      }

      resetScheduleForm();
      setFeedback({ kind: "ok", text: t("Agendamento recorrente de relatório salvo.") });
      router.refresh();
    });
  }

  function handleToggleScheduleEnabled(sched: MarketingReportScheduleRecord) {
    setFeedback(null);
    startTransition(async () => {
      const res = await saveReportScheduleAction({
        id: sched.id,
        brandId: sched.brandId,
        title: sched.title,
        cadence: sched.cadence,
        dayOfWeek: sched.dayOfWeek,
        dayOfMonth: sched.dayOfMonth,
        timezone: sched.timezone,
        recipientEmails: sched.recipientEmails,
        enabled: !sched.enabled,
      });

      if (!res.ok) {
        setFeedback({ kind: "error", text: res.error });
        return;
      }

      setFeedback({
        kind: "ok",
        text: !sched.enabled
          ? t("Envio recorrente reativado.")
          : t("Envio recorrente pausado."),
      });
      router.refresh();
    });
  }

  async function copyUrl(url: string, key: string) {
    try {
      if (!(await copyText(url))) throw new Error("clipboard_unavailable");
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2500);
    } catch {
      setFeedback({
        kind: "error",
        text: t("Não foi possível copiar automaticamente. Copie o link exibido."),
      });
    }
  }

  return (
    <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-6">
      {metricsDiagnosticsUnavailable && <p role="status" className="rounded-xl border p-4 text-sm">{t("O diagnóstico de coleta está indisponível. Os relatórios abaixo mantêm os dados já confirmados.")}</p>}
      {metricsDiagnostics.length > 0 && (
        <section aria-label={t("Pendências de coleta de métricas")} className="rounded-xl border border-warning/40 bg-warning/5 p-4">
          <h2 className="font-semibold">{t("Pendências de coleta de métricas")}</h2>
          <p className="mt-1 text-sm">{t("Os dados anteriores continuam disponíveis. Publicações são consultadas a cada 6 horas e seguidores diariamente.")}</p>
          <ul className="mt-3 space-y-2 text-sm">
            {metricsDiagnostics.map((item) => (
              <li key={`${item.scope}:${item.id}`} className="break-words">
                <strong>{t(item.scope === "account" ? "Conta" : "Publicação")}</strong>
                {" · "}{item.label}{" · "}
                {t(metricsSyncErrorLabel(item.code))}
                {item.attemptedAt && <> {" · "}{formatMarketingDateTime(item.attemptedAt, localeTag, tz)}</>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {/* Cabeçalho e filtro de período 7 / 30 / 90 dias */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Desempenho e Relatórios")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t("Recorte atual:")}{" "}
            <strong className="font-medium text-foreground">
              {formatMarketingDateOnly(performance.periodStart, localeTag, tz)} —{" "}
              {formatMarketingDateOnly(performance.periodEnd, localeTag, tz)}
            </strong>{" "}
            · {t("Comparado a")}{" "}
            {formatMarketingDateOnly(performance.previousStart, localeTag, tz)} —{" "}
            {formatMarketingDateOnly(performance.previousEnd, localeTag, tz)}
          </p>
        </div>

        <div
          role="group"
          aria-label={t("Selecionar janela de análise")}
          className="flex items-center gap-1 rounded-xl border bg-card p-1"
        >
          {([7, 30, 90] as const).map((days) => {
            const isCurrent = performance.periodDays === days;
            return (
              <Link
                key={days}
                href={buildPeriodHref(days)}
                aria-current={isCurrent ? "page" : undefined}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                  isCurrent
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {days === 7
                  ? t("7 dias")
                  : days === 30
                    ? t("30 dias")
                    : t("90 dias")}
              </Link>
            );
          })}
        </div>
      </header>

      {feedback ? (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          className={cn(
            "flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm",
            feedback.kind === "error"
              ? "border-destructive/40 bg-destructive/10 text-destructive"
              : "border-emerald-500/40 bg-emerald-500/10 text-foreground",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {feedback.kind === "error" ? (
              <Warning size={18} className="shrink-0" aria-hidden />
            ) : (
              <CheckCircle size={18} className="shrink-0 text-emerald-600" aria-hidden />
            )}
            <span className="break-words">{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="shrink-0 rounded-md px-2 py-1 text-xs underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("Fechar")}
          </button>
        </div>
      ) : null}

      {/* KPIs comparativos honestos (null !== 0) */}
      <section
        aria-label={t("Indicadores comparativos do período")}
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
      >
        {kpiCards.map((kpi) => {
          const isUnavailable = kpi.current === null;
          const comp = describeComparativeDelta(kpi.current, kpi.previous, localeTag);

          return (
            <div key={kpi.id} className="flex flex-col justify-between rounded-xl border bg-card p-4">
              <div>
                <p className="text-xs font-medium text-muted-foreground">{kpi.label}</p>
                <p
                  className={cn(
                    "mt-2 font-semibold tabular-nums",
                    isUnavailable
                      ? "text-base text-muted-foreground"
                      : "text-2xl text-foreground",
                  )}
                >
                  {formatHonestNumber(kpi.current, localeTag)}
                </p>
              </div>
              <p
                className={cn(
                  "mt-2.5 text-[11px] leading-snug",
                  comp.tone === "positive"
                    ? "font-medium text-emerald-600"
                    : comp.tone === "negative"
                      ? "font-medium text-amber-600"
                      : "text-muted-foreground",
                )}
              >
                {comp.label}
              </p>
            </div>
          );
        })}
      </section>

      {/* Alcance e seguidores por rede (sem soma de pessoas únicas entre redes distintas) */}
      <section className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <ChartLineUp size={18} aria-hidden />
              <span>{t("Alcance único e comunidade por rede")}</span>
            </h2>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Info size={14} className="shrink-0 text-primary" aria-hidden />
              <span>
                {t(
                  "Nota metodológica: o alcance mede contas únicas dentro de cada plataforma e nunca é somado entre redes distintas para evitar dupla contagem.",
                )}
              </span>
            </p>
          </div>
        </div>

        {performance.reachByNetwork.length === 0 ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed px-4 py-6">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium text-foreground">
                {t("Nenhuma leitura de alcance ou seguidores registrada neste período")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Conecte ou sincronize as contas sociais da empresa para coletar instantâneos diários verificados.",
                )}
              </p>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link href="/app/marketing/contas">
                <PlugsConnected size={15} aria-hidden />
                <span>{t("Revisar contas conectadas")}</span>
              </Link>
            </Button>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {performance.reachByNetwork.map((net) => (
              <article key={net.network} className="rounded-xl border bg-muted/15 p-4">
                <div className="flex items-center justify-between gap-2 border-b pb-2.5">
                  <h3 className="text-sm font-semibold text-foreground">{net.networkLabel}</h3>
                  <Badge variant="outline" className="text-[11px] tabular-nums">
                    {formatHonestNumber(net.engagementTotal, localeTag)} {t("interações")}
                  </Badge>
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
                  <div>
                    <dt className="text-[11px] text-muted-foreground">{t("Alcance único")}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                      {formatHonestNumber(net.reach, localeTag)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-muted-foreground">{t("Impressões")}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                      {formatHonestNumber(net.impressions, localeTag)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-muted-foreground">{t("Seguidores atuais")}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                      {formatHonestNumber(net.followersCount, localeTag)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-muted-foreground">{t("Variação de seguidores")}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                      {net.followersDelta === null
                        ? t("Indisponível")
                        : `${net.followersDelta > 0 ? "+" : ""}${new Intl.NumberFormat(localeTag).format(net.followersDelta)}`}
                    </dd>
                  </div>
                  <div className="col-span-2 border-t pt-2">
                    <dt className="text-[11px] text-muted-foreground">{t("Visitas ao perfil")}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                      {formatHonestNumber(net.profileViews, localeTag)}
                    </dd>
                  </div>
                </dl>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Série temporal visual limpa */}
      <section className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <ChartBar size={18} aria-hidden />
              <span>{t("Evolução diária no período")}</span>
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t("Distribuição diária dos eventos sincronizados na janela selecionada.")}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("Métrica do gráfico")}>
            {(
              [
                { id: "impressions", label: t("Impressões") },
                { id: "views", label: t("Visualizações") },
                { id: "interactions", label: t("Interações") },
                { id: "clicks", label: t("Cliques") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSeriesMetric(opt.id)}
                className={cn(
                  "rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                  seriesMetric === opt.id
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {seriesComputed.isMetricUnavailable ? (
          <div className="mt-4 rounded-lg border border-dashed px-4 py-10 text-center">
            <p className="text-sm font-medium text-foreground">
              {t("Série diária indisponível para este indicador no período")}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                "Nenhuma plataforma conectada retornou leituras numéricas para esta métrica nos dias consultados (não exibimos linha zerada artificial).",
              )}
            </p>
          </div>
        ) : (
          <div className="mt-5">
            <div
              role="img"
              aria-label={t("Gráfico diário ({de} a {ate})")
                .replace("{de}", performance.periodStart)
                .replace("{ate}", performance.periodEnd)}
              className="flex h-44 items-end gap-1 rounded-lg border bg-muted/15 px-2.5 pb-2 pt-6 sm:gap-1.5"
            >
              {seriesComputed.points.map((pt) => {
                const heightPct =
                  seriesComputed.maxVal > 0
                    ? Math.max(Math.round((pt.value / seriesComputed.maxVal) * 100), pt.value > 0 ? 6 : 2)
                    : 2;
                return (
                  <div
                    key={pt.date}
                    title={`${pt.date}: ${new Intl.NumberFormat(localeTag).format(pt.value)}`}
                    className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end"
                  >
                    <div
                      style={{ height: `${heightPct}%` }}
                      className={cn(
                        "w-full rounded-t transition-colors",
                        pt.value > 0
                          ? "bg-primary/80 group-hover:bg-primary"
                          : "bg-muted-foreground/20",
                      )}
                    />
                  </div>
                );
              })}
            </div>
            <div className="mt-2 flex items-center justify-between text-[11px] tabular-nums text-muted-foreground">
              <span>{formatMarketingDateOnly(performance.periodStart, localeTag, tz)}</span>
              <span>
                {t("Pico diário:")}{" "}
                <strong className="text-foreground">
                  {new Intl.NumberFormat(localeTag).format(seriesComputed.maxVal)}
                </strong>
              </span>
              <span>{formatMarketingDateOnly(performance.periodEnd, localeTag, tz)}</span>
            </div>
          </div>
        )}
      </section>

      {/* Ranking de postagens publicadas + Melhores horários com tamanho real da amostra */}
      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="min-w-0 rounded-xl border bg-card p-5 lg:col-span-8">
          <h2 className="text-base font-semibold text-foreground">
            {t("Ranking de postagens publicadas")}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t(
              "Desempenho individual por entrega publicada. Campos não fornecidos pela rede aparecem como Indisponível.",
            )}
          </p>

          {performance.topPosts.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed px-4 py-10 text-center text-xs text-muted-foreground">
              {t("Nenhuma postagem publicada com métricas registradas neste recorte.")}
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b text-[11px] uppercase text-muted-foreground">
                    <th className="py-2 pr-3">{t("Publicação")}</th>
                    <th className="px-2 py-2">{t("Rede")}</th>
                    <th className="px-2 py-2 text-right">{t("Impressões")}</th>
                    <th className="px-2 py-2 text-right">{t("Alcance")}</th>
                    <th className="px-2 py-2 text-right">{t("Interações")}</th>
                    <th className="py-2 pl-2 text-right">{t("Cliques")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {performance.topPosts.map((post, idx) => {
                    const hasAnyInteraction =
                      post.likes !== null || post.comments !== null || post.shares !== null;
                    const interactionsSum = hasAnyInteraction
                      ? (post.likes ?? 0) + (post.comments ?? 0) + (post.shares ?? 0)
                      : null;

                    return (
                      <tr key={`${post.postId}:${post.platform}:${idx}`}>
                        <td className="max-w-[220px] py-2.5 pr-3">
                          <p className="truncate font-medium text-foreground">{post.title}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {post.publishedAt
                              ? formatMarketingDateTime(post.publishedAt, localeTag, tz)
                              : "—"}
                          </p>
                        </td>
                        <td className="whitespace-nowrap px-2 py-2.5">
                          <Badge variant="outline" className="text-[11px]">
                            {getNetworkLabel(post.platform)}
                          </Badge>
                        </td>
                        <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums text-foreground">
                          {formatHonestNumber(post.impressions, localeTag)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums text-foreground">
                          {formatHonestNumber(post.reach, localeTag)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2.5 text-right tabular-nums text-foreground">
                          {formatHonestNumber(interactionsSum, localeTag)}
                        </td>
                        <td className="whitespace-nowrap py-2.5 pl-2 text-right tabular-nums text-foreground">
                          {formatHonestNumber(post.clicks, localeTag)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Melhores horários com indicação explícita de totalSampleSize */}
        <section className="min-w-0 rounded-xl border bg-card p-5 lg:col-span-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-1.5 text-base font-semibold text-foreground">
              <Clock size={18} aria-hidden />
              <span>{t("Melhores horários")}</span>
            </h2>
            <Badge variant="secondary" className="font-mono text-[11px]">
              n = {performance.totalSampleSize}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "Tamanho real da amostra analisada: {n} publicação(ões) com métricas no período.",
            ).replace("{n}", String(performance.totalSampleSize))}
          </p>

          {performance.totalSampleSize > 0 && performance.totalSampleSize < 5 ? (
            <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-foreground">
              {t(
                "Amostra estatística reduzida (menos de 5 publicações). Utilize as faixas abaixo apenas como referência inicial.",
              )}
            </div>
          ) : null}

          {performance.totalSampleSize === 0 || performance.bestHours.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">
              {t(
                "Sem amostra suficiente de publicações medidas neste período para sugerir horários com base em dados reais.",
              )}
            </div>
          ) : (
            <ul className="mt-4 space-y-2">
              {performance.bestHours.map((slot) => (
                <li
                  key={`${slot.weekday}:${slot.hour}`}
                  className="flex items-center justify-between gap-2 rounded-lg border bg-muted/15 px-3 py-2.5 text-xs"
                >
                  <div>
                    <p className="font-semibold text-foreground">
                      {WEEKDAY_NAMES_PT[slot.weekday] ?? t("Dia")} ·{" "}
                      {String(slot.hour).padStart(2, "0")}:00 UTC
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      {slot.sampleCount}{" "}
                      {slot.sampleCount === 1 ? t("postagem na faixa") : t("postagens na faixa")}
                    </p>
                  </div>
                  <Badge variant="outline" className="tabular-nums text-xs">
                    {t("Índice")} {slot.avgEngagement.toFixed(1).replace(".", ",")}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Relatórios salvos + Link compartilhável + Exportação CSV e PDF */}
      <section className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <LinkIcon size={18} aria-hidden />
              <span>{t("Relatórios compartilháveis e exportação CSV / PDF")}</span>
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t(
                "Congele o recorte atual em um relatório auditável com link externo sem login e exportação direta em planilha CSV ou documento PDF.",
              )}
            </p>
          </div>
        </div>

        <form
          onSubmit={handleCreateReport}
          className="mt-4 grid grid-cols-1 gap-3 rounded-xl border bg-muted/20 p-4 sm:grid-cols-12 sm:items-end"
        >
          <div className="space-y-1.5 sm:col-span-6">
            <Label htmlFor="share-report-title" className="text-xs">
              {t("Título do relatório")}
            </Label>
            <Input
              id="share-report-title"
              value={reportTitle}
              onChange={(e) => setReportTitle(e.target.value)}
              maxLength={160}
              required
              className="h-9 text-xs"
            />
          </div>

          <div className="space-y-1.5 sm:col-span-3">
            <Label htmlFor="share-report-days" className="text-xs">
              {t("Validade do link público")}
            </Label>
            <select
              id="share-report-days"
              value={reportExpiresDays}
              onChange={(e) => setReportExpiresDays(Number(e.target.value))}
              className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value={7}>{t("7 dias")}</option>
              <option value={14}>{t("14 dias")}</option>
              <option value={30}>{t("30 dias")}</option>
              <option value={60}>{t("60 dias")}</option>
              <option value={90}>{t("90 dias")}</option>
            </select>
          </div>

          <div className="sm:col-span-3">
            <Button type="submit" size="sm" className="h-9 w-full" disabled={isPending}>
              <LinkIcon size={15} aria-hidden />
              <span>{t("Gerar relatório")}</span>
            </Button>
          </div>
        </form>

        {createdShareLink ? (
          <div className="mt-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5">
            <p className="text-xs font-semibold text-foreground">
              {t("Link público compartilhável gerado (copie agora):")}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground">
                {createdShareLink.publicUrl}
              </code>
              <Button
                type="button"
                size="sm"
                onClick={() => copyUrl(createdShareLink.publicUrl, createdShareLink.reportId)}
              >
                {copiedKey === createdShareLink.reportId ? (
                  <>
                    <Check size={15} aria-hidden />
                    <span>{t("Copiado!")}</span>
                  </>
                ) : (
                  <>
                    <Copy size={15} aria-hidden />
                    <span>{t("Copiar link")}</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="mt-4 space-y-2.5">
          {performance.reports.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("Nenhum relatório salvo ainda. Gere o primeiro relatório acima para exportar CSV ou PDF.")}
            </p>
          ) : (
            performance.reports.map((rep) => {
              const isRevoked = Boolean(rep.shareRevokedAt);
              const isExpired =
                rep.shareExpiresAt !== null &&
                new Date(rep.shareExpiresAt).getTime() <= referenceNowMs;
              const shareActive = !isRevoked && !isExpired && Boolean(rep.shareTokenHint);

              return (
                <div
                  key={rep.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-3 text-xs"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-foreground">{rep.title}</span>
                      <Badge variant={shareActive ? "secondary" : "outline"} className="text-[11px]">
                        {isRevoked
                          ? t("Link revogado")
                          : isExpired
                            ? t("Link expirado")
                            : shareActive
                              ? t("Link ativo ({hint})").replace(
                                  "{hint}",
                                  rep.shareTokenHint ?? "",
                                )
                              : t("Uso interno")}
                      </Badge>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {t("Período:")} {formatMarketingDateOnly(rep.periodStart, localeTag, tz)} —{" "}
                      {formatMarketingDateOnly(rep.periodEnd, localeTag, tz)} · {t("Criado em")}{" "}
                      {formatMarketingDateTime(rep.createdAt, localeTag, tz)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button asChild size="sm" variant="outline" className="h-8 text-xs">
                      <a
                        href={`/api/v1/marketing/reports/${rep.id}/export?format=csv`}
                        download
                      >
                        <DownloadSimple size={14} aria-hidden />
                        <span>{t("Exportar CSV")}</span>
                      </a>
                    </Button>
                    <Button asChild size="sm" variant="outline" className="h-8 text-xs">
                      <a
                        href={`/api/v1/marketing/reports/${rep.id}/export?format=pdf`}
                        download
                      >
                        <DownloadSimple size={14} aria-hidden />
                        <span>{t("Exportar PDF")}</span>
                      </a>
                    </Button>
                    {shareActive ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleRevokeReport(rep.id)}
                        className="h-8 text-xs text-destructive hover:text-destructive"
                      >
                        {t("Revogar link")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Agendamento recorrente semanal / mensal */}
      <section className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <CalendarCheck size={18} aria-hidden />
              <span>{t("Relatórios recorrentes (semanal ou mensal)")}</span>
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t(
                "Configure disparos automáticos para a equipe ou clientes no fuso horário da operação.",
              )}
            </p>
          </div>
          {editingScheduleId ? (
            <Button type="button" size="sm" variant="ghost" onClick={resetScheduleForm}>
              {t("Cancelar edição")}
            </Button>
          ) : null}
        </div>

        <form onSubmit={handleSaveSchedule} className="mt-4 space-y-3 rounded-xl border bg-muted/20 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="space-y-1.5 sm:col-span-5">
              <Label htmlFor="sched-title" className="text-xs">
                {t("Identificação da recorrência")}
              </Label>
              <Input
                id="sched-title"
                value={schedTitle}
                onChange={(e) => setSchedTitle(e.target.value)}
                maxLength={160}
                required
                className="h-9 text-xs"
              />
            </div>

            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor="sched-cadence" className="text-xs">
                {t("Periodicidade")}
              </Label>
              <select
                id="sched-cadence"
                value={schedCadence}
                onChange={(e) => setSchedCadence(e.target.value as "weekly" | "monthly")}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="weekly">{t("Semanal")}</option>
                <option value="monthly">{t("Mensal")}</option>
              </select>
            </div>

            <div className="space-y-1.5 sm:col-span-4">
              {schedCadence === "weekly" ? (
                <>
                  <Label htmlFor="sched-dow" className="text-xs">
                    {t("Dia da semana")}
                  </Label>
                  <select
                    id="sched-dow"
                    value={schedDayOfWeek}
                    onChange={(e) => setSchedDayOfWeek(Number(e.target.value))}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {WEEKDAY_NAMES_PT.map((label, idx) => (
                      <option key={label} value={idx}>
                        {label}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <>
                  <Label htmlFor="sched-dom" className="text-xs">
                    {t("Dia do mês (1 a 28)")}
                  </Label>
                  <Input
                    id="sched-dom"
                    type="number"
                    min={1}
                    max={28}
                    value={schedDayOfMonth}
                    onChange={(e) => setSchedDayOfMonth(Number(e.target.value))}
                    className="h-9 text-xs"
                  />
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
            <div className="space-y-1.5 sm:col-span-4">
              <Label htmlFor="sched-tz" className="text-xs">
                {t("Fuso horário IANA")}
              </Label>
              <Input
                id="sched-tz"
                value={schedTimezone}
                onChange={(e) => setSchedTimezone(e.target.value)}
                placeholder="America/Sao_Paulo"
                required
                className="h-9 text-xs"
              />
            </div>

            <div className="space-y-1.5 sm:col-span-5">
              <Label htmlFor="sched-emails" className="text-xs">
                {t("E-mails destinatários (separados por vírgula)")}
              </Label>
              <Input
                id="sched-emails"
                value={schedEmailsRaw}
                onChange={(e) => setSchedEmailsRaw(e.target.value)}
                placeholder="gestao@empresa.com.br, diretoria@empresa.com.br"
                required
                className="h-9 text-xs"
              />
            </div>

            <div className="sm:col-span-3">
              <Button type="submit" size="sm" className="h-9 w-full" disabled={isPending}>
                <EnvelopeSimple size={15} aria-hidden />
                <span>
                  {editingScheduleId ? t("Atualizar recorrência") : t("Salvar recorrência")}
                </span>
              </Button>
            </div>
          </div>
        </form>

        <div className="mt-4 space-y-2">
          {performance.schedules.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("Nenhum relatório automático programado no momento.")}
            </p>
          ) : (
            performance.schedules.map((sched) => (
              <div
                key={sched.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">{sched.title}</span>
                    <Badge variant={sched.enabled ? "secondary" : "outline"} className="text-[11px]">
                      {sched.enabled ? t("Ativo") : t("Pausado")}
                    </Badge>
                    <span className="text-muted-foreground">
                      {sched.cadence === "weekly"
                        ? `${t("Semanal")} · ${WEEKDAY_NAMES_PT[sched.dayOfWeek ?? 1] ?? ""}`
                        : `${t("Mensal")} · ${t("Dia")} ${sched.dayOfMonth ?? 1}`}{" "}
                      ({sched.timezone})
                    </span>
                  </div>
                  <p className="break-all text-[11px] text-muted-foreground">
                    {t("Destinatários:")} {sched.recipientEmails.join(", ") || "—"}
                    {sched.lastGeneratedAt
                      ? ` · ${t("Último envio:")} ${formatMarketingDateTime(sched.lastGeneratedAt, localeTag, sched.timezone)}`
                      : ""}
                  </p>
                  {sched.lastError ? <p className="mt-2 text-xs text-destructive" role="alert">{sched.lastError}</p> : null}
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => loadScheduleForEdit(sched)}
                    className="h-8 text-xs"
                  >
                    <PencilSimple size={13} aria-hidden />
                    <span>{t("Editar")}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() => handleToggleScheduleEnabled(sched)}
                    className="h-8 text-xs"
                  >
                    {sched.enabled ? t("Pausar") : t("Ativar")}
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
