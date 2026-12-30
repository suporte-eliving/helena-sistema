import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { STATUS_OPERANTE } from "@/lib/organizacao/operante";
import { classifyMetricsSyncError } from "./metrics-diagnostics";
import { resolveZernioApiV1BaseUrl } from "./providers";
import { resolveMarketingDestination } from "./store";

const DAY_MS = 86_400_000;
const FOLLOWER_HISTORY_DAYS = 90;
const MAX_GRANTS_PER_TICK = 4;

type Grant = {
  id: string;
  organization_id: string;
  connection_id: string;
  remote_destination_id: string;
};

const responseSchema = z.object({ stats: z.record(z.string(), z.unknown()) });
const pointSchema = z.object({
  date: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
  followers: z.number().int().nonnegative(),
});

function invalidFollowerResponse() {
  return Object.assign(new Error("Invalid Zernio follower statistics response."), {
    code: "metrics_invalid_response",
  });
}

// https://docs.zernio.com/analytics/get-follower-stats
export function parseZernioFollowerStats(
  raw: unknown,
  accountId: string,
  fromDate: string,
  toDate: string,
) {
  const parsed = responseSchema.safeParse(raw);
  if (!parsed.success) throw invalidFollowerResponse();
  const series = parsed.data.stats[accountId];
  if (!Array.isArray(series)) throw invalidFollowerResponse();

  const byDate = new Map<string, number>();
  for (const item of series) {
    const point = pointSchema.safeParse(item);
    if (!point.success) throw invalidFollowerResponse();
    const date = point.data.date.slice(0, 10);
    if (date < fromDate || date > toDate) continue;
    const previous = byDate.get(date);
    if (previous !== undefined && previous !== point.data.followers) {
      throw invalidFollowerResponse();
    }
    byDate.set(date, point.data.followers);
  }

  return [...byDate.entries()].sort(([left], [right]) => left.localeCompare(right)).map(
    ([date, followers]) => {
      const yesterday = new Date(Date.parse(date) - DAY_MS).toISOString().slice(0, 10);
      const previous = byDate.get(yesterday);
      return { date, followers, delta: previous === undefined ? null : followers - previous };
    },
  );
}

