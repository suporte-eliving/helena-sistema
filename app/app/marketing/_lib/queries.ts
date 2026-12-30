import { linkDaPublicacao } from "@/lib/channels/marketing/link-da-publicacao";
import { agendamentoDoCalendario, lerEntregasDoCalendario } from "@/lib/marketing/agendamento-editorial";
import { statusEditorialNoBanco } from "@/lib/marketing/status-editorial";
import { lerConjunto } from "@/lib/operacoes/paginas";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import {
  caminhoDaMidia, origemDaMidia, previaDaMidia, urlPublicaDaMidia,
} from "@/lib/marketing/previa-da-midia";
import {
  MARKETING_CAPABILITY_MATRIX,
  MARKETING_PROVIDERS,
  MARKETING_PROVIDER_CATALOG,
  getNetworkLabel,
  getProviderTitle,
  targetOverrideSchema,
  type MarketingCostBreakdown,
  type MarketingMediaReference,
  type PostTargetOverride,
  type PostTargetSelection,
} from "@/lib/channels/marketing/contracts";
import { existeConexaoDeLeitura } from "@/lib/plataformas-de-anuncio/credenciais-de-leitura";
import type { createAdminClient } from "@/lib/supabase/admin";

import {
  loadBrandsForOrgs,
  loadConnectionsAndDestinations,
  loadTeamMembers,
} from "./context";
import type {
  MarketingAccountsWorkspaceData,
  MarketingApprovalLinkRecord,
  MarketingBestHourSlot,
  MarketingBrandDossierSummary,
  MarketingBrandWorkspaceData,
  MarketingCalendarEventRecord,
  MarketingCampaignRecord,
  MarketingDeliveryRecord,
  MarketingInteractionRecord,
  MarketingMediaAssetRecord,
  MarketingMetricPoint,
  MarketingNetworkReachCard,
  MarketingOverviewData,
  MarketingPerformanceData,
  MarketingPostCommentRecord,
  MarketingPostRecord,
  MarketingReportRecord,
  MarketingReportScheduleRecord,
  MarketingSavedReplyRecord,
  MarketingTeamMember,
  MarketingVersionRecord,
  MarketingWorkspaceContext,
} from "./types";

function asUntyped(db: ReturnType<typeof createAdminClient>) {
  return db as unknown as {
    from: (table: string) => ReturnType<ReturnType<typeof createAdminClient>["from"]>;
  };
}

function toFiniteNumberOrNull(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim() !== "") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/** Soma apenas a última contagem observada de cada conta no período. */
export function sumLatestAccountFollowers(rows: ReadonlyArray<Record<string, unknown>>): number | null {
  const latest = new Map<string, { date: string; followers: number | null }>();
  for (const row of rows) {
    const { organization_id: orgId, destination_grant_id: grantId, snapshot_date: date } = row;
    if (typeof orgId !== "string" || typeof grantId !== "string" || typeof date !== "string") continue;
    const account = `${orgId}:${grantId}`;
    if ((latest.get(account)?.date ?? "") < date) {
      latest.set(account, { date, followers: toFiniteNumberOrNull(row.followers) });
    }
  }
  let total: number | null = null;
  for (const { followers } of latest.values()) {
    if (followers !== null) total = (total ?? 0) + followers;
  }
  return total;
}

function parseMediaItems(rawItems: unknown, orgId: string): MarketingMediaReference[] {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return [];
  return rawItems
    .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === "object")
    .map((m, idx) => ({
      asset_id: typeof m.asset_id === "string" ? m.asset_id : undefined,
      drive_version: typeof m.drive_version === "string" ? m.drive_version : undefined,
      type: m.type === "video" || m.type === "document" ? m.type : "image",
      url: urlPublicaDaMidia(m.url) ?? undefined,
      storage_path: caminhoDaMidia(orgId, m.storage_path) ?? undefined,
      estudio_export_ref:
        typeof m.estudio_export_ref === "string" ? m.estudio_export_ref : undefined,
      alt_text: typeof m.alt_text === "string" ? m.alt_text : undefined,
      cover_url: urlPublicaDaMidia(m.cover_url) ?? undefined,
      cover_storage_path: caminhoDaMidia(orgId, m.cover_storage_path) ?? undefined,
      width: typeof m.width === "number" ? m.width : undefined,
      height: typeof m.height === "number" ? m.height : undefined,
      duration_seconds:
        typeof m.duration_seconds === "number" ? m.duration_seconds : undefined,
      mime_type: typeof m.mime_type === "string" ? m.mime_type : undefined,
      order: typeof m.order === "number" ? m.order : idx,
    } satisfies MarketingMediaReference))
    .filter((item) => item.url || item.asset_id || item.storage_path || item.estudio_export_ref);
}

function parseTargetOverrides(raw: unknown, orgId: string): Record<string, PostTargetOverride> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const overrides = new Map<string, PostTargetOverride>();
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const row = value as Record<string, unknown>;
    const parsed = targetOverrideSchema.safeParse({
      ...row,
      link_url: urlPublicaDaMidia(row.link_url) ?? undefined,
      media_items: Array.isArray(row.media_items) ? parseMediaItems(row.media_items, orgId) : undefined,
    });
    if (parsed.success) overrides.set(key, parsed.data);
  }
  return Object.fromEntries(overrides);
}

function parseTargets(rawTargets: unknown): PostTargetSelection[] {
  if (!Array.isArray(rawTargets)) return [];
  const out: PostTargetSelection[] = [];
  for (const item of rawTargets) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r.connection_id !== "string" || typeof r.destination_id !== "string") continue;
    out.push({
      grant_id: typeof r.grant_id === "string" ? r.grant_id : undefined,
      connection_id: r.connection_id,
      destination_id: r.destination_id,
      platform: String(r.platform ?? "instagram"),
      provider: (
        MARKETING_PROVIDERS.includes(r.provider as PostTargetSelection["provider"])
          ? r.provider
          : MARKETING_PROVIDERS[0]
      ) as PostTargetSelection["provider"],
      account_type: typeof r.account_type === "string" ? r.account_type : undefined,
      canonical_identity_key:
        typeof r.canonical_identity_key === "string" ? r.canonical_identity_key : null,
      native_target: typeof r.native_target === "string" ? r.native_target : undefined,
      content_type:
        r.content_type === "feed" ||
        r.content_type === "reel" ||
        r.content_type === "story" ||
        r.content_type === "document" ||
        r.content_type === "short"
          ? r.content_type
          : undefined,
    });
  }
  return out;
}

function mapEventKindToEventType(
  rawKind: unknown,
): MarketingCalendarEventRecord["eventType"] {
  const k = String(rawKind ?? "");
  if (k === "holiday") return "holiday";
  if (k === "launch") return "milestone";
  if (k === "reminder") return "note";
  if (k === "milestone" || k === "campaign_window" || k === "note") return k;
  return "seasonal";
}

function formatInternalNotes(rawNotes: unknown): string {
  if (typeof rawNotes === "string") return rawNotes;
  if (Array.isArray(rawNotes)) {
    return rawNotes
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          return typeof rec.body === "string" ? rec.body.trim() : "";
        }
        return "";
      })
      .filter((line) => line.length > 0)
      .join("\n");
  }
  return "";
}

function motivoDaEntrega(status: string, codigo: unknown): string | null {
  if (status === "published" || status === "cancelled" || status === "canceled") return null;
  if (status === "unknown" || status === "awaiting_reconciliation" ||
      codigo === "sending_interrupted" || codigo === "confirmation_timeout_24h") {
    return "Confira o resultado na rede antes de tentar publicar novamente.";
  }
  switch (codigo) {
    case "marketing_destino_nao_autorizado":
      return "Confira se a marca pode publicar nesse perfil.";
    case "marketing_conexao_invalida":
      return "Confira a conexão da conta selecionada.";
    case "marketing_revisao_desatualizada":
      return "A publicação foi alterada. Revise a versão atual.";
    case "marketing_midia_invalida":
      return "Confira o formato e as mídias da publicação.";
    case "org_suspended":
      return "A empresa está suspensa.";
    default:
      return status === "failed" ? "A entrega falhou. Consulte o histórico da conta." : null;
  }
}

