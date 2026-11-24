import type { SupabaseClient } from "@supabase/supabase-js";

import {
  consultarMetricasPostsSociaisCrm,
  type MetricasPostSocialCrm,
} from "@/lib/channels/social/publicacao";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE_REFS = 1000;
const MAX_PAGINAS_REFS = 50;
const CHUNK_CONTACTS_LEADS = 100;

export interface ResumoSincronizacaoMetricasVideos {
  orgsProcessadas: number;
  videosAtualizados: number;
  jobsConsultados: number;
  erros: number;
}

function extrairUuidValido(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim();
  return UUID_RE.test(limpo) ? limpo.toLowerCase() : null;
}

function extrairVideoIdDeObjeto(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  return extrairUuidValido(obj.utm_content) ?? extrairUuidValido(obj.video_id);
}

export function extrairVideoIdDeQueryOuUtm(
  utmRaw: unknown,
  queryRaw: unknown,
): string | null {
  const deUtm = extrairVideoIdDeObjeto(utmRaw);
  if (deUtm) return deUtm;

  const deQueryObj = extrairVideoIdDeObjeto(queryRaw);
  if (deQueryObj) return deQueryObj;

  if (typeof queryRaw === "string") {
    const limpa = queryRaw.trim();
    if (!limpa) return null;

    if (limpa.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(limpa);
        const deJson = extrairVideoIdDeObjeto(parsed);
        if (deJson) return deJson;
      } catch {
        // segue para tentativa como query string
      }
    }

    if (limpa.includes("utm_content=") || limpa.includes("video_id=")) {
      try {
        const sp = new URLSearchParams(limpa.replace(/^\?/, ""));
        return (
          extrairUuidValido(sp.get("utm_content")) ??
          extrairUuidValido(sp.get("video_id"))
        );
      } catch {
        // ignora query malformada
      }
    }
  }
  return null;
}

interface ClickRefMinimo {
  contact_id: string | null;
  tracking_link_id: string | null;
  utm?: unknown;
  query_raw: unknown;
}

async function paginarClickRefs(
  admin: SupabaseClient,
  tabela: "meta_ads_click_refs" | "google_ads_click_refs",
  orgId: string,
  colunas: string,
): Promise<ClickRefMinimo[]> {
  const todos: ClickRefMinimo[] = [];
  for (let pagina = 0; pagina < MAX_PAGINAS_REFS; pagina += 1) {
    const from = pagina * PAGE_SIZE_REFS;
    const to = from + PAGE_SIZE_REFS - 1;
    const { data, error } = await admin
      .from(tabela)
      .select(colunas)
      .eq("organization_id", orgId)
      .not("contact_id", "is", null)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);

    if (error) {
      logger.warn("[video-approval-metrics] falha ao consultar click refs", {
        orgId,
        tabela,
        pagina,
        error: error.message,
      });
      break;
    }

    const lote = (data ?? []) as unknown as ClickRefMinimo[];
    todos.push(...lote);
    if (lote.length < PAGE_SIZE_REFS) {
      break;
    }
  }
  return todos;
}

async function buscarContatosComLeadDaOrg(
  admin: SupabaseClient,
  orgId: string,
  contactIds: readonly string[],
): Promise<Set<string>> {
  const resultado = new Set<string>();
  if (contactIds.length === 0) return resultado;

  for (let i = 0; i < contactIds.length; i += CHUNK_CONTACTS_LEADS) {
    const chunk = contactIds.slice(i, i + CHUNK_CONTACTS_LEADS);
    for (let pagina = 0; pagina < MAX_PAGINAS_REFS; pagina += 1) {
      const from = pagina * PAGE_SIZE_REFS;
      const to = from + PAGE_SIZE_REFS - 1;
      const { data, error } = await admin
        .from("crm_leads")
        .select("contact_id")
        .eq("organization_id", orgId)
        .in("contact_id", chunk)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to);

      if (error) {
        logger.warn("[video-approval-metrics] falha ao consultar crm_leads para atribuicao", {
          orgId,
          error: error.message,
        });
        break;
      }

      const rows = (data ?? []) as Array<{ contact_id: string | null }>;
      for (const row of rows) {
        if (row.contact_id) {
          resultado.add(row.contact_id);
        }
      }
      if (rows.length < PAGE_SIZE_REFS) {
        break;
      }
    }
  }

  return resultado;
}

