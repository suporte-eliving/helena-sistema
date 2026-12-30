import { agendamentoDoCalendario, lerEntregasDoCalendario } from "@/lib/marketing/agendamento-editorial";
import { statusEditorialNoBanco } from "@/lib/marketing/status-editorial";
import { lerConjunto } from "@/lib/operacoes/paginas";
import { STATUS_OPERANTE } from "@/lib/organizacao/operante";
import { roleAtLeast } from "@/lib/auth/types";
import {
  getNetworkLabel,
  getProviderTitle,
  isValidIanaTimeZone,
  type MarketingCostBreakdown,
  type MarketingOperationalHealth,
  utcIsoToLocalDateTime,
} from "@/lib/channels/marketing/contracts";
import { createAdminClient } from "@/lib/supabase/admin";

export interface IncludedOrganizationRef {
  id: string;
  display_name: string;
}

export const CROSS_NETWORK_REACH_METHODOLOGY_NOTE =
  "O alcance (contas únicas alcançadas) é apresentado separadamente por rede social. Redes distintas não desduplicam público entre si; somar alcance entre canais inflaria artificialmente o número de pessoas únicas.";

/**
 * Valida escopo de empresa única ou consolidado multiempresa.
 * Confere no banco (`user_organizations` + `holding_group_organizations` + `organizations`)
 * se o usuário autenticado possui papel `manager+` ativo em CADA empresa solicitada.
 */
export async function resolveAuthorizedMarketingOrgs(params: {
  activeOrgId: string;
  activeOrgName: string;
  userId: string;
  isPlatformAdminRead?: boolean;
  supportOrgId?: string | null;
  scope?: "single" | "consolidated";
  holdingId?: string | null;
  requestedOrgIds?: string[];
}): Promise<
  | {
      ok: true;
      orgIds: string[];
      includedOrganizations: IncludedOrganizationRef[];
      isConsolidated: boolean;
    }
  | { ok: false; code: "forbidden_tenant" | "validation_failed"; status: 403 | 422; message: string }
> {
  const wantsConsolidated =
    params.scope === "consolidated" ||
    Boolean(params.holdingId) ||
    Boolean(params.requestedOrgIds && params.requestedOrgIds.length > 0);

  const recusado = {
    ok: false,
    code: "forbidden_tenant",
    status: 403,
    message: "Não foi possível confirmar o acesso às empresas solicitadas.",
  } as const;
  if (params.supportOrgId && (params.supportOrgId !== params.activeOrgId || wantsConsolidated)) {
    return recusado;
  }

  const admin = createAdminClient();
  let candidateOrgIds: string[] = [];

  if (!wantsConsolidated) {
    candidateOrgIds = [params.activeOrgId];
  } else if (params.holdingId) {
    const { data: holdingLinks, error: holdingError } = await admin
      .from("holding_group_organizations")
      .select("organization_id, is_personal_context, display_order")
      .eq("holding_id", params.holdingId)
      .eq("is_personal_context", false)
      .not("organization_id", "is", null)
      .order("display_order", { ascending: true });

    if (holdingError) {
      return {
        ok: false,
        code: "validation_failed",
        status: 422,
        message: "Não foi possível consultar as empresas vinculadas ao grupo econômico.",
      };
    }

    const fromHolding = (holdingLinks ?? []).map((row) => row.organization_id as string);
    if (params.requestedOrgIds && params.requestedOrgIds.length > 0) {
      const requestedSet = new Set(params.requestedOrgIds);
      candidateOrgIds = fromHolding.filter((id) => requestedSet.has(id));
      if (candidateOrgIds.length !== requestedSet.size) {
        return {
          ok: false,
          code: "forbidden_tenant",
          status: 403,
          message: "Uma ou mais empresas solicitadas não pertencem ao grupo econômico informado.",
        };
      }
    } else {
      candidateOrgIds = fromHolding;
    }
  } else if (params.requestedOrgIds && params.requestedOrgIds.length > 0) {
    candidateOrgIds = [...new Set(params.requestedOrgIds)];
  } else {
    // Consolidado sem filtro explícito: todas as empresas onde o operador é manager+
    const { data: myMemberships, error: membershipError } = await admin
      .from("user_organizations")
      .select("organization_id, role")
      .eq("user_id", params.userId)
      .is("revoked_at", null)
      .not("organization_id", "is", null);

    if (membershipError) return recusado;
    candidateOrgIds = (myMemberships ?? [])
      .filter((m) => roleAtLeast(m.role as string, "manager"))
      .map((m) => m.organization_id as string);
  }

  if (candidateOrgIds.length === 0) {
    return {
      ok: false,
      code: "forbidden_tenant",
      status: 403,
      message: "Nenhuma empresa elegível encontrada para a visão consolidada.",
    };
  }

  const [{ data: memberships, error: memberError }, { data: orgRows, error: orgError }] = await Promise.all([
    admin
      .from("user_organizations")
      .select("organization_id, role, revoked_at")
      .eq("user_id", params.userId)
      .is("revoked_at", null)
      .in("organization_id", candidateOrgIds),
    admin
      .from("organizations")
      .select("id, display_name, status")
      .in("id", candidateOrgIds)
      .eq("status", STATUS_OPERANTE),
  ]);

  if (memberError || orgError) return recusado;
  const activeOrgsMap = new Map<string, string>();
  for (const org of orgRows ?? []) {
    if (org.status !== STATUS_OPERANTE) continue;
    activeOrgsMap.set(org.id as string, (org.display_name as string) || "Empresa");
  }

  const managerOrgSet = new Set<string>();
  for (const m of memberships ?? []) {
    if (m.revoked_at === null && roleAtLeast(m.role as string, "manager")) {
      managerOrgSet.add(m.organization_id as string);
    }
  }

  for (const orgId of candidateOrgIds) {
    if (!activeOrgsMap.has(orgId)) {
      return {
        ok: false,
        code: "forbidden_tenant",
        status: 403,
        message: "Uma das empresas solicitadas está suspensa ou inexistente.",
      };
    }
    if (!params.isPlatformAdminRead && params.supportOrgId !== orgId && !managerOrgSet.has(orgId)) {
      return {
        ok: false,
        code: "forbidden_tenant",
        status: 403,
        message: "Permissão insuficiente (gerente ou administrador necessário) em todas as empresas consolidadas.",
      };
    }
  }

  const includedOrganizations: IncludedOrganizationRef[] = candidateOrgIds.map((id) => ({
    id,
    display_name: activeOrgsMap.get(id) ?? "Empresa",
  }));

  return {
    ok: true,
    orgIds: candidateOrgIds,
    includedOrganizations,
    isConsolidated: candidateOrgIds.length > 1 || Boolean(params.holdingId),
  };
}

