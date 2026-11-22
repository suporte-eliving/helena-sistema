import type { SupabaseClient } from "@supabase/supabase-js";

import { consultarMetricasPostsSociaisCrm } from "@/lib/channels/social/publicacao";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";

export interface ResumoSincronizacaoMetricasVideos {
  orgsProcessadas: number;
  videosAtualizados: number;
  jobsConsultados: number;
  erros: number;
}

function extrairVideoIdDeQueryOuUtm(
  utmRaw: unknown,
  queryRaw: string | null | undefined,
): string | null {
  if (utmRaw && typeof utmRaw === "object" && !Array.isArray(utmRaw)) {
    const content = (utmRaw as Record<string, unknown>).utm_content;
    if (typeof content === "string" && /^[0-9a-f-]{36}$/i.test(content.trim())) {
      return content.trim().toLowerCase();
    }
  }
  if (typeof queryRaw === "string" && queryRaw.includes("utm_content=")) {
    try {
      const sp = new URLSearchParams(queryRaw.replace(/^\?/, ""));
      const candidato = sp.get("utm_content")?.trim() ?? "";
      if (/^[0-9a-f-]{36}$/i.test(candidato)) {
        return candidato.toLowerCase();
      }
    } catch {
      // ignora query malformada
    }
  }
  return null;
}

export async function sincronizarMetricasVideosDaOrg(
  admin: SupabaseClient,
  orgId: string,
): Promise<{ videosAtualizados: number; jobsConsultados: number }> {
  const { data: jobsData, error: jobsErr } = await admin
    .from("social_publish_jobs")
    .select("id, video_id, platform, account_id, external_post_id, status")
    .eq("organization_id", orgId)
    .in("status", ["published", "submitted"])
    .not("external_post_id", "is", null)
    .order("published_at", { ascending: false, nullsFirst: false })
    .limit(100);

  if (jobsErr) {
    throw new Error(`Falha ao ler jobs publicados: ${jobsErr.message}`);
  }

  const jobs = (jobsData ?? []) as Array<{
    id: string;
    video_id: string;
    platform: string;
    account_id: string;
    external_post_id: string | null;
    status: string;
  }>;

  const postIdsUnicos = [
    ...new Set(
      jobs
        .map((j) => j.external_post_id?.trim() ?? "")
        .filter((id) => id.length > 0),
    ),
  ];

  const metricasPorPost =
    postIdsUnicos.length > 0
      ? await consultarMetricasPostsSociaisCrm(admin, orgId, postIdsUnicos)
      : new Map();

  const agoraIso = new Date().toISOString();
  const acumuladoPorVideo = new Map<
    string,
    {
      views: number;
      likes: number;
      comments: number;
      shares: number;
      saves: number;
    }
  >();

  for (const job of jobs) {
    if (!job.external_post_id) continue;
    const chaveExata = `${job.external_post_id}::${job.platform.toLowerCase()}`;
    const metrica =
      metricasPorPost.get(chaveExata) ?? metricasPorPost.get(job.external_post_id) ?? null;
    if (!metrica) continue;

    await admin
      .from("social_publish_jobs")
      .update({
        metrics: {
          views: metrica.views,
          likes: metrica.likes,
          comments: metrica.comments,
          shares: metrica.shares,
          saves: metrica.saves,
          reach: metrica.reach,
          impressions: metrica.impressions,
        },
        updated_at: agoraIso,
      })
      .eq("organization_id", orgId)
      .eq("id", job.id);

    const atual = acumuladoPorVideo.get(job.video_id) ?? {
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
    };
    atual.views += metrica.views;
    atual.likes += metrica.likes;
    atual.comments += metrica.comments;
    atual.shares += metrica.shares;
    atual.saves += metrica.saves;
    acumuladoPorVideo.set(job.video_id, atual);
  }

  // Atribuição exata de leads gerados por vídeo via meta_ads_click_refs / google_ads_click_refs (`utm_content = video_id`)
  const [{ data: metaRefs }, { data: googleRefs }, { data: leadsDaOrg }] = await Promise.all([
    admin
      .from("meta_ads_click_refs")
      .select("contact_id, tracking_link_id, utm, query_raw")
      .eq("organization_id", orgId)
      .not("contact_id", "is", null)
      .limit(1000),
    admin
      .from("google_ads_click_refs")
      .select("contact_id, tracking_link_id, utm, query_raw")
      .eq("organization_id", orgId)
      .not("contact_id", "is", null)
      .limit(1000),
    admin
      .from("crm_leads")
      .select("id, contact_id")
      .eq("organization_id", orgId)
      .not("contact_id", "is", null)
      .limit(2000),
  ]);

  const contatosComLead = new Set(
    ((leadsDaOrg ?? []) as Array<{ contact_id: string | null }>)
      .map((l) => l.contact_id)
      .filter((id): id is string => Boolean(id)),
  );

  const leadsPorVideo = new Map<string, Set<string>>();
  for (const ref of [...(metaRefs ?? []), ...(googleRefs ?? [])] as Array<{
    contact_id: string | null;
    tracking_link_id: string | null;
    utm: unknown;
    query_raw: string | null;
  }>) {
    if (!ref.contact_id || !contatosComLead.has(ref.contact_id)) continue;
    const vid = extrairVideoIdDeQueryOuUtm(ref.utm, ref.query_raw);
    if (!vid) continue;
    const conj = leadsPorVideo.get(vid) ?? new Set<string>();
    conj.add(ref.contact_id);
    leadsPorVideo.set(vid, conj);
  }

  const todosVideosTocados = new Set<string>([
    ...acumuladoPorVideo.keys(),
    ...leadsPorVideo.keys(),
  ]);

  let videosAtualizados = 0;
  for (const videoId of todosVideosTocados) {
    const m = acumuladoPorVideo.get(videoId);
    const leadsCount = leadsPorVideo.get(videoId)?.size ?? 0;

    const patch: Record<string, unknown> = {
      leads_count: leadsCount,
      metrics_updated_at: agoraIso,
      updated_at: agoraIso,
    };
    if (m) {
      patch.views_count = m.views;
      patch.likes_count = m.likes;
      patch.comments_count = m.comments;
      patch.shares_count = m.shares;
      patch.saves_count = m.saves;
    }

    const { error: upErr } = await admin
      .from("social_video_queue")
      .update(patch)
      .eq("organization_id", orgId)
      .eq("id", videoId);

    if (!upErr) {
      videosAtualizados += 1;
    }
  }

  return {
    videosAtualizados,
    jobsConsultados: jobs.length,
  };
}

