-- Executado na mesma sessão após o rollback.
do $limpeza$
declare
  empresas constant uuid[] := array['92440000-0000-4000-8000-000000000001','92440000-0000-4000-8000-000000000002']::uuid[];
begin
  if current_user <> 'postgres' or to_regclass('pg_temp.estado_9244') is not null
     or exists (select from public.organizations where id=any(empresas))
     or exists (select from auth.users where id in ('92440000-0000-4000-8000-000000000011','92440000-0000-4000-8000-000000000012'))
     or exists (select from auth.mfa_factors where id='92440000-0000-4000-8000-000000000013')
     or exists (select from public.contacts where organization_id=any(empresas))
     or exists (select from public.channel_sessions where organization_id=any(empresas))
     or exists (select from public.conversations where organization_id=any(empresas))
     or exists (select from public.marketing_social_interactions where organization_id=any(empresas))
     or exists (select from public.api_audit_log where organization_id=any(empresas)) then
    raise exception 'Reversão incompleta dos dados sintéticos';
  end if;
end;
$limpeza$;
select '9244_limpo';
