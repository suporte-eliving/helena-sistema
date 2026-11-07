-- manifest: Evolução aditiva do financeiro gerencial: código e grupo DRE em account_plans, competência/vencimento/fornecedor em financial_entries e recurring_entries, tabela financial_budgets com RLS/grants explícitos e RPCs INVOKER fn_dre_gerencial, fn_orcado_vs_realizado e fn_fluxo_caixa_projetado separadas por moeda.

-- ─── 1. Extensão aditiva das tabelas financeiras existentes (ZERO recriação) ───

alter table public.account_plans
  add column if not exists code text;

alter table public.account_plans
  add column if not exists dre_group text not null default 'despesas_fixas';

-- Planos de entrada existentes sem classificação explícita nascem em Receita Bruta.
update public.account_plans
   set dre_group = 'receita_bruta'
 where direction = 'in'
   and dre_group = 'despesas_fixas';

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'account_plans_dre_group_check'
       and conrelid = 'public.account_plans'::regclass
  ) then
    alter table public.account_plans
      add constraint account_plans_dre_group_check
      check (
        dre_group in (
          'receita_bruta',
          'deducoes_impostos',
          'custos_variaveis',
          'despesas_pessoal',
          'despesas_comerciais',
          'despesas_fixas',
          'resultado_financeiro',
          'impostos_lucro',
          'investimentos_societario'
        )
      );
  end if;
end $$;

alter table public.financial_entries
  add column if not exists competence_date date,
  add column if not exists due_date date,
  add column if not exists supplier_id uuid;

create index if not exists financial_entries_org_competencia_idx
  on public.financial_entries (organization_id, coalesce(competence_date, entry_date));

create index if not exists financial_entries_org_status_vencimento_idx
  on public.financial_entries (organization_id, status, coalesce(due_date, entry_date));

alter table public.recurring_entries
  add column if not exists supplier_id uuid;

-- ─── 2. Orçamento mensal por plano de contas (financial_budgets) ──────────────

create table if not exists public.financial_budgets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  account_plan_id uuid not null references public.account_plans(id) on delete cascade,
  period_month date not null check (extract(day from period_month) = 1),
  currency text not null default 'BRL' check (char_length(currency) = 3),
  budget_cents bigint not null check (budget_cents >= 0),
  owner_user_id uuid references auth.users(id) on delete set null,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint financial_budgets_org_plano_mes_moeda_key
    unique (organization_id, account_plan_id, period_month, currency)
);

create index if not exists financial_budgets_org_mes_idx
  on public.financial_budgets (organization_id, period_month);

alter table public.financial_budgets enable row level security;

drop policy if exists tenant_isolation_financial_budgets_read on public.financial_budgets;
create policy tenant_isolation_financial_budgets_read
  on public.financial_budgets
  for select
  using (
    organization_id in (select public.fn_user_org_ids())
    or public.fn_is_platform_admin()
  );

drop policy if exists tenant_isolation_financial_budgets_insert on public.financial_budgets;
create policy tenant_isolation_financial_budgets_insert
  on public.financial_budgets
  for insert
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

drop policy if exists tenant_isolation_financial_budgets_update on public.financial_budgets;
create policy tenant_isolation_financial_budgets_update
  on public.financial_budgets
  for update
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

