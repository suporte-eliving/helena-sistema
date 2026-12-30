-- Apenas no banco efêmero da suíte. O chamador abre uma transação e a desfaz no fim.
set local lock_timeout = '5s';
set local statement_timeout = '20s';
set local client_min_messages = warning;
do $ambiente$
declare
  botao constant text := 'public.fn_lgpd_anonymize_contact(uuid,uuid)';
  cascata constant text := 'public.fn_lgpd_cascade_redact_contact(uuid,uuid,uuid)';
begin
  if current_user <> 'postgres' or session_user <> 'postgres' or current_database() <> 'postgres'
     or (select count(*) from test_db.aplicacoes_do_baseline) not in (1,2) then
    raise exception 'Use o banco efêmero preparado pelo teste de invariantes';
  end if;
  if not exists (select from pg_roles where rolname='authenticated' and not rolbypassrls and not rolsuper and not rolcanlogin)
     or not has_function_privilege('authenticated',botao,'execute')
     or has_function_privilege('anon',botao,'execute')
     or has_function_privilege('service_role',botao,'execute')
     or has_function_privilege('authenticated',cascata,'execute')
     or has_function_privilege('anon',cascata,'execute')
     or not has_function_privilege('service_role',cascata,'execute')
     or not exists (select 1 from pg_proc where oid=botao::regprocedure and prosecdef
                    and proconfig @> array['search_path=public'])
     or exists (select 1 from pg_proc p,
           lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           where p.oid in (botao::regprocedure,cascata::regprocedure)
             and a.grantee=0 and a.privilege_type='EXECUTE') then
    raise exception 'As permissões da anonimização divergiram';
  end if;
end;
$ambiente$;

insert into public.organizations (id,slug,legal_name,display_name) values
  ('92440000-0000-4000-8000-000000000001','teste-9244-a','Empresa teste A','Empresa A'),
  ('92440000-0000-4000-8000-000000000002','teste-9244-b','Empresa teste B','Empresa B');
insert into auth.users (id,email) values
  ('92440000-0000-4000-8000-000000000011','admin-9244@teste.invalid'),
  ('92440000-0000-4000-8000-000000000012','leitor-9244@teste.invalid');
insert into public.user_organizations (organization_id,user_id,role,accepted_at) values
  ('92440000-0000-4000-8000-000000000001','92440000-0000-4000-8000-000000000011','admin',now()),
  ('92440000-0000-4000-8000-000000000001','92440000-0000-4000-8000-000000000012','viewer',now());
insert into auth.mfa_factors (id,user_id,status,factor_type)
  values ('92440000-0000-4000-8000-000000000013','92440000-0000-4000-8000-000000000011','verified','totp');
insert into public.contacts (id,organization_id,name,display_name) values
  ('92440000-0000-4000-8000-000000000021','92440000-0000-4000-8000-000000000001','Alvo','Alvo'),
  ('92440000-0000-4000-8000-000000000022','92440000-0000-4000-8000-000000000001','Vizinho','Vizinho'),
  ('92440000-0000-4000-8000-000000000023','92440000-0000-4000-8000-000000000002','Outro','Outro');
insert into public.channel_sessions (id,organization_id,provider,waha_session_name,webhook_secret_encrypted)
  values ('92440000-0000-4000-8000-000000000031','92440000-0000-4000-8000-000000000001',
          'waha','teste-9244',decode('00','hex'));
insert into public.conversations (id,organization_id,contact_id,channel_session_id)
  values ('92440000-0000-4000-8000-000000000032','92440000-0000-4000-8000-000000000001',
          '92440000-0000-4000-8000-000000000021','92440000-0000-4000-8000-000000000031');

set local role service_role;
insert into public.marketing_social_interactions
  (id,organization_id,contact_id,provider,network,interaction_kind,external_interaction_id,author_name,body)
  values ('92440000-0000-4000-8000-000000000041','92440000-0000-4000-8000-000000000001',
          '92440000-0000-4000-8000-000000000021','sintetico','instagram','comment',
          'anterior-9244','Autoria fictícia','Texto anterior');
reset role;

set local role authenticated;
set local "request.jwt.claims" = '{"role":"authenticated","sub":"92440000-0000-4000-8000-000000000011","aal":"aal2"}';
do $primeira$
declare
  r jsonb;
begin
  if public.fn_session_mfa_proven() is not true or
     public.fn_user_role_in_org('92440000-0000-4000-8000-000000000001') is distinct from 'admin' then
    raise exception 'Sessão de controle sem administrador e segundo fator';
  end if;
  r := public.fn_lgpd_anonymize_contact('92440000-0000-4000-8000-000000000001','92440000-0000-4000-8000-000000000021');
  if r->'already_anonymized' is distinct from 'false'::jsonb or r->>'anonymized_at' is null then
    raise exception 'A primeira execução não confirmou a data';
  end if;
  perform set_config('prova9244.primeiro_recibo',r::text,true);
end;
$primeira$;
reset role;
set local "request.jwt.claims" = '';

