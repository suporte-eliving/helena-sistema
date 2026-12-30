-- manifest: Jornada gratuita de cursos em homologação. Recibo atômico, isolamento e consentimento próprio do canal.
-- Os serviços recebem somente agregados na tela e identificadores opacos no event_log.
create table if not exists public.play_inbox (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 connection_id uuid not null,
 event_id text not null,
 key_hash bytea not null,
 fact_hash bytea not null,
 student_hash bytea not null,
 event_type text not null,
 occurred_at timestamptz not null,
 received_at timestamptz not null default now(),
 state text not null default 'pending' check (state in ('pending','waiting','applied','review','erased')),
 payload jsonb,
 unique (organization_id, connection_id, event_id),
 unique (organization_id, connection_id, key_hash)
);
create index if not exists play_inbox_student on public.play_inbox (organization_id,connection_id,student_hash,state);
create table if not exists public.play_students (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 connection_id uuid not null,
 student_hash bytea not null,
 contact_id uuid references public.contacts(id) on delete set null,
 status text not null default 'linked' check (status in ('linked','review','erased')),
 profile_version integer not null default 0,
 consent_version integer not null default 0,
 channel_consent jsonb not null default '{}',
 last_activity_at timestamptz,
 inactive_since timestamptz,
 unique (organization_id,connection_id,student_hash),
 unique (organization_id,id)
);
create index if not exists play_students_contact on public.play_students (organization_id,contact_id);
create table if not exists public.play_journeys (
 organization_id uuid not null references public.organizations(id) on delete cascade,
 student_id uuid not null,
 course_code text not null,
 curriculum_version integer not null,
 started_at timestamptz,
 completed_at timestamptz,
 progress_revision integer not null default 0,
 completed_lessons integer not null default 0,
 total_lessons integer not null,
 certificates jsonb not null default '{}',
 milestones jsonb not null default '{}',
 primary key (organization_id,student_id,course_code,curriculum_version),
 foreign key (organization_id,student_id) references public.play_students(organization_id,id) on delete cascade,
 check (completed_lessons between 0 and total_lessons and total_lessons > 0)
);
alter table public.play_inbox enable row level security;
alter table public.play_students enable row level security;
alter table public.play_journeys enable row level security;
revoke all on public.play_inbox,public.play_students,public.play_journeys from public,anon,authenticated,service_role;
grant select, insert, update, delete on public.play_inbox,public.play_students,public.play_journeys to service_role;

