"use client";

import { useId } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { UsageSeries } from "@/app/api/v1/admin/usage/route";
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
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { formatCentsUSD } from "@/lib/money";

interface UsageChartsProps {
  series: UsageSeries;
}

function formatDateTick(date: string, idioma: string): string {
  const d = new Date(date + "T00:00:00");
  return d.toLocaleDateString(idioma, { day: "2-digit", month: "2-digit" });
}

// DÓLAR: o número é `llm_calls.cost_cents`, e `pricing.ts` cota o provedor em USD.
const formatCurrency = formatCentsUSD;

function formatNumber(n: number): string {
  return n.toLocaleString("pt-BR");
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(0)}k`;
  return String(n);
}

function EmptyChart() {
  const t = useT();
  return (
    <div className="flex h-[200px] items-center justify-center rounded-md border border-dashed border-border/70 bg-surface-elevated/30 text-sm text-text-muted">
      {t("Sem dados no período")}
    </div>
  );
}

export function UsageCharts({ series }: UsageChartsProps) {
  const uid = useId().replace(/:/g, "");
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();

  const hasMessages = series.messages.some((p) => p.count > 0);
  const hasCost = series.ai_cost.some((p) => p.cents > 0);
  const hasTokens = series.ai_tokens.some((p) => p.tokens > 0);

  const totalMessages = series.messages.reduce((sum, p) => sum + p.count, 0);
  const peakMessages = series.messages.reduce((max, p) => Math.max(max, p.count), 0);

  const totalCostCents = series.ai_cost.reduce((sum, p) => sum + p.cents, 0);
  const peakCostCents = series.ai_cost.reduce((max, p) => Math.max(max, p.cents), 0);

  const totalTokens = series.ai_tokens.reduce((sum, p) => sum + p.tokens, 0);
  const peakTokens = series.ai_tokens.reduce((max, p) => Math.max(max, p.tokens), 0);

  const msgGradId = `admin-msg-${uid}`;
  const costGradId = `admin-cost-${uid}`;
  const tokensGradId = `admin-tokens-${uid}`;

  const tokenSeriesColor = CHART_SERIES_PALETTE[3];

  return (
    <div className="grid gap-4 md:grid-cols-2">
      {/* Messages per day */}
      <ChartCard
        title={t("Mensagens / dia")}
        action={
          hasMessages ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
              <span className="font-medium text-foreground">
                {t("Total")}: {formatNumber(totalMessages)}
              </span>
              <span className="text-muted-foreground">
                {t("Pico")}: {formatNumber(peakMessages)}
              </span>
            </div>
          ) : null
        }
      >
        {!hasMessages ? (
          <EmptyChart />
        ) : (
          <div className="min-w-0 w-full">
            <ResponsiveContainer width="100%" height={200} minWidth={0}>
            <AreaChart data={series.messages} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={msgGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS.accent} stopOpacity={0.22} />
                  <stop offset="95%" stopColor={CHART_COLORS.accent} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid {...CHART_GRID_PROPS} />
              <XAxis
                dataKey="date"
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
                tickFormatter={formatNumber}
                width={48}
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
                dataKey="count"
                name={t("Mensagens")}
                stroke={CHART_COLORS.accent}
                strokeWidth={2}
                fill={`url(#${msgGradId})`}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
              />
            </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </ChartCard>

      {/* AI Cost per day */}
      <ChartCard
        title={t("Custo AI / dia (US$)")}
        action={
          hasCost ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
              <span className="font-medium text-success-fg">
                {t("Total")}: {formatCurrency(totalCostCents)}
              </span>
              <span className="text-muted-foreground">
                {t("Pico")}: {formatCurrency(peakCostCents)}
              </span>
            </div>
          ) : null
        }
      >
        {!hasCost ? (
          <EmptyChart />
        ) : (
          <div className="min-w-0 w-full">
            <ResponsiveContainer width="100%" height={200} minWidth={0}>
            <AreaChart data={series.ai_cost} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={costGradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS.success} stopOpacity={0.22} />
                  <stop offset="95%" stopColor={CHART_COLORS.success} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid {...CHART_GRID_PROPS} />
              <XAxis
                dataKey="date"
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
                tickFormatter={(v: number) => formatCurrency(v)}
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
                    valueFormatter={(val) => formatCurrency(val)}
                  />
                )}
              />
              <Area
                type="monotone"
                dataKey="cents"
                name={t("Custo")}
                stroke={CHART_COLORS.success}
                strokeWidth={2}
                fill={`url(#${costGradId})`}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
              />
            </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </ChartCard>

      {/* AI Tokens per day — full width */}
      <div className="md:col-span-2">
        <ChartCard
          title={t("AI Tokens / dia")}
          action={
            hasTokens ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums">
                <span className="font-medium text-foreground">
                  {t("Total")}: {formatTokens(totalTokens)}
                </span>
                <span className="text-muted-foreground">
                  {t("Pico")}: {formatTokens(peakTokens)}
                </span>
              </div>
            ) : null
          }
        >
          {!hasTokens ? (
            <EmptyChart />
          ) : (
            <div className="min-w-0 w-full">
              <ResponsiveContainer width="100%" height={200} minWidth={0}>
              <AreaChart data={series.ai_tokens} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id={tokensGradId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={tokenSeriesColor} stopOpacity={0.22} />
                    <stop offset="95%" stopColor={tokenSeriesColor} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid {...CHART_GRID_PROPS} />
                <XAxis
                  dataKey="date"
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
                  dataKey="tokens"
                  name={t("Tokens")}
                  stroke={tokenSeriesColor}
                  strokeWidth={2}
                  fill={`url(#${tokensGradId})`}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: CHART_COLORS.surface }}
                />
              </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartCard>
      </div>
    </div>
  );
}
