import { Suspense } from "react";

import { MarketingAreaHeader } from "@/components/marketing/MarketingAreaHeader";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";

export const dynamic = "force-dynamic";

export default async function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { ctx } = await loadMarketingWorkspaceContext();

  return (
    <div className="-m-4 flex min-h-[calc(100%+2rem)] min-w-0 flex-col bg-background text-foreground sm:-m-6 sm:min-h-[calc(100%+3rem)]">
      <Suspense fallback={null}>
        <MarketingAreaHeader
          activeOrg={ctx.activeOrg}
          eligibleOrgs={ctx.eligibleOrgs}
          brands={ctx.brands}
          initialHealth={ctx.operationalHealth}
        />
      </Suspense>
      <div className="min-w-0 flex-1 p-4 sm:p-6">{children}</div>
    </div>
  );
}
