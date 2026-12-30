import type { Metadata } from "next";

import { MarketingOverviewView } from "@/components/marketing/MarketingOverviewView";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadOverviewData } from "@/app/app/marketing/_lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Visão geral de Marketing" };

export default async function MarketingOverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ marca?: string; consolidado?: string }>;
}) {
  const params = await searchParams;
  const { ctx, db, effectiveOrgIds } = await loadMarketingWorkspaceContext(params);
  const overview = await loadOverviewData(db, ctx, effectiveOrgIds);

  return <MarketingOverviewView ctx={ctx} overview={overview} />;
}
