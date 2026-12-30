import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { marcaDaSaida } from "@/lib/branding/saida";
import { isValidIanaTimeZone, MARKETING_NETWORKS } from "@/lib/channels/marketing/contracts";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  createOrRotateReportShareLink,
  revokeReportShareLink,
} from "@/lib/marketing/external-links";
import { getMarketingAnalyticsReport } from "@/lib/marketing/queries";
import type { MarketingExportableReport } from "@/lib/marketing/reports-export";
import { createAdminClient } from "@/lib/supabase/admin";

const listReportsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(50).default(20),
});

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const reportsPostSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_report"),
    title: z.string().trim().min(2, "Informe o título do relatório.").max(160),
    period_start: z.string().regex(isoDateRegex, "Use AAAA-MM-DD."),
    period_end: z.string().regex(isoDateRegex, "Use AAAA-MM-DD."),
    compare_previous: z.boolean().default(true),
    brand_id: z.string().uuid().nullable().optional(),
    campaign_id: z.string().uuid().nullable().optional(),
    networks: z.array(z.enum(MARKETING_NETWORKS)).max(15).default([]),
    generate_share_link: z.boolean().default(false),
    share_expires_in_days: z.number().int().min(1).max(90).optional(),
  }),
  z.object({
    action: z.literal("share_link"),
    report_id: z.string().uuid(),
    expires_in_days: z.number().int().min(1).max(90).optional(),
  }),
  z.object({
    action: z.literal("revoke_share"),
    report_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("save_schedule"),
    id: z.string().uuid().optional(),
    brand_id: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(2).max(160),
    cadence: z.enum(["weekly", "monthly"]),
    window_days: z.number().int().min(1).max(90).default(7),
    timezone: z.string().min(3).max(80).default("America/Sao_Paulo"),
    recipients: z.array(z.string().email("E-mail de destinatário inválido.")).max(20).default([]),
    enabled: z.boolean().default(true),
  }),
]);

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = listReportsQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", "Paginação inválida.", 422, { requestId });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_reports",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();
  const page = parsed.data.page;
  const pageSize = parsed.data.page_size;
  const fromIdx = (page - 1) * pageSize;
  const toIdx = fromIdx + pageSize - 1;

  const [reportsRes, schedulesRes] = await Promise.all([
    admin
      .from("marketing_reports")
      .select(
        "id, organization_id, brand_id, campaign_id, title, period_start, period_end, compare_previous, networks, summary_json, share_expires_at, share_revoked_at, created_by, created_at",
        { count: "exact" },
      )
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false })
      .range(fromIdx, toIdx),
    admin
      .from("marketing_report_schedules")
      .select(
        "id, organization_id, brand_id, title, cadence, window_days, timezone, recipients, enabled, next_run_at, last_run_at, created_at, updated_at",
      )
      .eq("organization_id", orgId)
      .order("created_at", { ascending: false }),
  ]);

  if (reportsRes.error || schedulesRes.error) {
    return fail("internal_error", "Não foi possível carregar os relatórios salvos.", 500, {
      requestId,
    });
  }

  const total = reportsRes.count ?? 0;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);

  return ok(
    {
      reports: reportsRes.data ?? [],
      schedules: schedulesRes.data ?? [],
    },
    {
      requestId,
      meta: {
        total,
        has_more: page < totalPages,
        page,
        page_size: pageSize,
        total_pages: totalPages,
      },
    },
  );
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const normalized =
    rawBody && typeof rawBody === "object" && "action" in (rawBody as Record<string, unknown>)
      ? rawBody
      : { action: "create_report", ...(rawBody && typeof rawBody === "object" ? rawBody : {}) };

  const parsed = reportsPostSchema.safeParse(normalized);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados do relatório inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_reports",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();

  if (parsed.data.action === "share_link") {
    try {
      const share = await createOrRotateReportShareLink({
        organizationId: orgId,
        reportId: parsed.data.report_id,
        expiresInDays: parsed.data.expires_in_days,
      });
      return ok(share, { status: 201, requestId });
    } catch (err) {
      const typed = err as Error & { code?: string; status?: number };
      return fail(typed.code ?? "not_found", typed.message, typed.status ?? 404, { requestId });
    }
  }

  if (parsed.data.action === "revoke_share") {
    try {
      await revokeReportShareLink({
        organizationId: orgId,
        reportId: parsed.data.report_id,
        actorUserId: authz.user.id,
        requestId,
      });
      return ok({ revoked: true, report_id: parsed.data.report_id }, { requestId });
    } catch (err) {
      const typed = err as Error & { code?: string; status?: number };
      return fail(typed.code ?? "not_found", typed.message, typed.status ?? 404, { requestId });
    }
  }

  if (parsed.data.action === "save_schedule") {
    const s = parsed.data;
    if (!isValidIanaTimeZone(s.timezone)) {
      return fail("validation_failed", "Fuso horário inválido para o agendamento.", 422, {
        requestId,
      });
    }

    const nextRunMs =
      Date.now() + (s.cadence === "weekly" ? 7 * 86_400_000 : 30 * 86_400_000);
    const nextRunAt = new Date(nextRunMs).toISOString();

    if (s.id) {
      const { data: updated, error } = await admin
        .from("marketing_report_schedules")
        .update({
          brand_id: s.brand_id ?? null,
          title: s.title,
          cadence: s.cadence,
          window_days: s.window_days,
          timezone: s.timezone,
          recipients: s.recipients,
          enabled: s.enabled,
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", orgId)
        .eq("id", s.id)
        .select("*")
        .maybeSingle();

      if (error || !updated) {
        return fail("not_found", "Agendamento de relatório não encontrado.", 404, { requestId });
      }

      void audit({
        action: "marketing.report_schedule_saved",
        actorUserId: authz.user.id,
        organizationId: orgId,
        resourceType: "marketing_report_schedule",
        resourceId: updated.id as string,
        requestId,
      });

      return ok(updated, { requestId });
    }

    const insertSchedule = {
      organization_id: orgId,
      brand_id: s.brand_id ?? null,
      title: s.title,
      cadence: s.cadence,
      window_days: s.window_days,
      timezone: s.timezone,
      recipients: s.recipients,
      enabled: s.enabled,
      next_run_at: nextRunAt,
      created_by: authz.user.id,
    };

    const { data: createdSched, error: schedErr } = await admin
      .from("marketing_report_schedules")
      .insert(insertSchedule)
      .select("*")
      .single();

    if (schedErr || !createdSched) {
      return fail("internal_error", "Não foi possível salvar o agendamento do relatório.", 500, {
        requestId,
      });
    }

    void audit({
      action: "marketing.report_schedule_saved",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_report_schedule",
      resourceId: createdSched.id as string,
      requestId,
    });

    return ok(createdSched, { status: 201, requestId });
  }

  // action === "create_report"
  const c = parsed.data;
  if (c.period_start > c.period_end) {
    return fail("validation_failed", "A data inicial deve ser anterior ou igual à final.", 422, {
      requestId,
    });
  }

  try {
    const [analytics, marca, brandRowRes] = await Promise.all([
      getMarketingAnalyticsReport({
        orgIds: [orgId],
        includedOrganizations: [{ id: orgId, display_name: authz.org.name }],
        fromDate: c.period_start,
        toDate: c.period_end,
        brandId: c.brand_id ?? undefined,
        campaignId: c.campaign_id ?? undefined,
        networks: c.networks.length > 0 ? c.networks : undefined,
      }),
      marcaDaSaida(orgId),
      c.brand_id
        ? admin
            .from("marketing_brands")
            .select("id, organization_id, name")
            .eq("organization_id", orgId)
            .eq("id", c.brand_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

    const summarySnapshot: MarketingExportableReport = {
      title: c.title,
      organizationName: authz.org.name || marca.nome,
      brandName: (brandRowRes.data?.name as string | null) ?? null,
      accentHex: marca.accent,
      generatedAtIso: new Date().toISOString(),
      includedOrganizations: analytics.includedOrganizations,
      period: analytics.period,
      previousPeriod: c.compare_previous ? analytics.previousPeriod : null,
      totals: analytics.totals,
      comparison: c.compare_previous ? analytics.comparison : null,
      byNetwork: analytics.byNetwork,
      topPosts: analytics.topPosts,
      bestPostingTimes: analytics.bestPostingTimes,
      costs: analytics.costs,
    };

    const insertReport = {
      organization_id: orgId,
      brand_id: c.brand_id ?? null,
      campaign_id: c.campaign_id ?? null,
      title: c.title,
      period_start: c.period_start,
      period_end: c.period_end,
      compare_previous: c.compare_previous,
      networks: c.networks,
      summary_json: summarySnapshot,
      created_by: authz.user.id,
    };

    const { data: created, error } = await admin
      .from("marketing_reports")
      .insert(insertReport)
      .select(
        "id, organization_id, brand_id, campaign_id, title, period_start, period_end, compare_previous, networks, summary_json, created_at",
      )
      .single();

    if (error || !created) {
      return fail("internal_error", "Não foi possível salvar o relatório de Marketing.", 500, {
        requestId,
      });
    }

    let shareLink: { token: string; publicPath: string; expiresAt: string } | null = null;
    if (c.generate_share_link) {
      shareLink = await createOrRotateReportShareLink({
        organizationId: orgId,
        reportId: created.id as string,
        expiresInDays: c.share_expires_in_days,
      });
    }

    void audit({
      action: "marketing.report_created",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_report",
      resourceId: created.id as string,
      requestId,
      metadata: {
        period_start: c.period_start,
        period_end: c.period_end,
        shared: Boolean(shareLink),
      },
    });

    return ok({ report: created, shareLink }, { status: 201, requestId });
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao gerar relatório de Marketing.",
      500,
      { requestId },
    );
  }
}
