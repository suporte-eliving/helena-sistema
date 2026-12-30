import type { Metadata } from "next";

import { MarketingCampaignsView } from "@/components/marketing/MarketingCampaignsView";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadCampaignsData } from "@/app/app/marketing/_lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Campanhas e planejamento" };

export default async function MarketingCampaignsPage({
  searchParams,
}: {
  searchParams: Promise<{ marca?: string; consolidado?: string }>;
}) {
  const params = await searchParams;
  const { ctx, db, effectiveOrgIds } = await loadMarketingWorkspaceContext(params);
  const { campaigns } = await loadCampaignsData(db, ctx, effectiveOrgIds);

  return <MarketingCampaignsView ctx={ctx} campaigns={campaigns} />;
}
