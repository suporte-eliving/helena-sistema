/**
 * POST /api/v1/integrations/newlauncher/sync
 *
 * Executa sincronização em lote (lotes de 50) do funil configurado para o NewLauncher.
 * Aceita `{ mode: "only_linked" | "all" }` (padrão `"only_linked"`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { canManageNewLauncher } from "@/lib/newlauncher/config";
import { newLauncherSyncPushSchema } from "@/lib/newlauncher/protocol";
import {
  pushAllPipelineLeadsToNewLauncher,
  type BatchPushMode,
} from "@/lib/newlauncher/sync-outbound";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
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

  // Ausência de corpo usa o padrão. JSON truncado não deve disparar um lote.
  const texto = await req.text();
  let rawBody: unknown = {};
  if (texto.trim()) {
    try {
      rawBody = JSON.parse(texto);
    } catch {
      return fail("validation_failed", "Envie parâmetros de sincronização válidos.", 422, {
        requestId,
      });
    }
  }
  const parsed = newLauncherSyncPushSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", "Parâmetros de sincronização inválidos.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const mode: BatchPushMode =
    parsed.data.mode ?? (parsed.data.only_linked === false ? "all" : "only_linked");

  const result = await pushAllPipelineLeadsToNewLauncher(authz.org.orgId, { mode });

  await audit({
    action: "newlauncher.sync_batch_pushed",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "organization",
    resourceId: authz.org.orgId,
    requestId,
    metadata: {
      mode,
      pipeline_id: result.pipeline_id,
      total_in_pipeline: result.total_in_pipeline,
      selected: result.selected,
      ok: result.ok,
      synced: result.synced,
      reconciliation_failed: result.reconciliation_failed ?? 0,
      failed: result.failed,
      batches: result.batches,
    },
  });

  return ok(result, { requestId });
}
