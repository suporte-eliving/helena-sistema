import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pausa } from "node:timers/promises";

import { beforeAll, expect, it } from "vitest";

import { GOV_AGENT_A, GOV_CONTACT_1, GOV_MANAGER, GOV_ORG, GOV_PIPELINE, GOV_STAGE, seedGov, sql } from "./gov-helpers";

// Somente o contêiner efêmero de scripts/test-db.sh. Nenhum endereço de aplicação.
const container = process.env.TEST_DB_CONTAINER;
if (!container || !/^deskcomm-test-db-[0-9]+$/.test(container)) {
  throw new Error("Use pnpm test:db no contêiner efêmero de invariantes.");
}
const alvo: string = container;
beforeAll(() => seedGov());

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

it.each(["revisão", "preço"] as const)("protege a proposta quando outra sessão grava antes — %s", async (caso) => {
  const lead = randomUUID(), id = randomUUID(), produto = randomUUID();
  const origem = "primeira-" + id, destino = "segunda-" + id;
  sql(`
    insert into public.crm_leads(id, organization_id, pipeline_id, stage_id, title)
      values ('${lead}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'Ensaio de concorrência');
    insert into public.catalog_products(id, organization_id, codigo, nome, preco_cents, moeda)
      values ('${produto}', '${GOV_ORG}', '${produto}', 'Produto de teste', 770, 'BRL');
    insert into public.crm_proposals(id, organization_id, lead_id, contact_id, titulo, total_cents, pricing_status, moeda)
      values ('${id}', '${GOV_ORG}', '${lead}', '${GOV_CONTACT_1}', 'Original', 100, 'manual', 'BRL');
    insert into public.crm_proposal_items(proposal_id, organization_id, descricao, quantidade, preco_unitario_cents, position)
      values ('${id}', '${GOV_ORG}', 'Item original', 1, 100, 1);
  `);
  const chamada = (titulo: string) => `public.fn_proposta_gravar_rascunho(
    '${GOV_ORG}', '${id}', 1, '{"titulo":"${titulo}","total_cents":1500,"pricing_status":"catalog"}',
    '[{"product_id":"${produto}","descricao":"${titulo}","quantidade":2,"preco_unitario_cents":770,"desconto_cents":40,"position":1}]')`;
  const primeira = caso === "revisão" ? `select ${chamada("Primeira")} is not null;` : `
    select id from public.crm_proposals where id='${id}' for update;
    update public.catalog_products set preco_cents=850 where id='${produto}';
  `;
  const a = sessao();
  let b: ReturnType<typeof sessao> | undefined;
  try {
    a.entrada.write(`${iniciar(GOV_MANAGER)} ${primeira}
      set local application_name = '${origem}';\n`);
    await esperar(`select exists(select 1 from pg_stat_activity
      where application_name = '${origem}' and state='idle in transaction');`);
    b = sessao();
    b.entrada.end(`${iniciar(GOV_AGENT_A)}
      set local application_name = '${destino}';
      select ${chamada("Segunda")} is null;
      commit;\n`);
    await esperar(`select exists(select 1 from pg_stat_activity a, pg_stat_activity b
      where a.application_name='${origem}' and b.application_name='${destino}'
        and a.pid <> b.pid and a.pid = any(pg_blocking_pids(b.pid)));`);
    a.entrada.end("commit;\n");
    const [r1, r2] = await Promise.all([a.fim, b.fim]);
    expect(r1.codigo, r1.erro).toBe(0);
    expect(r1.saida).toBe(caso === "revisão" ? "t" : id);
    if (caso === "revisão") {
      expect(r2.codigo, r2.erro).toBe(0);
      expect(r2.saida).toBe("t");
    } else {
      expect(r2.codigo).toBe(3);
      expect(r2.erro).toContain("catalogo_da_proposta_mudou");
    }
    const resultado = sql(`select p.titulo, p.revision, p.total_cents, p.pricing_status, i.descricao,
        i.preco_unitario_cents, c.preco_cents
      from public.crm_proposals p join public.crm_proposal_items i on i.proposal_id=p.id
        join public.catalog_products c on c.id='${produto}'
      where p.id='${id}';`);
    expect(resultado).toBe(caso === "revisão"
      ? "Primeira|2|1500|catalog|Primeira|770|770"
      : "Original|1|100|manual|Item original|100|850");
  } finally {
    if (!a.entrada.writableEnded) a.entrada.end();
    if (b && !b.entrada.writableEnded) b.entrada.end();
    await Promise.all([a.fim, b?.fim]);
  }
});
