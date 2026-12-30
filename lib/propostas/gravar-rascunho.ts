import type { SupabaseClient } from "@supabase/supabase-js";

import type { ItemResolvido } from "@/lib/propostas/itens";

type Rascunho = {
  id: string;
  revision: number;
  total_cents: number;
  [campo: string]: unknown;
};

type Resultado =
  | { ok: true; proposta: Rascunho; itens: (ItemResolvido & { id: string })[] }
  | { ok: false; conflito: boolean; recusa?: "unico" | "catalogo"; incompleto?: true };

/** O banco só troca os itens se conseguir gravar a mesma revisão do rascunho. */
export async function gravarRascunho(
  db: SupabaseClient,
  organizacao: string,
  anterior: { id: string; revision: number } | null,
  dados: Record<string, unknown>,
  itens: ItemResolvido[] | null,
): Promise<Resultado> {
  const { data, error } = await db.rpc("fn_proposta_gravar_rascunho", {
    p_org: organizacao,
    p_id: anterior?.id ?? null,
    p_revision: anterior?.revision ?? null,
    p_dados: dados,
    p_itens: itens,
  });
  if (error) {
    if (error.code === "23505") return { ok: false, conflito: true, recusa: "unico" };
    if (error.code === "40001" && error.message === "catalogo_da_proposta_mudou") {
      return { ok: false, conflito: true, recusa: "catalogo" };
    }
    return { ok: false, conflito: error.code === "40001" };
  }
  if (!data) {
    return anterior ? { ok: false, conflito: true } : { ok: false, conflito: false, incompleto: true };
  }
  if (!data.proposal?.id || !Number.isSafeInteger(data.proposal.revision) || !Array.isArray(data.items)) {
    return { ok: false, conflito: false, incompleto: true };
  }
  return { ok: true, proposta: data.proposal, itens: data.items };
}