export async function getMarketingOperationalHealth(
  orgIds: readonly string[],
): Promise<MarketingOperationalHealth> {
  const admin = createAdminClient();
  const now = Date.now();
  const overdueIso = new Date(now - 5 * 60 * 1000).toISOString();
  const stuckSendingIso = new Date(now - 15 * 60 * 1000).toISOString();
  const last24hIso = new Date(now - 24 * 3600 * 1000).toISOString();

  const [
    heartbeatRes,
    queuedRes,
    overdueRes,
    stuckRes,
    reconcileRes,
    failed24hRes,
    grantsRes,
  ] = await Promise.all([
    admin
      .from("marketing_worker_heartbeats")
      .select("worker_name, last_started_at, last_completed_at, last_status")
      .order("last_started_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    admin
      .from("marketing_deliveries")
      .select("id", { count: "exact", head: true })
      .in("organization_id", [...orgIds])
      .eq("status", "queued"),
    admin
      .from("marketing_deliveries")
      .select("id", { count: "exact", head: true })
      .in("organization_id", [...orgIds])
      .eq("status", "queued")
      .lt("next_attempt_at", overdueIso),
    admin
      .from("marketing_deliveries")
      .select("id", { count: "exact", head: true })
      .in("organization_id", [...orgIds])
      .eq("status", "sending")
      .lt("updated_at", stuckSendingIso),
    admin
      .from("marketing_deliveries")
      .select("id", { count: "exact", head: true })
      .in("organization_id", [...orgIds])
      .eq("status", "awaiting_reconciliation"),
    admin
      .from("marketing_deliveries")
      .select("id", { count: "exact", head: true })
      .in("organization_id", [...orgIds])
      .eq("status", "failed")
      .gte("updated_at", last24hIso),
    admin
      .from("marketing_destination_grants")
      .select("connection_id")
      .in("organization_id", [...orgIds])
      .eq("enabled", true),
  ]);

  if ([heartbeatRes, queuedRes, overdueRes, stuckRes, reconcileRes, failed24hRes, grantsRes].some((r) => r.error)) {
    throw new Error("Não foi possível confirmar a situação do Marketing.");
  }
  const connectionIds = [
    ...new Set((grantsRes.data ?? []).map((g) => g.connection_id as string)),
  ];
  let invalidConnectionsCount = 0;
  if (connectionIds.length > 0) {
    const { count, error } = await admin
      .from("marketing_provider_connections")
      .select("id", { count: "exact", head: true })
      .in("id", connectionIds)
      .or("connection_state.eq.invalid,enabled.eq.false");
    if (error || count === null) throw new Error("Não foi possível conferir as conexões.");
    invalidConnectionsCount = count;
  }

  const hb = heartbeatRes.data;
  const workerLastStartedAt = (hb?.last_started_at as string | null) ?? null;
  const workerLastCompletedAt = (hb?.last_completed_at as string | null) ?? null;
  const queuedCount = queuedRes.count ?? 0;
  const overdueQueuedCount = overdueRes.count ?? 0;
  const stuckSendingCount = stuckRes.count ?? 0;
  const awaitingReconciliationCount = reconcileRes.count ?? 0;
  const failedLast24hCount = failed24hRes.count ?? 0;

  const lastBeatMs = workerLastStartedAt ? Date.parse(workerLastStartedAt) : NaN;
  const workerStale =
    overdueQueuedCount > 0 && (!Number.isFinite(lastBeatMs) || now - lastBeatMs > 10 * 60 * 1000);

  const issues: MarketingOperationalHealth["issues"] = [];
  if (stuckSendingCount > 0) {
    issues.push({
      code: "stuck_sending",
      severity: "critical",
      message: `${stuckSendingCount} entrega(s) em envio há mais de 15 minutos sem confirmação.`,
      action: "Acione a reconciliação da postagem antes de reenviar para evitar duplicidade.",
    });
  }
  if (invalidConnectionsCount > 0) {
    issues.push({
      code: "invalid_connections",
      severity: "critical",
      message: `${invalidConnectionsCount} conexão(ões) social(is) com credencial inválida ou desativada.`,
      action: "Revalide a credencial na aba Contas Conectadas.",
    });
  }
  if (workerStale) {
    issues.push({
      code: "worker_stale",
      severity: "critical",
      message: "Há entregas vencidas na fila e o drenador não registrou atividade recente.",
      action: "Verifique o agendamento do cron de drenagem de Marketing.",
    });
  }
  if (awaitingReconciliationCount > 0) {
    issues.push({
      code: "awaiting_reconciliation",
      severity: "warning",
      message: `${awaitingReconciliationCount} entrega(s) aguardando reconciliação com a rede social.`,
      action: "Aguarde a próxima verificação automática ou confira o link publicado na conta.",
    });
  }
  if (failedLast24hCount > 0) {
    issues.push({
      code: "recent_failures",
      severity: "warning",
      message: `${failedLast24hCount} entrega(s) falharam nas últimas 24 horas.`,
      action: "Abra a fila de falhas para revisar o motivo por destino.",
    });
  }

  const status: MarketingOperationalHealth["status"] = issues.some((i) => i.severity === "critical")
    ? "critical"
    : issues.length > 0
      ? "degraded"
      : "healthy";

  return {
    status,
    workerLastStartedAt,
    workerLastCompletedAt,
    workerStale,
    queuedCount,
    overdueQueuedCount,
    stuckSendingCount,
    awaitingReconciliationCount,
    failedLast24hCount,
    invalidConnectionsCount,
    issues,
  };
}

export async function getMarketingOverview(params: {
  orgIds: readonly string[];
  includedOrganizations: IncludedOrganizationRef[];
  fromIso: string;
  toIso: string;
  upcomingPageSize?: number;
}) {
  const admin = createAdminClient();
  const orgList = [...params.orgIds];
  const statuses = [
    "draft",
    "review",
    "changes_requested",
    "approved",
    "scheduled",
    "processing",
    "published",
    "partial",
    "failed",
  ] as const;

  const countPromises = statuses.map(async (st) => {
    const { count, error } = await admin
      .from("marketing_posts")
      .select("id", { count: "exact", head: true })
      .in("organization_id", orgList)
      .eq("status", st);
    if (error || count == null) throw new Error("Não foi possível contar as publicações.");
    return [st, count] as const;
  });

  const pageSize = Math.min(Math.max(params.upcomingPageSize ?? 15, 1), 50);

  const [
    statusPairs,
    upcomingRes,
    pendingApprovalsRes,
    unresolvedInteractionsRes,
    health,
  ] = await Promise.all([
    Promise.all(countPromises),
    admin
      .from("marketing_posts")
      .select(
        "id, organization_id, entry_kind, brand_id, campaign_id, title, status, revision, scheduled_for, scheduled_timezone, targets, updated_at",
        { count: "exact" },
      )
      .in("organization_id", orgList)
      .in("status", ["scheduled", "approved", "processing"])
      .gte("scheduled_for", params.fromIso)
      .lte("scheduled_for", params.toIso)
      .order("scheduled_for", { ascending: true })
      .range(0, pageSize - 1),
    admin
      .from("marketing_posts")
      .select(
        "id, organization_id, entry_kind, brand_id, campaign_id, title, status, revision, due_at, scheduled_for, updated_at",
        { count: "exact" },
      )
      .in("organization_id", orgList)
      .in("status", ["review", "changes_requested"])
      .order("updated_at", { ascending: false })
      .range(0, pageSize - 1),
    admin
      .from("marketing_social_interactions")
      .select("id", { count: "exact", head: true })
      .in("organization_id", orgList)
      .eq("resolution_status", "unresolved"),
    getMarketingOperationalHealth(orgList),
  ]);

  if ([upcomingRes, pendingApprovalsRes, unresolvedInteractionsRes].some((r) => r.error || r.count == null)) {
    throw new Error("Não foi possível carregar todos os indicadores de Marketing.");
  }
  const countsByStatus = Object.fromEntries(statusPairs) as Record<
    (typeof statuses)[number],
    number
  >;

  return {
    includedOrganizations: params.includedOrganizations,
    period: { from: params.fromIso, to: params.toIso },
    countsByStatus,
    upcomingPublications: {
      items: upcomingRes.data ?? [],
      total: upcomingRes.count ?? 0,
    },
    pendingApprovals: {
      items: pendingApprovalsRes.data ?? [],
      total: pendingApprovalsRes.count ?? 0,
    },
    unresolvedInteractionsCount: unresolvedInteractionsRes.count ?? 0,
    operationalHealth: health,
  };
}

function sanitizePostgrestSearch(term: string): string {
  return term.replace(/[%_,()\\]/g, " ").trim().slice(0, 80);
}

export async function listMarketingPostsPaginated(params: {
  organizationId: string;
  page?: number;
  pageSize?: number;
  status?: string;
  entryKind?: string;
  brandId?: string;
  campaignId?: string;
  network?: string;
  search?: string;
  fromIso?: string;
  toIso?: string;
}) {
  const admin = createAdminClient();
  const page = Math.max(params.page ?? 1, 1);
  const pageSize = Math.min(Math.max(params.pageSize ?? 20, 1), 100);
  const fromIdx = (page - 1) * pageSize;
  const toIdx = fromIdx + pageSize - 1;

  let query = admin
    .from("marketing_posts")
    .select(
      "id, organization_id, entry_kind, brand_id, campaign_id, assignee_user_id, due_at, title, content, media_items, targets, target_overrides, crosspost_policy, tags, cloned_from_post_id, approval_required, rejection_reason, status, revision, approved_revision, approved_by, approved_at, scheduled_for, scheduled_timezone, scheduled_local_at, created_by, created_at, updated_at",
      { count: "exact" },
    )
    .eq("organization_id", params.organizationId);

  if (params.status) query = query.eq("status", params.status);
  if (params.entryKind) query = query.eq("entry_kind", params.entryKind);
  if (params.brandId) query = query.eq("brand_id", params.brandId);
  if (params.campaignId) query = query.eq("campaign_id", params.campaignId);
  if (params.network) {
    query = query.contains("targets", JSON.stringify([{ platform: params.network }]));
  }
  if (params.fromIso) query = query.gte("updated_at", params.fromIso);
  if (params.toIso) query = query.lte("updated_at", params.toIso);
  if (params.search) {
    const safe = sanitizePostgrestSearch(params.search);
    if (safe.length > 0) {
      query = query.or(`title.ilike.%${safe}%,content.ilike.%${safe}%`);
    }
  }

  const { data: rows, count, error } = await query
    .order("updated_at", { ascending: false })
    .range(fromIdx, toIdx);

  if (error) {
    throw new Error("Não foi possível consultar as postagens de Marketing.");
  }

  const posts = rows ?? [];
  const postIds = posts.map((p) => p.id as string);

  const deliveriesByPost = new Map<string, unknown[]>();
  const latestReviewByPost = new Map<string, unknown>();

  if (postIds.length > 0) {
    const [{ data: deliveries, error: erroEntregas }, { data: comments, error: erroComentarios }] = await Promise.all([
      admin
        .from("marketing_deliveries")
        .select(
          "id, organization_id, post_id, revision, connection_id, destination_id, platform, provider, status, remote_id, permalink, error, error_code, scheduled_for, submitted_at, confirmed_at, attempt_count, updated_at",
        )
        .eq("organization_id", params.organizationId)
        .in("post_id", postIds)
        .order("updated_at", { ascending: false }),
      admin
        .from("marketing_post_comments")
        .select("id, organization_id, post_id, revision, kind, author_user_id, external_author_name, body, created_at")
        .eq("organization_id", params.organizationId)
        .in("post_id", postIds)
        .order("created_at", { ascending: false }),
    ]);

    if (erroEntregas || erroComentarios) throw new Error("Não foi possível confirmar as entregas e os comentários.");
    for (const d of deliveries ?? []) {
      const pid = d.post_id as string;
      const list = deliveriesByPost.get(pid) ?? [];
      list.push(d);
      deliveriesByPost.set(pid, list);
    }

    for (const c of comments ?? []) {
      const pid = c.post_id as string;
      if (!latestReviewByPost.has(pid)) {
        latestReviewByPost.set(pid, c);
      }
    }
  }

  const total = count ?? 0;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);

  return {
    items: posts.map((p) => ({
      ...p,
      deliveries: deliveriesByPost.get(p.id as string) ?? [],
      latest_review_comment: latestReviewByPost.get(p.id as string) ?? null,
    })),
    pagination: {
      page,
      pageSize,
      total,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}

export interface RawSeasonalEventRow {
  id: string;
  organization_id: string;
  brand_id: string | null;
  campaign_id: string | null;
  title: string;
  description: string;
  event_kind: string;
  starts_on: string;
  ends_on: string | null;
  recurrence_rule: string | null;
  external_uid: string | null;
  color: string;
  tags: string[];
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function shiftIsoDateToYear(isoDate: string, targetYear: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return isoDate;
  const month = m[2]!;
  let day = m[3]!;
  if (month === "02" && day === "29" && !isLeapYear(targetYear)) {
    day = "28";
  }
  return `${targetYear}-${month}-${day}`;
}

/**
 * Expande eventos sazonais (incluindo `recurrence_rule = 'YEARLY'`) para o intervalo `[fromDate, toDate]`,
 * marcando-os explicitamente como lembretes sazonais não publicáveis.
 */
export function expandSeasonalCalendarEvents(
  events: readonly RawSeasonalEventRow[],
  fromDate: string, // YYYY-MM-DD
  toDate: string, // YYYY-MM-DD
) {
  const startYear = Number(fromDate.slice(0, 4));
  const endYear = Number(toDate.slice(0, 4));
  const expanded: Array<
    RawSeasonalEventRow & {
      occurrence_starts_on: string;
      occurrence_ends_on: string;
      item_class: "seasonal_reminder";
      authorized_for_publish: false;
      badge_label: string;
    }
  > = [];

  for (const ev of events) {
    const isYearly = Boolean(ev.recurrence_rule && /YEARLY/i.test(ev.recurrence_rule));
    if (!isYearly) {
      const evEnd = ev.ends_on ?? ev.starts_on;
      if (evEnd >= fromDate && ev.starts_on <= toDate) {
        expanded.push({
          ...ev,
          occurrence_starts_on: ev.starts_on,
          occurrence_ends_on: evEnd,
          item_class: "seasonal_reminder",
          authorized_for_publish: false,
          badge_label: "Lembrete sazonal",
        });
      }
      continue;
    }

    const durationDays =
      ev.ends_on && ev.ends_on >= ev.starts_on
        ? Math.round(
            (Date.parse(`${ev.ends_on}T00:00:00Z`) - Date.parse(`${ev.starts_on}T00:00:00Z`)) /
              86_400_000,
          )
        : 0;

    for (let y = startYear; y <= endYear; y += 1) {
      const occStart = shiftIsoDateToYear(ev.starts_on, y);
      const occEndMs = Date.parse(`${occStart}T00:00:00Z`) + durationDays * 86_400_000;
      const occEnd = new Date(occEndMs).toISOString().slice(0, 10);
      if (occEnd >= fromDate && occStart <= toDate) {
        expanded.push({
          ...ev,
          occurrence_starts_on: occStart,
          occurrence_ends_on: occEnd,
          item_class: "seasonal_reminder",
          authorized_for_publish: false,
          badge_label: "Data recorrente anual",
        });
      }
    }
  }

  return expanded.sort((a, b) => a.occurrence_starts_on.localeCompare(b.occurrence_starts_on));
}

export async function getMarketingCalendarRange(params: {
  organizationId: string;
  fromIso: string;
  toIso: string;
  brandId?: string;
  campaignId?: string;
  network?: string;
}) {
  const admin = createAdminClient();
  const fromDate = params.fromIso.slice(0, 10);
  const toDate = params.toIso.slice(0, 10);

  let scheduledQuery = admin
    .from("marketing_posts")
    .select(
      "id, organization_id, entry_kind, brand_id, campaign_id, assignee_user_id, due_at, title, content, status, revision, approved_revision, scheduled_for, scheduled_timezone, scheduled_local_at, targets, tags",
      { count: "exact" },
    )
    .eq("organization_id", params.organizationId)
    .gte("scheduled_for", params.fromIso)
    .lte("scheduled_for", params.toIso);

  let dueQuery = admin
    .from("marketing_posts")
    .select(
      "id, organization_id, entry_kind, brand_id, campaign_id, assignee_user_id, due_at, title, content, status, revision, approved_revision, scheduled_for, scheduled_timezone, scheduled_local_at, targets, tags",
      { count: "exact" },
    )
    .eq("organization_id", params.organizationId)
    .is("scheduled_for", null)
    .gte("due_at", params.fromIso)
    .lte("due_at", params.toIso);

  let seasonalQuery = admin
    .from("marketing_calendar_events")
    .select(
      "id, organization_id, brand_id, campaign_id, title, description, event_kind, starts_on, ends_on, recurrence_rule, external_uid, color, tags",
      { count: "exact" },
    )
    .eq("organization_id", params.organizationId);

  if (params.brandId) {
    scheduledQuery = scheduledQuery.eq("brand_id", params.brandId);
    dueQuery = dueQuery.eq("brand_id", params.brandId);
    seasonalQuery = seasonalQuery.eq("brand_id", params.brandId);
  }
  if (params.campaignId) {
    scheduledQuery = scheduledQuery.eq("campaign_id", params.campaignId);
    dueQuery = dueQuery.eq("campaign_id", params.campaignId);
    seasonalQuery = seasonalQuery.eq("campaign_id", params.campaignId);
  }
  if (params.network) {
    const targetFilter = JSON.stringify([{ platform: params.network }]);
    scheduledQuery = scheduledQuery.contains("targets", targetFilter);
    dueQuery = dueQuery.contains("targets", targetFilter);
  }

  const agendadas = scheduledQuery.order("scheduled_for").order("id");
  const comPrazo = dueQuery.order("due_at").order("id");
  const sazonais = seasonalQuery.order("starts_on").order("id");
  const [scheduledRes, dueRes, seasonalRes] = await Promise.all([
    lerConjunto((de, ate) => agendadas.range(de, ate)),
    lerConjunto((de, ate) => comPrazo.range(de, ate)),
    lerConjunto((de, ate) => sazonais.range(de, ate)),
  ]);

  if (scheduledRes.error || dueRes.error || seasonalRes.error) {
    throw new Error("Não foi possível carregar o calendário editorial do período.");
  }

  const mergedPostsMap = new Map<string, Record<string, unknown>>();
  for (const row of [...(scheduledRes.data ?? []), ...(dueRes.data ?? [])]) {
    if (mergedPostsMap.has(row.id)) throw new Error("A postagem mudou de período. Recarregue o calendário.");
    mergedPostsMap.set(row.id, row as Record<string, unknown>);
  }

  const posts = [...mergedPostsMap.values()];
  const escopo = (r: Record<string, unknown>) => r.organization_id === params.organizationId &&
    (!params.brandId || r.brand_id === params.brandId) && (!params.campaignId || r.campaign_id === params.campaignId);
  if (!posts.every(escopo) || !seasonalRes.data.every(escopo)) {
    throw new Error("Não foi possível confirmar a empresa do calendário.");
  }
  const entregas = await lerEntregasDoCalendario(
    admin, [params.organizationId], posts.filter((p) => p.status === "scheduled"),
  );
  const editorialEntries = posts.map((post) => {
    const status = String(post.status ?? "draft");
    const entryKind = String(post.entry_kind ?? "post");
    const authorizedForPublish =
      entryKind === "post" &&
      ["approved", "scheduled", "processing", "published"].includes(status) &&
      Number.isSafeInteger(post.revision) && post.approved_revision === post.revision;
    const agenda = agendamentoDoCalendario(post, entregas.get(String(post.id)) ?? []);

    return {
      ...post,
      item_class: "editorial_entry" as const,
      authorized_for_publish: authorizedForPublish,
      schedule_confirmed: agenda.scheduledFor !== null,
      requires_reconciliation: agenda.requiresReconciliation,
      badge_label: statusEditorialNoBanco(status) === "cancelled" ? "Cancelado"
        : agenda.requiresReconciliation ? "Reconciliando"
        : agenda.scheduledFor ? "Agendado"
        : entryKind === "idea"
          ? "Ideia em pauta"
          : entryKind === "demand"
            ? "Demanda editorial"
            : authorizedForPublish
              ? "Postagem autorizada"
              : "Rascunho / Em revisão",
    };
  });

  const seasonalEvents = expandSeasonalCalendarEvents(
    (seasonalRes.data ?? []) as RawSeasonalEventRow[],
    fromDate,
    toDate,
  );

  return {
    period: { from: params.fromIso, to: params.toIso },
    editorialEntries,
    seasonalEvents,
  };
}

export interface MetricSnapshotInput {
  network: string;
  snapshot_date: string;
  delivery_id?: string | null;
  impressions: number | null;
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
}

export interface AggregatedMetricTotals {
  impressions: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  totalInteractions: number | null;
}

function sumNullableField(values: readonly (number | null | undefined)[]): number | null {
  let hasMeasuredValue = false;
  let total = 0;
  for (const v of values) {
    if (typeof v === "number" && Number.isFinite(v)) {
      hasMeasuredValue = true;
      total += v;
    }
  }
  return hasMeasuredValue ? total : null;
}

/**
 * Soma métricas preservando rigorosamente `null` = indisponível (nunca converte `null` em `0` falso).
 * Nota: `reach` NÃO entra no total geral para impedir soma enganosa de públicos entre redes diferentes.
 */
export function aggregateMetricsPreservingNull(
  rows: readonly MetricSnapshotInput[],
): AggregatedMetricTotals {
  const impressions = sumNullableField(rows.map((r) => r.impressions));
  const views = sumNullableField(rows.map((r) => r.views));
  const likes = sumNullableField(rows.map((r) => r.likes));
  const comments = sumNullableField(rows.map((r) => r.comments));
  const shares = sumNullableField(rows.map((r) => r.shares));
  const saves = sumNullableField(rows.map((r) => r.saves));
  const clicks = sumNullableField(rows.map((r) => r.clicks));

  const interactionParts = [likes, comments, shares, saves].filter(
    (v): v is number => v !== null,
  );
  const totalInteractions =
    interactionParts.length > 0 ? interactionParts.reduce((acc, v) => acc + v, 0) : null;

  return {
    impressions,
    views,
    likes,
    comments,
    shares,
    saves,
    clicks,
    totalInteractions,
  };
}

export interface NetworkMetricSummary {
  network: string;
  networkLabel: string;
  snapshotsCount: number;
  reach: number | null;
  impressions: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  totalInteractions: number | null;
}

export function summarizeMetricsByNetwork(
  rows: readonly MetricSnapshotInput[],
): NetworkMetricSummary[] {
  const grouped = new Map<string, MetricSnapshotInput[]>();
  for (const row of rows) {
    const list = grouped.get(row.network) ?? [];
    list.push(row);
    grouped.set(row.network, list);
  }

  const summaries: NetworkMetricSummary[] = [];
  for (const [network, netRows] of grouped.entries()) {
    const agg = aggregateMetricsPreservingNull(netRows);
    const reach = sumNullableField(netRows.map((r) => r.reach));
    summaries.push({
      network,
      networkLabel: getNetworkLabel(network),
      snapshotsCount: netRows.length,
      reach,
      ...agg,
    });
  }

  return summaries.sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1));
}

export interface PublishedPostTimingSample {
  publishedAtIso: string;
  network: string;
  interactionsScore: number | null;
  impressions: number | null;
}

export interface BestPostingTimesResult {
  timeZone: string;
  sampleSize: number;
  insufficientData: boolean;
  minimumRecommendedSample: 5;
  warning: string | null;
  slots: Array<{
    weekdayIndex: number;
    weekdayLabel: string;
    hour: number;
    hourLabel: string;
    postsCount: number;
    averageInteractions: number;
    averageEngagementRatePct: number | null;
  }>;
}

const WEEKDAY_LABELS_PT = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
] as const;

