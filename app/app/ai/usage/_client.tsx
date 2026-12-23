"use client";

import { useSearchParams } from "next/navigation";

import { KpiMetricCard } from "@/components/charts";
import { UsageChart } from "@/components/ai/UsageChart";
import { UsageFilters, type UsageFiltersAgent } from "@/components/ai/UsageFilters";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAiUsage, type AiUsageFilters } from "@/hooks/ai/useAiUsage";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { UsagePayload } from "@/lib/ai/usage/aggregate";
import { formatCentsUSD } from "@/lib/money";
import {
  ArrowsClockwise,
  ChartLineUp,
  Clock,
  DownloadSimple,
  Funnel,
  Receipt,
  Robot,
  Sparkle,
  Users,
} from "@/lib/ui/icons";

interface Props {
  agents: UsageFiltersAgent[];
  initial: {
    agent_id?: string;
    invocation_kind?: string;
    from?: string;
    to?: string;
  };
}

/** Custo por turno costuma ficar abaixo de um centavo: duas casas mostrariam US$ 0,00. */
function formatCentsUSDFino(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 4,
  });
}

function formatUtcDay(isoDay: string, idioma: string): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDay;
  return date.toLocaleDateString(idioma, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "UTC",
  });
}

function exportUsageCsv(payload: UsagePayload): void {
  const headers = [
    "dia",
    "custo_usd",
    "tokens",
    "p50_ms",
    "p95_ms",
    "handoff_pct",
  ];
  const rows = payload.series.cost_cents.map((point, index) => [
    point.day,
    (point.value / 100).toFixed(2),
    payload.series.total_tokens[index]?.value ?? 0,
    payload.series.p50_latency_ms[index]?.value ?? 0,
    payload.series.p95_latency_ms[index]?.value ?? 0,
    ((payload.series.handoff_rate[index]?.value ?? 0) * 100).toFixed(2),
  ]);
  const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `uso-ia-${payload.range.from}-${payload.range.to}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function StatSkeletons() {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {Array.from({ length: 6 }).map((_, i) => (
        <div
          key={i}
          className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-4 shadow-xs"
        >
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-3 w-40" />
        </div>
      ))}
    </div>
  );
}

function ChartSkeletons() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {Array.from({ length: 4 }).map((_, i) => (
        <div
          key={i}
          className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4 shadow-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <Skeleton className="h-[200px] w-full rounded-md" />
        </div>
      ))}
    </div>
  );
}

export function UsageDashboardClient({ agents, initial }: Props) {
  const t = useT();
  const idioma = useTagDeIdioma();
  const searchParams = useSearchParams();

  const filters: AiUsageFilters = {
    agent_id: searchParams.get("agent_id") ?? undefined,
    invocation_kind: searchParams.get("invocation_kind") ?? undefined,
    from: searchParams.get("from") ?? undefined,
    to: searchParams.get("to") ?? undefined,
  };

  const activeFiltersCount = [
    filters.agent_id,
    filters.invocation_kind,
    filters.from,
    filters.to,
  ].filter(Boolean).length;

  const q = useAiUsage(filters);
  // As opções de "Tipo de uso" vêm da mesma consulta SEM o filtro de tipo: o
  // `by_kind` da consulta filtrada só tem o tipo escolhido, e a lista encolheria
  // para ele. Sem filtro de tipo a chave é a mesma e o react-query não repete a ida.
  const semTipo = useAiUsage({ ...filters, invocation_kind: undefined });
  const kinds = Object.keys(semTipo.data?.by_kind ?? {});

  const daysCount = q.data?.series.cost_cents.length ?? 0;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section
        aria-label={t("Filtros")}
        className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-text">
              <Funnel className="h-4 w-4 text-text-muted" aria-hidden="true" />
              {t("Filtros")}
            </span>
            {activeFiltersCount > 0 ? (
              <Badge variant="default" className="px-2 py-0 text-xs tabular-nums">
                {activeFiltersCount}
              </Badge>
            ) : null}
            {q.data?.range ? (
              <span className="inline-flex items-center rounded-full border border-border bg-surface-elevated px-2.5 py-0.5 text-xs font-medium text-text-muted tabular-nums">
                {formatUtcDay(q.data.range.from, idioma)} — {formatUtcDay(q.data.range.to, idioma)}
              </span>
            ) : null}
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={q.isLoading || !q.data}
            onClick={() => {
              if (q.data) exportUsageCsv(q.data);
            }}
            className="gap-1.5 text-xs"
          >
            <DownloadSimple className="h-3.5 w-3.5" aria-hidden />
            {t("Exportar CSV")}
          </Button>
        </div>

        <UsageFilters agents={agents} kinds={kinds} initial={initial} />
      </section>

      {q.isLoading || !q.data ? (
        <div className="flex flex-col gap-6" aria-busy="true">
          <StatSkeletons />
          <ChartSkeletons />
        </div>
      ) : (
        <>
          <section
            aria-label={t("Resumo do período")}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
          >
            <KpiMetricCard
              label={t("Custo no período")}
              // DÓLAR: esta tela mostrava o MESMO número em duas moedas — o card de
              // orçamento logo acima em US$ e este card em R$, dois centímetros abaixo.
              value={formatCentsUSD(q.data.totals.cost_cents)}
              tone="success"
              prominent
              icon={<Receipt className="h-4 w-4" aria-hidden="true" />}
              badge={
                <Badge variant="neutral" className="px-2 py-0 text-xs">
                  USD
                </Badge>
              }
              hint={`${q.data.totals.total_tokens.toLocaleString("pt-BR")} ${t("tokens no período")}`}
            />
            {/*
              Este card se chamava "Atendimentos com IA" e contava linhas de
              `llm_calls` — CHAMADAS ao modelo. Um turno do agente faz várias
              (ferramentas, classificadores), então o número inflava o volume de
              atendimento. Os turnos têm o card ao lado.
            */}
            <KpiMetricCard
              label={t("Chamadas de IA")}
              value={q.data.totals.invocations.toLocaleString("pt-BR")}
              tone="accent"
              prominent
              icon={<Sparkle className="h-4 w-4" aria-hidden="true" />}
              hint={t("cada resposta do agente pode fazer várias")}
            />
            {/*
              Turno = um job distinto com chamada `agent_turn` ou `followup_turn`
              (o follow-up, migration 9097) que deu certo, e
              o custo dele é o do job inteiro mesmo com filtro. `llm_calls.job_id`
              vira null quando a poda da fila apaga o job, então o turno antigo
              deixa de contar — o hint diz isso em vez de esconder.
            */}
            <KpiMetricCard
              label={t("Turnos do agente")}
              value={q.data.totals.agent_turns.toLocaleString("pt-BR")}
              tone="default"
              prominent
              icon={<Robot className="h-4 w-4" aria-hidden="true" />}
              hint={
                q.data.totals.avg_cost_per_turn_cents === null
                  ? t("sem turnos no período")
                  : `${t("custo médio por turno:")} ${formatCentsUSDFino(q.data.totals.avg_cost_per_turn_cents)} · ${t("conta só os turnos que a fila ainda guarda (padrão: 90 dias)")}`
              }
            />
            <KpiMetricCard
              label={t("Taxa de cache")}
              value={`${(q.data.totals.cache_hit_rate * 100).toLocaleString("pt-BR", {
                maximumFractionDigits: 1,
              })}%`}
              tone={q.data.totals.cache_hit_rate >= 0.3 ? "success" : "info"}
              prominent
              icon={<ArrowsClockwise className="h-4 w-4" aria-hidden="true" />}
              hint={t("do texto enviado à IA veio do cache, que custa bem menos")}
            />
            <KpiMetricCard
              label={t("Passaram para uma pessoa")}
              value={`${(q.data.totals.handoff_rate * 100).toFixed(2)}%`}
              tone={q.data.totals.handoff_rate > 0 ? "warning" : "default"}
              prominent
              icon={<Users className="h-4 w-4" aria-hidden="true" />}
              hint={t("quanto mais alto, mais a IA precisou de ajuda")}
            />
            {/*
              "p95" quer dizer: em 95 das 100 chamadas o tempo foi ATÉ isso. É a
              medida honesta (a média esconde os casos ruins), mas o rótulo não
              pode ser a sigla. E é o tempo de UMA chamada ao modelo — um turno
              do agente encadeia várias, então isto não é o tempo que o cliente
              esperou pela resposta. O rótulo antigo, "Tempo de resposta",
              prometia o segundo e media o primeiro.
            */}
            <KpiMetricCard
              label={t("Tempo de uma chamada à IA")}
              value={`${(q.data.totals.p95_latency_ms / 1000).toLocaleString("pt-BR", {
                maximumFractionDigits: 1,
              })} s`}
              tone={q.data.totals.p95_latency_ms >= 10_000 ? "error" : "info"}
              prominent
              icon={<Clock className="h-4 w-4" aria-hidden="true" />}
              hint={`${t("a maioria responde em")} ${(
                q.data.totals.p50_latency_ms / 1000
              ).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s; ${t("este é o pior caso comum")}`}
            />
          </section>

          <section className="flex flex-col gap-4" aria-label={t("Evolução diária")}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
              <div className="flex items-center gap-2">
                <ChartLineUp className="h-4 w-4 text-text-muted" aria-hidden />
                <h2 className="text-sm font-semibold tracking-tight text-text">
                  {t("Evolução diária")}
                </h2>
              </div>
              {daysCount > 0 ? (
                <span className="inline-flex items-center rounded-full border border-border bg-surface-elevated px-2.5 py-0.5 text-xs font-medium text-text-muted tabular-nums">
                  {daysCount.toLocaleString("pt-BR")} {daysCount === 1 ? t("dia") : t("dias")}
                </span>
              ) : null}
            </div>

            <UsageChart payload={q.data} />
          </section>
        </>
      )}
    </div>
  );
}
