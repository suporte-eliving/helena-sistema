-- manifest: Fecha a comanda e seus itens sob a mesma trava, exige total positivo e conta ativa na moeda da venda e reúne os lançamentos do caixa e do Maestro na mesma transação.
-- A sessão autenticada e a ferramenta de servidor dividem o fechamento.
-- O serviço já autorizou a ação. Um token sem pessoa não inventa um usuário.
create or replace function public.fn_finalizar_comanda_servico(
  p_org uuid, p_sale uuid, p_payment_method uuid,
  p_loyalty_points integer, p_actor_user_id uuid
)
returns jsonb language plpgsql security invoker set search_path = '' as $fn$
declare
  v_sale record;
  v_item record;
  v_conta uuid;
  v_moeda text;
  v_plano uuid;
  v_total bigint;
  v_entry uuid;
  v_comissoes integer := 0;
begin
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001';
  end if;

  select * into v_sale from public.sales
   where id = p_sale and organization_id = p_org
   for update;
  if not found then
    raise exception 'comanda_nao_encontrada' using errcode = 'P0002';
  end if;
  if v_sale.reversed_at is not null then
    raise exception 'comanda_estornada' using errcode = '22023';
  end if;
  if v_sale.status = 'finalized' then
    select id into v_entry from public.financial_entries
     where organization_id = p_org and sale_id = p_sale and origin = 'sale'
     order by created_at, id limit 1;
    return jsonb_build_object(
      'sale_id', v_sale.id, 'number', v_sale.number, 'currency', v_sale.currency,
      'total_cents', v_sale.total_cents, 'entry_id', v_entry,
      'commissions_created', 0, 'ja_finalizada', true
    );
  end if;
  if v_sale.status <> 'open' then
    raise exception 'comanda_cancelada' using errcode = '22023';
  end if;

  -- O mesmo limite do formulário e das duas portas de API vale para chamadas diretas.
  if p_loyalty_points < 0 or p_loyalty_points > 10000 then
    raise exception 'pontos_invalidos' using errcode = '22023';
  end if;

  -- A forma e a conta não podem ser desativadas ou trocadas entre a
  -- conferência e a gravação da receita. A unidade é a da venda original.
  select account_id into v_conta from public.payment_methods
   where id = p_payment_method and organization_id = p_org and is_active
   for share;
  if not found then
    raise exception 'forma_de_pagamento_invalida' using errcode = '22023';
  end if;
  if v_conta is null then
    raise exception 'forma_sem_conta' using errcode = '22023';
  end if;
  select currency into v_moeda from public.financial_accounts
   where id = v_conta and organization_id = p_org and is_active
   for share;
  if not found then
    raise exception 'conta_inativa_ou_invalida' using errcode = '22023';
  end if;
  if v_moeda is distinct from v_sale.currency then
    raise exception 'moeda_da_conta_divergente' using errcode = '22023';
  end if;

  select coalesce(sum(total_cents), 0) - coalesce(v_sale.discount_cents, 0)
    into v_total from public.sale_items
   where organization_id = p_org and sale_id = p_sale;
  if v_total <= 0 then
    raise exception 'comanda_sem_valor' using errcode = '22023';
  end if;

  update public.sales
     set status = 'finalized', finalized_at = now(), payment_method_id = p_payment_method,
         total_cents = v_total, updated_at = now()
   where id = p_sale and organization_id = p_org;

  -- O desconto geral não reduz a comissão combinada por item.
  for v_item in
    select * from public.sale_items
     where organization_id = p_org and sale_id = p_sale and attendant_user_id is not null
  loop
    insert into public.commissions
      (organization_id, sale_item_id, attendant_user_id, percent, amount_cents)
    values (
      p_org, v_item.id, v_item.attendant_user_id, v_item.commission_percent,
      floor(v_item.total_cents * v_item.commission_percent / 100.0)
    )
    on conflict (sale_item_id) do nothing;
    if found then v_comissoes := v_comissoes + 1; end if;
  end loop;

  select id into v_plano from public.account_plans
   where organization_id = p_org and direction = 'in' and is_active
   order by created_at, id limit 1;

  insert into public.financial_entries
    (organization_id, account_id, account_plan_id, sale_id, direction, amount_cents,
     currency, description, status, paid_at, origin, created_by_user_id, competence_date, due_date)
  values (
    p_org, v_conta, v_plano, p_sale, 'in', v_total,
    v_sale.currency, format('Comanda #%s', v_sale.number), 'paid', now(), 'sale',
    p_actor_user_id, current_date, current_date
  )
  returning id into v_entry;

  if p_loyalty_points > 0 and v_sale.contact_id is not null then
    insert into public.loyalty_ledger
      (organization_id, contact_id, points, reason, sale_id, idempotency_key, created_by_user_id)
    values (
      p_org, v_sale.contact_id, p_loyalty_points, 'Comanda finalizada', p_sale,
      format('sale:%s', p_sale), p_actor_user_id
    )
    on conflict do nothing;
  end if;

  if v_sale.appointment_id is not null then
    update public.calendar_appointments
       set status = 'completed', outcome_recorded_at = now()
     where id = v_sale.appointment_id and organization_id = p_org
       and status not in ('cancelled', 'no_show');
  end if;

  return jsonb_build_object(
    'sale_id', v_sale.id, 'number', v_sale.number, 'currency', v_sale.currency,
    'total_cents', v_total, 'entry_id', v_entry,
    'commissions_created', v_comissoes, 'ja_finalizada', false
  );
