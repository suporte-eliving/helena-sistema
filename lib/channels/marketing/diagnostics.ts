import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";
import type { MarketingOperationalHealth } from "./contracts";

interface WorkerHeartbeatRow {
  worker_name: string;
  last_started_at: string | null;
  last_completed_at: string | null;
  last_status: string | null;
  processed_count: number | null;
  failed_count: number | null;
}

const OVERDUE_QUEUED_THRESHOLD_MS = 5 * 60_000;
const STUCK_SENDING_THRESHOLD_MS = 15 * 60_000;
const WORKER_STALE_THRESHOLD_MS = 10 * 60_000;
const LAST_24H_MS = 24 * 60 * 60_000;

async function safeCount(
  queryPromise: PromiseLike<{ count: number | null; error: { message?: string } | null }>,
): Promise<number> {
  try {
    const { count, error } = await queryPromise;
    if (error || typeof count !== "number") return 0;
    return count;
  } catch {
    return 0;
  }
}

async function countInvalidConnections(
  db: SupabaseClient,
  organizationId?: string,
): Promise<number> {
  try {
    if (!organizationId) {
      return await safeCount(
        db
          .from("marketing_provider_connections" as never)
          .select("id", { count: "exact", head: true })
          .eq("enabled", true)
          .eq("connection_state", "invalid"),
      );
    }

    const { data: grants } = await db
      .from("marketing_destination_grants" as never)
      .select("connection_id")
      .eq("organization_id", organizationId)
      .eq("enabled", true);

    const grantedIds = [
      ...new Set(
        ((grants ?? []) as Array<{ connection_id?: string }>)
          .map((g) => g.connection_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const { data: invalidConns } = await db
      .from("marketing_provider_connections" as never)
      .select("id,scope_mode,allowed_organization_ids")
      .eq("enabled", true)
      .eq("connection_state", "invalid");

    const rows = (invalidConns ?? []) as Array<{
      id: string;
      scope_mode: string;
      allowed_organization_ids: string[] | null;
    }>;

    return rows.filter(
      (row) =>
        grantedIds.includes(row.id) ||
        row.scope_mode === "all" ||
        (Array.isArray(row.allowed_organization_ids) &&
          row.allowed_organization_ids.includes(organizationId)),
    ).length;
  } catch {
    return 0;
  }
}

/**
 * Inspeciona o estado operacional real da fila de publicação, heartbeat do worker,
 * reconciliações pendentes e saúde das credenciais sociais.
 */
export async function getMarketingOperationalHealth(
  organizationId?: string,
  db: SupabaseClient = createAdminClient(),
): Promise<MarketingOperationalHealth> {
  const nowMs = Date.now();
  const overdueCutoffIso = new Date(nowMs - OVERDUE_QUEUED_THRESHOLD_MS).toISOString();
  const stuckSendingCutoffIso = new Date(nowMs - STUCK_SENDING_THRESHOLD_MS).toISOString();
  const last24hCutoffIso = new Date(nowMs - LAST_24H_MS).toISOString();

  let heartbeat: WorkerHeartbeatRow | null = null;
  try {
    const { data } = await db
      .from("marketing_worker_heartbeats" as never)
      .select("worker_name,last_started_at,last_completed_at,last_status,processed_count,failed_count")
      .eq("worker_name", "marketing-publish")
      .maybeSingle();
    heartbeat = (data as unknown as WorkerHeartbeatRow | null) ?? null;
  } catch {
    heartbeat = null;
  }

  const withOrgScope = <T extends { eq: (col: string, val: string) => T }>(q: T): T =>
    organizationId ? q.eq("organization_id", organizationId) : q;

  const [
    queuedCount,
    overdueQueuedCount,
    stuckSendingCount,
    awaitingReconciliationCount,
    failedLast24hCount,
    invalidConnectionsCount,
  ] = await Promise.all([
    safeCount(
      withOrgScope(
        db
          .from("marketing_deliveries" as never)
          .select("id", { count: "exact", head: true })
          .eq("status", "queued"),
      ),
    ),
    safeCount(
      withOrgScope(
        db
          .from("marketing_deliveries" as never)
          .select("id", { count: "exact", head: true })
          .eq("status", "queued")
          .lt("next_attempt_at", overdueCutoffIso),
      ),
    ),
    safeCount(
      withOrgScope(
        db
          .from("marketing_deliveries" as never)
          .select("id", { count: "exact", head: true })
          .eq("status", "sending")
          .lt("started_at", stuckSendingCutoffIso),
      ),
    ),
    safeCount(
      withOrgScope(
        db
          .from("marketing_deliveries" as never)
          .select("id", { count: "exact", head: true })
          .in("status", ["awaiting_reconciliation", "unknown"]),
      ),
    ),
    safeCount(
      withOrgScope(
        db
          .from("marketing_deliveries" as never)
          .select("id", { count: "exact", head: true })
          .eq("status", "failed")
          .gte("updated_at", last24hCutoffIso),
      ),
    ),
    countInvalidConnections(db, organizationId),
  ]);

  const workerLastStartedAt = heartbeat?.last_started_at ?? null;
  const workerLastCompletedAt = heartbeat?.last_completed_at ?? null;

  const completedAgeMs = workerLastCompletedAt
    ? nowMs - Date.parse(workerLastCompletedAt)
    : Number.POSITIVE_INFINITY;
  const startedWithoutCompletionStale =
    workerLastStartedAt !== null &&
    (!workerLastCompletedAt ||
      Date.parse(workerLastStartedAt) > Date.parse(workerLastCompletedAt)) &&
    nowMs - Date.parse(workerLastStartedAt) > STUCK_SENDING_THRESHOLD_MS;

  const workerStale =
    heartbeat?.last_status === "error" ||
    startedWithoutCompletionStale ||
    (overdueQueuedCount > 0 && completedAgeMs > WORKER_STALE_THRESHOLD_MS);

  const issues: MarketingOperationalHealth["issues"] = [];

  if (workerStale) {
    issues.push({
      code: "worker_stale",
      severity: overdueQueuedCount > 0 ? "critical" : "warning",
      message: workerLastCompletedAt
        ? "O agendador de publicação de Marketing não concluiu rodadas recentes dentro da janela esperada."
        : "O agendador de publicação de Marketing ainda não registrou execução concluída com itens pendentes na fila.",
      action:
        "Verifique o cron interno (/api/v1/cron/marketing-publish) e o serviço agendador do ambiente.",
    });
  }

  if (overdueQueuedCount > 0) {
    issues.push({
      code: "overdue_deliveries",
      severity: overdueQueuedCount >= 5 ? "critical" : "warning",
      message: `${overdueQueuedCount} entrega(s) agendada(s) aguardam disparo há mais de 5 minutos além do horário previsto.`,
      action:
        "Inspecione a fila de entregas para verificar rate limit (HTTP 429) ou indisponibilidade do agendador.",
    });
  }

  if (stuckSendingCount > 0) {
    issues.push({
      code: "stuck_sending",
      severity: "critical",
      message: `${stuckSendingCount} entrega(s) ficaram interrompidas em envio ativo há mais de 15 minutos.`,
      action:
        "Aguarde a próxima reconciliação automática do worker ou confira as contas sociais antes de reenviar.",
    });
  }

  if (awaitingReconciliationCount > 0) {
    issues.push({
      code: "awaiting_reconciliation",
      severity: "warning",
      message: `${awaitingReconciliationCount} entrega(s) aguardam reconciliação ou verificação remota para evitar publicação duplicada.`,
      action:
        "Revise os destinos com estado incerto e utilize a ação de reconciliação na fila de Marketing.",
    });
  }

  if (invalidConnectionsCount > 0) {
    issues.push({
      code: "invalid_connections",
      severity: "critical",
      message: `${invalidConnectionsCount} conexão(ões) social(is) estão com credencial expirada ou revogada.`,
      action:
        "Revalide a chave ou reconecte a conta social no painel de Conexões antes dos próximos envios.",
    });
  }

  if (failedLast24hCount > 0) {
    issues.push({
      code: "recent_failures",
      severity: "warning",
      message: `${failedLast24hCount} entrega(s) falharam nas últimas 24 horas.`,
      action:
        "Abra os detalhes do erro por destino na aba Fila e reenvie após corrigir a causa.",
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
