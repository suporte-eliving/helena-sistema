import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { listarContasPublicacaoCrm, type EstadoContasPublicacaoCrm } from "@/lib/channels/social/publicacao";
import { traduzir } from "@/lib/i18n/dicionario";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { TAMANHO_DA_PAGINA } from "@/lib/supabase/pagina";
import { temDriveConectadoViaMaton } from "@/lib/video-approval/google-drive";
import {
  DEFAULT_COVER_TIMESTAMP_MS,
  DEFAULT_PUBLISH_SLOTS,
  VIDEO_APPROVAL_STATUSES,
  tiktokOptionsSchema,
  type SocialDriveSourcePublic,
  type SocialPublishJobRecord,
  type SocialVideoQueueRecord,
  type TrackingLinkSummary,
  type VideoApprovalStatus,
  type VideoTargetAccount,
} from "@/lib/video-approval/types";

export const dynamic = "force-dynamic";

const SOURCE_PUBLIC_COLUMNS =
  "id, status, account_email, root_folder_id, root_folder_name, daily_limit, timezone, publish_slots, interleave_characters, default_targets, character_targets, default_tiktok_options, default_cover_timestamp_ms, auto_append_tracking_link, low_queue_alert_threshold, last_sync_at, last_sync_error";

const VALID_STATUS_SET = new Set<string>(VIDEO_APPROVAL_STATUSES);

const EMPTY_SOCIAL_ACCOUNTS: EstadoContasPublicacaoCrm = {
  configured: false,
  profileId: null,
  networks: [],
  accounts: [],
};

function mapSourcePublic(row: Record<string, unknown> | null): SocialDriveSourcePublic | null {
  if (!row) return null;
  const parsedTiktok = tiktokOptionsSchema.safeParse(row.default_tiktok_options ?? {});
  return {
    id: String(row.id),
    status: (row.status as SocialDriveSourcePublic["status"]) ?? "disconnected",
    accountEmail: typeof row.account_email === "string" ? row.account_email : null,
    rootFolderId: typeof row.root_folder_id === "string" ? row.root_folder_id : null,
    rootFolderName: typeof row.root_folder_name === "string" ? row.root_folder_name : null,
    dailyLimit: typeof row.daily_limit === "number" ? row.daily_limit : 4,
    timezone:
      typeof row.timezone === "string" && row.timezone.trim().length > 0
        ? row.timezone
        : "America/Sao_Paulo",
    publishSlots:
      Array.isArray(row.publish_slots) && row.publish_slots.length > 0
        ? row.publish_slots.filter((s): s is string => typeof s === "string")
        : [...DEFAULT_PUBLISH_SLOTS],
    interleaveCharacters:
      typeof row.interleave_characters === "boolean" ? row.interleave_characters : true,
    defaultTargets: Array.isArray(row.default_targets)
      ? (row.default_targets as VideoTargetAccount[])
      : [],
    characterTargets:
      row.character_targets &&
        typeof row.character_targets === "object" &&
        !Array.isArray(row.character_targets)
        ? (row.character_targets as Record<string, VideoTargetAccount[]>)
        : {},
    defaultTiktokOptions: parsedTiktok.success
      ? parsedTiktok.data
      : tiktokOptionsSchema.parse({}),
    defaultCoverTimestampMs:
      typeof row.default_cover_timestamp_ms === "number"
        ? row.default_cover_timestamp_ms
        : DEFAULT_COVER_TIMESTAMP_MS,
    autoAppendTrackingLink:
      typeof row.auto_append_tracking_link === "boolean" ? row.auto_append_tracking_link : true,
    lowQueueAlertThreshold:
      typeof row.low_queue_alert_threshold === "number" ? row.low_queue_alert_threshold : 4,
    lastSyncAt: typeof row.last_sync_at === "string" ? row.last_sync_at : null,
    lastSyncError: typeof row.last_sync_error === "string" ? row.last_sync_error : null,
  };
}

