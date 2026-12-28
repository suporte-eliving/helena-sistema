import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { prepararIntencao } from "@/lib/api/intencao-de-escrita";
import { pgComoSupabase } from "../pg-como-supabase";
import { GOV_AGENT_A, GOV_AGENT_B, GOV_ORG, GOV_VIEWER, seedGov } from "./gov-helpers";

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "chave-ficticia-somente-do-invariante-local" } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

// O mesmo banco efêmero do teste idempotencia-reserva-antes-do-efeito.
const porta = Number(process.env.TEST_DB_PORT ?? 54329);
if (!/^deskcomm-test-db-[0-9]+$/.test(process.env.TEST_DB_CONTAINER ?? "") ||
  !Number.isInteger(porta) || porta < 1024 || porta > 65535) {
  throw new Error("Use o PostgreSQL efêmero de scripts/test-db.sh.");
}
const pool = new pg.Pool({
  host: "127.0.0.1", port: porta, database: "postgres", user: "postgres", password: "postgres",
  max: 5, connectionTimeoutMillis: 5_000, statement_timeout: 8_000,
});
beforeAll(() => seedGov());
afterAll(async () => { await pool.end(); });

async function sessao(ator: string) {
  const cliente = await pool.connect();
  try {
    await cliente.query("set role authenticated");
    await cliente.query("select set_config('request.jwt.claims', $1, false)", [
      JSON.stringify({ role: "authenticated", sub: ator }),
    ]);
    const { rows } = await cliente.query("select current_user as papel, auth.uid() as ator, pg_backend_pid() as pid");
    expect(rows[0]).toMatchObject({ papel: "authenticated", ator });
    // O adaptador usa pool.query. Aqui a mesma conexão mantém role e claims
    // sem BEGIN, para cada escrita ser visível à segunda sessão após o retorno.
    const db = pgComoSupabase(cliente as unknown as pg.Pool);
    return {
      pid: rows[0].pid as number,
      fechar: () => cliente.release(true),
      pedir: (chave: string, endpoint: string, valor = 18, org: string = GOV_ORG) => prepararIntencao({
        db, actorId: ator, organizationId: org, endpoint, requestId: randomUUID(), corpo: { valor },
        req: new Request("https://invariante.invalid", { headers: { "Idempotency-Key": chave } }),
        reler: (id) => db.from("organizations").select("id").eq("id", id).maybeSingle(),
      }),
    };
  } catch (erro) {
    cliente.release(true);
    throw erro;
  }
}

async function preparar(sess: Awaited<ReturnType<typeof sessao>>, chave: string, endpoint: string) {
  const pedido = await sess.pedir(chave, endpoint);
  if ("resposta" in pedido) throw new Error("A reserva foi recusada antes da disputa.");
  return pedido;
}

async function retorno(p: Awaited<ReturnType<typeof prepararIntencao>>) {
  if (!("resposta" in p)) throw new Error("Um novo efeito teria sido permitido.");
  return { status: p.resposta.status, ...(await p.resposta.json()) };
}

it("duas conexões de agent concorrem pela mesma chave e só uma recebe a reserva", async () => {
  const endpoint = "POST teste/" + randomUUID(), chave = randomUUID();
  const a = await sessao(GOV_AGENT_A);
  const b = await sessao(GOV_AGENT_A);
  try {
    expect(a.pid).not.toBe(b.pid);
    const pedidos = await Promise.all([preparar(a, chave, endpoint), preparar(b, chave, endpoint)]);
    const tentativas = await Promise.all(pedidos.map((p) => p.reservar()));
    expect(tentativas.map((r) => r?.status ?? 200).sort()).toEqual([200, 409]);
    const recusada = tentativas.find((r) => r !== null);
    expect((await recusada!.json()).error.code).toBe("idempotency_in_progress");
    const vencedor = pedidos[tentativas.indexOf(null)]!;
    await vencedor.confirmar(GOV_ORG);
    const { rows } = await pool.query(
      "select status_code,response_body,octet_length(request_hash) as n,expires_at > now() + interval '23 hours' as valido " +
      "from public.idempotency_keys where organization_id=$1 and endpoint=$2", [GOV_ORG, endpoint],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status_code: 200, n: 32, valido: true });
    expect(Object.keys(rows[0].response_body).sort()).toEqual(["assinatura", "id"]);
    expect(await retorno(await b.pedir(chave, endpoint))).toMatchObject({ status: 200, data: { id: GOV_ORG } });
    expect(await retorno(await a.pedir(chave, endpoint, 99))).toMatchObject({
      status: 409, error: { code: "idempotency_conflict" },
    });
    await pool.query("update public.idempotency_keys set response_body=jsonb_set(response_body, '{id}', to_jsonb($1::uuid)) " +
      "where organization_id=$2 and endpoint=$3", [randomUUID(), GOV_ORG, endpoint]);
    expect(await retorno(await a.pedir(chave, endpoint))).toMatchObject({
      status: 409, error: { code: "idempotency_in_progress" },
    });
  } finally {
    a.fechar();
    b.fechar();
  }
});

it("o observador não reserva, dois agentes não compartilham recibos e outra empresa é recusada", async () => {
  const endpoint = "POST teste/" + randomUUID(), chave = randomUUID();
  const viewer = await sessao(GOV_VIEWER), a = await sessao(GOV_AGENT_A), b = await sessao(GOV_AGENT_B);
  try {
    const leitura = await preparar(viewer, chave, endpoint);
    expect((await leitura.reservar())?.status).toBe(409);
    const primeira = await preparar(a, chave, endpoint);
    expect(await primeira.reservar()).toBeNull();
    await primeira.confirmar(GOV_ORG);
    const segunda = await preparar(b, chave, endpoint);
    expect(await segunda.reservar()).toBeNull();
    const outraOrg = randomUUID();
    await pool.query("insert into public.organizations (id, slug, legal_name, display_name) values ($1,$2,$3,$3)",
      [outraOrg, "inv-" + outraOrg, "Outra organização fictícia"]);
    const outra = await a.pedir(chave, endpoint, 18, outraOrg);
    if ("resposta" in outra) expect(outra.resposta.status).toBe(409);
    else expect((await outra.reservar())?.status).toBe(409);
    const { rows } = await pool.query("select organization_id, status_code from public.idempotency_keys where endpoint=$1", [endpoint]);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.organization_id === GOV_ORG)).toBe(true);
    expect(rows.filter((r) => r.status_code === 200)).toHaveLength(1);
  } finally {
    viewer.fechar();
    a.fechar();
    b.fechar();
  }
});