export async function loadPostsRecords(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  effectiveOrgIds: string[],
  filters?: {
    brandId?: string | null;
    campaignId?: string | null;
    status?: string | null;
    approvalQueue?: boolean;
    calendar?: boolean;
    postId?: string;
    entryKind?: string | null;
    search?: string | null;
    limit?: number;
    offset?: number;
  },
): Promise<{ posts: MarketingPostRecord[]; total: number; unavailable?: boolean }> {
  const udb = asUntyped(db);
  if (effectiveOrgIds.length === 0) return { posts: [], total: 0 };

  try {
    let query = udb
      .from("marketing_posts")
      .select("*", { count: "exact" })
      .in("organization_id", effectiveOrgIds)
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false });

    if (filters?.postId) {
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(filters.postId)) return { posts: [], total: 0 };
      query = query.eq("id", filters.postId);
    }
    if (filters?.approvalQueue) {
      query = query.or("status.in.(review,changes_requested),and(status.eq.approved,approval_required.eq.true)");
    }

    const brandFilter = filters?.brandId ?? ctx.selectedBrandId;
    if (brandFilter) query = query.eq("brand_id", brandFilter);
    if (filters?.campaignId) query = query.eq("campaign_id", filters.campaignId);
    if (filters?.status && filters.status !== "all") query = query.eq("status", statusEditorialNoBanco(filters.status));
    if (filters?.entryKind && filters.entryKind !== "all") {
      query = query.eq("entry_kind", filters.entryKind);
    }

    const search = filters?.search?.trim();
    if (search) {
      // Os valores de or() seguem a gramática do PostgREST, inclusive vírgulas e aspas.
      const pattern = JSON.stringify("%" + search.replace(/[\\_%]/g, "\\$&") + "%");
      query = query.or(`title.ilike.${pattern},content.ilike.${pattern}`);
    }
    const limit = filters?.limit ?? 100;
    const offset = filters?.offset ?? 0;
    let filteredRows: Array<Record<string, unknown>>;
    let total: number;
    if (filters?.calendar) {
      const todas = await lerConjunto((de, ate) => query.range(de, ate));
      if (todas.error) return { posts: [], total: 0, unavailable: true };
      filteredRows = todas.data;
      total = filteredRows.length;
    } else {
      const { data: postRows, count, error } = await query.range(offset, offset + limit - 1);
      if (error || !Array.isArray(postRows) || count == null || postRows.length !== Math.min(limit, Math.max(0, count - offset))) {
        return { posts: [], total: 0, unavailable: true };
      }
      filteredRows = postRows as Array<Record<string, unknown>>;
      total = count;
    }

    const deliveriesByPost = new Map<string, MarketingDeliveryRecord[]>();
    const entregas = await lerEntregasDoCalendario(
      db, effectiveOrgIds, filteredRows,
      filters?.calendar && !filters.postId ? "agenda" : "historico",
    );

    for (const [pid, grupo] of entregas) {
      for (const d of grupo) {
        const status = String(d.status ?? "unknown");
        const publishedAt =
          status === "published"
            ? typeof d.confirmed_at === "string"
              ? d.confirmed_at
              : typeof d.submitted_at === "string"
                ? d.submitted_at
                : typeof d.updated_at === "string"
                  ? d.updated_at
                  : null
            : null;
        const list = deliveriesByPost.get(pid) ?? [];
        list.push({
          id: String(d.id),
          postId: pid,
          revision: Number(d.revision ?? 1),
          connectionId: String(d.connection_id ?? ""),
          destinationId: String(d.destination_id ?? ""),
          platform: String(d.platform ?? ""),
          provider: String(d.provider ?? ""),
          status,
          attempts: Number(d.attempt_count ?? 0),
          scheduledAt: String(
            d.scheduled_for ?? d.next_attempt_at ?? d.created_at ?? new Date().toISOString(),
          ),
          remotePostId: typeof d.remote_id === "string" ? d.remote_id : null,
          remotePostUrl: status === "published" && typeof d.platform === "string"
            ? linkDaPublicacao(d.platform, d.permalink) : null,
          lastError: motivoDaEntrega(status, d.error_code),
          publishedAt,
          reconciledAt: typeof d.last_checked_at === "string" ? d.last_checked_at : null,
        });
        deliveriesByPost.set(pid, list);
      }
    }

    const { data: campRows } = await udb
      .from("marketing_campaigns")
      .select("id, name")
      .in("organization_id", effectiveOrgIds);
    const campaignNames = new Map(
      ((campRows as Array<{ id: string; name: string }> | null) ?? []).map((c) => [c.id, c.name]),
    );

    const members = await loadTeamMembers(db, ctx.activeOrg.id);
    const memberNames = new Map(members.map((m) => [m.userId, m.fullName]));
    const brandNames = new Map(ctx.brands.map((b) => [b.id, b.name]));
    const orgNames = new Map(ctx.eligibleOrgs.map((o) => [o.id, o.displayName]));

    const posts: MarketingPostRecord[] = filteredRows.map((r) => {
      const id = String(r.id);
      const orgId = String(r.organization_id);
      const brandId = typeof r.brand_id === "string" ? r.brand_id : null;
      const campaignId = typeof r.campaign_id === "string" ? r.campaign_id : null;
      const assigneeUserId = typeof r.assignee_user_id === "string" ? r.assignee_user_id : null;
      const revision = Number(r.revision ?? 1);
      const pendente = filters?.calendar && agendamentoDoCalendario(r, entregas.get(id) ?? []).requiresReconciliation;
      const status = pendente ? "unknown" : String(r.status ?? "draft");
      const deliveries = deliveriesByPost.get(id) ?? [];
      // Manter a trilha anterior, sem atribuir o link ou a falha dela à revisão em edição.
      const activeDeliveries = deliveries.filter((deliv) => deliv.revision === revision);

      const latestPublishedAt =
        activeDeliveries
          .map((deliv) => deliv.publishedAt)
          .filter((dt): dt is string => typeof dt === "string")
          .sort((a, b) => b.localeCompare(a))[0] ??
        (status === "published" && typeof r.updated_at === "string" ? r.updated_at : null);

      const derivedLastError =
        activeDeliveries.find((deliv) => typeof deliv.lastError === "string" && deliv.lastError)
          ?.lastError ?? null;

      return {
        id,
        organizationId: orgId,
        organizationName: orgNames.get(orgId) ?? ctx.activeOrg.displayName,
        entryKind:
          r.entry_kind === "idea" || r.entry_kind === "demand" ? r.entry_kind : "post",
        brandId,
        brandName: brandId ? (brandNames.get(brandId) ?? null) : null,
        campaignId,
        campaignName: campaignId ? (campaignNames.get(campaignId) ?? null) : null,
        assigneeUserId,
        assigneeName: assigneeUserId ? (memberNames.get(assigneeUserId) ?? null) : null,
        dueAt: typeof r.due_at === "string" ? r.due_at : null,
        title: String(r.title ?? ""),
        content: String(r.content ?? ""),
        mediaItems: parseMediaItems(r.media_items, orgId),
        targets: parseTargets(r.targets),
        targetOverrides: parseTargetOverrides(r.target_overrides, orgId),
        crosspostPolicy:
          r.crosspost_policy === "meta_native_ig_to_fb" ? "meta_native_ig_to_fb" : "explicit_only",
        tags: Array.isArray(r.tags) ? (r.tags as unknown[]).map(String) : [],
        clonedFromPostId:
          typeof r.cloned_from_post_id === "string" ? r.cloned_from_post_id : null,
        approvalRequired: Boolean(r.approval_required ?? true),
        rejectionReason: typeof r.rejection_reason === "string" ? r.rejection_reason : null,
        status,
        revision,
        approvedRevision:
          typeof r.approved_revision === "number" ? r.approved_revision : null,
        scheduledAt: typeof r.scheduled_for === "string" ? r.scheduled_for : null,
        scheduledTimezone:
          typeof r.scheduled_timezone === "string"
            ? r.scheduled_timezone
            : ctx.activeOrg.timezone,
        scheduledLocalAt:
          typeof r.scheduled_local_at === "string" ? r.scheduled_local_at : null,
        publishedAt: latestPublishedAt,
        lastError: derivedLastError,
        createdAt: String(r.created_at ?? new Date().toISOString()),
        updatedAt: typeof r.updated_at === "string" ? r.updated_at : "",
        deliveries,
      };
    });

    return {
      posts,
      total,
    };
  } catch {
    return { posts: [], total: 0, unavailable: true };
  }
}

