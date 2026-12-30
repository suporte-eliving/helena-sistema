import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK, escreveComoPlatformAdmin } from "@/lib/auth/types";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { OperacoesClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Operações e Retaguarda" };

export default async function OperacoesPage({
  searchParams,
}: {
  searchParams: Promise<{ aba?: string | string[] }>;
}) {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const moduloAtivo = await moduloLigado(createAdminClient(), "erp_operacoes");
  if (!moduloAtivo) {
    notFound();
  }

  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);
  const moedaPadrao = await moedaDaOrganizacao(await createClient(), activeOrg.orgId);
  const abaInicial = (await searchParams).aba === "obrigacoes" ? "obrigacoes" : "fornecedores";

  const ehPlatformAdminPleno = escreveComoPlatformAdmin(user) && !user.support;
  const podeGerenciar = ehPlatformAdminPleno || ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager;
  const podeSocietario = ehPlatformAdminPleno || ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-balance text-text">
          {t("Operações e Retaguarda (ERP)")}
        </h1>
        <p className="max-w-3xl text-sm text-text-muted">
          {t(
            "Gestão operacional integrada ao caixa: fornecedores, obrigações e impostos, contratos, ativos e licenças, entregas e quadro societário com registro de decisões.",
          )}
        </p>
      </header>

      <OperacoesClient
        key={abaInicial}
        abaInicial={abaInicial}
        moedaPadrao={moedaPadrao}
        podeGerenciar={podeGerenciar}
        podeSocietario={podeSocietario}
      />
    </div>
  );
}
