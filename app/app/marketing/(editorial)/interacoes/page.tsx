import type { Metadata } from "next";

import { MarketingInteractionsView } from "@/components/marketing/MarketingInteractionsView";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadInteractionsData } from "@/app/app/marketing/_lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Interações sociais" };

export default async function MarketingInteractionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    marca?: string;
    consolidado?: string;
    tipo?: string;
    rede?: string;
    status?: string;
  }>;
}) {
  const params = await searchParams;
  const { ctx, db, effectiveOrgIds } = await loadMarketingWorkspaceContext(params);
  const data = await loadInteractionsData(db, ctx, effectiveOrgIds);

  return (
    <MarketingInteractionsView
      ctx={ctx}
      initialData={data}
      initialFilters={{
        tipo: params.tipo ?? "all",
        rede: params.rede ?? "all",
        status: params.status ?? "all",
      }}
    />
  );
}