end $fn$;

revoke execute on function public.fn_finalizar_comanda_servico(uuid,uuid,uuid,integer,uuid) from public, anon, authenticated;
grant execute on function public.fn_finalizar_comanda_servico(uuid,uuid,uuid,integer,uuid) to service_role;

create or replace function public.fn_finalizar_comanda(
  p_org uuid, p_sale uuid, p_payment_method uuid, p_loyalty_points integer default 0
)
returns jsonb language plpgsql security definer set search_path = '' as $fn$
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'agent') then
    raise exception 'comanda_forbidden' using errcode = '42501';
  end if;
  return public.fn_finalizar_comanda_servico(p_org, p_sale, p_payment_method, p_loyalty_points, auth.uid());
end $fn$;

revoke execute on function public.fn_finalizar_comanda(uuid, uuid, uuid, integer) from public, anon;
grant execute on function public.fn_finalizar_comanda(uuid, uuid, uuid, integer) to authenticated;

-- O lote só pode concluir o atendimento pelo preço e pelo profissional conferidos.
-- A ordem das travas é a mesma da finalização avulsa. A venda impede alterações
-- nos itens enquanto a agenda é conferida, inclusive depois de uma espera.
create or replace function public.fn_finalizar_comanda_lote(
  p_org uuid, p_sale uuid, p_payment_method uuid, p_appointment uuid, p_preco_cents bigint
)
returns jsonb language plpgsql security invoker set search_path = '' as $fn$
declare
  venda record;
  atendimento record;
  preco bigint;
  quantidade bigint;
  corretos bigint;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'agent') then
    raise exception 'comanda_forbidden' using errcode = '42501';
  end if;
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001';
  end if;

  select id, contact_id, status, discount_cents, reversed_at into venda
    from public.sales
   where organization_id = p_org and id = p_sale and appointment_id = p_appointment
   for update;
  if not found or venda.reversed_at is not null or venda.status = 'cancelled' then
    raise exception 'agendamento_indisponivel' using errcode = '22023';
  end if;
  if venda.status = 'finalized' then
    return public.fn_finalizar_comanda(p_org, p_sale, p_payment_method, 0);
  end if;

  select contact_id, event_type_id, owner_user_id into atendimento
    from public.calendar_appointments
   where organization_id = p_org and id = p_appointment
     and status in ('confirmed','completed') and starts_at < now()
   for update;
  if not found or atendimento.contact_id is distinct from venda.contact_id then
    raise exception 'agendamento_indisponivel' using errcode = '22023';
  end if;

  -- A leitura do catálogo acontece depois da espera. O agente não precisa
  -- de poder de edição sobre os tipos de atendimento para cobrar uma venda.
  select default_price_cents into preco from public.calendar_event_types
   where organization_id = p_org and id = atendimento.event_type_id;
  if preco is null or preco <= 0 or preco is distinct from p_preco_cents
     or coalesce(venda.discount_cents, 0) <> 0 then
    raise exception 'agendamento_indisponivel' using errcode = '22023';
  end if;

  select count(*), count(*) filter (where
      i.event_type_id = atendimento.event_type_id and i.quantity = 1
      and i.attendant_user_id is not distinct from atendimento.owner_user_id
      and i.unit_price_cents = preco and i.discount_cents = 0 and i.total_cents = preco)
    into quantidade, corretos
    from public.sale_items i
   where i.organization_id = p_org and i.sale_id = p_sale;
  if quantidade <> 1 or corretos <> 1 then
    raise exception 'agendamento_indisponivel' using errcode = '22023';
  end if;
  return public.fn_finalizar_comanda(p_org, p_sale, p_payment_method, 0);
