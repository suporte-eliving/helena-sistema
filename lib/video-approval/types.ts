import { z } from "zod";

export const MAX_SOCIAL_VIDEO_BYTES = 150 * 1024 * 1024;
export const BUCKET_MIDIA_SOCIAL = "social-media";
export const DEFAULT_COVER_TIMESTAMP_MS = 1800;

export const VIDEO_APPROVAL_STATUSES = [
  "pending_approval",
  "approved",
  "scheduled",
  "publishing",
  "published",
  "rejected",
  "failed",
] as const;

export type VideoApprovalStatus = (typeof VIDEO_APPROVAL_STATUSES)[number];

export const VIDEO_PUBLISH_MODES = [
  "auto_grid",
  "immediate",
  "manual_schedule",
] as const;

export type VideoPublishMode = (typeof VIDEO_PUBLISH_MODES)[number];

export const DEFAULT_PUBLISH_SLOTS: readonly string[] = [
  "09:00",
  "11:30",
  "14:00",
  "16:30",
  "18:30",
  "20:00",
  "21:00",
  "08:00",
  "13:00",
  "19:30",
];

export const tiktokOptionsSchema = z.object({
  privacyLevel: z
    .enum([
      "PUBLIC_TO_EVERYONE",
      "MUTUAL_FOLLOW_FRIENDS",
      "FOLLOWER_OF_CREATOR",
      "SELF_ONLY",
    ])
    .default("PUBLIC_TO_EVERYONE"),
  allowComment: z.boolean().default(true),
  allowDuet: z.boolean().default(true),
  allowStitch: z.boolean().default(true),
  videoMadeWithAi: z.boolean().default(false),
});

export type VideoTikTokOptions = z.infer<typeof tiktokOptionsSchema>;

export const VIDEO_PLACEMENT_TYPES = [
  "reel",
  "story",
  "feed",
  "video",
] as const;

export type VideoPlacementType = (typeof VIDEO_PLACEMENT_TYPES)[number];

export const videoTargetAccountSchema = z.object({
  platform: z.enum(["instagram", "tiktok", "youtube", "facebook", "linkedin", "threads", "twitter"]),
  accountId: z.string().trim().min(1).max(160),
  label: z.string().trim().max(120).optional(),
  contentType: z.enum(VIDEO_PLACEMENT_TYPES).optional(),
  instagramContentType: z.enum(["reel", "story", "feed"]).optional(),
  shareToFeed: z.boolean().optional(),
});

export type VideoTargetAccount = z.infer<typeof videoTargetAccountSchema>;

export function resolverPlacementDoAlvo(
  conta: Pick<VideoTargetAccount, "platform" | "contentType" | "instagramContentType">,
): VideoPlacementType {
  if (conta.contentType) return conta.contentType;
  if (conta.instagramContentType) return conta.instagramContentType;
  if (conta.platform === "instagram" || conta.platform === "facebook") {
    return "reel";
  }
  return "video";
}

export function chaveUnicaDestinoVideo(
  conta: Pick<VideoTargetAccount, "platform" | "accountId" | "contentType" | "instagramContentType">,
): string {
  return `${conta.platform.toLowerCase()}:${conta.accountId.trim()}:${resolverPlacementDoAlvo(conta)}`;
}

export const publishSlotSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use o formato HH:MM (ex.: 09:00).");

export const coverTimestampMsSchema = z.number().int().min(0).max(60_000);

export const updateDriveConfigSchema = z.object({
  rootFolderInput: z.string().trim().max(500).optional(),
  rootFolderName: z.string().trim().max(200).optional(),
  dailyLimit: z.number().int().min(1).max(10).optional(),
  timezone: z.string().trim().min(3).max(80).optional(),
  publishSlots: z.array(publishSlotSchema).min(1).max(10).optional(),
  interleaveCharacters: z.boolean().optional(),
  defaultTargets: z.array(videoTargetAccountSchema).max(20).optional(),
  characterTargets: z.record(z.string().trim().min(1).max(80), z.array(videoTargetAccountSchema).max(20)).optional(),
  defaultTiktokOptions: tiktokOptionsSchema.optional(),
  defaultCoverTimestampMs: coverTimestampMsSchema.optional(),
  autoAppendTrackingLink: z.boolean().optional(),
  lowQueueAlertThreshold: z.number().int().min(0).max(50).optional(),
  userWhatsappE164: z.string().trim().max(30).nullable().optional(),
});

export type UpdateDriveConfigInput = z.infer<typeof updateDriveConfigSchema>;

