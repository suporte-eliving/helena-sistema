import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { listarContasPublicacaoCrm, type EstadoContasPublicacaoCrm } from "@/lib/channels/social/publicacao";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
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
  const rawLimit = Number(url.searchParams.get("limit") ?? "500");
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(500, Math.floor(rawLimit)))
    : 500;

  if (statusParam && statusParam !== "all" && !VALID_STATUS_SET.has(statusParam)) {
    return fail("validation_failed", "Filtro de status inválido.", 422, { requestId });
  }

  const admin = createAdminClient();
  let queueQuery = admin
    .from("social_video_queue")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (statusParam && statusParam !== "all") {
    queueQuery = queueQuery.eq("status", statusParam);
  }
  if (characterParam && characterParam !== "all") {
    queueQuery = queueQuery.eq("character_name", characterParam);
  }
  if (queryParam) {
    const safeQuery = queryParam.replace(/[%_,()]/g, " ").trim();
    if (safeQuery) {
      queueQuery = queueQuery.or(
        `title.ilike.%${safeQuery}%,drive_file_name.ilike.%${safeQuery}%,character_name.ilike.%${safeQuery}%,caption_instagram.ilike.%${safeQuery}%,caption_tiktok.ilike.%${safeQuery}%`,
      );
    }
  }

  const [
    queueResult,
    summaryResult,
    sourceResult,
    socialAccounts,
    matonDriveConnected,
    trackingLinksResult,
  ] = await Promise.all([
    queueQuery,
    admin
      .from("social_video_queue")
      .select(
        "status, character_name, views_count, likes_count, comments_count, shares_count, saves_count, leads_count",
      )
      .eq("organization_id", authz.org.orgId),
    admin
      .from("social_drive_sources")
      .select(SOURCE_PUBLIC_COLUMNS)
      .eq("organization_id", authz.org.orgId)
      .maybeSingle(),
    listarContasPublicacaoCrm(admin, authz.org.orgId).catch((err: unknown) => {
      logger.warn("video_approval.list: falha ao listar contas sociais", {
        requestId,
        organizationId: authz.org.orgId,
        error: err instanceof Error ? err.message : String(err),
      });
      return EMPTY_SOCIAL_ACCOUNTS;
    }),
    temDriveConectadoViaMaton(admin, authz.org.orgId),
    admin
      .from("ad_tracking_links")
      .select("id, name, whatsapp_e164, enabled")
      .eq("organization_id", authz.org.orgId)
      .order("created_at", { ascending: true }),
  ]);

  if (queueResult.error || summaryResult.error || sourceResult.error) {
    logger.error("video_approval.list: erro ao consultar fila de videos", {
      requestId,
      organizationId: authz.org.orgId,
      queueError: queueResult.error?.message,
      summaryError: summaryResult.error?.message,
      sourceError: sourceResult.error?.message,
    });
    return fail("internal_error", "Não foi possível carregar a fila de vídeos.", 500, {
      requestId,
    });
  }

  const rows = (queueResult.data ?? []) as SocialVideoQueueRecord[];
  const videoIds = rows.map((row) => row.id);

  const jobsByVideo = new Map<string, SocialPublishJobRecord[]>();
  if (videoIds.length > 0) {
    const { data: jobsData, error: jobsError } = await admin
      .from("social_publish_jobs")
      .select(
        "id, video_id, platform, account_id, account_label, content_type, status, external_post_id, permalink, error_message, attempts, submitted_at, published_at, metrics",
      )
      .eq("organization_id", authz.org.orgId)
      .in("video_id", videoIds)
      .order("created_at", { ascending: true });

    if (jobsError) {
      logger.warn("video_approval.list: erro ao carregar jobs de publicacao", {
        requestId,
        organizationId: authz.org.orgId,
        error: jobsError.message,
      });
    } else {
      for (const job of (jobsData ?? []) as SocialPublishJobRecord[]) {
        const list = jobsByVideo.get(job.video_id) ?? [];
        list.push(job);
        jobsByVideo.set(job.video_id, list);
      }
    }
  }

  const items: SocialVideoQueueRecord[] = rows.map((row) => ({
    ...row,
    jobs: jobsByVideo.get(row.id) ?? [],
  }));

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

  for (const row of (summaryResult.data ?? []) as Array<{
    status: string;
    character_name: string | null;
    views_count?: number | null;
    likes_count?: number | null;
    comments_count?: number | null;
    shares_count?: number | null;
    saves_count?: number | null;
    leads_count?: number | null;
  }>) {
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
      countsByStatus,
      countsByCharacter,
      metricsSummary,
      trackingLinks: (trackingLinksResult.data ?? []) as TrackingLinkSummary[],
      source: effectiveSource,
      socialAccounts: socialAccounts.accounts,
    },
    { requestId },
  );
}
