import type { SupabaseClient } from "@supabase/supabase-js";

/** Persist only controlled codes; provider messages can contain credentials or personal data. */
export function classifyMetricsSyncError(error: unknown): string {
  const e = error as { httpStatus?: number; status?: number; code?: string } | null;
  const status = e?.httpStatus ?? e?.status;
  if (status === 401) return "authentication_required";
  if (status === 403 || status === 402) return "analytics_access_required";
  if (status === 429) return "rate_limited";
  if (e?.code === "metrics_unsupported") return "metrics_unsupported";
  if (e?.code === "metrics_invalid_response") return "metrics_invalid_response";
  return "metrics_sync_failed";
}

export const METRICS_ERROR_LABELS = {
  authentication_required: "Reconecte a conta para coletar métricas.",
  analytics_access_required: "Confira as permissões e o acesso a Analytics no provedor.",
  rate_limited: "O provedor limitou as consultas. Uma nova tentativa será feita depois.",
  metrics_unsupported: "Este conector ainda não coleta métricas desta rede.",
  metrics_invalid_response: "O provedor não retornou métricas válidas para esta conta.",
  metrics_sync_failed: "A coleta falhou. Os últimos dados confirmados foram preservados.",
} satisfies Record<string, string>;

export function metricsSyncErrorLabel(code: string): string {
  if (Object.hasOwn(METRICS_ERROR_LABELS, code)) {
    return METRICS_ERROR_LABELS[code as keyof typeof METRICS_ERROR_LABELS];
  }
  return METRICS_ERROR_LABELS.metrics_sync_failed;
}

export interface MetricsSyncDiagnostic {
  id: string;
  scope: "account" | "delivery";
  code: string;
  label: string;
  attemptedAt: string | null;
}

export async function loadMetricsSyncDiagnostics(
  db: SupabaseClient,
  organizationIds: string[],
  brandId?: string | null,
): Promise<MetricsSyncDiagnostic[]> {
  if (!organizationIds.length) return [];
  const tables = ["marketing_deliveries", "marketing_destination_grants"] as const;
  const results = await Promise.all(tables.map(async (table, index) => {
    let query = db.from(table)
      .select(index === 0
        ? "id,metrics_sync_error,metrics_sync_attempted_at,org:organization_id(display_name),version:marketing_versions!inner(source:marketing_posts!inner(title,brand_id))"
        : "id,metrics_sync_error,metrics_sync_attempted_at,org:organization_id(display_name),source:destination_uuid(display_name)")
      .in("organization_id", organizationIds)
      .not("metrics_sync_error", "is", null)
      .order("metrics_sync_attempted_at", { ascending: false })
      .limit(20);
    if (brandId) query = query.eq(index === 0 ? "version.source.brand_id" : "brand_id", brandId);
    const { data, error } = await query;
    if (error) throw error;
    type Row = { id: string; metrics_sync_error: string; metrics_sync_attempted_at: string | null;
      org?: { display_name?: string } | null; version?: { source?: { title?: string } | null } | null; source?: { display_name?: string; title?: string } | null };
    return ((data ?? []) as unknown as Row[]).map((row): MetricsSyncDiagnostic => ({
      id: row.id,
      scope: index === 0 ? "delivery" : "account",
      code: row.metrics_sync_error,
      label: [row.org?.display_name, row.version?.source?.title ?? row.source?.title ?? row.source?.display_name].filter(Boolean).join(" · ") || row.id.slice(0, 8),
      attemptedAt: row.metrics_sync_attempted_at,
    }));
  }));
  return results.flat();
}
