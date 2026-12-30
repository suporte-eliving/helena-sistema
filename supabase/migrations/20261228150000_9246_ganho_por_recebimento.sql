-- manifest: Liga o ganho automático ao evento exato do recibo para não abrir comanda após a baixa.
-- BLOCO 1. No baseline, imediatamente antes da varredura final de funções.
-- Mantém a função de gatilho existente e as permissões da instalação.
do $instala_ganho_recebido$
begin
create or replace function public.fn_emit_event_on_lead_change() returns trigger
    language plpgsql
    set search_path to 'public', 'pg_temp'
    as $$
declare
  v_antes text;
  v_evento uuid;
begin
  if tg_op = 'INSERT' then
    return new;
  end if;

  -- O negócio se anuncia: `auth.uid()` segue preenchido aqui (o UPDATE veio da
  -- sessão de quem moveu o card), e sem este sinal a reserva do `emit_event`
  -- calaria o próprio gatilho. A chave é de transação e volta ao valor anterior
  -- antes do `return` — a janela é este corpo, não o resto da transação.
  v_antes := current_setting('deskcomm.desfecho_pelo_negocio', true);
  perform set_config('deskcomm.desfecho_pelo_negocio', 'on', true);

  if new.status is distinct from old.status then
    if new.status = 'won' then
      v_evento := public.fn_log_event(new.organization_id, 'lead.won',
        jsonb_build_object('lead_id', new.id, 'value_cents', new.value_cents));
      -- Devolver só à RPC ativa, na mesma transação, o UUID exato deste ganho.
      -- Nunca transportar cobrança, pagador ou origem no evento público.
      if current_user = 'service_role' and
         current_setting('helena.ganho_alvo', true) = new.organization_id::text || '/' || new.id::text then
        perform set_config('helena.ganho_evento', coalesce(v_evento::text, ''), true);
      end if;
    elsif new.status = 'lost' then
      perform public.fn_log_event(new.organization_id, 'lead.lost',
        jsonb_build_object('lead_id', new.id, 'lost_reason', new.lost_reason));
    elsif new.status = 'open' then
      perform public.fn_log_event(new.organization_id, 'lead.reopened',
        jsonb_build_object('lead_id', new.id));
    end if;
  end if;

  if new.owner_user_id is distinct from old.owner_user_id
     or new.owner_agent_id is distinct from old.owner_agent_id then
    perform public.fn_log_event(new.organization_id, 'lead.assigned',
      jsonb_build_object(
        'lead_id', new.id,
        'from_user_id', old.owner_user_id, 'to_user_id', new.owner_user_id,
        'from_agent_id', old.owner_agent_id, 'to_agent_id', new.owner_agent_id,
        'owner_kind', new.owner_kind));
  end if;

  perform set_config('deskcomm.desfecho_pelo_negocio', coalesce(v_antes, ''), true);
  return new;
end$$;

create or replace function public.fn_crm_ganho_por_recebimento(
  p_org uuid, p_endpoint uuid, p_receipt uuid, p_entry uuid,
  p_lead uuid, p_contact uuid, p_pipeline uuid, p_stage uuid,
  p_version timestamptz, p_amount bigint, p_currency text,
  p_position numeric, p_settings jsonb
) returns jsonb
language plpgsql security invoker set search_path = ''
as $recebimento$
declare
  v_ganho record;
  v_evento uuid;
  v_alvo_anterior text;
  v_evento_anterior text;