/**
 * Calcula recomendações de melhores horários a partir das publicações reais da empresa,
 * avisando explicitamente quando `sampleSize < 5` (`insufficientData: true`).
 */
export function computeBestPostingTimes(
  samples: readonly PublishedPostTimingSample[],
  timeZone = "America/Sao_Paulo",
): BestPostingTimesResult {
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : "America/Sao_Paulo";
  const measured = samples.filter(
    (s) =>
      Boolean(s.publishedAtIso) &&
      typeof s.interactionsScore === "number" &&
      Number.isFinite(s.interactionsScore),
  );

  const sampleSize = measured.length;
  const insufficientData = sampleSize < 5;
  const warning =
    sampleSize === 0
      ? "Ainda não há publicações com métricas coletadas para recomendar horários nesta empresa."
      : insufficientData
        ? `Amostra pequena (${sampleSize} publicação(ões) medida(s); mínimo recomendado: 5). Trate os horários abaixo apenas como observação inicial.`
        : null;

  if (sampleSize === 0) {
    return {
      timeZone: safeTz,
      sampleSize: 0,
      insufficientData: true,
      minimumRecommendedSample: 5,
      warning,
      slots: [],
    };
  }

  const buckets = new Map<
    string,
    {
      weekdayIndex: number;
      hour: number;
      postsCount: number;
      interactionsSum: number;
      engagementRates: number[];
    }
  >();

  for (const s of measured) {
    const localStr = utcIsoToLocalDateTime(s.publishedAtIso, safeTz);
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localStr);
    if (!m) continue;
    const localAsUtc = new Date(
      Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])),
    );
    const weekdayIndex = localAsUtc.getUTCDay();
    const hour = Number(m[4]);
    const key = `${weekdayIndex}:${hour}`;
    const bucket = buckets.get(key) ?? {
      weekdayIndex,
      hour,
      postsCount: 0,
      interactionsSum: 0,
      engagementRates: [],
    };
    bucket.postsCount += 1;
    bucket.interactionsSum += s.interactionsScore ?? 0;
    if (typeof s.impressions === "number" && s.impressions > 0 && s.interactionsScore !== null) {
      bucket.engagementRates.push(((s.interactionsScore ?? 0) / s.impressions) * 100);
    }
    buckets.set(key, bucket);
  }

  const slots = [...buckets.values()]
    .map((b) => {
      const avgInteractions = Number((b.interactionsSum / b.postsCount).toFixed(2));
      const avgRate =
        b.engagementRates.length > 0
          ? Number(
              (
                b.engagementRates.reduce((acc, v) => acc + v, 0) / b.engagementRates.length
              ).toFixed(2),
            )
          : null;
      return {
        weekdayIndex: b.weekdayIndex,
        weekdayLabel: WEEKDAY_LABELS_PT[b.weekdayIndex] ?? "Dia",
        hour: b.hour,
        hourLabel: `${String(b.hour).padStart(2, "0")}:00`,
        postsCount: b.postsCount,
        averageInteractions: avgInteractions,
        averageEngagementRatePct: avgRate,
      };
    })
    .sort((a, b) => b.averageInteractions - a.averageInteractions || b.postsCount - a.postsCount)
    .slice(0, 6);

  return {
    timeZone: safeTz,
    sampleSize,
    insufficientData,
    minimumRecommendedSample: 5,
    warning,
    slots,
  };
}