export async function loadOverviewData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  effectiveOrgIds: string[],
): Promise<MarketingOverviewData> {
  const limite = 250;
  const [resultado, connBundle] = await Promise.all([
    loadPostsRecords(db, ctx, effectiveOrgIds, { limit: limite }),
    loadConnectionsAndDestinations(db, ctx.activeOrg.id),
  ]);
  const { posts, total } = resultado;
  // Uma perda de página ou de entregas não é uma contagem igual a zero.
  if (resultado.unavailable || !Number.isSafeInteger(total) || posts.length !== Math.min(limite, total)) {
    return { unavailable: true };
  }

  const thirtyDaysAgoMs = Date.now() - 30 * 24 * 60 * 60_000;
  let drafts = 0;
  let awaitingApproval = 0;
  let scheduled = 0;
  let publishedLast30d = 0;
  let failedOrAttention = 0;

  for (const p of posts) {
    if (p.status === "draft") drafts += 1;
    else if (p.status === "review" || p.status === "changes_requested") awaitingApproval += 1;
    else if (p.status === "scheduled" || p.status === "processing" || p.status === "approved") {
      scheduled += 1;
    } else if (p.status === "published") {
      const pubMs = p.publishedAt
        ? new Date(p.publishedAt).getTime()
        : new Date(p.updatedAt).getTime();
      if (pubMs >= thirtyDaysAgoMs) publishedLast30d += 1;
    } else if (
      p.status === "failed" ||
      p.status === "partial" ||
      p.status === "unknown"
    ) {
      failedOrAttention += 1;
    }
  }

  const upcomingPosts = posts
    .filter((p) => (p.status === "scheduled" || p.status === "approved") && p.scheduledAt)
    .sort((a, b) => String(a.scheduledAt).localeCompare(String(b.scheduledAt)))
    .slice(0, 8);

  const pendingApprovals = posts
    .filter((p) => p.status === "review" || p.status === "changes_requested")
    .slice(0, 8);

  const recentFailures = posts
    .filter((p) => p.status === "failed" || p.status === "partial" || p.status === "unknown")
    .slice(0, 6);

  const connectedDestinationsCount = connBundle.authorizedDestinations.filter(
    (d) => d.grantEnabled && d.connectionEnabled,
  ).length;

  return {
    unavailable: false,
    recorte: total > posts.length ? { exibidas: posts.length, total } : null,
    kpis: {
      drafts,
      awaitingApproval,
      scheduled,
      publishedLast30d,
      failedOrAttention,
    },
    upcomingPosts,
    pendingApprovals,
    recentFailures,
    connectedDestinationsCount,
  };
}

export async function loadCalendarData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  effectiveOrgIds: string[],
): Promise<{
  unavailable: boolean;
  posts: MarketingPostRecord[];
  events: MarketingCalendarEventRecord[];
  campaigns: Array<{ id: string; name: string; organizationId: string }>;
  members: MarketingTeamMember[];
  authorizedDestinations: Awaited<
    ReturnType<typeof loadConnectionsAndDestinations>
  >["authorizedDestinations"];
}> {
  const udb = asUntyped(db);
  const falha = {
    unavailable: true, posts: [], events: [], campaigns: [], members: [], authorizedDestinations: [],
  };
  if (!effectiveOrgIds.length || effectiveOrgIds.some((org) =>
    org !== ctx.activeOrg.id && (!ctx.consolidatedMode || !ctx.eligibleOrgs.some((o) => o.id === org))
  )) return falha;

  try {
    const [postagens, members, connBundle] = await Promise.all([
      loadPostsRecords(db, ctx, effectiveOrgIds, { calendar: true }),
      loadTeamMembers(db, ctx.activeOrg.id),
      loadConnectionsAndDestinations(db, ctx.activeOrg.id),
    ]);
    if (postagens.unavailable ||
        (ctx.selectedBrandId && postagens.posts.some((post) => post.brandId !== ctx.selectedBrandId))) return falha;

    let evQuery = udb
      .from("marketing_calendar_events")
      .select("*", { count: "exact" })
      .in("organization_id", effectiveOrgIds)
      .order("starts_on").order("id");
    if (ctx.selectedBrandId) evQuery = evQuery.eq("brand_id", ctx.selectedBrandId);
    const evRows = await lerConjunto((de, ate) => evQuery.range(de, ate));
    if (evRows.error) return falha;

    const linhas = evRows.data as Array<Record<string, unknown>>;
    if (linhas.some((e) => !effectiveOrgIds.includes(String(e.organization_id)) ||
        (ctx.selectedBrandId && e.brand_id !== ctx.selectedBrandId))) return falha;
    const events = linhas.map((e) => ({
      id: String(e.id),
      organizationId: String(e.organization_id),
      brandId: typeof e.brand_id === "string" ? e.brand_id : null,
      campaignId: typeof e.campaign_id === "string" ? e.campaign_id : null,
      eventType: mapEventKindToEventType(e.event_kind),
      title: String(e.title ?? ""),
      description: String(e.description ?? ""),
      startsOn: String(e.starts_on ?? ""),
      endsOn: String(e.ends_on ?? e.starts_on ?? ""),
      recurrenceRule: typeof e.recurrence_rule === "string" ? e.recurrence_rule : null,
      color: typeof e.color === "string" ? e.color : null,
      externalUid: typeof e.external_uid === "string" ? e.external_uid : null,
    }));

    const consulta = udb
      .from("marketing_campaigns")
      .select("id, name, organization_id", { count: "exact" })
      .in("organization_id", effectiveOrgIds)
      .eq("is_template", false)
      .order("name").order("id");
    const campRows = await lerConjunto((de, ate) => consulta.range(de, ate));
    if (campRows.error) return falha;
    const opcoes = campRows.data as Array<{ id: string; name: string; organization_id: string }>;
    if (opcoes.some((c) => !effectiveOrgIds.includes(c.organization_id))) return falha;

    return {
      unavailable: false,
      posts: postagens.posts,
      events,
      campaigns: opcoes.map((c) => ({ id: c.id, name: c.name, organizationId: c.organization_id })),
      members,
      authorizedDestinations: connBundle.authorizedDestinations,
    };
  } catch {
    return falha;
  }
}

export async function loadMediaLibraryData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  requestedOrgIds: string[],
): Promise<{ assets: MarketingMediaAssetRecord[] }> {
  const udb = asUntyped(db);
  const eligible = new Set(ctx.eligibleOrgs.map((org) => org.id));
  const effectiveOrgIds = requestedOrgIds.filter(
    (id) => eligible.has(id) && (ctx.consolidatedMode || id === ctx.activeOrg.id),
  );
  if (effectiveOrgIds.length === 0) return { assets: [] };

  try {
    let query = udb
      .from("marketing_media_assets")
      .select("*")
      .in("organization_id", effectiveOrgIds)
      .neq("source_kind", "google_drive")
      .is("archived_at", null)
      .order("created_at", { ascending: false });
    if (ctx.selectedBrandId) query = query.eq("brand_id", ctx.selectedBrandId);
    const { data: assetRows, error: assetError } = await query;
    if (assetError) throw assetError;

    const { data: postRows, error: postError } = await udb
      .from("marketing_posts")
      .select("media_items, target_overrides")
      .in("organization_id", effectiveOrgIds);

    if (postError) throw postError;
    const usageMap = new Map<string, number>();
    for (const p of (postRows as Array<Record<string, unknown>> | null) ?? []) {
      const seenInPost = new Set<string>();
      if (Array.isArray(p.media_items)) {
        for (const item of p.media_items as Array<Record<string, unknown>>) {
          if (item && typeof item.asset_id === "string") seenInPost.add(item.asset_id);
        }
      }
      if (p.target_overrides && typeof p.target_overrides === "object") {
        for (const ov of Object.values(
          p.target_overrides as Record<string, Record<string, unknown>>,
        )) {
          if (ov && Array.isArray(ov.media_items)) {
            for (const item of ov.media_items as Array<Record<string, unknown>>) {
              if (item && typeof item.asset_id === "string") seenInPost.add(item.asset_id);
            }
          }
        }
      }
      for (const aid of seenInPost) {
        usageMap.set(aid, (usageMap.get(aid) ?? 0) + 1);
      }
    }

    const brandNames = new Map(ctx.brands.map((b) => [b.id, b.name]));
    const rawList = ((assetRows as Array<Record<string, unknown>> | null) ?? []).filter(
      (row) => typeof row.organization_id === "string" && effectiveOrgIds.includes(row.organization_id)
        && row.source_kind !== "google_drive" && !row.archived_at,
    );

    const assets: MarketingMediaAssetRecord[] = await Promise.all(
      rawList.map(async (r) => {
        const id = String(r.id);
        const brandId = typeof r.brand_id === "string" ? r.brand_id : null;
        const orgId = String(r.organization_id);
        const origin = origemDaMidia(orgId, r);
        const { storage_bucket: storageBucket, storage_path: storagePath, external_url: publicUrl } = origin;
        const [resolvedPreviewUrl, coverUrl] = await Promise.all([
          previaDaMidia(db, orgId, origin),
          previaDaMidia(db, orgId, origin, true),
        ]);

        const rawSourceKind = String(r.source_kind ?? "upload");
        const sourceKind: MarketingMediaAssetRecord["sourceKind"] =
          rawSourceKind === "external_https" || rawSourceKind === "external_url"
            ? "external_url"
            : rawSourceKind === "estudio_export" || rawSourceKind === "derived_variant"
              ? rawSourceKind
              : "upload";

        return {
          id,
          organizationId: String(r.organization_id),
          brandId,
          brandName: brandId ? (brandNames.get(brandId) ?? null) : null,
          parentAssetId: typeof r.parent_asset_id === "string" ? r.parent_asset_id : null,
          variantLabel:
            typeof r.target_network_variant === "string" ? r.target_network_variant : null,
          sourceKind,
          estudioExportRef:
            typeof r.estudio_export_ref === "string" ? r.estudio_export_ref : null,
          title: String(r.title ?? ""),
          altText: String(r.alt_text ?? ""),
          tags: Array.isArray(r.tags) ? (r.tags as unknown[]).map(String) : [],
          mediaType:
            r.media_type === "video" || r.media_type === "document"
              ? r.media_type
              : "image",
          mimeType: String(r.mime_type ?? "image/jpeg"),
          storageBucket,
          storagePath,
          publicUrl,
          resolvedPreviewUrl,
          coverUrl,
          fileSizeBytes: toFiniteNumberOrNull(r.size_bytes),
          width: toFiniteNumberOrNull(r.width),
          height: toFiniteNumberOrNull(r.height),
          aspectRatio: typeof r.aspect_ratio === "string" ? r.aspect_ratio : null,
          durationSeconds: toFiniteNumberOrNull(r.duration_seconds),
          usedInPostsCount: usageMap.get(id) ?? 0,
          createdAt: String(r.created_at ?? new Date().toISOString()),
        };
      }),
    );

    return { assets };
  } catch {
    throw new Error("Não foi possível consultar a biblioteca de mídias.");
  }
}