end $fn$;

revoke execute on function public.fn_finalizar_comanda_lote(uuid,uuid,uuid,uuid,bigint) from public, anon;
grant execute on function public.fn_finalizar_comanda_lote(uuid,uuid,uuid,uuid,bigint) to authenticated;

-- O leitor que finaliza e os escritores de itens disputam a linha da venda.
-- Ao sair da espera a operação observa o status já confirmado pela outra sessão.
create or replace function public.fn_comanda_proteger_item()
returns trigger language plpgsql security invoker set search_path = '' as $fn$
declare
  v_venda uuid;
  v_org uuid;
  v_status text;
begin
  -- O administrador do banco pode carregar as linhas de um histórico anterior
  -- já encerrado. Nem a sessão do produto nem service_role usam esse papel.
  if tg_op = 'INSERT' and current_user = 'postgres' and auth.uid() is null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if new.organization_id is distinct from old.organization_id
       or new.sale_id is distinct from old.sale_id then
      raise exception 'comanda_fechada' using errcode = '22023';
    end if;
    -- ON DELETE SET NULL da FK da pessoa. A remoção dela não muda a venda.
    if pg_trigger_depth() > 1 and old.attendant_user_id is not null and new.attendant_user_id is null
       and (to_jsonb(new) - 'attendant_user_id') = (to_jsonb(old) - 'attendant_user_id') then
      return new;
    end if;
  end if;
  if tg_op = 'DELETE' then
    v_venda := old.sale_id;
    v_org := old.organization_id;
  else
    v_venda := new.sale_id;
    v_org := new.organization_id;
  end if;
  select status into v_status from public.sales
   where id = v_venda and organization_id = v_org
   for update;
  -- Cascata de exclusão da venda. A linha pai deixou de existir.
  if not found and tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  if v_status is distinct from 'open' then
    raise exception 'comanda_fechada' using errcode = '22023';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $fn$;

revoke execute on function public.fn_comanda_proteger_item() from public, anon, authenticated, service_role;

-- ADR-0002. Chamado tanto ao provisionar o módulo quanto em atualização.
-- Nenhuma tabela opcional é criada pelo apêndice.
create or replace function public.fn_financeiro_ligar_caixa_a_comanda()
returns void language plpgsql security definer set search_path = '' as $f$
begin
  if to_regclass('public.sales') is null then return; end if;
  if to_regclass('public.sale_items') is not null then
    create or replace trigger trg_comanda_proteger_item
      before insert or update or delete on public.sale_items
      for each row execute function public.fn_comanda_proteger_item();
  end if;
  if to_regclass('public.financial_entries') is null then return; end if;
  if exists (
    select 1
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and c.conrelid = 'public.financial_entries'::regclass
       and c.confrelid = 'public.sales'::regclass
       and a.attname = 'sale_id'
  ) then
    return;
  end if;
  alter table public.financial_entries
    drop constraint if exists financeiro_sale_id_fkey,
    add constraint financeiro_sale_id_fkey
    foreign key (sale_id) references public.sales(id) on delete set null;
end $f$;

revoke execute on function public.fn_financeiro_ligar_caixa_a_comanda() from public, anon, authenticated;
grant execute on function public.fn_financeiro_ligar_caixa_a_comanda() to service_role;

do $topo$
begin
  perform public.fn_financeiro_ligar_caixa_a_comanda();
end $topo$;
