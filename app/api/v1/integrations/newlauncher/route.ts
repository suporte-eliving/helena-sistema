/**
 * GET /api/v1/integrations/newlauncher — lê configuração pública e funis da organização ativa.
 * PUT /api/v1/integrations/newlauncher — salva configuração (somente admin + guarda de suporte).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { env } from "@/lib/env";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import {
  canManageNewLauncher,
  getNewLauncherConfig,
  NewLauncherConfigConflict,
  saveNewLauncherConfig,
  toPublicNewLauncherConfig,
} from "@/lib/newlauncher/config";
import { newLauncherConfigPatchSchema } from "@/lib/newlauncher/protocol";
import { validateNewLauncherOutboundUrl } from "@/lib/newlauncher/sync-outbound";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

function buildWebhookUrl(token: string | null): string | null {
  if (!token) return null;
  const base = env.NEXT_PUBLIC_APP_URL.trim().replace(/\/+$/, "");
  return `${base}/api/v1/webhooks/newlauncher/${token}`;
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "integrations" });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const [config, pipelinesRes] = await Promise.all([
    getNewLauncherConfig(admin, authz.org.orgId),
    admin
      .from("crm_pipelines")
      .select("id, name, slug, is_default")
      .eq("organization_id", authz.org.orgId)
      .eq("is_archived", false)
      .order("position", { ascending: true }),
  ]);

  if (!config) {
    return fail("not_found", "Organização não encontrada.", 404, { requestId });
  }

  const publicConfig = toPublicNewLauncherConfig(
    config,
    canManageNewLauncher(authz.org, authz.user),
  );
  return ok(
    {
      config: publicConfig,
      pipelines: pipelinesRes.data ?? [],
      webhook_url: buildWebhookUrl(publicConfig.webhook_path_token),
      organization_name: authz.org.name,
    },
    { requestId, headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "integrations" });
  if (!authz.ok) return authz.response;

  const isAdmin = canManageNewLauncher(authz.org, authz.user);
  if (!isAdmin) {
    return fail("forbidden", "A configuração da TV está indisponível para este acesso.", 403, {
      requestId,
    });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = newLauncherConfigPatchSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Configuração inválida.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const input = parsed.data;
  if (typeof input.base_url === "string" && input.base_url.trim()) {
    try {
      validateNewLauncherOutboundUrl(input.base_url.trim());
    } catch (err) {
      return fail(
        "validation_failed",
        err instanceof Error && err.message.includes("https_required")
          ? "Em produção a URL do NewLauncher precisa usar HTTPS."
          : "URL do NewLauncher inválida ou bloqueada pela política de rede.",
        422,
        { requestId },
      );
    }
  }

  const admin = createAdminClient();

  if (input.pipeline_id) {
    const { data: pipe } = await admin
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", authz.org.orgId)
      .eq("id", input.pipeline_id)
      .eq("is_archived", false)
      .maybeSingle();
    if (!pipe) {
      return fail("pipeline_not_found", "Funil selecionado não pertence a esta organização.", 404, {
        requestId,
      });
    }
  }

  try {
    const saved = await saveNewLauncherConfig(admin, authz.org.orgId, input);
    const publicConfig = toPublicNewLauncherConfig(saved.config, isAdmin);

    await audit({
      action: "newlauncher.config_updated",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "organization",
      resourceId: authz.org.orgId,
      requestId,
      metadata: {
        enabled: publicConfig.enabled,
        pipeline_id: publicConfig.pipeline_id,
        sync_inbound: publicConfig.sync_inbound,
        sync_outbound: publicConfig.sync_outbound,
        auto_move_stage: publicConfig.auto_move_stage,
        complete_tasks_on_paid: publicConfig.complete_tasks_on_paid,
        lock_tv_on_cancel: publicConfig.lock_tv_on_cancel,
        secret_updated: Boolean(input.shared_secret || input.generate_secret),
        token_regenerated: Boolean(input.regenerate_token),
      },
    });

    return ok(
      {
        config: publicConfig,
        webhook_url: buildWebhookUrl(publicConfig.webhook_path_token),
        ...(saved.generated_secret ? { generated_secret: saved.generated_secret } : {}),
      },
      { requestId, headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    if (err instanceof NewLauncherConfigConflict) {
      return fail("newlauncher_config_conflict", err.message, 409, { requestId });
    }
    const msg = err instanceof Error ? err.message : String(err);
    logger.error("[integrations.newlauncher] falha ao salvar configuração", {
      requestId,
      organizationId: authz.org.orgId,
      error: msg,
    });
    return fail("unprocessable_entity", msg, 422, { requestId });
  }
}
