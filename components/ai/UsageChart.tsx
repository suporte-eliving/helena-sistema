"use client";

import { useId } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  CHART_AXIS_TICK,
  CHART_COLORS,
  CHART_CURSOR_LINE,
  CHART_GRID_PROPS,
  CHART_SERIES_PALETTE,
  ChartCard,
  ChartTooltip,
  type ChartTooltipItem,
} from "@/components/charts";
import { Badge } from "@/components/ui/badge";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { UsagePayload } from "@/lib/ai/usage/aggregate";
import { formatCentsUSD } from "@/lib/money";

interface Props {
  payload: UsagePayload;
}

function formatDateTick(s: string, idioma: string): string {
  const d = new Date(`${s}T00:00:00Z`);
  return d.toLocaleDateString(idioma, {
    day: "2-digit",
    month: "2-digit",
    timeZone: "UTC",
  });
}

function formatNumber(n: number): string {
  return n.toLocaleString("pt-BR");
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(n);
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`;
}

function EmptyChart() {
  const t = useT();
  return (
    <div className="flex h-[200px] items-center justify-center rounded-md border border-dashed border-border/70 bg-surface-elevated/30 text-sm text-text-muted">
      {t("Sem dados no período")}
    </div>
  );
}

export function UsageChart({ payload }: Props) {
  const uid = useId().replace(/:/g, "");
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const { series, totals } = payload;

  // Pre-build merged latency dataset for the dual-line chart.
  const latencyData = series.p50_latency_ms.map((p, i) => ({
    day: p.day,
    p50: p.value,
    p95: series.p95_latency_ms[i]?.value ?? 0,
  }));

  const handoffData = series.handoff_rate.map((p) => ({
    day: p.day,
    pct: Number((p.value * 100).toFixed(2)),
  }));

  const hasCost = series.cost_cents.some((p) => p.value > 0);
  const hasTokens = series.total_tokens.some((p) => p.value > 0);
  const hasLatency = latencyData.some((p) => p.p50 > 0 || p.p95 > 0);
  const hasHandoff = handoffData.some((p) => p.pct > 0);

  const peakCostCents = series.cost_cents.reduce((m, p) => Math.max(m, p.value), 0);
  const peakTokens = series.total_tokens.reduce((m, p) => Math.max(m, p.value), 0);
  const peakHandoff = handoffData.reduce((m, p) => Math.max(m, p.pct), 0);

  const costGradId = `ai-cost-${uid}`;
  const tokensGradId = `ai-tokens-${uid}`;
  const handoffGradId = `ai-handoff-${uid}`;

  const tokenSeriesColor = CHART_SERIES_PALETTE[3];

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <ChartCard
        title={t("Quanto gastou por dia (US$)")}
        action={
          hasCost ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="success" className="tabular-nums">
                {t("Total")}: {formatCentsUSD(totals.cost_cents)}
              </Badge>
              <Badge variant="neutral" className="tabular-nums">
                {t("Pico")}: {formatCentsUSD(peakCostCents)}
              </Badge>
            </div>
          ) : null
        }
      >
        {!hasCost ? (
          <EmptyChart />
        ) : (
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart
              data={series.cost_cents}
              margin={{ top: 6, right: 8, bottom: 0, left: 0 }}
            >
              <defs>
                <linearGradient id={costGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS.success} stopOpacity={0.22} />
                  <stop offset="95%" stopColor={CHART_COLORS.success} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid {...CHART_GRID_PROPS} />
              <XAxis
                dataKey="day"
                tickFormatter={(v) => formatDateTick(String(v), tagDoIdioma)}
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v: number) => formatCentsUSD(v)}
                width={70}
              />
              <Tooltip
                cursor={CHART_CURSOR_LINE}
                content={({ active, payload: items, label }) => (
                  <ChartTooltip
                    active={active}
                    payload={items as ReadonlyArray<ChartTooltipItem> | undefined}
                    label={label}
                    labelFormatter={(l) => formatDateTick(String(l), tagDoIdioma)}
                    valueFormatter={(val) => formatCentsUSD(val)}
                  />
                )}
              />
              <Area
                type="monotone"
                dataKey="value"
                name={t("Custo")}
                stroke={CHART_COLORS.success}
                strokeWidth={2}
                fill={`url(#${costGradId})`}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </ChartCard>

      <ChartCard
        title={t("Volume de texto processado por dia")}
        action={
          hasTokens ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="neutral" className="tabular-nums">
                {t("Total")}: {formatTokens(totals.total_tokens)}
              </Badge>
              <Badge variant="neutral" className="tabular-nums">
                {t("Pico")}: {formatTokens(peakTokens)}
              </Badge>
            </div>
          ) : null
        }
      >
        {!hasTokens ? (
          <EmptyChart />
        ) : (
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart
              data={series.total_tokens}
              margin={{ top: 6, right: 8, bottom: 0, left: 0 }}
            >
              <defs>
                <linearGradient id={tokensGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={tokenSeriesColor} stopOpacity={0.22} />
                  <stop offset="95%" stopColor={tokenSeriesColor} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid {...CHART_GRID_PROPS} />
              <XAxis
                dataKey="day"
                tickFormatter={(v) => formatDateTick(String(v), tagDoIdioma)}
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                tickFormatter={formatTokens}
                width={50}
              />
              <Tooltip
                cursor={CHART_CURSOR_LINE}
                content={({ active, payload: items, label }) => (
                  <ChartTooltip
                    active={active}
                    payload={items as ReadonlyArray<ChartTooltipItem> | undefined}
                    label={label}
                    labelFormatter={(l) => formatDateTick(String(l), tagDoIdioma)}
                    valueFormatter={(val) => formatNumber(val)}
                  />
                )}
              />
              <Area
                type="monotone"
                dataKey="value"
                name={t("Tokens")}
                stroke={tokenSeriesColor}
                strokeWidth={2}
                fill={`url(#${tokensGradId})`}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </ChartCard>

      <ChartCard
        title={t("Tempo de uma chamada à IA por dia (segundos)")}
        action={
          hasLatency ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="info" className="tabular-nums">
                p50: {formatSeconds(totals.p50_latency_ms)}
              </Badge>
              <Badge variant="error" className="tabular-nums">
                p95: {formatSeconds(totals.p95_latency_ms)}
              </Badge>
            </div>
          ) : null
        }
      >
        {!hasLatency ? (
          <EmptyChart />
        ) : (
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={latencyData} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid {...CHART_GRID_PROPS} />
              <XAxis
                dataKey="day"
                tickFormatter={(v) => formatDateTick(String(v), tagDoIdioma)}
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                // O eixo TAMBÉM em segundos. Traduzir só o título e o tooltip
                // deixaria a régua contradizendo o rótulo — o gráfico diria
                // "segundos" e mostraria 24.000 na lateral.
                tickFormatter={(v: number) =>
                  (v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 0 })
                }
                width={40}
              />
              <Tooltip
                cursor={CHART_CURSOR_LINE}
                content={({ active, payload: items, label }) => (
                  <ChartTooltip
                    active={active}
                    payload={items as ReadonlyArray<ChartTooltipItem> | undefined}
                    label={label}
                    labelFormatter={(l) => formatDateTick(String(l), tagDoIdioma)}
                    // Segundos, não milissegundos: 17.621 ms não diz nada a quem
                    // atende; 17,6 s diz.
                    valueFormatter={(val) => formatSeconds(val)}
                  />
                )}
              />
              <Legend
                iconType="circle"
                iconSize={8}
                wrapperStyle={{
                  fontSize: 12,
                  paddingTop: 8,
                  color: CHART_COLORS.textMuted,
                }}
              />
              <Line
                type="monotone"
                dataKey="p50"
                name={t("a maioria responde em")}
                stroke={CHART_COLORS.info}
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
              />
              <Line
                type="monotone"
                dataKey="p95"
                name={t("pior caso comum")}
                stroke={CHART_COLORS.error}
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
              />
            </LineChart>
          </ResponsiveContainer>
        )}
      </ChartCard>

      <ChartCard
        title={t("Quanto foi para uma pessoa (%)")}
        action={
          hasHandoff ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="warning" className="tabular-nums">
                {t("Média")}: {(totals.handoff_rate * 100).toFixed(1)}%
              </Badge>
              <Badge variant="neutral" className="tabular-nums">
                {t("Pico")}: {peakHandoff.toFixed(1)}%
              </Badge>
            </div>
          ) : null
        }
      >
        {!hasHandoff ? (
          <EmptyChart />
        ) : (
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart data={handoffData} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={handoffGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS.warning} stopOpacity={0.22} />
                  <stop offset="95%" stopColor={CHART_COLORS.warning} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid {...CHART_GRID_PROPS} />
              <XAxis
                dataKey="day"
                tickFormatter={(v) => formatDateTick(String(v), tagDoIdioma)}
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                tickFormatter={(v: number) => `${v.toFixed(0)}%`}
                width={45}
              />
              <Tooltip
                cursor={CHART_CURSOR_LINE}
                content={({ active, payload: items, label }) => (
                  <ChartTooltip
                    active={active}
                    payload={items as ReadonlyArray<ChartTooltipItem> | undefined}
                    label={label}
                    labelFormatter={(l) => formatDateTick(String(l), tagDoIdioma)}
                    valueFormatter={(val) => `${val.toFixed(2)}%`}
                  />
                )}
              />
              <Area
                type="monotone"
                dataKey="pct"
                name={t("Handoff")}
                stroke={CHART_COLORS.warning}
                strokeWidth={2}
                fill={`url(#${handoffGradId})`}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </ChartCard>
    </div>
  );
}
