-- manifest: Permite ao gestor vender produtos locais em comandas, com baixa atômica e devolução física opcional no estorno integral.
-- 9242. Itens livres e serviços continuam sem referência a mercadoria. O módulo
-- opcional recebe as colunas tanto ao instalar quanto ao atualizar. Não converte
-- descrições antigas em referências e não movimenta produtos de origem externa.

create or replace function public.fn_comanda_gestor_de_produtos(p_org uuid)
returns boolean language sql stable security invoker set search_path = '' as $f$
  select case when auth.uid() is null then false else coalesce(
    public.fn_support_context() is null
    and public.fn_session_mfa_proven()
    and public.fn_role_at_least(p_org, 'manager')
    and exists (select 1 from public.organizations o where o.id = p_org and o.status = 'active'),
    false) end;
$f$;
revoke execute on function public.fn_comanda_gestor_de_produtos(uuid) from public, anon;
grant execute on function public.fn_comanda_gestor_de_produtos(uuid) to authenticated, service_role;

create or replace function public.fn_comanda_proteger_item()
returns trigger language plpgsql security invoker set search_path = '' as $fn$
declare
  v_venda uuid;
  v_org uuid;
  v_status text;
  v_moeda text;
  v_produto record;
begin
  -- O administrador do banco pode carregar as linhas de um histórico anterior
  -- já encerrado. Nem a sessão do produto nem service_role usam esse papel.
  if tg_op = 'INSERT' and current_user = 'postgres' and auth.uid() is null
     and new.product_id is null and not new.product_controls_stock then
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
  select status, currency into v_status, v_moeda from public.sales
   where id = v_venda and organization_id = v_org
   for update;
  -- Cascata de exclusão da venda. A linha pai deixou de existir.
  if not found and tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  if v_status is distinct from 'open' then
    raise exception 'comanda_fechada' using errcode = '22023';
  end if;
  if tg_op <> 'INSERT' and old.product_id is not null then
    if not public.fn_comanda_gestor_de_produtos(v_org) then
      raise exception 'produto_gestor_obrigatorio' using errcode = '42501';
    end if;
    -- Uma troca de SKU é uma nova inclusão, nunca a alteração do recibo anterior.
    if tg_op = 'UPDATE' then
      raise exception 'produto_reincluir' using errcode = '22023';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.product_id is null then
    if new.product_controls_stock then
      raise exception 'produto_invalido' using errcode = '22023';
    end if;
    return new;
  end if;
  if not public.fn_comanda_gestor_de_produtos(v_org) then
    raise exception 'produto_gestor_obrigatorio' using errcode = '42501';
  end if;
  if tg_op <> 'INSERT' or new.event_type_id is not null or new.quantity not between 1 and 999
     or new.discount_cents <> 0 or new.unit_price_cents not between 1 and 100000000 then
    raise exception 'produto_invalido' using errcode = '22023';
  end if;
  select p.nome, p.preco_cents, p.moeda, p.quantidade, p.controla_estoque
    into v_produto from public.catalog_products p
    where p.id = new.product_id and p.organization_id = v_org and p.ativo
      and lower(btrim(p.origem)) in ('', 'manual', 'planilha') for share;
  if not found then raise exception 'produto_invalido' using errcode = '22023'; end if;
  if v_produto.moeda is distinct from v_moeda then
    raise exception 'produto_moeda_divergente' using errcode = '22023';
  end if;
  if new.unit_price_cents is distinct from v_produto.preco_cents
     or new.description is distinct from v_produto.nome
     or new.product_controls_stock is distinct from v_produto.controla_estoque
     or new.total_cents is distinct from v_produto.preco_cents * new.quantity then
    raise exception 'produto_desatualizado' using errcode = '22023';
  end if;
  if v_produto.controla_estoque and v_produto.quantidade < new.quantity then
    raise exception 'produto_sem_estoque' using errcode = '22023';
  end if;
  return new;
