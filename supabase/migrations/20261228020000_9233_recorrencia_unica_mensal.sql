-- manifest: Evita gerar a mesma recorrência duas vezes no mês após uma mudança de vencimento e confere a conta antes de lançar.
-- A série pertence ao molde. Nenhum lançamento antigo é alterado, mesmo em
-- instalações que já tenham mais de uma data para o mesmo mês.
create or replace function public.fn_financeiro_conferir_recorrencia_mensal()
returns trigger
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $f$
declare
  molde public.recurring_entries%rowtype;
  inicio date := date_trunc('month', new.entry_date::timestamp)::date;
  proximo date := (inicio + interval '1 month')::date;
begin
  -- A geração e a alteração do vencimento disputam a mesma linha. Ler o
  -- histórico depois do bloqueio permite observar a geração que acabou de concluir.
  select * into molde
    from public.recurring_entries
   where organization_id = new.organization_id and id = new.recurring_entry_id
   for update;
  if not found or not molde.is_active then
    raise exception using errcode = '23514', message = 'recorrencia_indisponivel';
  end if;

  if exists (
    select 1 from public.financial_entries
     where organization_id = new.organization_id
       and recurring_entry_id = molde.id
       and entry_date >= inicio and entry_date < proximo
  ) then
    -- O cron reconhece 23505 como ocorrência previamente gerada.
    raise exception using errcode = '23505', message = 'recorrencia_ja_gerada_no_mes';
  end if;

  -- A listagem do cron pode ter precedido a troca da conta ou do valor.
  if new.account_id is distinct from molde.account_id
     or new.currency is distinct from molde.currency
     or new.amount_cents is distinct from molde.amount_cents
     or new.direction is distinct from molde.direction
     or new.account_plan_id is distinct from molde.account_plan_id
     or new.supplier_id is distinct from molde.supplier_id
     or new.entry_date is distinct from least(inicio + (molde.day_of_month - 1), proximo - 1) then
    raise exception using errcode = '23514', message = 'recorrencia_alterada';
  end if;

  perform 1 from public.financial_accounts
   where organization_id = new.organization_id and id = molde.account_id
     and is_active and currency = molde.currency
   for share;
  if not found then
    raise exception using errcode = '23514', message = 'conta_da_recorrencia_incompativel';
  end if;

  return new;
end $f$;

revoke execute on function public.fn_financeiro_conferir_recorrencia_mensal() from public, anon, authenticated;
grant execute on function public.fn_financeiro_conferir_recorrencia_mensal() to service_role;

drop trigger if exists trg_financial_entries_recorrencia_mensal on public.financial_entries;
create trigger trg_financial_entries_recorrencia_mensal
  before insert on public.financial_entries
  for each row when (new.origin = 'recurring' and new.recurring_entry_id is not null)
  execute function public.fn_financeiro_conferir_recorrencia_mensal();
