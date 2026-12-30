-- manifest: Impede baixa sem lançamento conciliado e troca silenciosa de moeda na integração entre Operações e Caixa.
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
     and is_active = true
   for share;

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

  if v_ob.currency is null or v_account_currency is distinct from v_ob.currency then
    raise exception 'moeda_obrigacao_divergente' using errcode = '22023';
  end if;

  if v_ob.status in ('paga', 'provisionada') and v_ob.financial_entry_id is null then
    raise exception 'vinculo_financeiro_inconsistente' using errcode = 'P0001';
  end if;

  if v_ob.status = 'paga' then
    if not exists (
      select 1 from public.financial_entries
       where id = v_ob.financial_entry_id and organization_id = p_org
         and status = 'paid' and direction = 'out'
         and currency = v_ob.currency and amount_cents = v_ob.amount_cents
    ) then
      raise exception 'vinculo_financeiro_inconsistente' using errcode = 'P0001';
    end if;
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
    -- A repetição da provisão também precisa de um lançamento válido.
    perform 1 from public.financial_entries
     where id = v_ob.financial_entry_id
       and organization_id = p_org
       and status = 'pending'
       and direction = 'out'
       and amount_cents = v_ob.amount_cents
       and currency = v_ob.currency
     for update;
    if not found then
      raise exception 'vinculo_financeiro_inconsistente' using errcode = 'P0001';
    end if;

    if p_pagar_agora then
      update public.financial_entries
         set status = 'paid',
             paid_at = now(),
             account_id = p_account_id
       where id = v_ob.financial_entry_id
         and organization_id = p_org
         and status = 'pending';
      if not found then
        raise exception 'vinculo_financeiro_inconsistente' using errcode = 'P0001';
      end if;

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
    v_ob.currency,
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
