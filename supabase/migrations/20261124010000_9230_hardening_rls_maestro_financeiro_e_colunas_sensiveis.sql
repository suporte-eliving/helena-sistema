-- manifest: Hardening RLS/ACL (9230): revoga escrita PostgREST de authenticated em maestro_missions e maestro_mission_steps, endurece maestro_sessions_update/delete, quebra as 17 policies *_write FOR ALL assimetricas (financeiro e ERP) em INSERT/UPDATE/DELETE com fn_role_at_least em USING e WITH CHECK (atualizando fn_financeiro_provisionar e fn_erp_operacoes_provisionar), estende trg_financial_entries_imutavel para BEFORE UPDATE OR DELETE, revoga escrita e colunas sensiveis em social_drive_sources/payment_webhook_endpoints/payment_webhook_receipts/channel_sessions, endurece as 18 tabelas tenant-aware sem checagem de papel (5 server-only e 13 operacionais agent+) e reaplica fn_aplicar_travas_de_suporte().

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. P0 #4 — MAESTRO: revoga escrita direta em maestro_missions/steps e
--    endurece WITH CHECK de maestro_sessions_update/delete
-- ═══════════════════════════════════════════════════════════════════════════

do $grants_maestro_9230$
begin
  revoke all on public.maestro_missions from anon, authenticated, service_role;
  grant select on public.maestro_missions to authenticated;
  grant select, insert, update, delete on public.maestro_missions to service_role;

  revoke all on public.maestro_mission_steps from anon, authenticated, service_role;
  grant select on public.maestro_mission_steps to authenticated;
  grant select, insert, update, delete on public.maestro_mission_steps to service_role;
end $grants_maestro_9230$;

drop policy if exists "maestro_missions_insert" on public.maestro_missions;
drop policy if exists "maestro_missions_update" on public.maestro_missions;
drop policy if exists "maestro_mission_steps_insert" on public.maestro_mission_steps;
drop policy if exists "maestro_mission_steps_update" on public.maestro_mission_steps;

drop policy if exists "maestro_sessions_update" on public.maestro_sessions;
create policy "maestro_sessions_update" on public.maestro_sessions
  for update to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and (
      (user_id = auth.uid() and public.fn_role_at_least(organization_id, 'agent'))
      or public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = auth.uid()
    and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists "maestro_sessions_delete" on public.maestro_sessions;
create policy "maestro_sessions_delete" on public.maestro_sessions
  for delete to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and (
      (user_id = auth.uid() and public.fn_role_at_least(organization_id, 'agent'))
      or public.fn_role_at_least(organization_id, 'manager')
    )
  );

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. P0 #5 — Imutabilidade de lancamento pago tambem em DELETE + quebra das
--    17 policies *_write FOR ALL assimetricas em INSERT / UPDATE / DELETE
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.fn_lancamento_pago_e_imutavel()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.paid_at is not null or old.status = 'paid' then
      raise exception 'lancamento_pago_imutavel'
        using errcode = '42501',
              hint = 'Um lançamento já pago não pode ser apagado. Estorne com um contra-lançamento.';
    end if;
    return old;
  end if;

  if (old.paid_at is not null or old.status = 'paid') and (
       new.amount_cents is distinct from old.amount_cents
    or new.account_id   is distinct from old.account_id
    or new.direction    is distinct from old.direction
    or new.entry_date   is distinct from old.entry_date
  ) then
    -- Não é capricho: um lançamento pago já foi conciliado com extrato. Mudá-lo
    -- faz o relatório de ontem contar outra história hoje, sem deixar rastro.
    -- O caminho certo é o contra-lançamento.
    raise exception 'lancamento_pago_imutavel'
      using errcode = '42501',
            hint = 'Um lançamento já pago não muda de valor, conta, direção ou data. Estorne com um contra-lançamento.';
  end if;
  return new;
end $$;

drop trigger if exists trg_financial_entries_imutavel on public.financial_entries;
create trigger trg_financial_entries_imutavel
  before update or delete on public.financial_entries
  for each row execute function public.fn_lancamento_pago_e_imutavel();

-- 2.1 Nucleo financeiro (5 tabelas sempre presentes no baseline)
do $split_nucleo_fin_9230$
declare
  v_item record;
begin
  for v_item in
    select * from (values
      ('account_plans',      'manager'),
      ('financial_accounts', 'manager'),
      ('payment_methods',    'manager'),
      ('recurring_entries',  'manager'),
      ('financial_entries',  'agent')
    ) as t(tabela, papel)
  loop
    execute format('drop policy if exists tenant_isolation_%I_all on public.%I', v_item.tabela, v_item.tabela);
    execute format('drop policy if exists tenant_isolation_%I_write on public.%I', v_item.tabela, v_item.tabela);

    execute format('drop policy if exists tenant_isolation_%I_insert on public.%I', v_item.tabela, v_item.tabela);
    execute format(
      'create policy tenant_isolation_%I_insert on public.%I for insert with check (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, %L)))',
      v_item.tabela, v_item.tabela, v_item.papel
    );

    execute format('drop policy if exists tenant_isolation_%I_update on public.%I', v_item.tabela, v_item.tabela);
    execute format(
      'create policy tenant_isolation_%I_update on public.%I for update using (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, %L))) with check (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, %L)))',
      v_item.tabela, v_item.tabela, v_item.papel, v_item.papel
    );

    execute format('drop policy if exists tenant_isolation_%I_delete on public.%I', v_item.tabela, v_item.tabela);
    execute format(
      'create policy tenant_isolation_%I_delete on public.%I for delete using (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, %L)))',
      v_item.tabela, v_item.tabela, v_item.papel
    );
  end loop;
