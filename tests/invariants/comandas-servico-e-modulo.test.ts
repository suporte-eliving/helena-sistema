import { randomUUID } from "node:crypto";

import { beforeAll, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_CONTACT_1, GOV_ORG, GOV_VIEWER, lastLine, seedGov, sql } from "./gov-helpers";

if (!/^deskcomm-test-db-[0-9]+$/.test(process.env.TEST_DB_CONTAINER ?? "")) {
  throw new Error("Use pnpm test:db no contêiner efêmero de invariantes.");
}

const assinatura = "public.fn_finalizar_comanda_servico(uuid,uuid,uuid,integer,uuid)";
const autenticado = (id: string) => `set role authenticated;
  set request.jwt.claims = '{"sub":"${id}","role":"authenticated"}';`;
function erro(comando: string) {
  try {
    sql(comando);
    return "";
  } catch (e) {
    return String((e as { stderr?: unknown }).stderr);
  }
}

let molde: string, semModulo: string, semModuloServico: string;
beforeAll(() => {
  seedGov();
  molde = sql(`select to_regclass('public.sales') is null, to_regclass('public.sale_items') is null;`);
  const args = `'${GOV_ORG}', '${randomUUID()}', '${randomUUID()}', 0`;
  semModulo = erro(`${autenticado(GOV_AGENT_A)} select public.fn_finalizar_comanda(${args});`);
  semModuloServico = erro(`set role service_role; select public.fn_finalizar_comanda_servico(${args}, null);`);
  sql("select public.fn_financeiro_provisionar(); select public.fn_financeiro_provisionar();");
});

function nova() {
  const venda = randomUUID(), conta = randomUUID(), forma = randomUUID(), item = randomUUID();
  sql(`
    insert into public.financial_accounts(id,organization_id,name,currency)
      values ('${conta}','${GOV_ORG}','${conta}','EUR');
    insert into public.payment_methods(id,organization_id,name,account_id)
      values ('${forma}','${GOV_ORG}','${forma}','${conta}');
    insert into public.sales(id,organization_id,number,currency,contact_id)
      values ('${venda}','${GOV_ORG}',public.fn_proximo_numero_de_comanda('${GOV_ORG}'),'EUR','${GOV_CONTACT_1}');
    set role service_role;
    insert into public.sale_items(id,organization_id,sale_id,description,unit_price_cents,total_cents,attendant_user_id,commission_percent)
      values ('${item}','${GOV_ORG}','${venda}','Item fictício',2345,2345,'${GOV_AGENT_A}',10);
  `);
  return { venda, conta, forma, item, args: `'${GOV_ORG}', '${venda}', '${forma}', 5` };
}

it("não instala tabelas no molde e cria uma só trava ao reprovisionar", () => {
  expect(molde).toBe("t|t");
  expect(semModulo).toContain("modulo_nao_instalado");
  expect(semModuloServico).toContain("modulo_nao_instalado");
  expect(sql(`select count(*) from pg_trigger
    where tgrelid='public.sale_items'::regclass and tgname='trg_comanda_proteger_item' and tgenabled='O'`)).toBe("1");
  expect(sql(`select count(*) from pg_constraint where conrelid='public.financial_entries'::regclass
    and confrelid='public.sales'::regclass and contype='f'`)).toBe("1");
});

it("só o serviço executa a entrada sem sessão e a sessão rejeita viewer", () => {
  expect(sql(`select p.prosecdef,has_function_privilege('anon',p.oid,'EXECUTE'),
      has_function_privilege('authenticated',p.oid,'EXECUTE'),has_function_privilege('service_role',p.oid,'EXECUTE')
    from pg_proc p where p.oid='${assinatura}'::regprocedure`)).toBe("f|f|f|t");
  const { args, venda } = nova();
  expect(erro(`${autenticado(GOV_VIEWER)} select public.fn_finalizar_comanda(${args})`)).toContain("comanda_forbidden");
  expect(erro(`${autenticado(GOV_AGENT_A)} select public.fn_finalizar_comanda_servico(${args},null)`))
    .toContain("fn_finalizar_comanda_servico");
  expect(sql(`select status from public.sales where id='${venda}'`)).toBe("open");
});

