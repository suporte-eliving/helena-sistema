import type { SupabaseClient } from "@supabase/supabase-js";

import { conferirPlanoDoLancamento } from "@/lib/financeiro/plano-do-lancamento";

type Resultado =
  | { ok: true; versao?: string }
  | { ok: false; codigo: "validation_failed" | "conflict" | "not_found" | "internal_error"; mensagem: string };

const falha = {
  ok: false,
  codigo: "internal_error",
  mensagem: "Não foi possível conferir o plano de contas.",
} as const;

export const AVISO_CLASSIFICACAO_ALTERADA =
  "O cadastro mudou. Atualize a lista antes de salvar.";

/** Apenas a troca efetiva de direção precisa consultar os vínculos, inclusive os históricos. */
async function conferirVinculos(
  db: SupabaseClient,
  orgId: string,
  planoId: string,
): Promise<Resultado> {
  for (const tabela of [
    "financial_entries",
    "recurring_entries",
    "financial_budgets",
    "erp_tax_obligations",
    "payment_webhook_endpoints",
  ] as const) {
    // A sessão manager pode consultar o id do gateway, sem expor os campos privados.
    const { data, error } = await db.from(tabela)
      .select("id")
      .eq("organization_id", orgId)
      .eq("account_plan_id", planoId)
      .limit(1);
    if (error) {
      if (tabela === "erp_tax_obligations" && (error.code === "42P01" || error.code === "PGRST205")) continue;
      return falha;
    }
    if (!Array.isArray(data)) return falha;
    if (data.length) {
      return {
        ok: false,
        codigo: "conflict",
        mensagem: "Este plano já está em uso. Crie outro plano para mudar a direção.",
      };
    }
  }
  return { ok: true };
}

/** Valida o estado que resultará da alteração, sem transformar omissão em limpeza. */
export async function conferirPlanoDoCatalogo(
  db: SupabaseClient,
  orgId: string,
  tipo: string,
  campos: Record<string, unknown>,
  id: string | undefined,
): Promise<Resultado> {
  let planoId = campos.account_plan_id;
  let direcao = campos.direction;
  let versao: string | undefined;
  if (tipo === "planos_de_conta" && id && direcao !== undefined) {
    const { data, error } = await db.from("account_plans")
      .select("id, organization_id, direction, updated_at")
      .eq("organization_id", orgId).eq("id", id).maybeSingle();
    if (error) return falha;
    if (!data) return { ok: false, codigo: "not_found", mensagem: "Não encontrado." };
    if (data.organization_id !== orgId || data.id !== id || !data.updated_at) return falha;
    if (direcao !== data.direction) {
      const vinculos = await conferirVinculos(db, orgId, id);
      if (!vinculos.ok) return vinculos;
    }
    return { ok: true, versao: data.updated_at };
  }
  if (tipo !== "recorrencias") return { ok: true };
  if (id) {
    // É possível pausar e corrigir partes não relacionadas de um molde legado.
    if (direcao === undefined && planoId === undefined && campos.is_active !== true) return { ok: true };
    const { data, error } = await db.from("recurring_entries")
      .select("id, organization_id, direction, account_plan_id, updated_at")
      .eq("organization_id", orgId).eq("id", id).maybeSingle();
    if (error) return falha;
    if (!data) return { ok: false, codigo: "not_found", mensagem: "Não encontrado." };
    if (data.organization_id !== orgId || data.id !== id || !data.updated_at) return falha;
    versao = data.updated_at;
    if (planoId === undefined) planoId = data.account_plan_id;
    if (direcao === undefined) direcao = data.direction;
    if (planoId === undefined) return falha;
  }
  if (planoId != null && typeof planoId !== "string") return falha;
  const recusa = await conferirPlanoDoLancamento(db, orgId, planoId, direcao);
  if (recusa) return { ok: false, ...recusa };
  return { ok: true, versao };
}
