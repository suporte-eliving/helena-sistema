import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { diaLocal, fusoDaOrganizacao } from "@/lib/automation/cron-de-data";
import { lerConjunto } from "@/lib/operacoes/paginas";
import { requireRole } from "@/lib/auth/require-role";
import { calcularFaixaDeAtencaoOperacional } from "@/lib/operacoes/schemas";
import { createClient } from "@/lib/supabase/server";

import {
  MENSAGEM_MODULO_DESLIGADO,
  erroTabelaModuloAusente,
  exigirModuloOperacoesAtivo,
} from "../_shared";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const bloqueioModulo = await exigirModuloOperacoesAtivo(requestId);
  if (bloqueioModulo) return bloqueioModulo;

  const authz = await requireRole("viewer", { requestId, resource: "erp_operacoes_resumo" });
  if (!authz.ok) return authz.response;

  const orgId = authz.org.orgId;
  const supabase = await createClient();

  const [
    fornecedoresRes,
    obrigacoesRes,
    contratosRes,
    ativosRes,
    entregasRes,
    sociosRes,
    atosRes,
    contasRes,
    planosRes,
  ] = await Promise.all([
    lerConjunto((inicio, fim) =>
      supabase
        .from("erp_suppliers")
        .select("id, legal_name, is_active", { count: "exact" })
        .eq("organization_id", orgId)
        .order("id")
        .range(inicio, fim),
    ),
    lerConjunto((inicio, fim) =>
      supabase
        .from("erp_tax_obligations")
        .select("id, title, due_date, amount_cents, currency, status", { count: "exact" })
        .eq("organization_id", orgId)
        .order("id")
        .range(inicio, fim),
    ),
    lerConjunto((inicio, fim) =>
      supabase
        .from("erp_contracts")
        .select("id, title, end_date, renewal_notice_days, status", { count: "exact" })
        .eq("organization_id", orgId)
        .order("id")
        .range(inicio, fim),
    ),
    lerConjunto((inicio, fim) =>
      supabase
        .from("erp_assets")
        .select("id, name, renewal_date, status", { count: "exact" })
        .eq("organization_id", orgId)
        .order("id")
        .range(inicio, fim),
    ),
    lerConjunto((inicio, fim) =>
      supabase
        .from("erp_deliveries")
        .select("id, title, due_date, status", { count: "exact" })
        .eq("organization_id", orgId)
        .order("id")
        .range(inicio, fim),
    ),
    lerConjunto((inicio, fim) =>
      supabase
        .from("erp_corporate_partners")
        .select("id, equity_percent, is_active", { count: "exact" })
        .eq("organization_id", orgId)
        .order("id")
        .range(inicio, fim),
    ),
    lerConjunto((inicio, fim) =>
      supabase
        .from("erp_corporate_acts")
        .select("id, status", { count: "exact" })
        .eq("organization_id", orgId)
        .order("id")
        .range(inicio, fim),
    ),
    lerConjunto((inicio, fim) =>
      supabase
        .from("financial_accounts")
        .select("id, name, currency", { count: "exact" })
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .order("name")
        .order("id")
        .range(inicio, fim),
    ),
    lerConjunto((inicio, fim) =>
      supabase
        .from("account_plans")
        .select("id, name, direction", { count: "exact" })
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .order("name")
        .order("id")
        .range(inicio, fim),
    ),
  ]);

  const primeiroErro =
    fornecedoresRes.error ??
    obrigacoesRes.error ??
    contratosRes.error ??
    ativosRes.error ??
    entregasRes.error ??
    sociosRes.error ??
    atosRes.error ??
    contasRes.error ??
    planosRes.error;

  if (primeiroErro) {
    if (primeiroErro.code === "LIMITE") {
      return fail("validation_failed", "O conjunto ultrapassa 10.000 registros. Nenhum total parcial foi exibido.", 422, { requestId });
    }
    if (erroTabelaModuloAusente(primeiroErro)) {
      return fail("module_not_installed", MENSAGEM_MODULO_DESLIGADO, 409, { requestId });
    }
    return fail("internal_error", "Não foi possível carregar o resumo operacional.", 500, {
      requestId,
    });
  }

  let hoje: string;
  try {
    hoje = diaLocal(new Date(), fusoDaOrganizacao(authz.org.timezone));
  } catch {
    return fail("validation_failed", "Confira o fuso horário da organização.", 422, { requestId });
  }
  const atencao = calcularFaixaDeAtencaoOperacional({
    hoje,
    obrigacoes: obrigacoesRes.data ?? [],
    contratos: contratosRes.data ?? [],
    ativos: ativosRes.data ?? [],
    entregas: entregasRes.data ?? [],
  });

  const sociosAtivos = (sociosRes.data ?? []).filter((s) => s.is_active);
  const somaParticipacaoSocietaria = sociosAtivos.reduce(
    (acc, s) => acc + Number(s.equity_percent ?? 0),
    0,
  );

  return ok(
    {
      hoje,
      atencao,
      contagens: {
        fornecedores_ativos: (fornecedoresRes.data ?? []).filter((f) => f.is_active).length,
        obrigacoes_abertas: (obrigacoesRes.data ?? []).filter(
          (o) => o.status === "pendente" || o.status === "provisionada",
        ).length,
        contratos_ativos: (contratosRes.data ?? []).filter((c) => c.status === "ativo").length,
        ativos_ativos: (ativosRes.data ?? []).filter((a) => a.status === "ativo").length,
        entregas_em_aberto: (entregasRes.data ?? []).filter(
          (e) => e.status !== "entregue" && e.status !== "cancelada",
        ).length,
        socios_ativos: sociosAtivos.length,
        participacao_societaria_pct: Number(somaParticipacaoSocietaria.toFixed(2)),
        atos_vigentes: (atosRes.data ?? []).filter((a) => a.status === "vigente").length,
      },
      fornecedores_opcoes: (fornecedoresRes.data ?? [])
        .filter((f) => f.is_active)
        .map((f) => ({ id: f.id, legal_name: f.legal_name })),
      contas_financeiras: contasRes.data ?? [],
      planos_saida: (planosRes.data ?? []).filter((p) => p.direction === "out"),
    },
    { requestId },
  );
}
