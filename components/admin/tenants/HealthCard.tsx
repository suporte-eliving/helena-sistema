"use client";

import type { ReactNode } from "react";
import type { HealthStatus } from "@/app/api/v1/admin/tenants/[id]/health/route";
import { useT } from "@/hooks/i18n/useT";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface HealthCardDetail {
  label: string;
  value: ReactNode;
}

export interface HealthCardProps {
  title: string;
  status: HealthStatus;
  icon: ReactNode;
  primaryValue: ReactNode;
  details?: HealthCardDetail[];
  lastUpdated?: string;
}

// ---------------------------------------------------------------------------
// Status palette
// ---------------------------------------------------------------------------

const STATUS_BORDER: Record<HealthStatus, string> = {
  ok: "border-success/50",
  warning: "border-warning/60",
  critical: "border-error/60",
};

const STATUS_BADGE_BG: Record<HealthStatus, string> = {
  ok: "bg-success-bg text-success-fg",
  warning: "bg-warning-bg text-warning-fg",
  critical: "bg-error-bg text-error-fg",
};

const STATUS_LABEL: Record<HealthStatus, string> = {
  ok: "OK",
  warning: "Atenção",
  critical: "Crítico",
};

const STATUS_DOT: Record<HealthStatus, string> = {
  ok: "bg-success",
  warning: "bg-warning",
  critical: "bg-error",
};

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function HealthCard({
  title,
  status,
  icon,
  primaryValue,
  details,
  lastUpdated,
}: HealthCardProps) {
  const t = useT();
  const isCritical = status === "critical";

  return (
    <div
      className={[
        "flex flex-col gap-4 rounded-xl border bg-card p-5 transition-colors duration-fast ease-out",
        STATUS_BORDER[status],
      ].join(" ")}
    >
      {/* Header row */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-muted-foreground">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center" aria-hidden>
            {icon}
          </span>
          <span className="text-sm font-medium leading-none text-foreground">
            {title}
          </span>
        </div>

        {/* Status badge + indicator */}
        <div className="flex items-center gap-1.5">
          {isCritical && (
            <span className="relative flex h-2 w-2" aria-hidden>
              <span
                className={[
                  "absolute inline-flex h-full w-full rounded-full opacity-75 motion-safe:animate-ping",
                  STATUS_DOT[status],
                ].join(" ")}
              />
              <span
                className={[
                  "relative inline-flex h-2 w-2 rounded-full",
                  STATUS_DOT[status],
                ].join(" ")}
              />
            </span>
          )}
          <span
            className={[
              "rounded-full px-2.5 py-0.5 text-xs font-medium",
              STATUS_BADGE_BG[status],
            ].join(" ")}
          >
            {t(STATUS_LABEL[status])}
          </span>
        </div>
      </div>

      {/* Primary value */}
      <div className="text-2xl font-semibold leading-none tracking-tight tabular-nums">
        {primaryValue}
      </div>

      {/* Details */}
      {details && details.length > 0 && (
        <div className="space-y-1.5 border-t border-border/75 pt-3">
          {details.map((d) => (
            <div
              key={d.label}
              className="flex items-baseline justify-between gap-3 text-xs"
            >
              <span className="whitespace-nowrap text-muted-foreground">
                {d.label}
              </span>
              <span className="text-right font-medium tabular-nums">{d.value}</span>
            </div>
          ))}
        </div>
      )}

      {/* Last updated */}
      {lastUpdated && (
        <p className="mt-auto text-xs text-muted-foreground tabular-nums">
          {lastUpdated}
        </p>
      )}
    </div>
  );
}