function computeDeltaPct(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous === 0) return null;
  return Number((((current - previous) / previous) * 100).toFixed(2));
}

function computeEquivalentPreviousWindow(fromDate: string, toDate: string) {
  const startMs = Date.parse(`${fromDate}T00:00:00.000Z`);
  const endMs = Date.parse(`${toDate}T00:00:00.000Z`);
  const spanDays = Math.max(Math.round((endMs - startMs) / 86_400_000) + 1, 1);
  const prevEndMs = startMs - 86_400_000;
  const prevStartMs = prevEndMs - (spanDays - 1) * 86_400_000;
  return {
    spanDays,
    prevFromDate: new Date(prevStartMs).toISOString().slice(0, 10),
    prevToDate: new Date(prevEndMs).toISOString().slice(0, 10),
  };
}

export async function getMarketingCostsSummary(params: {
  orgIds: readonly string[];
  fromIso: string;
  toIso: string;
}): Promise<MarketingCostBreakdown> {
  const admin = createAdminClient();
  const orgList = [...params.orgIds];

  const [
    llmCallsRes,
    aiBudgetsRes,
    opCostsRes,
    mediaAssetsRes,
    adsConnectionsRes,
  ] = await Promise.all([
    admin
      .from("llm_calls")
      .select("organization_id, input_tokens, output_tokens, cost_cents")
      .in("organization_id", orgList)
      .gte("created_at", params.fromIso)
      .lte("created_at", params.toIso),
    admin
      .from("ai_budgets")
      .select("organization_id, monthly_limit_cents")
      .in("organization_id", orgList),
    admin
      .from("marketing_operation_costs")
      .select("organization_id, cost_category, estimated_cost_cents, currency")
      .in("organization_id", orgList)
      .gte("occurred_at", params.fromIso)
      .lte("occurred_at", params.toIso),
    admin
      .from("marketing_media_assets")
      .select("organization_id, size_bytes")
      .in("organization_id", orgList)
      .is("archived_at", null),
    admin
      .from("ad_insights_connections")
      .select("organization_id")
      .in("organization_id", orgList),
  ]);

  if ([llmCallsRes, aiBudgetsRes, opCostsRes, mediaAssetsRes, adsConnectionsRes].some((r) => r.error)) {
    throw new Error("Não foi possível confirmar todos os custos do período.");
  }
  let aiCallsCount = 0;
  let aiInputTokens = 0;
  let aiOutputTokens = 0;
  let aiCostUsdCents = 0;
  for (const row of llmCallsRes.data ?? []) {
    aiCallsCount += 1;
    aiInputTokens += Number(row.input_tokens ?? 0);
    aiOutputTokens += Number(row.output_tokens ?? 0);
    aiCostUsdCents += Number(row.cost_cents ?? 0);
  }

  const positiveBudgets = (aiBudgetsRes.data ?? [])
    .map((b) => Number(b.monthly_limit_cents ?? 0))
    .filter((v) => v > 0);
  const budgetLimitUsdCents =
    positiveBudgets.length > 0 ? positiveBudgets.reduce((a, b) => a + b, 0) : null;

  let socialOpsCount = 0;
  let socialCostCents = 0;
  let socialCurrency = "BRL";
  let mediaOpCostCents = 0;
  let mediaCurrency = "BRL";

  for (const c of opCostsRes.data ?? []) {
    if (c.cost_category === "social_provider") {
      socialOpsCount += 1;
      socialCostCents += Number(c.estimated_cost_cents ?? 0);
      if (typeof c.currency === "string" && c.currency) socialCurrency = c.currency;
    } else if (c.cost_category === "media_storage_processing") {
      mediaOpCostCents += Number(c.estimated_cost_cents ?? 0);
      if (typeof c.currency === "string" && c.currency) mediaCurrency = c.currency;
    }
  }

  const mediaAssets = mediaAssetsRes.data ?? [];
  const totalBytes = mediaAssets.reduce((acc, m) => acc + Number(m.size_bytes ?? 0), 0);

  const adsConnected = (adsConnectionsRes.data ?? []).length > 0;

  return {
    periodStart: params.fromIso,
    periodEnd: params.toIso,
    aiUsage: {
      callsCount: aiCallsCount,
      inputTokens: aiInputTokens,
      outputTokens: aiOutputTokens,
      costUsdCents: aiCostUsdCents,
      budgetLimitUsdCents,
    },
    socialProviderOps: {
      operationsCount: socialOpsCount,
      estimatedCostCents: socialCostCents,
      currency: socialCurrency,
    },
    mediaStorageProcessing: {
      assetsCount: mediaAssets.length,
      totalBytes,
      estimatedCostCents: mediaOpCostCents,
      currency: mediaCurrency,
    },
    paidAdsInvestment: {
      connected: adsConnected,
      spendCents: null,
      currency: "BRL",
      note: adsConnected
        ? "Conta de anúncios conectada; consulte o painel dedicado de Anúncios para o gasto diário em tempo real separado do tráfego orgânico."
        : "Nenhuma conta de mídia paga conectada nesta empresa (investimento em anúncios indisponível).",
    },
  };
}

