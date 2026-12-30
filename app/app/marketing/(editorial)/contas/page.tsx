import type { Metadata } from "next";

import { MarketingAccountsView } from "@/components/marketing/MarketingAccountsView";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadAccountsWorkspaceData } from "@/app/app/marketing/_lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Contas e integrações" };

export default async function MarketingAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ marca?: string; consolidado?: string }>;
}) {
  const params = await searchParams;
  const { ctx, db } = await loadMarketingWorkspaceContext(params);
  const data = await loadAccountsWorkspaceData(db, ctx);

  return <MarketingAccountsView ctx={ctx} data={data} />;
}