end $split_nucleo_fin_9230$;

-- 2.2 Tabelas de modulos provisionados (12 tabelas: 5 comanda + 7 ERP; no-op onde o modulo nao esta instalado)
do $split_modulos_9230$
declare
  v_item record;
begin
  for v_item in
    select * from (values
      ('sales',                  'agent'),
      ('sale_items',             'agent'),
      ('commission_rules',       'agent'),
      ('commissions',            'agent'),
      ('loyalty_ledger',         'agent'),
      ('erp_suppliers',          'manager'),
      ('erp_tax_obligations',    'manager'),
      ('erp_contracts',          'manager'),
      ('erp_assets',             'manager'),
      ('erp_deliveries',         'manager'),
      ('erp_corporate_partners', 'admin'),
      ('erp_corporate_acts',     'admin')
    ) as t(tabela, papel)
  loop
    if to_regclass(format('public.%I', v_item.tabela)) is null then
      continue;
    end if;

    execute format('drop policy if exists tenant_isolation_%I_all on public.%I', v_item.tabela, v_item.tabela);
    execute format('drop policy if exists tenant_isolation_%I_write on public.%I', v_item.tabela, v_item.tabela);

    execute format('drop policy if exists tenant_isolation_%I_insert on public.%I', v_item.tabela, v_item.tabela);
    execute format(
      'create policy tenant_isolation_%I_insert on public.%I for insert with check (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, %L)))',
      v_item.tabela, v_item.tabela, v_item.papel
    );

    execute format('drop policy if exists tenant_isolation_%I_update on public.%I', v_item.tabela, v_item.tabela);
    execute format(
      'create policy tenant_isolation_%I_update on public.%I for update using (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, %L))) with check (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, %L)))',
      v_item.tabela, v_item.tabela, v_item.papel, v_item.papel
    );

    execute format('drop policy if exists tenant_isolation_%I_delete on public.%I', v_item.tabela, v_item.tabela);
    execute format(
      'create policy tenant_isolation_%I_delete on public.%I for delete using (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, %L)))',
      v_item.tabela, v_item.tabela, v_item.papel
    );
  end loop;
end $split_modulos_9230$;

