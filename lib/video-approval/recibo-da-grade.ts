import type { VideoPublishMode } from "./types";

// O PostgREST pode normalizar o fuso do timestamptz ao devolver a linha.
// Uma resposta sem erro e sem a linha atualizada não é recibo de aprovação.
export function confereAprovacao(
  row: {
    id: string;
    organization_id: string;
    status: string;
    publish_mode: string;
    scheduled_for: string | null;
  } | null | undefined,
  orgId: string,
  videoId: string,
  mode: VideoPublishMode,
  scheduledFor: string,
) {
  return row?.id === videoId &&
    row.organization_id === orgId &&
    row.publish_mode === mode &&
    row.status === (mode === "immediate" ? "approved" : "scheduled") &&
    typeof row.scheduled_for === "string" &&
    Date.parse(row.scheduled_for) === Date.parse(scheduledFor);
}
