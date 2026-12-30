/**
 * POST /api/v1/integrations/newlauncher/test
 *
 * Dispara um `sync.ping` assinado para o NewLauncher configurado na organização
 * ativa e devolve status HTTP e latência.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { canManageNewLauncher } from "@/lib/newlauncher/config";
import { testNewLauncherConnection } from "@/lib/newlauncher/sync-outbound";

export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "integrations" });
  if (!authz.ok) return authz.response;
  if (!canManageNewLauncher(authz.org, authz.user)) {
    return fail("forbidden", "A sincronização da TV está indisponível para este acesso.", 403, {
      requestId,
    });
  }

  const result = await testNewLauncherConnection(authz.org.orgId);
  return ok(result, { requestId });
}