type LinhaDaEmpresa = { id: string; organization_id: string };
type Pagina<T> = { data: T[] | null; count: number | null; error: unknown };
type Resumo = LinhaDaEmpresa & Pick<SocialVideoQueueRecord,
  "status" | "character_name" | "views_count" | "likes_count" | "comments_count" |
  "shares_count" | "saves_count" | "leads_count"
>;

// Um limite de linhas do PostgREST pode devolver uma lista parcial sem erro.
// Ordem estável e ids distintos evitam aceitar páginas que repetem um recibo.
async function lerPaginas<T extends LinhaDaEmpresa>(
  orgId: string, ler: (inicio: number, fim: number) => PromiseLike<Pagina<T>>,
): Promise<T[] | null> {
  const resultado: T[] = [];
  const vistos = new Set<string>();
  const tamanho = TAMANHO_DA_PAGINA;
  // A instância pode ter max_rows menor. Avance pelo número lido e
  // confira o mesmo total a cada página, inclusive se o teto for baixo.
  let total: number | null = null;
  do {
    const inicio = resultado.length;
    const { data, count, error } = await ler(inicio, inicio + tamanho - 1);
    if (error || !Array.isArray(data) || count === null || !Number.isSafeInteger(count) ||
        count < 0 || (total !== null && total !== count) ||
        data.length > Math.min(tamanho, count - inicio) || (!data.length && count !== inicio)) return null;
    total = count;
    for (const item of data) {
      if (!item?.id || item.organization_id !== orgId || vistos.has(item.id)) return null;
      vistos.add(item.id);
      resultado.push(item);
    }
  } while (resultado.length < total);
  return resultado;
}