-- 2.3 Atualiza fn_financeiro_provisionar() para provisionar policies INSERT/UPDATE/DELETE simetricas
create or replace function public.fn_financeiro_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin

  -- ─── a comanda ───────────────────────────────────────────────────────────────
  create table if not exists public.sales (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,

    number bigint not null,

    contact_id uuid references public.contacts(id) on delete set null,
    attendant_user_id uuid references auth.users(id) on delete set null,
    appointment_id uuid references public.calendar_appointments(id) on delete set null,

    status text not null default 'open'
      check (status in ('open', 'finalized', 'cancelled')),

    discount_cents bigint not null default 0 check (discount_cents >= 0),
    total_cents bigint not null default 0,
    currency text not null default 'BRL' check (char_length(currency) = 3),

    payment_method_id uuid references public.payment_methods(id) on delete restrict,

    notes text,
    finalized_at timestamptz,
    cancelled_at timestamptz,
    cancel_reason text,
    reversed_at timestamptz,
    reverse_reason text,

    created_by_user_id uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),

    constraint sales_finalizada_tem_forma
      check (status <> 'finalized' or payment_method_id is not null)
  );

  create unique index if not exists sales_org_numero_key on public.sales (organization_id, number);
  create index if not exists sales_org_status_idx on public.sales (organization_id, status, created_at desc);
  create index if not exists sales_org_contato_idx on public.sales (organization_id, contact_id);
  create index if not exists sales_appointment_idx on public.sales (appointment_id)
    where appointment_id is not null;

  -- ─── o item ──────────────────────────────────────────────────────────────────
  create table if not exists public.sale_items (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    sale_id uuid not null references public.sales(id) on delete cascade,

    event_type_id uuid references public.calendar_event_types(id) on delete restrict,
    description text not null,

    attendant_user_id uuid references auth.users(id) on delete set null,

    quantity integer not null default 1 check (quantity > 0),
    unit_price_cents bigint not null check (unit_price_cents >= 0),
    discount_cents bigint not null default 0 check (discount_cents >= 0),
    total_cents bigint not null,

    commission_percent numeric(5, 2) not null default 0
      check (commission_percent >= 0 and commission_percent <= 100),

    created_at timestamptz not null default now()
  );

  create index if not exists sale_items_sale_idx on public.sale_items (sale_id);
  create index if not exists sale_items_org_idx on public.sale_items (organization_id, created_at desc);

  -- ─── a regra de comissão ─────────────────────────────────────────────────────
  create table if not exists public.commission_rules (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,

    attendant_user_id uuid references auth.users(id) on delete cascade,
    event_type_id uuid references public.calendar_event_types(id) on delete cascade,

    percent numeric(5, 2) not null check (percent >= 0 and percent <= 100),

    created_at timestamptz not null default now(),

    constraint commission_rules_tem_alvo
      check (attendant_user_id is not null or event_type_id is not null)
  );

  create unique index if not exists commission_rules_alvo_key on public.commission_rules (
    organization_id,
    coalesce(attendant_user_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(event_type_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

  -- ─── a comissão gerada ───────────────────────────────────────────────────────
  create table if not exists public.commissions (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    sale_item_id uuid not null references public.sale_items(id) on delete cascade,
    attendant_user_id uuid not null references auth.users(id) on delete restrict,

    percent numeric(5, 2) not null,
    amount_cents bigint not null,

    status text not null default 'pending' check (status in ('pending', 'paid', 'reversed')),
    paid_at timestamptz,
    reversed_at timestamptz,

    created_at timestamptz not null default now()
  );

  create unique index if not exists commissions_item_key on public.commissions (sale_item_id);
  create index if not exists commissions_org_pessoa_idx
    on public.commissions (organization_id, attendant_user_id, status);

  -- ─── o livro-razão da fidelidade ─────────────────────────────────────────────
  create table if not exists public.loyalty_ledger (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    contact_id uuid not null references public.contacts(id) on delete cascade,

    points integer not null,
    reason text not null,

    sale_id uuid references public.sales(id) on delete set null,
    sale_item_id uuid references public.sale_items(id) on delete set null,

    idempotency_key text,

    created_by_user_id uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now()
  );

  create unique index if not exists loyalty_ledger_idem_key
    on public.loyalty_ledger (organization_id, idempotency_key)
    where idempotency_key is not null;
  create index if not exists loyalty_ledger_contato_idx
    on public.loyalty_ledger (organization_id, contact_id, created_at desc);

  alter table public.commission_rules
    add column if not exists name text not null default 'Regra de comissão';

  alter table public.commission_rules
    add column if not exists is_active boolean not null default true;

  comment on column public.commission_rules.is_active is
    'Regra em vigor. Inativa em vez de apagar: o percentual já aplicado está congelado no item, e o que se perderia é a resposta a "por que aquela comanda saiu com este percentual".';

  create index if not exists commission_rules_org_ativas_idx
    on public.commission_rules (organization_id, event_type_id, attendant_user_id)
    where is_active;

  create unique index if not exists sales_agendamento_unico_idx
    on public.sales (organization_id, appointment_id)
    where appointment_id is not null and status <> 'cancelled';

  comment on table public.sales is
    'A comanda. Cancela, nunca apaga. `number` é sequencial por organização e não reinicia.';
  comment on table public.loyalty_ledger is
    'Livro-razão de fidelidade. O saldo do cliente é sum(points) — NUNCA uma coluna.';

  -- RLS por operacao e papel (#1906: create policy quebrado em duas linhas; 9230: sem FOR ALL assimetrico)
  alter table public.sales enable row level security;
  revoke all on public.sales from anon;
  drop policy if exists tenant_isolation_sales_all on public.sales;
  drop policy if exists tenant_isolation_sales_write on public.sales;
  drop policy if exists tenant_isolation_sales_read on public.sales;
  create policy tenant_isolation_sales_read
    on public.sales for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_sales_insert on public.sales;
  create policy tenant_isolation_sales_insert
    on public.sales for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_sales_update on public.sales;
  create policy tenant_isolation_sales_update
    on public.sales for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_sales_delete on public.sales;
  create policy tenant_isolation_sales_delete
    on public.sales for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

  alter table public.sale_items enable row level security;
  revoke all on public.sale_items from anon;
  drop policy if exists tenant_isolation_sale_items_all on public.sale_items;
  drop policy if exists tenant_isolation_sale_items_write on public.sale_items;
  drop policy if exists tenant_isolation_sale_items_read on public.sale_items;
  create policy tenant_isolation_sale_items_read
    on public.sale_items for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_sale_items_insert on public.sale_items;
  create policy tenant_isolation_sale_items_insert
    on public.sale_items for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_sale_items_update on public.sale_items;
  create policy tenant_isolation_sale_items_update
    on public.sale_items for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_sale_items_delete on public.sale_items;
  create policy tenant_isolation_sale_items_delete
    on public.sale_items for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

  alter table public.commission_rules enable row level security;
  revoke all on public.commission_rules from anon;
  drop policy if exists tenant_isolation_commission_rules_all on public.commission_rules;
  drop policy if exists tenant_isolation_commission_rules_write on public.commission_rules;
  drop policy if exists tenant_isolation_commission_rules_read on public.commission_rules;
  create policy tenant_isolation_commission_rules_read
    on public.commission_rules for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_commission_rules_insert on public.commission_rules;
  create policy tenant_isolation_commission_rules_insert
    on public.commission_rules for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_commission_rules_update on public.commission_rules;
  create policy tenant_isolation_commission_rules_update
    on public.commission_rules for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_commission_rules_delete on public.commission_rules;
  create policy tenant_isolation_commission_rules_delete
    on public.commission_rules for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

  alter table public.commissions enable row level security;
  revoke all on public.commissions from anon;
  drop policy if exists tenant_isolation_commissions_all on public.commissions;
  drop policy if exists tenant_isolation_commissions_write on public.commissions;
  drop policy if exists tenant_isolation_commissions_read on public.commissions;
  create policy tenant_isolation_commissions_read
    on public.commissions for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_commissions_insert on public.commissions;
  create policy tenant_isolation_commissions_insert
    on public.commissions for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_commissions_update on public.commissions;
  create policy tenant_isolation_commissions_update
    on public.commissions for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_commissions_delete on public.commissions;
  create policy tenant_isolation_commissions_delete
    on public.commissions for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

  alter table public.loyalty_ledger enable row level security;
  revoke all on public.loyalty_ledger from anon;
  drop policy if exists tenant_isolation_loyalty_ledger_all on public.loyalty_ledger;
  drop policy if exists tenant_isolation_loyalty_ledger_write on public.loyalty_ledger;
  drop policy if exists tenant_isolation_loyalty_ledger_read on public.loyalty_ledger;
  create policy tenant_isolation_loyalty_ledger_read
    on public.loyalty_ledger for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_loyalty_ledger_insert on public.loyalty_ledger;
  create policy tenant_isolation_loyalty_ledger_insert
    on public.loyalty_ledger for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_loyalty_ledger_update on public.loyalty_ledger;
  create policy tenant_isolation_loyalty_ledger_update
    on public.loyalty_ledger for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );
  drop policy if exists tenant_isolation_loyalty_ledger_delete on public.loyalty_ledger;
  create policy tenant_isolation_loyalty_ledger_delete
    on public.loyalty_ledger for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'agent'))
    );

    perform public.fn_proteger_modulo_provisionado();
    perform public.fn_financeiro_declarar_secoes_lgpd();
    perform public.fn_financeiro_ligar_caixa_a_comanda();
  end
