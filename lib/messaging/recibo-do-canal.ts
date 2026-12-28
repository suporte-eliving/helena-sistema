import { falhaAntesDoCanal } from "@/lib/propostas/falha-de-envio";

/** A rota pode criar uma mensagem sem que o canal tenha confirmado o envio. */
export type ReciboDoCanal = {
  id?: string;
  conversation_id?: string;
  status?: string;
  error_code?: string | null;
  external_id?: string | null;
};

export function resultadoDoEnvio(mensagem: ReciboDoCanal | null | undefined, conversa: string) {
  if (typeof mensagem?.id !== "string" || !mensagem.id.trim() || mensagem.conversation_id !== conversa) {
    return "invalido";
  }
  switch (mensagem.status) {
    case "sent":
    case "delivered":
    case "read":
      return "enviado";
    case "queued":
      return "fila";
    case "failed":
      if (falhaAntesDoCanal(mensagem.error_code, mensagem.external_id)) return "recusado";
      return "incerto";
    default:
      return "incerto";
  }
}

export function acaoDoEstudio(resultado: ReturnType<typeof resultadoDoEnvio>) {
  switch (resultado) {
    case "enviado": return "estudio.whatsapp_sent";
    case "fila": return "estudio.whatsapp_queued";
    case "recusado": return "estudio.whatsapp_rejected";
    default: return "estudio.whatsapp_unconfirmed";
  }
}
