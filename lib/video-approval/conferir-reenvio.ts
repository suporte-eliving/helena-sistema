import type { SupabaseClient } from "@supabase/supabase-js";

import { CONFERIR_ENVIO } from "@/lib/video-approval/confirmacao";

// Não limpar uma pendência de envio com a própria reaprovação. Uma falha
// definitiva isolada, sem destino em voo, continua elegível para nova tentativa.
export async function videosAConferir(
  db: SupabaseClient,
  orgId: string,
  videos: readonly { id: string; status: string; last_error?: string | null }[],
): Promise<Set<string> | null> {
  const bloqueados = new Set<string>();
  const consultar: string[] = [];
  for (const video of videos) {
    if (video.last_error?.startsWith(CONFERIR_ENVIO)) bloqueados.add(video.id);
    else if (video.status === "failed" || video.status === "rejected") consultar.push(video.id);
  }
  // Limitar também o comprimento do filtro in() em lotes grandes.
  for (let i = 0; i < consultar.length; i += 75) {
    const ids = consultar.slice(i, i + 75);
    const { data, count, error } = await db.from("social_publish_jobs")
      .select("organization_id, video_id, status, error_message", { count: "exact" })
      .eq("organization_id", orgId)
      .in("video_id", ids);
    if (error || !data || count !== data.length) return null;
    for (const job of data) {
      if (job.organization_id !== orgId || !ids.includes(job.video_id)) return null;
      if (job.status === "submitting" || job.status === "submitted" ||
          job.error_message?.startsWith(CONFERIR_ENVIO)) {
        bloqueados.add(job.video_id);
      }
    }
  }
  return bloqueados;
}
