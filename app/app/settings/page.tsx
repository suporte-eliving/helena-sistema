import type { Metadata } from "next";
import { NavHub } from "@/components/shell/NavHub";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Configurações" };

/**
 * Central unificada de Configurações.
 *
 * Reúne Canais (Conexões, Webhooks, Nuvemshop), Agentes de IA (montar, ensinar
 * e acompanhar) e Organização (sua conta, sua empresa e dados/acesso), deixando
 * a barra lateral focada nas ferramentas de operação diária, CRM, Estúdio e ERP.
 */
export default async function SettingsHubPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  const idioma = user.idioma;
  const admin = createAdminClient();
  const [modulos, capacidadesLigadas] = await Promise.all([
    modulosLigados(admin),
    activeOrg ? capacidadesDaOrganizacao(admin, activeOrg.orgId) : Promise.resolve([]),
  ]);

  return (
    <NavHub
      group="organizacao"
      extraGroups={["canais", "ia"]}
      capacidadesLigadas={capacidadesLigadas}
      isPlatformAdmin={user.is_platform_admin && !user.support}
      role={activeOrg?.role ?? null}
      interfaceSettings={activeOrg?.interface_settings}
      modulosLigados={modulos}
      title={traduzir("Configurações", idioma)}
      subtitle={traduzir("Sua conta, os dados da empresa e quem tem acesso ao quê.", idioma)}
      locale={idioma}
    />
  );
}