$f$;

revoke execute on function public.fn_financeiro_provisionar() from public, anon, authenticated;
grant execute on function public.fn_financeiro_provisionar() to service_role;

-- 2.4 Atualiza fn_erp_operacoes_provisionar() para provisionar policies INSERT/UPDATE/DELETE simetricas
create or replace function public.fn_erp_operacoes_provisionar()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  -- 1. Fornecedores
  create table if not exists public.erp_suppliers (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    contact_id uuid references public.contacts(id) on delete set null,
    legal_name text not null,
    trade_name text,
    tax_id text,
    category text,
    email text,
    phone text,
    pix_key text,
    bank_info text,
    notes text,
    is_active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create index if not exists erp_suppliers_org_active_idx
    on public.erp_suppliers (organization_id, is_active, legal_name);
  create index if not exists erp_suppliers_org_contact_idx
    on public.erp_suppliers (organization_id, contact_id)
    where contact_id is not null;

  -- 2. Obrigações e Impostos
  create table if not exists public.erp_tax_obligations (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    supplier_id uuid references public.erp_suppliers(id) on delete set null,
    account_plan_id uuid references public.account_plans(id) on delete set null,
    financial_entry_id uuid references public.financial_entries(id) on delete set null,
    title text not null,
    obligation_type text not null default 'imposto'
      check (obligation_type in ('imposto', 'taxa', 'declaracao', 'parcelamento', 'encargo', 'outro')),
    competence_month date not null,
    due_date date not null,
    amount_cents bigint not null default 0 check (amount_cents >= 0),
    currency text not null default 'BRL' check (char_length(currency) = 3),
    status text not null default 'pendente'
      check (status in ('pendente', 'provisionada', 'paga', 'cancelada')),
    document_code text,
    notes text,
    paid_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create index if not exists erp_tax_obligations_org_due_idx
    on public.erp_tax_obligations (organization_id, status, due_date);

  -- 3. Contratos
  create table if not exists public.erp_contracts (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    supplier_id uuid references public.erp_suppliers(id) on delete set null,
    contact_id uuid references public.contacts(id) on delete set null,
    title text not null,
    contract_type text not null default 'fornecedor'
      check (contract_type in ('fornecedor', 'cliente', 'parceria', 'locacao', 'licenca', 'societario', 'outro')),
    counterparty_name text not null,
    start_date date not null,
    end_date date,
    renewal_notice_days integer not null default 30 check (renewal_notice_days between 0 and 365),
    auto_renew boolean not null default false,
    amount_cents bigint not null default 0 check (amount_cents >= 0),
    currency text not null default 'BRL' check (char_length(currency) = 3),
    billing_cycle text not null default 'mensal'
      check (billing_cycle in ('unico', 'mensal', 'trimestral', 'semestral', 'anual')),
    status text not null default 'ativo'
      check (status in ('rascunho', 'ativo', 'suspenso', 'encerrado')),
    document_url text,
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create index if not exists erp_contracts_org_status_end_idx
    on public.erp_contracts (organization_id, status, end_date);
  create index if not exists erp_contracts_org_contact_idx
    on public.erp_contracts (organization_id, contact_id)
    where contact_id is not null;

  -- 4. Ativos e Licenças
  create table if not exists public.erp_assets (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    supplier_id uuid references public.erp_suppliers(id) on delete set null,
    name text not null,
    asset_kind text not null default 'software_licenca'
      check (asset_kind in ('equipamento', 'software_licenca', 'dominio_infra', 'marca_patente', 'veiculo_imovel', 'outro')),
    identifier_code text,
    assigned_to_name text,
    acquisition_date date,
    renewal_date date,
    cost_cents bigint not null default 0 check (cost_cents >= 0),
    currency text not null default 'BRL' check (char_length(currency) = 3),
    billing_cycle text not null default 'mensal'
      check (billing_cycle in ('unico', 'mensal', 'anual')),
    status text not null default 'ativo'
      check (status in ('ativo', 'em_manutencao', 'expirado', 'baixado')),
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create index if not exists erp_assets_org_status_renewal_idx
    on public.erp_assets (organization_id, status, renewal_date);

  -- 5. Entregas Operacionais
  create table if not exists public.erp_deliveries (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    contact_id uuid references public.contacts(id) on delete set null,
    lead_id uuid references public.crm_leads(id) on delete set null,
    supplier_id uuid references public.erp_suppliers(id) on delete set null,
    title text not null,
    responsible_name text,
    status text not null default 'pendente'
      check (status in ('pendente', 'em_preparacao', 'em_transito', 'entregue', 'atrasada', 'cancelada')),
    priority text not null default 'normal'
      check (priority in ('baixa', 'normal', 'alta', 'urgente')),
    due_date date,
    delivered_at timestamptz,
    tracking_code text,
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create index if not exists erp_deliveries_org_status_due_idx
    on public.erp_deliveries (organization_id, status, due_date);
  create index if not exists erp_deliveries_org_contact_idx
    on public.erp_deliveries (organization_id, contact_id)
    where contact_id is not null;

  -- 6. Quadro Societário
  create table if not exists public.erp_corporate_partners (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    full_name text not null,
    partner_role text not null default 'socio_quotista'
      check (partner_role in ('socio_administrador', 'socio_quotista', 'conselheiro', 'investidor')),
    tax_id text,
    equity_percent numeric(6, 2) not null check (equity_percent > 0 and equity_percent <= 100),
    voting_rights boolean not null default true,
    joined_at date,
    exited_at date,
    pro_labore_cents bigint not null default 0 check (pro_labore_cents >= 0),
    currency text not null default 'BRL' check (char_length(currency) = 3),
    is_active boolean not null default true,
    notes text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );

  create index if not exists erp_corporate_partners_org_active_idx
    on public.erp_corporate_partners (organization_id, is_active, equity_percent desc);

  -- 7. Atos Societários e Registro de Decisões Executivas (DEC-NNN)
  create table if not exists public.erp_corporate_acts (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    decision_code text not null,
    act_type text not null default 'decisao_executiva'
      check (act_type in ('decisao_executiva', 'alteracao_contratual', 'ata_reuniao', 'procuracao', 'acordo_socios', 'outro')),
    title text not null,
    summary text,
    effective_date date not null,
    expiration_date date,
    document_url text,
    status text not null default 'vigente'
      check (status in ('vigente', 'revogado', 'arquivado')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint erp_corporate_acts_org_code_key unique (organization_id, decision_code)
  );

  create index if not exists erp_corporate_acts_org_date_idx
    on public.erp_corporate_acts (organization_id, effective_date desc);

  comment on table public.erp_suppliers is
    'Cadastro operacional de fornecedores da organização (módulo erp_operacoes).';
  comment on table public.erp_tax_obligations is
    'Obrigações fiscais, impostos, taxas e declarações integráveis ao caixa por financial_entry_id (módulo erp_operacoes).';
  comment on table public.erp_contracts is
    'Contratos ativos com fornecedores, clientes e parceiros com alerta de renovação (módulo erp_operacoes).';
  comment on table public.erp_assets is
    'Ativos físicos, licenças de software, domínios e registros de marca da organização (módulo erp_operacoes).';
  comment on table public.erp_deliveries is
    'Entregas operacionais vinculadas opcionalmente a contatos, negócios ou fornecedores (módulo erp_operacoes).';
  comment on table public.erp_corporate_partners is
    'Quadro societário e participação por organização (escrita restrita a admin+ no módulo erp_operacoes).';
  comment on table public.erp_corporate_acts is
    'Atos societários e registro formal de decisões executivas como DEC-023 (escrita restrita a admin+ no módulo erp_operacoes).';

  -- RLS por operacao e papel (#1906: create policy quebrado em duas linhas; 9230: sem FOR ALL assimetrico)
  alter table public.erp_suppliers enable row level security;
  revoke all on public.erp_suppliers from anon;
  drop policy if exists tenant_isolation_erp_suppliers_all on public.erp_suppliers;
  drop policy if exists tenant_isolation_erp_suppliers_write on public.erp_suppliers;
  drop policy if exists tenant_isolation_erp_suppliers_read on public.erp_suppliers;
  create policy tenant_isolation_erp_suppliers_read
    on public.erp_suppliers for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_suppliers_insert on public.erp_suppliers;
  create policy tenant_isolation_erp_suppliers_insert
    on public.erp_suppliers for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_suppliers_update on public.erp_suppliers;
  create policy tenant_isolation_erp_suppliers_update
    on public.erp_suppliers for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_suppliers_delete on public.erp_suppliers;
  create policy tenant_isolation_erp_suppliers_delete
    on public.erp_suppliers for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_tax_obligations enable row level security;
  revoke all on public.erp_tax_obligations from anon;
  drop policy if exists tenant_isolation_erp_tax_obligations_all on public.erp_tax_obligations;
  drop policy if exists tenant_isolation_erp_tax_obligations_write on public.erp_tax_obligations;
  drop policy if exists tenant_isolation_erp_tax_obligations_read on public.erp_tax_obligations;
  create policy tenant_isolation_erp_tax_obligations_read
    on public.erp_tax_obligations for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_tax_obligations_insert on public.erp_tax_obligations;
  create policy tenant_isolation_erp_tax_obligations_insert
    on public.erp_tax_obligations for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_tax_obligations_update on public.erp_tax_obligations;
  create policy tenant_isolation_erp_tax_obligations_update
    on public.erp_tax_obligations for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_tax_obligations_delete on public.erp_tax_obligations;
  create policy tenant_isolation_erp_tax_obligations_delete
    on public.erp_tax_obligations for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_contracts enable row level security;
  revoke all on public.erp_contracts from anon;
  drop policy if exists tenant_isolation_erp_contracts_all on public.erp_contracts;
  drop policy if exists tenant_isolation_erp_contracts_write on public.erp_contracts;
  drop policy if exists tenant_isolation_erp_contracts_read on public.erp_contracts;
  create policy tenant_isolation_erp_contracts_read
    on public.erp_contracts for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_contracts_insert on public.erp_contracts;
  create policy tenant_isolation_erp_contracts_insert
    on public.erp_contracts for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_contracts_update on public.erp_contracts;
  create policy tenant_isolation_erp_contracts_update
    on public.erp_contracts for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_contracts_delete on public.erp_contracts;
  create policy tenant_isolation_erp_contracts_delete
    on public.erp_contracts for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_assets enable row level security;
  revoke all on public.erp_assets from anon;
  drop policy if exists tenant_isolation_erp_assets_all on public.erp_assets;
  drop policy if exists tenant_isolation_erp_assets_write on public.erp_assets;
  drop policy if exists tenant_isolation_erp_assets_read on public.erp_assets;
  create policy tenant_isolation_erp_assets_read
    on public.erp_assets for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_assets_insert on public.erp_assets;
  create policy tenant_isolation_erp_assets_insert
    on public.erp_assets for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_assets_update on public.erp_assets;
  create policy tenant_isolation_erp_assets_update
    on public.erp_assets for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_assets_delete on public.erp_assets;
  create policy tenant_isolation_erp_assets_delete
    on public.erp_assets for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_deliveries enable row level security;
  revoke all on public.erp_deliveries from anon;
  drop policy if exists tenant_isolation_erp_deliveries_all on public.erp_deliveries;
  drop policy if exists tenant_isolation_erp_deliveries_write on public.erp_deliveries;
  drop policy if exists tenant_isolation_erp_deliveries_read on public.erp_deliveries;
  create policy tenant_isolation_erp_deliveries_read
    on public.erp_deliveries for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_deliveries_insert on public.erp_deliveries;
  create policy tenant_isolation_erp_deliveries_insert
    on public.erp_deliveries for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_deliveries_update on public.erp_deliveries;
  create policy tenant_isolation_erp_deliveries_update
    on public.erp_deliveries for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );
  drop policy if exists tenant_isolation_erp_deliveries_delete on public.erp_deliveries;
  create policy tenant_isolation_erp_deliveries_delete
    on public.erp_deliveries for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_corporate_partners enable row level security;
  revoke all on public.erp_corporate_partners from anon;
  drop policy if exists tenant_isolation_erp_corporate_partners_all on public.erp_corporate_partners;
  drop policy if exists tenant_isolation_erp_corporate_partners_write on public.erp_corporate_partners;
  drop policy if exists tenant_isolation_erp_corporate_partners_read on public.erp_corporate_partners;
  create policy tenant_isolation_erp_corporate_partners_read
    on public.erp_corporate_partners for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_corporate_partners_insert on public.erp_corporate_partners;
  create policy tenant_isolation_erp_corporate_partners_insert
    on public.erp_corporate_partners for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    );
  drop policy if exists tenant_isolation_erp_corporate_partners_update on public.erp_corporate_partners;
  create policy tenant_isolation_erp_corporate_partners_update
    on public.erp_corporate_partners for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    );
  drop policy if exists tenant_isolation_erp_corporate_partners_delete on public.erp_corporate_partners;
  create policy tenant_isolation_erp_corporate_partners_delete
    on public.erp_corporate_partners for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    );

  alter table public.erp_corporate_acts enable row level security;
  revoke all on public.erp_corporate_acts from anon;
  drop policy if exists tenant_isolation_erp_corporate_acts_all on public.erp_corporate_acts;
  drop policy if exists tenant_isolation_erp_corporate_acts_write on public.erp_corporate_acts;
  drop policy if exists tenant_isolation_erp_corporate_acts_read on public.erp_corporate_acts;
  create policy tenant_isolation_erp_corporate_acts_read
    on public.erp_corporate_acts for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_corporate_acts_insert on public.erp_corporate_acts;
  create policy tenant_isolation_erp_corporate_acts_insert
    on public.erp_corporate_acts for insert
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    );
  drop policy if exists tenant_isolation_erp_corporate_acts_update on public.erp_corporate_acts;
  create policy tenant_isolation_erp_corporate_acts_update
    on public.erp_corporate_acts for update
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    )
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    );
  drop policy if exists tenant_isolation_erp_corporate_acts_delete on public.erp_corporate_acts;
  create policy tenant_isolation_erp_corporate_acts_delete
    on public.erp_corporate_acts for delete
    using (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    );

  perform public.fn_proteger_modulo_provisionado();
  perform public.fn_erp_operacoes_declarar_secoes_lgpd();
  perform public.fn_erp_operacoes_ligar_caixa_a_fornecedor();