function readProvenUtmCampaign(meta: unknown, customFields: unknown): string | null {
  const checkObj = (obj: unknown): string | null => {
    if (!obj || typeof obj !== "object") return null;
    const rec = obj as Record<string, unknown>;
    // Não contabiliza atribuição deduzida/provável pelo horário — apenas vínculo comprovado!
    if (
      rec.attribution_probable === true ||
      rec.origem_provavel === true ||
      rec.deduzida === true
    ) {
      return null;
    }
    if (typeof rec.utm_campaign === "string" && rec.utm_campaign.trim()) {
      return rec.utm_campaign.trim().toLowerCase();
    }
    if (rec.utm && typeof rec.utm === "object") {
      const utm = rec.utm as Record<string, unknown>;
      if (typeof utm.utm_campaign === "string" && utm.utm_campaign.trim()) {
        return utm.utm_campaign.trim().toLowerCase();
      }
    }
    return null;
  };
  return checkObj(meta) ?? checkObj(customFields);
}

export async function loadCampaignsData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  effectiveOrgIds: string[],
): Promise<{ campaigns: MarketingCampaignRecord[] }> {
  const udb = asUntyped(db);
  if (effectiveOrgIds.length === 0) return { campaigns: [] };

  try {
    let query = udb
      .from("marketing_campaigns")
      .select("*")
      .in("organization_id", effectiveOrgIds)
      .order("created_at", { ascending: false });
    if (ctx.selectedBrandId) query = query.eq("brand_id", ctx.selectedBrandId);
    const { data: campRows } = await query;

    const { data: postRows } = await udb
      .from("marketing_posts")
      .select("campaign_id")
      .in("organization_id", effectiveOrgIds);

    const postCountByCamp = new Map<string, number>();
    for (const p of (postRows as Array<{ campaign_id?: string | null }> | null) ?? []) {
      if (p.campaign_id) {
        postCountByCamp.set(p.campaign_id, (postCountByCamp.get(p.campaign_id) ?? 0) + 1);
      }
    }

    // Atribuição comprovada no CRM por utm_campaign
    const [{ data: contactRows }, { data: leadRows }] = await Promise.all([
      db
        .from("contacts")
        .select("id, source_metadata, custom_fields")
        .in("organization_id", effectiveOrgIds)
        .eq("is_anonymized", false)
        .limit(3000),
      db
        .from("crm_leads")
        .select("id, value_cents, status, source_metadata, custom_fields")
        .in("organization_id", effectiveOrgIds)
        .limit(3000),
    ]);

    const contactsByUtm = new Map<string, number>();
    for (const c of contactRows ?? []) {
      const utm = readProvenUtmCampaign(c.source_metadata, c.custom_fields);
      if (utm) contactsByUtm.set(utm, (contactsByUtm.get(utm) ?? 0) + 1);
    }

    const leadsByUtm = new Map<string, { count: number; revenueCents: number }>();
    for (const l of leadRows ?? []) {
      const utm = readProvenUtmCampaign(l.source_metadata, l.custom_fields);
      if (!utm) continue;
      const prev = leadsByUtm.get(utm) ?? { count: 0, revenueCents: 0 };
      prev.count += 1;
      if (l.status === "won" && typeof l.value_cents === "number") {
        prev.revenueCents += l.value_cents;
      }
      leadsByUtm.set(utm, prev);
    }

    const brandNames = new Map(ctx.brands.map((b) => [b.id, b.name]));

    const campaigns: MarketingCampaignRecord[] = (
      (campRows as Array<Record<string, unknown>> | null) ?? []
    ).map((r) => {
      const id = String(r.id);
      const brandId = typeof r.brand_id === "string" ? r.brand_id : null;
      const utmCampaign = typeof r.utm_campaign === "string" ? r.utm_campaign : null;
      const utmKey = utmCampaign?.trim().toLowerCase() ?? "";
      const leadStats = utmKey ? leadsByUtm.get(utmKey) : undefined;
      const isTemplate = Boolean(r.is_template || r.status === "template");

      return {
        id,
        organizationId: String(r.organization_id),
        brandId,
        brandName: brandId ? (brandNames.get(brandId) ?? null) : null,
        name: String(r.name ?? ""),
        slug: String(r.slug ?? ""),
        objective: String(r.objective ?? ""),
        briefing: String(r.briefing ?? ""),
        targetAudience: String(r.target_audience ?? ""),
        startDate: typeof r.starts_at === "string" ? r.starts_at : null,
        endDate: typeof r.ends_at === "string" ? r.ends_at : null,
        status: (
          ["planning", "active", "paused", "completed", "archived"].includes(String(r.status))
            ? r.status
            : "planning"
        ) as MarketingCampaignRecord["status"],
        isTemplate,
        templateName: isTemplate ? String(r.name ?? "") : null,
        channels: Array.isArray(r.channels) ? (r.channels as unknown[]).map(String) : [],
        tags: Array.isArray(r.tags) ? (r.tags as unknown[]).map(String) : [],
        utmSource: typeof r.utm_source === "string" ? r.utm_source : null,
        utmMedium: typeof r.utm_medium === "string" ? r.utm_medium : null,
        utmCampaign,
        utmContent: typeof r.utm_content === "string" ? r.utm_content : null,
        budgetCents: toFiniteNumberOrNull(r.budget_cents),
        currency: String(r.currency ?? "BRL"),
        postsCount: postCountByCamp.get(id) ?? 0,
        attributedContactsCount: utmKey ? (contactsByUtm.get(utmKey) ?? 0) : 0,
        attributedLeadsCount: leadStats?.count ?? 0,
        attributedRevenueCents: leadStats?.revenueCents ?? 0,
        createdAt: String(r.created_at ?? new Date().toISOString()),
      };
    });

    return { campaigns };
  } catch {
    return { campaigns: [] };
  }
}

