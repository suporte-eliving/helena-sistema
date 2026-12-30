/**
 * Hub de integrações da organização ativa.
 *
 * Exibe os conectores nativos disponíveis (NewLauncher VPN/TV e Nuvemshop) com
 * o estado atual da empresa logada e link direto para cada tela de configuração.
 */
import Link from "next/link";

import { playSettings } from "@/lib/eliving-play/contract";
import { env } from "@/lib/env";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { getNewLauncherConfig } from "@/lib/newlauncher/config";
import { isConfigured as isNuvemshopConfigured } from "@/lib/nuvemshop/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { ArrowRight, PlugsConnected, Storefront } from "@/lib/ui/icons";

export const dynamic = "force-dynamic";

async function loadNuvemshopStatus(orgId: string): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("tenant_integrations")
    .select("status")
    .eq("organization_id", orgId)
    .eq("provider", "nuvemshop")
    .maybeSingle();
  return (data as { status?: string } | null)?.status ?? null;
}

export default async function IntegrationsIndexPage() {
  const user = await loadAuthUser();
  const idioma = user?.idioma ?? IDIOMA_PADRAO;
  const t = (texto: string) => traduzir(texto, idioma);
  const activeOrg = user ? await resolveActiveOrg(user) : null;

  const admin = createAdminClient();
  const [newLauncherConfig, nuvemshopStatus] = activeOrg
    ? await Promise.all([
        getNewLauncherConfig(admin, activeOrg.orgId),
        isNuvemshopConfigured() ? loadNuvemshopStatus(activeOrg.orgId) : Promise.resolve(null),
      ])
    : [null, null];

  const play = playSettings.safeParse(env);
  const registrations = play.success && play.data.ELIVING_PLAY_RECEIVER === "production-registrations";
  const showPlay =
    play.success &&
    activeOrg?.orgId === play.data.ELIVING_PLAY_ORG_ID &&
    activeOrg?.role === "admin" &&
    !user?.support;
  const newLauncherActive = Boolean(newLauncherConfig?.enabled);
  const nuvemshopConnected = Boolean(nuvemshopStatus && nuvemshopStatus !== "disconnected");

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-text">{t("Integrações")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("Conecte serviços externos de forma isolada para")}{" "}
          <span className="font-medium text-text">{activeOrg?.name ?? t("sua organização")}</span>.
        </p>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        {showPlay && (
          <Link
            href="/app/integrations/eliving-play"
            className="group block rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Card className="h-full group-hover:border-border-strong">
              <CardHeader className="flex flex-row items-start justify-between">
                <div className="space-y-1">
                  <CardTitle className="text-base">eLiving.Play</CardTitle>
                  <CardDescription>
                    {registrations ? t("Acompanhe as adesões de alunos adultos ao CRM.") : t("Acompanhe matrículas gratuitas, progresso e certificados.")}
                  </CardDescription>
                </div>
                <Badge variant="secondary">{registrations ? t("Cadastros opcionais") : t("Homologação")}</Badge>
              </CardHeader>
              <CardContent className="flex items-center justify-between text-xs text-muted-foreground">
                {t("Abrir jornada de educação")}
                <ArrowRight size={14} aria-hidden="true" />
              </CardContent>
            </Card>
          </Link>
        )}
        <Link
          href="/app/integrations/newlauncher"
          className="group block rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
        >
          <Card className="h-full transition-colors duration-150 ease-out group-hover:border-border-strong">
            <CardHeader className="flex flex-row items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="shrink-0 rounded-md border border-border bg-surface-elevated p-2.5">
                  <PlugsConnected
                    size={22}
                    weight="duotone"
                    aria-hidden="true"
                    className="text-muted-foreground"
                  />
                </div>
                <div className="space-y-1">
                  <CardTitle className="text-base">NewLauncher (VPN / TV)</CardTitle>
                  <CardDescription>
                    {t(
                      "Sincronização bidirecional entre assinaturas de TV no CRM e a Launcher/VPN auxiliar.",
                    )}
                  </CardDescription>
                </div>
              </div>
              <Badge variant={newLauncherActive ? "default" : "secondary"}>
                {newLauncherActive ? t("Ativa") : t("Inativa")}
              </Badge>
            </CardHeader>
            <CardContent className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t("Vencimentos, baixa PIX, dispositivos e alertas SOS")}</span>
              <span className="inline-flex items-center gap-1 font-medium text-text">
                {t("Configurar")}
                <ArrowRight size={14} aria-hidden="true" />
              </span>
            </CardContent>
          </Card>
        </Link>

        <Link
          href="/app/integrations/nuvemshop"
          className="group block rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
        >
          <Card className="h-full transition-colors duration-150 ease-out group-hover:border-border-strong">
            <CardHeader className="flex flex-row items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="shrink-0 rounded-md border border-border bg-surface-elevated p-2.5">
                  <Storefront
                    size={22}
                    weight="duotone"
                    aria-hidden="true"
                    className="text-muted-foreground"
                  />
                </div>
                <div className="space-y-1">
                  <CardTitle className="text-base">Nuvemshop</CardTitle>
                  <CardDescription>
                    {t("Sincroniza pedidos, produtos e clientes da sua loja via OAuth e webhooks.")}
                  </CardDescription>
                </div>
              </div>
              <Badge variant={nuvemshopConnected ? "default" : "secondary"}>
                {nuvemshopConnected ? t("Conectada") : t("Desconectada")}
              </Badge>
            </CardHeader>
            <CardContent className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t("Pedidos, catálogo e histórico de compra no funil")}</span>
              <span className="inline-flex items-center gap-1 font-medium text-text">
                {t("Configurar")}
                <ArrowRight size={14} aria-hidden="true" />
              </span>
            </CardContent>
          </Card>
        </Link>
      </div>
    </div>
  );
}
