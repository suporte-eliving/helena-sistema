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
  | { ok: false; conflito: boolean };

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
    return { ok: false, conflito: error.code === "23505" || error.code === "40001" };
  }
  if (!data) return { ok: false, conflito: true };
  if (!data.proposal?.id || !Number.isSafeInteger(data.proposal.revision) || !Array.isArray(data.items)) {
    return { ok: false, conflito: false };
  }
  return { ok: true, proposta: data.proposal, itens: data.items };
}
