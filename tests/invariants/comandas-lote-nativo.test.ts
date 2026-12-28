import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pausa } from "node:timers/promises";

import { beforeAll, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_CONTACT_1, GOV_CONTACT_2, GOV_MANAGER, GOV_ORG, seedGov, sql } from "./gov-helpers";

// Somente o contêiner efêmero de scripts/test-db.sh. Nenhum endereço de aplicação.
const container = process.env.TEST_DB_CONTAINER;
if (!container || !/^deskcomm-test-db-[0-9]+$/.test(container)) {
  throw new Error("Use pnpm test:db no contêiner efêmero de invariantes.");
}
const alvo: string = container;
beforeAll(() => {
  seedGov();
  // ADR-0002. Só o teste instala o módulo, por sua provisionadora real.
  sql("select public.fn_financeiro_provisionar();");
});

function sessao() {
  const p = spawn("docker", ["exec", "-i", alvo, "psql", "-X", "-qAt", "-U", "postgres",
    "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-f", "-"], { stdio: "pipe" });
  let saida = "";
  let erro = "";
  p.stdout.on("data", (s) => { saida += String(s); });
  p.stderr.on("data", (s) => { erro += String(s); });
  p.on("error", (e) => { erro += e.message; });
  p.stdin.on("error", (e) => { erro += e.message; });
  const fim = new Promise<{ codigo: number | null; saida: string; erro: string }>((resolve) => {
    p.once("close", (codigo) => resolve({ codigo, saida: saida.trim(), erro }));
  });
  return { entrada: p.stdin, fim };
}

// A passagem entre etapas depende do estado observado no servidor, não de uma pausa fixa.
async function esperar(consulta: string) {
  const limite = Date.now() + 5_000;
  do {
    if (sql(consulta).trim() === "t") return;
    await pausa(40);
  } while (Date.now() < limite);
  throw new Error("O PostgreSQL não confirmou a condição de concorrência. " + consulta);
}

function iniciar(usuario: string) {
  return `begin isolation level read committed;
    set local statement_timeout = '15s';
    set local idle_in_transaction_session_timeout = '18s';
    set local role authenticated;
    set local request.jwt.claims = '{"sub":"${usuario}","role":"authenticated"}';`;
}

let dia = 0;
function preparar() {
  const conta = randomUUID(), forma = randomUUID(), venda = randomUUID(), ag = randomUUID();
  const tipo = randomUUID(), item = randomUUID();
  dia += 1;
  sql(`
    insert into public.financial_accounts(id,organization_id,name) values ('${conta}','${GOV_ORG}','${conta}');
    insert into public.payment_methods(id,organization_id,account_id,name)
      values ('${forma}','${GOV_ORG}','${conta}','${forma}');
    insert into public.calendar_event_types(id,organization_id,name,slug,default_price_cents)
      values ('${tipo}','${GOV_ORG}','Consulta fictícia','${tipo}',1500);
    insert into public.calendar_appointments
      (id,organization_id,event_type_id,owner_user_id,contact_id,title,status,starts_at,ends_at)
      values ('${ag}','${GOV_ORG}','${tipo}','${GOV_AGENT_A}','${GOV_CONTACT_1}','Teste de lote','confirmed',
              now()-interval '${dia} days', now()-interval '${dia} days'+interval '30 minutes');
    insert into public.sales(id,organization_id,number,appointment_id,contact_id,created_by_user_id,attendant_user_id)
      values ('${venda}','${GOV_ORG}',public.fn_proximo_numero_de_comanda('${GOV_ORG}'),
              '${ag}','${GOV_CONTACT_1}','${GOV_MANAGER}','${GOV_MANAGER}');
    insert into public.sale_items(id,organization_id,sale_id,event_type_id,attendant_user_id,description,
                                  quantity,unit_price_cents,total_cents,commission_percent)
      values ('${item}','${GOV_ORG}','${venda}','${tipo}','${GOV_AGENT_A}','Consulta fictícia',1,1500,1500,10);
  `);
  const lote = (preco = "1500", atendimento: string = ag) =>
    `public.fn_finalizar_comanda_lote('${GOV_ORG}','${venda}','${forma}','${atendimento}',${preco})`;
  const manual = `public.fn_finalizar_comanda('${GOV_ORG}','${venda}','${forma}',0)`;
  return { venda, ag, tipo, item, lote, manual };
}

function resultado(venda: string) {
  return sql(`select s.status,s.total_cents,a.status,
    (select count(*) from public.financial_entries where sale_id=s.id),
    (select count(*) from public.commissions c join public.sale_items i on c.sale_item_id=i.id where i.sale_id=s.id),
    (select count(*) from public.loyalty_ledger where sale_id=s.id)
    from public.sales s join public.calendar_appointments a on a.id=s.appointment_id where s.id='${venda}'`);
}

it("mantém a RPC no papel da sessão e fecha sem dar ao agente escrita no catálogo", () => {
  const { venda, item, tipo, lote } = preparar();
  expect(sql(`select p.prosecdef,has_function_privilege('anon',p.oid,'EXECUTE'),
    has_function_privilege('authenticated',p.oid,'EXECUTE') from pg_proc p
    where p.oid='public.fn_finalizar_comanda_lote(uuid,uuid,uuid,uuid,bigint)'::regprocedure`)).toBe("f|f|t");
  const semEscrita = sql(`${iniciar(GOV_AGENT_A)}
    with alterada as (update public.calendar_event_types set default_price_cents=2200 where id='${tipo}' returning id)
    select count(*) from alterada; rollback;`);
  expect(semEscrita.split(/\r?\n/)).toContain("0");
  sql(`${iniciar(GOV_AGENT_A)} select ${lote()}; commit;`);
  expect(resultado(venda)).toBe("finalized|1500|completed|1|1|0");
  expect(sql(`select attendant_user_id,amount_cents from public.commissions where sale_item_id='${item}'`))
    .toBe(`${GOV_AGENT_A}|150`);
});

