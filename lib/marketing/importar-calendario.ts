import type { createAdminClient } from "@/lib/supabase/admin";
import type { ParsedIcsEvent } from "./ics";

type Contexto = {
  organizationId: string;
  userId: string;
  brandId?: string | null;
  campaignId?: string | null;
};

/** Uma única gravação para o arquivo. Só confirma se o banco devolveu todos os identificadores. */
export async function importarEventosCalendario(
  db: ReturnType<typeof createAdminClient>,
  eventos: ParsedIcsEvent[],
  ctx: Contexto,
) {
  const uids = new Set(eventos.map((evento) => evento.external_uid));
  if (uids.size === 0 || uids.size !== eventos.length) return null;
  const agora = new Date().toISOString();
  const linhas = eventos.map((ev) => ({
    organization_id: ctx.organizationId,
    ...(ctx.brandId != null && { brand_id: ctx.brandId }),
    ...(ctx.campaignId != null && { campaign_id: ctx.campaignId }),
    title: ev.title,
    description: ev.description,
    event_kind: ev.event_kind,
    starts_on: ev.starts_on,
    ends_on: ev.ends_on,
    recurrence_rule: ev.recurrence_rule,
    external_uid: ev.external_uid,
    created_by: ctx.userId,
    updated_at: agora,
  }));
  const { data, error } = await db.from("marketing_calendar_events")
    .upsert(linhas, { onConflict: "organization_id,external_uid" })
    .select("id, external_uid, title, starts_on, recurrence_rule");
  if (error || !data || data.length !== eventos.length) return null;
  for (const evento of data) {
    if (!evento.id || !evento.external_uid || !uids.delete(evento.external_uid)) return null;
  }
  return data;
}
