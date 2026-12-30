-- manifest: Reagenda ou cancela só a revisão e o horário conferidos, com todas as entregas ainda na fila.
-- A confirmação de cancelamento pode incluir a gravação atômica de um rascunho.
-- Não altera linhas existentes, não cria fila e não inicia nenhum processador.
do $instala_agendamento$
begin
create or replace function public.fn_marketing_agendamento_condicional(
  p_org uuid, p_actor uuid, p_id uuid, p_command text, p_revision integer,
  p_expected_status text, p_scheduled_for timestamptz, p_updated_at timestamptz, p_payload jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
set timezone = 'UTC'
as $agendamento$
declare
  original public.marketing_posts;
  recibo jsonb;
  rascunho jsonb;
  novo_horario timestamptz;
  fuso text;
  horario_local text;
  n integer;
  esperados integer;
  conflito constant text := 'O agendamento mudou em outra sessão. Atualize a fila antes de continuar.';
begin
  if p_command is null or p_command not in ('cancel', 'cancel_and_save', 'reschedule')
     or p_expected_status is distinct from 'scheduled'
     or p_revision is null or p_revision < 1
     or not coalesce(isfinite(p_scheduled_for),false)
     or not coalesce(isfinite(p_updated_at),false)
     or jsonb_typeof(p_payload) is distinct from 'object' then
    raise exception 'Comando editorial inválido.' using errcode = '22023';
  end if;

  -- O serviço ainda valida suporte, empresa ativa, grants, marca e conteúdo antes da chamada.
  -- Bloqueia também revogação ou suspensão concorrente enquanto a transação é concluída.
  perform 1 from public.organizations o
    join public.user_organizations u on u.organization_id = o.id
   where o.id = p_org and o.status = 'active'
     and u.user_id = p_actor and u.revoked_at is null and u.role in ('manager','admin')
   for share of o,u nowait;
  if not found then
    raise exception 'É necessário um gestor ativo da empresa para alterar o agendamento.' using errcode = '42501';
  end if;

  -- O consumidor de 9237 toma a entrega antes do post. NOWAIT evita que
  -- uma operação espere a outra em ordem inversa, inclusive em múltiplas contas.
  select * into original from public.marketing_posts p
    where p.organization_id = p_org and p.id = p_id for update nowait;
  if not found or original.status is distinct from p_expected_status or original.entry_kind <> 'post'
     or original.revision <> p_revision or original.approved_revision is distinct from p_revision
     or original.scheduled_for is distinct from p_scheduled_for
     or original.updated_at is distinct from p_updated_at
     or jsonb_typeof(original.targets) is distinct from 'array' then
    raise exception '%', conflito;
  end if;
  -- A FK das entregas referencia a versão. A trava da versão também impede
  -- inserir outro destino enquanto se verifica o conjunto completo.
  perform 1 from public.marketing_versions v
   where v.organization_id = p_org and v.post_id = p_id and v.revision = p_revision
   for update nowait;
  if not found then raise exception '%', conflito; end if;
  perform 1 from public.marketing_deliveries d
   where d.organization_id = p_org and d.post_id = p_id and d.revision = p_revision
   order by d.id for update nowait;
  get diagnostics n = row_count;
  esperados := jsonb_array_length(original.targets);

  -- A restrição UNIQUE de (post_id,revision,connection_id,destination_id)
  -- garante ao máximo uma linha por alvo. Verificar nos dois sentidos cobre
  -- alvos repetidos, recibos de outra conta e registros parciais.
  if esperados not between 1 and 25 or n <> esperados or exists (
    select 1 from public.marketing_deliveries d
     where d.organization_id = p_org and d.post_id = p_id and d.revision = p_revision
       and (d.status <> 'queued' or d.scheduled_for is distinct from p_scheduled_for
         or d.remote_id is not null or d.submitted_at is not null or d.confirmed_at is not null
         or (select count(*) from jsonb_array_elements(original.targets) t
              where (t->>'connection_id')::uuid = d.connection_id
                and t->>'destination_id' = d.destination_id
                and t->>'platform' = d.platform and t->>'provider' = d.provider
                and nullif(t->>'canonical_identity_key','') is not distinct from d.canonical_identity_key) <> 1)
  ) then
    raise exception '%', conflito;
  end if;

  if p_command = 'reschedule' then
    -- Só os três campos de data. Publicação imediata tem contrato próprio.
    fuso := p_payload->>'scheduled_timezone';
    horario_local := p_payload->>'scheduled_local_at';
    if p_payload - array['scheduled_for','scheduled_timezone','scheduled_local_at'] <> '{}'::jsonb
       or coalesce(p_payload->>'scheduled_for','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
       or coalesce(horario_local,'') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2})?$'
       or not exists (select 1 from pg_catalog.pg_timezone_names where name = fuso) then
      raise exception 'Data ou fuso inválido.' using errcode = '22023';
    end if;
    novo_horario := (p_payload->>'scheduled_for')::timestamptz;
    if novo_horario <= clock_timestamp()
       or (novo_horario at time zone fuso) is distinct from horario_local::timestamp
       or to_char(novo_horario at time zone fuso,
                  case when length(horario_local)=16 then 'YYYY-MM-DD"T"HH24:MI' else 'YYYY-MM-DD"T"HH24:MI:SS' end)
          is distinct from horario_local then
      raise exception 'O horário local e o instante futuro precisam coincidir.' using errcode = '22023';
    end if;
    recibo := public.fn_marketing_command(p_org,p_actor,p_id,'reschedule',p_revision,p_payload);
    if not coalesce(recibo @> jsonb_build_object('status','scheduled','revision',p_revision,
        'approved_revision',p_revision,'scheduled_timezone',fuso,'scheduled_local_at',horario_local),false)
       or (recibo->>'scheduled_for')::timestamptz is distinct from novo_horario
       or (select count(*) from public.marketing_deliveries d
            where d.organization_id=p_org and d.post_id=p_id and d.revision=p_revision
              and d.status='queued' and d.scheduled_for=novo_horario
              and d.next_attempt_at=novo_horario and d.scheduled_by=p_actor) <> esperados then
      raise exception '%', conflito;
    end if;
  else
    if p_payload->'confirm_cancel' is distinct from 'true'::jsonb
       or (p_command='cancel' and p_payload - 'confirm_cancel' <> '{}'::jsonb)
       or p_payload - array['confirm_cancel','draft'] <> '{}'::jsonb then
      raise exception 'Confirme o cancelamento da programação.' using errcode = '22023';
    end if;
    if p_command='cancel_and_save' then
      -- Contrato de saída de prepareValidatedPayloadForWrite. Não aceite um
      -- rascunho parcial, mudanças de autoridade, nem a redução da aprovação.
      rascunho := p_payload->'draft';
      if jsonb_typeof(rascunho) is distinct from 'object'
         or rascunho - array['entry_kind','brand_id','campaign_id','assignee_user_id','due_at',
              'title','content','media_items','targets','target_overrides','crosspost_policy',
              'tags','approval_required','scheduled_timezone','scheduled_local_at'] <> '{}'::jsonb
         or coalesce(rascunho->>'entry_kind','') not in ('post','idea','demand')
         or jsonb_typeof(rascunho->'title') is distinct from 'string'
         or length(btrim(rascunho->>'title')) not between 1 and 180
         or jsonb_typeof(rascunho->'content') is distinct from 'string'
         or jsonb_typeof(rascunho->'media_items') is distinct from 'array'
         or jsonb_typeof(rascunho->'targets') is distinct from 'array'
         or jsonb_typeof(rascunho->'tags') is distinct from 'array'
         or jsonb_typeof(rascunho->'target_overrides') is distinct from 'object'
         or coalesce(rascunho->>'crosspost_policy','') not in ('explicit_only','meta_native_ig_to_fb')
         or coalesce(rascunho->>'scheduled_timezone','') = ''
         or jsonb_typeof(rascunho->'approval_required') is distinct from 'boolean'
         or (original.approval_required and rascunho->'approval_required' <> 'true'::jsonb) then
        raise exception 'Rascunho inválido ou incompleto.' using errcode = '22023';
      end if;
      if length(rascunho->>'content') > 10000 or jsonb_array_length(rascunho->'media_items') > 20
         or jsonb_array_length(rascunho->'targets') > 25 or jsonb_array_length(rascunho->'tags') > 20
         or (rascunho->>'entry_kind'='post' and btrim(rascunho->>'content') = ''
             and jsonb_array_length(rascunho->'media_items')=0) then
        raise exception 'Rascunho inválido ou incompleto.' using errcode = '22023';
      end if;
    end if;
    recibo := public.fn_marketing_command(p_org,p_actor,p_id,'cancel',p_revision,'{}'::jsonb);
    if not coalesce(recibo @> jsonb_build_object('id',p_id,'organization_id',p_org,
          'status','cancelled','revision',p_revision),false)
       or (select count(*) from public.marketing_deliveries d
            where d.organization_id=p_org and d.post_id=p_id and d.revision=p_revision
              and d.status='cancelled' and d.scheduled_for=p_scheduled_for) <> esperados then
      raise exception '%', conflito;
    end if;
    if p_command='cancel_and_save' then
      -- Qualquer falha da segunda etapa desfaz também a primeira. Nenhum
      -- EXCEPTION local captura erro de FK, de validação ou de histórico.
      recibo := public.fn_marketing_command(p_org,p_actor,p_id,'save',p_revision,rascunho);
      if not coalesce(recibo @> jsonb_build_object('status','draft','revision',p_revision+1,
            'approved_revision',null,'scheduled_for',null),false)
         or not exists(select 1 from public.marketing_versions v
             where v.organization_id=p_org and v.post_id=p_id and v.revision=p_revision+1
               and v.created_by=p_actor) then
        raise exception '%', conflito;
      end if;
    end if;
  end if;
  if not coalesce(recibo @> jsonb_build_object('id',p_id,'organization_id',p_org),false) then
    raise exception '%', conflito;
  end if;
  return recibo;
end
$agendamento$;
revoke all on function public.fn_marketing_agendamento_condicional(
  uuid,uuid,uuid,text,integer,text,timestamptz,timestamptz,jsonb
) from public, anon, authenticated;
grant execute on function public.fn_marketing_agendamento_condicional(
  uuid,uuid,uuid,text,integer,text,timestamptz,timestamptz,jsonb
) to service_role;
end
$instala_agendamento$;