end
$f$;

revoke execute on function public.fn_erp_operacoes_provisionar() from public, anon, authenticated;
grant execute on function public.fn_erp_operacoes_provisionar() to service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. P1 #8 — Revoga escrita de authenticated em tabelas server-only e aplica
--    column-level SELECT sem colunas sensiveis/cifradas
-- ═══════════════════════════════════════════════════════════════════════════

do $grants_p1_8_9230$
begin
  -- 3.1 social_drive_sources (omite oauth_access_token_encrypted, oauth_refresh_token_encrypted)
  revoke all on public.social_drive_sources from anon, authenticated, service_role;
  grant select (
    id, organization_id, connected_by_user_id, account_email, token_expires_at,
    scopes, root_folder_id, root_folder_name, status, daily_limit, timezone,
    publish_slots, interleave_characters, default_targets, character_targets,
    default_tiktok_options, last_sync_at, last_sync_error, created_at, updated_at,
    default_cover_timestamp_ms, auto_append_tracking_link, low_queue_alert_threshold,
    last_low_queue_alert_at
  ) on public.social_drive_sources to authenticated;
  grant select, insert, update, delete on public.social_drive_sources to service_role;

  -- 3.2 payment_webhook_endpoints (omite path_token, secret_encrypted)
  revoke all on public.payment_webhook_endpoints from anon, authenticated, service_role;
  grant select (
    id, organization_id, name, gateway_provider, account_id, account_plan_id,
    pipeline_id, won_stage_id, send_welcome_whatsapp, welcome_template,
    is_active, events_processed, last_event_at, created_at, updated_at
  ) on public.payment_webhook_endpoints to authenticated;
  grant select, insert, update, delete on public.payment_webhook_endpoints to service_role;

  -- 3.3 payment_webhook_receipts (escrita exclusiva do servidor)
  revoke all on public.payment_webhook_receipts from anon, authenticated, service_role;
  grant select on public.payment_webhook_receipts to authenticated;
  grant select, insert, update, delete on public.payment_webhook_receipts to service_role;

  -- 3.4 channel_sessions (omite webhook_path_token, webhook_secret_encrypted, meta_token_encrypted, zernio_token_encrypted, datafy_token_encrypted)
  revoke all on public.channel_sessions from anon, authenticated, service_role;
  grant insert, update, delete on public.channel_sessions to authenticated;
  grant select (
    id, organization_id, waha_session_name, engine, status, status_reason,
    phone_number, display_name, last_health_check_at, last_status_change_at,
    consecutive_health_fails, daily_message_limit, warmup_started_at,
    warmup_completed_at, is_warmup_complete, metadata, created_at, updated_at,
    created_by, provider, meta_phone_number_id, meta_waba_id, zernio_account_id,
    wacalls_session_id, wacalls_jid, wacalls_paired_at, datafy_phone_number_id,
    datafy_waba_id, archived_at, meta_webhook_override_uri,
    meta_webhook_override_erro, meta_webhook_override_em, zernio_profile_id,
    zernio_webhook_id, zernio_credencial_da_instalacao
  ) on public.channel_sessions to authenticated;
  grant select, insert, update, delete on public.channel_sessions to service_role;
