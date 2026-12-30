import { z } from "zod";
import { env } from "@/lib/env";
import { sendEmail, emailConfigurado } from "@/lib/email/roteador";
import { getMarketingAnalyticsReport } from "@/lib/marketing/queries";
import { generateExternalToken, hashExternalToken } from "@/lib/marketing/external-links";
import { computeNextReportRunAtUtc, reportPeriod, escapeReportHtml } from "@/lib/marketing/report-schedule";
import { syncDueMarketingDriveSources } from "@/lib/marketing/drive";
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import {
  ehOperante,
  STATUS_OPERANTE,
  statusDaOrgEmbutida,
} from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { syncDailyMarketingAccountMetrics } from "./account-metrics";
import { linkDaPublicacao, redeComPermalinkRestrito } from "./link-da-publicacao";
import { formatoDeFotosDoDestino } from "./instagram-imagens";
import { MediaInspectionError, resolveMediaForDelivery } from "./media-inspector";
import {
  dispatchDelivery,
  fetchDeliveryMetrics,
  markConnectionAuthInvalid,
  markDestinationPublishVerified,
  pollDelivery,
  PublishError,
  recordSocialProviderOperationCost,
  type DispatchDestinationOptions,
  type PublishMediaInput,
} from "./publisher";
import { roleAtLeast } from "@/lib/auth/types";
import { classifyMetricsSyncError } from "./metrics-diagnostics";
import {
  aggregateDeliveryStatus,
  draftSchema,
  resolveEffectiveTargetPayload,
  type Delivery,
  type WorkflowTarget,
} from "./workflow-model";

export const CONFIRMATION_TIMEOUT_MS = 24 * 60 * 60_000; // 24 horas após submitted_at
const STUCK_SENDING_CUTOFF_MS = 15 * 60_000; // 15 minutos
const METRICS_MIN_REFRESH_INTERVAL_MS = 6 * 60 * 60_000; // 6 horas

/**
 * Mede o timeout de confirmação de 24h EXCLUSIVAMENTE a partir de `submitted_at`
 * (primeira submissão efetiva ao provedor), nunca a partir de `created_at`!
 */
export function hasConfirmationTimedOut(
  submittedAt: string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!submittedAt || typeof submittedAt !== "string") return false;
  const parsed = Date.parse(submittedAt);
  if (Number.isNaN(parsed)) return false;
  return nowMs - parsed > CONFIRMATION_TIMEOUT_MS;
}

export function computeRateLimitBackoffMs(
  retryAfterSeconds: number | null | undefined,
  attemptCount = 1,
): number {
  const baseSec =
    typeof retryAfterSeconds === "number" && retryAfterSeconds > 0
      ? retryAfterSeconds
      : Math.min(30 * Math.pow(2, Math.max(attemptCount - 1, 0)), 900);
  const jitterMs = Math.floor(Math.random() * 4_000);
  return Math.min(Math.max(baseSec * 1000 + jitterMs, 5_000), 3_600_000);
}

function computePollDelayMs(pollCount = 1): number {
  const stepSec = Math.min(30 * Math.pow(1.6, Math.max(pollCount - 1, 0)), 600);
  return Math.round(stepSec * 1000);
}

interface ResolvedWorkerDestinationAccess {
  brandId: string | null;
  provider: string;
  key: string;
  grantId: string | null;
  options: DispatchDestinationOptions;
}

interface ProviderConnectionRow {
  id: string;
  provider: string;
  credential_encrypted: string;
  connection_state: string;
  scope_mode: string;
  allowed_organization_ids: string[] | null;
  enabled: boolean;
}

interface DestinationGrantRow {
  organization_id: string;
  connection_id: string;
  min_role: string;
  allowed_user_ids: string[] | null;
  brand_id: string | null;
  id: string;
  destination_uuid: string;
  remote_destination_id: string;
  enabled: boolean;
  native_target_override: string | null;
}

interface RemoteDestinationRow {
  connection_id: string;
  remote_destination_id: string;
  canonical_identity_key: string | null;
  id: string;
  provider: string;
  network: string;
  account_type: string | null;
  remote_connection_ref: string | null;
  remote_status: string;
}

/**
 * Revalida no instante exato do disparo:
 * 1. Empresa continua ativa (`ehOperante`);
 * 2. Post continua na revisão aprovada;
 * 3. Conexão e grant continuam autorizados e habilitados para a empresa.
 */