function normalizarContentTypeMetrica(platform: string, contentType: string | null | undefined): string {
  const limpo = contentType?.trim().toLowerCase() ?? "";
  if (limpo === "reels") return "reel";
  if (limpo === "stories") return "story";
  if (limpo) return limpo;
  const plat = platform.trim().toLowerCase();
  return plat === "instagram" || plat === "facebook" ? "reel" : "video";
}

function resolverMetricaDoJob(
  metricasPorPost: ReadonlyMap<string, MetricasPostSocialCrm>,
  job: {
    external_post_id: string;
    platform: string;
    account_id: string;
    content_type?: string | null;
  },
): { metrica: MetricasPostSocialCrm; dedupKey: string } | null {
  const postId = job.external_post_id.trim();
  const plat = job.platform.trim().toLowerCase();
  const acc = job.account_id.trim();
  const ct = normalizarContentTypeMetrica(plat, job.content_type);

  const chavesOrdenadas = [
    `${postId}::${plat}::${acc}::${ct}`,
    `${postId}::${plat}::${acc}`,
    `${postId}::${plat}::${ct}`,
    `${postId}::${plat}`,
    postId,
  ];

  for (const chave of chavesOrdenadas) {
    const metrica = metricasPorPost.get(chave);
    if (metrica) {
      const idCanonico = metrica.postId?.trim() || postId;
      const platCanonica = metrica.platform?.trim().toLowerCase() || "";
      const accCanonico = metrica.accountId?.trim() || "";
      const ctCanonico = metrica.contentType?.trim().toLowerCase() || "";
      const dedupKey = `${chave}|${idCanonico}::${platCanonica}::${accCanonico}::${ctCanonico}`;
      return { metrica, dedupKey };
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
    .select("id, video_id, platform, account_id, content_type, external_post_id, status")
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
    content_type?: string | null;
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
      : new Map<string, MetricasPostSocialCrm>();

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
  const chavesContabilizadasPorVideo = new Map<string, Set<string>>();

  for (const job of jobs) {
    if (!job.external_post_id) continue;
    const resolvido = resolverMetricaDoJob(metricasPorPost, {
      external_post_id: job.external_post_id,
      platform: job.platform,
      account_id: job.account_id,
      content_type: job.content_type,
    });
    if (!resolvido) continue;

    const { metrica, dedupKey } = resolvido;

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

    const vistas = chavesContabilizadasPorVideo.get(job.video_id) ?? new Set<string>();
    if (vistas.has(dedupKey)) {
      continue;
    }
    vistas.add(dedupKey);
    chavesContabilizadasPorVideo.set(job.video_id, vistas);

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
  const [metaRefs, googleRefs] = await Promise.all([
    paginarClickRefs(admin, "meta_ads_click_refs", orgId, "contact_id, tracking_link_id, utm, query_raw"),
    paginarClickRefs(admin, "google_ads_click_refs", orgId, "contact_id, tracking_link_id, query_raw"),
  ]);

  const candidatosPorContato = new Map<string, Set<string>>();
  for (const ref of [...metaRefs, ...googleRefs]) {
    if (!ref.contact_id) continue;
    const vid = extrairVideoIdDeQueryOuUtm(ref.utm, ref.query_raw);
    if (!vid) continue;
    const videosDoContato = candidatosPorContato.get(ref.contact_id) ?? new Set<string>();
    videosDoContato.add(vid);
    candidatosPorContato.set(ref.contact_id, videosDoContato);
  }

  const contatosComLead = await buscarContatosComLeadDaOrg(admin, orgId, [
    ...candidatosPorContato.keys(),
  ]);

  const leadsPorVideo = new Map<string, Set<string>>();
  for (const [contactId, videoIds] of candidatosPorContato.entries()) {
    if (!contatosComLead.has(contactId)) continue;
    for (const vid of videoIds) {
      const conj = leadsPorVideo.get(vid) ?? new Set<string>();
      conj.add(contactId);
      leadsPorVideo.set(vid, conj);
    }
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

const MAX_ORGS_DISCOVERY_FALLBACK_ITERS = 50;
const MAX_NOT_IN_ORGS_DISCOVERY = 200;

function formatarListaInPostgrest(ids: ReadonlySet<string>): string {
  return `(${[...ids].map((id) => id.trim()).filter(Boolean).join(",")})`;
}

async function descobrirOrgsElegiveisParaMetricas(
  admin: SupabaseClient,
  orgsParadas: ReadonlySet<string>,
): Promise<string[]> {
  const orgIds = new Set<string>();
  const filtroParadas = orgsParadas.size > 0 ? formatarListaInPostgrest(orgsParadas) : null;

  // 1. Fonte primária sem starvation: 1 linha por organização em `social_drive_sources`, paginada.
  for (let pagina = 0; pagina < MAX_PAGINAS_REFS; pagina += 1) {
    const from = pagina * PAGE_SIZE_REFS;
    const to = from + PAGE_SIZE_REFS - 1;
    const queryFontesBase = admin
      .from("social_drive_sources")
      .select("organization_id");

    const queryFontes = filtroParadas
      ? queryFontesBase.not("organization_id", "in", filtroParadas)
      : queryFontesBase;

    const { data, error } = await queryFontes
      .order("organization_id", { ascending: true })
      .range(from, to);

    if (error) {
      logger.warn("[video-approval-metrics] falha ao listar orgs via social_drive_sources", {
        pagina,
        error: error.message,
      });
      break;
    }

    const lote = (data ?? []) as Array<{ organization_id: string | null }>;
    for (const row of lote) {
      if (row.organization_id && !orgsParadas.has(row.organization_id)) {
        orgIds.add(row.organization_id);
      }
    }
    if (lote.length < PAGE_SIZE_REFS) {
      break;
    }
  }

  // 2. Complemento dedicado: descobre orgs distintas em `social_publish_jobs` que eventualmente
  // não tenham registro em `social_drive_sources`, excluindo orgs já descobertas e paradas no SQL.
  const excluidas = new Set<string>([...orgsParadas, ...orgIds]);
  for (let iter = 0; iter < MAX_ORGS_DISCOVERY_FALLBACK_ITERS; iter += 1) {
    if (excluidas.size > MAX_NOT_IN_ORGS_DISCOVERY) break;

    const queryExtraBase = admin
      .from("social_publish_jobs")
      .select("organization_id")
      .in("status", ["published", "submitted"])
      .not("external_post_id", "is", null)
      .limit(1);

    const queryExtra =
      excluidas.size > 0
        ? queryExtraBase.not("organization_id", "in", formatarListaInPostgrest(excluidas))
        : queryExtraBase;

    const { data, error } = await queryExtra;
    if (error || !Array.isArray(data) || data.length === 0) {
      break;
    }

    let encontrouNova = false;
    for (const row of data as Array<{ organization_id: string | null }>) {
      const id = row.organization_id?.trim() ?? "";
      if (!id || excluidas.has(id)) continue;
      excluidas.add(id);
      if (!orgsParadas.has(id)) {
        orgIds.add(id);
      }
      encontrouNova = true;
    }

    if (!encontrouNova) {
      break;
    }
  }

  return [...orgIds];
}

export async function sincronizarMetricasVideosTodasOrgs(
  admin: SupabaseClient,
): Promise<ResumoSincronizacaoMetricasVideos> {
  const orgsParadas = new Set(await idsDeOrgsParadas(admin));
  const orgIds = await descobrirOrgsElegiveisParaMetricas(admin, orgsParadas);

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
