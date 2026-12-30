import { postTargetSchema, type PostTargetSelection } from "@/lib/channels/marketing/contracts";
import { lerConjunto } from "@/lib/operacoes/paginas";
import type { createAdminClient } from "@/lib/supabase/admin";

type Linha = Record<string, unknown>;
type Agendamento = {
  id: string;
  status: string;
  revision: number;
  approved: boolean;
  quando: string | null;
  alvos: PostTargetSelection[];
};

export function instante(value: unknown): string | null {
  if (typeof value !== "string" || !/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** A fila de imagens informa os destinos que usam a foto. O calendário confere a postagem inteira. */
export function agendamento(orgId: string, post: Agendamento, entregas: Linha[]) {
  const pendente = { scheduledFor: null, requiresReconciliation: true };
  if (post.status === "unknown") return pendente;
  if (post.status !== "scheduled") return { scheduledFor: null, requiresReconciliation: false };
  if (!post.quando || !post.approved || !post.alvos.length) return pendente;
  for (const alvo of post.alvos) {
    const candidatas = entregas.filter((r) =>
      r.organization_id === orgId && r.post_id === post.id && r.revision === post.revision &&
      r.connection_id === alvo.connection_id && r.destination_id === alvo.destination_id &&
      r.platform === alvo.platform && r.provider === alvo.provider);
    const fila = candidatas[0];
    if (candidatas.length !== 1 || fila?.status !== "queued" || instante(fila.scheduled_for) !== post.quando) {
      return pendente;
    }
  }
  return { scheduledFor: post.quando, requiresReconciliation: false };
}

export function agendamentoDoCalendario(post: Linha, entregas: Linha[]) {
  const alvos: PostTargetSelection[] = [];
  if (post.status === "scheduled" && Array.isArray(post.targets)) {
    for (const alvo of post.targets) {
      const lido = postTargetSchema.safeParse(alvo);
      if (!lido.success) return { scheduledFor: null, requiresReconciliation: true };
      alvos.push(lido.data);
    }
  }
  return agendamento(String(post.organization_id), {
    id: String(post.id),
    status: String(post.status),
    revision: Number(post.revision),
    approved: post.entry_kind === "post" && Number.isSafeInteger(post.revision) &&
      post.approved_revision === post.revision,
    quando: instante(post.scheduled_for),
    alvos,
  }, entregas);
}

/** Lotes de IDs curtos para não exceder a URL do PostgREST. Nenhuma outra empresa entra no mapa. */
export async function lerEntregasDoCalendario(
  db: ReturnType<typeof createAdminClient>,
  empresas: string[],
  posts: Linha[],
  finalidade: "agenda" | "historico" = "agenda",
) {
  const orgPorId = new Map<string, string>();
  for (const post of posts) {
    if (typeof post.id !== "string" || typeof post.organization_id !== "string" ||
        !empresas.includes(post.organization_id) || orgPorId.has(post.id)) {
      throw new Error("Não foi possível confirmar as postagens do calendário.");
    }
    orgPorId.set(post.id, post.organization_id);
  }
  const entregas = new Map<string, Linha[]>();
  // O detalhe aberto pela fila de imagens também precisa dos comprovantes por rede.
  // Não encaminhar o corpo da API nem o erro bruto do provedor para o navegador.
  // Cada select precisa de uma lista literal para o PostgREST inferir as colunas.
  const camposAgenda =
    "id,organization_id,post_id,revision,connection_id,destination_id,platform,provider,status,scheduled_for,created_at,confirmed_at,submitted_at,updated_at";
  const camposHistorico =
    `${camposAgenda},attempt_count,next_attempt_at,remote_id,permalink,error_code,last_checked_at` as const;
  const ids = [...orgPorId.keys()];
  for (let i = 0; i < ids.length; i += 80) {
    const lote = ids.slice(i, i + 80);
    const tabela = db.from("marketing_deliveries");
    const selecao = finalidade === "historico"
      ? tabela.select(camposHistorico, { count: "exact" })
      : tabela.select(camposAgenda, { count: "exact" });
    const consulta = selecao
      .in("organization_id", empresas).in("post_id", lote)
      .order("created_at").order("id");
    const { data, error } = await lerConjunto<{ id: string; post_id: string; organization_id: string }>(
      (inicio, fim) => consulta.range(inicio, fim),
    );
    if (error) throw new Error("Não foi possível conferir as entregas do calendário.");
    for (const linha of data) {
      const id = String(linha.post_id);
      if (!lote.includes(id) || orgPorId.get(id) !== linha.organization_id) {
        throw new Error("A entrega não corresponde à empresa da postagem.");
      }
      const grupo = entregas.get(id) ?? [];
      grupo.push(linha);
      entregas.set(id, grupo);
    }
  }
  return entregas;
}
