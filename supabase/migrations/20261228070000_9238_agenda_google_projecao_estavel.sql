-- manifest: Completa a visão de reconciliação da agenda sem remover vínculos, expor titulares anonimizados ou liberar acesso pelo navegador.
-- 9238. Acrescenta os campos que faltam na projeção da agenda.
-- Preserva OID, nomes e posições existentes. Colunas futuras não entram por acidente.
-- Em instalação nova, posicionar depois da 9237 e antes da VARREDURA anon.
do $agenda_google_9238$
declare
  permitidas constant text[] := array[
    'cancellation_reason', 'cancelled_at', 'confirmation_next_at',
    'contact_id', 'conversation_id', 'created_at',
    'created_by_agent_id', 'created_by_kind', 'created_by_user_id',
    'description', 'ends_at', 'event_type_id',
    'google_base_projection', 'google_calendar_id', 'google_claim_epoch',
    'google_claim_token', 'google_claim_until', 'google_conflict',
    'google_connection_id', 'google_etag', 'google_event_id',
    'google_ical_uid', 'google_local_revision', 'google_next_attempt_at',
    'google_pending_write', 'google_sequence', 'google_sync_error',
    'google_synced_at', 'google_synced_local_revision', 'guest_email',
    'id', 'location_details', 'location_kind',
    'meeting_attempts', 'meeting_delivery', 'meeting_delivery_job_id',
    'meeting_last_error', 'meeting_next_attempt_at', 'meeting_ready_at',
    'meeting_received_at', 'meeting_request_id', 'meeting_requested_at',
    'meeting_state', 'meeting_url', 'needs_google_push',
    'notes', 'organization_id', 'outcome_message_id',
    'outcome_recorded_at', 'outcome_source_kind', 'outcome_user_id',
    'owner_user_id', 'participant_key', 'participant_name',
    'reminder_sent_at', 'reminder_sent_offsets_minutes', 'rescheduled_from_id',
    'revision', 'revision_started_at', 'service_block',
    'service_booking_mode', 'service_capacity_limit', 'service_capacity_rule',
    'service_confirmed_at', 'service_confirmed_by_user_id', 'service_destination_calendar_id',
    'service_occurrence_id', 'service_operation_key', 'service_operation_request',
    'service_publication_mode', 'service_requires_confirmation', 'service_rule_revision',
    'source', 'starts_at', 'starts_at_marked_at',
    'status', 'time_zone', 'title',
    'updated_at'
  ]::text[];
  origem constant regclass := 'public.calendar_appointments'::regclass;
  alvo constant regclass := 'public.calendar_google_reconcilable_appointments'::regclass;
  colunas text;
  papel text;
begin
  if not exists (select 1 from pg_catalog.pg_class where oid=alvo and relkind='v')
     or (select count(*) from pg_catalog.pg_attribute
         where attrelid=origem and attnum>0 and not attisdropped and attname::text=any(permitidas)) <> cardinality(permitidas)
     or exists (select 1 from pg_catalog.pg_attribute
         where attrelid=alvo and attnum>0 and not attisdropped and not (attname::text=any(permitidas))) then
    raise exception '9238: definição de agenda incompatível. Rever estrutura antes de atualizar.';
  end if;
  select string_agg(format('a.%I',a.attname), ', ' order by v.attnum nulls last,a.attnum)
    into colunas from pg_catalog.pg_attribute a
    left join pg_catalog.pg_attribute v on v.attrelid=alvo and v.attnum>0 and not v.attisdropped and v.attname=a.attname
   where a.attrelid=origem and a.attnum>0 and not a.attisdropped and a.attname::text=any(permitidas);
  execute format(
    'create or replace view public.calendar_google_reconcilable_appointments with (security_invoker=true) as
     select %s from public.calendar_appointments a where not exists (
       select 1 from public.contacts c where c.organization_id=a.organization_id and c.id=a.contact_id and c.is_anonymized
     )', colunas);
  revoke all on public.calendar_google_reconcilable_appointments from public,anon,authenticated,service_role;
  grant select on public.calendar_google_reconcilable_appointments to service_role;
  if alvo::oid <> 'public.calendar_google_reconcilable_appointments'::regclass::oid
     or not exists (select 1 from pg_catalog.pg_class where oid=alvo and 'security_invoker=true'=any(reloptions))
     or (select count(*) from pg_catalog.pg_attribute where attrelid=alvo and attnum>0 and not attisdropped)<>cardinality(permitidas)
     or not has_table_privilege('service_role',alvo,'SELECT')
     or has_table_privilege('service_role',alvo,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then
    raise exception '9238: falha ao comprovar a projeção ou o acesso de serviço.';
  end if;
  foreach papel in array array['anon','authenticated'] loop
    if has_table_privilege(papel,alvo,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
       or has_any_column_privilege(papel,alvo,'SELECT,INSERT,UPDATE,REFERENCES') then
      raise exception '9238: privilégio inesperado em agenda para %.', papel;
    end if;
  end loop;
end
$agenda_google_9238$;

notify pgrst, 'reload schema';
