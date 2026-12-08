/**
 * POST /api/v1/integrations/newlauncher/test
 *
 * Dispara um `sync.ping` assinado para o NewLauncher configurado na organização
 * ativa e devolve status HTTP e latência.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { testNewLauncherConnection } from "@/lib/newlauncher/sync-outbound";

export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "integrations" });
  if (!authz.ok) return authz.response;

  const result = await testNewLauncherConnection(authz.org.orgId);
  return ok(result, { requestId });
}
