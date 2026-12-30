-- manifest: Projeta o saldo das contas ativas somente com baixas na mesma moeda, sem converter nem alterar lançamentos históricos.
-- 9239. A baixa em moeda divergente não representa uma conversão de câmbio.
-- Mantém as pendências e as recorrências na moeda original, além do acesso por RLS.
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
       and fe.currency = fa.currency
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
