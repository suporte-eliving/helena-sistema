import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  InboxSyncError,
  listInboxSyncAccounts,
  syncRecentInbox,
} from "@/lib/marketing/interactions-sync";

const bodySchema = z.object({
  organization_id: z.string().uuid(),
  grant_id: z.string().uuid(),
  kind: z.enum(["comment", "dm", "review"]),
});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("admin", {
    requestId,
    resource: "marketing_interactions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  const supportDenied = await requireSupportWrite(authz.org.orgId);
  if (supportDenied) return supportDenied;
  if (req.nextUrl.searchParams.get("organization_id") !== authz.org.orgId) {
    return fail(
      "marketing_inbox_org_changed",
      "A empresa ativa mudou. Atualize a página antes de sincronizar.",
      409,
      { requestId },
    );
  }
  try {
    const accounts = await listInboxSyncAccounts({
      organizationId: authz.org.orgId,
      userId: authz.user.id,
      userRole: authz.org.role,
    });
    return ok({ accounts }, { requestId });
  } catch {
    return fail("internal_error", "Não foi possível carregar as contas da caixa social.", 500, {
      requestId,
    });
  }
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("admin", {
    requestId,
    resource: "marketing_interactions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  const supportDenied = await requireSupportWrite(authz.org.orgId);
  if (supportDenied) return supportDenied;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return fail("validation_failed", "Selecione uma conta e o tipo de interação.", 422, {
      requestId,
    });

  const orgId = authz.org.orgId;
  if (parsed.data.organization_id !== orgId) {
    return fail(
      "marketing_inbox_org_changed",
      "A empresa ativa mudou. Atualize a página antes de sincronizar.",
      409,
      { requestId },
    );
  }
  const grantId = parsed.data.grant_id;
  const { allowed } = await checkRateLimit(`marketing-inbox-sync:${orgId}`, 4, 60);
  if (!allowed)
    return fail("rate_limited", "Aguarde um minuto para sincronizar novamente.", 429, {
      requestId,
    });
  try {
    const result = await syncRecentInbox(
      {
        organizationId: orgId,
        userId: authz.user.id,
        userRole: authz.org.role,
      },
      grantId,
      parsed.data.kind,
    );
    void audit({
      action: "marketing.interaction_updated",
      organizationId: orgId,
      actorUserId: authz.user.id,
      resourceType: "marketing_destination_grant",
      resourceId: grantId,
      requestId,
      metadata: { operation: "sync_recent_inbox", kind: parsed.data.kind, ...result },
    });
    return ok(result, { requestId });
  } catch (error) {
    if (error instanceof InboxSyncError)
      return fail("marketing_inbox_sync_failed", error.message, error.status, { requestId });
    return fail("internal_error", "Não foi possível sincronizar a caixa social.", 500, {
      requestId,
    });
  }
}
