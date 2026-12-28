-- Somente sobre o clone descartável preparado por comandas-antes.sql.
-- Executar após cada aplicação do novo baseline. O rollback preserva a massa.
begin;
set local time zone 'UTC';
set local lock_timeout = '5s';
select public.fn_conferir_modulos_instalados();
do $foto$
<<foto>>
declare
  tabela text;
  total bigint;
  retrato text;
begin
  foreach tabela in array array['sales','sale_items','financial_accounts','payment_methods','financial_entries','commissions','loyalty_ledger'] loop
    execute format(
      'select count(*), encode(sha256(convert_to(jsonb_agg(to_jsonb(t) order by id)::text,''UTF8'')),''hex'')
         from public.%I t where organization_id = $1', tabela)
      into total, retrato using 'bded9235-0000-4000-8000-000000000001'::uuid;
    if retrato is null or total = 0 then
      raise exception 'faltam dados de comanda em %', tabela;
    end if;
    if not exists (select 1 from qa_comandas_9235.fotos f
                   where f.tabela = foto.tabela and f.total = foto.total and f.retrato = foto.retrato) then
      raise exception 'dados de comanda divergiram na atualização em %', tabela;
    end if;
  end loop;
end $foto$;
do $esquema$
begin
  if not exists (select 1 from public.modulos_instalados where modulo='financeiro' and estado='ativo')
     or (select count(*) from pg_trigger
         where tgrelid='public.sale_items'::regclass and tgname='trg_comanda_proteger_item'
           and tgenabled='O' and not tgisinternal) <> 1
     or (select count(*) from pg_constraint
         where conrelid='public.financial_entries'::regclass and confrelid='public.sales'::regclass
           and contype='f' and convalidated) <> 1 then
    raise exception 'módulo inativo, trava ausente ou chave estrangeira divergente';
  end if;
  if not exists (select 1 from pg_proc p
    where p.oid='public.fn_finalizar_comanda_servico(uuid,uuid,uuid,integer,uuid)'::regprocedure
      and not p.prosecdef
      and not has_function_privilege('anon',p.oid,'EXECUTE')
      and not has_function_privilege('authenticated',p.oid,'EXECUTE')
      and has_function_privilege('service_role',p.oid,'EXECUTE')) then
    raise exception 'privilégios da entrada de serviço divergiram';
  end if;
end $esquema$;

set local role authenticated;
set local request.jwt.claims = '{"sub":"bded9235-0000-4000-8000-000000000002","role":"authenticated"}';

do $validar$
declare
  novo jsonb;
  repetido jsonb;
begin
  begin
    insert into public.sale_items(organization_id,sale_id,description,unit_price_cents,total_cents)
      values ('bded9235-0000-4000-8000-000000000001','bded9235-0000-4000-8000-000000000007','Não deve entrar',100,100);
    raise exception 'a comanda anterior recebeu um item após o fechamento';
  exception when sqlstate '22023' then
    if sqlerrm <> 'comanda_fechada' then raise; end if;
  end;
  novo := public.fn_finalizar_comanda('bded9235-0000-4000-8000-000000000001','bded9235-0000-4000-8000-000000000006','bded9235-0000-4000-8000-000000000005',4);
  repetido := public.fn_finalizar_comanda('bded9235-0000-4000-8000-000000000001','bded9235-0000-4000-8000-000000000006','bded9235-0000-4000-8000-000000000005',4);
  if novo is null or repetido is null or not (novo @> '{"sale_id":"bded9235-0000-4000-8000-000000000006","total_cents":1100,"currency":"EUR","commissions_created":1,"ja_finalizada":false}'::jsonb)
     or not (repetido @> '{"sale_id":"bded9235-0000-4000-8000-000000000006","total_cents":1100,"currency":"EUR","commissions_created":0,"ja_finalizada":true}'::jsonb)
     or novo->>'entry_id' is null or novo->>'entry_id' is distinct from repetido->>'entry_id' then
    raise exception 'fechamento ou repetição da comanda aberta não confere';
  end if;
  if (select count(*) from public.financial_entries where organization_id='bded9235-0000-4000-8000-000000000001' and sale_id='bded9235-0000-4000-8000-000000000006') <> 1
     or not exists (select 1 from public.financial_entries where id=(novo->>'entry_id')::uuid
                     and organization_id='bded9235-0000-4000-8000-000000000001' and sale_id='bded9235-0000-4000-8000-000000000006' and currency='EUR'
                     and amount_cents=1100 and status='paid' and direction='in')
     or (select count(*) from public.commissions c join public.sale_items i on i.id=c.sale_item_id
           where i.sale_id='bded9235-0000-4000-8000-000000000006' and c.amount_cents=150 and c.status='pending') <> 1
     or (select count(*) from public.loyalty_ledger where sale_id='bded9235-0000-4000-8000-000000000006' and points=4) <> 1 then
    raise exception 'caixa, comissão ou fidelidade divergiram';
  end if;
end $validar$;
rollback;
select 'comandas_9235_ok';
