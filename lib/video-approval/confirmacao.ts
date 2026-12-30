export const LIMITE_TENTATIVAS = 3;
export const REVER_CONTA = "Confira a conexão e os destinos antes de aprovar o vídeo novamente.";
export const CONFERIR_ENVIO = "Confirmação pendente. Confira a publicação antes de reenviar.";

export function erroSemConfirmacao(jobs: Array<{ error_message: string | null }>) {
  return jobs.find((j) => j.error_message?.startsWith(CONFERIR_ENVIO))?.error_message;
}

interface Agendamento {
  status: string;
  publish_mode: string;
  updated_at: string;
  scheduled_for: string | null;
  next_retry_at: string | null;
  retry_count: number;
  last_error: string | null;
}

export function podeReservarVideo(video: Agendamento, agora: Date): boolean {
  const venceu = (valor: string | null) => Boolean(valor && Date.parse(valor) <= agora.getTime());
  if (!video.updated_at || !Number.isFinite(Date.parse(video.updated_at)) ||
      video.last_error?.startsWith(CONFERIR_ENVIO)) return false;
  if (video.status === "failed") {
    return video.retry_count >= 0 && video.retry_count < LIMITE_TENTATIVAS && venceu(video.next_retry_at);
  }
  if (video.status === "scheduled") return venceu(video.scheduled_for);
  return video.status === "approved" &&
    (video.publish_mode === "immediate" || venceu(video.scheduled_for));
}

/** Um lote não confirma uma conta. Dois resultados compatíveis também não
 * identificam o envio de forma inequívoca. */
export function vincularRecibo<T extends { platform: string; accountId: string; contentType?: string }>(
  itens: readonly T[], plataforma: string, conta: string, tipo: string,
): T | undefined {
  const normalizar = (valor: string) => {
    const limpo = valor.trim().toLowerCase();
    if (limpo === "reels") return "reel";
    if (limpo === "stories") return "story";
    return limpo;
  };
  const aptos = itens.filter((r) => r.platform === plataforma && r.accountId === conta &&
    (!r.contentType || normalizar(r.contentType) === normalizar(tipo)));
  return aptos.length === 1 ? aptos[0] : undefined;
}
