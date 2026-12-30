-- manifest: Cadastros novos da eLiving.Play. Sem carga, disparo ou vínculo automático de empresa.
-- Requer 9247. A configuração nasce vazia. Somente o operador do banco pode registrar a conexão.
set local lock_timeout='3s';
create table public.play_registration_binding (
 singleton boolean primary key default true check(singleton),
 organization_id uuid not null references public.organizations(id),
 connection_id uuid not null unique,
 valid_from timestamptz not null,
 enabled boolean not null default false,
 withdraw_only boolean not null default false
);
alter table public.play_registration_binding enable row level security;
revoke all on public.play_registration_binding from public,anon,authenticated,service_role;
grant select on public.play_registration_binding to service_role;

-- Somente contatos efetivamente criados pela integração. Uma coincidência de e-mail
-- nunca autoriza exclusão, alteração ou inclusão de contato preexistente na revisão.
create table public.play_registration_origins (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 connection_id uuid not null,
 student_hash bytea not null,
 contact_id uuid not null references public.contacts(id) on delete cascade,
 withdrawn_at timestamptz,
 reviewed_at timestamptz,
 case_id uuid,
 primary key(organization_id,connection_id,student_hash),
 unique(organization_id,contact_id),
 check((reviewed_at is null and case_id is null) or
       (reviewed_at is not null and withdrawn_at is not null and reviewed_at>=withdrawn_at and case_id is not null))
);
alter table public.play_registration_origins enable row level security;
revoke all on public.play_registration_origins from public,anon,authenticated,service_role;
grant select,insert(organization_id,connection_id,student_hash,contact_id),update(withdrawn_at)
 on public.play_registration_origins to service_role;

create function public.fn_play_registration_receive(p_org uuid,p_connection uuid,p_event jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 b public.play_registration_binding%rowtype;
 s jsonb := p_event->'student';
 a jsonb := s->'registrationConsent';
 granted boolean := (p_event->>'eventType')='student.created';
 happened timestamptz := (p_event->>'occurredAt')::timestamptz;
 registered timestamptz := (s->>'registeredAt')::timestamptz;
 v_id uuid;
 v_event text := p_event->>'eventId';
 v_key bytea := sha256(convert_to(p_event->>'idempotencyKey','UTF8'));
 v_fact bytea := sha256(convert_to((p_event-'eventId')::text,'UTF8'));
 subject bytea := sha256(convert_to(p_connection::text || ':' || (s->>'id'),'UTF8'));
begin
 select x.* into b from public.play_registration_binding x join public.organizations o
   on o.id=x.organization_id and o.slug='eliving' and o.status='active'
   where x.organization_id=p_org and x.connection_id=p_connection and x.enabled;
 if not found or (b.withdraw_only and granted) or registered is null or registered<b.valid_from
    or happened is null or happened<registered or happened>now()+interval '5 minutes'
    or (granted and happened>registered+interval '15 minutes')
    or (p_event->>'eventType') is null or (p_event->>'eventType') not in ('student.created','student.updated')
    or (p_event->>'schemaVersion') is distinct from '1.0'
    or (p_event->'source') is distinct from '{"companyId":"eliving-cursos","environment":"production","platform":"eliving-play","platformVersion":"access-signup-v1"}'::jsonb
    or (s->'emailVerified') is distinct from 'true'::jsonb or (s->'isMinor') is distinct from 'false'::jsonb
    or (s->'communicationConsent') is distinct from '{"version":0,"emailOptIn":false,"whatsappOptIn":false,"consentedAt":null,"email":null,"whatsapp":null}'::jsonb
    or (a->>'source') is distinct from 'play-otp-adult-v1' or (a->>'purpose') is distinct from 'cadastro_opcional_crm'
    or (a->>'changedAt') is distinct from (p_event->>'occurredAt') or (a->>'proofId')::uuid is null
    or (a->'granted') is distinct from to_jsonb(granted)
    or (s->>'profileVersion')::int is distinct from (case when granted then 1 else 2 end)
    or (s->>'id')::uuid is null or p_event->>'idempotencyKey' is distinct from
      ('eliving-play:'||(p_event->>'eventType')||':'||(s->>'id')||':'||(s->>'profileVersion'))
    or (granted and (nullif(trim(s->>'email'),'') is null or nullif(trim(s->>'name'),'') is null))
    or (not granted and (s->>'email' is not null or s->>'name' is not null))
    or coalesce(p_event->>'course',p_event->>'module',p_event->>'lesson',p_event->>'progress',p_event->>'certificate',p_event->>'inactivity') is not null
 then raise exception 'play_registration_scope'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||encode(subject,'hex'),0));
 insert into public.play_inbox(organization_id,connection_id,event_id,key_hash,fact_hash,student_hash,event_type,occurred_at,payload)
 values(p_org,p_connection,v_event,v_key,v_fact,subject,p_event->>'eventType',happened,p_event)
 on conflict do nothing returning id into v_id;
 if v_id is null then
   select id into v_id from public.play_inbox where organization_id=p_org and connection_id=p_connection
     and key_hash=v_key and fact_hash=v_fact and event_id=v_event;
   if v_id is null then return jsonb_build_object('result','conflict'); end if;
   return jsonb_build_object('result','duplicate','receipt_id',v_id);
 end if;
 -- A retirada prevalece inclusive se chegar antes da adesão ou durante uma retentativa.
 if not granted then
   update public.play_registration_origins set withdrawn_at=now()
   where organization_id=p_org and connection_id=p_connection and student_hash=subject and withdrawn_at is null;
   update public.play_students set status='erased',contact_id=null,channel_consent='{}',profile_version=2
   where organization_id=p_org and connection_id=p_connection and student_hash=subject;
   update public.play_inbox set payload=null,state='erased'
   where organization_id=p_org and connection_id=p_connection and student_hash=subject and id<>v_id;
 elsif exists(select from public.play_inbox where organization_id=p_org and connection_id=p_connection
       and student_hash=subject and event_type='student.updated') then
   update public.play_inbox set payload=null,state='erased' where id=v_id;
 end if;
 insert into public.event_log(organization_id,event_type,entity_kind,entity_id,next_attempt_at)
 values(p_org,'play.received','play_inbox',v_id,now());
 return jsonb_build_object('result','accepted','receipt_id',v_id);
