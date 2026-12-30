import type {
  AuthorizedDestination,
  CapabilityMatrixEntry,
  DiscoveredRemoteDestination,
  MarketingBrandRecord,
  MarketingCostBreakdown,
  MarketingMediaReference,
  MarketingOperationalHealth,
  MarketingProviderDescriptor,
  PostTargetOverride,
  PostTargetSelection,
  SafeProviderConnection,
} from "@/lib/channels/marketing/contracts";
import type { Role } from "@/lib/auth/types";
import type { Idioma } from "@/lib/i18n/idiomas";

export interface MarketingOrgSummary {
  id: string;
  displayName: string;
  legalName: string | null;
  role: Role;
  timezone: string;
}

export interface MarketingTeamMember {
  userId: string;
  fullName: string;
  email: string;
  role: Role;
}

export interface MarketingWorkspaceContext {
  userId: string;
  isPlatformAdmin: boolean;
  canManageConnections: boolean;
  estudioEnabled: boolean;
  idioma: Idioma;
  activeOrg: MarketingOrgSummary;
  eligibleOrgs: MarketingOrgSummary[];
  consolidatedMode: boolean;
  selectedBrandId: string | null;
  brands: MarketingBrandRecord[];
  operationalHealth: MarketingOperationalHealth;
}

export interface MarketingDeliveryRecord {
  id: string;
  postId: string;
  revision: number;
  connectionId: string;
  destinationId: string;
  platform: string;
  provider: string;
  status: string;
  attempts: number;
  scheduledAt: string;
  remotePostId: string | null;
  remotePostUrl: string | null;
  lastError: string | null;
  publishedAt: string | null;
  reconciledAt: string | null;
}

export interface MarketingPostRecord {
  id: string;
  organizationId: string;
  organizationName: string;
  entryKind: "post" | "idea" | "demand";
  brandId: string | null;
  brandName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  assigneeUserId: string | null;
  assigneeName: string | null;
  dueAt: string | null;
  title: string;
  content: string;
  mediaItems: MarketingMediaReference[];
  targets: PostTargetSelection[];
  targetOverrides: Record<string, PostTargetOverride>;
  crosspostPolicy: "explicit_only" | "meta_native_ig_to_fb";
  tags: string[];
  clonedFromPostId: string | null;
  approvalRequired: boolean;
  rejectionReason: string | null;
  status: string;
  revision: number;
  approvedRevision: number | null;
  scheduledAt: string | null;
  scheduledTimezone: string;
  scheduledLocalAt: string | null;
  publishedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  deliveries: MarketingDeliveryRecord[];
}

export interface MarketingCalendarEventRecord {
  id: string;
  organizationId: string;
  brandId: string | null;
  campaignId: string | null;
  eventType: "seasonal" | "holiday" | "milestone" | "campaign_window" | "note";
  title: string;
  description: string;
  startsOn: string;
  endsOn: string;
  recurrenceRule?: string | null;
  color: string | null;
  externalUid: string | null;
}

export type MarketingOverviewData = { unavailable: true } | {
  unavailable: false;
  recorte: { exibidas: number; total: number } | null;
  kpis: {
    drafts: number;
    awaitingApproval: number;
    scheduled: number;
    publishedLast30d: number;
    failedOrAttention: number;
  };
  upcomingPosts: MarketingPostRecord[];
  pendingApprovals: MarketingPostRecord[];
  recentFailures: MarketingPostRecord[];
  connectedDestinationsCount: number;
};

export interface MarketingCampaignRecord {
  id: string;
  organizationId: string;
  brandId: string | null;
  brandName: string | null;
  name: string;
  slug: string;
  objective: string;
  briefing: string;
  targetAudience: string;
  startDate: string | null;
  endDate: string | null;
  status: "planning" | "active" | "paused" | "completed" | "archived";
  isTemplate: boolean;
  templateName: string | null;
  channels: string[];
  tags: string[];
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  budgetCents: number | null;
  currency: string;
  postsCount: number;
  attributedContactsCount: number;
  attributedLeadsCount: number;
  attributedRevenueCents: number;
  createdAt: string;
}

export interface MarketingVersionRecord {
  id: string;
  postId: string;
  revision: number;
  title: string;
  content: string;
  mediaUrls: unknown[];
  targets: unknown[];
  scheduledAt: string | null;
  createdBy: string;
  createdAt: string;
}

export interface MarketingPostCommentRecord {
  id: string;
  postId: string;
  revision: number;
  authorUserId: string | null;
  authorName: string;
  visibility: "internal" | "external_review";
  body: string;
  createdAt: string;
}