export async function getMarketingAnalyticsReport(params: {
  orgIds: readonly string[];
  includedOrganizations: IncludedOrganizationRef[];
  fromDate: string; // YYYY-MM-DD
  toDate: string; // YYYY-MM-DD
  brandId?: string;
  campaignId?: string;
  networks?: string[];
  timeZone?: string;
}) {
  const admin = createAdminClient();
  const orgList = [...params.orgIds];
  const fromIso = `${params.fromDate}T00:00:00.000Z`;
  const toIso = `${params.toDate}T23:59:59.999Z`;
  const { prevFromDate, prevToDate, spanDays } = computeEquivalentPreviousWindow(
    params.fromDate,
    params.toDate,
  );
  const prevFromIso = `${prevFromDate}T00:00:00.000Z`;
  const prevToIso = `${prevToDate}T23:59:59.999Z`;

  let currentSnapQuery = admin
    .from("marketing_metric_snapshots")
    .select(
      "id, organization_id, brand_id, campaign_id, delivery_id, provider, network, scope_kind, snapshot_date, impressions, reach, views, likes, comments, shares, saves, clicks, followers, followers_delta, engagement_rate",
    )
    .in("organization_id", orgList)
    .gte("snapshot_date", params.fromDate)
    .lte("snapshot_date", params.toDate);

  let prevSnapQuery = admin
    .from("marketing_metric_snapshots")
    .select(
      "id, organization_id, delivery_id, network, snapshot_date, impressions, reach, views, likes, comments, shares, saves, clicks",
    )
    .in("organization_id", orgList)
    .gte("snapshot_date", prevFromDate)
    .lte("snapshot_date", prevToDate);

  let deliveriesQuery = admin
    .from("marketing_deliveries")
    .select(
      "id, organization_id, post_id, platform, provider, status, permalink, confirmed_at, submitted_at, metrics, created_at",
    )
    .in("organization_id", orgList)
    .eq("status", "published")
    .gte("confirmed_at", fromIso)
    .lte("confirmed_at", toIso);

  let prevDeliveriesCountQuery = admin
    .from("marketing_deliveries")
    .select("id", { count: "exact", head: true })
    .in("organization_id", orgList)
    .eq("status", "published")
    .gte("confirmed_at", prevFromIso)
    .lte("confirmed_at", prevToIso);

  if (params.brandId) {
    currentSnapQuery = currentSnapQuery.eq("brand_id", params.brandId);
    prevSnapQuery = prevSnapQuery.eq("brand_id", params.brandId);
  }
  if (params.campaignId) {
    currentSnapQuery = currentSnapQuery.eq("campaign_id", params.campaignId);
    prevSnapQuery = prevSnapQuery.eq("campaign_id", params.campaignId);
  }
  if (params.networks && params.networks.length > 0) {
    currentSnapQuery = currentSnapQuery.in("network", params.networks);
    prevSnapQuery = prevSnapQuery.in("network", params.networks);
    deliveriesQuery = deliveriesQuery.in("platform", params.networks);
    prevDeliveriesCountQuery = prevDeliveriesCountQuery.in("platform", params.networks);
  }

  const [currentSnapRes, prevSnapRes, deliveriesRes, prevDeliveriesCountRes, costs] =
    await Promise.all([
      currentSnapQuery.order("snapshot_date", { ascending: true }),
      prevSnapQuery,
      deliveriesQuery.order("created_at", { ascending: false }),
      prevDeliveriesCountQuery,
      getMarketingCostsSummary({ orgIds: orgList, fromIso, toIso }),
    ]);

  if ([currentSnapRes, prevSnapRes, deliveriesRes, prevDeliveriesCountRes].some((r) => r.error)) {
    throw new Error("Não foi possível confirmar todas as métricas do período.");
  }
  const toSnapshotInput = (row: Record<string, unknown>): MetricSnapshotInput => ({
    network: String(row.network ?? ""),
    snapshot_date: String(row.snapshot_date ?? ""),
    delivery_id: (row.delivery_id as string | null) ?? null,
    impressions: row.impressions === null || row.impressions === undefined ? null : Number(row.impressions),
    reach: row.reach === null || row.reach === undefined ? null : Number(row.reach),
    views: row.views === null || row.views === undefined ? null : Number(row.views),
    likes: row.likes === null || row.likes === undefined ? null : Number(row.likes),
    comments: row.comments === null || row.comments === undefined ? null : Number(row.comments),
    shares: row.shares === null || row.shares === undefined ? null : Number(row.shares),
    saves: row.saves === null || row.saves === undefined ? null : Number(row.saves),
    clicks: row.clicks === null || row.clicks === undefined ? null : Number(row.clicks),
  });

  const currentSnaps = (currentSnapRes.data ?? []).map((r) =>
    toSnapshotInput(r as Record<string, unknown>),
  );
  const prevSnaps = (prevSnapRes.data ?? []).map((r) =>
    toSnapshotInput(r as Record<string, unknown>),
  );

  const currentTotals = aggregateMetricsPreservingNull(currentSnaps);
  const previousTotals = aggregateMetricsPreservingNull(prevSnaps);
  const byNetwork = summarizeMetricsByNetwork(currentSnaps);

  // Série histórica diária
  const dailyMap = new Map<string, MetricSnapshotInput[]>();
  for (const s of currentSnaps) {
    const list = dailyMap.get(s.snapshot_date) ?? [];
    list.push(s);
    dailyMap.set(s.snapshot_date, list);
  }
  const dailySeries = [...dailyMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, rows]) => ({
      date,
      ...aggregateMetricsPreservingNull(rows),
    }));

  // Top postagens e amostras de horário
  const publishedDeliveries = deliveriesRes.data ?? [];
  const postIds = [...new Set(publishedDeliveries.map((d) => d.post_id as string))];
  const postTitleMap = new Map<string, { title: string; brand_id: string | null; campaign_id: string | null }>();

  if (postIds.length > 0) {
    const { data: postRows, error: erroPosts } = await admin
      .from("marketing_posts")
      .select("id, organization_id, title, brand_id, campaign_id")
      .in("organization_id", orgList)
      .in("id", postIds);
    if (erroPosts) throw new Error("Não foi possível identificar as publicações.");
    for (const p of postRows ?? []) {
      postTitleMap.set(p.id as string, {
        title: p.title as string,
        brand_id: (p.brand_id as string | null) ?? null,
        campaign_id: (p.campaign_id as string | null) ?? null,
      });
    }
  }

  const latestSnapByDelivery = new Map<string, MetricSnapshotInput>();
  for (const s of currentSnaps) {
    if (s.delivery_id) {
      latestSnapByDelivery.set(s.delivery_id, s);
    }
  }

  const timingSamples: PublishedPostTimingSample[] = [];
  const rankedDeliveries = publishedDeliveries
    .filter((d) => {
      const meta = postTitleMap.get(d.post_id as string);
      if (params.brandId && meta?.brand_id !== params.brandId) return false;
      if (params.campaignId && meta?.campaign_id !== params.campaignId) return false;
      return true;
    })
    .map((d) => {
      const snap = latestSnapByDelivery.get(d.id as string);
      const rawMetrics =
        d.metrics && typeof d.metrics === "object"
          ? (d.metrics as Record<string, number | null>)
          : null;

      const pickMetric = (key: keyof MetricSnapshotInput): number | null => {
        if (snap && typeof snap[key] === "number") return snap[key] as number;
        const fromRaw = rawMetrics ? rawMetrics[key as string] : undefined;
        return typeof fromRaw === "number" && Number.isFinite(fromRaw) ? fromRaw : null;
      };

      const likes = pickMetric("likes");
      const comments = pickMetric("comments");
      const shares = pickMetric("shares");
      const saves = pickMetric("saves");
      const impressions = pickMetric("impressions");
      const reach = pickMetric("reach");
      const clicks = pickMetric("clicks");
      const interactionParts = [likes, comments, shares, saves].filter(
        (v): v is number => v !== null,
      );
      const interactionsScore =
        interactionParts.length > 0 ? interactionParts.reduce((a, b) => a + b, 0) : null;

      const publishedAtIso =
        (d.confirmed_at as string | null) ??
        (d.submitted_at as string | null) ??
        (d.created_at as string);

      timingSamples.push({
        publishedAtIso,
        network: d.platform as string,
        interactionsScore,
        impressions,
      });

      return {
        deliveryId: d.id as string,
        postId: d.post_id as string,
        title: postTitleMap.get(d.post_id as string)?.title ?? "Publicação",
        network: d.platform as string,
        networkLabel: getNetworkLabel(d.platform as string),
        providerTitle: getProviderTitle(d.provider as string),
        permalink: (d.permalink as string | null) ?? null,
        publishedAt: publishedAtIso,
        impressions,
        reach,
        clicks,
        interactions: interactionsScore,
      };
    })
    .sort((a, b) => (b.interactions ?? -1) - (a.interactions ?? -1) || (b.impressions ?? -1) - (a.impressions ?? -1))
    .slice(0, 10);

  const bestPostingTimes = computeBestPostingTimes(
    timingSamples,
    params.timeZone ?? "America/Sao_Paulo",
  );

  const currentPublishedCount = publishedDeliveries.length;
  const previousPublishedCount = prevDeliveriesCountRes.count ?? 0;

  return {
    includedOrganizations: params.includedOrganizations,
    period: {
      fromDate: params.fromDate,
      toDate: params.toDate,
      spanDays,
    },
    previousPeriod: {
      fromDate: prevFromDate,
      toDate: prevToDate,
      spanDays,
    },
    totals: {
      publishedDeliveriesCount: currentPublishedCount,
      crossNetworkReachTotal: null,
      reachMethodologyNote: CROSS_NETWORK_REACH_METHODOLOGY_NOTE,
      ...currentTotals,
    },
    comparison: {
      previousPublishedDeliveriesCount: previousPublishedCount,
      publishedDeliveriesDeltaPct: computeDeltaPct(currentPublishedCount, previousPublishedCount),
      impressionsDeltaPct: computeDeltaPct(currentTotals.impressions, previousTotals.impressions),
      viewsDeltaPct: computeDeltaPct(currentTotals.views, previousTotals.views),
      interactionsDeltaPct: computeDeltaPct(
        currentTotals.totalInteractions,
        previousTotals.totalInteractions,
      ),
      clicksDeltaPct: computeDeltaPct(currentTotals.clicks, previousTotals.clicks),
      previousTotals,
    },
    byNetwork,
    dailySeries,
    topPosts: rankedDeliveries,
    bestPostingTimes,
    costs,
  };
}