-- As duas primeiras são resíduos. As outras cinco devem sobreviver sem alteração.
-- 47 e 48 pertencem à empresa B e apontam para chaves de A que as FKs simples admitem.
set local role service_role;
insert into public.marketing_social_interactions
  (id,organization_id,contact_id,conversation_id,provider,network,interaction_kind,
   external_interaction_id,author_name,author_handle,author_external_id,body,
   tags,internal_notes,last_reply_text,reply_context,reply_receipt,reply_dispatch_key,reply_dispatch_status,
   rating,resolution_status,assignee_user_id,reply_window_expires_at,last_replied_at,updated_at)
select ('92440000-0000-4000-8000-0000000000'||s.n)::uuid,
       ('92440000-0000-4000-8000-00000000000'||s.empresa)::uuid,
       ('92440000-0000-4000-8000-0000000000'||s.contato)::uuid,
       ('92440000-0000-4000-8000-0000000000'||s.conversa)::uuid,
       'sintetico','instagram','comment','evento-'||s.n,'Autoria fictícia','perfil','autor',
       'Texto de controle',array['controle'],'["nota"]'::jsonb,'resposta','{"tipo":"teste"}'::jsonb,
       '{"teste":true}'::jsonb,'envio-'||s.n,'sent',
       4,'in_progress','92440000-0000-4000-8000-000000000011'::uuid,now()+interval '1 hour',now(),now()-interval '1 day'
  from (values ('42','1','21',null),('43','1',null,'32'),('44','1','22','32'),
               ('45','2','23',null),('46','1',null,null),('47','2','21',null),
               ('48','2',null,'32')) as s(n,empresa,contato,conversa);
reset role;

-- Conferir como postgres evita confundir remoção com invisibilidade por RLS.
create temporary view estado_9244 as
  select (select jsonb_object_agg(i.id::text,to_jsonb(i) || jsonb_build_object('prova_ctid',i.ctid::text))
            from public.marketing_social_interactions i
           where i.organization_id in ('92440000-0000-4000-8000-000000000001','92440000-0000-4000-8000-000000000002')) as interacoes,
         (select jsonb_object_agg(c.id::text,jsonb_build_array(c.ctid::text,to_jsonb(c)))
            from public.contacts c
           where c.organization_id in ('92440000-0000-4000-8000-000000000001','92440000-0000-4000-8000-000000000002')) as contatos,
         (select jsonb_agg(to_jsonb(a)) from public.api_audit_log a
           where a.organization_id in ('92440000-0000-4000-8000-000000000001','92440000-0000-4000-8000-000000000002')
             and a.action='lgpd.redact_executed') as auditoria;
create temporary table antes_9244 on commit drop as select * from pg_temp.estado_9244;
do $precondicao$
declare s pg_temp.antes_9244%rowtype;
begin
  select * into strict s from pg_temp.antes_9244;
  if (select count(*) from jsonb_object_keys(s.interacoes)) <> 8
     or (select count(*) from jsonb_object_keys(s.contatos)) <> 3
     or s.interacoes->'92440000-0000-4000-8000-000000000041'->>'author_name' is distinct from '[anonimizado]'
     or s.interacoes->'92440000-0000-4000-8000-000000000042'->>'contact_id' is distinct from '92440000-0000-4000-8000-000000000021'
     or s.interacoes->'92440000-0000-4000-8000-000000000043'->>'conversation_id' is distinct from '92440000-0000-4000-8000-000000000032'
     or (select count(*) from public.marketing_social_interactions
           where id in ('92440000-0000-4000-8000-000000000042','92440000-0000-4000-8000-000000000043')
             and rating=4 and assignee_user_id is not null and reply_window_expires_at is not null
             and last_replied_at is not null and resolution_status='in_progress') <> 2
     or (select count(*) from public.marketing_social_interactions
           where organization_id='92440000-0000-4000-8000-000000000002'
             and (contact_id='92440000-0000-4000-8000-000000000021'
               or conversation_id='92440000-0000-4000-8000-000000000032')) <> 2
     or jsonb_array_length(s.auditoria) is distinct from 1
     or s.auditoria->0->>'resource_id' is distinct from '92440000-0000-4000-8000-000000000021'
     or s.auditoria->0->>'organization_id' is distinct from '92440000-0000-4000-8000-000000000001'
     or s.auditoria->0->>'resource_type' is distinct from 'contact'
     or s.auditoria->0->'bypassed_rls' is distinct from 'true'::jsonb
     or s.auditoria->0->'metadata'->'cascaded_to'->>'marketing_social_interactions' is distinct from '1'
     or not exists (select 1 from public.contacts where id='92440000-0000-4000-8000-000000000021'
         and is_anonymized and anonymized_at=(current_setting('prova9244.primeiro_recibo')::jsonb->>'anonymized_at')::timestamptz)
    then raise exception 'Massa, anonimização inicial ou auditoria divergente';
  end if;
end;
$precondicao$;
