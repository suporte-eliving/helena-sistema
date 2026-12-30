import type { SupabaseClient } from "@supabase/supabase-js";

import { ALVO_DE_VINCULO_DA_COMANDA, VINCULO_DE_COMANDA_NO_GANHO } from "./comanda-do-ganho";

/**
 * A entrada do gateway já existe. O consumidor de lead.won lê o interruptor
 * novamente ao processar a fila, possivelmente em outro momento. Não depende
 * da moeda, do valor ou do estado momentâneo do módulo para tomar esta decisão.
 */
export async function settingsParaGanhoPorPagamento(
  db: SupabaseClient,
  orgId: string,
  funilId: string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await db.from("crm_pipelines").select("settings")
    .eq("organization_id", orgId).eq("id", funilId).eq("is_archived", false).maybeSingle();
  const settings: unknown = data?.settings;
  if (error || !settings || typeof settings !== "object" || Array.isArray(settings)) return null;
  const campos = settings as Record<string, unknown>;
  // Mesmo critério de comanda-do-ganho.handler. A string "true" não ativa a opção.
  return campos.comanda_no_ganho === true ? null : campos;
}

/** O vínculo sobrevive à desativação da opção do funil. Sua existência
 * exige conferência. Ele não demonstra que a cobrança pagou aquela venda. */
export async function semComandaDoGanho(
  db: SupabaseClient,
  orgId: string,
  leadId: string,
): Promise<boolean> {
  const { count, error } = await db.from("crm_lead_links")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId).eq("lead_id", leadId)
    .eq("target_kind", ALVO_DE_VINCULO_DA_COMANDA)
    .eq("link_kind", VINCULO_DE_COMANDA_NO_GANHO);
  return !error && count === 0;
}