end $fn$;
revoke execute on function public.fn_comanda_proteger_item() from public, anon, authenticated, service_role;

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
  v_linha record;
  v_produto record;
  v_tem_produto boolean;
  v_baixa bigint := 0;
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
  select exists (select 1 from public.sale_items i where i.organization_id = p_org
    and i.sale_id = p_sale and i.product_id is not null) into v_tem_produto;
  if v_tem_produto and (auth.uid() is distinct from p_actor_user_id
      or not public.fn_comanda_gestor_de_produtos(p_org)) then
    raise exception 'produto_gestor_obrigatorio' using errcode = '42501';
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

  -- O pai já está travado e a repetição já retornou. O mesmo produto pode
  -- ocupar várias linhas. Todas as comandas travam produtos na ordem do UUID.
  if v_tem_produto then
    for v_linha in
      select i.product_id, sum(i.quantity) as unidades from public.sale_items i
       where i.organization_id = p_org and i.sale_id = p_sale and i.product_id is not null
       group by i.product_id order by i.product_id
    loop
      select p.nome, p.preco_cents, p.moeda, p.quantidade, p.controla_estoque
        into v_produto from public.catalog_products p
        where p.organization_id = p_org and p.id = v_linha.product_id and p.ativo
          and lower(btrim(p.origem)) in ('', 'manual', 'planilha') for update;
      if not found then raise exception 'produto_invalido' using errcode = '22023'; end if;
      if v_produto.moeda is distinct from v_sale.currency then
        raise exception 'produto_moeda_divergente' using errcode = '22023';
      end if;
      if exists (select 1 from public.sale_items i where i.organization_id = p_org
         and i.sale_id = p_sale and i.product_id = v_linha.product_id
         and (i.event_type_id is not null or i.description is distinct from v_produto.nome
           or i.product_controls_stock is distinct from v_produto.controla_estoque
           or i.unit_price_cents is distinct from v_produto.preco_cents
           or i.unit_price_cents not between 1 and 100000000 or i.quantity not between 1 and 999
           or i.discount_cents <> 0 or i.total_cents is distinct from i.quantity * i.unit_price_cents)) then
        raise exception 'produto_desatualizado' using errcode = '22023';
      end if;
      if v_produto.controla_estoque then
        update public.catalog_products set quantidade = quantidade - v_linha.unidades
         where id = v_linha.product_id and organization_id = p_org and quantidade >= v_linha.unidades;
        if not found then raise exception 'produto_sem_estoque' using errcode = '22023'; end if;
        v_baixa := v_baixa + v_linha.unidades;
      end if;
    end loop;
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
  ) || case when v_tem_produto then jsonb_build_object('stock_debited', v_baixa) else '{}'::jsonb end;
end $fn$;
revoke execute on function public.fn_finalizar_comanda_servico(uuid,uuid,uuid,integer,uuid) from public, anon, authenticated;
grant execute on function public.fn_finalizar_comanda_servico(uuid,uuid,uuid,integer,uuid) to service_role;

