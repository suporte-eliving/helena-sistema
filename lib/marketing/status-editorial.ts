/** Converte códigos dos filtros e telas antigos para os gravados em marketing_posts. */
export function statusEditorialNoBanco(status: string): string {
  switch (status) {
    case "canceled": return "cancelled";
    case "publishing": return "processing";
    case "partially_failed": return "partial";
    case "reconciling": return "unknown";
    default: return status;
  }
}

/** O cancelamento da RPC conserva a revisão. Uma resposta sem linha não confirma a ação. */
export function confirmaCancelamento(
  recibo: unknown, orgId: string, postId: string, revisao: number, horarioAnterior?: string,
): boolean {
  if (!recibo || typeof recibo !== "object" || Array.isArray(recibo)) return false;
  const linha = recibo as Record<string, unknown>;
  return linha.id === postId && linha.organization_id === orgId &&
    linha.revision === revisao && linha.status === "cancelled" &&
    (horarioAnterior === undefined || (temInstante(linha.updated_at) &&
      mesmoInstante(linha.scheduled_for, horarioAnterior)));
}

/** Uma reserva só confirma o horário da revisão aprovada na mesma empresa. */
export function confirmaAgendamento(
  recibo: unknown, orgId: string, postId: string, revisao: number, horario: unknown,
): boolean {
  if (!recibo || typeof recibo !== "object" || Array.isArray(recibo) ||
      typeof horario !== "string") return false;
  const linha = recibo as Record<string, unknown>;
  return linha.id === postId && linha.organization_id === orgId && linha.status === "scheduled" &&
    linha.revision === revisao && linha.approved_revision === revisao &&
    temInstante(linha.updated_at) && mesmoInstante(linha.scheduled_for, horario);
}

export type ReservaEditorial = { expectedScheduledFor: string; expectedUpdatedAt: string };

// A versão do PostgreSQL tem microssegundos. Date.parse sozinho descartaria os três últimos.
function chaveTemporal(data: unknown): string | null {
  if (typeof data !== "string") return null;
  const partes = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d{1,6}))?(?:Z|[+-]\d\d:\d\d)$/i.exec(data);
  if (!partes) return null;
  const ms = Date.parse(data);
  if (!Number.isFinite(ms)) return null;
  return String(ms) + ":" + (partes[1] ?? "").padEnd(6, "0").slice(3);
}

export function temInstante(data: unknown): data is string {
  return chaveTemporal(data) !== null;
}

function mesmoInstante(a: unknown, b: unknown): boolean {
  const chave = chaveTemporal(a);
  return chave !== null && chave === chaveTemporal(b);
}

/** A versão esperada vem da aba. Para o PATCH anterior, sem os dois campos,
 * a proteção cobre no mínimo o intervalo entre leitura e gravação na API. */
export function reservaConferida(
  post: Record<string, unknown>, org: string, id: string, revisao: number,
  exibida: Partial<ReservaEditorial> | null,
): ReservaEditorial | null {
  if (post.id !== id || post.organization_id !== org || post.revision !== revisao ||
      post.status !== "scheduled" || !temInstante(post.scheduled_for) || !temInstante(post.updated_at)) return null;
  if (exibida && (!mesmoInstante(post.scheduled_for, exibida.expectedScheduledFor) ||
      !mesmoInstante(post.updated_at, exibida.expectedUpdatedAt))) return null;
  return { expectedScheduledFor: post.scheduled_for, expectedUpdatedAt: post.updated_at };
}
