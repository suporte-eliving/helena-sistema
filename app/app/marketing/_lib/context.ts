import { STATUS_OPERANTE } from "@/lib/organizacao/operante";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK, escreveComoPlatformAdmin, type Role } from "@/lib/auth/types";
import {
  isValidIanaTimeZone,
  type AuthorizedDestination,
  type DiscoveredRemoteDestination,
  type MarketingBrandRecord,
  type MarketingOperationalHealth,
  type SafeProviderConnection,
} from "@/lib/channels/marketing/contracts";
import { loadMarketingAccounts } from "@/lib/channels/marketing/store";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

import type {
  MarketingOrgSummary,
  MarketingTeamMember,
  MarketingWorkspaceContext,
} from "./types";

type UntypedClient = {
  from: (table: string) => {
    select: (cols: string) => Record<string, unknown>;
  };
};

function asUntyped(db: ReturnType<typeof createAdminClient>) {
  // Acesso servidor com filtro explícito de organization_id em cada tabela tenant-aware.
  return db as unknown as {
    from: (table: string) => ReturnType<ReturnType<typeof createAdminClient>["from"]>;
  };
}

export async function loadOperationalHealth(
  db: ReturnType<typeof createAdminClient>,
  orgIds: string[],
): Promise<MarketingOperationalHealth> {
  const udb = asUntyped(db);
  const nowMs = Date.now();
  const fiveMinAgoIso = new Date(nowMs - 5 * 60_000).toISOString();
  const tenMinAgoIso = new Date(nowMs - 10 * 60_000).toISOString();
  const dayAgoIso = new Date(nowMs - 24 * 60 * 60_000).toISOString();

  let workerLastStartedAt: string | null = null;
  let workerLastCompletedAt: string | null = null;
  let workerStale = false;
  let incompleto = false;

  try {
    const { data: hbRows } = await udb
      .from("marketing_worker_heartbeats")
      .select("worker_name, last_started_at, last_completed_at, last_status")
      .order("last_started_at", { ascending: false })
      .limit(1);
    const hb = (hbRows as Array<Record<string, unknown>> | null)?.[0];
    if (hb) {
      workerLastStartedAt = typeof hb.last_started_at === "string" ? hb.last_started_at : null;
      workerLastCompletedAt =
        typeof hb.last_completed_at === "string" ? hb.last_completed_at : null;
      const refIso = workerLastCompletedAt ?? workerLastStartedAt;
      if (refIso) {
        workerStale = nowMs - new Date(refIso).getTime() > 15 * 60_000;
      }
    }
  } catch {
    // Tabela opcional em bancos antigos sem migration aplicada
  }

  let queuedCount = 0;
  let overdueQueuedCount = 0;
  let stuckSendingCount = 0;
  let awaitingReconciliationCount = 0;
  let failedLast24hCount = 0;

  if (orgIds.length > 0) {
    try {
      const { data: delivRows, error: erroEntregas } = await udb
        .from("marketing_deliveries")
        .select("status, scheduled_for, started_at, next_attempt_at, updated_at")
        .in("organization_id", orgIds);

      if (erroEntregas || !delivRows) incompleto = true;
      for (const row of (delivRows as Array<Record<string, unknown>> | null) ?? []) {
        const st = String(row.status ?? "");
        const sched =
          typeof row.scheduled_for === "string"
            ? row.scheduled_for
            : typeof row.next_attempt_at === "string"
              ? row.next_attempt_at
              : null;
        const started = typeof row.started_at === "string" ? row.started_at : null;
        const updated = typeof row.updated_at === "string" ? row.updated_at : null;

        if (st === "queued") {
          queuedCount += 1;
          if (sched && sched < fiveMinAgoIso) overdueQueuedCount += 1;
        } else if (st === "sending") {
          if (
            (started && started < tenMinAgoIso) ||
            (!started && updated && updated < tenMinAgoIso)
          ) {
            stuckSendingCount += 1;
          } else {
            queuedCount += 1;
          }
        } else if (st === "awaiting_reconciliation" || st === "unknown") {
          awaitingReconciliationCount += 1;
        } else if (st === "failed" && updated && updated >= dayAgoIso) {
          failedLast24hCount += 1;
        }
      }
    } catch {
      incompleto = true;
    }
  }

  if (overdueQueuedCount > 0 && !workerLastStartedAt) {
    workerStale = true;
  }

  let invalidConnectionsCount = 0;
  try {
    if (orgIds.length) {
      const { data, error } = await db.from("marketing_destination_grants")
        .select("connection_id").in("organization_id", orgIds).eq("enabled", true);
      if (error || !data) incompleto = true;
      const ids = [...new Set((data ?? []).map((g) => String(g.connection_id)))];
      if (!error && ids.length) {
        const result = await db.from("marketing_provider_connections")
          .select("connection_state, enabled").in("id", ids);
        if (result.error || !result.data) incompleto = true;
        else invalidConnectionsCount = result.data.filter((c) =>
          c.connection_state === "invalid" || !c.enabled).length;
      }
    }
  } catch {
    incompleto = true;
  }

  const issues: MarketingOperationalHealth["issues"] = [];
  if (incompleto) {
    issues.push({
      code: "leitura_incompleta",
      severity: "warning",
      message: "Não foi possível conferir todos os indicadores de Marketing.",
      action: "Atualize a página antes de decidir sobre entregas ou contas.",
    });
  }
  if (overdueQueuedCount > 0) {
    issues.push({
      code: "overdue_deliveries",
      severity: "critical",
      message: `${overdueQueuedCount} entrega(s) agendada(s) passaram do horário previsto e aguardam processamento do worker.`,
      action: "Verifique o agendador cron da fila ou acione a reconciliação em Postagens.",
    });
  }
  if (stuckSendingCount > 0) {
    issues.push({
      code: "stuck_sending",
      severity: "critical",
      message: `${stuckSendingCount} entrega(s) estão em envio há mais de 10 minutos sem confirmação final.`,
      action: "Abra Postagens e use Reconciliar para conferir no provedor antes de reenviar.",
    });
  }
  if (awaitingReconciliationCount > 0) {
    issues.push({
      code: "awaiting_reconciliation",
      severity: "warning",
      message: `${awaitingReconciliationCount} publicação(ões) aguardam reconciliação de status externo.`,
      action: "Revise os itens em reconciliação na lista de Postagens.",
    });
  }
  if (invalidConnectionsCount > 0) {
    issues.push({
      code: "invalid_connections",
      severity: "critical",
      message: `${invalidConnectionsCount} conexão(ões) de provedor apresentam credencial inválida ou expirada.`,
      action: "Acesse Contas e integrações para revalidar a chave ou reconectar os escopos.",
    });
  }
  if (failedLast24hCount > 0) {
    issues.push({
      code: "recent_failures",
      severity: "warning",
      message: `${failedLast24hCount} entrega(s) falharam nas últimas 24 horas.`,
      action: "Filtre Postagens por Falhas para inspecionar o motivo técnico e repetir com segurança.",
    });
  }
  if (workerStale && queuedCount > 0) {
    issues.push({
      code: "worker_stale",
      severity: "warning",
      message:
        "O último pulso registrado do worker de publicações tem mais de 15 minutos e há itens na fila.",
      action: "Confira a execução do cron interno de Marketing na instalação.",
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

export async function loadBrandsForOrgs(
  db: ReturnType<typeof createAdminClient>,
  orgIds: string[],
): Promise<MarketingBrandRecord[]> {
  if (orgIds.length === 0) return [];
  const udb = asUntyped(db);
  try {
    const { data } = await udb
      .from("marketing_brands")
      .select("*")
      .in("organization_id", orgIds)
      .order("is_default", { ascending: false })
      .order("name", { ascending: true });

    return ((data as Array<Record<string, unknown>> | null) ?? []).map((r) => ({
      id: String(r.id),
      organization_id: String(r.organization_id),
      name: String(r.name ?? ""),
      slug: String(r.slug ?? ""),
      description: String(r.description ?? ""),
      logo_url: typeof r.logo_url === "string" ? r.logo_url : null,
      primary_color: typeof r.primary_color === "string" ? r.primary_color : null,
      accent_color: typeof r.accent_color === "string" ? r.accent_color : null,
      tone_of_voice: String(r.tone_of_voice ?? ""),
      editorial_pillars: Array.isArray(r.editorial_pillars)
        ? (r.editorial_pillars as unknown[]).map(String)
        : [],
      default_ctas: Array.isArray(r.default_ctas) ? (r.default_ctas as unknown[]).map(String) : [],
      default_links: Array.isArray(r.default_links)
        ? (r.default_links as Array<{ label?: string; url?: string }>)
            .filter((l) => l && typeof l.url === "string")
            .map((l) => ({ label: String(l.label ?? l.url), url: String(l.url) }))
        : [],
      utm_defaults:
        r.utm_defaults && typeof r.utm_defaults === "object"
          ? (r.utm_defaults as MarketingBrandRecord["utm_defaults"])
          : {},
      forbidden_terms: Array.isArray(r.forbidden_terms)
        ? (r.forbidden_terms as unknown[]).map(String)
        : [],
      require_approval: Boolean(r.require_approval ?? true),
      approval_roles: Array.isArray(r.approval_roles)
        ? (r.approval_roles as unknown[]).map(String)
        : ["manager", "admin"],
      is_default: Boolean(r.is_default),
      created_at: String(r.created_at ?? new Date().toISOString()),
      updated_at: String(r.updated_at ?? new Date().toISOString()),
    }));
  } catch {
    return [];
  }
}

export async function loadConnectionsAndDestinations(
  db: ReturnType<typeof createAdminClient>,
  organizationId: string,
): Promise<{
  connections: SafeProviderConnection[];
  remoteDestinations: DiscoveredRemoteDestination[];
  authorizedDestinations: AuthorizedDestination[];
}> {
  const user = await requireAuth();
  const active = await resolveActiveOrg(user);
  const isPlatformAdmin = escreveComoPlatformAdmin(user) && !user.support;
  if (!active || active.orgId !== organizationId ||
      (!isPlatformAdmin && (ROLE_RANK[active.role] ?? 0) < ROLE_RANK.manager)) {
    throw new Error("Sem acesso às contas desta empresa.");
  }
  const { connections, remoteDestinations, authorizedDestinations } = await loadMarketingAccounts(db, {
    organizationId,
    userId: user.id,
    userRole: user.support ? "manager" : active.role,
    isPlatformAdmin,
  });
  return { connections, remoteDestinations, authorizedDestinations };
}

export async function loadTeamMembers(
  db: ReturnType<typeof createAdminClient>,
  organizationId: string,
): Promise<MarketingTeamMember[]> {
  try {
    const { data: members } = await db
      .from("user_organizations")
      .select("user_id, role")
      .eq("organization_id", organizationId)
      .is("revoked_at", null)
      .neq("role", "viewer")
      .order("created_at", { ascending: true });

    const rows = members ?? [];
    if (rows.length === 0) return [];

    return await Promise.all(
      rows.map(async (m) => {
        let email = "";
        let fullName = m.user_id.slice(0, 8);
        try {
          const { data: userRes } = await db.auth.admin.getUserById(m.user_id);
          const u = userRes?.user;
          if (u) {
            email = u.email ?? "";
            const metaName =
              (u.user_metadata?.full_name as string | undefined) ??
              (u.user_metadata?.name as string | undefined);
            fullName = metaName?.trim() || email || m.user_id.slice(0, 8);
          }
        } catch {
          // Mantém fallback quando auth.admin não está disponível em ambiente sintético
        }
        return {
          userId: m.user_id,
          fullName,
          email,
          role: m.role as Role,
        };
      }),
    );
  } catch {
    return [];
  }
}

export async function loadMarketingWorkspaceContext(searchParams?: {
  marca?: string;
  consolidado?: string;
}): Promise<{
  ctx: MarketingWorkspaceContext;
  db: ReturnType<typeof createAdminClient>;
  effectiveOrgIds: string[];
}> {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");

  const isPlatformAdmin = escreveComoPlatformAdmin(user) && !user.support;
  if (!isPlatformAdmin && (ROLE_RANK[activeOrg.role] ?? 0) < ROLE_RANK.manager) {
    redirect("/403");
  }

  const db = createAdminClient();
  const managerMemberships = user.organizations.filter(
    (o) => !user.support && (isPlatformAdmin || ROLE_RANK[o.role] >= ROLE_RANK.manager),
  );
  const candidateOrgIds = Array.from(
    new Set([activeOrg.orgId, ...managerMemberships.map((m) => m.organization_id)]),
  );

  const { data: orgRows, error: erroDeEmpresa } = await db
    .from("organizations")
    .select("id, display_name, legal_name, timezone, status")
    .in("id", candidateOrgIds)
    .eq("status", STATUS_OPERANTE);

  const roleByOrg = new Map<string, Role>(
    user.organizations.map((o) => [o.organization_id, o.role]),
  );

  const eligibleOrgs: MarketingOrgSummary[] = (orgRows ?? []).filter((row) => candidateOrgIds.includes(row.id) && row.status === STATUS_OPERANTE).map((row) => ({
    id: row.id,
    displayName: row.display_name,
    legalName: row.legal_name,
    role: roleByOrg.get(row.id) ?? activeOrg.role,
    timezone: isValidIanaTimeZone(row.timezone) ? row.timezone : "America/Sao_Paulo",
  }));

  // Uma sessão não substitui a confirmação atual de que a empresa pode operar.
  const currentSummary = eligibleOrgs.find((o) => o.id === activeOrg.orgId);
  if (erroDeEmpresa || !currentSummary) redirect("/403");

  const consolidatedMode =
    eligibleOrgs.length > 1 && searchParams?.consolidado === "1";

  const effectiveOrgIds = consolidatedMode
    ? eligibleOrgs.map((o) => o.id)
    : [currentSummary.id];

  const [brands, operationalHealth, modulos] = await Promise.all([
    loadBrandsForOrgs(db, effectiveOrgIds),
    loadOperationalHealth(db, effectiveOrgIds),
    modulosLigados(db),
  ]);

  const requestedBrand =
    typeof searchParams?.marca === "string" && searchParams.marca !== "all"
      ? searchParams.marca
      : null;
  const selectedBrandId =
    requestedBrand && brands.some((b) => b.id === requestedBrand) ? requestedBrand : null;

  const canManageConnections =
    !user.support && (isPlatformAdmin || ROLE_RANK[activeOrg.role] >= ROLE_RANK.admin);

  return {
    ctx: {
      userId: user.id,
      isPlatformAdmin,
      canManageConnections,
      estudioEnabled: modulos.includes("estudio_conteudo"),
      idioma: user.idioma,
      activeOrg: currentSummary,
      eligibleOrgs,
      consolidatedMode,
      selectedBrandId,
      brands,
      operationalHealth,
    },
    db,
    effectiveOrgIds,
  };
}

export type { UntypedClient };
