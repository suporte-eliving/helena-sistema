import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

// A RPC é exclusiva do serviço. Um pagamento anterior do contato não é prova
// de origem de outro ganho. Cada caso só usa o Postgres da suíte e reverte a
// própria transação, sem contato com gateway, fila ou provedor de mensagens.
const rpc = "public.fn_crm_ganho_por_recebimento";
const assinatura = rpc + "(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,bigint,text,numeric,jsonb)";

describe("9246 — ganho financeiro e evento da comanda", () => {
  it("mantém a função invocadora e os recibos protegidos por empresa", () => {
    const saida = sql(`
      begin;
      do $guarda$
      declare f regprocedure := '${assinatura}'::regprocedure;
      begin
        if has_function_privilege('anon',f,'EXECUTE') or has_function_privilege('authenticated',f,'EXECUTE')
           or not has_function_privilege('service_role',f,'EXECUTE')
           or (select prosecdef from pg_proc where oid=f)
           or not (select relrowsecurity from pg_class where oid='public.payment_webhook_receipts'::regclass)
        then raise exception 'ACL da RPC ou RLS do recibo divergente'; end if;
        if exists (
          select from (values ('anon'),('authenticated')) as perfis(papel)
          cross join (values ('lead_won_event_id'),('lead_won_pending')) as campos(campo)
          where has_column_privilege(papel::name,'public.payment_webhook_receipts',campo,'INSERT')
             or has_column_privilege(papel::name,'public.payment_webhook_receipts',campo,'UPDATE')
        ) then raise exception 'edição pública de vínculo financeiro'; end if;
        if not exists (
          select from pg_index where indexrelid='public.payment_webhook_receipts_org_ganho_idx'::regclass
            and indisunique and indisvalid and indrelid='public.payment_webhook_receipts'::regclass
        ) then raise exception 'falta a unicidade do vínculo'; end if;
      end;
      $guarda$;
      select 'CONTRATO_9246_OK';
      rollback;
    `);
    expect(saida).toContain("CONTRATO_9246_OK");
  });

  it.each(["anon", "authenticated"] as const)("recusa a execução por %s", (papel) => {
    const saida = sql(`
      begin;
      set local role ${papel};
      do $recusa$
      begin
        begin
          perform ${rpc}(
            gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
            gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
            now(),1225,'BRL',500,'{}'::jsonb
          );
          raise exception 'A sessão conseguiu executar a RPC';
        exception when insufficient_privilege then
          perform set_config('teste9246.recusa',sqlstate,true);
        end;
      end;
      $recusa$;
      reset role;
      select 'RECUSA_9246:'||current_setting('teste9246.recusa',true);
      rollback;
    `);
    expect(saida).toContain("RECUSA_9246:42501");
  });

  it("mantém a origem do evento sob 14 recusas, reversão, repetição e ganho manual posterior", () => {
    const saida = sql(`
      begin;
      set local statement_timeout = '15s';
      set local lock_timeout = '1s';
      set local timezone = 'UTC';
      -- Tudo criado na própria transação. Nenhum identificador anterior é consultado como amostra.
      set local role service_role;
      set local "request.jwt.claims" = '{"role":"service_role"}';
      do $casos$
      declare
        a uuid := gen_random_uuid();
        b uuid := gen_random_uuid();
        cc uuid := gen_random_uuid();
        can uuid := gen_random_uuid();
        cli uuid := gen_random_uuid();
        pp uuid := gen_random_uuid();
        ini uuid := gen_random_uuid();
        fim uuid := gen_random_uuid();
        neg uuid := gen_random_uuid();
        ent uuid := gen_random_uuid();
        rec uuid := gen_random_uuid();
        rec2 uuid := gen_random_uuid();
        ev uuid;
        visto uuid;
        versao timestamptz;
        cfg jsonb := '{"comanda_no_ganho":false,"fields":[]}'::jsonb;
        info jsonb;
        teste text;
        casos int := 0;
      begin
        insert into public.organizations (id,slug,legal_name,display_name,status,currency)
          values (a,'hml-a-'||left(a::text,8),'Ensaio A','Ensaio A','active','BRL'),
                 (b,'hml-b-'||left(b::text,8),'Ensaio B','Ensaio B','active','BRL');
        insert into public.financial_accounts (id,organization_id,name,currency)
          values (cc,a,'Entrada fictícia','BRL');
        insert into public.contacts (id,organization_id,name)
          values (cli,a,'Ensaio interno 9246');
        insert into public.crm_pipelines (id,organization_id,name,slug,settings)
          values (pp,a,'Ensaio de ganho','ensaio-9246',cfg);
        insert into public.crm_stages (id,organization_id,pipeline_id,slug,name,position,is_won)
          values (ini,a,pp,'entrada','Entrada',1,false),(fim,a,pp,'final','Final',2,true);
        insert into public.crm_leads (id,organization_id,pipeline_id,stage_id,contact_id,title,value_cents,currency)
          values (neg,a,pp,ini,cli,'Teste de ganho por recebimento',0,'BRL')
          returning updated_at into versao;
        insert into public.payment_webhook_endpoints
          (id,organization_id,name,gateway_provider,path_token,account_id,pipeline_id,won_stage_id,send_welcome_whatsapp)
          values (can,a,'Canal de prova','generic','qa-'||can::text,cc,pp,fim,false);
        insert into public.payment_webhook_receipts
          (id,organization_id,endpoint_id,gateway_provider,external_charge_id,amount_cents,currency)
          values (rec,a,can,'generic','ensaio-1',1225,'BRL'),(rec2,a,can,'generic','ensaio-2',1225,'BRL');
        insert into public.financial_entries
          (id,organization_id,account_id,direction,status,origin,amount_cents,currency,paid_at,
           entry_date,competence_date,due_date)
          values (ent,a,cc,'in','paid','manual',1225,'BRL',now(),current_date,current_date,current_date);
        perform set_config('helena.ganho_alvo','preexistente',true);
        perform set_config('helena.ganho_evento','preexistente',true);

        foreach teste in array array['empresa','versao','moeda','valor','recibo','entrada','etapa',
          'canal','contato','cfg','ativado','comanda','bloqueado','conta_inativa'] loop
          begin
            if teste = 'ativado' then
              update public.crm_pipelines set settings=cfg||'{"comanda_no_ganho":true}'::jsonb
                where organization_id=a and id=pp;
            elsif teste = 'comanda' then
              insert into public.crm_lead_links (organization_id,lead_id,target_kind,link_kind,target_id)
                values (a,neg,'order','comanda_no_ganho',gen_random_uuid());
            elsif teste = 'bloqueado' then
              update public.contacts set is_blocked=true,blocked_at=now() where id=cli and organization_id=a;
            elsif teste = 'conta_inativa' then
              update public.financial_accounts set is_active=false where organization_id=a and id=cc;
            end if;
            info := public.fn_crm_ganho_por_recebimento(
              case when teste='empresa' then b else a end,
              case when teste='canal' then gen_random_uuid() else can end,
              case when teste='recibo' then gen_random_uuid() else rec end,
              case when teste='entrada' then gen_random_uuid() else ent end,
              neg, case when teste='contato' then gen_random_uuid() else cli end,
              pp, case when teste='etapa' then ini else fim end,
              case when teste='versao' then versao-interval '1 second' else versao end,
              case when teste='valor' then 1226 else 1225 end,
              case when teste='moeda' then 'USD' else 'BRL' end,
              500, case when teste='cfg' then '{}'::jsonb else cfg end);
            if info is not null
               or not exists (select from public.crm_leads where id=neg and organization_id=a and status='open' and value_cents=0)
               or exists (select from public.event_log where organization_id=a and entity_id=neg and event_type='lead.won')
               or exists (select from public.payment_webhook_receipts where organization_id=a and (lead_won_pending or lead_won_event_id is not null or financial_entry_id is not null))
            then raise exception 'negativa inválida em %',teste; end if;
            raise sqlstate 'Q9246'; -- isola as preparações negativas em subtransações
          exception when sqlstate 'Q9246' then casos := casos+1;
          end;
        end loop;
        if casos <> 14 then raise exception 'negativas incompletas'; end if;

        begin
          info := public.fn_crm_ganho_por_recebimento(a,can,rec,ent,neg,cli,pp,fim,versao,1225,'BRL',500,cfg);
          if info->>'status' is distinct from 'won' then raise exception 'ganho pré-reversão recusado'; end if;
          raise sqlstate 'Q9246';
        exception when sqlstate 'Q9246' then null;
        end;
        if not exists (select from public.crm_leads where id=neg and status='open' and value_cents=0)
           or exists (select from public.event_log where organization_id=a and event_type='lead.won')
           or exists (select from public.payment_webhook_receipts where organization_id=a and
             (lead_won_pending or lead_won_event_id is not null or financial_entry_id is not null))
        then raise exception 'ganho revertido deixou efeito parcial'; end if;

        info := public.fn_crm_ganho_por_recebimento(a,can,rec,ent,neg,cli,pp,fim,versao,1225,'BRL',500,cfg);
        if info is distinct from jsonb_build_object('id',neg,'stage_id',fim,'status','won','currency','BRL','value_cents',1225)
           or current_setting('helena.ganho_alvo',true) is distinct from 'preexistente'
           or current_setting('helena.ganho_evento',true) is distinct from 'preexistente'
        then raise exception 'resposta inexata ou resíduo de contexto'; end if;
        select lead_won_event_id into strict ev from public.payment_webhook_receipts
          where id=rec and organization_id=a and endpoint_id=can and contact_id=cli and lead_id=neg
            and financial_entry_id=ent and lead_won_pending and not welcome_sent;
        if ev is null or not exists (
          select from public.event_log where id=ev and organization_id=a and entity_id=neg and event_type='lead.won'
            and payload-'service_origin'=jsonb_build_object('lead_id',neg,'value_cents',1225)
            and metadata-'emitted_at'='{}'::jsonb
        ) then raise exception 'vínculo do evento ou conteúdo indevido'; end if;
        update public.payment_webhook_receipts set lead_won_pending=false
          where organization_id=a and id=rec and lead_won_event_id=ev;
        -- Reabertura. Mesmo recibo ou outro recibo tentando reaproveitar a baixa não fecham o negócio.
        update public.crm_leads set stage_id=ini where id=neg and organization_id=a returning updated_at into versao;
        foreach visto in array array[rec,rec2] loop
          if public.fn_crm_ganho_por_recebimento(a,can,visto,ent,neg,cli,pp,fim,versao,1225,'BRL',500,cfg) is not null
          then raise exception 'reprocessamento alterou o negócio'; end if;
        end loop;
        if not exists (select from public.crm_leads where id=neg and status='open')
        then raise exception 'reabertura perdida'; end if;

        -- A outra vitória é manual e legítima apesar de valores, motivo e instante idênticos.
        update public.crm_pipelines set settings=cfg||'{"comanda_no_ganho":true}'::jsonb where id=pp;
        update public.crm_leads set stage_id=fim,won_reason='Pagamento confirmado automaticamente'
          where id=neg and organization_id=a;
        select id into strict visto from public.event_log
          where organization_id=a and entity_id=neg and event_type='lead.won' and id<>ev;
        if current_setting('helena.ganho_evento',true) is distinct from 'preexistente'
           or exists (select from public.payment_webhook_receipts where organization_id=a and lead_won_event_id=visto)
           or not exists (select from public.payment_webhook_receipts where organization_id=a and lead_won_event_id=ev and not lead_won_pending)
           or (select count(*) from public.financial_entries where organization_id=a)<>1
           or not exists (select from public.financial_entries where organization_id=a and id=ent and amount_cents=1225 and status='paid')
        then raise exception 'origem indevida ou pagamento alterado'; end if;
        perform set_config('teste9246.concluido',casos::text,true);
      end;
      $casos$;
      reset role;
      select 'RECEBIMENTO_9246:'||current_setting('teste9246.concluido',true);
      rollback;
    `);
    expect(saida).toContain("RECEBIMENTO_9246:14");
  });
});