export async function loadApprovalsData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  effectiveOrgIds: string[],
  options: { page?: number; postId?: string } = {},
): Promise<{
  posts: MarketingPostRecord[];
  total: number;
  pageSize: number;
  unavailable: boolean;
  versionsByPost: Record<string, MarketingVersionRecord[]>;
  commentsByPost: Record<string, MarketingPostCommentRecord[]>;
  linksByPost: Record<string, MarketingApprovalLinkRecord[]>;
}> {
  const udb = asUntyped(db);
  const pageSize = 50;
  const offset = (Math.max(1, options.page ?? 1) - 1) * pageSize;
  const [result, members] = await Promise.all([
    loadPostsRecords(db, ctx, effectiveOrgIds, { approvalQueue: true, limit: pageSize, offset }),
    loadTeamMembers(db, ctx.activeOrg.id),
  ]);
  const memberNames = new Map(members.map((m) => [m.userId, m.fullName]));
  const posts = result.posts;
  let unavailable = Boolean(result.unavailable);
  if (options.postId && !unavailable && !posts.some((post) => post.id === options.postId)) {
    const requested = await loadPostsRecords(db, ctx, effectiveOrgIds, {
      approvalQueue: true, postId: options.postId, limit: 1,
    });
    unavailable = Boolean(requested.unavailable);
    const exact = requested.posts.find((post) => post.id === options.postId);
    if (exact) posts.unshift(exact);
  }
  const paging = { total: result.total, pageSize, unavailable };

  const versionsByPost: Record<string, MarketingVersionRecord[]> = {};
  const commentsByPost: Record<string, MarketingPostCommentRecord[]> = {};
  const linksByPost: Record<string, MarketingApprovalLinkRecord[]> = {};

  if (posts.length === 0 || effectiveOrgIds.length === 0) {
    return { ...paging, posts, versionsByPost, commentsByPost, linksByPost };
  }

  const postIds = posts.map((p) => p.id);
  try {
    const [{ data: verRows }, { data: commRows }, { data: linkRows }] = await Promise.all([
      udb
        .from("marketing_versions")
        .select("*")
        .in("organization_id", effectiveOrgIds)
        .in("post_id", postIds)
        .order("revision", { ascending: false }),
      udb
        .from("marketing_post_comments")
        .select("*")
        .in("organization_id", effectiveOrgIds)
        .in("post_id", postIds)
        .order("created_at", { ascending: true }),
      udb
        .from("marketing_approval_links")
        .select("*")
        .in("organization_id", effectiveOrgIds)
        .in("post_id", postIds)
        .order("created_at", { ascending: false }),
    ]);

    for (const v of (verRows as Array<Record<string, unknown>> | null) ?? []) {
      const pid = String(v.post_id);
      const revision = Number(v.revision ?? 1);
      const payload =
        v.payload && typeof v.payload === "object"
          ? (v.payload as Record<string, unknown>)
          : {};
      const createdById = typeof v.created_by === "string" ? v.created_by : "";
      const arr = versionsByPost[pid] ?? [];
      arr.push({
        id: `${pid}:v${revision}`,
        postId: pid,
        revision,
        title: String(payload.title ?? ""),
        content: String(payload.content ?? ""),
        mediaUrls: Array.isArray(payload.media_items) ? payload.media_items : [],
        targets: Array.isArray(payload.targets) ? payload.targets : [],
        scheduledAt:
          typeof payload.scheduled_local_at === "string"
            ? payload.scheduled_local_at
            : typeof payload.scheduled_for === "string"
              ? payload.scheduled_for
              : null,
        createdBy: createdById ? (memberNames.get(createdById) ?? createdById) : "",
        createdAt: String(v.created_at ?? new Date().toISOString()),
      });
      versionsByPost[pid] = arr;
    }

    for (const c of (commRows as Array<Record<string, unknown>> | null) ?? []) {
      const pid = String(c.post_id);
      const authorUserId = typeof c.author_user_id === "string" ? c.author_user_id : null;
      const kind = String(c.kind ?? "comment");
      const externalName =
        typeof c.external_author_name === "string" && c.external_author_name.trim()
          ? c.external_author_name.trim()
          : null;
      const authorName =
        externalName ??
        (authorUserId ? (memberNames.get(authorUserId) ?? "Equipe") : "Equipe");
      const arr = commentsByPost[pid] ?? [];
      arr.push({
        id: String(c.id),
        postId: pid,
        revision: Number(c.revision ?? 1),
        authorUserId,
        authorName,
        visibility: kind.startsWith("external_") ? "external_review" : "internal",
        body: String(c.body ?? ""),
        createdAt: String(c.created_at ?? new Date().toISOString()),
      });
      commentsByPost[pid] = arr;
    }

    for (const l of (linkRows as Array<Record<string, unknown>> | null) ?? []) {
      const pid = String(l.post_id);
      const tokenHash = typeof l.token_hash === "string" ? l.token_hash : "";
      const arr = linksByPost[pid] ?? [];
      arr.push({
        id: String(l.id),
        postId: pid,
        revision: Number(l.revision ?? 1),
        tokenHint: tokenHash.length >= 8 ? `${tokenHash.slice(0, 6)}…` : "",
        reviewerLabel: typeof l.reviewer_label === "string" ? l.reviewer_label : null,
        expiresAt: String(l.expires_at ?? new Date().toISOString()),
        decidedAt: typeof l.decided_at === "string" ? l.decided_at : null,
        decision:
          l.decision === "approved" || l.decision === "changes_requested"
            ? l.decision
            : null,
        decisionNote: typeof l.decision_note === "string" ? l.decision_note : null,
        revokedAt: typeof l.revoked_at === "string" ? l.revoked_at : null,
        createdAt: String(l.created_at ?? new Date().toISOString()),
      });
      linksByPost[pid] = arr;
    }
  } catch {
    // Continua com mapas vazios se ainda não houver registros
  }

  return { ...paging, posts, versionsByPost, commentsByPost, linksByPost };
}

