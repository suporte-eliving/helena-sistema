import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { marcaDaSaida } from "@/lib/branding/saida";
import { getMarketingAnalyticsReport } from "@/lib/marketing/queries";
import {
  generateMarketingReportCsv,
  generateMarketingReportPdf,
  type MarketingExportableReport,
} from "@/lib/marketing/reports-export";
import { createAdminClient } from "@/lib/supabase/admin";

const paramsSchema = z.object({
  id: z.string().uuid("Identificador do relatório inválido."),
});

const querySchema = z.object({
  format: z.enum(["csv", "pdf"]).default("pdf"),
});

type RouteContext = { params: Promise<{ id: string }> };

function buildAsciiFilename(title: string, ext: "csv" | "pdf"): string {
  const slug = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `${slug || "relatorio-marketing"}.${ext}`;
}

export async function GET(req: NextRequest, ctx: RouteContext) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const paramsParsed = paramsSchema.safeParse(await ctx.params);
  if (!paramsParsed.success) {
    return fail("validation_failed", "Identificador do relatório inválido.", 422, { requestId });
  }

  const queryParsed = querySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!queryParsed.success) {
    return fail("validation_failed", "Formato de exportação inválido (use csv ou pdf).", 422, {
      requestId,
    });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_report_export",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const orgId = authz.org.orgId;
  const reportId = paramsParsed.data.id;
  const format = queryParsed.data.format;
  const admin = createAdminClient();

  const { data: reportRow, error } = await admin
    .from("marketing_reports")
    .select(
      "id, organization_id, brand_id, campaign_id, title, period_start, period_end, compare_previous, networks, summary_json",
    )
    .eq("organization_id", orgId)
    .eq("id", reportId)
    .maybeSingle();

  if (error || !reportRow) {
    return fail("not_found", "Relatório não encontrado nesta empresa.", 404, { requestId });
  }

  try {
    const marca = await marcaDaSaida(orgId);
    const stored =
      reportRow.summary_json && typeof reportRow.summary_json === "object"
        ? (reportRow.summary_json as Partial<MarketingExportableReport>)
        : {};

    let exportable: MarketingExportableReport;

    if (stored.totals && stored.byNetwork && stored.costs && stored.bestPostingTimes) {
      exportable = {
        title: (reportRow.title as string) || stored.title || "Relatório de Marketing",
        organizationName: stored.organizationName || authz.org.name || marca.nome,
        brandName: stored.brandName ?? null,
        accentHex: stored.accentHex || marca.accent,
        generatedAtIso: stored.generatedAtIso ?? new Date().toISOString(),
        period: stored.period ?? {
          fromDate: reportRow.period_start as string,
          toDate: reportRow.period_end as string,
        },
        previousPeriod: stored.previousPeriod ?? null,
        totals: stored.totals,
        comparison: stored.comparison ?? null,
        byNetwork: stored.byNetwork,
        topPosts: stored.topPosts ?? [],
        bestPostingTimes: stored.bestPostingTimes,
        costs: stored.costs,
      };
    } else {
      const analytics = await getMarketingAnalyticsReport({
        orgIds: [orgId],
        includedOrganizations: [{ id: orgId, display_name: authz.org.name }],
        fromDate: reportRow.period_start as string,
        toDate: reportRow.period_end as string,
        brandId: (reportRow.brand_id as string | null) ?? undefined,
        campaignId: (reportRow.campaign_id as string | null) ?? undefined,
        networks: Array.isArray(reportRow.networks) ? (reportRow.networks as string[]) : undefined,
      });

      exportable = {
        title: reportRow.title as string,
        organizationName: authz.org.name || marca.nome,
        accentHex: marca.accent,
        generatedAtIso: new Date().toISOString(),
        period: analytics.period,
        previousPeriod: reportRow.compare_previous ? analytics.previousPeriod : null,
        totals: analytics.totals,
        comparison: reportRow.compare_previous ? analytics.comparison : null,
        byNetwork: analytics.byNetwork,
        topPosts: analytics.topPosts,
        bestPostingTimes: analytics.bestPostingTimes,
        costs: analytics.costs,
      };
    }

    const filename = buildAsciiFilename(exportable.title, format);

    if (format === "csv") {
      const csvContent = generateMarketingReportCsv(exportable);
      return new NextResponse(csvContent, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
          "X-Request-Id": requestId,
        },
      });
    }

    const pdfBuffer = await generateMarketingReportPdf(exportable);
    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao exportar o relatório.",
      500,
      { requestId },
    );
  }
}