end $grants_p1_8_9230$;

drop policy if exists "tenant_isolation_social_drive_sources_write" on public.social_drive_sources;
drop policy if exists "tenant_isolation_payment_webhook_endpoints_write" on public.payment_webhook_endpoints;
drop policy if exists "tenant_isolation_payment_webhook_receipts_write" on public.payment_webhook_receipts;

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. P1 #9 — 18 tabelas tenant-aware sem fn_role_at_least:
--    5 server-only (revoga escrita de authenticated) + 13 operacionais (agent+)
-- ═══════════════════════════════════════════════════════════════════════════

-- 4.1 Server-only (5 tabelas: leitura de membros/platform admin; escrita so service_role)
do $grants_p1_9_server_only_9230$
declare
  v_tabela text;
begin
  foreach v_tabela in array array[
    'ai_agent_runs',
    'ai_invocations',
    'ai_router_decisions',
    'channel_session_warmup',
    'storage_redaction_queue'
  ]
  loop
    execute format('revoke all on public.%I from anon, authenticated, service_role', v_tabela);
    execute format('grant select on public.%I to authenticated', v_tabela);
    execute format('grant select, insert, update, delete on public.%I to service_role', v_tabela);
  end loop;
end $grants_p1_9_server_only_9230$;

drop policy if exists tenant_isolation_ai_agent_runs_all on public.ai_agent_runs;
drop policy if exists tenant_isolation_ai_agent_runs_read on public.ai_agent_runs;
create policy tenant_isolation_ai_agent_runs_read on public.ai_agent_runs
  for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