async function lerRecibos(
  admin: ReturnType<typeof createAdminClient>, orgId: string, videos: SocialVideoQueueRecord[],
) {
  const porVideo = new Map<string, SocialPublishJobRecord[]>();
  const vistos = new Set<string>();
  // A fila pode trazer 500 UUIDs. Enviá-los juntos excede o limite da URL
  // em alguns servidores. Manter o mesmo teto de conferir-reenvio.ts.
  for (let inicio = 0; inicio < videos.length; inicio += 75) {
    const ids = videos.slice(inicio, inicio + 75).map((v) => v.id);
    const jobs = await lerPaginas<SocialPublishJobRecord & LinhaDaEmpresa>(orgId, (de, ate) =>
      admin.from("social_publish_jobs")
        .select(
          "id, organization_id, video_id, platform, account_id, account_label, content_type, status, external_post_id, permalink, error_message, attempts, submitted_at, published_at, metrics",
          { count: "exact" },
        )
        .eq("organization_id", orgId).in("video_id", ids)
        .order("created_at", { ascending: true }).order("id", { ascending: true }).range(de, ate),
    );
    if (!jobs) return null;
    for (const { organization_id: empresa, ...job } of jobs) {
      if (empresa !== orgId || !ids.includes(job.video_id) || vistos.has(job.id)) return null;
      vistos.add(job.id);
      const lista = porVideo.get(job.video_id) ?? [];
      lista.push(job);
      porVideo.set(job.video_id, lista);
    }
  }
  return porVideo;
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_video_queue",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const statusParam = (url.searchParams.get("status") ?? "").trim();
  const characterParam = (url.searchParams.get("character") ?? "").trim();
  const queryParam = (url.searchParams.get("q") ?? "").trim();
  const rawOffset = url.searchParams.get("offset");
  if (rawOffset !== null && !/^(0|[1-9]\d{0,8})$/.test(rawOffset)) {
    return fail("validation_failed", traduzir("Parâmetros inválidos.", authz.user.idioma), 422, { requestId });
  }
  const offset = Number(rawOffset ?? 0);
  // Na continuação a tela já possui o resumo e as contas da primeira página.
  const somenteItens = offset > 0 && url.searchParams.get("continuacao") === "1";
  const rawLimit = Number(url.searchParams.get("limit") ?? "500");
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(500, Math.floor(rawLimit)))
    : 500;

  const outros = statusParam === "approved,publishing";
  if (statusParam && statusParam !== "all" && !outros && !VALID_STATUS_SET.has(statusParam)) {
    return fail("validation_failed", "Filtro de status inválido.", 422, { requestId });
  }

  const admin = createAdminClient();
  let queueQuery = admin
    .from("social_video_queue")
    .select("*", { count: "exact" })
    .eq("organization_id", authz.org.orgId);
  if (statusParam === "scheduled" && rawOffset !== null) {
    queueQuery = queueQuery.order("scheduled_for", { ascending: true, nullsFirst: false });
  }
  queueQuery = queueQuery.order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);

  if (outros) {
    queueQuery = queueQuery.in("status", ["approved", "publishing"]);
  } else if (statusParam && statusParam !== "all") {
    queueQuery = queueQuery.eq("status", statusParam);
  }
  const personagem = characterParam && characterParam !== "all" ? characterParam : "";
  const safeQuery = queryParam.replace(/[%_,()]/g, " ").trim();
  const busca = safeQuery ? `title.ilike.%${safeQuery}%,drive_file_name.ilike.%${safeQuery}%,character_name.ilike.%${safeQuery}%,caption_instagram.ilike.%${safeQuery}%,caption_tiktok.ilike.%${safeQuery}%` : "";
  if (personagem) queueQuery = queueQuery.eq("character_name", personagem);
  if (busca) queueQuery = queueQuery.or(busca);

  // Os contadores das abas consideram o personagem e a busca, mas nunca o
  // status da aba ou o tamanho da página. As métricas gerais continuam intactas.
  const contarFiltro = rawOffset !== null && !somenteItens && Boolean(personagem || busca);
  const porFiltro = contarFiltro
    ? lerPaginas<LinhaDaEmpresa & { status: VideoApprovalStatus }>(authz.org.orgId, (de, ate) => {
        let consulta = admin.from("social_video_queue")
          .select("id, organization_id, status", { count: "exact" })
          .eq("organization_id", authz.org.orgId);
        if (personagem) consulta = consulta.eq("character_name", personagem);
        if (busca) consulta = consulta.or(busca);
        return consulta.order("id", { ascending: true }).range(de, ate);
      })
    : null;

  const [
    queueResult,
    summaryResult,
    filtrados,
    sourceResult,
    socialAccounts,
    matonDriveConnected,
    trackingLinksResult,
  ] = await Promise.all([
    queueQuery,
    somenteItens ? [] : lerPaginas<Resumo>(authz.org.orgId, (de, ate) =>
      admin.from("social_video_queue")
        .select(
          "id, organization_id, status, character_name, views_count, likes_count, comments_count, shares_count, saves_count, leads_count",
          { count: "exact" },
        )
        .eq("organization_id", authz.org.orgId)
        .order("id", { ascending: true }).range(de, ate),
    ),
    porFiltro,
    somenteItens ? { data: null, error: null } : admin
      .from("social_drive_sources")
      .select(SOURCE_PUBLIC_COLUMNS)
      .eq("organization_id", authz.org.orgId)
      .maybeSingle(),
    somenteItens ? EMPTY_SOCIAL_ACCOUNTS : listarContasPublicacaoCrm(admin, authz.org.orgId).catch((err: unknown) => {
      logger.warn("video_approval.list: falha ao listar contas sociais", {
        requestId,
        organizationId: authz.org.orgId,
        error: err instanceof Error ? err.message : String(err),
      });
      return EMPTY_SOCIAL_ACCOUNTS;
    }),
    somenteItens ? false : temDriveConectadoViaMaton(admin, authz.org.orgId),
    somenteItens ? { data: [] } : admin
      .from("ad_tracking_links")
      .select("id, name, whatsapp_e164, enabled")
      .eq("organization_id", authz.org.orgId)
      .order("created_at", { ascending: true }),
  ]);

  const rows = queueResult.data as SocialVideoQueueRecord[] | null;
  if (queueResult.error || !summaryResult || (contarFiltro && !filtrados) || sourceResult.error || !Array.isArray(rows) ||
      queueResult.count === null || !Number.isSafeInteger(queueResult.count) || queueResult.count < 0 ||
      rows.length !== Math.min(Math.max(0, queueResult.count - offset), limit) ||
      rows.some((row) => !row?.id || row.organization_id !== authz.org.orgId) ||
      new Set(rows.map((row) => row.id)).size !== rows.length) {
    logger.error("video_approval.list: erro ao consultar fila de videos", {
      requestId,
      organizationId: authz.org.orgId,
      queueError: queueResult.error?.message,
      summaryIncomplete: !summaryResult,
      sourceError: sourceResult.error?.message,
    });
    return fail("internal_error", "Não foi possível carregar a fila de vídeos.", 500, {
      requestId,
    });
  }

  const jobsByVideo = await lerRecibos(admin, authz.org.orgId, rows);
  if (!jobsByVideo) {
    logger.error("video_approval.list: não foi possível conferir os recibos de publicação", {
      requestId, organizationId: authz.org.orgId,
    });
    return fail("internal_error", traduzir("Não foi possível conferir os envios anteriores.", authz.user.idioma), 500, {
      requestId,
    });
  }

  const items: SocialVideoQueueRecord[] = rows.map((row) => ({
    ...row,
    jobs: jobsByVideo.get(row.id) ?? [],
  }));

  const nextOffset = offset + rows.length < queueResult.count ? offset + rows.length : null;
  const pagination = { orgId: authz.org.orgId, offset, total: queueResult.count, nextOffset };
  const meta = { total: queueResult.count, has_more: nextOffset !== null };
  if (somenteItens) return ok({ items, pagination }, { requestId, meta });

  const filteredCountsByStatus: Record<string, number> = {};
  for (const row of filtrados ?? []) {
    if (VALID_STATUS_SET.has(row.status)) {
      filteredCountsByStatus[row.status] = (filteredCountsByStatus[row.status] ?? 0) + 1;
    }
  }

  const countsByStatus = Object.fromEntries(
    VIDEO_APPROVAL_STATUSES.map((st) => [st, 0]),
  ) as Record<VideoApprovalStatus, number>;
  const countsByCharacter: Record<string, number> = {};
  const metricsSummary = {
    totalViews: 0,
    totalLikes: 0,
    totalComments: 0,
    totalShares: 0,
    totalSaves: 0,
    totalLeads: 0,
    byCharacter: {} as Record<string, { views: number; likes: number; leads: number }>,
  };

  for (const row of summaryResult) {
    if (VALID_STATUS_SET.has(row.status)) {
      const key = row.status as VideoApprovalStatus;
      countsByStatus[key] = (countsByStatus[key] ?? 0) + 1;
    }
    const charName = row.character_name?.trim() || "Geral";
    countsByCharacter[charName] = (countsByCharacter[charName] ?? 0) + 1;

    const views = Number(row.views_count ?? 0);
    const likes = Number(row.likes_count ?? 0);
    const comments = Number(row.comments_count ?? 0);
    const shares = Number(row.shares_count ?? 0);
    const saves = Number(row.saves_count ?? 0);
    const leads = Number(row.leads_count ?? 0);

    metricsSummary.totalViews += views;
    metricsSummary.totalLikes += likes;
    metricsSummary.totalComments += comments;
    metricsSummary.totalShares += shares;
    metricsSummary.totalSaves += saves;
    metricsSummary.totalLeads += leads;

    const charAgg = metricsSummary.byCharacter[charName] ?? { views: 0, likes: 0, leads: 0 };
    charAgg.views += views;
    charAgg.likes += likes;
    charAgg.leads += leads;
    metricsSummary.byCharacter[charName] = charAgg;
  }

  const mappedSource = mapSourcePublic(sourceResult.data as Record<string, unknown> | null);
  const effectiveSource =
    mappedSource && mappedSource.status === "disconnected" && matonDriveConnected
      ? { ...mappedSource, status: "connected" as const }
      : mappedSource;

  return ok(
    {
      items,
      ...(rawOffset !== null ? { pagination } : {}),
      ...(contarFiltro ? { filteredCountsByStatus } : {}),
      countsByStatus,
      countsByCharacter,
      metricsSummary,
      trackingLinks: (trackingLinksResult.data ?? []) as TrackingLinkSummary[],
      source: effectiveSource,
      socialAccounts: socialAccounts.accounts,
    },
    { requestId, meta },
  );
}
