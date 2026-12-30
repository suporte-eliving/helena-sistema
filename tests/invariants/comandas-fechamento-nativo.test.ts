import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pausa } from "node:timers/promises";

import { beforeAll, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_CONTACT_1, GOV_MANAGER, GOV_ORG, seedGov, sql } from "./gov-helpers";

// Somente o contêiner efêmero de scripts/test-db.sh. Nenhum endereço de aplicação.
const container = process.env.TEST_DB_CONTAINER;
if (!container || !/^deskcomm-test-db-[0-9]+$/.test(container)) {
  throw new Error("Use pnpm test:db no contêiner efêmero de invariantes.");
}
const alvo: string = container;
beforeAll(() => {
  seedGov();
  // ADR-0002. Só o teste instala o módulo, por sua provisionadora real.
  sql("select public.fn_financeiro_provisionar(); select public.fn_financeiro_provisionar();");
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

function inserir(venda: string, item: string, preco = 1200) {
  return `insert into public.sale_items
    (organization_id,sale_id,id,description,quantity,unit_price_cents,total_cents,attendant_user_id,commission_percent)
    values ('${GOV_ORG}','${venda}','${item}','Serviço fictício',1,${preco},${preco},'${GOV_AGENT_A}',12.50)`;
}

function nova({ vazia = false, preco = 1200, desconto = 0, ativa = true, moeda = "BRL" } = {}) {
  const venda = randomUUID(), conta = randomUUID(), forma = randomUUID(), item = randomUUID();
  sql(`
    insert into public.financial_accounts(id,organization_id,name,currency,is_active)
      values ('${conta}','${GOV_ORG}','${conta}','${moeda}',${ativa});
    insert into public.payment_methods(id,organization_id,name,account_id)
      values ('${forma}','${GOV_ORG}','${forma}','${conta}');
    insert into public.sales(id,organization_id,number,currency,discount_cents,contact_id,created_by_user_id)
      values ('${venda}','${GOV_ORG}',public.fn_proximo_numero_de_comanda('${GOV_ORG}'),
              'BRL',${desconto},'${GOV_CONTACT_1}','${GOV_AGENT_A}');
    ${vazia ? "" : inserir(venda, item, preco) + ";"}
  `);
  const fechar = `public.fn_finalizar_comanda('${GOV_ORG}','${venda}','${forma}',3)`;
  const estornar = `public.fn_estornar_comanda('${GOV_ORG}','${venda}','Teste local de estorno')`;
  return { venda, conta, forma, item, fechar, estornar };
}

function estados(venda: string) {
  return sql(`select status,total_cents,
    (select count(*) from public.sale_items where sale_id=s.id),
    (select count(*) from public.financial_entries where sale_id=s.id),
    (select count(*) from public.commissions c join public.sale_items i on i.id=c.sale_item_id where i.sale_id=s.id),
    (select count(*) from public.loyalty_ledger where sale_id=s.id)
    from public.sales s where id='${venda}';`);
}

function executar(comando: string, ator: string = GOV_AGENT_A) {
  return sql(`${iniciar(ator)} ${comando}; commit;`);
}

function rejeitar(comando: string, motivo: string) {
  let erro = "";
  try {
    executar(comando);
  } catch (e) {
    erro = String((e as { stderr?: unknown }).stderr);
  }
  expect(erro).toContain(motivo);
}

it.each([
  ["sem itens", { vazia: true }, "comanda_sem_valor"],
  ["item gratuito", { preco: 0 }, "comanda_sem_valor"],
  ["desconto integral", { desconto: 1200 }, "comanda_sem_valor"],
  ["conta inativa", { ativa: false }, "conta_inativa_ou_invalida"],
  ["conta de outra moeda", { moeda: "USD" }, "moeda_da_conta_divergente"],
] as const)("recusa e não movimenta o caixa — %s", (_, opcoes, motivo) => {
  const { venda, fechar } = nova(opcoes);
  const antes = estados(venda);
  rejeitar(`select ${fechar}`, motivo);
  expect(estados(venda)).toBe(antes);
});

it.each([-1, 10001])("a chamada direta também limita os pontos (%i)", (pontos) => {
  const { venda, forma } = nova();
  const antes = estados(venda);
  rejeitar(`select public.fn_finalizar_comanda('${GOV_ORG}','${venda}','${forma}',${pontos})`, "pontos_invalidos");
  expect(estados(venda)).toBe(antes);
});

it("recebe e estorna uma vez, preservando moeda, desconto, comissão e fidelidade", () => {
  const { venda, conta, fechar, estornar, item } = nova({ desconto: 200 });
  executar(`select ${fechar}`);
  expect(executar(`select ${fechar}->>'ja_finalizada'`)).toMatch(/\btrue\b/);
  expect(estados(venda)).toBe("finalized|1000|1|1|1|1");
  expect(sql(`select amount_cents,status from public.commissions where sale_item_id='${item}'`)).toBe("150|pending");
  expect(sql(`select currency,direction,amount_cents,status,account_id from public.financial_entries
    where sale_id='${venda}'`)).toBe(`BRL|in|1000|paid|${conta}`);
  expect(sql(`select points from public.loyalty_ledger where sale_id='${venda}'`)).toBe("3");
  executar(`select ${estornar}`, GOV_MANAGER);
  expect(executar(`select ${estornar}->>'ja_estornada'`, GOV_MANAGER)).toMatch(/\btrue\b/);
  rejeitar(`select ${fechar}`, "comanda_estornada");
  expect(estados(venda)).toBe("finalized|1000|1|2|1|2");
  expect(sql(`select amount_cents,status from public.commissions where sale_item_id='${item}'`)).toBe("150|reversed");
  expect(sql(`select r.currency,r.direction,r.amount_cents,r.status,r.account_id from public.financial_entries r
    join public.financial_entries o on r.reverses_entry_id=o.id and r.sale_id=o.sale_id
    where r.sale_id='${venda}' and o.origin='sale' and r.origin='reversal'`)).toBe(`BRL|out|1000|paid|${conta}`);
  expect(sql(`select sum(points) from public.loyalty_ledger where sale_id='${venda}'`)).toBe("0");
});

it.each(["incluir", "editar", "excluir", "mover de fechada para aberta", "mover de aberta para fechada"] as const)(
  "preserva itens de uma comanda já encerrada — %s", (acao) => {
    const fechada = nova(), aberta = nova();
    executar(`select ${fechada.fechar}`);
    const comandos = {
      incluir: inserir(fechada.venda, randomUUID()),
      editar: `update public.sale_items set total_cents=500 where id='${fechada.item}'`,
      excluir: `delete from public.sale_items where id='${fechada.item}'`,
      "mover de fechada para aberta": `update public.sale_items set sale_id='${aberta.venda}' where id='${fechada.item}'`,
      "mover de aberta para fechada": `update public.sale_items set sale_id='${fechada.venda}' where id='${aberta.item}'`,
    };
    rejeitar(comandos[acao], "comanda_fechada");
    expect(estados(fechada.venda)).toBe("finalized|1200|1|1|1|1");
    expect(estados(aberta.venda)).toBe("open|0|1|0|0|0");
    expect(sql(`select total_cents from public.sale_items where id='${fechada.item}'`)).toBe("1200");
  },
);

it("permite editar e remover enquanto aberta e recusa incluir após cancelar", () => {
  const { venda, item } = nova();
  executar(`update public.sale_items set description='Revisado' where id='${item}'`);
  expect(sql(`select description from public.sale_items where id='${item}'`)).toBe("Revisado");
  executar(`delete from public.sale_items where id='${item}'`);
  expect(estados(venda)).toBe("open|0|0|0|0|0");
  executar(`update public.sales set status='cancelled' where id='${venda}'`);
  rejeitar(inserir(venda, randomUUID()), "comanda_fechada");
  expect(estados(venda)).toBe("cancelled|0|0|0|0|0");
});

it("a segunda sessão aguarda o fechamento e não incorpora item fora do total", async () => {
  const { venda, fechar } = nova();
  const origem = "fecha-" + venda, destino = "item-" + venda;
  const a = sessao();
  let b: ReturnType<typeof sessao> | undefined;
  try {
    a.entrada.write(`${iniciar(GOV_MANAGER)}
      select ${fechar}->>'total_cents';
      set local application_name = '${origem}';\n`);
    await esperar(`select exists(select 1 from pg_stat_activity
      where application_name = '${origem}' and state='idle in transaction');`);
    b = sessao();
    b.entrada.end(`${iniciar(GOV_AGENT_A)}
      set local application_name = '${destino}';
      ${inserir(venda, randomUUID())}; commit;\n`);
    await esperar(`select exists(select 1 from pg_stat_activity a, pg_stat_activity b
      where a.application_name='${origem}' and b.application_name='${destino}'
        and a.pid <> b.pid and a.pid = any(pg_blocking_pids(b.pid)));`);
    a.entrada.end("commit;\n");
    const [r1, r2] = await Promise.all([a.fim, b.fim]);
    expect(r1.codigo, r1.erro).toBe(0);
    expect(r1.saida).toBe("1200");
    expect(r2.codigo).toBe(3);
    expect(r2.erro).toContain("comanda_fechada");
    expect(estados(venda)).toBe("finalized|1200|1|1|1|1");
  } finally {
    if (!a.entrada.writableEnded) a.entrada.end();
    if (b && !b.entrada.writableEnded) b.entrada.end();
    await Promise.all([a.fim, b?.fim]);
  }
});