begin
  if current_user <> 'service_role' then
    raise exception using errcode = '42501', message = 'servico_obrigatorio';
  end if;
  if p_amount is null or p_amount <= 0 or p_position is null or
     jsonb_typeof(p_settings) is distinct from 'object' or
     p_settings->'comanda_no_ganho' = 'true'::jsonb then
    return null;
  end if;

  -- O recibo é o da reserva feita por este webhook, nunca um recibo histórico
  -- do mesmo cartão. A baixa já confirmada continua preservada se o CRM recusar.
  perform 1
    from public.payment_webhook_receipts r
    join public.payment_webhook_endpoints g on g.id = r.endpoint_id
      and g.organization_id = r.organization_id and g.gateway_provider = r.gateway_provider
    join public.organizations o on o.id = r.organization_id and o.status = 'active'
    join public.financial_accounts a on a.id = g.account_id and a.organization_id = r.organization_id
    join public.financial_entries e on e.id = p_entry and e.organization_id = r.organization_id
      and e.account_id = a.id and e.account_plan_id is not distinct from g.account_plan_id
   where r.organization_id = p_org and r.id = p_receipt and r.endpoint_id = p_endpoint
     and r.financial_entry_id is null and r.contact_id is null and r.lead_id is null
     and r.lead_won_event_id is null and not r.lead_won_pending and not r.welcome_sent
     and r.amount_cents = p_amount and r.currency = p_currency
     and g.is_active and (g.pipeline_id is null or g.pipeline_id = p_pipeline)
     and (g.won_stage_id is null or g.won_stage_id = p_stage)
     and a.is_active and a.currency = p_currency and e.currency = p_currency
     and e.amount_cents = p_amount and e.status = 'paid' and e.direction = 'in'
     and e.origin = 'manual' and e.sale_id is null and e.paid_at is not null
     for update of r, e for share of o, g, a;
  if not found then return null; end if;

  if exists (select 1 from public.payment_webhook_receipts r
             where r.organization_id = p_org and r.financial_entry_id = p_entry)
     or exists (select 1 from public.financial_entries e
                where e.organization_id = p_org and e.reverses_entry_id = p_entry)
  then return null; end if;

  -- A configuração inteira precisa ser aquela que validou campos e motivo.
  -- O bloqueio compartilhado dura até o commit, junto com a etapa e o contato.
  perform 1 from public.crm_pipelines p
    join public.crm_stages s on s.pipeline_id = p.id and s.organization_id = p.organization_id
    join public.contacts c on c.organization_id = p.organization_id and c.id = p_contact
   where p.organization_id = p_org and p.id = p_pipeline and not p.is_archived
     and p.settings = p_settings and s.id = p_stage and s.is_won and not s.is_lost and not s.is_archived
     and not c.is_blocked and not c.is_anonymized and c.blocked_at is null and c.is_merged_into is null
     for share of p, s, c;
  if not found then return null; end if;

  perform 1 from public.crm_leads l
   where l.id = p_lead and l.organization_id = p_org and l.updated_at = p_version
     and l.contact_id = p_contact and l.pipeline_id = p_pipeline and l.status = 'open'
     and l.currency = p_currency and (coalesce(l.value_cents, 0) = 0 or l.value_cents = p_amount)
     for update;
  if not found then return null; end if;
  if exists (select 1 from public.crm_lead_links l
             where l.organization_id = p_org and l.lead_id = p_lead
               and l.target_kind = 'order' and l.link_kind = 'comanda_no_ganho')
  then return null; end if;

  -- A identidade vem do retorno de fn_log_event, nunca de horário, texto ou valor.
  v_alvo_anterior := current_setting('helena.ganho_alvo', true);
  v_evento_anterior := current_setting('helena.ganho_evento', true);
  perform set_config('helena.ganho_alvo', p_org::text || '/' || p_lead::text, true);
  perform set_config('helena.ganho_evento', '', true);
  update public.crm_leads
     set stage_id = p_stage, position_in_stage = p_position, value_cents = p_amount,
         won_reason = 'Pagamento confirmado automaticamente', updated_at = now()
   where id = p_lead and organization_id = p_org and status = 'open' and updated_at = p_version
   returning id, status, stage_id, value_cents, currency into v_ganho;
  v_evento := nullif(current_setting('helena.ganho_evento', true), '')::uuid;
  perform set_config('helena.ganho_alvo', coalesce(v_alvo_anterior, ''), true);
  perform set_config('helena.ganho_evento', coalesce(v_evento_anterior, ''), true);
  if v_ganho.id is distinct from p_lead or v_ganho.status is distinct from 'won'
     or v_ganho.stage_id is distinct from p_stage or v_ganho.value_cents is distinct from p_amount
     or v_ganho.currency is distinct from p_currency or v_evento is null or not exists (
       select 1 from public.event_log e where e.id = v_evento and e.organization_id = p_org
         and e.event_type = 'lead.won' and e.entity_id = p_lead and e.payload->>'lead_id' = p_lead::text
     ) then
    raise exception using errcode = '40001', message = 'ganho_sem_evento_confirmado';
  end if;

  update public.payment_webhook_receipts
     set lead_won_event_id = v_evento, lead_won_pending = true,
         lead_id = p_lead, contact_id = p_contact,
         financial_entry_id = p_entry
   where id = p_receipt and organization_id = p_org and endpoint_id = p_endpoint
     and financial_entry_id is null and lead_won_event_id is null;
  if not found then
    raise exception using errcode = '40001', message = 'ganho_sem_recibo';
  end if;
  return to_jsonb(v_ganho);
end;
$recebimento$;

revoke all on function public.fn_crm_ganho_por_recebimento(
  uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, bigint, text, numeric, jsonb
) from public, anon, authenticated;
grant execute on function public.fn_crm_ganho_por_recebimento(
  uuid, uuid, uuid, uuid, uuid, uuid, uuid, uuid, timestamptz, bigint, text, numeric, jsonb
) to service_role;
end
$instala_ganho_recebido$;

-- BLOCO 2. No baseline, depois de criar e proteger payment_webhook_receipts.
-- Sem FK ao log. A expiração do evento não apaga o recibo nem reabre a reserva.
alter table public.payment_webhook_receipts add column if not exists lead_won_event_id uuid;
-- Um concorrente não deve tomar "welcome_sent = false" antes do resultado pelo
-- desfecho final. Não autorizar reenvio enquanto a confirmação estiver pendente.
alter table public.payment_webhook_receipts add column if not exists lead_won_pending boolean not null default false;
create unique index if not exists payment_webhook_receipts_org_ganho_idx
  on public.payment_webhook_receipts (organization_id, lead_won_event_id)
  where lead_won_event_id is not null;
notify pgrst, 'reload schema';