it.each([null, GOV_AGENT_A])("liquida em EUR com ator %s e não repete efeitos no serviço", (ator) => {
  const { args, venda, conta, item } = nova();
  const chamar = () => JSON.parse(lastLine(sql(`set role service_role;
    select public.fn_finalizar_comanda_servico(${args}, ${ator ? `'${ator}'` : "null"})::text;`))) as Record<string, unknown>;
  const primeira = chamar();
  expect(primeira).toMatchObject({
    sale_id: venda, total_cents: 2345, currency: "EUR", commissions_created: 1, ja_finalizada: false,
  });
  expect(primeira.number).toBeGreaterThan(0);
  expect(primeira.entry_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(chamar()).toEqual({ ...primeira, commissions_created: 0, ja_finalizada: true });
  expect(sql(`select id,amount_cents,currency,coalesce(created_by_user_id::text,'sem-usuario')
    from public.financial_entries where sale_id='${venda}' and account_id='${conta}'`))
    .toBe(`${primeira.entry_id}|2345|EUR|${ator ?? "sem-usuario"}`);
  expect(sql(`select points,coalesce(created_by_user_id::text,'sem-usuario') from public.loyalty_ledger where sale_id='${venda}'`))
    .toBe(`5|${ator ?? "sem-usuario"}`);
  expect(sql(`select amount_cents from public.commissions where sale_item_id='${item}'`)).toBe("234");
  expect(erro(`set role service_role; delete from public.sale_items where id='${item}'`)).toContain("comanda_fechada");
});

it("só permite ao serviço cobrar após confirmação humana, sem efeitos parciais na recusa", () => {
  const { args, venda, item } = nova();
  const agenda = randomUUID(), tipo = randomUUID();
  sql(`insert into public.calendar_event_types(id,organization_id,name,slug,default_price_cents)
        values ('${tipo}','${GOV_ORG}','Atendimento','${tipo}',2345);
      insert into public.calendar_appointments
        (id,organization_id,event_type_id,owner_user_id,contact_id,title,status,starts_at,ends_at)
        values ('${agenda}','${GOV_ORG}','${tipo}','${GOV_AGENT_A}','${GOV_CONTACT_1}','Confirmação',
                'confirmed',now()+interval '2 days',now()+interval '2 days 30 minutes');
      update public.sales set appointment_id='${agenda}' where id='${venda}';`);
  const estado = () => sql(`select v.status,a.status,
      (select count(*) from public.financial_entries where sale_id=v.id),
      (select count(*) from public.commissions where sale_item_id='${item}'),
      (select count(*) from public.loyalty_ledger where sale_id=v.id)
    from public.sales v join public.calendar_appointments a on v.appointment_id=a.id where v.id='${venda}'`);
  expect(erro(`${autenticado(GOV_AGENT_A)} select public.fn_finalizar_comanda(${args})`))
    .toContain("appointment_not_started");
  expect(estado()).toBe("open|confirmed|0|0|0");

  sql(`update public.calendar_appointments set starts_at=now()-interval '2 days',
       ends_at=now()-interval '2 days'+interval '30 minutes' where id='${agenda}'`);
  const servico = `set role service_role; select public.fn_finalizar_comanda_servico(${args},'${GOV_AGENT_A}')`;
  expect(erro(servico)).toContain("appointment_human_confirmation_required");
  expect(estado()).toBe("open|confirmed|0|0|0");

  sql(`${autenticado(GOV_AGENT_A)} update public.calendar_appointments set status='completed' where id='${agenda}'`);
  const autoria = () => sql(`select outcome_user_id,outcome_recorded_at from public.calendar_appointments where id='${agenda}'`);
  const original = autoria();
  expect(original.startsWith(GOV_AGENT_A + "|")).toBe(true);
  expect(estado()).toBe("open|completed|0|0|0");
  sql(servico);
  expect(estado()).toBe("finalized|completed|1|1|1");
  expect(autoria()).toBe(original);
});

it("protege o vínculo de empresa nas edições e deixa a cascata do pai remover seus itens", () => {
  const { venda, item } = nova();
  expect(erro(`set role service_role;
    update public.sale_items set organization_id='${randomUUID()}' where id='${item}'`)).toContain("comanda_fechada");
  sql(`set role service_role; update public.sales set status='cancelled' where id='${venda}';
       delete from public.sales where id='${venda}';`);
  expect(sql(`select count(*) from public.sale_items where id='${item}'`)).toBe("0");
});

it("preserva a FK por empresa e recusa a forma de pagamento de outra organização", () => {
  const { venda, conta } = nova();
  const outra = randomUUID(), outraConta = randomUUID(), outraForma = randomUUID();
  sql(`insert into public.organizations(id,slug,legal_name,display_name)
    values ('${outra}', 'teste-${outra}', 'Outra empresa de teste', 'Outra empresa de teste');
    insert into public.financial_accounts(id,organization_id,name,currency)
      values ('${outraConta}','${outra}','Outra conta de teste','EUR');
    insert into public.payment_methods(id,organization_id,name,account_id)
      values ('${outraForma}','${outra}','Outra forma de teste','${outraConta}')`);
  expect(erro(`update public.financial_accounts set organization_id='${outra}' where id='${conta}'`))
    .toContain("payment_methods_org_account_fkey");
  expect(erro(`set role service_role; select public.fn_finalizar_comanda_servico(
    '${GOV_ORG}', '${venda}', '${outraForma}', 0, null)`)).toContain("forma_de_pagamento_invalida");
  expect(sql(`select count(*) from public.financial_entries where sale_id='${venda}'`)).toBe("0");
  expect(sql(`select status from public.sales where id='${venda}'`)).toBe("open");
});