export async function sincronizarMetricasVideosTodasOrgs(
  admin: SupabaseClient,
): Promise<ResumoSincronizacaoMetricasVideos> {
  const orgsParadas = new Set(await idsDeOrgsParadas(admin));

  const { data: jobsOrgs } = await admin
    .from("social_publish_jobs")
    .select("organization_id")
    .in("status", ["published", "submitted"])
    .not("external_post_id", "is", null)
    .limit(500);

  const orgIds = [
    ...new Set(
      ((jobsOrgs ?? []) as Array<{ organization_id: string }>)
        .map((r) => r.organization_id)
        .filter((id) => Boolean(id) && !orgsParadas.has(id)),
    ),
  ];

  let orgsProcessadas = 0;
  let videosAtualizados = 0;
  let jobsConsultados = 0;
  let erros = 0;

  for (const orgId of orgIds) {
    try {
      const res = await sincronizarMetricasVideosDaOrg(admin, orgId);
      orgsProcessadas += 1;
      videosAtualizados += res.videosAtualizados;
      jobsConsultados += res.jobsConsultados;
    } catch (err) {
      erros += 1;
      logger.warn("[video-approval-metrics] falha ao sincronizar metricas da org", {
        orgId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    orgsProcessadas,
    videosAtualizados,
    jobsConsultados,
    erros,
  };
}