drop policy if exists tenant_isolation_ai_invocations_write on public.ai_invocations;

drop policy if exists tenant_isolation_ai_router_decisions_all on public.ai_router_decisions;
drop policy if exists tenant_isolation_ai_router_decisions_read on public.ai_router_decisions;
create policy tenant_isolation_ai_router_decisions_read on public.ai_router_decisions
  for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

drop policy if exists warmup_tenant_isolation_write on public.channel_session_warmup;

drop policy if exists tenant_isolation_storage_redaction_queue_all on public.storage_redaction_queue;
drop policy if exists tenant_isolation_storage_redaction_queue_read on public.storage_redaction_queue;
create policy tenant_isolation_storage_redaction_queue_read on public.storage_redaction_queue
  for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

-- 4.2 Operacionais (13 tabelas: leitura org/platform admin; escrita INSERT/UPDATE/DELETE exige agent+ ou platform_admin_full)
revoke all on public.contacts from anon;
drop policy if exists tenant_isolation_contacts_write on public.contacts;
drop policy if exists tenant_isolation_contacts_insert on public.contacts;
create policy tenant_isolation_contacts_insert on public.contacts
  for insert
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists tenant_isolation_contacts_update on public.contacts;
create policy tenant_isolation_contacts_update on public.contacts
  for update
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists tenant_isolation_contacts_delete on public.contacts;
create policy tenant_isolation_contacts_delete on public.contacts
  for delete
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

