import type { SupabaseClient } from "@supabase/supabase-js";
import { CONFERIR_ENVIO } from "./confirmacao";
import type { SocialVideoQueueRecord } from "./types";

type Destino = { status: string; published_at: string | null; error_message: string | null };
type Video = Pick<SocialVideoQueueRecord, "status" | "published_at" | "last_error">;

/** A publicação parcial pode concluir os destinos restantes pela aprovação.
 * Este bloqueio se aplica à edição, reprovação e exclusão do registro. */
export function bloqueioDaEdicao(video: Video, destinos: readonly Destino[]) {
  if (video.status === "published" || video.published_at) return "publicado";
  if (video.status === "publishing" || video.last_error?.startsWith(CONFERIR_ENVIO) ||
      destinos.some((d) => d.status === "submitting" || d.status === "submitted" ||
        d.error_message?.startsWith(CONFERIR_ENVIO))) return "conferir";
  if (destinos.some((d) => d.status === "published" || d.published_at)) return "parcial";
  return null;
}

const indisponivel = {
  ok: false, status: 500, code: "internal_error",
  message: "Não foi possível conferir os envios anteriores.",
} as const;
const conflito = {
  ok: false, status: 409, code: "state_conflict",
  message: "O vídeo mudou. Atualize a fila antes de continuar.",
} as const;
const protegido = {
  ...conflito,
  message: "Este vídeo tem uma publicação em andamento ou registrada. Confira os destinos na fila.",
} as const;

/** Nunca desfazer o vínculo com entregas. O publicador precisa reservar
 * o vídeo antes de atuar, então a condição de versão fecha a janela entre
 * a consulta de destinos e a mutação. Null é exclusão solicitada pelo usuário. */
export async function alterarVideoDaFila(
  admin: SupabaseClient, orgId: string, id: string, patch: Record<string, unknown> | null,
  versao?: string,
) {
  const { data: video, error: erroVideo } = await admin.from("social_video_queue")
    .select("id, organization_id, status, published_at, last_error, updated_at")
    .eq("id", id).eq("organization_id", orgId).maybeSingle();
  if (erroVideo) return indisponivel;
  if (!video || video.id !== id || video.organization_id !== orgId) {
    return { ok: false, status: 404, code: "not_found", message: "Vídeo não encontrado nesta organização." } as const;
  }
  if (!video.updated_at || (versao !== undefined && video.updated_at !== versao)) return conflito;
  if (bloqueioDaEdicao(video, [])) return protegido;
  if (!["pending_approval", "scheduled", "approved", "failed", "rejected"].includes(video.status)) return conflito;

  const { data, error, count } = await admin.from("social_publish_jobs")
    .select("organization_id, video_id, status, error_message, published_at, external_post_id, permalink", { count: "exact" })
    .eq("organization_id", orgId).eq("video_id", id);
  if (error || !data || count !== data.length ||
      data.some((d) => d.organization_id !== orgId || d.video_id !== id)) return indisponivel;
  if (bloqueioDaEdicao(video, data) || data.some((d) => !["failed", "queued"].includes(d.status)) ||
      (!patch && data.some((d) => d.external_post_id || d.permalink))) return protegido;

  const fila = admin.from("social_video_queue");
  const escrita = patch ? fila.update(patch) : fila.delete();
  const { data: recibo, error: erro } = await escrita
    .eq("id", id).eq("organization_id", orgId)
    .eq("status", video.status).eq("updated_at", video.updated_at)
    .select("*").maybeSingle();
  if (erro) {
    return { ...indisponivel, message: "Não foi possível confirmar a alteração. Atualize a fila." };
  }
  if (!recibo) return conflito;
  if (recibo.id !== id || recibo.organization_id !== orgId ||
      (patch?.status !== undefined && recibo.status !== patch.status)) return indisponivel;
  return { ok: true, item: recibo as SocialVideoQueueRecord } as const;
}