end $$;

create function public.fn_play_registration_apply(p_org uuid,p_connection uuid,p_receipt uuid)
returns text language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 r public.play_inbox%rowtype;
 c public.contacts%rowtype;
 subject bytea;
 addr text;
 outcome text := 'applied';
begin
 if not exists (select from public.play_registration_binding b join public.organizations o on o.id=b.organization_id
     where o.slug='eliving' and o.status='active' and b.enabled and b.organization_id=p_org and b.connection_id=p_connection)
 then raise exception 'play_registration_scope'; end if;
 select student_hash into subject from public.play_inbox where organization_id=p_org and connection_id=p_connection and id=p_receipt;
 if not found then return 'missing'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||encode(subject,'hex'),0));
 select * into r from public.play_inbox where organization_id=p_org and connection_id=p_connection and id=p_receipt for update;
 if r.state<>'pending' then return r.state; end if;
 if r.event_type='student.updated' then
   outcome:='erased';
 elsif r.event_type='student.created' and r.payload#>>'{student,registrationConsent,granted}'='true'
       and r.payload#>>'{source,companyId}'='eliving-cursos'
       and not exists(select from public.play_registration_binding where withdraw_only) then
   addr:=lower(trim(r.payload#>>'{student,email}'));
   perform pg_advisory_xact_lock(hashtextextended(p_org::text||addr,1));
   select * into c from public.contacts where organization_id=p_org and email_normalized=addr
     order by (is_merged_into is null) desc limit 1 for update;
   if c.id is null then
     insert into public.contacts(organization_id,name,email,source,consent)
     values(p_org,r.payload#>>'{student,name}',addr,'eliving-play',
       jsonb_build_object('marketing',jsonb_build_object('declined_at',now(),'source','eliving-play:bloqueio-preventivo')))
     on conflict do nothing returning * into c;
     if found then
       insert into public.play_registration_origins(organization_id,connection_id,student_hash,contact_id)
       values(p_org,p_connection,subject,c.id);
     end if;
   end if;
   if c.id is null or c.is_anonymized or c.is_merged_into is not null or c.is_blocked
     or coalesce((to_jsonb(c)->>'is_personal')::boolean,false)
     or exists(select from public.play_students where organization_id=p_org and contact_id=c.id)
     or exists(select from public.contacts where organization_id=p_org and email_normalized=addr and id<>c.id and is_merged_into is null)
   then outcome:='review'; end if;
   insert into public.play_students(organization_id,connection_id,student_hash,contact_id,status,profile_version)
   values(p_org,p_connection,subject,case when outcome='applied' then c.id end,
     case when outcome='applied' then 'linked' else 'review' end,1);
 else
   outcome:='review';
 end if;
 -- A prova permanece sem nome, endereço, histórico ou identificador da conta da escola.
 update public.play_inbox set state=outcome,payload=jsonb_build_object('registrationConsent',r.payload#>'{student,registrationConsent}')
   where organization_id=p_org and connection_id=p_connection and id=p_receipt;
 return outcome;
end $$;

create function public.fn_play_registration_summary(p_org uuid,p_connection uuid)
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 with receipts as (select id,event_type,state,received_at from public.play_inbox
                    where organization_id=p_org and connection_id=p_connection),
 reviews as (select p.contact_id,p.withdrawn_at from public.play_registration_origins p
    join public.contacts c on c.id=p.contact_id and c.organization_id=p.organization_id
    where p.organization_id=p_org and p.connection_id=p_connection and p.withdrawn_at is not null
      and p.reviewed_at is null and not c.is_anonymized)
 select jsonb_build_object(
   'privacy_open',(select count(*) from reviews),
   'privacy_cases',(select coalesce(jsonb_agg(x),'[]'::jsonb) from
        (select * from reviews order by withdrawn_at limit 12) x),
   'students',(select count(*) from public.play_students where organization_id=p_org and connection_id=p_connection and status='linked'),
   'active',0,'inactive',0,'started',0,'completed',0,'certificates',0,'progress',0,'email',0,'whatsapp',0,
   'received',(select count(*) from receipts),
   'applied',(select count(*) from receipts where state='applied'),
   'waiting',(select count(*) from receipts where state in ('pending','waiting')),
   'review',(select count(*) from receipts where state='review'),
   'erased',(select count(*) from receipts where state='erased'),
   'recent',(select coalesce(jsonb_agg(x),'[]'::jsonb) from (select * from receipts order by received_at desc limit 12) x))
 where exists(select from public.play_registration_binding b join public.organizations o on o.id=b.organization_id
   where o.slug='eliving' and o.status='active' and b.enabled and b.organization_id=p_org and b.connection_id=p_connection);
$$;

revoke execute on function public.fn_play_registration_receive(uuid,uuid,jsonb),
 public.fn_play_registration_apply(uuid,uuid,uuid), public.fn_play_registration_summary(uuid,uuid)
 from public,anon,authenticated;
grant execute on function public.fn_play_registration_receive(uuid,uuid,jsonb),
 public.fn_play_registration_apply(uuid,uuid,uuid), public.fn_play_registration_summary(uuid,uuid) to service_role;
notify pgrst,'reload schema';
