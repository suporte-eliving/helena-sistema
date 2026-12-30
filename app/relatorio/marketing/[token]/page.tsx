import type { Metadata } from "next";

import {
  inspectExternalReportToken,
  REPORT_PUBLIC_COPY,
} from "@/lib/marketing/external-links";
import type { MarketingExportableReport } from "@/lib/marketing/reports-export";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

type PageProps = {
  params: Promise<{ token: string }>;
};

function renderNullableNumber(value: number | null | undefined, unavailableLabel: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return unavailableLabel;
  }
  return String(Math.round(value));
}

export default async function MarketingSharedReportPage({ params }: PageProps) {
  const { token } = await params;
  const copy = REPORT_PUBLIC_COPY;
  const inspected = await inspectExternalReportToken(token);

  if (!inspected.ok) {
    return (
      <main className="min-h-screen bg-zinc-50 px-4 py-12 text-zinc-900">
        <div className="mx-auto max-w-xl rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
          <span className="inline-block rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700">
            {copy.badge}
          </span>
          <h1 className="mt-4 text-xl font-semibold text-zinc-950">
            {copy.unavailableReportTitle}
          </h1>
          <p className="mt-3 text-sm text-zinc-600">{inspected.message}</p>
          <p className="mt-6 text-xs text-zinc-500">{copy.securityFooter}</p>
        </div>
      </main>
    );
  }

  const { data } = inspected;
  const summary = data.summary as Partial<MarketingExportableReport>;
  const byNetwork = Array.isArray(summary.byNetwork) ? summary.byNetwork : [];
  const topPosts = Array.isArray(summary.topPosts) ? summary.topPosts : [];
  const reachNote = summary.totals?.reachMethodologyNote ?? "";
  const bestTimesWarning = summary.bestPostingTimes?.warning ?? null;
  const bestSlots = Array.isArray(summary.bestPostingTimes?.slots)
    ? summary.bestPostingTimes.slots
    : [];

  return (
    <main className="min-h-screen bg-zinc-50 px-4 py-10 text-zinc-900">
      <div className="mx-auto max-w-4xl space-y-6">
        <header
          style={{ borderTopColor: data.brand.accent }}
          className="rounded-xl border border-zinc-200 border-t-4 bg-white p-6 shadow-sm"
        >
          <span className="inline-block rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700">
            {copy.badge}
          </span>
          <p className="mt-3 text-sm font-medium text-zinc-600">{data.organizationDisplayName}</p>
          <h1 className="mt-1 text-2xl font-semibold text-zinc-950">{data.title}</h1>
          <div className="mt-4 flex flex-wrap gap-5 border-t border-zinc-100 pt-4 text-xs text-zinc-600">
            <span>
              {copy.periodPrefix}{" "}
              <strong>
                {data.periodStart} — {data.periodEnd}
              </strong>
            </span>
            <span>
              {copy.generatedAtPrefix} <strong>{data.createdAtFormatted}</strong>
            </span>
          </div>
        </header>

        <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-zinc-950">{copy.networksTitle}</h2>
          {reachNote ? (
            <p className="mt-2 rounded-lg bg-zinc-50 p-3 text-xs text-zinc-600">{reachNote}</p>
          ) : null}

          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-xs uppercase text-zinc-500">
                  <th className="py-2 pr-4">{copy.networkCol}</th>
                  <th className="py-2 px-3 text-right">{copy.reachCol}</th>
                  <th className="py-2 px-3 text-right">{copy.impressionsCol}</th>
                  <th className="py-2 px-3 text-right">{copy.engagementCol}</th>
                  <th className="py-2 pl-3 text-right">{copy.clicksCol}</th>
                </tr>
              </thead>
              <tbody>
                {byNetwork.map((net) => (
                  <tr key={net.network} className="border-b border-zinc-100">
                    <td className="py-2.5 pr-4 font-medium text-zinc-900">{net.networkLabel}</td>
                    <td className="py-2.5 px-3 text-right text-zinc-700">
                      {renderNullableNumber(net.reach, copy.unavailableValue)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-zinc-700">
                      {renderNullableNumber(net.impressions, copy.unavailableValue)}
                    </td>
                    <td className="py-2.5 px-3 text-right text-zinc-700">
                      {renderNullableNumber(net.totalInteractions, copy.unavailableValue)}
                    </td>
                    <td className="py-2.5 pl-3 text-right text-zinc-700">
                      {renderNullableNumber(net.clicks, copy.unavailableValue)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-zinc-950">{copy.topPostsTitle}</h2>
          {topPosts.length === 0 ? (
            <p className="mt-3 text-sm text-zinc-500">{copy.noTopPosts}</p>
          ) : (
            <div className="mt-4 divide-y divide-zinc-100">
              {topPosts.map((post, idx) => (
                <div
                  key={`top-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                >
                  <div>
                    <p className="font-medium text-zinc-900">{post.title}</p>
                    <p className="text-xs text-zinc-500">{post.networkLabel}</p>
                  </div>
                  <div className="flex gap-4 text-xs text-zinc-600">
                    <span>
                      {copy.impressionsCol}:{" "}
                      <strong>{renderNullableNumber(post.impressions, copy.unavailableValue)}</strong>
                    </span>
                    <span>
                      {copy.engagementCol}:{" "}
                      <strong>{renderNullableNumber(post.interactions, copy.unavailableValue)}</strong>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          <h2 className="text-base font-semibold text-zinc-950">{copy.bestTimesTitle}</h2>
          {bestTimesWarning ? (
            <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              {bestTimesWarning}
            </p>
          ) : null}
          {bestSlots.length > 0 ? (
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              {bestSlots.map((slot, idx) => (
                <div
                  key={`slot-${idx}`}
                  className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 text-xs"
                >
                  <p className="font-semibold text-zinc-900">
                    {slot.weekdayLabel} • {slot.hourLabel}
                  </p>
                  <p className="mt-1 text-zinc-600">
                    {copy.engagementCol}: {slot.averageInteractions}
                  </p>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        <footer className="pb-6 text-center text-xs text-zinc-500">{copy.securityFooter}</footer>
      </div>
    </main>
  );
}