export async function loadPerformanceData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  effectiveOrgIds: string[],
  periodDays = 30,
): Promise<MarketingPerformanceData> {
  const udb = asUntyped(db);
  const safeDays = [7, 14, 30, 60, 90].includes(periodDays) ? periodDays : 30;
  const today = new Date();
  const endMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const startMs = endMs - (safeDays - 1) * 86_400_000;
  const prevEndMs = startMs - 86_400_000;
  const prevStartMs = prevEndMs - (safeDays - 1) * 86_400_000;

  const fmtDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const periodStart = fmtDate(startMs);
  const periodEnd = fmtDate(endMs);
  const previousStart = fmtDate(prevStartMs);
  const previousEnd = fmtDate(prevEndMs);

  let currentSnaps: Array<Record<string, unknown>> = [];
  let prevSnaps: Array<Record<string, unknown>> = [];
  let publishedPosts: Array<Record<string, unknown>> = [];
  let publishedDeliveries: Array<Record<string, unknown>> = [];
  let reports: MarketingReportRecord[] = [];
  let schedules: MarketingReportScheduleRecord[] = [];

  if (effectiveOrgIds.length > 0) {
    try {
      let snapQuery = udb
        .from("marketing_metric_snapshots")
        .select("*")
        .in("organization_id", effectiveOrgIds)
        .gte("snapshot_date", previousStart)
        .lte("snapshot_date", periodEnd);
      if (ctx.selectedBrandId) snapQuery = snapQuery.eq("brand_id", ctx.selectedBrandId);
      const { data: snapRows } = await snapQuery;

      for (const s of (snapRows as Array<Record<string, unknown>> | null) ?? []) {
        const d = String(s.snapshot_date ?? "");
        if (d >= periodStart && d <= periodEnd) currentSnaps.push(s);
        else if (d >= previousStart && d <= previousEnd) prevSnaps.push(s);
      }

      let postQ = udb
        .from("marketing_posts")
        .select("id, title, status, brand_id, scheduled_for, updated_at, targets")
        .in("organization_id", effectiveOrgIds)
        .in("status", ["published", "partial"]);
      if (ctx.selectedBrandId) postQ = postQ.eq("brand_id", ctx.selectedBrandId);

      const [{ data: pRows }, { data: delivRows }, { data: repRows }, { data: schedRows }] =
        await Promise.all([
          postQ,
          udb
            .from("marketing_deliveries")
            .select(
              "id, post_id, platform, status, confirmed_at, submitted_at, metrics, created_at, updated_at",
            )
            .in("organization_id", effectiveOrgIds)
            .eq("status", "published"),
          udb
            .from("marketing_reports")
            .select("*")
            .in("organization_id", effectiveOrgIds)
            .order("created_at", { ascending: false })
            .limit(30),
          udb
            .from("marketing_report_schedules")
            .select("*")
            .in("organization_id", effectiveOrgIds)
            .order("created_at", { ascending: false }),
        ]);

      publishedPosts = (pRows as Array<Record<string, unknown>> | null) ?? [];
      publishedDeliveries = (delivRows as Array<Record<string, unknown>> | null) ?? [];

      reports = ((repRows as Array<Record<string, unknown>> | null) ?? []).map((r) => {
        const summaryJson =
          r.summary_json && typeof r.summary_json === "object"
            ? (r.summary_json as Record<string, unknown>)
            : {};
        const tokenHash = typeof r.share_token_hash === "string" ? r.share_token_hash : "";
        const hintFromSummary =
          typeof summaryJson.share_token_hint === "string"
            ? summaryJson.share_token_hint
            : null;
        return {
          id: String(r.id),
          brandId: typeof r.brand_id === "string" ? r.brand_id : null,
          title: String(r.title ?? ""),
          periodStart: String(r.period_start ?? periodStart),
          periodEnd: String(r.period_end ?? periodEnd),
          networks: Array.isArray(r.networks) ? (r.networks as unknown[]).map(String) : [],
          shareTokenHint:
            hintFromSummary ?? (tokenHash.length >= 8 ? `${tokenHash.slice(0, 6)}…` : null),
          shareExpiresAt: typeof r.share_expires_at === "string" ? r.share_expires_at : null,
          shareRevokedAt: typeof r.share_revoked_at === "string" ? r.share_revoked_at : null,
          createdAt: String(r.created_at ?? new Date().toISOString()),
        };
      });

      schedules = ((schedRows as Array<Record<string, unknown>> | null) ?? []).map((s) => {
        const cadence = s.cadence === "monthly" ? "monthly" : "weekly";
        const nextRunDt =
          typeof s.next_run_at === "string" ? new Date(s.next_run_at) : null;
        const validNextRun = nextRunDt && !Number.isNaN(nextRunDt.getTime()) ? nextRunDt : null;
        return {
          id: String(s.id),
          brandId: typeof s.brand_id === "string" ? s.brand_id : null,
          title: String(s.title ?? ""),
          cadence,
          dayOfWeek: cadence === "weekly" ? typeof s.day_of_week === "number" ? s.day_of_week : validNextRun?.getUTCDay() ?? 1 : null,
          dayOfMonth: cadence === "monthly" ? typeof s.day_of_month === "number" ? s.day_of_month : validNextRun?.getUTCDate() ?? 1 : null,
          timezone: typeof s.timezone === "string" ? s.timezone : ctx.activeOrg.timezone,
          recipientEmails: Array.isArray(s.recipients)
            ? (s.recipients as unknown[]).map(String)
            : [],
          networks: [],
          enabled: Boolean(s.enabled ?? true),
          lastGeneratedAt: typeof s.last_run_at === "string" ? s.last_run_at : null,
          lastError: typeof s.last_error === "string" ? s.last_error : null,
          createdAt: String(s.created_at ?? new Date().toISOString()),
        };
      });
    } catch {
      currentSnaps = [];
      prevSnaps = [];
    }
  }

  // Distinção rigorosa entre 0 (medido como zero) e null (indisponível / não retornado)
  const sumNullable = (rows: Array<Record<string, unknown>>, field: string): number | null => {
    let seenAnyNumber = false;
    let acc = 0;
    for (const r of rows) {
      const n = toFiniteNumberOrNull(r[field]);
      if (n !== null) {
        seenAnyNumber = true;
        acc += n;
      }
    }
    return seenAnyNumber ? acc : null;
  };

  const sumExtraNullable = (
    rows: Array<Record<string, unknown>>,
    extraKey: string,
  ): number | null => {
    let seen = false;
    let acc = 0;
    for (const r of rows) {
      if (r.extra_metrics && typeof r.extra_metrics === "object") {
        const extra = r.extra_metrics as Record<string, unknown>;
        const n = toFiniteNumberOrNull(extra[extraKey]);
        if (n !== null) {
          seen = true;
          acc += n;
        }
      }
    }
    return seen ? acc : null;
  };

  const sumInteractions = (rows: Array<Record<string, unknown>>): number | null => {
    let seen = false;
    let total = 0;
    for (const r of rows) {
      for (const f of ["likes", "comments", "shares", "saves"]) {
        const n = toFiniteNumberOrNull(r[f]);
        if (n !== null) {
          seen = true;
          total += n;
        }
      }
    }
    return seen ? total : null;
  };

  const postMap = new Map(publishedPosts.map((p) => [String(p.id), p]));
  const publishedAtByPost = new Map<string, string>();
  const deliveryMap = new Map<
    string,
    { postId: string; platform: string; publishedAt: string; metrics: Record<string, unknown> | null }
  >();

  for (const d of publishedDeliveries) {
    const pid = String(d.post_id ?? "");
    if (ctx.selectedBrandId && !postMap.has(pid)) continue;
    const pubIso = String(
      d.confirmed_at ?? d.submitted_at ?? d.updated_at ?? d.created_at ?? "",
    );
    if (pubIso) {
      const prev = publishedAtByPost.get(pid);
      if (!prev || pubIso > prev) publishedAtByPost.set(pid, pubIso);
    }
    deliveryMap.set(String(d.id), {
      postId: pid,
      platform: String(d.platform ?? ""),
      publishedAt: pubIso,
      metrics:
        d.metrics && typeof d.metrics === "object"
          ? (d.metrics as Record<string, unknown>)
          : null,
    });
  }

  for (const p of publishedPosts) {
    const pid = String(p.id);
    if (!publishedAtByPost.has(pid) && typeof p.updated_at === "string") {
      publishedAtByPost.set(pid, p.updated_at);
    }
  }

  let postsPublished = 0;
  let previousPostsPublished = 0;
  for (const pubIso of publishedAtByPost.values()) {
    const dt = pubIso.slice(0, 10);
    if (dt >= periodStart && dt <= periodEnd) postsPublished += 1;
    else if (dt >= previousStart && dt <= previousEnd) previousPostsPublished += 1;
  }

  // Série diária
  const byDay = new Map<string, MarketingMetricPoint>();
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
    const d = fmtDate(ms);
    byDay.set(d, {
      date: d,
      impressions: 0,
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      clicks: 0,
    });
  }
  for (const s of currentSnaps) {
    const d = String(s.snapshot_date ?? "");
    const pt = byDay.get(d);
    if (!pt) continue;
    const imp = toFiniteNumberOrNull(s.impressions);
    const vw = toFiniteNumberOrNull(s.views);
    const lk = toFiniteNumberOrNull(s.likes);
    const cm = toFiniteNumberOrNull(s.comments);
    const sh = toFiniteNumberOrNull(s.shares);
    const sv = toFiniteNumberOrNull(s.saves);
    const cl = toFiniteNumberOrNull(s.clicks);
    if (imp !== null) pt.impressions += imp;
    if (vw !== null) pt.views += vw;
    if (lk !== null) pt.likes += lk;
    if (cm !== null) pt.comments += cm;
    if (sh !== null) pt.shares += sh;
    if (sv !== null) pt.saves += sv;
    if (cl !== null) pt.clicks += cl;
  }

  // Alcance separado por rede (NUNCA somado como pessoas únicas entre redes distintas!)
  const networksSeen = new Set<string>();
  for (const s of currentSnaps) {
    if (typeof s.network === "string" && s.network) networksSeen.add(s.network);
  }
  const reachByNetwork: MarketingNetworkReachCard[] = [...networksSeen].map((net) => {
    const netRows = currentSnaps.filter((s) => s.network === net);
    const accountRows = netRows.filter((s) => s.scope_kind === "account_daily");
    return {
      network: net,
      networkLabel: getNetworkLabel(net),
      reach: sumNullable(netRows, "reach"),
      impressions: sumNullable(netRows, "impressions"),
      followersCount: sumLatestAccountFollowers(accountRows),
      followersDelta: sumNullable(accountRows, "followers_delta"),
      profileViews: sumExtraNullable(netRows, "profile_views"),
      engagementTotal: sumInteractions(netRows) ?? 0,
    };
  });

  // Ranking de conteúdos (via snapshots de delivery + métricas das próprias entregas do período)
  const byPostMetric = new Map<
    string,
    {
      postId: string;
      platform: string;
      publishedAt: string | null;
      impressions: number | null;
      reach: number | null;
      likes: number | null;
      comments: number | null;
      shares: number | null;
      clicks: number | null;
    }
  >();

  const pickMax = (a: number | null | undefined, b: unknown): number | null => {
    const bn = toFiniteNumberOrNull(b);
    if (a === null || a === undefined) return bn;
    if (bn === null) return a;
    return Math.max(a, bn);
  };

  for (const s of currentSnaps) {
    if (s.scope_kind !== "delivery" || typeof s.delivery_id !== "string") continue;
    const deliv = deliveryMap.get(s.delivery_id);
    if (!deliv || !deliv.postId) continue;
    const platform = String(s.network ?? deliv.platform ?? "");
    const key = `${deliv.postId}:${platform}`;
    const existing = byPostMetric.get(key);
    byPostMetric.set(key, {
      postId: deliv.postId,
      platform,
      publishedAt: deliv.publishedAt || existing?.publishedAt || null,
      impressions: pickMax(existing?.impressions, s.impressions),
      reach: pickMax(existing?.reach, s.reach),
      likes: pickMax(existing?.likes, s.likes),
      comments: pickMax(existing?.comments, s.comments),
      shares: pickMax(existing?.shares, s.shares),
      clicks: pickMax(existing?.clicks, s.clicks),
    });
  }

  for (const deliv of deliveryMap.values()) {
    const dt = deliv.publishedAt.slice(0, 10);
    if (dt < periodStart || dt > periodEnd) continue;
    const key = `${deliv.postId}:${deliv.platform}`;
    if (byPostMetric.has(key) || !deliv.metrics) continue;
    byPostMetric.set(key, {
      postId: deliv.postId,
      platform: deliv.platform,
      publishedAt: deliv.publishedAt || null,
      impressions: toFiniteNumberOrNull(deliv.metrics.impressions),
      reach: toFiniteNumberOrNull(deliv.metrics.reach),
      likes: toFiniteNumberOrNull(deliv.metrics.likes),
      comments: toFiniteNumberOrNull(deliv.metrics.comments),
      shares: toFiniteNumberOrNull(deliv.metrics.shares),
      clicks: toFiniteNumberOrNull(deliv.metrics.clicks),
    });
  }

  const topPosts = [...byPostMetric.values()]
    .map((m) => {
      const p = postMap.get(m.postId);
      return {
        postId: m.postId,
        title: p ? String(p.title ?? "Publicação") : "Publicação",
        platform: m.platform,
        publishedAt: m.publishedAt ?? publishedAtByPost.get(m.postId) ?? null,
        impressions: m.impressions,
        reach: m.reach,
        likes: m.likes,
        comments: m.comments,
        shares: m.shares,
        clicks: m.clicks,
      };
    })
    .sort(
      (a, b) =>
        (b.likes ?? 0) +
        (b.comments ?? 0) +
        (b.shares ?? 0) +
        (b.clicks ?? 0) -
        ((a.likes ?? 0) + (a.comments ?? 0) + (a.shares ?? 0) + (a.clicks ?? 0)),
    )
    .slice(0, 12);

  // Melhores horários com tamanho da amostra real (n)
  const slotAgg = new Map<
    string,
    { weekday: number; hour: number; count: number; sumEng: number }
  >();
  for (const item of topPosts) {
    if (!item.publishedAt) continue;
    const dt = new Date(item.publishedAt);
    if (Number.isNaN(dt.getTime())) continue;
    const weekday = dt.getUTCDay();
    const hour = dt.getUTCHours();
    const key = `${weekday}:${hour}`;
    const eng =
      (item.likes ?? 0) +
      (item.comments ?? 0) * 2 +
      (item.shares ?? 0) * 3 +
      (item.clicks ?? 0);
    const prev = slotAgg.get(key) ?? { weekday, hour, count: 0, sumEng: 0 };
    prev.count += 1;
    prev.sumEng += eng;
    slotAgg.set(key, prev);
  }

  const bestHours: MarketingBestHourSlot[] = [...slotAgg.values()]
    .map((s) => ({
      weekday: s.weekday,
      hour: s.hour,
      sampleCount: s.count,
      avgEngagement: Math.round((s.sumEng / s.count) * 10) / 10,
    }))
    .sort((a, b) => b.avgEngagement - a.avgEngagement)
    .slice(0, 6);

  return {
    periodDays: safeDays,
    periodStart,
    periodEnd,
    previousStart,
    previousEnd,
    totals: {
      impressions: sumNullable(currentSnaps, "impressions"),
      previousImpressions: sumNullable(prevSnaps, "impressions"),
      views: sumNullable(currentSnaps, "views"),
      previousViews: sumNullable(prevSnaps, "views"),
      clicks: sumNullable(currentSnaps, "clicks"),
      previousClicks: sumNullable(prevSnaps, "clicks"),
      interactions: sumInteractions(currentSnaps),
      previousInteractions: sumInteractions(prevSnaps),
      postsPublished,
      previousPostsPublished,
    },
    series: [...byDay.values()],
    reachByNetwork,
    topPosts,
    bestHours,
    totalSampleSize: topPosts.length,
    reports,
    schedules,
  };
}

