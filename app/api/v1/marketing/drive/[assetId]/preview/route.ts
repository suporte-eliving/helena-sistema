import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { roleAtLeast } from "@/lib/auth/types";
import { MarketingDriveError, streamDriveAsset } from "@/lib/marketing/drive";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

export async function GET(req: NextRequest, ctx: { params: Promise<{ assetId: string }> }) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "marketing_media", allowPlatformAdmin: "leitura" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).assetId);
  const version = z.string().regex(/^[a-f0-9]{64}$/).safeParse(req.nextUrl.searchParams.get("version"));
  if (!id.success || !version.success) return fail("validation_failed", "Identificador ou versão inválida.", 422, { requestId });
  try {
    const response = await streamDriveAsset(createAdminClient(), authz.org.orgId, id.data, {
      range: req.headers.get("range") ?? undefined, expectedVersion: version.data,
      requireApproved: !roleAtLeast(authz.org.role, "manager") && !(authz.user.is_platform_admin && !authz.user.support),
    });
    response.headers.set("x-request-id", requestId);
    return response;
  } catch (error) {
    if (error instanceof MarketingDriveError) return fail(error.code, error.message, error.status, { requestId });
    return fail("internal_error", "Não foi possível abrir a prévia do Google Drive.", 500, { requestId });
  }
}