create or replace function public.fn_estornar_comanda(p_org uuid, p_sale uuid, p_motivo text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  -- ⚠️ `record` e NÃO `%rowtype`, por D7 da ADR-0002 (medido: `%rowtype` contra
  -- tabela do módulo ausente faz a CRIAÇÃO da função falhar).
  v_sale   record;
  v_orig   record;
  v_novo   uuid;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'manager') then
    raise exception 'estorno_forbidden' using errcode = '42501';
  end if;
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001',
      hint = 'O módulo financeiro não está instalado nesta instalação.';
  end if;

  select * into v_sale from public.sales
   where id = p_sale and organization_id = p_org for update;
  if not found then raise exception 'comanda_nao_encontrada' using errcode = 'P0002'; end if;
  if exists (select 1 from public.sale_items where organization_id = p_org
      and sale_id = p_sale and product_id is not null)
    and not public.fn_comanda_gestor_de_produtos(p_org) then
    raise exception 'produto_gestor_obrigatorio' using errcode = '42501';
  end if;
  if v_sale.status <> 'finalized' then
    raise exception 'comanda_nao_finalizada' using errcode = '22023';
  end if;
  if v_sale.reversed_at is not null then
    return jsonb_build_object('sale_id', v_sale.id, 'ja_estornada', true)
      || case when v_sale.stock_returned then jsonb_build_object('stock_returned', true) else '{}'::jsonb end;
  end if;

  update public.sales set reversed_at = now(), reverse_reason = p_motivo where id = p_sale;

  -- O contra-lançamento de cada entrada da comanda. A original NÃO é tocada:
  -- ela está paga e é imutável (o trigger acima recusaria).
  for v_orig in
    select * from public.financial_entries
     where sale_id = p_sale and organization_id = p_org and origin = 'sale'
  loop
    insert into public.financial_entries
      (organization_id, account_id, account_plan_id, sale_id, direction, amount_cents,
       currency, description, status, paid_at, origin, reverses_entry_id, created_by_user_id)
    values (
      p_org, v_orig.account_id, v_orig.account_plan_id, p_sale,
      case when v_orig.direction = 'in' then 'out' else 'in' end,
      v_orig.amount_cents, v_orig.currency,
      format('Estorno da comanda #%s', v_sale.number), 'paid', now(), 'reversal',
      v_orig.id, auth.uid()
    )
    returning id into v_novo;
  end loop;

  -- A comissão vira 'reversed' — não some, porque ela existiu e alguém pode já
  -- ter sido pago por ela.
  update public.commissions c
     set status = 'reversed', reversed_at = now()
    from public.sale_items i
   where c.sale_item_id = i.id and i.sale_id = p_sale and c.status <> 'reversed';

  -- E o ponto de fidelidade volta como movimento NEGATIVO, nunca apagando o
  -- ganho: o livro-razão conta as duas coisas.
  insert into public.loyalty_ledger
    (organization_id, contact_id, points, reason, sale_id, idempotency_key, created_by_user_id)
  select p_org, v_sale.contact_id, -l.points, 'Estorno da comanda', p_sale,
         format('reversal:%s', p_sale), auth.uid()
    from public.loyalty_ledger l
   where l.sale_id = p_sale and l.organization_id = p_org and l.points > 0
     and v_sale.contact_id is not null
  on conflict do nothing;

  return jsonb_build_object('sale_id', v_sale.id, 'estornada', true);
end $$;
revoke execute on function public.fn_estornar_comanda(uuid,uuid,text) from public, anon;
grant execute on function public.fn_estornar_comanda(uuid,uuid,text) to authenticated;

-- A confirmação da devolução integral é outra operação. Quem estornou só o
-- dinheiro não pode transformar uma repetição em entrada de mercadoria.
create or replace function public.fn_estornar_comanda_com_reposicao(p_org uuid, p_sale uuid, p_motivo text)
returns jsonb language plpgsql security definer set search_path = '' as $f$
declare
  v_venda record;
  v_linha record;
  v_resposta jsonb;
  v_unidades bigint := 0;
begin
  if auth.uid() is null or not public.fn_comanda_gestor_de_produtos(p_org) then
    raise exception 'produto_gestor_obrigatorio' using errcode = '42501';
  end if;
  if p_motivo is null or length(btrim(p_motivo)) not between 3 and 500 then
    raise exception 'produto_motivo_invalido' using errcode = '22023';
  end if;
  if to_regclass('public.sales') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001';
  end if;
  select status, reversed_at, stock_returned into v_venda from public.sales
   where organization_id = p_org and id = p_sale for update;
  if not found then raise exception 'comanda_nao_encontrada' using errcode = 'P0002'; end if;
  if v_venda.status <> 'finalized' then raise exception 'comanda_nao_finalizada' using errcode = '22023'; end if;
  if v_venda.reversed_at is not null then
    if not v_venda.stock_returned then raise exception 'produto_estorno_financeiro' using errcode = '22023'; end if;
    return jsonb_build_object('sale_id', p_sale, 'ja_estornada', true, 'stock_returned', true);
  end if;

  -- Usa a condição congelada por item. Inativar o produto ou alterar o
  -- controle depois da venda não apaga a quantidade física que saiu.
  for v_linha in
    select i.product_id, sum(i.quantity) as unidades from public.sale_items i
     where i.organization_id = p_org and i.sale_id = p_sale
       and i.product_id is not null and i.product_controls_stock
     group by i.product_id order by i.product_id
  loop
    update public.catalog_products set quantidade = quantidade + v_linha.unidades
     where organization_id = p_org and id = v_linha.product_id
       and lower(btrim(origem)) in ('', 'manual', 'planilha')
       and quantidade + v_linha.unidades <= 2147483647;
    if not found then raise exception 'produto_reposicao_indisponivel' using errcode = '22023'; end if;
    v_unidades := v_unidades + v_linha.unidades;
  end loop;
  if v_unidades < 1 then raise exception 'produto_sem_baixa' using errcode = '22023'; end if;

  v_resposta := public.fn_estornar_comanda(p_org, p_sale, p_motivo);
  if (v_resposta->>'estornada') is distinct from 'true' then
    raise exception 'produto_reposicao_indisponivel' using errcode = '22023';
  end if;
  update public.sales set stock_returned = true
   where id = p_sale and organization_id = p_org and reversed_at is not null and not stock_returned;
  if not found then raise exception 'produto_reposicao_indisponivel' using errcode = '22023'; end if;
  return v_resposta || jsonb_build_object('stock_returned', true, 'stock_units_returned', v_unidades);
