import type { Metadata } from "next";
import { NavHub } from "@/components/shell/NavHub";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Financeiro" };

/**
 * Hub do Financeiro.
 *
 * Reúne num só inventário o caixa diário, DRE, orçamento, fluxo projetado,
 * comandas, honorários, retaguarda operacional (ERP), contas/plano de contas e
 * consolidação da holding.
 */
export default async function FinanceiroHubPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  const idioma = user.idioma;
  const admin = createAdminClient();
  const [modulos, capacidades] = await Promise.all([
    modulosLigados(admin),
    activeOrg ? capacidadesDaOrganizacao(admin, activeOrg.orgId) : Promise.resolve([]),
  ]);

  return (
    <NavHub
      group="financeiro"
      isPlatformAdmin={user.is_platform_admin && !user.support}
      role={activeOrg?.role ?? null}
      interfaceSettings={activeOrg?.interface_settings}
      modulosLigados={modulos}
      capacidadesLigadas={capacidades}
      title={traduzir("Financeiro", idioma)}
      subtitle={traduzir(
        "Caixa, contas a pagar e receber, DRE, retaguarda operacional e consolidação do negócio.",
        idioma,
      )}
      locale={idioma}
    />
  );
}