export async function revalidateDeliveryAccessBeforeDispatch(
  db: SupabaseClient,
  d: Delivery,
  purpose: "publish" | "metrics" = "publish",
  target?: WorkflowTarget,
): Promise<ResolvedWorkerDestinationAccess> {
  const { data: orgRow, error: orgError } = await db
    .from("organizations")
    .select("status")
    .eq("id", d.organization_id)
    .maybeSingle();

  if (orgError || !orgRow || !ehOperante((orgRow as { status?: string }).status)) {
    throw new PublishError(
      "A empresa não está operante para realizar publicações sociais.",
      "failed",
      { code: "org_suspended" },
    );
  }

  const { data: postRow, error: postError } = await db
    .from("marketing_posts")
    .select("revision,approved_revision,status,brand_id")
    .eq("organization_id", d.organization_id)
    .eq("id", d.post_id)
    .maybeSingle();

  const post = postRow as
    | { revision: number; approved_revision: number | null; status: string; brand_id?: string | null }
    | null;
  if (purpose === "publish" && (
    postError ||
    !post ||
    post.revision !== d.revision ||
    post.approved_revision !== d.revision ||
    !["processing", "scheduled", "partial", "unknown"].includes(post.status)
  )) {
    throw new PublishError(
      "A revisão aprovada da postagem foi alterada ou cancelada antes do disparo.",
      "failed",
      { code: "marketing_revisao_desatualizada" },
    );
  }

  const { data: rawConn, error: connectionError } = await db
    .from("marketing_provider_connections" as never)
    .select(
      "id,provider,credential_encrypted,connection_state,scope_mode,allowed_organization_ids,enabled",
    )
    .eq("id", d.connection_id)
    .maybeSingle();
  const connRow = rawConn as unknown as ProviderConnectionRow | null;

  if (!connectionError && connRow && connRow.id === d.connection_id) {
    const orgAllowedByConn =
      connRow.scope_mode === "all" ||
      (connRow.scope_mode === "selected" && Array.isArray(connRow.allowed_organization_ids) &&
        connRow.allowed_organization_ids.includes(d.organization_id));

    if (
      !connRow.enabled ||
      connRow.connection_state === "disabled" ||
      !orgAllowedByConn ||
      connRow.provider !== d.provider
    ) {
      throw new PublishError(
        "O acesso desta empresa à conexão social foi revogado ou desativado após o agendamento.",
        "failed",
        { code: "marketing_destino_nao_autorizado" },
      );
    }

    if (connRow.connection_state === "invalid") {
      throw new PublishError(
        "A credencial da conexão social está inválida. Revalide a conexão antes de reenviar.",
        "failed",
        { code: "marketing_conexao_invalida" },
      );
    }

    const { data: rawGrant, error: grantError } = await db
      .from("marketing_destination_grants" as never)
      .select(
        "id,organization_id,connection_id,destination_uuid,remote_destination_id,enabled,native_target_override,min_role,allowed_user_ids,brand_id",
      )
      .eq("organization_id", d.organization_id)
      .eq("connection_id", d.connection_id)
      .eq("remote_destination_id", d.destination_id)
      .maybeSingle();

    const grant = (rawGrant as unknown as DestinationGrantRow | null) ?? null;
    if (grantError || !grant?.enabled || grant.organization_id !== d.organization_id ||
      grant.connection_id !== d.connection_id || grant.remote_destination_id !== d.destination_id ||
      (grant.brand_id && grant.brand_id !== post?.brand_id) ||
      (target?.grant_id && grant.id !== target.grant_id) ||
      (target && ((target.native_target ?? null) !== (grant.native_target_override ?? null)))) {
      throw new PublishError(
        "A permissão de publicação neste destino social foi revogada para esta empresa após o agendamento.",
        "failed",
        { code: "marketing_destino_nao_autorizado" },
      );
    }

    if (purpose === "publish") {
      // Não atribua uma entrega antiga a quem apenas escreveu ou aprovou o texto.
      // Um gestor atual pode assumir a responsabilidade ao confirmar uma retomada.
      if (!d.scheduled_by ||
        (grant.allowed_user_ids?.length && !grant.allowed_user_ids.includes(d.scheduled_by))) {
        throw new PublishError("O agendamento exige conferência de um gestor autorizado.", "failed", {
          code: "marketing_destino_nao_autorizado",
        });
      }
      const { data: membership, error } = await db.from("user_organizations")
        .select("role").eq("organization_id", d.organization_id).eq("user_id", d.scheduled_by)
        .is("revoked_at", null).maybeSingle();
      const role = (membership as { role?: string } | null)?.role;
      if (error || !["agent", "manager", "admin"].includes(grant.min_role) ||
          !roleAtLeast(role, grant.min_role === "admin" ? "admin" : "manager")) {
        throw new PublishError("O responsável não possui mais autorização para publicar neste destino.", "failed", {
          code: "marketing_destino_nao_autorizado",
        });
      }
    }

    const { data: rawDest, error: destError } = await db
      .from("marketing_remote_destinations" as never)
      .select("id,connection_id,remote_destination_id,provider,network,account_type,remote_connection_ref,remote_status,canonical_identity_key")
      .eq("connection_id", d.connection_id)
      .eq("remote_destination_id", d.destination_id)
      .eq("id", grant.destination_uuid)
      .maybeSingle();

    const remoteDest = (rawDest as unknown as RemoteDestinationRow | null) ?? null;
    if (
      destError || !remoteDest ||
      remoteDest.id !== grant.destination_uuid ||
      remoteDest.connection_id !== d.connection_id ||
      remoteDest.remote_destination_id !== d.destination_id ||
      (d.canonical_identity_key && remoteDest.canonical_identity_key !== d.canonical_identity_key) ||
      (target && (
        target.platform !== d.platform || target.provider !== d.provider ||
        (target.account_type && target.account_type !== remoteDest.account_type) ||
        (target.canonical_identity_key && target.canonical_identity_key !== remoteDest.canonical_identity_key)
      )) ||
      remoteDest.remote_status !== "ACTIVE" ||
      remoteDest.provider !== d.provider ||
      remoteDest.network !== d.platform
    ) {
      throw new PublishError(
        "O destino social está inativo ou teve sua identidade alterada no conector.",
        "failed",
        { code: "marketing_destino_nao_autorizado" },
      );
    }

    const decryptedKey = await decryptWebhookSecret(db, connRow.credential_encrypted);
    if (!decryptedKey) {
      throw new PublishError(
        "Não foi possível decifrar a credencial da conexão social.",
        "failed",
        { code: "marketing_conexao_invalida" },
      );
    }

    return {
      provider: connRow.provider,
      key: decryptedKey,
      brandId: post?.brand_id ?? null,
      grantId: grant.id,
      options: {
        remoteConnectionRef: remoteDest.remote_connection_ref,
        nativeTargetOverride: grant.native_target_override,
        accountType: remoteDest.account_type,
      },
    };
  }

  throw new PublishError("Conexão social indisponível para a empresa.", "failed", {
    code: "marketing_destino_nao_autorizado",
  });
}

async function conferirReserva(db: SupabaseClient, d: Delivery) {
  if (!d.updated_at) throw new Error("Versão da reserva ausente.");
  const { data, error } = await db.from("marketing_deliveries").select("id")
    .eq("organization_id", d.organization_id).eq("id", d.id).eq("revision", d.revision)
    .eq("status", "sending").eq("updated_at", d.updated_at).maybeSingle();
  if (error || data?.id !== d.id) throw new Error("A reserva não está mais vigente.");
}

// A fila pode ter sido restaurada para "queued" sem perder os recibos.
// Nem um erro posterior nem um contador reiniciado invalidam o aceite anterior.
async function impedimentoNoHistorico(db: SupabaseClient, d: Delivery) {
  try {
    const { data, error } = await db
      .from("marketing_delivery_attempts")
      .select("id")
      .eq("organization_id", d.organization_id)
      .eq("delivery_id", d.id)
      .or("outcome.in.(submitted,published,ambiguous_timeout,pending),remote_id.not.is.null")
      .limit(1);
    if (!error && Array.isArray(data)) {
      if (data.length === 0) return null;
      return {
        error_code: "marketing_tentativa_anterior",
        error: "Há uma tentativa anterior que pode ter sido aceita. Confira a conta antes de retomar.",
      };
    }
  } catch {
    // Falha de transporte também impede confirmar que o histórico está vazio.
  }
  return {
    error_code: "marketing_historico_indisponivel",
    error: "Não foi possível verificar as tentativas anteriores. Confira a entrega antes de retomar.",
  };
}

async function recordDeliveryAttempt(
  db: SupabaseClient,
  params: {
    organizationId: string;
    deliveryId: string;
    attemptNo: number;
    phase: "dispatch" | "poll" | "reconcile";
    outcome:
      | "submitted"
      | "published"
      | "retryable_error"
      | "permanent_error"
      | "ambiguous_timeout"
      | "pending";
    httpStatus?: number | null;
    remoteId?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    durationMs?: number;
  },
): Promise<void> {
  try {
    await db.from("marketing_delivery_attempts" as never).insert({
      organization_id: params.organizationId,
      delivery_id: params.deliveryId,
      attempt_no: Math.max(params.attemptNo, 1),
      phase: params.phase,
      http_status: params.httpStatus ?? null,
      outcome: params.outcome,
      remote_id: params.remoteId ?? null,
      error_code: params.errorCode ?? null,
      error_message: params.errorMessage ?? null,
      duration_ms: params.durationMs ?? null,
    } as never);
  } catch {
    // Tolerante caso o cliente mockado de teste unitário não exponha esta tabela
  }
}

