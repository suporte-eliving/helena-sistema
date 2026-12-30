import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK, escreveComoPlatformAdmin } from "@/lib/auth/types";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

import { HoldingClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Holding" };

export default async function HoldingPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const ehPlatformAdminPleno = escreveComoPlatformAdmin(user) && !user.support;
  if (!ehPlatformAdminPleno && ROLE_RANK[activeOrg.role] < ROLE_RANK.manager) {
    redirect("/403");
  }

  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);
  const moedaPadrao = await moedaDaOrganizacao(await createClient(), activeOrg.orgId);
  const podeVincular = ehPlatformAdminPleno || ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;

  const organizacoes = user.organizations.map((o) => ({
    organization_id: o.organization_id,
    organization_name: o.organization_name,
    role: o.role,
  }));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-balance text-text">
          {t("Visão Consolidada da Holding")}
        </h1>
        <p className="max-w-3xl text-sm text-text-muted">
          {t(
            "Consolidação executiva multi-empresa por moeda, com ranking de unidades, consumo de IA e isolamento automático de carteiras pessoais.",
          )}
        </p>
      </header>

      <HoldingClient
        organizacoes={organizacoes}
        activeOrgId={activeOrg.orgId}
        podeVincular={podeVincular}
        moedaPadrao={moedaPadrao}
      />
    </div>
  );
}
