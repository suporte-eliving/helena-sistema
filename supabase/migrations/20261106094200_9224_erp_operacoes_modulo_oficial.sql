-- manifest: Módulo oficial erp_operacoes sob demanda (ADR-0002): fn_erp_operacoes_provisionar cria as 7 tabelas de retaguarda operacional (erp_suppliers, erp_tax_obligations, erp_contracts, erp_assets, erp_deliveries, erp_corporate_partners, erp_corporate_acts) com RLS por papel, declara seções LGPD por fn_erp_operacoes_declarar_secoes_lgpd, liga supplier_id do caixa por fn_erp_operacoes_ligar_caixa_a_fornecedor e disponibiliza fn_erp_obrigacao_provisionar_ou_pagar compilando sem as tabelas (D7).

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. SEÇÕES LGPD DO MÓDULO `erp_operacoes` (ADR-0002 D8)
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.fn_erp_operacoes_declarar_secoes_lgpd()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  if to_regclass('public.erp_suppliers') is null then
    return;
  end if;

  insert into public.modulo_secoes_lgpd
    (modulo, tabela, ligacao, colunas, colunas_rotulo, colunas_redigidas, colunas_agora)
  values
    (
      'erp_operacoes',
      'erp_suppliers',
      'organization_id = $1 and contact_id = $2',
      array['email', 'phone', 'pix_key', 'bank_info', 'notes'],
      array['legal_name'],
      '{}'::text[],
      array['updated_at']
    ),
    (
      'erp_operacoes',
      'erp_contracts',
      'organization_id = $1 and contact_id = $2',
      array['notes', 'document_url'],
      array['counterparty_name'],
      '{}'::text[],
      array['updated_at']
    ),
    (
      'erp_operacoes',
      'erp_deliveries',
      'organization_id = $1 and contact_id = $2',
      array['notes', 'tracking_code'],
      '{}'::text[],
      '{}'::text[],
      array['updated_at']
    )
  on conflict (modulo, tabela) do update
    set ligacao = excluded.ligacao,
        colunas = excluded.colunas,
        colunas_rotulo = excluded.colunas_rotulo,
        colunas_redigidas = excluded.colunas_redigidas,
        colunas_agora = excluded.colunas_agora;
end $f$;

revoke execute on function public.fn_erp_operacoes_declarar_secoes_lgpd() from public, anon, authenticated;
grant execute on function public.fn_erp_operacoes_declarar_secoes_lgpd() to service_role;

comment on function public.fn_erp_operacoes_declarar_secoes_lgpd() is
  'Declara as seções de LGPD de erp_operacoes (erp_suppliers, erp_contracts, erp_deliveries) em modulo_secoes_lgpd (ADR-0002 D8).';

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. LIGAÇÕES DE FK TARDIAS DO CAIXA PARA FORNECEDORES (FORA DO CORPO D4)
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.fn_erp_operacoes_ligar_caixa_a_fornecedor()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
begin
  if to_regclass('public.erp_suppliers') is null then
    return;
  end if;

  if to_regclass('public.financial_entries') is not null and not exists (
    select 1
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid
       and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and c.conrelid = 'public.financial_entries'::regclass
       and c.confrelid = 'public.erp_suppliers'::regclass
       and a.attname = 'supplier_id'
  ) then
    alter table public.financial_entries
      drop constraint if exists erp_operacoes_financial_entries_supplier_id_fkey,
      add constraint erp_operacoes_financial_entries_supplier_id_fkey
      foreign key (supplier_id) references public.erp_suppliers(id) on delete set null;
  end if;

  if to_regclass('public.recurring_entries') is not null and not exists (
    select 1
      from pg_constraint c
      join pg_attribute a
        on a.attrelid = c.conrelid
       and a.attnum = any (c.conkey)
     where c.contype = 'f'
       and c.conrelid = 'public.recurring_entries'::regclass
       and c.confrelid = 'public.erp_suppliers'::regclass
       and a.attname = 'supplier_id'
  ) then
    alter table public.recurring_entries
      drop constraint if exists erp_operacoes_recurring_entries_supplier_id_fkey,
      add constraint erp_operacoes_recurring_entries_supplier_id_fkey
      foreign key (supplier_id) references public.erp_suppliers(id) on delete set null;
  end if;
end $f$;

revoke execute on function public.fn_erp_operacoes_ligar_caixa_a_fornecedor() from public, anon, authenticated;
grant execute on function public.fn_erp_operacoes_ligar_caixa_a_fornecedor() to service_role;

