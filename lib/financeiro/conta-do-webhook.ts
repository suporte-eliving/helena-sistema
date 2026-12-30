import type { SupabaseClient } from "@supabase/supabase-js";

import { MOEDAS_SERVIDAS } from "@/lib/money";

// Espelha a normalização de recebimentos. A moeda efetiva de cada cobrança
// continua sendo conferida no webhook, inclusive nos provedores com mais de uma moeda.
export function moedaAceitaNoGateway(provedor: string, moeda?: string | null): boolean {
  if (!MOEDAS_SERVIDAS.some((codigo) => codigo === moeda)) return false;
  if (provedor === "pagseguro" || provedor === "asaas") return moeda === "BRL";
  return provedor === "generic" || provedor === "stripe" || provedor === "mercadopago";
}

// Atendimento novo e reativação têm os mesmos requisitos do lançamento.
// Uma configuração legada pode ser desligada sem consertar primeiro o cadastro.
export async function validarDestinoDoWebhook(
  admin: SupabaseClient,
  orgId: string,
  contaId: string,
  planoId: string | null | undefined,
  provedor: string,
  somenteVinculo = false,
) {
  const [conta, plano] = await Promise.all([
    admin.from("financial_accounts").select("id, is_active, currency")
      .eq("organization_id", orgId).eq("id", contaId).maybeSingle(),
    planoId
      ? admin.from("account_plans").select("id, is_active, direction")
          .eq("organization_id", orgId).eq("id", planoId).maybeSingle()
      : null,
  ]);
  if (conta.error || plano?.error) {
    return { code: "internal_error", message: "Não foi possível carregar os webhooks financeiros.", status: 500 };
  }
  if (!conta.data || conta.data.id !== contaId) {
    return { code: "validation_failed", message: "Conta financeira inválida para esta organização.", status: 422 };
  }
  if (planoId && plano?.data?.id !== planoId) {
    return { code: "validation_failed", message: "Plano de contas inválido para esta organização.", status: 422 };
  }
  if (somenteVinculo) return null;
  if (conta.data.is_active !== true || !moedaAceitaNoGateway(provedor, conta.data.currency)) {
    return { code: "validation_failed", message: "Escolha uma conta ativa com moeda compatível com o provedor.", status: 422 };
  }
  if (planoId && (plano?.data?.is_active !== true || plano?.data?.direction !== "in")) {
    return { code: "validation_failed", message: "Escolha uma categoria de entrada ativa.", status: 422 };
  }
  return null;
}
