import type { SupabaseClient } from "@supabase/supabase-js";

type RecusaConta = {
  codigo: "validation_failed" | "internal_error";
  mensagem: string;
};

/** A moeda de um lançamento não pode virar saldo de outra unidade. */
export async function conferirContaDoLancamento(
  db: SupabaseClient,
  orgId: string,
  contaId: string | null,
  moeda: string | null,
): Promise<RecusaConta | null> {
  if (!contaId || !moeda) {
    return { codigo: "validation_failed", mensagem: "Confira a conta e a moeda do lançamento." };
  }
  const { data, error } = await db
    .from("financial_accounts")
    .select("currency")
    .eq("id", contaId)
    .eq("organization_id", orgId)
    .eq("is_active", true)
    .maybeSingle();
  if (error) {
    return { codigo: "internal_error", mensagem: "Não foi possível conferir a conta financeira." };
  }
  if (!data || data.currency !== moeda) {
    return { codigo: "validation_failed", mensagem: "Escolha uma conta ativa na moeda do lançamento." };
  }
  return null;
}

/** Trocas de conta e reativações conservam a unidade original do molde. */
export async function conferirAlteracaoDeRecorrencia(
  db: SupabaseClient,
  orgId: string,
  id: string,
  contaId?: string,
): Promise<RecusaConta | { codigo: "not_found"; mensagem: string } | null> {
  const { data, error } = await db
    .from("recurring_entries")
    .select("currency, account_id")
    .eq("id", id)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error) {
    return { codigo: "internal_error", mensagem: "Não foi possível conferir a recorrência." };
  }
  if (!data) return { codigo: "not_found", mensagem: "Não encontrado." };
  return conferirContaDoLancamento(db, orgId, contaId ?? data.account_id, data.currency);
}
