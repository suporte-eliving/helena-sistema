import type { SupabaseClient } from "@supabase/supabase-js";
import { emitLeadActivity, type EmitLeadActivityInput } from "@/lib/leads/activity-emitter";
import { registraFalhaDeAtividade } from "@/lib/leads/activity-write-failure";
import { logger } from "@/lib/logger";

/** O cartão já mudou. Se a timeline falhar, registrar o fato sem repetir a
 * operação nem copiar a mensagem do banco ou os dados do cliente para o alerta. */
export async function registrarAtividadeNewLauncher(
  db: SupabaseClient,
  input: EmitLeadActivityInput,
  origem: "newlauncher.webhook" | "newlauncher.cron" = "newlauncher.webhook",
): Promise<void> {
  try {
    if ((await emitLeadActivity(db, input)).ok) return;
  } catch {
    // Uma interrupção de transporte também exige o aviso, sem uma segunda escrita.
  }
  try {
    await registraFalhaDeAtividade(db, {
      organizationId: input.organizationId,
      leadId: input.leadId,
      tipo: input.type,
      origem,
      erro: "activity_insert_failed",
    });
  } catch {
    logger.warn("[newlauncher] falha ao registrar alerta da timeline", { origem, tipo: input.type });
  }
}