create or replace function public.fn_play_receive(p_org uuid,p_connection uuid,p_event jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 v_id uuid;
 v_event text := p_event->>'eventId';
 v_key bytea := sha256(convert_to(p_event->>'idempotencyKey','UTF8'));
 v_fact bytea := sha256(convert_to((p_event-'eventId')::text,'UTF8'));
 v_subject bytea := sha256(convert_to(p_connection::text || ':' || (p_event#>>'{student,id}'),'UTF8'));
begin
 if not exists (select 1 from public.organizations where id=p_org and slug='play-hml' and status='active')
    or (p_event#>>'{source,companyId}') is distinct from 'play-hml'
    or (p_event#>>'{source,environment}') is distinct from 'staging'
    or (p_event#>>'{source,platform}') is distinct from 'eliving-play'
    or (p_event#>'{student,emailVerified}') is distinct from 'true'::jsonb
    or (p_event#>'{student,isMinor}') is distinct from 'false'::jsonb
 then raise exception 'play_scope'; end if;

 insert into public.play_inbox(organization_id,connection_id,event_id,key_hash,fact_hash,student_hash,event_type,occurred_at,payload)
 values (p_org,p_connection,v_event,v_key,v_fact,v_subject,p_event->>'eventType',(p_event->>'occurredAt')::timestamptz,p_event)
 on conflict do nothing returning id into v_id;
 if v_id is null then
   select id into v_id from public.play_inbox where organization_id=p_org and connection_id=p_connection
     and key_hash=v_key and fact_hash=v_fact
     and not exists (select 1 from public.play_inbox where organization_id=p_org and connection_id=p_connection
                     and event_id=v_event and key_hash<>v_key);
   if v_id is null then return jsonb_build_object('result','conflict'); end if;
   return jsonb_build_object('result','duplicate','receipt_id',v_id);
 end if;
 insert into public.event_log (organization_id,event_type,entity_kind,entity_id,next_attempt_at)
 values (p_org,'play.received','play_inbox',v_id,now());
 return jsonb_build_object('result','accepted','receipt_id',v_id);
end $$;
revoke execute on function public.fn_play_receive(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.fn_play_receive(uuid,uuid,jsonb) to service_role;

-- Apenas a conexão configurada pode produzir o vínculo. E-mail é pista para o primeiro vínculo.
-- Versão de consentimentos independente da versão de progresso. Nenhum envio ou negócio.
create or replace function public.fn_play_apply(p_org uuid,p_connection uuid,p_receipt uuid)
returns text language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 r public.play_inbox%rowtype;
 s public.play_students%rowtype;
 c public.contacts%rowtype;
 subject bytea;
 profile boolean;
 info jsonb;
 v_email text;
 cc jsonb;
 v_rev integer;
 v_t timestamptz;
 v_course text;
 v_curr integer;
 v_progress jsonb;
 v_mark text;
 v_state text := 'applied';
begin
 if not exists (select 1 from public.organizations where id=p_org and slug='play-hml' and status='active')
 then raise exception 'play_scope'; end if;
 select student_hash into subject from public.play_inbox
   where organization_id=p_org and connection_id=p_connection and id=p_receipt;
 if not found then return 'missing'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||encode(subject,'hex'),0));
 select * into r from public.play_inbox where organization_id=p_org and connection_id=p_connection and id=p_receipt for update;
 if r.state not in ('pending','waiting') then return r.state; end if;
 info:=r.payload->'student';
 profile:=r.event_type in ('student.created','student.updated');
 cc:=info->'communicationConsent';
 v_rev:=(info->>'profileVersion')::integer;
 v_email:=lower(trim(info->>'email'));
 select * into s from public.play_students
   where organization_id=p_org and connection_id=p_connection and student_hash=subject for update;
 if s.id is null and not profile then
   update public.play_inbox set state='waiting' where organization_id=p_org and id=r.id;
   return 'waiting';
 end if;
 if s.id is null then
   if v_email is null then raise exception 'play_email'; end if;
   perform pg_advisory_xact_lock(hashtextextended(p_org::text||v_email,1));
   select * into c from public.contacts where organization_id=p_org and email_normalized=v_email
     order by (is_merged_into is null) desc limit 1 for update;
   if c.id is null and (coalesce((cc->>'emailOptIn')::boolean,false) or coalesce((cc->>'whatsappOptIn')::boolean,false)) then
     -- A permissão do curso nunca libera campanhas gerais da empresa.
     insert into public.contacts(organization_id,name,email,source,consent)
       values (p_org,info->>'name',v_email,'eliving-play',
          jsonb_build_object('marketing',jsonb_build_object('declined_at',now(),'source','eliving-play:bloqueio-preventivo')))
       on conflict do nothing returning * into c;
     if c.id is null then
       select * into c from public.contacts where organization_id=p_org and email_normalized=v_email and is_merged_into is null for update;
       if c.id is null then raise exception 'play_contact'; end if;
     end if;
   end if;
   insert into public.play_students(organization_id,connection_id,student_hash,contact_id,status)
   values (p_org,p_connection,subject,case when c.is_anonymized or c.is_merged_into is not null then null else c.id end,
      case when c.id is null or c.is_anonymized or c.is_merged_into is not null or c.is_blocked then 'review' else 'linked' end)
   returning * into s;
 end if;
 if s.status='erased' then
   update public.play_inbox set state='erased',payload=null where organization_id=p_org and id=r.id;
   return 'erased';
 end if;
 if s.status='review' or not exists(select 1 from public.contacts where organization_id=p_org and id=s.contact_id
   and not is_anonymized and not is_blocked and is_merged_into is null
   and (not profile or v_rev<s.profile_version or email_normalized=v_email)) then
    update public.play_students set status='review',channel_consent='{}' where organization_id=p_org and id=s.id;
    v_state:='review';
 else
   update public.play_students set profile_version=case when profile then greatest(profile_version,v_rev) else profile_version end,
     channel_consent=case when (cc->>'version')::int>consent_version then cc
         when (cc->>'version')::int=consent_version and consent_version>0 and cc<>channel_consent then '{}'::jsonb
         else channel_consent end,
     consent_version=greatest(consent_version,(cc->>'version')::int)
     where organization_id=p_org and id=s.id;
   if r.event_type='student.inactive' then
     v_t:=(r.payload#>>'{inactivity,lastActiveAt}')::timestamptz;
     update public.play_students set inactive_since=v_t where organization_id=p_org and id=s.id
       and (last_activity_at is null or last_activity_at<=v_t) and (inactive_since is null or inactive_since<v_t);
   elsif not profile then
     update public.play_students set last_activity_at=greatest(last_activity_at,r.occurred_at),
       inactive_since=case when r.occurred_at>inactive_since then null else inactive_since end
       where organization_id=p_org and id=s.id;
     v_course:=r.payload#>>'{course,code}';
     v_curr:=(r.payload#>>'{course,curriculumVersion}')::int;
     v_progress:=r.payload->'progress';
     insert into public.play_journeys(organization_id,student_id,course_code,curriculum_version,total_lessons)
       values(p_org,s.id,v_course,v_curr,(r.payload#>>'{course,requiredLessons}')::int) on conflict do nothing;
     v_mark:=case r.event_type when 'module.completed' then 'module:'||(r.payload#>>'{module,id}')
                                when 'lesson.completed' then 'lesson:'||(r.payload#>>'{lesson,id}') end;
     update public.play_journeys set
       started_at=case when r.event_type='course.started' then least(started_at,r.occurred_at) else started_at end,
       completed_at=case when r.event_type='course.completed' then least(completed_at,r.occurred_at) else completed_at end,
       completed_lessons=case when (v_progress->>'revision')::int>progress_revision then (v_progress->>'completedLessons')::int else completed_lessons end,
       progress_revision=greatest(progress_revision,(v_progress->>'revision')::int),
       milestones=case when v_mark is not null and not milestones?v_mark then milestones||jsonb_build_object(v_mark,r.occurred_at) else milestones end,
       certificates=case when r.event_type='certificate.issued' then certificates||jsonb_build_object(r.payload#>>'{certificate,id}',r.payload#>>'{certificate,issuedAt}') else certificates end
       where organization_id=p_org and student_id=s.id and course_code=v_course and curriculum_version=v_curr
         and total_lessons=(r.payload#>>'{course,requiredLessons}')::int;
     if not found then v_state:='review';end if;
   end if;
 end if;
 update public.play_inbox set state=v_state,payload=null where organization_id=p_org and id=r.id;
 if profile then
   -- Recebimento fora de ordem, sem depender de um novo envio da plataforma.
   with waiting as (
     update public.play_inbox set state='pending' where organization_id=p_org and connection_id=p_connection
       and student_hash=subject and state='waiting' returning id
   )
   insert into public.event_log(organization_id,event_type,entity_kind,entity_id,next_attempt_at)
   select p_org,'play.received','play_inbox',id,now() from waiting;
 end if;
 return v_state;
end $$;
revoke execute on function public.fn_play_apply(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.fn_play_apply(uuid,uuid,uuid) to service_role;

-- Remove a projeção no mesmo ato do apagamento e impede a recriação pelo mesmo aluno.
create or replace function public.fn_play_forget_contact()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 delete from public.play_journeys j using public.play_students s
   where s.organization_id=old.organization_id and s.contact_id=old.id
     and j.organization_id=s.organization_id and j.student_id=s.id;
 update public.play_inbox i set payload=null,state='erased' from public.play_students s
   where s.organization_id=old.organization_id and s.contact_id=old.id
     and i.organization_id=s.organization_id and i.connection_id=s.connection_id and i.student_hash=s.student_hash;
 update public.play_students set contact_id=null,channel_consent='{}',status='erased',inactive_since=null,last_activity_at=null
   where organization_id=old.organization_id and contact_id=old.id;
 return old;
end $$;
revoke execute on function public.fn_play_forget_contact() from public,anon,authenticated;
grant execute on function public.fn_play_forget_contact() to service_role;
drop trigger if exists play_forget on public.contacts;
create trigger play_forget after update of is_anonymized on public.contacts for each row
 when (new.is_anonymized and not old.is_anonymized) execute function public.fn_play_forget_contact();
drop trigger if exists play_forget_deleted on public.contacts;
create trigger play_forget_deleted before delete on public.contacts for each row execute function public.fn_play_forget_contact();

-- Elegibilidade para PRÉVIA somente. A decisão perde validade diante de
-- pendência, recusa, conta compartilhada ou atraso. Nunca dispara campanha.
create or replace function public.fn_play_preview_channel(p_org uuid,p_connection uuid,p_student uuid,
    p_channel text,p_expected_version int,p_synchronized boolean,p_verified_number boolean,p_official_channel boolean)
returns boolean language sql stable security invoker set search_path=public,pg_temp as $$
  select exists (
    select 1 from public.play_students s
     join public.contacts c on c.id=s.contact_id and c.organization_id=s.organization_id
     join public.organizations o on o.id=s.organization_id and o.slug='play-hml' and o.status='active'
     where s.organization_id=p_org and s.connection_id=p_connection and s.id=p_student and s.status='linked'
       and s.consent_version=p_expected_version and p_synchronized
       and not c.is_anonymized and not c.is_blocked and c.is_merged_into is null
       and coalesce((to_jsonb(c)->>'is_personal')::boolean,false)=false
       and nullif(c.consent#>>'{marketing,declined_at}','') is null
       and not exists (select 1 from public.play_students s2 where s2.organization_id=p_org
         and s2.contact_id=c.id and s2.id<>s.id)
       and not exists (select 1 from public.play_inbox i where i.organization_id=p_org
         and i.connection_id=p_connection and i.student_hash=s.student_hash and i.state in ('pending','waiting','review'))
       and p_channel in ('email','whatsapp')
       and s.channel_consent->p_channel->>'purpose' in ('acompanhamento_do_curso','reengagement')
       and s.channel_consent->p_channel->'granted'='true'::jsonb
       and nullif(s.channel_consent->p_channel->>'proofId','') is not null
       and (case p_channel when 'email' then c.email_normalized is not null
            when 'whatsapp' then p_verified_number and p_official_channel and c.phone_number~'^\+[1-9][0-9]{7,14}$'
            else false end)
  );
$$;
revoke execute on function public.fn_play_preview_channel(uuid,uuid,uuid,text,int,boolean,boolean,boolean) from public,anon,authenticated;
grant execute on function public.fn_play_preview_channel(uuid,uuid,uuid,text,int,boolean,boolean,boolean) to service_role;

-- Tela administrativa: sem endereço, telefone, identificador de aluno nem corpo recebido.
create or replace function public.fn_play_summary(p_org uuid,p_connection uuid)
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 with students as (
   select s.*, c.is_blocked or c.is_anonymized or c.is_merged_into is not null
       or (nullif(c.consent#>>'{marketing,declined_at}','') is not null
         and coalesce(c.consent#>>'{marketing,source}','') <> 'eliving-play:bloqueio-preventivo') as suppressed
   from public.play_students s join public.contacts c on c.organization_id=s.organization_id and c.id=s.contact_id
   where s.organization_id=p_org and s.connection_id=p_connection and s.status='linked'
 ), journeys as (
   select j.* from public.play_journeys j join students s on s.id=j.student_id and s.organization_id=j.organization_id
 ), receipts as (
   select * from public.play_inbox where organization_id=p_org and connection_id=p_connection
 )
 select jsonb_build_object(
   'students',(select count(*) from students),
   'active',(select count(*) from students where last_activity_at>now()-interval '7 days'),
   'inactive',(select count(*) from students where inactive_since is not null),
   'started',(select count(*) from journeys where started_at is not null),
   'completed',(select count(*) from journeys where completed_at is not null),
   'certificates',(select count(*) from journeys j cross join lateral jsonb_object_keys(j.certificates)),
   'progress',(select coalesce(round(avg(completed_lessons*100.0/total_lessons)),0) from journeys),
   'email',(select count(*) from students where not suppressed and channel_consent->'emailOptIn'='true'::jsonb),
   'whatsapp',(select count(*) from students where not suppressed and channel_consent->'whatsappOptIn'='true'::jsonb),
   'received',(select count(*) from receipts),
   'applied',(select count(*) from receipts where state='applied'),
   'waiting',(select count(*) from receipts where state in ('pending','waiting')),
   'review',(select count(*) from receipts where state='review'),
   'erased',(select count(*) from receipts where state='erased'),
   'recent',(select coalesce(jsonb_agg(x),'[]'::jsonb) from
       (select id,event_type,state,received_at from receipts order by received_at desc limit 12) x)
 )
 where exists (select 1 from public.organizations where id=p_org and slug='play-hml' and status='active');
$$;
revoke execute on function public.fn_play_summary(uuid,uuid) from public,anon,authenticated;
grant execute on function public.fn_play_summary(uuid,uuid) to service_role;
notify pgrst,'reload schema';