drop policy if exists tenant_isolation_financial_budgets_delete on public.financial_budgets;
create policy tenant_isolation_financial_budgets_delete
  on public.financial_budgets
  for delete
  using (
    public.fn_is_platform_admin_full()
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

do $grants_9222$
begin
  revoke all on table public.financial_budgets from anon, authenticated, service_role;
  grant select, insert, update, delete on table public.financial_budgets to authenticated, service_role;
end $grants_9222$;

-- ─── 3. RPC INVOKER: DRE Gerencial (Competência ou Caixa, separado por moeda) ─

create or replace function public.fn_dre_gerencial(
  p_org uuid,
  p_de date,
  p_ate date,
  p_regime text default 'competencia'
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with base as (
    select fe.id,
           fe.direction,
           fe.amount_cents,
           fe.currency,
           fe.sale_id,
           fe.account_plan_id,
           ap.code as plan_code,
           coalesce(
             ap.name,
             case
               when fe.sale_id is not null and fe.direction = 'in' then 'Vendas / Comandas'
               when fe.direction = 'in' then 'Entradas sem plano de contas'
               else 'Saídas sem plano de contas'
             end
           ) as plan_name,
           coalesce(
             ap.dre_group,
             case when fe.direction = 'in' then 'receita_bruta' else 'despesas_fixas' end
           ) as dre_group,
           (fe.account_plan_id is null and fe.sale_id is null) as sem_plano
      from public.financial_entries fe
      left join public.account_plans ap
        on ap.id = fe.account_plan_id
       and ap.organization_id = p_org
     where fe.organization_id = p_org
       and (
         case
           when p_regime = 'caixa' then
             fe.status = 'paid'
             and coalesce(fe.paid_at::date, fe.entry_date) between p_de and p_ate
           else
             fe.status in ('paid', 'pending')
             and coalesce(fe.competence_date, fe.entry_date) between p_de and p_ate
         end
       )
  ),
  moedas as (
    select distinct currency as moeda from base
  ),
  por_grupo_moeda as (
    select b.currency as moeda,
           b.dre_group,
           sum(
             case
               when b.dre_group in ('receita_bruta', 'resultado_financeiro') then
                 case when b.direction = 'in' then b.amount_cents else -b.amount_cents end
               else
                 case when b.direction = 'out' then b.amount_cents else -b.amount_cents end
             end
           )::bigint as valor_cents
      from base b
     group by b.currency, b.dre_group
  ),
  por_plano_moeda as (
    select b.currency as moeda,
           b.account_plan_id,
           b.plan_code,
           b.plan_name,
           b.dre_group,
           b.sem_plano,
           count(*)::int as quantidade,
           sum(
             case
               when b.dre_group in ('receita_bruta', 'resultado_financeiro') then
                 case when b.direction = 'in' then b.amount_cents else -b.amount_cents end
               else
                 case when b.direction = 'out' then b.amount_cents else -b.amount_cents end
             end
           )::bigint as total_cents
      from base b
     group by b.currency, b.account_plan_id, b.plan_code, b.plan_name, b.dre_group, b.sem_plano
  ),
  cascata_moeda as (
    select m.moeda,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'receita_bruta'), 0)::bigint as receita_bruta_cents,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'deducoes_impostos'), 0)::bigint as deducoes_impostos_cents,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'custos_variaveis'), 0)::bigint as custos_variaveis_cents,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'despesas_pessoal'), 0)::bigint as despesas_pessoal_cents,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'despesas_comerciais'), 0)::bigint as despesas_comerciais_cents,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'despesas_fixas'), 0)::bigint as despesas_fixas_cents,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'resultado_financeiro'), 0)::bigint as resultado_financeiro_cents,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'impostos_lucro'), 0)::bigint as impostos_lucro_cents,
           coalesce((select g.valor_cents from por_grupo_moeda g where g.moeda = m.moeda and g.dre_group = 'investimentos_societario'), 0)::bigint as investimentos_societario_cents,
           coalesce((select count(*) from base b where b.currency = m.moeda and b.sem_plano), 0)::int as sem_plano_qtd,
           coalesce((select sum(b.amount_cents) from base b where b.currency = m.moeda and b.sem_plano), 0)::bigint as sem_plano_cents
      from moedas m
  )
  select jsonb_build_object(
    'de', p_de,
    'ate', p_ate,
    'regime', case when p_regime = 'caixa' then 'caixa' else 'competencia' end,
    'por_moeda', coalesce((
      select jsonb_object_agg(
        c.moeda,
        jsonb_build_object(
          'receita_bruta_cents', c.receita_bruta_cents,
          'deducoes_impostos_cents', c.deducoes_impostos_cents,
          'receita_liquida_cents', (c.receita_bruta_cents - c.deducoes_impostos_cents),
          'custos_variaveis_cents', c.custos_variaveis_cents,
          'margem_contribuicao_cents', (c.receita_bruta_cents - c.deducoes_impostos_cents - c.custos_variaveis_cents),
          'despesas_pessoal_cents', c.despesas_pessoal_cents,
          'despesas_comerciais_cents', c.despesas_comerciais_cents,
          'despesas_fixas_cents', c.despesas_fixas_cents,
          'ebitda_cents', (
            c.receita_bruta_cents
            - c.deducoes_impostos_cents
            - c.custos_variaveis_cents
            - c.despesas_pessoal_cents
            - c.despesas_comerciais_cents
            - c.despesas_fixas_cents
          ),
          'resultado_financeiro_cents', c.resultado_financeiro_cents,
          'impostos_lucro_cents', c.impostos_lucro_cents,
          'lucro_liquido_cents', (
            c.receita_bruta_cents
            - c.deducoes_impostos_cents
            - c.custos_variaveis_cents
            - c.despesas_pessoal_cents
            - c.despesas_comerciais_cents
            - c.despesas_fixas_cents
            + c.resultado_financeiro_cents
            - c.impostos_lucro_cents
          ),
          'investimentos_societario_cents', c.investimentos_societario_cents,
          'geracao_caixa_liquida_cents', (
            c.receita_bruta_cents
            - c.deducoes_impostos_cents
            - c.custos_variaveis_cents
            - c.despesas_pessoal_cents
            - c.despesas_comerciais_cents
            - c.despesas_fixas_cents
            + c.resultado_financeiro_cents
            - c.impostos_lucro_cents
            - c.investimentos_societario_cents
          ),
          'sem_plano_qtd', c.sem_plano_qtd,
          'sem_plano_cents', c.sem_plano_cents,
          'por_plano', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'account_plan_id', pm.account_plan_id,
                'code', pm.plan_code,
                'name', pm.plan_name,
                'dre_group', pm.dre_group,
                'sem_plano', pm.sem_plano,
                'quantidade', pm.quantidade,
                'total_cents', pm.total_cents
              )
              order by pm.dre_group asc, abs(pm.total_cents) desc, pm.plan_name asc
            )
            from por_plano_moeda pm
            where pm.moeda = c.moeda
          ), '[]'::jsonb)
        )
      )
      from cascata_moeda c
    ), '{}'::jsonb)
  );