it("também atende o compromisso já concluído e ainda não faturado", () => {
  const { venda, ag, lote } = preparar();
  sql(`${iniciar(GOV_MANAGER)}
    update public.calendar_appointments set status='completed' where id='${ag}';
    commit;`);
  expect(sql(`select status,outcome_user_id from public.calendar_appointments where id='${ag}'`))
    .toBe(`completed|${GOV_MANAGER}`);
  sql(`${iniciar(GOV_MANAGER)} select ${lote()}; commit;`);
  expect(resultado(venda)).toBe("finalized|1500|completed|1|1|0");
});

it.each([
  "futuro", "cancelado", "faltou", "pendente", "contato", "tipo", "atendente", "quantidade", "valor unitário",
  "valor da linha", "segundo item", "nenhum item", "desconto do item", "desconto da venda", "preço alterado",
  "preço removido", "preço antigo", "preço nulo", "outro atendimento",
] as const)("rejeita a mudança de elegibilidade sem lançar nada — %s", (caso) => {
  const { venda, ag, tipo, item, lote } = preparar();
  const alteracoes: Record<typeof caso, string> = {
    futuro: `update public.calendar_appointments set starts_at=now()+interval '1 day',ends_at=now()+interval '2 days' where id='${ag}'`,
    cancelado: `update public.calendar_appointments set status='cancelled',cancelled_at=now() where id='${ag}'`,
    faltou: `${iniciar(GOV_MANAGER)} update public.calendar_appointments set status='no_show' where id='${ag}'; commit;`,
    pendente: `update public.calendar_appointments set status='pending' where id='${ag}'`,
    contato: `update public.sales set contact_id='${GOV_CONTACT_2}' where id='${venda}'`,
    tipo: `update public.sale_items set event_type_id=null where id='${item}'`,
    atendente: `update public.sale_items set attendant_user_id='${GOV_MANAGER}' where id='${item}'`,
    quantidade: `update public.sale_items set quantity=2 where id='${item}'`,
    "valor unitário": `update public.sale_items set unit_price_cents=1499 where id='${item}'`,
    "valor da linha": `update public.sale_items set total_cents=1499 where id='${item}'`,
    "segundo item": `insert into public.sale_items(organization_id,sale_id,description,unit_price_cents,total_cents)
      values ('${GOV_ORG}','${venda}','Extra',10,10)`,
    "nenhum item": `delete from public.sale_items where id='${item}'`,
    "desconto do item": `update public.sale_items set discount_cents=1 where id='${item}'`,
    "desconto da venda": `update public.sales set discount_cents=1 where id='${venda}'`,
    "preço alterado": `update public.calendar_event_types set default_price_cents=1900 where id='${tipo}'`,
    "preço removido": `update public.calendar_event_types set default_price_cents=null where id='${tipo}'`,
    "preço antigo": "", "preço nulo": "", "outro atendimento": "",
  };
  if (alteracoes[caso]) sql(alteracoes[caso]);
  const antes = resultado(venda);
  if (caso === "faltou") expect(antes.split("|")[2]).toBe("no_show");
  const chamada = lote(caso === "preço antigo" ? "1499" : caso === "preço nulo" ? "null" : "1500",
    caso === "outro atendimento" ? randomUUID() : ag);
  sql(`${iniciar(GOV_AGENT_A)}
    do $validar$
    begin
      perform ${chamada};
      raise exception 'faturamento indevido';
    exception when sqlstate '22023' then
      if sqlerrm <> 'agendamento_indisponivel' then raise; end if;
    end $validar$;
    commit;`);
  expect(resultado(venda)).toBe(antes);
});

it("uma finalização manual simultânea ganha a disputa do lote sem receita nem comissão duplicada", async () => {
  const { venda, manual, lote } = preparar();
  const origem = "manual-" + venda, destino = "lote-" + venda;
  const a = sessao();
  let b: ReturnType<typeof sessao> | undefined;
  try {
    a.entrada.write(`${iniciar(GOV_MANAGER)}
      select ${manual}->>'total_cents'; set local application_name='${origem}';\n`);
    await esperar(`select exists(select 1 from pg_stat_activity
      where application_name='${origem}' and state='idle in transaction');`);
    b = sessao();
    b.entrada.end(`${iniciar(GOV_AGENT_A)}
      set local application_name='${destino}'; select ${lote()}->>'ja_finalizada'; commit;\n`);
    await esperar(`select exists(select 1 from pg_stat_activity a, pg_stat_activity b
      where a.application_name='${origem}' and b.application_name='${destino}'
        and a.pid <> b.pid and a.pid = any(pg_blocking_pids(b.pid)));`);
    a.entrada.end("commit;\n");
    const [r1, r2] = await Promise.all([a.fim, b.fim]);
    expect(r1.codigo, r1.erro).toBe(0);
    expect(r1.saida).toBe("1500");
    expect(r2.codigo, r2.erro).toBe(0);
    expect(r2.saida).toBe("true");
    expect(resultado(venda)).toBe("finalized|1500|completed|1|1|0");
  } finally {
    if (!a.entrada.writableEnded) a.entrada.end();
    if (b && !b.entrada.writableEnded) b.entrada.end();
    await Promise.all([a.fim, b?.fim]);
  }
});