async function updateWorkerHeartbeat(
  db: SupabaseClient,
  payload: {
    last_started_at: string;
    last_completed_at?: string | null;
    last_status: string;
    processed_count?: number;
    failed_count?: number;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await db.from("marketing_worker_heartbeats" as never).upsert(
      {
        worker_name: "marketing-publish",
        ...payload,
      } as never,
      { onConflict: "worker_name" },
    );
  } catch {
    // Heartbeat best-effort para ambientes de teste isolados
  }
}

async function upsertDeliveryMetricSnapshot(
  db: SupabaseClient,
  params: {
    organizationId: string;
    brandId: string | null;
    campaignId: string | null;
    deliveryId: string;
    grantId: string | null;
    provider: string;
    network: string;
    metrics: Record<string, number | null>;
    nowIso: string;
  },
): Promise<void> {
  const snapshotDate = params.nowIso.slice(0, 10);
  const startOfDay = `${snapshotDate}T00:00:00.000Z`;
  const endOfDay = `${snapshotDate}T23:59:59.999Z`;

  const { data: existing, error: lookupError } = await db
    .from("marketing_metric_snapshots" as never)
    .select("id")
    .eq("organization_id", params.organizationId)
    .eq("scope_kind", "delivery")
    .eq("delivery_id", params.deliveryId)
    .eq("snapshot_date", snapshotDate)
    .maybeSingle();

  if (lookupError) throw lookupError;

  const values = {
    organization_id: params.organizationId,
    brand_id: params.brandId,
    campaign_id: params.campaignId,
    delivery_id: params.deliveryId,
    destination_grant_id: params.grantId,
    provider: params.provider,
    network: params.network,
    scope_kind: "delivery",
    snapshot_date: snapshotDate,
    period_start: startOfDay,
    period_end: endOfDay,
    impressions: params.metrics.impressions ?? null,
    reach: params.metrics.reach ?? null,
    views: params.metrics.views ?? null,
    likes: params.metrics.likes ?? null,
    comments: params.metrics.comments ?? null,
    shares: params.metrics.shares ?? null,
    saves: params.metrics.saves ?? null,
    clicks: params.metrics.clicks ?? null,
    followers: null,
    followers_delta: null,
    engagement_rate: params.metrics.engagementRate ?? null,
    collected_at: params.nowIso,
  };

  const existingId = (existing as { id?: string } | null)?.id;
  if (existingId) {
    const { error } = await db
      .from("marketing_metric_snapshots" as never)
      .update(values as never)
      .eq("organization_id", params.organizationId)
      .eq("id", existingId);
    if (error) throw error;
  } else {
    const { error } = await db.from("marketing_metric_snapshots" as never).insert(values as never);
    if (error) throw error;
  }
}

/**
 * Sincronização incremental leve de métricas de entregas publicadas recentemente,
 * preservando `null` explícito para métricas não disponibilizadas pela API da rede.
 */
export async function syncRecentMarketingMetrics(
  db: SupabaseClient = createAdminClient(),
  limit = 4,
): Promise<number> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const recentWindowIso = new Date(nowMs - 14 * 24 * 60 * 60_000).toISOString();
  const staleMetricsCutoffIso = new Date(nowMs - METRICS_MIN_REFRESH_INTERVAL_MS).toISOString();

  let candidates: Array<
    Delivery & {
      organizations?: { status?: string | null } | Array<{ status?: string | null }> | null;
    }
  > = [];

  try {
    const { data, error } = await db
      .from("marketing_deliveries")
      .select("*, organizations:organization_id!inner(status)")
      .eq("organizations.status", STATUS_OPERANTE)
      .eq("status", "published")
      .not("remote_id", "is", null)
      .or(`confirmed_at.gte.${recentWindowIso},and(confirmed_at.is.null,created_at.gte.${recentWindowIso})`)
      .or(`metrics_at.is.null,metrics_at.lt.${staleMetricsCutoffIso}`)
      .or(`metrics_sync_attempted_at.is.null,metrics_sync_attempted_at.lt.${staleMetricsCutoffIso}`)
      .order("updated_at", { ascending: true })
      .limit(limit);

    if (error) throw error;
    candidates = (data ?? []) as typeof candidates;
  } catch (error) {
    throw new Error("marketing_metrics_candidates_failed", { cause: error });
  }

  let synced = 0;
  for (const row of candidates) {
    if (!ehOperante(statusDaOrgEmbutida(row.organizations))) continue;
    // Claim before the remote read, including failures. A second worker must not query again.
    const { data: claimed, error: claimError } = await db
      .from("marketing_deliveries")
      .update({ metrics_sync_attempted_at: nowIso })
      .eq("status", "published")
      .not("remote_id", "is", null)
      .eq("organization_id", row.organization_id)
      .eq("id", row.id)
      .or(`metrics_sync_attempted_at.is.null,metrics_sync_attempted_at.lt.${staleMetricsCutoffIso}`)
      .select("id");
    if (claimError) throw claimError;
    if (!claimed?.length) continue;
    try {
      const access = await revalidateDeliveryAccessBeforeDispatch(db, row, "metrics");
      const metrics = await fetchDeliveryMetrics(access.key, row, access.options);

      const { data: postMeta, error: postMetaError } = await db
        .from("marketing_posts" as never)
        .select("brand_id,campaign_id")
        .eq("organization_id", row.organization_id)
        .eq("id", row.post_id)
        .maybeSingle();
      if (postMetaError) throw postMetaError;
      const pm = (postMeta as { brand_id?: string | null; campaign_id?: string | null } | null) ?? {};

      await upsertDeliveryMetricSnapshot(db, {
        organizationId: row.organization_id,
        brandId: pm.brand_id ?? null,
        campaignId: pm.campaign_id ?? null,
        deliveryId: row.id,
        grantId: access.grantId,
        provider: row.provider,
        network: row.platform,
        metrics,
        nowIso,
      });

      await recordSocialProviderOperationCost(db, {
        organizationId: row.organization_id,
        provider: row.provider,
        operation: "sync_metrics",
        postId: row.post_id,
        deliveryId: row.id,
      });

      const { error: saveError } = await db
        .from("marketing_deliveries")
        .update({ metrics, metrics_at: nowIso, metrics_sync_error: null })
        .eq("organization_id", row.organization_id)
        .eq("id", row.id);
      if (saveError) throw saveError;
      synced += 1;
    } catch (error) {
      const { error: diagnosticError } = await db
        .from("marketing_deliveries")
        .update({ metrics_sync_error: classifyMetricsSyncError(error) })
        .eq("organization_id", row.organization_id)
        .eq("id", row.id);
      if (diagnosticError) throw diagnosticError;
    }
  }

  return synced;
}