export async function loadInteractionsData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  effectiveOrgIds: string[],
): Promise<{
  interactions: MarketingInteractionRecord[];
  savedReplies: MarketingSavedReplyRecord[];
  members: MarketingTeamMember[];
  crmContacts: Array<{ id: string; label: string }>;
}> {
  const udb = asUntyped(db);
  const members = await loadTeamMembers(db, ctx.activeOrg.id);
  const memberMap = new Map(members.map((m) => [m.userId, m.fullName]));

  let interactions: MarketingInteractionRecord[] = [];
  let savedReplies: MarketingSavedReplyRecord[] = [];
  let crmContacts: Array<{ id: string; label: string }> = [];

  if (effectiveOrgIds.length === 0) {
    return { interactions, savedReplies, members, crmContacts };
  }

  try {
    const [
      { data: intRows },
      { data: replyRows },
      { data: contactRows },
      { data: postRows },
      { data: grantRows },
    ] = await Promise.all([
      udb
        .from("marketing_social_interactions")
        .select("*")
        .in("organization_id", effectiveOrgIds)
        .neq("resolution_status", "archived")
        .order("occurred_at", { ascending: false })
        .limit(150),
      udb
        .from("marketing_saved_replies")
        .select("*")
        .in("organization_id", effectiveOrgIds)
        .order("title", { ascending: true }),
      db
        .from("contacts")
        .select("id, name, display_name, phone_number")
        .eq("organization_id", ctx.activeOrg.id)
        .eq("is_anonymized", false)
        .order("updated_at", { ascending: false })
        .limit(80),
      udb
        .from("marketing_posts")
        .select("id, title, brand_id")
        .in("organization_id", effectiveOrgIds)
        .limit(300),
      udb
        .from("marketing_destination_grants")
        .select("id, brand_id")
        .in("organization_id", effectiveOrgIds),
    ]);

    const postMap = new Map(
      (
        (postRows as Array<{ id: string; title: string; brand_id?: string | null }> | null) ?? []
      ).map((p) => [p.id, { title: p.title, brandId: p.brand_id ?? null }]),
    );
    const grantBrandMap = new Map(
      ((grantRows as Array<{ id: string; brand_id?: string | null }> | null) ?? []).map((g) => [
        g.id,
        g.brand_id ?? null,
      ]),
    );
    const contactMap = new Map(
      (contactRows ?? []).map((c) => [
        c.id,
        rotuloDoContato(c),
      ]),
    );

    crmContacts = (contactRows ?? []).map((c) => ({
      id: c.id,
      label: rotuloDoContato(c),
    }));

    const mappedInteractions = ((intRows as Array<Record<string, unknown>> | null) ?? []).map(
      (r) => {
        const postId = typeof r.post_id === "string" ? r.post_id : null;
        const grantId =
          typeof r.destination_grant_id === "string" ? r.destination_grant_id : null;
        const postInfo = postId ? postMap.get(postId) : undefined;
        const brandId =
          postInfo?.brandId ?? (grantId ? (grantBrandMap.get(grantId) ?? null) : null);
        const assigneeUserId =
          typeof r.assignee_user_id === "string" ? r.assignee_user_id : null;
        const contactId = typeof r.contact_id === "string" ? r.contact_id : null;
        const rawStatus = String(r.resolution_status ?? "unresolved");

        return {
          id: String(r.id),
          organizationId: String(r.organization_id),
          brandId,
          postId,
          postTitle: postInfo?.title ?? null,
          provider: getProviderTitle(String(r.provider ?? "")),
          platform: String(r.network ?? "instagram"),
          interactionType: (
            ["comment", "mention", "dm", "review"].includes(String(r.interaction_kind))
              ? r.interaction_kind
              : "comment"
          ) as MarketingInteractionRecord["interactionType"],
          externalId: String(r.external_interaction_id ?? ""),
          authorName: typeof r.author_name === "string" ? r.author_name : null,
          authorHandle: typeof r.author_handle === "string" ? r.author_handle : null,
          rating: typeof r.rating === "number" ? r.rating : null,
          body: String(r.body ?? ""),
          status: (
            rawStatus === "in_progress" || rawStatus === "resolved" ? rawStatus : "unresolved"
          ) as MarketingInteractionRecord["status"],
          assigneeUserId,
          assigneeName: assigneeUserId ? (memberMap.get(assigneeUserId) ?? null) : null,
          contactId,
          contactName: contactId ? (contactMap.get(contactId) ?? null) : null,
          conversationId:
            typeof r.conversation_id === "string" ? r.conversation_id : null,
          tags: Array.isArray(r.tags) ? (r.tags as unknown[]).map(String) : [],
          internalNotes: formatInternalNotes(r.internal_notes),
          replyWindowExpiresAt:
            typeof r.reply_window_expires_at === "string" ? r.reply_window_expires_at : null,
          repliedText: typeof r.last_reply_text === "string" ? r.last_reply_text : null,
          repliedAt: typeof r.last_replied_at === "string" ? r.last_replied_at : null,
          occurredAt: String(r.occurred_at ?? new Date().toISOString()),
        };
      },
    );

    interactions = ctx.selectedBrandId
      ? mappedInteractions.filter((item) => item.brandId === ctx.selectedBrandId)
      : mappedInteractions;

    savedReplies = ((replyRows as Array<Record<string, unknown>> | null) ?? []).map((s) => {
      const networks = Array.isArray(s.networks) ? (s.networks as unknown[]).map(String) : [];
      const tags = Array.isArray(s.tags) ? (s.tags as unknown[]).map(String) : [];
      return {
        id: String(s.id),
        brandId: null,
        title: String(s.title ?? ""),
        shortcut: tags[0] ?? null,
        platform: networks[0] ?? null,
        body: String(s.body ?? ""),
      };
    });
  } catch {
    // Continua com listas vazias
  }

  return { interactions, savedReplies, members, crmContacts };
}

