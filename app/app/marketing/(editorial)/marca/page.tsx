import type { Metadata } from "next";

import { MarketingBrandWorkspaceView } from "@/components/marketing/MarketingBrandWorkspaceView";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadBrandAndCostsData } from "@/app/app/marketing/_lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Marca, dossiê e custos" };

export default async function MarketingBrandPage({
  searchParams,
}: {
  searchParams: Promise<{ marca?: string; consolidado?: string }>;
}) {
  const params = await searchParams;
  const { ctx, db, effectiveOrgIds } = await loadMarketingWorkspaceContext(params);
  const data = await loadBrandAndCostsData(db, ctx, effectiveOrgIds);

  return <MarketingBrandWorkspaceView ctx={ctx} data={data} />;
}