$$;

revoke execute on function public.fn_dre_gerencial(uuid, date, date, text) from public, anon;
grant  execute on function public.fn_dre_gerencial(uuid, date, date, text) to authenticated, service_role;

-- ─── 4. RPC INVOKER: Orçado × Realizado Mensal por Plano de Contas ────────────

create or replace function public.fn_orcado_vs_realizado(
  p_org uuid,
  p_mes date
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with janela as (
    select date_trunc('month', p_mes)::date as inicio,
           (date_trunc('month', p_mes) + interval '1 month - 1 day')::date as fim
  ),
  moeda_org as (
    select coalesce((select o.currency from public.organizations o where o.id = p_org), 'BRL') as padrao
  ),
  planos as (
    select ap.id, ap.code, ap.name, ap.direction, ap.dre_group, ap.is_active
      from public.account_plans ap
     where ap.organization_id = p_org
  ),
  orcamentos as (
    select fb.id,
           fb.account_plan_id,
           fb.currency,
           fb.budget_cents,
           fb.notes
      from public.financial_budgets fb
      cross join janela j
     where fb.organization_id = p_org
       and fb.period_month = j.inicio
  ),
  movimentos as (
    select fe.currency,
           fe.account_plan_id,
           fe.direction,
           fe.status,
           fe.amount_cents,
           fe.sale_id
      from public.financial_entries fe
      cross join janela j
     where fe.organization_id = p_org
       and fe.status in ('paid', 'pending')
       and coalesce(fe.competence_date, fe.entry_date) between j.inicio and j.fim
  ),
  moedas as (
    select currency as moeda from orcamentos
    union
    select currency as moeda from movimentos
    union
    select padrao as moeda from moeda_org
  ),
  realizado_plano as (
    select mv.currency as moeda,
           mv.account_plan_id,
           coalesce(sum(case when mv.status = 'paid' then mv.amount_cents else 0 end), 0)::bigint as paid_cents,
           coalesce(sum(case when mv.status = 'pending' then mv.amount_cents else 0 end), 0)::bigint as pending_cents
      from movimentos mv
     where mv.account_plan_id is not null
     group by mv.currency, mv.account_plan_id
  ),
  linhas_moeda as (
    select m.moeda,
           p.id as account_plan_id,
           p.code,
           p.name,
           p.direction,
           p.dre_group,
           o.id as budget_id,
           coalesce(o.budget_cents, 0)::bigint as budget_cents,
           coalesce(rp.paid_cents, 0)::bigint as paid_cents,
           coalesce(rp.pending_cents, 0)::bigint as pending_cents,
           (coalesce(rp.paid_cents, 0) + coalesce(rp.pending_cents, 0))::bigint as realized_cents,
           o.notes
      from moedas m
      cross join planos p
      left join orcamentos o
        on o.account_plan_id = p.id
       and o.currency = m.moeda
      left join realizado_plano rp
        on rp.account_plan_id = p.id
       and rp.moeda = m.moeda
     where p.is_active
        or o.id is not null
        or coalesce(rp.paid_cents, 0) > 0
        or coalesce(rp.pending_cents, 0) > 0
  )
  select jsonb_build_object(
    'mes', (select inicio from janela),
    'por_moeda', coalesce((
      select jsonb_object_agg(
        m.moeda,
        jsonb_build_object(
          'orcado_entradas_cents', coalesce((select sum(l.budget_cents) from linhas_moeda l where l.moeda = m.moeda and l.direction = 'in'), 0),
          'realizado_entradas_cents', coalesce((select sum(l.realized_cents) from linhas_moeda l where l.moeda = m.moeda and l.direction = 'in'), 0),
          'pago_entradas_cents', coalesce((select sum(l.paid_cents) from linhas_moeda l where l.moeda = m.moeda and l.direction = 'in'), 0),
          'orcado_saidas_cents', coalesce((select sum(l.budget_cents) from linhas_moeda l where l.moeda = m.moeda and l.direction = 'out'), 0),
          'realizado_saidas_cents', coalesce((select sum(l.realized_cents) from linhas_moeda l where l.moeda = m.moeda and l.direction = 'out'), 0),
          'pago_saidas_cents', coalesce((select sum(l.paid_cents) from linhas_moeda l where l.moeda = m.moeda and l.direction = 'out'), 0),
          'sem_plano_qtd', coalesce((select count(*) from movimentos mv where mv.currency = m.moeda and mv.account_plan_id is null and mv.sale_id is null), 0),
          'sem_plano_cents', coalesce((select sum(mv.amount_cents) from movimentos mv where mv.currency = m.moeda and mv.account_plan_id is null and mv.sale_id is null), 0),
          'linhas', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'account_plan_id', l.account_plan_id,
                'code', l.code,
                'name', l.name,
                'direction', l.direction,
                'dre_group', l.dre_group,
                'budget_id', l.budget_id,
                'budget_cents', l.budget_cents,
                'paid_cents', l.paid_cents,
                'pending_cents', l.pending_cents,
                'realized_cents', l.realized_cents,
                'notes', l.notes
              )
              order by l.direction asc, l.dre_group asc, coalesce(l.code, ''), l.name asc
            )
            from linhas_moeda l
            where l.moeda = m.moeda
          ), '[]'::jsonb)
        )
      )
      from moedas m
    ), '{}'::jsonb)
  );