end $f$;
revoke execute on function public.fn_estornar_comanda_com_reposicao(uuid,uuid,text) from public, anon, service_role;
grant execute on function public.fn_estornar_comanda_com_reposicao(uuid,uuid,text) to authenticated;

-- O acesso direto a sales pela sessão não pode simular o fechamento,
-- inventar uma reposição ou reabrir uma venda que já baixou mercadoria.
create or replace function public.fn_comanda_preservar_estoque()
returns trigger language plpgsql security invoker set search_path = '' as $f$
declare
  v_dono name;
begin
  if tg_op = 'INSERT' then
    if new.stock_returned then raise exception 'produto_reposicao_indisponivel' using errcode = '22023'; end if;
    return new;
  end if;
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  if tg_op = 'UPDATE' and new.stock_returned is distinct from old.stock_returned then
    select pg_get_userbyid(proowner) into v_dono from pg_proc
     where oid = 'public.fn_estornar_comanda_com_reposicao(uuid,uuid,text)'::regprocedure;
    if current_user is distinct from v_dono or old.stock_returned or old.reversed_at is null
       or new.reversed_at is distinct from old.reversed_at then
      raise exception 'produto_reposicao_indisponivel' using errcode = '22023';
    end if;
  end if;
  if not exists (select 1 from public.sale_items i where i.sale_id = old.id
                 and i.organization_id = old.organization_id and i.product_id is not null) then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' or new.organization_id is distinct from old.organization_id
     or new.id is distinct from old.id or new.currency is distinct from old.currency then
    raise exception 'produto_venda_protegida' using errcode = '22023';
  end if;
  if new.status is distinct from old.status or new.reversed_at is distinct from old.reversed_at
     or new.finalized_at is distinct from old.finalized_at or new.discount_cents is distinct from old.discount_cents
     or new.total_cents is distinct from old.total_cents or new.payment_method_id is distinct from old.payment_method_id then
    if not public.fn_comanda_gestor_de_produtos(old.organization_id) then
      raise exception 'produto_gestor_obrigatorio' using errcode = '42501';
    end if;
    if new.status = 'finalized' or old.status <> 'open' or new.reversed_at is not null or new.finalized_at is not null then
      select pg_get_userbyid(proowner) into v_dono from pg_proc
       where oid = case when old.status = 'open' then
         'public.fn_finalizar_comanda(uuid,uuid,uuid,integer)'::regprocedure
        else 'public.fn_estornar_comanda(uuid,uuid,text)'::regprocedure end;
      if current_user is distinct from v_dono then
        raise exception 'produto_venda_protegida' using errcode = '22023';
      end if;
    end if;
  end if;
  return new;
end $f$;
revoke execute on function public.fn_comanda_preservar_estoque() from public, anon, authenticated, service_role;

create or replace function public.fn_financeiro_ligar_caixa_a_comanda()
returns void language plpgsql security definer set search_path = '' as $f$
begin
  if to_regclass('public.sales') is null then return; end if;
  if to_regclass('public.sale_items') is not null then
    alter table public.sales add column if not exists stock_returned boolean not null default false;
    alter table public.sale_items
      add column if not exists product_id uuid references public.catalog_products(id) on delete no action,
      add column if not exists product_controls_stock boolean not null default false;
    create index if not exists sale_items_org_produto_idx
      on public.sale_items (organization_id, product_id) where product_id is not null;
    create or replace trigger trg_comanda_preservar_estoque
      before insert or update or delete on public.sales
      for each row execute function public.fn_comanda_preservar_estoque();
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
do $atualizar$
begin
  perform public.fn_financeiro_ligar_caixa_a_comanda();
end $atualizar$;