async function fetchFollowerStats(key: string, accountId: string, fromDate: string, toDate: string) {
  // Zernio splits accountIds on commas. Never let a stored ID widen the request.
  if (!accountId.trim() || accountId.includes(",")) throw invalidFollowerResponse();
  const query = new URLSearchParams({ accountIds: accountId, fromDate, toDate, granularity: "daily" });
  const response = await fetch(`${resolveZernioApiV1BaseUrl()}/accounts/follower-stats?${query}`, {
    headers: { Authorization: `Bearer ${key}` },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw Object.assign(new Error("Zernio follower statistics unavailable."), {
      httpStatus: response.status,
    });
  }

  const body: unknown = await response.json().catch(() => { throw invalidFollowerResponse(); });
  return parseZernioFollowerStats(body, accountId, fromDate, toDate);
}

async function storeFollowerStats(
  db: SupabaseClient,
  grant: Grant & { brand_id: string | null },
  network: string,
  points: Awaited<ReturnType<typeof fetchFollowerStats>>,
  now: string,
): Promise<void> {
  if (points.length === 0) return;
  const { data, error } = await db.from("marketing_metric_snapshots")
    .select("id,snapshot_date,followers,followers_delta")
    .eq("organization_id", grant.organization_id)
    .eq("destination_grant_id", grant.id)
    .eq("scope_kind", "account_daily")
    .is("delivery_id", null)
    .in("snapshot_date", points.map((point) => point.date));
  if (error) throw error;
  const previous = new Map((data ?? []).map((row) => [row.snapshot_date, row]));

  const missing = [];
  for (const point of points) {
    const existing = previous.get(point.date);
    if (!existing) {
      missing.push({
        organization_id: grant.organization_id,
        destination_grant_id: grant.id,
        brand_id: grant.brand_id,
        provider: "zernio",
        network,
        scope_kind: "account_daily",
        snapshot_date: point.date,
        period_start: `${point.date}T00:00:00.000Z`,
        period_end: `${point.date}T23:59:59.999Z`,
        followers: point.followers,
        followers_delta: point.delta,
        collected_at: now,
      });
    } else {
      // A janela deslizante pode deixar de incluir a véspera de um dia já coletado.
      const delta = point.delta ?? (existing.followers === point.followers ? existing.followers_delta : null);
      if (existing.followers === point.followers && existing.followers_delta === delta) continue;
      const { error: updateError } = await db.from("marketing_metric_snapshots")
        .update({ followers: point.followers, followers_delta: delta, collected_at: now })
        .eq("organization_id", grant.organization_id)
        .eq("destination_grant_id", grant.id)
        .eq("scope_kind", "account_daily")
        .eq("id", existing.id);
      if (updateError) throw updateError;
    }
  }
  if (missing.length) {
    const { error: insertError } = await db.from("marketing_metric_snapshots").insert(missing);
    if (insertError) throw insertError;
  }
}

function updateGrantInOrganization(
  db: SupabaseClient,
  grant: Grant,
  values: { metrics_sync_attempted_at: string } | { metrics_sync_error: string | null },
) {
  return db.from("marketing_destination_grants")
    .update(values)
    .eq("organization_id", grant.organization_id)
    .eq("connection_id", grant.connection_id)
    .eq("remote_destination_id", grant.remote_destination_id)
    .eq("enabled", true)
    .eq("id", grant.id);
}

export async function syncDailyMarketingAccountMetrics(
  db: SupabaseClient,
  nowMs = Date.now(),
): Promise<number> {
  const now = new Date(nowMs).toISOString();
  const fromDate = new Date(nowMs - FOLLOWER_HISTORY_DAYS * DAY_MS).toISOString().slice(0, 10);
  const toDate = now.slice(0, 10);
  const cutoff = new Date(nowMs - DAY_MS).toISOString();
  const due = `metrics_sync_attempted_at.is.null,metrics_sync_attempted_at.lte.${cutoff}`;
  const { data, error } = await db.from("marketing_destination_grants")
    .select(`id,organization_id,connection_id,remote_destination_id,
      organizations:organization_id!inner(status),
      connection:connection_id!inner(provider,enabled,connection_state),
      destination:destination_uuid!inner(remote_status)`)
    .eq("organizations.status", STATUS_OPERANTE)
    .eq("connection.provider", "zernio")
    .eq("connection.enabled", true)
    .not("connection.connection_state", "in", "(invalid,disabled)")
    .eq("destination.remote_status", "ACTIVE")
    .eq("enabled", true)
    .or(due)
    .order("metrics_sync_attempted_at", { ascending: true, nullsFirst: true })
    .order("id", { ascending: true })
    .limit(MAX_GRANTS_PER_TICK);
  if (error) throw error;

  let synced = 0;
  for (const grant of (data ?? []) as Grant[]) {
    const { data: claimed, error: claimError } = await updateGrantInOrganization(db, grant, {
      metrics_sync_attempted_at: now,
    })
      .or(due)
      .select("id,brand_id")
      .maybeSingle();
    if (claimError) throw claimError;
    if (!claimed) continue;

    let syncError = null;
    try {
      const access = await resolveMarketingDestination(
        db, grant.organization_id, grant.connection_id, grant.remote_destination_id,
      );
      if (access.provider !== "zernio" || access.grantId !== grant.id ||
        access.destination.id !== grant.remote_destination_id) {
        throw invalidFollowerResponse();
      }
      const points = await fetchFollowerStats(access.key, access.destination.id, fromDate, toDate);
      await storeFollowerStats(db, { ...grant, brand_id: claimed.brand_id }, access.destination.platform, points, now);
      if (points.length) synced += 1;
    } catch (cause) {
      syncError = classifyMetricsSyncError(cause);
    }
    const { error: resultError } = await updateGrantInOrganization(db, grant, {
      metrics_sync_error: syncError,
    }).eq("metrics_sync_attempted_at", now);
    if (resultError) throw resultError;
  }
  return synced;
}