/**
 * Executa agendamentos vencidos de relatórios (`marketing_report_schedules`),
 * consolidando os snapshots do período e avançando `next_run_at`.
 */
export async function runDueMarketingReportSchedules(
  db: SupabaseClient = createAdminClient(),
  limit = 4,
): Promise<number> {
  const now = new Date();
  const nowIso = now.toISOString();
  // A process lost after SMTP acceptance cannot be retried safely. Pause for review.
  const { error: staleError } = await db.from("marketing_report_schedules" as never)
    .update({ enabled: false, processing_started_at: null,
      last_error: "Processamento interrompido. Confira o relatório e o recibo de e-mail antes de reativar.", updated_at: nowIso } as never)
    .lt("processing_started_at", new Date(now.getTime() - 15 * 60_000).toISOString());
  if (staleError) throw new Error("Não foi possível verificar relatórios interrompidos.");
  const { data, error } = await db.from("marketing_report_schedules" as never)
    .select("id,organization_id,brand_id,title,cadence,window_days,timezone,recipients,day_of_week,day_of_month,next_run_at,updated_at,created_by,organizations:organization_id!inner(status,display_name)")
    .eq("organizations.status", STATUS_OPERANTE).eq("enabled", true)
    .is("processing_started_at", null).lte("next_run_at", nowIso).order("next_run_at").limit(limit);
  if (error) throw new Error("Não foi possível consultar relatórios recorrentes.");
  type Schedule = { id: string; organization_id: string; brand_id: string | null; title: string;
    cadence: "weekly" | "monthly"; window_days: number; timezone: string; recipients: string[];
    day_of_week: number; day_of_month: number; next_run_at: string; updated_at: string; created_by: string | null;
    organizations: { status: string; display_name?: string } | Array<{ status: string; display_name?: string }> };
  let generated = 0;
  for (const sched of (data ?? []) as unknown as Schedule[]) {
    if (!ehOperante(statusDaOrgEmbutida(sched.organizations))) continue;
    const { data: claimed, error: claimError } = await db.from("marketing_report_schedules" as never)
      .update({ processing_started_at: nowIso, last_error: null, last_email_receipt: null, updated_at: nowIso } as never)
      .eq("id", sched.id).eq("organization_id", sched.organization_id).eq("enabled", true)
      .eq("updated_at", sched.updated_at).eq("next_run_at", sched.next_run_at)
      .is("processing_started_at", null).select("id").maybeSingle();
    const reservaConfirmada = (row: unknown) =>
      (row as { id?: unknown } | null)?.id === sched.id;
    if (claimError || !reservaConfirmada(claimed)) continue;
    try {
      const recipients = z.array(z.string().email()).max(20).parse(sched.recipients);
      if (recipients.length && !(await emailConfigurado())) throw new Error("Transporte de e-mail não configurado (SMTP/Resend). Configure e reative a agenda.");
      const origin = recipients.length ? new URL(env.NEXT_PUBLIC_APP_URL).origin : null;
      const { start, end } = reportPeriod(sched.timezone, sched.window_days, now);
      const org = Array.isArray(sched.organizations) ? sched.organizations[0] : sched.organizations;
      const analytics = await getMarketingAnalyticsReport({ orgIds: [sched.organization_id],
        includedOrganizations: [{ id: sched.organization_id, display_name: org?.display_name || "Empresa" }],
        fromDate: start, toDate: end, brandId: sched.brand_id ?? undefined, timeZone: sched.timezone });
      const token = recipients.length ? generateExternalToken() : null;
      const title = `${sched.title} (${start} a ${end})`;
      const { data: report, error: reportError } = await db.from("marketing_reports" as never).insert({
        organization_id: sched.organization_id, brand_id: sched.brand_id, title,
        period_start: start, period_end: end, compare_previous: true,
        networks: analytics.byNetwork.map((n) => n.network),
        summary_json: { ...analytics, title, organizationName: org?.display_name || "Empresa",
          generatedAtIso: nowIso, generated_by: "schedule", schedule_id: sched.id },
        share_token_hash: token ? hashExternalToken(token) : null,
        share_expires_at: token ? new Date(now.getTime() + 30 * 86_400_000).toISOString() : null,
        created_by: sched.created_by,
      } as never).select("id").maybeSingle();
      if (reportError || !report) throw new Error("Não foi possível salvar o relatório; nenhum e-mail foi enviado.");
      const reportId = (report as { id: string }).id;
      if (!reportId) throw new Error("Relatório sem identificação. Envio suspenso.");
      // Uma reserva antiga pode ter sido encerrada por outra execução enquanto
      // a consulta era consolidada. A leitura anterior não autoriza o e-mail.
      const { data: receipt, error: receiptError } = await db.from("marketing_report_schedules" as never)
        .update({ last_report_id: reportId } as never)
        .eq("id", sched.id).eq("organization_id", sched.organization_id)
        .eq("enabled", true).eq("processing_started_at", nowIso)
        .eq("next_run_at", sched.next_run_at).select("id").maybeSingle();
      if (receiptError || !reservaConfirmada(receipt)) {
        throw new Error("Relatório salvo, mas não foi possível registrar sua referência. Envio suspenso.");
      }
      let emailReceipt: Record<string, unknown> | null = null;
      if (recipients.length && token && origin) {
        const url = `${origin}/relatorio/marketing/${token}`;
        const result = await sendEmail({ to: recipients, subject: title,
          text: `Seu relatório de Marketing está disponível: ${url}\nLink válido por 30 dias.`,
          html: `<p>${escapeReportHtml(title)}</p><p><a href="${escapeReportHtml(url)}">Abrir relatório</a></p><p>Link válido por 30 dias.</p>`,
          tags: [{ name: "tipo", value: "marketing_relatorio" }] });
        if (!result.ok) throw new Error(`Envio de e-mail não confirmado (${result.error ?? "send_failed"}). Confira o transporte antes de reativar.`);
        emailReceipt = { via: result.via, id: result.id ?? null, accepted_at: new Date().toISOString() };
      }
      const nextRun = computeNextReportRunAtUtc({ cadence: sched.cadence, timezone: sched.timezone,
        dayOfWeek: sched.day_of_week, dayOfMonth: sched.day_of_month }, new Date());
      const { data: finished, error: finishError } = await db.from("marketing_report_schedules" as never).update({
        last_run_at: nowIso, next_run_at: nextRun, processing_started_at: null, last_error: null,
        last_email_receipt: emailReceipt, updated_at: new Date().toISOString(),
      } as never).eq("id", sched.id).eq("organization_id", sched.organization_id)
        .eq("processing_started_at", nowIso).eq("enabled", true).eq("last_report_id", reportId)
        .eq("next_run_at", sched.next_run_at).select("id").maybeSingle();
      if (finishError || !reservaConfirmada(finished)) {
        throw new Error("Relatório processado, mas conclusão não registrada. Confira o e-mail antes de reativar.");
      }
      await audit({ action: "marketing.report_created", organizationId: sched.organization_id,
        ...(sched.created_by ? { actorUserId: sched.created_by } : {}), resourceType: "marketing_report", resourceId: reportId,
        metadata: { source: "scheduled_worker", cadence: sched.cadence, email_sent: Boolean(emailReceipt) } });
      generated++;
    } catch (failure) {
      // Never convert failed/uncertain external delivery into success or silently resend.
      const { error: pauseError } = await db.from("marketing_report_schedules" as never).update({
        enabled: false, processing_started_at: null,
        last_error: failure instanceof Error ? failure.message.slice(0, 500) : "Falha no relatório recorrente.",
        updated_at: new Date().toISOString(),
      } as never).eq("id", sched.id).eq("organization_id", sched.organization_id).eq("processing_started_at", nowIso);
      if (pauseError) throw new Error("Não foi possível registrar a falha do relatório recorrente.");
    }
  }
  return generated;
}

