import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { getMarketingOverview, resolveAuthorizedMarketingOrgs } from "@/lib/marketing/queries";

const overviewQuerySchema = z.object({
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
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  upcoming_limit: z.coerce.number().int().min(1).max(50).optional(),
});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const rawQuery = Object.fromEntries(req.nextUrl.searchParams.entries());
  const parsed = overviewQuerySchema.safeParse(rawQuery);

  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Parâmetros de consulta inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_overview",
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
  const fromIso = parsed.data.from ?? new Date(now - 24 * 3600 * 1000).toISOString();
  const toIso = parsed.data.to ?? new Date(now + 30 * 86_400 * 1000).toISOString();

  if (Date.parse(fromIso) > Date.parse(toIso)) {
    return fail("validation_failed", "A data inicial precisa ser anterior à data final.", 422, {
      requestId,
    });
  }

  try {
    const overview = await getMarketingOverview({
      orgIds: orgScope.orgIds,
      includedOrganizations: orgScope.includedOrganizations,
      fromIso,
      toIso,
      upcomingPageSize: parsed.data.upcoming_limit ?? 15,
    });

    return ok(overview, { requestId });
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao carregar a visão geral de Marketing.",
      500,
      { requestId },
    );
  }
}
