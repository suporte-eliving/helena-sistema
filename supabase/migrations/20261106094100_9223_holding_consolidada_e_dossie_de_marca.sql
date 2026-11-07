-- manifest: Visão consolidada da Holding multi-empresa (holding_groups, holding_group_organizations, fn_holding_consolidado) e Dossiê Estratégico de Marca de 16 itens + Personagens DEC-023 na IA (organization_brand_identities, brand_characters).

-- ── 1. Grupos de Holding e Vínculo com Organizações ─────────────────────────

create table if not exists public.holding_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 120),
  slug text not null unique,
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.holding_group_organizations (
  holding_id uuid not null references public.holding_groups(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  unit_code text not null check (char_length(btrim(unit_code)) between 2 and 24),
  unit_label text not null check (char_length(btrim(unit_label)) between 2 and 120),
  theme_hex text not null default '#0EA5E9' check (theme_hex ~ '^#[0-9A-Fa-f]{6}$'),
  display_order integer not null default 1,
  is_personal_context boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (holding_id, organization_id)
);

create index if not exists idx_holding_group_orgs_org
  on public.holding_group_organizations (organization_id);

alter table public.holding_groups enable row level security;
alter table public.holding_group_organizations enable row level security;

drop policy if exists "holding_groups_read" on public.holding_groups;
create policy "holding_groups_read"
  on public.holding_groups
  for select to authenticated
  using (
    owner_user_id = auth.uid()
    or public.fn_is_platform_admin()
    or exists (
      select 1
        from public.holding_group_organizations hgo
       where hgo.holding_id = holding_groups.id
         and hgo.organization_id in (select public.fn_user_org_ids())
         and public.fn_role_at_least(hgo.organization_id, 'manager')
    )
  );

drop policy if exists "holding_groups_insert" on public.holding_groups;
create policy "holding_groups_insert"
  on public.holding_groups
  for insert to authenticated
  with check (
    owner_user_id = auth.uid()
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "holding_groups_update" on public.holding_groups;
create policy "holding_groups_update"
  on public.holding_groups
  for update to authenticated
  using (
    owner_user_id = auth.uid()
    or public.fn_is_platform_admin_full()
  )
  with check (
    owner_user_id = auth.uid()
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "holding_groups_delete" on public.holding_groups;
create policy "holding_groups_delete"
  on public.holding_groups
  for delete to authenticated
  using (
    owner_user_id = auth.uid()
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "holding_group_organizations_read" on public.holding_group_organizations;
create policy "holding_group_organizations_read"
  on public.holding_group_organizations
  for select to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

-- Helper SECURITY DEFINER estável para verificar titularidade da Holding nas policies de
-- holding_group_organizations sem ciclo de RLS (42P17) com holding_groups_read.
create or replace function public.fn_is_holding_owner(p_holding_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.holding_groups hg
     where hg.id = p_holding_id
       and hg.owner_user_id = auth.uid()
  );
$$;

revoke execute on function public.fn_is_holding_owner(uuid) from public, anon;
grant  execute on function public.fn_is_holding_owner(uuid) to authenticated, service_role;

drop policy if exists "holding_group_organizations_insert" on public.holding_group_organizations;
create policy "holding_group_organizations_insert"
  on public.holding_group_organizations
  for insert to authenticated
  with check (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
      and public.fn_is_holding_owner(holding_id)
    )
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "holding_group_organizations_update" on public.holding_group_organizations;
create policy "holding_group_organizations_update"
  on public.holding_group_organizations
  for update to authenticated
  using (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
      and public.fn_is_holding_owner(holding_id)
    )
    or public.fn_is_platform_admin_full()
  )
  with check (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
      and public.fn_is_holding_owner(holding_id)
    )
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "holding_group_organizations_delete" on public.holding_group_organizations;
create policy "holding_group_organizations_delete"
  on public.holding_group_organizations
  for delete to authenticated
  using (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
      and public.fn_is_holding_owner(holding_id)
    )
    or public.fn_is_platform_admin_full()
  );

-- ── 2. Dossiê Estratégico de Marca (16 itens) e Personagens DEC-023 ─────────

create table if not exists public.organization_brand_identities (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  purpose text,
  positioning text,
  brand_promise text,
  target_audience text,
  archetype text,
  tone_of_voice text,
  recommended_vocabulary text,
  forbidden_words text,
  key_differentials text,
  common_objections text,
  social_proof text,
  flagship_offer text,
  default_cta text,
  palette_json jsonb,
  typography_json jsonb,
  approved_at timestamptz,
  approved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.brand_characters (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid references public.ai_agents(id) on delete set null,
  code text not null check (char_length(btrim(code)) between 2 and 40),
  name text not null check (char_length(btrim(name)) between 2 and 80),
  role_title text not null check (char_length(btrim(role_title)) between 2 and 120),
  pillar text not null check (char_length(btrim(pillar)) between 2 and 120),
  tone_voice text not null check (char_length(btrim(tone_voice)) between 2 and 1200),
  catchphrases text[] not null default '{}'::text[],
  forbidden_terms text[] not null default '{}'::text[],
  discourse_rules text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, code)
);

create index if not exists idx_brand_characters_org_agent
  on public.brand_characters (organization_id, agent_id)
  where is_active = true;

alter table public.organization_brand_identities enable row level security;
alter table public.brand_characters enable row level security;

drop policy if exists "organization_brand_identities_read" on public.organization_brand_identities;
create policy "organization_brand_identities_read"
  on public.organization_brand_identities
  for select to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

drop policy if exists "organization_brand_identities_insert" on public.organization_brand_identities;
create policy "organization_brand_identities_insert"
  on public.organization_brand_identities
  for insert to authenticated
  with check (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "organization_brand_identities_update" on public.organization_brand_identities;
create policy "organization_brand_identities_update"
  on public.organization_brand_identities
  for update to authenticated
  using (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
    or public.fn_is_platform_admin_full()
  )
  with check (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "organization_brand_identities_delete" on public.organization_brand_identities;
create policy "organization_brand_identities_delete"
  on public.organization_brand_identities
  for delete to authenticated
  using (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "brand_characters_read" on public.brand_characters;
create policy "brand_characters_read"
  on public.brand_characters
  for select to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

drop policy if exists "brand_characters_insert" on public.brand_characters;
create policy "brand_characters_insert"
  on public.brand_characters
  for insert to authenticated
  with check (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "brand_characters_update" on public.brand_characters;
create policy "brand_characters_update"
  on public.brand_characters
  for update to authenticated
  using (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
    or public.fn_is_platform_admin_full()
  )
  with check (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
    or public.fn_is_platform_admin_full()
  );

drop policy if exists "brand_characters_delete" on public.brand_characters;
create policy "brand_characters_delete"
  on public.brand_characters
  for delete to authenticated
  using (
    (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'admin')
    )
    or public.fn_is_platform_admin_full()
  );

do $grants_9223$
begin
  revoke all on table public.holding_groups from anon, authenticated, service_role;
  grant select, insert, update, delete on table public.holding_groups to authenticated, service_role;

  revoke all on table public.holding_group_organizations from anon, authenticated, service_role;
  grant select, insert, update, delete on table public.holding_group_organizations to authenticated, service_role;

  revoke all on table public.organization_brand_identities from anon, authenticated, service_role;
  grant select, insert, update, delete on table public.organization_brand_identities to authenticated, service_role;

  revoke all on table public.brand_characters from anon, authenticated, service_role;
  grant select, insert, update, delete on table public.brand_characters to authenticated, service_role;
end $grants_9223$;

-- ── 3. RPC INVOKER de Consolidação da Holding ───────────────────────────────
-- SECURITY INVOKER (default): respeita integralmente a RLS das tabelas lidas
-- e exige papel `manager+` em cada empresa consolidada, excluindo contextos pessoais.

create or replace function public.fn_holding_consolidado(
  p_holding_id uuid,
  p_de date,
  p_ate date
)
returns jsonb
language plpgsql
stable
set search_path = public
as $$
declare
  v_excluidas integer := 0;
  v_ia_total bigint := 0;
  v_empresas jsonb := '[]'::jsonb;
  v_por_moeda jsonb := '{}'::jsonb;
begin
  if p_de > p_ate then
    raise exception 'Data inicial maior que a data final.' using errcode = '22023';
  end if;

  select count(*)::integer
    into v_excluidas
    from public.holding_group_organizations hgo
    join public.organizations o on o.id = hgo.organization_id
   where hgo.holding_id = p_holding_id
     and (
       (hgo.organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(hgo.organization_id, 'manager'))
       or public.fn_is_platform_admin()
     )
     and (
       hgo.is_personal_context = true
       or coalesce((o.settings->>'is_personal_context')::boolean, false) = true
     );

  with escopo as (
    select
      hgo.organization_id,
      coalesce(nullif(btrim(o.display_name), ''), nullif(btrim(o.legal_name), ''), o.slug) as organization_name,
      hgo.unit_code,
      hgo.unit_label,
      hgo.theme_hex,
      hgo.display_order,
      false as is_personal_context,
      upper(coalesce(nullif(btrim(o.currency), ''), 'BRL')) as currency
    from public.holding_group_organizations hgo
    join public.organizations o on o.id = hgo.organization_id
    where hgo.holding_id = p_holding_id
      and (
        (hgo.organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(hgo.organization_id, 'manager'))
        or public.fn_is_platform_admin()
      )
      and hgo.is_personal_context = false
      and coalesce((o.settings->>'is_personal_context')::boolean, false) = false
  ),
  numeros as (
    select
      e.*,
      (
        coalesce((
          select sum(fa.opening_balance_cents)
            from public.financial_accounts fa
           where fa.organization_id = e.organization_id
             and fa.is_active = true
             and upper(fa.currency) = e.currency
        ), 0)
        + coalesce((
          select sum(case when fe.direction = 'in' then fe.amount_cents else -fe.amount_cents end)
            from public.financial_entries fe
           where fe.organization_id = e.organization_id
             and fe.status = 'paid'
             and upper(fe.currency) = e.currency
        ), 0)
      )::bigint as saldo_contas_cents,
      coalesce((
        select sum(fe.amount_cents)
          from public.financial_entries fe
         where fe.organization_id = e.organization_id
           and fe.status = 'paid'
           and fe.direction = 'in'
           and upper(fe.currency) = e.currency
           and fe.entry_date between p_de and p_ate
      ), 0)::bigint as entradas_cents,
      coalesce((
        select sum(fe.amount_cents)
          from public.financial_entries fe
         where fe.organization_id = e.organization_id
           and fe.status = 'paid'
           and fe.direction = 'out'
           and upper(fe.currency) = e.currency
           and fe.entry_date between p_de and p_ate
      ), 0)::bigint as saidas_cents,
      coalesce(
        (public.fn_relatorio_financeiro(e.organization_id, p_de, p_ate)->>'faturado_cents')::bigint,
        0
      ) as faturado_comandas_cents,
      coalesce((
        select sum(lc.cost_cents)
          from public.llm_calls lc
         where lc.organization_id = e.organization_id
           and lc.created_at >= p_de::timestamptz
           and lc.created_at < (p_ate + 1)::timestamptz
      ), 0)::bigint as ia_cost_usd_cents
    from escopo e
  )
  select
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'organization_id', n.organization_id,
          'organization_name', n.organization_name,
          'unit_code', n.unit_code,
          'unit_label', n.unit_label,
          'theme_hex', n.theme_hex,
          'display_order', n.display_order,
          'is_personal_context', n.is_personal_context,
          'currency', n.currency,
          'saldo_contas_cents', n.saldo_contas_cents,
          'entradas_cents', n.entradas_cents,
          'saidas_cents', n.saidas_cents,
          'resultado_cents', (n.entradas_cents - n.saidas_cents),
          'faturado_comandas_cents', n.faturado_comandas_cents,
          'ia_cost_usd_cents', n.ia_cost_usd_cents
        )
        order by n.display_order asc, n.unit_code asc
      )
      from numeros n
    ), '[]'::jsonb),
    coalesce((
      select jsonb_object_agg(
        m.currency,
        jsonb_build_object(
          'saldo_contas_cents', m.saldo_contas_cents,
          'entradas_cents', m.entradas_cents,
          'saidas_cents', m.saidas_cents,
          'resultado_cents', m.resultado_cents,
          'faturado_comandas_cents', m.faturado_comandas_cents,
          'empresas_count', m.empresas_count
        )
      )
      from (
        select
          n.currency,
          sum(n.saldo_contas_cents)::bigint as saldo_contas_cents,
          sum(n.entradas_cents)::bigint as entradas_cents,
          sum(n.saidas_cents)::bigint as saidas_cents,
          sum(n.entradas_cents - n.saidas_cents)::bigint as resultado_cents,
          sum(n.faturado_comandas_cents)::bigint as faturado_comandas_cents,
          count(*)::integer as empresas_count
        from numeros n
        group by n.currency
      ) m
    ), '{}'::jsonb),
    coalesce((select sum(n.ia_cost_usd_cents) from numeros n), 0)::bigint
  into v_empresas, v_por_moeda, v_ia_total;

  return jsonb_build_object(
    'holding_id', p_holding_id,
    'de', p_de,
    'ate', p_ate,
    'excluidas_pessoais', v_excluidas,
    'ia_total_usd_cents', v_ia_total,
    'por_moeda', v_por_moeda,
    'empresas', v_empresas
  );
end;
$$;

revoke execute on function public.fn_holding_consolidado(uuid, date, date) from public, anon;
grant  execute on function public.fn_holding_consolidado(uuid, date, date) to authenticated, service_role;

select public.fn_aplicar_travas_de_suporte();

notify pgrst, 'reload schema';