comment on function public.fn_erp_operacoes_ligar_caixa_a_fornecedor() is
  'Conecta financial_entries.supplier_id e recurring_entries.supplier_id a erp_suppliers(id) quando o módulo erp_operacoes está instalado.';

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. PROVISIONADORA OFICIAL `fn_erp_operacoes_provisionar()` (ADR-0002 D2/D4/D5)
-- ═══════════════════════════════════════════════════════════════════════════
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

  -- RLS por papel (#1906: create policy quebrado em duas linhas)
  alter table public.erp_suppliers enable row level security;
  revoke all on public.erp_suppliers from anon;
  drop policy if exists tenant_isolation_erp_suppliers_all on public.erp_suppliers;
  drop policy if exists tenant_isolation_erp_suppliers_read on public.erp_suppliers;
  create policy tenant_isolation_erp_suppliers_read
    on public.erp_suppliers for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_suppliers_write on public.erp_suppliers;
  create policy tenant_isolation_erp_suppliers_write
    on public.erp_suppliers for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_tax_obligations enable row level security;
  revoke all on public.erp_tax_obligations from anon;
  drop policy if exists tenant_isolation_erp_tax_obligations_all on public.erp_tax_obligations;
  drop policy if exists tenant_isolation_erp_tax_obligations_read on public.erp_tax_obligations;
  create policy tenant_isolation_erp_tax_obligations_read
    on public.erp_tax_obligations for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_tax_obligations_write on public.erp_tax_obligations;
  create policy tenant_isolation_erp_tax_obligations_write
    on public.erp_tax_obligations for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_contracts enable row level security;
  revoke all on public.erp_contracts from anon;
  drop policy if exists tenant_isolation_erp_contracts_all on public.erp_contracts;
  drop policy if exists tenant_isolation_erp_contracts_read on public.erp_contracts;
  create policy tenant_isolation_erp_contracts_read
    on public.erp_contracts for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_contracts_write on public.erp_contracts;
  create policy tenant_isolation_erp_contracts_write
    on public.erp_contracts for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_assets enable row level security;
  revoke all on public.erp_assets from anon;
  drop policy if exists tenant_isolation_erp_assets_all on public.erp_assets;
  drop policy if exists tenant_isolation_erp_assets_read on public.erp_assets;
  create policy tenant_isolation_erp_assets_read
    on public.erp_assets for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_assets_write on public.erp_assets;
  create policy tenant_isolation_erp_assets_write
    on public.erp_assets for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_deliveries enable row level security;
  revoke all on public.erp_deliveries from anon;
  drop policy if exists tenant_isolation_erp_deliveries_all on public.erp_deliveries;
  drop policy if exists tenant_isolation_erp_deliveries_read on public.erp_deliveries;
  create policy tenant_isolation_erp_deliveries_read
    on public.erp_deliveries for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_deliveries_write on public.erp_deliveries;
  create policy tenant_isolation_erp_deliveries_write
    on public.erp_deliveries for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'manager'))
    );

  alter table public.erp_corporate_partners enable row level security;
  revoke all on public.erp_corporate_partners from anon;
  drop policy if exists tenant_isolation_erp_corporate_partners_all on public.erp_corporate_partners;
  drop policy if exists tenant_isolation_erp_corporate_partners_read on public.erp_corporate_partners;
  create policy tenant_isolation_erp_corporate_partners_read
    on public.erp_corporate_partners for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_corporate_partners_write on public.erp_corporate_partners;
  create policy tenant_isolation_erp_corporate_partners_write
    on public.erp_corporate_partners for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
      public.fn_is_platform_admin_full()
      or (organization_id in (select public.fn_user_org_ids())
          and public.fn_role_at_least(organization_id, 'admin'))
    );

  alter table public.erp_corporate_acts enable row level security;
  revoke all on public.erp_corporate_acts from anon;
  drop policy if exists tenant_isolation_erp_corporate_acts_all on public.erp_corporate_acts;
  drop policy if exists tenant_isolation_erp_corporate_acts_read on public.erp_corporate_acts;
  create policy tenant_isolation_erp_corporate_acts_read
    on public.erp_corporate_acts for select
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin());
  drop policy if exists tenant_isolation_erp_corporate_acts_write on public.erp_corporate_acts;
  create policy tenant_isolation_erp_corporate_acts_write
    on public.erp_corporate_acts for all
    using (organization_id in (select public.fn_user_org_ids())
           or public.fn_is_platform_admin_full())
    with check (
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

comment on function public.fn_erp_operacoes_provisionar() is
  'Provisiona o schema do módulo oficial erp_operacoes (ADR-0002 D2/D4/D5): fornecedores, obrigações fiscais, contratos, ativos/licenças, entregas e quadro/atos societários.';

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. LANÇAMENTO ATÔMICO DE OBRIGAÇÃO NO CAIXA (ADR-0002 D7)
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.fn_erp_obrigacao_provisionar_ou_pagar(
  p_org uuid,
  p_obligation_id uuid,
  p_account_id uuid,
  p_pagar_agora boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $f$
declare
  v_ob record;
  v_entry_id uuid;
  v_account_currency text;
  v_novo_status_ob text;
  v_novo_status_entry text;
begin
  if auth.uid() is null or not public.fn_role_at_least(p_org, 'manager') then
    raise exception 'operacoes_forbidden' using errcode = '42501';
  end if;

  if to_regclass('public.erp_tax_obligations') is null then
    raise exception 'modulo_nao_instalado' using errcode = 'P0001',
      hint = 'O módulo erp_operacoes não está instalado nesta instalação.';
  end if;

  select currency
    into v_account_currency
    from public.financial_accounts
   where id = p_account_id
     and organization_id = p_org
     and is_active = true;

  if not found then
    raise exception 'conta_financeira_invalida' using errcode = '22023';
  end if;

  execute $q$
    select id,
           organization_id,
           supplier_id,
           account_plan_id,
           financial_entry_id,
           title,
           obligation_type,
           competence_month,
           due_date,
           amount_cents,
           currency,
           status
      from public.erp_tax_obligations
     where id = $1
       and organization_id = $2
     for update
  $q$ into v_ob using p_obligation_id, p_org;

  if v_ob.id is null then
    raise exception 'obrigacao_nao_encontrada' using errcode = 'P0002';
  end if;

  if v_ob.status = 'cancelada' then
    raise exception 'obrigacao_cancelada' using errcode = '22023';
  end if;

  if v_ob.status = 'paga' then
    return jsonb_build_object(
      'obligation_id', v_ob.id,
      'financial_entry_id', v_ob.financial_entry_id,
      'status', 'paga',
      'ja_paga', true
    );
  end if;

  if v_ob.amount_cents <= 0 then
    raise exception 'valor_obrigacao_invalido' using errcode = '22023';
  end if;

  if v_ob.account_plan_id is not null and not exists (
    select 1
      from public.account_plans
     where id = v_ob.account_plan_id
       and organization_id = p_org
       and is_active = true
  ) then
    raise exception 'plano_de_contas_invalido' using errcode = '22023';
  end if;

  if v_ob.financial_entry_id is not null then
    if p_pagar_agora then
      update public.financial_entries
         set status = 'paid',
             paid_at = now(),
             account_id = p_account_id
       where id = v_ob.financial_entry_id
         and organization_id = p_org
         and status = 'pending';

      execute $q$
        update public.erp_tax_obligations
           set status = 'paga',
               paid_at = now(),
               updated_at = now()
         where id = $1
           and organization_id = $2
      $q$ using v_ob.id, p_org;

      return jsonb_build_object(
        'obligation_id', v_ob.id,
        'financial_entry_id', v_ob.financial_entry_id,
        'status', 'paga'
      );
    end if;

    return jsonb_build_object(
      'obligation_id', v_ob.id,
      'financial_entry_id', v_ob.financial_entry_id,
      'status', v_ob.status,
      'ja_provisionada', true
    );
  end if;

  v_novo_status_entry := case when p_pagar_agora then 'paid' else 'pending' end;
  v_novo_status_ob := case when p_pagar_agora then 'paga' else 'provisionada' end;

  insert into public.financial_entries (
    organization_id,
    account_id,
    account_plan_id,
    supplier_id,
    direction,
    amount_cents,
    currency,
    description,
    entry_date,
    competence_date,
    due_date,
    status,
    paid_at,
    origin,
    created_by_user_id
  )
  values (
    p_org,
    p_account_id,
    v_ob.account_plan_id,
    v_ob.supplier_id,
    'out',
    v_ob.amount_cents,
    coalesce(v_account_currency, v_ob.currency, 'BRL'),
    format('Obrigação fiscal: %s', v_ob.title),
    case when p_pagar_agora then current_date else v_ob.due_date end,
    v_ob.competence_month,
    v_ob.due_date,
    v_novo_status_entry,
    case when p_pagar_agora then now() else null end,
    'manual',
    auth.uid()
  )
  returning id into v_entry_id;

  execute $q$
    update public.erp_tax_obligations
       set status = $1,
           financial_entry_id = $2,
           paid_at = case when $3 then now() else paid_at end,
           updated_at = now()
     where id = $4
       and organization_id = $5
  $q$ using v_novo_status_ob, v_entry_id, p_pagar_agora, v_ob.id, p_org;

  return jsonb_build_object(
    'obligation_id', v_ob.id,
    'financial_entry_id', v_entry_id,
    'status', v_novo_status_ob
  );
end $f$;

revoke execute on function public.fn_erp_obrigacao_provisionar_ou_pagar(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function public.fn_erp_obrigacao_provisionar_ou_pagar(uuid, uuid, uuid, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
