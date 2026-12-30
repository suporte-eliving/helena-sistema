import type { SupabaseClient } from "@supabase/supabase-js";

type RecusaPlano = {
  codigo: "validation_failed" | "internal_error";
  mensagem: string;
};

/** O seletor de classificação da DRE só oferece planos ativos da mesma direção. */
export async function conferirPlanoDoLancamento(
  db: SupabaseClient,
  orgId: string,
  planoId: string | null | undefined,
  direcao: unknown,
): Promise<RecusaPlano | null> {
  // É permitido deixar sem plano ou retirar uma classificação antiga para corrigi-la.
  if (planoId == null) return null;
  const { data, error } = await db
    .from("account_plans")
    .select("id, organization_id, direction, is_active")
    .eq("organization_id", orgId)
    .eq("id", planoId)
    .maybeSingle();
  if (error) {
    return { codigo: "internal_error", mensagem: "Não foi possível conferir o plano de contas." };
  }
  if (
    !data ||
    data.id !== planoId ||
    data.organization_id !== orgId ||
    data.is_active !== true ||
    (direcao !== "in" && direcao !== "out") ||
    data.direction !== direcao
  ) {
    return {
      codigo: "validation_failed",
      mensagem: "Escolha um plano ativo desta empresa compatível com a entrada ou saída.",
    };
  }
  return null;
}