revoke all on public.orders from anon;
drop policy if exists orders_tenant_write on public.orders;
drop policy if exists orders_tenant_insert on public.orders;
create policy orders_tenant_insert on public.orders
  for insert
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists orders_tenant_update on public.orders;
create policy orders_tenant_update on public.orders
  for update
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists orders_tenant_delete on public.orders;
create policy orders_tenant_delete on public.orders
  for delete
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

revoke all on public.nuvemshop_products from anon;
drop policy if exists nuvemshop_products_tenant_write on public.nuvemshop_products;
drop policy if exists nuvemshop_products_tenant_insert on public.nuvemshop_products;
create policy nuvemshop_products_tenant_insert on public.nuvemshop_products
  for insert
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists nuvemshop_products_tenant_update on public.nuvemshop_products;
create policy nuvemshop_products_tenant_update on public.nuvemshop_products
  for update
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists nuvemshop_products_tenant_delete on public.nuvemshop_products;
create policy nuvemshop_products_tenant_delete on public.nuvemshop_products
  for delete
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

do $split_operacionais_9230$
declare
  v_tabela text;
begin
  foreach v_tabela in array array[
    'meta_templates',
    'demandas',
    'demanda_conversas',
    'crm_lead_scores',
    'crm_lead_risk_states',
    'crm_lead_reactivations',
    'contact_field_proposals',
    'knowledge_searches'
  ]
  loop
    execute format('revoke all on public.%I from anon', v_tabela);
    execute format('drop policy if exists tenant_isolation_%I_all on public.%I', v_tabela, v_tabela);
    execute format('drop policy if exists tenant_isolation_%I_read on public.%I', v_tabela, v_tabela);
    execute format(
      'create policy tenant_isolation_%I_read on public.%I for select using (organization_id in (select public.fn_user_org_ids()) or public.fn_is_platform_admin())',
      v_tabela, v_tabela
    );
    execute format('drop policy if exists tenant_isolation_%I_insert on public.%I', v_tabela, v_tabela);
    execute format(
      'create policy tenant_isolation_%I_insert on public.%I for insert with check (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, ''agent'')))',
      v_tabela, v_tabela
    );
    execute format('drop policy if exists tenant_isolation_%I_update on public.%I', v_tabela, v_tabela);
    execute format(
      'create policy tenant_isolation_%I_update on public.%I for update using (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, ''agent''))) with check (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, ''agent'')))',
      v_tabela, v_tabela
    );
    execute format('drop policy if exists tenant_isolation_%I_delete on public.%I', v_tabela, v_tabela);
    execute format(
      'create policy tenant_isolation_%I_delete on public.%I for delete using (public.fn_is_platform_admin_full() or (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, ''agent'')))',
      v_tabela, v_tabela
    );
  end loop;
end $split_operacionais_9230$;

revoke all on public.phone_numbers from anon;
drop policy if exists phone_numbers_isolation on public.phone_numbers;
drop policy if exists phone_numbers_read on public.phone_numbers;
create policy phone_numbers_read on public.phone_numbers
  for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );
drop policy if exists phone_numbers_insert on public.phone_numbers;
create policy phone_numbers_insert on public.phone_numbers
  for insert
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists phone_numbers_update on public.phone_numbers;
create policy phone_numbers_update on public.phone_numbers
  for update
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists phone_numbers_delete on public.phone_numbers;
create policy phone_numbers_delete on public.phone_numbers
  for delete
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

revoke all on public.idempotency_keys from anon;
drop policy if exists idempotency_tenant on public.idempotency_keys;
drop policy if exists idempotency_keys_read on public.idempotency_keys;
create policy idempotency_keys_read on public.idempotency_keys
  for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );
drop policy if exists idempotency_keys_insert on public.idempotency_keys;
create policy idempotency_keys_insert on public.idempotency_keys
  for insert
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists idempotency_keys_update on public.idempotency_keys;
create policy idempotency_keys_update on public.idempotency_keys
  for update
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists idempotency_keys_delete on public.idempotency_keys;
create policy idempotency_keys_delete on public.idempotency_keys
  for delete
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. Reaplica travas restritivas support_write_* (remove das server-only e
--    mantem nas tabelas gravaveis por authenticated)
-- ═══════════════════════════════════════════════════════════════════════════

do $f$ begin perform public.fn_aplicar_travas_de_suporte(); end $f$;

notify pgrst, 'reload schema';
