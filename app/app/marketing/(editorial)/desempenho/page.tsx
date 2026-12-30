import type { Metadata } from "next";

import { loadMetricsSyncDiagnostics } from "@/lib/channels/marketing/metrics-diagnostics";

import { MarketingPerformanceView } from "@/components/marketing/MarketingPerformanceView";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadPerformanceData } from "@/app/app/marketing/_lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Desempenho e RelatÃ³rios" };

export default async function MarketingPerformancePage({
  searchParams,
}: {
  searchParams: Promise<{ marca?: string; consolidado?: string; dias?: string }>;
}) {
  const params = await searchParams;
  const rawDays = Number(params.dias);
  const periodDays = rawDays === 7 || rawDays === 90 ? rawDays : 30;

  const { ctx, db, effectiveOrgIds } = await loadMarketingWorkspaceContext(params);
  const [performance, diagnostics] = await Promise.all([
    loadPerformanceData(db, ctx, effectiveOrgIds, periodDays),
    loadMetricsSyncDiagnostics(db, effectiveOrgIds, ctx.selectedBrandId)
      .then((items) => ({ items, unavailable: false }))
      .catch(() => ({ items: [], unavailable: true })),
  ]);
  const renderedAtIso = new Date().toISOString();

  return (
    <MarketingPerformanceView
      metricsDiagnostics={diagnostics.items}
      metricsDiagnosticsUnavailable={diagnostics.unavailable}
      ctx={ctx}
      performance={performance}
      renderedAtIso={renderedAtIso}
    />
  );
}