export async function loadAccountsWorkspaceData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
): Promise<MarketingAccountsWorkspaceData> {
  const bundle = await loadConnectionsAndDestinations(db, ctx.activeOrg.id);

  const byIdentity = new Map<
    string,
    {
      canonicalIdentityKey: string;
      networkLabel: string;
      providers: Set<string>;
      entries: Array<{
        destinationId: string;
        displayName: string;
        providerTitle: string;
        connectionLabel: string;
      }>;
    }
  >();

  for (const d of bundle.remoteDestinations) {
    if (!d.canonicalIdentityKey) continue;
    const prev = byIdentity.get(d.canonicalIdentityKey) ?? {
      canonicalIdentityKey: d.canonicalIdentityKey,
      networkLabel: d.networkLabel,
      providers: new Set<string>(),
      entries: [],
    };
    prev.providers.add(d.providerId);
    prev.entries.push({
      destinationId: d.id,
      displayName: d.displayName,
      providerTitle: d.providerTitle,
      connectionLabel: d.connectionLabel,
    });
    byIdentity.set(d.canonicalIdentityKey, prev);
  }

  const duplicateIdentities = [...byIdentity.values()]
    .filter((item) => item.providers.size > 1 || item.entries.length > 1)
    .map(({ canonicalIdentityKey, networkLabel, entries }) => ({
      canonicalIdentityKey,
      networkLabel,
      entries,
    }));

  return {
    providerCatalog: MARKETING_PROVIDER_CATALOG,
    connections: bundle.connections,
    remoteDestinations: bundle.remoteDestinations,
    authorizedDestinations: bundle.authorizedDestinations,
    duplicateIdentities,
    capabilityMatrix: MARKETING_CAPABILITY_MATRIX,
  };
}

export async function loadBrandAndCostsData(
  db: ReturnType<typeof createAdminClient>,
  ctx: MarketingWorkspaceContext,
  effectiveOrgIds: string[],
): Promise<MarketingBrandWorkspaceData> {
  const udb = asUntyped(db);
  const orgId = ctx.activeOrg.id;
  const scopedOrgIds = effectiveOrgIds.length > 0 ? effectiveOrgIds : [orgId];
  const brands = await loadBrandsForOrgs(db, [orgId]);

  let dossier: MarketingBrandDossierSummary = {
    hasDossier: false,
    brandSummary: null,
    toneOfVoice: null,
    editorialPillars: [],
    targetAudience: null,
    approvedAt: null,
    characters: [],
  };

  try {
    const [{ data: identityRow }, { data: charRows }] = await Promise.all([
      db
        .from("organization_brand_identities")
        .select("*")
        .eq("organization_id", orgId)
        .maybeSingle(),
      db
        .from("brand_characters")
        .select("id, name, role_title, pillar, tone_voice, is_active")
        .eq("organization_id", orgId)
        .eq("is_active", true)
        .order("name", { ascending: true }),
    ]);

    const pillars = Array.from(
      new Set((charRows ?? []).map((c) => c.pillar).filter((p): p is string => Boolean(p))),
    );

    if (identityRow) {
      const summaryParts = [
        identityRow.purpose,
        identityRow.positioning,
        identityRow.brand_promise,
      ].filter((s): s is string => typeof s === "string" && s.trim().length > 0);

      dossier = {
        hasDossier: true,
        brandSummary: summaryParts.length > 0 ? summaryParts.join(" · ") : null,
        toneOfVoice: identityRow.tone_of_voice,
        editorialPillars: pillars,
        targetAudience: identityRow.target_audience,
        approvedAt: identityRow.approved_at,
        characters: (charRows ?? []).map((c) => ({
          id: c.id,
          name: c.name,
          roleTitle: c.role_title,
          personaSummary: c.tone_voice,
        })),
      };
    }
  } catch {
    // Dossiê opcional
  }

  // Painel Transparente de Custos em 4 Blocos Separados (mês corrente UTC)
  const now = new Date();
  const monthStartIso = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  ).toISOString();
  const periodStart = monthStartIso.slice(0, 10);
  const periodEnd = now.toISOString().slice(0, 10);

  let aiCallsCount = 0;
  let aiInputTokens = 0;
  let aiOutputTokens = 0;
  let aiCostUsdCents = 0;
  let budgetLimitUsdCents: number | null = null;

  try {
    const [{ data: llmRows }, { data: budgetRows }, { data: orgRow }] = await Promise.all([
      db
        .from("llm_calls")
        .select("input_tokens, output_tokens, cost_cents")
        .in("organization_id", scopedOrgIds)
        .gte("created_at", monthStartIso)
        .limit(5000),
      db
        .from("ai_budgets")
        .select("monthly_limit_cents")
        .in("organization_id", scopedOrgIds),
      db.from("organizations").select("settings").eq("id", orgId).maybeSingle(),
    ]);

    for (const r of llmRows ?? []) {
      aiCallsCount += 1;
      aiInputTokens += r.input_tokens ?? 0;
      aiOutputTokens += r.output_tokens ?? 0;
      aiCostUsdCents += r.cost_cents ?? 0;
    }

    const positiveBudgets = (budgetRows ?? [])
      .map((b) => Number(b.monthly_limit_cents ?? 0))
      .filter((v) => v > 0);
    if (positiveBudgets.length > 0) {
      budgetLimitUsdCents = positiveBudgets.reduce((acc, v) => acc + v, 0);
    } else if (orgRow?.settings && typeof orgRow.settings === "object") {
      const s = orgRow.settings as Record<string, unknown>;
      if (typeof s.ai_monthly_budget_cents === "number") {
        budgetLimitUsdCents = s.ai_monthly_budget_cents;
      }
    }
  } catch {
    // Sem chamadas LLM
  }

  let socialOpsCount = 0;
  let socialOpsCostCents = 0;
  let socialOpsCurrency = "BRL";
  let mediaOpsCostCents = 0;
  let mediaOpsCurrency = "BRL";

  try {
    const { data: costRows } = await udb
      .from("marketing_operation_costs")
      .select("cost_category, units, estimated_cost_cents, currency")
      .in("organization_id", scopedOrgIds)
      .gte("occurred_at", monthStartIso);

    for (const c of (costRows as Array<Record<string, unknown>> | null) ?? []) {
      const cat = String(c.cost_category ?? "");
      const units = toFiniteNumberOrNull(c.units) ?? 1;
      const cents = toFiniteNumberOrNull(c.estimated_cost_cents) ?? 0;
      const curr = typeof c.currency === "string" && c.currency ? c.currency : "BRL";
      if (cat === "social_provider") {
        socialOpsCount += units;
        socialOpsCostCents += cents;
        socialOpsCurrency = curr;
      } else if (cat === "media_storage_processing") {
        mediaOpsCostCents += cents;
        mediaOpsCurrency = curr;
      }
    }
  } catch {
    // Tabela opcional
  }

  let assetsCount = 0;
  let totalBytes = 0;
  try {
    const { data: mediaRows } = await udb
      .from("marketing_media_assets")
      .select("size_bytes")
      .in("organization_id", scopedOrgIds)
      .is("archived_at", null);

    for (const m of (mediaRows as Array<{ size_bytes?: unknown }> | null) ?? []) {
      assetsCount += 1;
      const b = toFiniteNumberOrNull(m.size_bytes);
      if (b !== null) totalBytes += b;
    }
  } catch {
    // Sem ativos
  }

  let adsConnected = false;
  try {
    const conexaoAnuncios = await existeConexaoDeLeitura(db, orgId, "meta_ads");
    adsConnected = conexaoAnuncios.conectada;
  } catch {
    adsConnected = false;
  }

  const costs: MarketingCostBreakdown = {
    periodStart,
    periodEnd,
    aiUsage: {
      callsCount: aiCallsCount,
      inputTokens: aiInputTokens,
      outputTokens: aiOutputTokens,
      costUsdCents: aiCostUsdCents,
      budgetLimitUsdCents,
    },
    socialProviderOps: {
      operationsCount: socialOpsCount,
      estimatedCostCents: socialOpsCostCents,
      currency: socialOpsCurrency,
    },
    mediaStorageProcessing: {
      assetsCount,
      totalBytes,
      estimatedCostCents: mediaOpsCostCents,
      currency: mediaOpsCurrency,
    },
    paidAdsInvestment: {
      connected: adsConnected,
      spendCents: null,
      currency: "BRL",
      note: adsConnected
        ? "Conta de anúncios pagos conectada. Consulte o investimento ao vivo no painel dedicado de Anúncios (os gastos de mídia paga são lidos sob demanda, sem mistura com custos operacionais)."
        : "Nenhuma conta de anúncios pagos conectada para esta empresa. Conecte em Configurações para acompanhar o investimento em mídia paga.",
    },
  };

  return { brands, dossier, costs };
}
