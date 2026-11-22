"use client";

import * as React from "react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export type KpiTone = "default" | "accent" | "success" | "warning" | "error" | "info";

const TONE_VALUE_CLASS: Record<KpiTone, string> = {
  default: "text-text",
  accent: "text-accent",
  success: "text-[color:var(--color-success-fg)]",
  warning: "text-[color:var(--color-warning-fg)]",
  error: "text-[color:var(--color-error-fg)]",
  info: "text-[color:var(--color-info-fg)]",
};

const TONE_DOT_CLASS: Record<KpiTone, string> = {
  default: "bg-border-strong",
  accent: "bg-accent",
  success: "bg-[color:var(--color-success)]",
  warning: "bg-[color:var(--color-warning)]",
  error: "bg-[color:var(--color-error)]",
  info: "bg-[color:var(--color-info)]",
};

export interface KpiMetricCardProps {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  badge?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: KpiTone;
  prominent?: boolean;
  className?: string;
  "data-testid"?: string;
}

/**
 * Cartão executivo de KPI: hierarquia clara (rótulo contido, valor tabular
 * dominante e contexto discreto), alinhado aos tokens Sage/Greige do produto.
 */
export function KpiMetricCard({
  label,
  value,
  hint,
  badge,
  icon,
  tone = "default",
  prominent = false,
  className,
  "data-testid": testId,
}: KpiMetricCardProps) {
  return (
    <div
      data-testid={testId}
      className={cn(
        "group relative flex flex-col justify-between gap-2 rounded-lg border border-border bg-surface p-4 shadow-xs transition-[border-color,box-shadow] duration-150 hover:border-border-strong hover:shadow-sm",
        prominent && "bg-surface-elevated/60",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-xs font-medium text-text-muted">
          <span
            aria-hidden
            className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TONE_DOT_CLASS[tone])}
          />
          <span className="truncate">{label}</span>
        </span>
        {icon ? (
          <span className="shrink-0 text-text-muted/80" aria-hidden>
            {icon}
          </span>
        ) : badge ? (
          <span className="shrink-0">{badge}</span>
        ) : null}
      </div>

      <div className="flex items-baseline justify-between gap-2">
        <p
          className={cn(
            "tabular-nums tracking-tight",
            prominent ? "text-2xl font-semibold" : "text-xl font-semibold",
            TONE_VALUE_CLASS[tone],
          )}
        >
          {value}
        </p>
        {icon && badge ? <span className="shrink-0">{badge}</span> : null}
      </div>

      {hint ? (
        <p className="text-xs leading-snug text-text-muted tabular-nums">{hint}</p>
      ) : null}
    </div>
  );
}

export interface ChartCardProps {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  contentClassName?: string;
  children: React.ReactNode;
  "data-testid"?: string;
}

/**
 * Superfície padrão para gráficos e painéis analíticos. Usa o mesmo `Card`
 * (`rounded-lg`) do sistema para preservar hierarquia e contratos visuais.
 */
export function ChartCard({
  title,
  description,
  action,
  footer,
  className,
  contentClassName,
  children,
  "data-testid": testId,
}: ChartCardProps) {
  return (
    <Card className={cn("overflow-hidden", className)} data-testid={testId}>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-4">
        <div className="min-w-0 space-y-1">
          <CardTitle className="text-base">{title}</CardTitle>
          {description ? (
            <CardDescription className="text-xs">{description}</CardDescription>
          ) : null}
        </div>
        {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
      </CardHeader>
      <CardContent className={cn("flex flex-col gap-4", contentClassName)}>
        {children}
        {footer ? (
          <div className="border-t border-border/70 pt-3 text-xs text-text-muted">{footer}</div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export interface ChartTooltipItem {
  name?: string | number;
  value?: number | string | ReadonlyArray<number | string>;
  color?: string;
  dataKey?: string | number;
}

export interface ChartTooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<ChartTooltipItem>;
  label?: string | number;
  labelFormatter?: (label: string | number) => React.ReactNode;
  valueFormatter?: (value: number, name: string, dataKey: string) => string;
}

/**
 * Tooltip customizado para gráficos Recharts com superfícies nativas do tema
 * claro/escuro, alinhamento tabular e contraste garantido.
 */
export function ChartTooltip({
  active,
  payload,
  label,
  labelFormatter,
  valueFormatter,
}: ChartTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;

  const titulo =
    label !== undefined && label !== null
      ? labelFormatter
        ? labelFormatter(label)
        : String(label)
      : null;

  return (
    <div className="min-w-[152px] rounded-lg border border-border bg-surface/95 px-3 py-2 text-xs text-text shadow-md backdrop-blur-xs">
      {titulo ? (
        <p className="mb-1.5 border-b border-border/70 pb-1 font-medium text-text">{titulo}</p>
      ) : null}
      <ul className="flex flex-col gap-1">
        {payload.map((entry, idx) => {
          const nome = String(entry.name ?? entry.dataKey ?? "");
          const key = String(entry.dataKey ?? idx);
          const rawVal = Array.isArray(entry.value) ? entry.value[0] : entry.value;
          const numVal = typeof rawVal === "number" ? rawVal : Number(rawVal ?? 0);
          const valorTexto = valueFormatter
            ? valueFormatter(Number.isFinite(numVal) ? numVal : 0, nome, key)
            : Number.isFinite(numVal)
              ? numVal.toLocaleString("pt-BR")
              : String(rawVal ?? "—");

          return (
            <li key={`${key}-${idx}`} className="flex items-center justify-between gap-4">
              <span className="flex min-w-0 items-center gap-1.5 text-text-muted">
                <span
                  aria-hidden
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: entry.color ?? "var(--color-accent)" }}
                />
                <span className="truncate">{nome}</span>
              </span>
              <span className="shrink-0 font-semibold tabular-nums text-text">{valorTexto}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export interface HorizontalBarRowProps {
  label: React.ReactNode;
  valueLabel: React.ReactNode;
  percent: number;
  color?: string;
  secondaryLabel?: React.ReactNode;
  className?: string;
}

/**
 * Barra proporcional discreta para rankings e distribuições em cards densos.
 */
export function HorizontalBarRow({
  label,
  valueLabel,
  percent,
  color = "var(--color-accent)",
  secondaryLabel,
  className,
}: HorizontalBarRowProps) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="min-w-0 truncate font-medium text-text">{label}</span>
        <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
          <span className="font-medium text-text">{valueLabel}</span>
          {secondaryLabel ? (
            <span className="text-xs text-text-muted">{secondaryLabel}</span>
          ) : null}
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
        <div
          className="h-full rounded-full transition-[width] duration-300"
          style={{ width: `${clamped}%`, backgroundColor: color }}
        />
      </div>
    </div>
  );
}