$$;

revoke execute on function public.fn_orcado_vs_realizado(uuid, date) from public, anon;
grant  execute on function public.fn_orcado_vs_realizado(uuid, date) to authenticated, service_role;

-- ─── 5. RPC INVOKER: Fluxo de Caixa Projetado (30 / 60 / 90 dias, sem dupla contagem) ─

create or replace function public.fn_fluxo_caixa_projetado(
  p_org uuid,
  p_dias integer default 30
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with params as (
    select current_date as hoje,
           (current_date + least(greatest(coalesce(p_dias, 30), 1), 180))::date as fim,
           least(greatest(coalesce(p_dias, 30), 1), 180)::int as dias
  ),
  contas_liquidez as (
    select fa.id,
           fa.name,
           fa.kind,
           fa.currency,
           (
             fa.opening_balance_cents
             + coalesce(
                 sum(
                   case
                     when fe.id is null then 0
                     when fe.direction = 'in' then fe.amount_cents
                     else -fe.amount_cents
                   end
                 ),
                 0
               )
           )::bigint as saldo_atual_cents
      from public.financial_accounts fa
      left join public.financial_entries fe
        on fe.account_id = fa.id
       and fe.organization_id = p_org
       and fe.status = 'paid'
     where fa.organization_id = p_org
       and fa.is_active = true
     group by fa.id, fa.name, fa.kind, fa.currency, fa.opening_balance_cents
  ),
  pendencias as (
    select fe.id,
           fe.currency,
           fe.direction,
           fe.amount_cents,
           coalesce(fe.description, 'Lançamento pendente') as titulo,
           coalesce(fe.due_date, fe.entry_date) as vencimento,
           'pending_entry'::text as origem
      from public.financial_entries fe
     where fe.organization_id = p_org
       and fe.status = 'pending'
  ),
  meses_horizonte as (
    select gs::date as mes_ref
      from params p,
           lateral generate_series(
             date_trunc('month', p.hoje)::date,
             date_trunc('month', p.fim)::date,
             interval '1 month'
           ) as gs
  ),
  recorrencias_futuras as (
    select r.id,
           r.currency,
           r.direction,
           r.amount_cents,
           r.name as titulo,
           make_date(
             extract(year from mh.mes_ref)::int,
             extract(month from mh.mes_ref)::int,
             least(
               r.day_of_month,
               extract(day from (mh.mes_ref + interval '1 month - 1 day'))::int
             )
           ) as vencimento,
           'recurring_forecast'::text as origem
      from public.recurring_entries r
      cross join meses_horizonte mh
      cross join params p
     where r.organization_id = p_org
       and r.is_active = true
       and not exists (
         select 1
           from public.financial_entries fe
          where fe.organization_id = p_org
            and fe.recurring_entry_id = r.id
            and date_trunc('month', fe.entry_date) = mh.mes_ref
       )
  ),
  eventos_horizonte as (
    select pd.currency,
           pd.direction,
           pd.amount_cents,
           pd.titulo,
           pd.vencimento,
           pd.origem
      from pendencias pd
      cross join params p
     where pd.vencimento between p.hoje and p.fim
    union all
    select rf.currency,
           rf.direction,
           rf.amount_cents,
           rf.titulo,
           rf.vencimento,
           rf.origem
      from recorrencias_futuras rf
      cross join params p
     where rf.vencimento > p.hoje
       and rf.vencimento <= p.fim
  ),
  moedas as (
    select currency as moeda from contas_liquidez
    union
    select currency as moeda from pendencias
    union
    select currency as moeda from eventos_horizonte
  ),
  calendario as (
    select d::date as dia
      from params p,
           lateral generate_series(p.hoje, p.fim, interval '1 day') as d
  ),
  fluxo_diario as (
    select m.moeda,
           c.dia,
           coalesce((
             select sum(eh.amount_cents)
               from eventos_horizonte eh
              where eh.currency = m.moeda
                and eh.vencimento = c.dia
                and eh.direction = 'in'
           ), 0)::bigint as entradas_cents,
           coalesce((
             select sum(eh.amount_cents)
               from eventos_horizonte eh
              where eh.currency = m.moeda
                and eh.vencimento = c.dia
                and eh.direction = 'out'
           ), 0)::bigint as saidas_cents
      from moedas m
      cross join calendario c
  ),
  curva_diaria as (
    select fd.moeda,
           fd.dia,
           fd.entradas_cents,
           fd.saidas_cents,
           (
             coalesce((select sum(cs.saldo_atual_cents) from contas_liquidez cs where cs.currency = fd.moeda), 0)
             + sum(fd.entradas_cents - fd.saidas_cents) over (
                 partition by fd.moeda
                 order by fd.dia asc
                 rows between unbounded preceding and current row
               )
           )::bigint as saldo_projetado_cents
      from fluxo_diario fd
  ),
  ponto_critico as (
    select distinct on (cd.moeda)
           cd.moeda,
           cd.saldo_projetado_cents as menor_saldo_cents,
           cd.dia as data_menor_saldo
      from curva_diaria cd
     order by cd.moeda, cd.saldo_projetado_cents asc, cd.dia asc
  )
  select jsonb_build_object(
    'hoje', (select hoje from params),
    'ate', (select fim from params),
    'dias', (select dias from params),
    'por_moeda', coalesce((
      select jsonb_object_agg(
        m.moeda,
        jsonb_build_object(
          'saldo_atual_cents', coalesce((select sum(cs.saldo_atual_cents) from contas_liquidez cs where cs.currency = m.moeda), 0),
          'entradas_previstas_cents', coalesce((select sum(eh.amount_cents) from eventos_horizonte eh where eh.currency = m.moeda and eh.direction = 'in'), 0),
          'saidas_previstas_cents', coalesce((select sum(eh.amount_cents) from eventos_horizonte eh where eh.currency = m.moeda and eh.direction = 'out'), 0),
          'saldo_final_projetado_cents', coalesce((
            select cd.saldo_projetado_cents
              from curva_diaria cd
              cross join params p
             where cd.moeda = m.moeda
               and cd.dia = p.fim
          ), 0),
          'menor_saldo_projetado_cents', coalesce((select pc.menor_saldo_cents from ponto_critico pc where pc.moeda = m.moeda), 0),
          'data_menor_saldo', (select pc.data_menor_saldo from ponto_critico pc where pc.moeda = m.moeda),
          'vencidas_receber_cents', coalesce((
            select sum(pd.amount_cents)
              from pendencias pd
              cross join params p
             where pd.currency = m.moeda
               and pd.vencimento < p.hoje
               and pd.direction = 'in'
          ), 0),
          'vencidas_pagar_cents', coalesce((
            select sum(pd.amount_cents)
              from pendencias pd
              cross join params p
             where pd.currency = m.moeda
               and pd.vencimento < p.hoje
               and pd.direction = 'out'
          ), 0),
          'vencidas_qtd', coalesce((
            select count(*)
              from pendencias pd
              cross join params p
             where pd.currency = m.moeda
               and pd.vencimento < p.hoje
          ), 0),
          'contas', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', cs.id,
                'name', cs.name,
                'kind', cs.kind,
                'saldo_atual_cents', cs.saldo_atual_cents
              )
              order by cs.saldo_atual_cents desc, cs.name asc
            )
            from contas_liquidez cs
            where cs.currency = m.moeda
          ), '[]'::jsonb),
          'proximos_eventos', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'vencimento', t.vencimento,
                'titulo', t.titulo,
                'direction', t.direction,
                'amount_cents', t.amount_cents,
                'origem', t.origem
              )
              order by t.vencimento asc, t.amount_cents desc
            )
            from (
              select *
                from eventos_horizonte eh
               where eh.currency = m.moeda
               order by eh.vencimento asc, eh.amount_cents desc
               limit 50
            ) t
          ), '[]'::jsonb),
          'serie_diaria', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'dia', cd.dia,
                'entradas_cents', cd.entradas_cents,
                'saidas_cents', cd.saidas_cents,
                'saldo_projetado_cents', cd.saldo_projetado_cents
              )
              order by cd.dia asc
            )
            from curva_diaria cd
            where cd.moeda = m.moeda
          ), '[]'::jsonb)
        )
      )
      from moedas m
    ), '{}'::jsonb)
  );
