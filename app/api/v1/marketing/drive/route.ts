import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin, roleAtLeast } from "@/lib/auth/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  driveIdSchema, driveReviewSchema, listMarketingDriveWorkspace, MarketingDriveError,
  reviewMarketingDriveAsset, setupMarketingDriveSource, syncMarketingDriveSource,
} from "@/lib/marketing/drive";
import { createAdminClient } from "@/lib/supabase/admin";

const noStore = { "cache-control": "private, no-store" };
const version = z.string().regex(/^[a-f0-9]{64}$/);
const org = { organizationId: z.string().uuid() };
const querySchema = z.object({
  organizationId: z.string().uuid().optional(),
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  status: driveReviewSchema.optional(),
  q: z.string().trim().max(100).optional(),
  approvedOnly: z.enum(["true", "false"]).optional(),
});
const bodySchema = z.discriminatedUnion("action", [
  z.object({ ...org, action: z.literal("setup"), folderId: driveIdSchema,
    connectionId: z.string().uuid(), remoteConnectionId: driveIdSchema }),
  z.object({ ...org, action: z.literal("sync") }),
  z.object({ ...org, action: z.literal("review"), assetId: z.string().uuid(),
    version, decision: z.enum(["approved", "rejected"]), note: z.string().trim().max(2000).optional() }),
]);

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return fail("validation_failed", "Filtros do Google Drive inválidos.", 422, { requestId });
  const { organizationId, cursor, limit, status, q, approvedOnly } = parsed.data;
  const approved = approvedOnly === "true" || status === "approved";
  const authz = await requireRole(approved ? "agent" : "manager", {
    requestId, resource: "marketing_drive", allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;
  if (organizationId && organizationId !== authz.org.orgId)
    return fail("marketing_drive_org_changed", "A empresa ativa mudou. Atualize a página.", 409, { requestId });
  try {
    const result = await listMarketingDriveWorkspace(createAdminClient(), authz.org.orgId, {
      cursor, limit, reviewStatus: status, search: q, approvedOnly: approved,
    });
    if (approved && !roleAtLeast(authz.org.role, "manager") && !(authz.user.is_platform_admin && !authz.user.support)) {
      const files = result.files
        .filter((file) => file.reviewStatus === "approved")
        .map(({ id, name, mimeType, sizeBytes, modifiedAt, version, reviewStatus, previewUrl }) => ({
          id, name, mimeType, sizeBytes, modifiedAt, version, reviewStatus, previewUrl,
        }));
      return ok({ settings: null, files, nextCursor: result.nextCursor }, { requestId, headers: noStore });
    }
    return ok(result, { requestId, headers: noStore });
  } catch {
    return fail("internal_error", "Não foi possível carregar os vídeos do Google Drive.", 500, { requestId });
  }
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", "Dados da ação no Google Drive inválidos.", 422, { requestId });
  const input = parsed.data;
  const authz = await requireRole(input.action === "setup" ? "admin" : "manager", {
    requestId, resource: "marketing_drive", allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const supportDenied = await requireSupportWrite(orgId);
  if (supportDenied) return supportDenied;
  if (input.action === "setup" && authz.user.support) {
    return fail("forbidden", "Não é permitido configurar uma conexão durante o suporte.", 403, { requestId });
  }
  if (input.organizationId !== orgId)
    return fail("marketing_drive_org_changed", "A empresa ativa mudou. Atualize a página.", 409, { requestId });
  const { allowed } = await checkRateLimit(`marketing-drive:${orgId}:${authz.user.id}:${input.action}`, input.action === "review" ? 30 : 4, 60);
  if (!allowed) return fail("rate_limited", "Aguarde um minuto para tentar novamente.", 429, { requestId });
  const db = createAdminClient();
  try {
    if (input.action === "review") {
      const file = await reviewMarketingDriveAsset(db, orgId, authz.user.id, input);
      void audit({ action: "marketing.media_asset_saved", organizationId: orgId, actorUserId: authz.user.id,
        resourceType: "marketing_media_asset", resourceId: file.id, requestId,
        metadata: { operation: "drive_review", decision: input.decision, version: input.version } });
      return ok(file, { requestId, headers: noStore });
    }
    const result = input.action === "setup"
      ? await setupMarketingDriveSource(db, orgId, { ...input, allowSharedConnection: escreveComoPlatformAdmin(authz.user) })
      : await syncMarketingDriveSource(db, orgId, { manual: true });
    void audit({ action: "marketing.media_asset_saved", organizationId: orgId, actorUserId: authz.user.id,
      resourceType: "marketing_drive_source", resourceId: orgId, requestId,
      metadata: { operation: input.action === "setup" ? "drive_setup" : "drive_sync" } });
    return ok(result, { requestId, headers: noStore });
  } catch (error) {
    if (error instanceof MarketingDriveError) return fail(error.code, error.message, error.status, { requestId });
    return fail("internal_error", "Não foi possível concluir a ação no Google Drive.", 500, { requestId });
  }
}
