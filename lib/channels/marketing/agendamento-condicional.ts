import type { SupabaseClient } from "@supabase/supabase-js";

import { type ReservaEditorial, temInstante } from "@/lib/marketing/status-editorial";

import { utcIsoToLocalDateTime } from "./contracts";

/** Em caso de conflito não há segunda chamada ou retorno ao comando sem trava. */
export async function executarAgendamentoCondicional(
  db: SupabaseClient, pedido: {
    p_org: string; p_actor: string | null; p_id: string; p_revision: number;
    p_command: string; p_payload: Record<string, unknown>;
  },
  anterior: ReservaEditorial | null | undefined,
) {
  if (!anterior || !temInstante(anterior.expectedScheduledFor) || !temInstante(anterior.expectedUpdatedAt) ||
      !pedido.p_actor || !["cancel", "reschedule", "cancel_and_save"].includes(pedido.p_command) ||
      (pedido.p_command === "cancel_and_save" && pedido.p_payload.confirm_cancel !== true)) {
    return { data: null, error: { code: "P0001", message: "A postagem mudou. Atualize a página e confira a revisão antes de continuar." } };
  }
  return db.rpc("fn_marketing_agendamento_condicional", {
    ...pedido,
    p_expected_status: "scheduled",
    p_scheduled_for: anterior.expectedScheduledFor,
    p_updated_at: anterior.expectedUpdatedAt,
    p_payload: pedido.p_command === "cancel" ? { confirm_cancel: true } : pedido.p_payload,
  });
}

/** O cliente anterior pode enviar só UTC. Preserva segundos ao gerar a hora local da RPC. */
export function localDaReserva(utc: string, fuso: string): string {
  const segundos = new Date(utc).toISOString().slice(17, 19);
  return utcIsoToLocalDateTime(utc, fuso) + (segundos === "00" ? "" : ":" + segundos);
}
