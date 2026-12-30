import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { MARKETING_NETWORKS } from "@/lib/channels/marketing/contracts";
import {
  getMarketingAnalyticsReport,
  resolveAuthorizedMarketingOrgs,
} from "@/lib/marketing/queries";

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const analyticsQuerySchema = z.object({
  scope: z.enum(["single", "consolidated"]).optional(),
  holding_id: z.string().uuid().optional(),
  organization_ids: z
    .string()
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().uuid()).max(50))
    .optional(),
  from_date: z.string().regex(isoDateRegex, "Use AAAA-MM-DD em from_date.").optional(),
  to_date: z.string().regex(isoDateRegex, "Use AAAA-MM-DD em to_date.").optional(),
  brand_id: z.string().uuid().optional(),
  campaign_id: z.string().uuid().optional(),
  networks: z
    .string()
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.enum(MARKETING_NETWORKS)).max(15))
    .optional(),
  timezone: z.string().min(3).max(80).optional(),
});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = analyticsQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );

  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Filtros analíticos inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_analytics",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const orgScope = await resolveAuthorizedMarketingOrgs({
    activeOrgId: authz.org.orgId,
    activeOrgName: authz.org.name,
    userId: authz.user.id,
    isPlatformAdminRead: authz.user.is_platform_admin && !authz.user.support,
    supportOrgId: authz.user.support?.organization_id,
    scope: parsed.data.scope,
    holdingId: parsed.data.holding_id ?? null,
    requestedOrgIds: parsed.data.organization_ids,
  });

  if (!orgScope.ok) {
    return fail(orgScope.code, orgScope.message, orgScope.status, { requestId });
  }

  const now = Date.now();
  const toDate = parsed.data.to_date ?? new Date(now).toISOString().slice(0, 10);
  const fromDate =
    parsed.data.from_date ?? new Date(now - 29 * 86_400_000).toISOString().slice(0, 10);

  if (fromDate > toDate) {
    return fail("validation_failed", "A data inicial não pode ser posterior à data final.", 422, {
      requestId,
    });
  }

  try {
    const report = await getMarketingAnalyticsReport({
      orgIds: orgScope.orgIds,
      includedOrganizations: orgScope.includedOrganizations,
      fromDate,
      toDate,
      brandId: parsed.data.brand_id,
      campaignId: parsed.data.campaign_id,
      networks: parsed.data.networks,
      timeZone: parsed.data.timezone ?? "America/Sao_Paulo",
    });

    return ok(report, { requestId });
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao gerar métricas de Marketing.",
      500,
      { requestId },
    );
  }
}