export interface RunMarketingWorkerOptions {
  batchSize?: number;
  skipMaintenance?: boolean;
}

export interface MarketingWorkerSummary {
  processed: number;
  recovered: number;
  failed: number;
  metricsSynced: number;
  reportsGenerated: number;
}

type ResumoDoLote = { organization_id: string; post_id: string; revision: number };

async function consolidarResultadoDoLote(db: SupabaseClient, p: ResumoDoLote) {
  const erro = "Não foi possível consolidar o resultado.";
  // Outro destino pode confirmar entre a leitura e a gravação. Repetir apenas
  // o resumo da revisão, sem refazer a reserva da fila ou o envio ao provedor.
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const { data: post, error: postError } = await db
      .from("marketing_posts")
      .select("revision,status,updated_at")
      .eq("organization_id", p.organization_id)
      .eq("id", p.post_id)
      .single();
    if (postError) continue;
    if (!post || post.revision !== p.revision ||
        !["processing", "scheduled", "failed", "partial", "unknown"].includes(post.status)) return;

    const { data: states, error: statesError, count } = await db
      .from("marketing_deliveries")
      .select("status", { count: "exact" })
      .eq("organization_id", p.organization_id)
      .eq("post_id", p.post_id)
      .eq("revision", p.revision);
    if (statesError || !states?.length || count !== states.length) continue;

    const consolidatedStatus = aggregateDeliveryStatus(states.map((s) => s.status));
    if (post.status === consolidatedStatus) return;
    const { data: changed, error: updateError } = await db
      .from("marketing_posts")
      .update({
        status: consolidatedStatus,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", p.organization_id)
      .eq("id", p.post_id)
      .eq("revision", p.revision)
      .eq("status", post.status)
      .eq("updated_at", post.updated_at)
      .select("id,organization_id,revision,status");
    if (updateError || !changed) throw new Error(erro);
    if (changed.length === 0) continue;
    const row = changed[0];
    if (changed.length !== 1 || !row || row.id !== p.post_id || row.organization_id !== p.organization_id ||
        row.revision !== p.revision || row.status !== consolidatedStatus) throw new Error(erro);

    await audit({
      action: "marketing.delivery_updated",
      organizationId: p.organization_id,
      resourceType: "marketing_post",
      resourceId: p.post_id,
      metadata: {
        operation: "worker",
        status: consolidatedStatus,
      },
    });
    return;
  }
  throw new Error(erro);
}

export async function runMarketingWorker(
  db: SupabaseClient = createAdminClient(),
  options?: RunMarketingWorkerOptions,
): Promise<MarketingWorkerSummary> {
  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();
  await updateWorkerHeartbeat(db, {
    last_started_at: startedAtIso,
    last_status: "running",
  });

  const cutoffIso = new Date(startedAtMs - STUCK_SENDING_CUTOFF_MS).toISOString();
  const { data: stale, error: staleError } = await db
    .from("marketing_deliveries")
    .update({
      status: "awaiting_reconciliation",
      error_code: "sending_interrupted",
      error:
        "O envio perdeu confirmação durante o processamento. Marcado para reconciliação antes de qualquer reenvio.",
      next_attempt_at: startedAtIso,
      updated_at: startedAtIso,
    } as never)
    .eq("status", "sending")
    .lt("started_at", cutoffIso)
    .select("organization_id,post_id,revision");

  if (staleError) {
    await updateWorkerHeartbeat(db, {
      last_started_at: startedAtIso,
      last_completed_at: new Date().toISOString(),
      last_status: "error",
      details: { stage: "recover_stale" },
    });
    throw new Error("Não foi possível verificar envios interrompidos.");
  }

  const batchLimit = Math.min(Math.max(options?.batchSize ?? 5, 1), 15);
  const { data: claimData, error: claimError } = await db.rpc("fn_marketing_claim", {
    p_limit: batchLimit,
  });

  if (claimError) {
    await updateWorkerHeartbeat(db, {
      last_started_at: startedAtIso,
      last_completed_at: new Date().toISOString(),
      last_status: "error",
      details: { stage: "claim_queue" },
    });
    throw new Error("Não foi possível reservar as publicações da fila.");
  }

  const claimed = (claimData ?? []) as Delivery[];
  const touched = new Map<string, ResumoDoLote>();
  for (const s of (stale ?? []) as ResumoDoLote[]) {
    touched.set(`${s.organization_id}:${s.post_id}:${s.revision}`, s);
  }

  let falhaDeGravacao: Error | undefined;
  let failedCount = 0;

  for (const d of claimed) {
    touched.set(`${d.organization_id}:${d.post_id}:${d.revision}`, {
      organization_id: d.organization_id,
      post_id: d.post_id,
      revision: d.revision,
    });

    const itemStartMs = Date.now();
    const inicioIso = new Date(itemStartMs).toISOString();
    const attemptNo = Math.max(d.attempt_count ?? 1, 1);
    const shouldReconcileFirst =
      d.claimed_from_status === "awaiting_reconciliation" ||
      d.claimed_from_status === "submitted" ||
      Boolean(d.remote_id) ||
      Boolean(d.submitted_at);

    let deliveryUpdate: Record<string, unknown>;
    let dispatched = false;
    let receipt: Record<string, unknown> | null = null;

    try {
      // 1. Timeout de 24h medido EXCLUSIVAMENTE de `submitted_at` (nunca `created_at`!)
      if (shouldReconcileFirst && hasConfirmationTimedOut(d.submitted_at, itemStartMs)) {
        throw new PublishError(
          "O provedor não confirmou a publicação em 24 horas após o envio. Confira a conta antes de repetir.",
          "unknown",
          { code: "confirmation_timeout_24h" },
        );
      }

      // 2. Carrega a versão aprovada
      const { data: version, error: versionError } = await db
        .from("marketing_versions")
        .select("payload")
        .eq("organization_id", d.organization_id)
        .eq("post_id", d.post_id)
        .eq("revision", d.revision)
        .single();

      if (versionError || !version) {
        throw new PublishError("Versão aprovada indisponível.", "failed", {
          code: "marketing_revisao_desatualizada",
        });
      }

      const draft = draftSchema.parse(version.payload);

      // 3. Revalida empresa ativa, revisão aprovada e permissão atual no destino antes de tocar na rede!
      const target = draft.targets.find(
        (t) => t.connection_id === d.connection_id && t.destination_id === d.destination_id,
      );
      if (!target) {
        throw new PublishError("Destino ausente na versão aprovada.", "failed", {
          code: "marketing_destino_nao_autorizado",
        });
      }
      let access = await revalidateDeliveryAccessBeforeDispatch(db, d, "publish", target);

      // A consulta de confirmação nunca precisa de autorização para um novo POST.
      const impedimento = shouldReconcileFirst ? null : await impedimentoNoHistorico(db, d);
      if (impedimento) {
        // Não invente uma tentativa, um horário de submissão ou uma confirmação.
        failedCount += 1;
        deliveryUpdate = { status: "unknown", ...impedimento, updated_at: inicioIso };
      } else if (shouldReconcileFirst) {
        const pollPhase = d.claimed_from_status === "submitted" ? "poll" : "reconcile";
        await conferirReserva(db, d);
        const reconciled = await pollDelivery(access.key, d, draft, access.options);
        const fimConsulta = Date.now();
        const nowIso = new Date(fimConsulta).toISOString();
        const durationMs = fimConsulta - itemStartMs;

        if (reconciled.status === "published") {
          deliveryUpdate = {
            status: "published",
            remote_id: reconciled.remote_id ?? d.remote_id,
            permalink: reconciled.permalink ?? d.permalink,
            error: null,
            error_code: null,
            submitted_at: d.submitted_at ?? inicioIso,
            // O horário antigo pode ser da falha que levou à reconciliação.
            confirmed_at: nowIso,
            last_checked_at: nowIso,
            updated_at: nowIso,
          };

          await recordDeliveryAttempt(db, {
            organizationId: d.organization_id,
            deliveryId: d.id,
            attemptNo: Math.max(d.poll_count ?? 1, 1),
            phase: pollPhase,
            outcome: "published",
            httpStatus: reconciled.http_status ?? 200,
            remoteId: reconciled.remote_id ?? d.remote_id,
            durationMs,
          });

          receipt = deliveryUpdate;
          await markDestinationPublishVerified(db, {
            connectionId: d.connection_id,
            remoteDestinationId: d.destination_id,
            verifiedAtIso: nowIso,
          });

          await recordSocialProviderOperationCost(db, {
            organizationId: d.organization_id,
            provider: d.provider,
            operation: "reconcile_delivery",
            postId: d.post_id,
            deliveryId: d.id,
          });
        } else if (reconciled.status === "submitted") {
          const nextPollIso = new Date(
            Date.now() + computePollDelayMs(d.poll_count ?? 1),
          ).toISOString();
          deliveryUpdate = {
            status: "submitted",
            remote_id: reconciled.remote_id ?? d.remote_id,
            permalink: reconciled.permalink ?? d.permalink,
            error: null,
            error_code: null,
            submitted_at: d.submitted_at ?? inicioIso,
            last_checked_at: nowIso,
            next_attempt_at: nextPollIso,
            updated_at: nowIso,
          };

          await recordDeliveryAttempt(db, {
            organizationId: d.organization_id,
            deliveryId: d.id,
            attemptNo: Math.max(d.poll_count ?? 1, 1),
            phase: pollPhase,
            outcome: "pending",
            httpStatus: reconciled.http_status ?? 200,
            remoteId: reconciled.remote_id ?? d.remote_id,
            durationMs,
          });
        } else if (reconciled.status === "failed") {
          failedCount += 1;
          deliveryUpdate = {
            status: "failed",
            remote_id: reconciled.remote_id ?? d.remote_id,
            permalink: reconciled.permalink ?? d.permalink,
            error: reconciled.error ?? "O provedor reportou falha definitiva na reconciliação.",
            error_code: reconciled.error_code ?? "provider_rejected",
            confirmed_at: nowIso,
            last_checked_at: nowIso,
            updated_at: nowIso,
          };

          await recordDeliveryAttempt(db, {
            organizationId: d.organization_id,
            deliveryId: d.id,
            attemptNo: Math.max(d.poll_count ?? 1, 1),
            phase: pollPhase,
            outcome: "permanent_error",
            httpStatus: reconciled.http_status ?? null,
            remoteId: reconciled.remote_id ?? d.remote_id,
            errorCode: reconciled.error_code ?? "provider_rejected",
            errorMessage: reconciled.error,
            durationMs,
          });
        } else {
          deliveryUpdate = {
            status: "unknown",
            remote_id: d.remote_id,
            permalink: d.permalink,
            error:
              reconciled.error ??
              "Não foi possível confirmar automaticamente se a postagem entrou na conta. Confira antes de reenviar.",
            error_code: reconciled.error_code ?? "manual_reconciliation_required",
            last_checked_at: nowIso,
            updated_at: nowIso,
          };

          await recordDeliveryAttempt(db, {
            organizationId: d.organization_id,
            deliveryId: d.id,
            attemptNo: Math.max(d.poll_count ?? 1, 1),
            phase: pollPhase,
            outcome: "ambiguous_timeout",
            httpStatus: reconciled.http_status ?? null,
            remoteId: d.remote_id,
            errorCode: reconciled.error_code ?? "manual_reconciliation_required",
            errorMessage: reconciled.error,
            durationMs,
          });
        }
      } else {
        // Uma tentativa inconclusiva nunca volta ao POST. Uma lista recente
        // vazia não prova que o provedor não recebeu a tentativa anterior.
        if (draft.brand_id !== undefined && draft.brand_id !== access.brandId) {
          throw new PublishError("A marca da versão aprovada não corresponde à postagem.", "failed", {
            code: "marketing_revisao_desatualizada",
          });
        }
        const effective = resolveEffectiveTargetPayload(draft, target);
        const media: PublishMediaInput[] = [];
        for (const m of effective.mediaItems) {
          const medirStory = m.type === "image" && effective.contentType === "story" && formatoDeFotosDoDestino(target);
          const resolved = medirStory
            ? await resolveMediaForDelivery(db, d.organization_id, m, access.brandId, { medirStory: true })
            : await resolveMediaForDelivery(db, d.organization_id, m, access.brandId);
          media.push({
            type: resolved.type,
            url: resolved.url,
            altText: resolved.altText,
            coverUrl: resolved.coverUrl,
            mimeType: resolved.mimeType,
            assetId: resolved.assetId,
            sizeBytes: resolved.sizeBytes,
            width: resolved.width,
            height: resolved.height,
          });
        }

        // Resolver os arquivos pode demorar. Confira de novo as permissões após
        // essa etapa e a reserva exata antes de entregar o conteúdo ao provedor.
        if (media.length) {
          const current = await revalidateDeliveryAccessBeforeDispatch(db, d, "publish", target);
          if (current.brandId !== access.brandId) {
            throw new PublishError("A marca da postagem mudou durante a preparação da mídia.", "failed", {
              code: "marketing_revisao_desatualizada",
            });
          }
          access = current;
        }
        await conferirReserva(db, d);
        const dispatchStartMs = Date.now();
        dispatched = true;
        const result = await dispatchDelivery(access.key, d, draft, media, access.options);
        const dispatchDurationMs = Date.now() - dispatchStartMs;
        const finishIso = new Date().toISOString();

        if (result.status === "published") {
          deliveryUpdate = {
            status: "published",
            remote_id: result.remote_id,
            permalink: result.permalink,
            error: null,
            error_code: null,
            submitted_at: d.submitted_at ?? finishIso,
            confirmed_at: finishIso,
            last_checked_at: finishIso,
            updated_at: finishIso,
          };

          receipt = deliveryUpdate;
          await markDestinationPublishVerified(db, {
            connectionId: d.connection_id,
            remoteDestinationId: d.destination_id,
            verifiedAtIso: finishIso,
          });
        } else if (result.status === "submitted") {
          deliveryUpdate = {
            status: "submitted",
            remote_id: result.remote_id,
            permalink: result.permalink,
            error: null,
            error_code: null,
            submitted_at: d.submitted_at ?? finishIso,
            last_checked_at: finishIso,
            next_attempt_at: new Date(Date.now() + 30_000).toISOString(),
            updated_at: finishIso,
          };
        } else if (result.status === "awaiting_reconciliation" || result.status === "unknown") {
          deliveryUpdate = {
            status: "awaiting_reconciliation",
            remote_id: result.remote_id ?? d.remote_id,
            permalink: result.permalink ?? d.permalink,
            error: result.error,
            error_code: result.error_code ?? "missing_remote_id",
            submitted_at: d.submitted_at ?? finishIso,
            last_checked_at: finishIso,
            next_attempt_at: new Date(Date.now() + 45_000).toISOString(),
            updated_at: finishIso,
          };
        } else {
          failedCount += 1;
          deliveryUpdate = {
            status: "failed",
            remote_id: result.remote_id ?? d.remote_id,
            permalink: result.permalink ?? d.permalink,
            error: result.error ?? "O provedor recusou a publicação.",
            error_code: result.error_code ?? "provider_rejected",
            submitted_at: d.submitted_at ?? finishIso,
            confirmed_at: finishIso,
            last_checked_at: finishIso,
            updated_at: finishIso,
          };
        }

        receipt = deliveryUpdate;
        await recordDeliveryAttempt(db, {
          organizationId: d.organization_id,
          deliveryId: d.id,
          attemptNo,
          phase: "dispatch",
          outcome:
            result.status === "published"
              ? "published"
              : result.status === "submitted"
                ? "submitted"
                : result.status === "failed"
                  ? "permanent_error"
                  : "ambiguous_timeout",
          httpStatus: result.http_status ?? 200,
          remoteId: result.remote_id,
          errorCode: result.error_code ?? null,
          errorMessage: result.error,
          durationMs: dispatchDurationMs,
        });

        await recordSocialProviderOperationCost(db, {
          organizationId: d.organization_id,
          provider: d.provider,
          operation: "publish_post",
          postId: d.post_id,
          deliveryId: d.id,
        });
      }
    } catch (e) {
      const errNowIso = new Date().toISOString();
      const durationMs = Date.now() - itemStartMs;

      if (receipt) {
        // Uma falha auxiliar de métricas não anula o recibo já recebido.
        deliveryUpdate = receipt;
      } else if (e instanceof PublishError && e.code === "rate_limited") {
        const delayMs = computeRateLimitBackoffMs(e.retryAfterSeconds, attemptNo);
        const returnStatus = d.remote_id ? "submitted" : shouldReconcileFirst ? "awaiting_reconciliation" : "queued";
        deliveryUpdate = {
          status: returnStatus,
          remote_id: d.remote_id,
          permalink: d.permalink,
          error: e.message,
          error_code: "rate_limited",
          last_checked_at: errNowIso,
          next_attempt_at: new Date(Date.now() + delayMs).toISOString(),
          updated_at: errNowIso,
        };

        await recordDeliveryAttempt(db, {
          organizationId: d.organization_id,
          deliveryId: d.id,
          attemptNo,
          phase: shouldReconcileFirst ? "reconcile" : "dispatch",
          outcome: "retryable_error",
          httpStatus: e.httpStatus ?? 429,
          remoteId: d.remote_id,
          errorCode: "rate_limited",
          errorMessage: e.message,
          durationMs,
        });
      } else if (e instanceof PublishError && e.code === "auth_invalid") {
        failedCount += 1;
        await markConnectionAuthInvalid(db, {
          connectionId: d.connection_id,
          remoteDestinationId: d.destination_id,
          reason: e.message,
        });

        deliveryUpdate = {
          status: shouldReconcileFirst ? "unknown" : "failed",
          remote_id: d.remote_id,
          permalink: d.permalink,
          error: e.message,
          error_code: "marketing_conexao_invalida",
          ...(shouldReconcileFirst ? {} : { confirmed_at: errNowIso }),
          last_checked_at: errNowIso,
          updated_at: errNowIso,
        };

        await recordDeliveryAttempt(db, {
          organizationId: d.organization_id,
          deliveryId: d.id,
          attemptNo,
          phase: shouldReconcileFirst ? "reconcile" : "dispatch",
          outcome: "permanent_error",
          httpStatus: e.httpStatus ?? 401,
          remoteId: d.remote_id,
          errorCode: "marketing_conexao_invalida",
          errorMessage: e.message,
          durationMs,
        });
      } else if (e instanceof PublishError && e.code === "confirmation_timeout_24h") {
        failedCount += 1;
        deliveryUpdate = {
          status: "unknown",
          remote_id: d.remote_id,
          permalink: d.permalink,
          error: e.message,
          error_code: "confirmation_timeout_24h",
          last_checked_at: errNowIso,
          updated_at: errNowIso,
        };

        await recordDeliveryAttempt(db, {
          organizationId: d.organization_id,
          deliveryId: d.id,
          attemptNo,
          phase: "reconcile",
          outcome: "ambiguous_timeout",
          remoteId: d.remote_id,
          errorCode: "confirmation_timeout_24h",
          errorMessage: e.message,
          durationMs,
        });
      } else if (
        e instanceof PublishError &&
        (e.outcome === "unknown" || e.outcome === "awaiting_reconciliation")
      ) {
        deliveryUpdate = {
          status: "awaiting_reconciliation",
          remote_id: d.remote_id,
          permalink: d.permalink,
          error: e.message,
          error_code: e.code,
          submitted_at: d.submitted_at ?? errNowIso,
          last_checked_at: errNowIso,
          next_attempt_at: new Date(Date.now() + 45_000).toISOString(),
          updated_at: errNowIso,
        };

        await recordDeliveryAttempt(db, {
          organizationId: d.organization_id,
          deliveryId: d.id,
          attemptNo,
          phase: shouldReconcileFirst ? "reconcile" : "dispatch",
          outcome: "ambiguous_timeout",
          httpStatus: e.httpStatus,
          remoteId: d.remote_id,
          errorCode: e.code,
          errorMessage: e.message,
          durationMs,
        });
      } else if (e instanceof PublishError && e.outcome === "retryable") {
        const delayMs = computeRateLimitBackoffMs(e.retryAfterSeconds, attemptNo);
        deliveryUpdate = {
          status: d.remote_id ? "submitted" : shouldReconcileFirst ? "awaiting_reconciliation" : "queued",
          remote_id: d.remote_id,
          permalink: d.permalink,
          error: e.message,
          error_code: e.code,
          last_checked_at: errNowIso,
          next_attempt_at: new Date(Date.now() + delayMs).toISOString(),
          updated_at: errNowIso,
        };

        await recordDeliveryAttempt(db, {
          organizationId: d.organization_id,
          deliveryId: d.id,
          attemptNo,
          phase: shouldReconcileFirst ? "reconcile" : "dispatch",
          outcome: "retryable_error",
          httpStatus: e.httpStatus,
          remoteId: d.remote_id,
          errorCode: e.code,
          errorMessage: e.message,
          durationMs,
        });
      } else {
        failedCount += 1;
        const uncertain = shouldReconcileFirst || (dispatched && !(e instanceof PublishError || e instanceof MediaInspectionError));
        const errCode =
          e instanceof PublishError
            ? e.code
            : e instanceof MediaInspectionError
              ? e.code
              : "validation_failed";
        const errMessage =
          e instanceof PublishError || e instanceof MediaInspectionError
            ? e.message
            : "Não foi possível validar a conexão e a versão aprovada.";

        deliveryUpdate = {
          status: uncertain ? "unknown" : "failed",
          remote_id: d.remote_id,
          permalink: d.permalink,
          error: errMessage,
          error_code: errCode,
          ...(uncertain ? {} : { confirmed_at: errNowIso }),
          last_checked_at: errNowIso,
          updated_at: errNowIso,
        };

        await recordDeliveryAttempt(db, {
          organizationId: d.organization_id,
          deliveryId: d.id,
          attemptNo,
          phase: shouldReconcileFirst ? "reconcile" : "dispatch",
          outcome: uncertain ? "ambiguous_timeout" : "permanent_error",
          httpStatus: e instanceof PublishError ? e.httpStatus : null,
          remoteId: d.remote_id,
          errorCode: errCode,
          errorMessage: errMessage,
          durationMs,
        });
      }
    }

    try {
      if (!d.updated_at) throw new Error("Versão da reserva ausente.");
      // Um link antigo também precisa passar pela mesma regra antes da gravação final.
      if (redeComPermalinkRestrito(d.platform)) {
        deliveryUpdate.permalink = linkDaPublicacao(d.platform, deliveryUpdate.permalink) ??
          linkDaPublicacao(d.platform, d.permalink);
      }
      const { data: saved, error: saveError } = await db
        .from("marketing_deliveries")
        .update(deliveryUpdate as never)
        .eq("organization_id", d.organization_id)
        .eq("id", d.id)
        .eq("revision", d.revision)
        .eq("status", "sending")
        .eq("updated_at", d.updated_at)
        .select("id");

      if (saveError || saved?.length !== 1 || saved[0]?.id !== d.id) {
        throw new Error("O resultado não pôde ser persistido. A publicação exige reconciliação.");
      }
    } catch (erro) {
      // A resposta pode se perder depois da gravação. Pare de chamar o canal,
      // mas reconfira no banco os posts já tocados, inclusive o da entrega em dúvida.
      falhaDeGravacao = erro instanceof Error
        ? erro
        : new Error("O resultado não pôde ser persistido. A publicação exige reconciliação.");
      break;
    }
  }

  // Uma divergência não pode deixar sem resumo os outros posts já processados.
  let falhaDeResumo: Error | undefined;
  for (const p of touched.values()) {
    try {
      await consolidarResultadoDoLote(db, p);
    } catch (error) {
      falhaDeResumo ??= error instanceof Error ? error : new Error("Não foi possível consolidar o resultado.");
    }
  }
  if (falhaDeGravacao) throw falhaDeGravacao;
  if (falhaDeResumo) throw falhaDeResumo;

  let metricsSynced = 0;
  let metricsMaintenanceError: string | null = null;
  let accountMetricsSynced = 0;
  let accountMetricsMaintenanceError: string | null = null;
  let reportsGenerated = 0;
  let driveFilesSynced = 0;
  let driveSyncFailed = false;
  if (!options?.skipMaintenance) {
    try {
      metricsSynced = await syncRecentMarketingMetrics(db);
    } catch (error) {
      metricsMaintenanceError = classifyMetricsSyncError(error);
    }
    try {
      accountMetricsSynced = await syncDailyMarketingAccountMetrics(db);
    } catch (error) {
      accountMetricsMaintenanceError = classifyMetricsSyncError(error);
    }
    reportsGenerated = await runDueMarketingReportSchedules(db);
    try {
      driveFilesSynced = await syncDueMarketingDriveSources(db);
    } catch {
      driveSyncFailed = true;
    }
  }

  const recoveredCount = stale?.length ?? 0;
  await updateWorkerHeartbeat(db, {
    last_started_at: startedAtIso,
    last_completed_at: new Date().toISOString(),
    last_status: metricsMaintenanceError || accountMetricsMaintenanceError || driveSyncFailed ||
      (failedCount > 0 && claimed.length === failedCount) ? "degraded" : "ok",
    processed_count: claimed.length,
    failed_count: failedCount,
    details: {
      recovered: recoveredCount,
      metrics_synced: metricsSynced,
      metrics_maintenance_error: metricsMaintenanceError,
      account_metrics_synced: accountMetricsSynced,
      account_metrics_maintenance_error: accountMetricsMaintenanceError,
      reports_generated: reportsGenerated,
      drive_files_synced: driveFilesSynced,
      drive_sync_failed: driveSyncFailed,
    },
  });

  return {
    processed: claimed.length,
    recovered: recoveredCount,
    failed: failedCount,
    metricsSynced,
    reportsGenerated,
  };
}
