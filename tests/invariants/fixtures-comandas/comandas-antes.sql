-- Exclusivamente no banco descartável de scripts/test-update-com-dados.sh.
-- Preparar uma vez, antes de aplicar o baseline de atualização.
begin;
set local time zone 'UTC';
set local lock_timeout = '5s';
create schema qa_comandas_9235;
revoke all on schema qa_comandas_9235 from public, anon, authenticated, service_role;
create table qa_comandas_9235.fotos(tabela text primary key, total bigint not null, retrato text not null);

do $instalar$
begin
  if to_regclass('public.sales') is null then
    perform public.fn_financeiro_provisionar();
  end if;
  if to_regclass('public.sale_items') is null then
    raise exception 'faltam itens após instalar o módulo financeiro';
  end if;
end $instalar$;

-- O clone pode ter as tabelas antes de conhecer o registro de módulos.
-- A atualização deve reconhecer o legado sem apagar sua venda.
insert into auth.users(id,email)
  values ('bded9235-0000-4000-8000-000000000002','comandas-9235@update-com-dados.test');
insert into public.organizations(id,slug,legal_name,display_name)
  values ('bded9235-0000-4000-8000-000000000001','teste-comandas-9235','Organização de teste de comandas','Comandas 9235');
insert into public.user_organizations(user_id,organization_id,role,accepted_at)
  values ('bded9235-0000-4000-8000-000000000002','bded9235-0000-4000-8000-000000000001','manager',now());
insert into public.contacts(id,organization_id,display_name)
  values ('bded9235-0000-4000-8000-000000000003','bded9235-0000-4000-8000-000000000001','Contato de teste de comandas');
insert into public.financial_accounts(id,organization_id,name,currency)
  values ('bded9235-0000-4000-8000-000000000004','bded9235-0000-4000-8000-000000000001','Caixa de teste EUR','EUR');
insert into public.payment_methods(id,organization_id,name,account_id)
  values ('bded9235-0000-4000-8000-000000000005','bded9235-0000-4000-8000-000000000001','Forma de teste EUR','bded9235-0000-4000-8000-000000000004');

set local role authenticated;
set local request.jwt.claims = '{"sub":"bded9235-0000-4000-8000-000000000002","role":"authenticated"}';
insert into public.sales(id,organization_id,number,currency,discount_cents,contact_id,created_by_user_id)
  values ('bded9235-0000-4000-8000-000000000006','bded9235-0000-4000-8000-000000000001',1,'EUR',100,'bded9235-0000-4000-8000-000000000003','bded9235-0000-4000-8000-000000000002'),
         ('bded9235-0000-4000-8000-000000000007','bded9235-0000-4000-8000-000000000001',2,'EUR',100,'bded9235-0000-4000-8000-000000000003','bded9235-0000-4000-8000-000000000002'),
         ('bded9235-0000-4000-8000-000000000008','bded9235-0000-4000-8000-000000000001',3,'EUR',100,'bded9235-0000-4000-8000-000000000003','bded9235-0000-4000-8000-000000000002');
insert into public.sale_items(organization_id,sale_id,description,unit_price_cents,total_cents,
                              attendant_user_id,commission_percent)
  select 'bded9235-0000-4000-8000-000000000001',s.id,'Serviço de teste',1200,1200,'bded9235-0000-4000-8000-000000000002',12.50
    from public.sales s where s.organization_id='bded9235-0000-4000-8000-000000000001';
select public.fn_finalizar_comanda('bded9235-0000-4000-8000-000000000001','bded9235-0000-4000-8000-000000000007','bded9235-0000-4000-8000-000000000005',4);
select public.fn_finalizar_comanda('bded9235-0000-4000-8000-000000000001','bded9235-0000-4000-8000-000000000008','bded9235-0000-4000-8000-000000000005',4);
select public.fn_estornar_comanda('bded9235-0000-4000-8000-000000000001','bded9235-0000-4000-8000-000000000008','Estorno fictício de atualização');
reset role;

do $confere$
begin
  if (select count(*) from public.sales where organization_id='bded9235-0000-4000-8000-000000000001' and status='open') <> 1
     or (select count(*) from public.sales where organization_id='bded9235-0000-4000-8000-000000000001' and status='finalized') <> 2
     or (select count(*) from public.financial_entries where organization_id='bded9235-0000-4000-8000-000000000001') <> 3
     or (select count(*) from public.commissions where organization_id='bded9235-0000-4000-8000-000000000001') <> 2
     or (select count(*) from public.loyalty_ledger where organization_id='bded9235-0000-4000-8000-000000000001') <> 3 then
    raise exception 'massa de comandas não contém os efeitos esperados';
  end if;
end $confere$;
do $foto$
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
    insert into qa_comandas_9235.fotos values (tabela, total, retrato);
  end loop;
end $foto$;
commit;
select 'comandas_9235_preparadas';