export const updateVideoItemSchema = z.object({
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  characterName: z.string().trim().min(1).max(80).optional(),
  captionInstagram: z.string().max(2200).optional(),
  captionTiktok: z.string().max(2200).optional(),
  targetAccounts: z.array(videoTargetAccountSchema).max(20).optional(),
  tiktokOptions: tiktokOptionsSchema.optional(),
  scheduledFor: z.string().datetime().nullable().optional(),
  coverTimestampMs: coverTimestampMsSchema.optional(),
  trackingLinkId: z.string().uuid().nullable().optional(),
});

export const approveVideoSchema = z.object({
  title: updateVideoItemSchema.shape.title,
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  mode: z.enum(["auto_grid", "immediate", "manual_schedule"]).default("auto_grid"),
  scheduledFor: z.string().datetime().optional(),
  captionInstagram: z.string().max(2200).optional(),
  captionTiktok: z.string().max(2200).optional(),
  targetAccounts: z.array(videoTargetAccountSchema).max(20).optional(),
  tiktokOptions: tiktokOptionsSchema.optional(),
  coverTimestampMs: coverTimestampMsSchema.optional(),
  trackingLinkId: z.string().uuid().nullable().optional(),
});

export const bulkApproveVideosSchema = z.object({
  expectedUpdates: z.record(z.string().uuid(), z.string().datetime({ offset: true })).optional(),
  videoIds: z.array(z.string().uuid()).min(1).max(200),
  mode: z.enum(["auto_grid", "immediate"]).default("auto_grid"),
  targetAccounts: z.array(videoTargetAccountSchema).max(20).optional(),
  interleaveCharacters: z.boolean().optional(),
  coverTimestampMs: coverTimestampMsSchema.optional(),
});

export const rejectVideoSchema = z.object({
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  reason: z.string().trim().max(500).default(""),
});

export const upsertCommentRuleSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  keywords: z.array(z.string().trim().min(1).max(80)).max(30).default([]),
  matchMode: z.enum(["contains", "exact", "any"]).default("contains"),
  characterFilter: z.string().trim().max(80).nullable().optional(),
  publicReplyTemplate: z.string().trim().max(500).default(""),
  dmReplyTemplate: z.string().trim().min(1).max(1000),
  trackingLinkId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().default(true),
});

export interface SocialCommentRuleRecord {
  id: string;
  organization_id: string;
  name: string;
  keywords: string[];
  match_mode: "contains" | "exact" | "any";
  character_filter: string | null;
  public_reply_template: string;
  dm_reply_template: string;
  tracking_link_id: string | null;
  is_active: boolean;
  triggers_count: number;
  last_triggered_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface TrackingLinkSummary {
  id: string;
  name: string;
  whatsapp_e164: string;
  enabled: boolean;
}

export interface SocialDriveSourcePublic {
  id: string;
  status: "disconnected" | "connected" | "token_expired" | "error";
  accountEmail: string | null;
  rootFolderId: string | null;
  rootFolderName: string | null;
  dailyLimit: number;
  timezone: string;
  publishSlots: string[];
  interleaveCharacters: boolean;
  defaultTargets: VideoTargetAccount[];
  characterTargets: Record<string, VideoTargetAccount[]>;
  defaultTiktokOptions: VideoTikTokOptions;
  defaultCoverTimestampMs: number;
  autoAppendTrackingLink: boolean;
  lowQueueAlertThreshold: number;
  lastSyncAt: string | null;
  lastSyncError: string | null;
}

export interface SocialPublishJobRecord {
  id: string;
  video_id: string;
  platform: string;
  account_id: string;
  account_label: string | null;
  content_type?: VideoPlacementType | string;
  status: "queued" | "submitting" | "submitted" | "published" | "failed";
  external_post_id: string | null;
  permalink: string | null;
  error_message: string | null;
  attempts: number;
  submitted_at: string | null;
  published_at: string | null;
  metrics?: Record<string, number>;
}

export interface SocialVideoQueueRecord {
  id: string;
  organization_id: string;
  drive_file_id: string;
  drive_md5?: string | null;
  drive_file_name: string;
  drive_web_view_link: string | null;
  drive_thumbnail_link: string | null;
  size_bytes: number | null;
  character_name: string;
  title: string;
  caption_instagram: string;
  caption_tiktok: string;
  status: VideoApprovalStatus;
  publish_mode: VideoPublishMode;
  target_accounts: VideoTargetAccount[];
  tiktok_options: Partial<VideoTikTokOptions>;
  cover_timestamp_ms?: number;
  tracking_link_id?: string | null;
  views_count?: number;
  likes_count?: number;
  comments_count?: number;
  shares_count?: number;
  saves_count?: number;
  leads_count?: number;
  metrics_updated_at?: string | null;
  scheduled_for: string | null;
  approved_by: string | null;
  approved_at: string | null;
  rejected_reason: string | null;
  published_at: string | null;
  last_error: string | null;
  retry_count: number;
  created_at: string;
  updated_at: string;
  jobs?: SocialPublishJobRecord[];
}