$$;

revoke execute on function public.fn_fluxo_caixa_projetado(uuid, integer) from public, anon;
grant  execute on function public.fn_fluxo_caixa_projetado(uuid, integer) to authenticated, service_role;

-- ─── 6. FKs Compostas Multi-Tenant nas Tabelas Financeiras (23503 nativo) ────
do $fks_org_9222$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'financial_accounts_org_id_key'
       and conrelid = 'public.financial_accounts'::regclass
  ) then
    alter table public.financial_accounts
      add constraint financial_accounts_org_id_key
      unique (organization_id, id);
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conname = 'account_plans_org_id_key'
       and conrelid = 'public.account_plans'::regclass
  ) then
    alter table public.account_plans
      add constraint account_plans_org_id_key
      unique (organization_id, id);
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conname = 'financial_entries_org_account_fkey'
       and conrelid = 'public.financial_entries'::regclass
  ) then
    alter table public.financial_entries
      add constraint financial_entries_org_account_fkey
      foreign key (organization_id, account_id)
      references public.financial_accounts (organization_id, id);
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conname = 'financial_entries_org_plan_fkey'
       and conrelid = 'public.financial_entries'::regclass
  ) then
    alter table public.financial_entries
      add constraint financial_entries_org_plan_fkey
      foreign key (organization_id, account_plan_id)
      references public.account_plans (organization_id, id);
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conname = 'financial_budgets_org_plan_fkey'
       and conrelid = 'public.financial_budgets'::regclass
  ) then
    alter table public.financial_budgets
      add constraint financial_budgets_org_plan_fkey
      foreign key (organization_id, account_plan_id)
      references public.account_plans (organization_id, id)
      on delete cascade;
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conname = 'payment_methods_org_account_fkey'
       and conrelid = 'public.payment_methods'::regclass
  ) then
    alter table public.payment_methods
      add constraint payment_methods_org_account_fkey
      foreign key (organization_id, account_id)
      references public.financial_accounts (organization_id, id);
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conname = 'recurring_entries_org_account_fkey'
       and conrelid = 'public.recurring_entries'::regclass
  ) then
    alter table public.recurring_entries
      add constraint recurring_entries_org_account_fkey
      foreign key (organization_id, account_id)
      references public.financial_accounts (organization_id, id);
  end if;

  if not exists (
    select 1
      from pg_constraint
     where conname = 'recurring_entries_org_plan_fkey'
       and conrelid = 'public.recurring_entries'::regclass
  ) then
    alter table public.recurring_entries
      add constraint recurring_entries_org_plan_fkey
      foreign key (organization_id, account_plan_id)
      references public.account_plans (organization_id, id);
  end if;
end $fks_org_9222$;

-- Travas restritivas de suporte sobre a nova tabela (idempotente).
do $f$ begin perform public.fn_aplicar_travas_de_suporte(); end $f$;

notify pgrst, 'reload schema';
