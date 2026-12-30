-- A resposta da segunda chamada precisa preservar o recibo original.
set local role authenticated;
set local "request.jwt.claims" = '{"role":"authenticated","sub":"92440000-0000-4000-8000-000000000011","aal":"aal2"}';
do $retomada$
declare
  esperado jsonb := current_setting('prova9244.primeiro_recibo')::jsonb || '{"already_anonymized":true}'::jsonb;
begin
  if public.fn_lgpd_anonymize_contact('92440000-0000-4000-8000-000000000001',
                                     '92440000-0000-4000-8000-000000000021') is distinct from esperado then
    raise exception 'A segunda execução mudou o recibo';
  end if;
end;
$retomada$;
reset role;
set local "request.jwt.claims" = '';

create temporary table depois_9244 on commit drop as select * from pg_temp.estado_9244;
do $conferencia$
declare
  antes pg_temp.antes_9244%rowtype;
  depois pg_temp.depois_9244%rowtype;
  tardias constant text[] := array['92440000-0000-4000-8000-000000000042','92440000-0000-4000-8000-000000000043'];
begin
  select * into strict antes from pg_temp.antes_9244;
  select * into strict depois from pg_temp.depois_9244;
  if antes.contatos is distinct from depois.contatos
     or antes.auditoria is distinct from depois.auditoria
     or (antes.interacoes - tardias) is distinct from (depois.interacoes - tardias) then
    raise exception 'A retomada reescreveu contato, log original ou interação fora do escopo';
  end if;
  if (select count(*) from public.marketing_social_interactions i
         where i.id=any(tardias::uuid[]) and i.organization_id='92440000-0000-4000-8000-000000000001'
           and i.external_interaction_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
           and i.contact_id is null and i.conversation_id is null
           and i.author_name='[anonimizado]' and i.author_handle is null and i.author_external_id is null
           and i.body='' and i.rating is null and i.resolution_status='archived'
           and i.assignee_user_id is null and i.tags='{}'::text[] and i.internal_notes='[]'::jsonb
           and i.reply_window_expires_at is null and i.last_replied_at is null and i.last_reply_text is null
           and i.reply_context='{}'::jsonb and i.reply_receipt is null
           and i.reply_dispatch_key is null and i.reply_dispatch_status is null and i.updated_at=now()) <> 2 then
    raise exception 'Faltou limpar o vínculo direto ou o vínculo pela conversa';
  end if;
end;
$conferencia$;

-- Terceira chamada sem resíduo. A comparação inclui ctid para detectar reescritas.
set local role authenticated;
set local "request.jwt.claims" = '{"role":"authenticated","sub":"92440000-0000-4000-8000-000000000011","aal":"aal2"}';
do $repeticao$
declare
  esperado jsonb := current_setting('prova9244.primeiro_recibo')::jsonb || '{"already_anonymized":true}'::jsonb;
begin
  if public.fn_lgpd_anonymize_contact('92440000-0000-4000-8000-000000000001',
                                     '92440000-0000-4000-8000-000000000021') is distinct from esperado then
    raise exception 'A terceira execução mudou o recibo';
  end if;
end;
$repeticao$;
reset role;
set local "request.jwt.claims" = '';

do $estavel$
begin
  if (select to_jsonb(s) from pg_temp.estado_9244 s)
      is distinct from (select to_jsonb(s) from pg_temp.depois_9244 s) then
    raise exception 'A repetição sem resíduo alterou o estado';
  end if;
end;
$estavel$;
select '9244_retomada_ok';