export interface MarketingApprovalLinkRecord {
  id: string;
  postId: string;
  revision: number;
  tokenHint: string;
  reviewerLabel: string | null;
  expiresAt: string;
  decidedAt: string | null;
  decision: "approved" | "changes_requested" | null;
  decisionNote: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface MarketingMediaAssetRecord {
  id: string;
  organizationId: string;
  brandId: string | null;
  brandName: string | null;
  parentAssetId: string | null;
  variantLabel: string | null;
  sourceKind: "upload" | "estudio_export" | "external_url" | "derived_variant";
  estudioExportRef: string | null;
  title: string;
  altText: string;
  tags: string[];
  mediaType: "image" | "video" | "document";
  mimeType: string;
  storageBucket: string | null;
  storagePath: string | null;
  publicUrl: string | null;
  resolvedPreviewUrl: string | null;
  coverUrl: string | null;
  fileSizeBytes: number | null;
  width: number | null;
  height: number | null;
  aspectRatio: string | null;
  durationSeconds: number | null;
  usedInPostsCount: number;
  createdAt: string;
}

export interface EstudioExportItem {
  id: string;
  name: string;
  bytes: number;
  createdAt: string;
}

export interface MarketingMetricPoint {
  date: string;
  impressions: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
}

export interface MarketingNetworkReachCard {
  network: string;
  networkLabel: string;
  reach: number | null;
  impressions: number | null;
  followersCount: number | null;
  followersDelta: number | null;
  profileViews: number | null;
  engagementTotal: number;
}

export interface MarketingBestHourSlot {
  weekday: number;
  hour: number;
  sampleCount: number;
  avgEngagement: number;
}

export interface MarketingReportRecord {
  id: string;
  brandId: string | null;
  title: string;
  periodStart: string;
  periodEnd: string;
  networks: string[];
  shareTokenHint: string | null;
  shareExpiresAt: string | null;
  shareRevokedAt: string | null;
  createdAt: string;
}

export interface MarketingReportScheduleRecord {
  lastError?: string | null;
  id: string;
  brandId: string | null;
  title: string;
  cadence: "weekly" | "monthly";
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  timezone: string;
  recipientEmails: string[];
  networks: string[];
  enabled: boolean;
  lastGeneratedAt: string | null;
  createdAt: string;
}

export interface MarketingPerformanceData {
  periodDays: number;
  periodStart: string;
  periodEnd: string;
  previousStart: string;
  previousEnd: string;
  totals: {
    impressions: number | null;
    previousImpressions: number | null;
    views: number | null;
    previousViews: number | null;
    clicks: number | null;
    previousClicks: number | null;
    interactions: number | null;
    previousInteractions: number | null;
    postsPublished: number;
    previousPostsPublished: number;
  };
  series: MarketingMetricPoint[];
  reachByNetwork: MarketingNetworkReachCard[];
  topPosts: Array<{
    postId: string;
    title: string;
    platform: string;
    publishedAt: string | null;
    impressions: number | null;
    reach: number | null;
    likes: number | null;
    comments: number | null;
    shares: number | null;
    clicks: number | null;
  }>;
  bestHours: MarketingBestHourSlot[];
  totalSampleSize: number;
  reports: MarketingReportRecord[];
  schedules: MarketingReportScheduleRecord[];
}

export interface MarketingInteractionRecord {
  id: string;
  organizationId: string;
  brandId: string | null;
  postId: string | null;
  postTitle: string | null;
  provider: string;
  platform: string;
  interactionType: "comment" | "mention" | "dm" | "review";
  externalId: string;
  authorName: string | null;
  authorHandle: string | null;
  rating: number | null;
  body: string;
  status: "unresolved" | "in_progress" | "resolved";
  assigneeUserId: string | null;
  assigneeName: string | null;
  contactId: string | null;
  contactName: string | null;
  conversationId: string | null;
  tags: string[];
  internalNotes: string;
  replyWindowExpiresAt: string | null;
  repliedText: string | null;
  repliedAt: string | null;
  occurredAt: string;
}

export interface MarketingSavedReplyRecord {
  id: string;
  brandId: string | null;
  title: string;
  shortcut: string | null;
  platform: string | null;
  body: string;
}

export interface MarketingAccountsWorkspaceData {
  providerCatalog: readonly MarketingProviderDescriptor[];
  connections: SafeProviderConnection[];
  remoteDestinations: DiscoveredRemoteDestination[];
  authorizedDestinations: AuthorizedDestination[];
  duplicateIdentities: Array<{
    canonicalIdentityKey: string;
    networkLabel: string;
    entries: Array<{
      destinationId: string;
      displayName: string;
      providerTitle: string;
      connectionLabel: string;
    }>;
  }>;
  capabilityMatrix: readonly CapabilityMatrixEntry[];
}

export interface MarketingBrandDossierSummary {
  hasDossier: boolean;
  brandSummary: string | null;
  toneOfVoice: string | null;
  editorialPillars: string[];
  targetAudience: string | null;
  approvedAt: string | null;
  characters: Array<{
    id: string;
    name: string;
    roleTitle: string | null;
    personaSummary: string | null;
  }>;
}

export interface MarketingBrandWorkspaceData {
  brands: MarketingBrandRecord[];
  dossier: MarketingBrandDossierSummary;
  costs: MarketingCostBreakdown;
}
