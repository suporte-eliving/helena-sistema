/**
 * Tela de configuração da integração bidirecional NewLauncher (VPN / TV) ↔ CRM.
 *
 * Isolada exclusivamente para a organização ativa. Unifica o controle da
 * assinatura de TV com a Launcher/VPN auxiliar no mesmo cliente, sem que a
 * remoção da Launcher cancele a assinatura de TV.
 */
import Link from "next/link";

import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { env } from "@/lib/env";
import { getNewLauncherConfig, toPublicNewLauncherConfig } from "@/lib/newlauncher/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { ArrowBendUpLeft, PlugsConnected } from "@/lib/ui/icons";

import {
  NewLauncherConfigClient,
  type NewLauncherPipelineOption,
} from "./_components/NewLauncherConfigClient";

export const dynamic = "force-dynamic";

export default async function NewLauncherIntegrationPage() {
  const user = await loadAuthUser();
  const activeOrg = user ? await resolveActiveOrg(user) : null;

  const isAdmin =
    activeOrg?.role === "admin" || (user?.is_platform_admin === true && !user.support);

  const admin = createAdminClient();
  const [storedConfig, pipelinesRes] = activeOrg
    ? await Promise.all([
        getNewLauncherConfig(admin, activeOrg.orgId),
        admin
          .from("crm_pipelines")
          .select("id, name, slug, is_default")
          .eq("organization_id", activeOrg.orgId)
          .eq("is_archived", false)
          .order("position", { ascending: true }),
      ])
    : [null, { data: [] }];

  const publicConfig = storedConfig
    ? toPublicNewLauncherConfig(storedConfig)
    : {
        enabled: false,
        base_url: null,
        tenant_slug: null,
        pipeline_id: null,
        sync_inbound: true,
        sync_outbound: true,
        auto_move_stage: true,
        complete_tasks_on_paid: true,
        lock_tv_on_cancel: false,
        webhook_path_token: null,
        has_shared_secret: false,
        shared_secret_last4: null,
        last_sync_at: null,
        last_sync_status: null,
        last_sync_error: null,
        last_sync_direction: null,
        updated_at: null,
      };

  const baseAppUrl = env.NEXT_PUBLIC_APP_URL.trim().replace(/\/+$/, "");
  const webhookUrl = publicConfig.webhook_path_token
    ? `${baseAppUrl}/api/v1/webhooks/newlauncher/${publicConfig.webhook_path_token}`
    : null;

  const pipelines = (pipelinesRes.data ?? []) as NewLauncherPipelineOption[];

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-center justify-between">
        <Link
          href="/app/integrations"
          className="inline-flex items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground transition-colors duration-150 ease-out hover:text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowBendUpLeft size={14} aria-hidden="true" />
          Voltar para Integrações
        </Link>
      </div>

      <header className="flex items-start gap-4">
        <div className="shrink-0 rounded-md border border-border bg-surface p-3">
          <PlugsConnected
            size={28}
            weight="duotone"
            aria-hidden="true"
            className="text-muted-foreground"
          />
        </div>
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-text">
            NewLauncher (VPN / TV)
          </h1>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Sincronização bidirecional em tempo real entre o funil de assinaturas de TV e a
            Launcher/VPN auxiliar — exclusiva para{" "}
            <span className="font-medium text-text">
              {activeOrg?.name ?? "esta organização"}
            </span>
            .
          </p>
        </div>
      </header>

      <NewLauncherConfigClient
        initialConfig={publicConfig}
        initialWebhookUrl={webhookUrl}
        pipelines={pipelines}
        organizationName={activeOrg?.name ?? "esta organização"}
        isAdmin={isAdmin}
      />
    </div>
  );
}
