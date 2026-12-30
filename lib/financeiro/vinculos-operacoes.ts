import type { SupabaseClient } from "@supabase/supabase-js";

export const AVISO_OBRIGACAO =
  "Este lançamento está ligado a uma obrigação. Abra a aba Obrigações e Impostos em Operações.";

// O módulo é opcional. Falha de consulta não pode liberar um lançamento vinculado.
export async function lancamentosComObrigacao(
  supabase: SupabaseClient,
  orgId: string,
  ids: string[],
): Promise<Set<string> | null> {
  const vinculados = new Set<string>();
  for (let inicio = 0; inicio < ids.length; inicio += 80) {
    const lote = ids.slice(inicio, inicio + 80);
    const consulta = supabase
      .from("erp_tax_obligations")
      .select("financial_entry_id")
      .eq("organization_id", orgId);
    const { data, error } =
      lote.length === 1
        ? await consulta.eq("financial_entry_id", lote[0]!).limit(1)
        : await consulta.in("financial_entry_id", lote);
    if (error) {
      if (inicio === 0 && (error.code === "42P01" || error.code === "PGRST205")) return vinculados;
      return null;
    }
    if (!data) return null;
    for (const item of data) {
      if (item.financial_entry_id) vinculados.add(item.financial_entry_id);
    }
  }
  return vinculados;
}
