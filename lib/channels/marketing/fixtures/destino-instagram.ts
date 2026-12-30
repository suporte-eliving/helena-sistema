import type { WorkflowTarget } from "../workflow-model";

/** Alvo de teste para fila, agendamento e aprovação, sem conectar uma conta. */
export function destinoInstagramDeTeste(conexao: string, perfil: string) {
  return {
    connection_id: conexao,
    destination_id: perfil,
    platform: "instagram",
    provider: "zernio",
  } as const satisfies WorkflowTarget;
}
