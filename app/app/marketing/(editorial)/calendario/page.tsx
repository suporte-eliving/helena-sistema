import type { Metadata } from "next";

import { MarketingCalendarView } from "@/components/marketing/MarketingCalendarView";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadCalendarData } from "@/app/app/marketing/_lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Calendário editorial" };

export default async function MarketingCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{
    marca?: string;
    consolidado?: string;
    modo?: string;
    mes?: string;
  }>;
}) {
  const params = await searchParams;
  const { ctx, db, effectiveOrgIds } = await loadMarketingWorkspaceContext(params);
  const calendarData = await loadCalendarData(db, ctx, effectiveOrgIds);

  const initialMode =
    params.modo === "semana" || params.modo === "lista" ? params.modo : "mes";

  return (
    <MarketingCalendarView
      key={[ctx.userId, ctx.activeOrg.id, ctx.consolidatedMode, ctx.selectedBrandId].join("|")}
      ctx={ctx}
      unavailable={calendarData.unavailable}
      posts={calendarData.posts}
      events={calendarData.events}
      campaigns={calendarData.campaigns}
      members={calendarData.members}
      authorizedDestinations={calendarData.authorizedDestinations}
      initialMode={initialMode}
      initialMonth={params.mes ?? null}
    />
  );
}
