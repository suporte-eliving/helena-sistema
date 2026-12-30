-- Todos os vetos precisam ocorrer antes de qualquer escrita, inclusive na retomada.
set local role authenticated;
do $recusas$
declare
  caso record;
begin
  for caso in
    select * from (values
      (null,'aal2','1','21','42501','contact_anonymize_forbidden'),
      ('12','aal2','1','21','42501','contact_anonymize_forbidden'),
      ('11','aal1','1','21','42501','contact_anonymize_mfa_required'),
      ('11','aal2','2','23','42501','contact_anonymize_forbidden'),
      ('11','aal2','1','23','P0002','contact_not_found')
    ) as t(ator,aal,empresa,contato,codigo,motivo)
  loop
    perform set_config('request.jwt.claims',
      jsonb_strip_nulls(jsonb_build_object('role','authenticated','aal',caso.aal,
        'sub','92440000-0000-4000-8000-0000000000'||caso.ator))::text,true);
    begin
      perform public.fn_lgpd_anonymize_contact(
        ('92440000-0000-4000-8000-00000000000'||caso.empresa)::uuid,
        ('92440000-0000-4000-8000-0000000000'||caso.contato)::uuid);
      raise exception 'Chamada indevida aceita, esperava %', caso.motivo;
    exception when insufficient_privilege or no_data_found then
      if sqlstate is distinct from caso.codigo or sqlerrm is distinct from caso.motivo then
        raise;
      end if;
    end;
  end loop;
end;
$recusas$;
reset role;
set local "request.jwt.claims" = '';

do $sem_escrita$
begin
  if (select to_jsonb(s) from pg_temp.estado_9244 s)
      is distinct from (select to_jsonb(s) from pg_temp.antes_9244 s) then
    raise exception 'Uma recusa alterou uma interação, um contato ou a auditoria';
  end if;
end;
$sem_escrita$;
select '9244_recusas_ok';
