import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { escreveComoPlatformAdmin, roleAtLeast, ROLE_RANK } from "@/lib/auth/types";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

import { Faturamento } from "./_client";

export const dynamic = "force-dynamic";

/**
 * O FATURAMENTO — a terceira ponta do módulo financeiro.
 *
 * Configurações › Financeiro descreve para onde o dinheiro vai. CRM › Comandas é
 * onde o dia acontece. Esta tela responde "quanto entrou, de que forma, e quanto
 * cada pessoa tem a receber" — a pergunta que se faz no fim do mês, e a razão de
 * ela ficar em Análise.
 *
 * `viewer` porque conferir o faturamento não é privilégio de quem lança. O que a
 * RLS impede é ele ver o de outra organização.
 *
 * Os LANÇAMENTOS moram aqui e não numa tela própria, pelo mesmo motivo que o
 * catálogo financeiro tem três listas numa página: registrar o aluguel e ver o
 * saldo do mês são o mesmo ato mental. Separá-los obrigaria a pular entre telas
 * para responder "já paguei isso?".
 *
 * A MOEDA DA ORGANIZAÇÃO vem daqui, do servidor, e não do relatório: ela não é
 * uma conta, é a ordem dos blocos (a da casa primeiro) e a moeda do período sem
 * movimento — sem ela, um mês vazio não teria em que moeda escrever "0,00".
 * Enquanto a escrita não herdar a moeda da organização, as linhas nascem em
 * BRL: o limite está descrito em `blocosPorMoeda` (_client.tsx).
 */
export default async function Page() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");

  // Mesmos níveis da rota de webhooks. A sessão de suporte conserva o papel
  // efetivo da empresa. MFA e a autorização de cada pedido continuam na API.
  const podeLancar = roleAtLeast(org.role, "agent");
  const gestor = roleAtLeast(org.role, "manager");
  const plataforma = user.is_platform_admin && !user.support;
  const acessoGateways = gestor || (plataforma && podeLancar && escreveComoPlatformAdmin(user))
    ? "gestao"
    : plataforma ? "leitura" : null;

  const t = (texto: string) => traduzir(texto, user.idioma);
  const [moedaDaOrg, moduloOperacoesAtivo] = await Promise.all([
    moedaDaOrganizacao(await createClient(), org.orgId),
    moduloLigado(createAdminClient(), "erp_operacoes"),
  ]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-balance text-text">
          {t("Faturamento")}
        </h1>
        <p className="max-w-3xl text-sm text-text-muted">
          {t("Quanto entrou, de que forma, e quanto cada pessoa tem a receber.")}
        </p>
      </header>
      <Faturamento
        key={org.orgId}
        podeLancar={podeLancar}
        acessoGateways={acessoGateways}
        orgIdGateways={org.orgId}
        podeGerirOrcamento={ROLE_RANK[org.role] >= ROLE_RANK.manager}
        moedaDaOrg={moedaDaOrg}
        moduloOperacoesAtivo={moduloOperacoesAtivo}
      />
    </div>
  );
}
