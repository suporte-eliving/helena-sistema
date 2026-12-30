-- manifest: Permite importar e atualizar o mesmo evento iCalendar por empresa sem criar duplicatas.
-- 9240. O PostgREST usa ON CONFLICT (organization_id, external_uid) sem predicado.
-- Um índice parcial não atende a este comando. O índice completo admite várias datas
-- manuais com UID nulo. Nenhum histórico de eventos ou privilégio é alterado.
create unique index if not exists marketing_calendar_events_org_uid_upsert
  on public.marketing_calendar_events (organization_id, external_uid);

notify pgrst, 'reload schema';