export async function getMarketingCampaignAttribution(params: {
  organizationId: string;
  status?: string;
  brandId?: string;
  includeTemplates?: boolean;
}) {
  const admin = createAdminClient();
  let query = admin
    .from("marketing_campaigns")
    .select(
      "id, organization_id, brand_id, name, slug, objective, status, is_template, briefing, target_audience, channels, tags, utm_campaign, utm_source, utm_medium, utm_content, meta_ad_campaign_id, budget_cents, currency, starts_at, ends_at, owner_user_id, created_at, updated_at",
    )
    .eq("organization_id", params.organizationId)
    .order("created_at", { ascending: false });

  if (params.status) {
    query = query.eq("status", params.status);
  } else if (!params.includeTemplates) {
    query = query.neq("status", "archived");
  }
  if (params.brandId) {
    query = query.eq("brand_id", params.brandId);
  }

  const { data: campaigns, error } = await query;
  if (error) {
    throw new Error("Não foi possível carregar as campanhas de Marketing.");
  }

  const list = campaigns ?? [];
  const campaignIds = list.map((c) => c.id as string);
  const utmValues = [
    ...new Set(
      list
        .map((c) => (typeof c.utm_campaign === "string" ? c.utm_campaign.trim() : ""))
        .filter((u) => u.length > 0),
    ),
  ];

  const postsCountByCampaign = new Map<string, { total: number; published: number }>();
  if (campaignIds.length > 0) {
    const { data: linkedPosts, error: erroPublicacoes } = await admin
      .from("marketing_posts")
      .select("id, organization_id, campaign_id, status")
      .eq("organization_id", params.organizationId)
      .in("campaign_id", campaignIds);
    if (erroPublicacoes) throw new Error("Não foi possível consultar as publicações da campanha.");

    for (const p of linkedPosts ?? []) {
      const cid = p.campaign_id as string;
      const cur = postsCountByCampaign.get(cid) ?? { total: 0, published: 0 };
      cur.total += 1;
      if (p.status === "published") cur.published += 1;
      postsCountByCampaign.set(cid, cur);
    }
  }

  const contactsByUtm = new Map<string, string[]>();
  const leadsByContactId = new Map<
    string,
    Array<{ id: string; status: string; value_cents: number; currency: string }>
  >();

  if (utmValues.length > 0) {
    const { data: trackedContacts, error: erroContatos } = await admin
      .from("contacts")
      .select("id, organization_id, source_metadata")
      .eq("organization_id", params.organizationId)
      .eq("is_anonymized", false)
      .in("source_metadata->>utm_campaign", utmValues);
    if (erroContatos) throw new Error("Não foi possível consultar os contatos da campanha.");

    const allTrackedContactIds: string[] = [];
    for (const contact of trackedContacts ?? []) {
      const meta =
        contact.source_metadata && typeof contact.source_metadata === "object"
          ? (contact.source_metadata as Record<string, unknown>)
          : {};
      const utm = typeof meta.utm_campaign === "string" ? meta.utm_campaign.trim() : "";
      if (!utm) continue;
      const cid = contact.id as string;
      allTrackedContactIds.push(cid);
      const bucket = contactsByUtm.get(utm) ?? [];
      bucket.push(cid);
      contactsByUtm.set(utm, bucket);
    }

    if (allTrackedContactIds.length > 0) {
      const { data: trackedLeads, error: erroNegocios } = await admin
        .from("crm_leads")
        .select("id, organization_id, contact_id, status, value_cents, currency")
        .eq("organization_id", params.organizationId)
        .in("contact_id", allTrackedContactIds);
      if (erroNegocios) throw new Error("Não foi possível consultar os negócios da campanha.");

      for (const lead of trackedLeads ?? []) {
        const contactId = lead.contact_id as string | null;
        if (!contactId) continue;
        const arr = leadsByContactId.get(contactId) ?? [];
        arr.push({
          id: lead.id as string,
          status: String(lead.status ?? "open"),
          value_cents: Number(lead.value_cents ?? 0),
          currency: String(lead.currency ?? "BRL"),
        });
        leadsByContactId.set(contactId, arr);
      }
    }
  }

  return list.map((c) => {
    const utm = typeof c.utm_campaign === "string" ? c.utm_campaign.trim() : "";
    const postStats = postsCountByCampaign.get(c.id as string) ?? { total: 0, published: 0 };

    if (!utm) {
      return {
        ...c,
        editorial: postStats,
        attribution: {
          basis: "untracked" as const,
          utmCampaign: null,
          contactsCount: null,
          leadsCount: null,
          wonLeadsCount: null,
          openPipelineCents: null,
          wonRevenueCents: null,
          currency: c.currency as string,
          note: "Defina um identificador utm_campaign nesta campanha para rastrear contatos e negócios comprovados no CRM.",
        },
      };
    }

    const contactIds = contactsByUtm.get(utm) ?? [];
    let leadsCount = 0;
    let wonLeadsCount = 0;
    let openPipelineCents = 0;
    let wonRevenueCents = 0;

    for (const contactId of contactIds) {
      const contactLeads = leadsByContactId.get(contactId) ?? [];
      for (const lead of contactLeads) {
        leadsCount += 1;
        if (lead.status === "won") {
          wonLeadsCount += 1;
          wonRevenueCents += lead.value_cents;
        } else if (lead.status === "open") {
          openPipelineCents += lead.value_cents;
        }
      }
    }

    return {
      ...c,
      editorial: postStats,
      attribution: {
        basis: "utm_verified" as const,
        utmCampaign: utm,
        contactsCount: contactIds.length,
        leadsCount,
        wonLeadsCount,
        openPipelineCents,
        wonRevenueCents,
        currency: c.currency as string,
        note: "Atribuição comprovada por correspondência exata de source_metadata.utm_campaign nos contatos ativos do CRM.",
      },
    };
  });
}
