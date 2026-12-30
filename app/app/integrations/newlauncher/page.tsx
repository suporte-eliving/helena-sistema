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
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { canManageNewLauncher, getNewLauncherConfig, toPublicNewLauncherConfig } from "@/lib/newlauncher/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { ArrowBendUpLeft, PlugsConnected } from "@/lib/ui/icons";

import {
  NewLauncherConfigClient,
  type NewLauncherPipelineOption,
} from "./_components/NewLauncherConfigClient";

export const dynamic = "force-dynamic";

export default async function NewLauncherIntegrationPage() {
  const user = await loadAuthUser();
  const idioma = user?.idioma ?? IDIOMA_PADRAO;
  const t = (texto: string) => traduzir(texto, idioma);
  const activeOrg = user ? await resolveActiveOrg(user) : null;

  const isAdmin = canManageNewLauncher(activeOrg, user);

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
    : [null, { data: [], error: null }];

  // Uma leitura interrompida não deve virar um formulário de redefinição.
  if (!activeOrg || !storedConfig || pipelinesRes.error) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <Link href="/app/integrations">{t("Voltar para Integrações")}</Link>
        <p role="alert">{t("Não foi possível carregar os dados.")}</p>
      </div>
    );
  }

  const publicConfig = toPublicNewLauncherConfig(storedConfig, isAdmin);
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
          {t("Voltar para Integrações")}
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
            {t(
              "Sincronização bidirecional em tempo real entre o funil de assinaturas de TV e a Launcher/VPN auxiliar — exclusiva para",
            )}{" "}
            <span className="font-medium text-text">
              {activeOrg?.name ?? t("esta organização")}
            </span>
            .
          </p>
        </div>
      </header>

      <NewLauncherConfigClient
        key={`${activeOrg.orgId}:${isAdmin ? "admin" : "leitura"}`}
        initialConfig={publicConfig}
        initialWebhookUrl={webhookUrl}
        pipelines={pipelines}
        organizationName={activeOrg?.name ?? t("esta organização")}
        isAdmin={isAdmin}
      />
    </div>
  );
}
