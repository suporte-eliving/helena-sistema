/**
 * #2426 — o DDL enfileira em contacts durante a leitura de STOP. A
 * transação precisa liberar essa relação antes da escrita do ledger pela
 * outra conexão. A trava do número, porém, dura até o commit do pacing.
 * A sonda exige bloqueador e bloqueado reais e confere o trace durável.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, expect, it, vi } from 'vitest';

import { runBeforeSend, type Gate } from '@/lib/agent-engine/guardrails/before-send';

const URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`;
const pool = new pg.Pool({ connectionString: URL, max: 4, options: '-c lock_timeout=3000' });
afterAll(() => pool.end());

async function fixture() {
  const org = randomUUID(), contact = randomUUID(), session = randomUUID(), job = randomUUID();
  await pool.query("insert into organizations(id,slug,legal_name,display_name) values($1::uuid,$1::text,'Ciclo DDL','Ciclo DDL')", [org]);
  await pool.query("insert into contacts(id,organization_id,name,phone_number) values($1,$2,'Lead Ciclo','+5511900002426')", [contact, org]);
  await pool.query("insert into channel_sessions(id,organization_id,waha_session_name,status,webhook_secret_encrypted) values($1::uuid,$2,$1::text,'WORKING','\\x00'::bytea)", [session, org]);
  await pool.query("insert into job_queue(id,organization_id,contact_id,kind) values($1,$2,$3,'inbound_turn')", [job, org, contact]);
  return { org, contact, session, job };
}

const vetaSempre: Gate = { name: 'gate_de_teste', evaluate: () => ({ pass: false, code: 'teste_veto', reason: 'veto de teste' }) };

type Fixture = Awaited<ReturnType<typeof fixture>>;
const sendStub = async () => ({ kind: 'sent' as const, idempotencyKey: 'k', messageId: 'm' });
// A intenção usa o pool, como no envio real. O lock do número está em outra conexão.
const sendQueGravaOLedger = (f: Fixture) => async () => {
  await pool.query(
    "insert into send_ledger(organization_id,contact_id,job_id,seq,body_hash) values($1,$2,$3,0,'h')",
    [f.org, f.contact, f.job],
  );
  return sendStub();
};

it.each([
  ['enviado', [] as Gate[], 'sent'],
  ['vetado', [vetaSempre], 'vetoed'],
] as const)('caminho %s: DDL na fila de contacts não derruba a auditoria', async (_n, gates, esperado) => {
  const f = await fixture();
  await rodarComDdlNaFila(f, [...gates], sendStub, esperado);
});

// Controle do mesmo escritor sem concorrência de DDL.
it('controle positivo: sem DDL na fila, o envio que grava send_ledger pelo pool completa', async () => {
  const f = await fixture();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const r = await runBeforeSend({
    pool, log, tenantId: f.org, leadId: f.contact, jobId: f.job, channelSessionId: f.session,
    body: 'Olá! Segue o orçamento que você pediu.', optedOutThisTurn: false, crmDailyLimit: null,
    now: new Date(), rng: () => 0, sleep: async () => {}, gates: [], send: sendQueGravaOLedger(f),
  });
  expect(r.status).toBe('sent');
  const n = (await pool.query('select count(*)::int n from send_ledger where job_id=$1', [f.job])).rows[0].n;
  expect(n).toBe(1);
});

it('grava o ledger e a auditoria mesmo com DDL já na fila de contacts (#2426)', async () => {
  const f = await fixture();
  await rodarComDdlNaFila(f, [], sendQueGravaOLedger(f), 'sent');
  const { rows } = await pool.query(
    'select count(*)::int n from send_ledger where organization_id=$1 and job_id=$2 and contact_id=$3',
    [f.org, f.job, f.contact],
  );
  expect(rows[0].n).toBe(1);
});

// O pool continua atendendo pool.query pelo caminho de callback. Observar
// apenas os clientes tomados explicitamente, sem alterar os que voltam ao pool.
function observarClientes(observar: (c: pg.PoolClient, pid: number) => pg.PoolClient): pg.Pool {
  const conectar = pool.connect.bind(pool);
  const observado = Object.create(pool) as pg.Pool;
  observado.connect = ((cb?: unknown) => cb ? (conectar as (x: unknown) => void)(cb) : (async () => {
    const c = await conectar();
    try {
      const { rows } = await c.query<{ pid: number }>('select pg_backend_pid() pid');
      return observar(c, rows[0]!.pid);
    } catch (erro) {
      try {
        c.release(true);
      } catch (limpeza) {
        throw new AggregateError([erro, limpeza], 'Falha ao observar e descartar o cliente', { cause: erro });
      }
      throw erro;
    }
  })()) as pg.Pool['connect'];
  return observado;
}

// Cada consulta do observador é uma transação autônoma. Quando o número
// está livre a tentativa o adquire e a própria consulta já o solta.
async function conferirTrava(c: pg.PoolClient, f: Fixture, livre: boolean) {
  const { rows } = await c.query(
    'select pg_try_advisory_xact_lock(hashtext($1)) as livre, ' +
    'pg_try_advisory_xact_lock(hashtext($1)::bigint + 1) as vizinha',
    [f.session],
  );
  expect(rows[0]).toEqual({ livre, vizinha: true });
}

async function conferirContadores(c: pg.PoolClient, f: Fixture, esperado: number) {
  const { rows } = await c.query(
    `select (select count(*)::int from pacing_ledger
               where organization_id=$1 and channel_session_id=$2) as pacing,
            (select count(*)::int from outbound_copies
               where organization_id=$1 and channel_session_id=$2) as copias`,
    [f.org, f.session],
  );
  expect(rows[0]).toEqual({ pacing: esperado, copias: esperado });
}

type Fim = { ok: true } | { ok: false; erro: unknown };

function terminouAntes(fim: Fim): never {
  if (!fim.ok) throw fim.erro;
  throw new Error('A operação terminou antes de observar a fila de bloqueio.');
}

// Instalar os dois tratadores no mesmo turno em que a operação começa.
// A promessa auxiliar sempre entrega um desfecho. O erro original é relançado
// na espera e conferido de novo na limpeza, sem gerar rejeição não tratada.
function acompanhar(operacao: Promise<unknown>) {
  let fim: Fim | undefined;
  const registrar = (resultado: Fim): Fim => {
    fim = resultado;
    return resultado;
  };
  const pronto = operacao.then(
    () => registrar({ ok: true }),
    (erro: unknown) => registrar({ ok: false, erro }),
  );
  return {
    pronto,
    conferirEspera() {
      if (fim) terminouAntes(fim);
    },
  };
}

type Monitor = ReturnType<typeof acompanhar>;

// Repetir somente o estado "ainda não bloqueou". Uma rejeição do DDL,
// do segundo envio ou da própria consulta deve chegar intacta ao teste.
async function esperarFila(
  observador: pg.PoolClient,
  bloqueador: number,
  esperando: number,
  tipo: 'relation' | 'advisory',
  limiteMs: number,
  monitor: Monitor,
) {
  const ate = performance.now() + limiteMs;
  for (;;) {
    monitor.conferirEspera();
    const { rows } = await observador.query(
      `select exists (
         select 1 from pg_locks
          where pid = $2::int and not granted and locktype = $3::text
            and ($3::text <> 'relation' or mode = 'AccessExclusiveLock')
            and $1::int = any(pg_blocking_pids($2::int))
       ) as em_fila`,
      [bloqueador, esperando, tipo],
    );
    monitor.conferirEspera();
    if (rows[0].em_fila) return;
    const restante = ate - performance.now();
    if (restante <= 0) throw new Error('Fila de bloqueio não observada para ' + tipo);
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(20, restante)));
  }
}

async function limpar(erros: unknown[], acao: () => Promise<void> | void) {
  try {
    await acao();
  } catch (erro) {
    erros.push(erro);
  }
}

function propagar(erros: unknown[]) {
  const distintos = [...new Set(erros)];
  if (distintos.length === 1) throw distintos[0];
  if (distintos.length > 1) {
    throw new AggregateError(distintos, 'Falhas na prova de concorrência e no encerramento', {
      cause: distintos[0],
    });
  }
}

async function rodarComDdlNaFila(
  f: Fixture,
  gates: Gate[],
  send: () => Promise<{ kind: 'sent'; idempotencyKey: string; messageId: string }>,
  esperado: 'sent' | 'vetoed',
) {
  const ddl = new pg.Client({ connectionString: URL });
  const observador = await pool.connect();
  const erros: unknown[] = [];
  const disparo: { ddl?: Monitor } = {};
  ddl.on('error', (erro) => { erros.push(erro); });
  let conferiuCommit = false;
  const poolComDdl = observarClientes((c, pid) => {
    const cliente = Object.create(c) as pg.PoolClient;
    cliente.release = c.release.bind(c);
    const queryReal = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>;
    (cliente as { query: unknown }).query = async (...a: unknown[]) => {
      const sql = typeof a[0] === 'string' ? a[0] : '';
      if (sql.trim().toLowerCase() === 'commit') {
        await conferirTrava(observador, f, false);
        await conferirContadores(observador, f, 0);
        conferiuCommit = true;
      }
      const r = await queryReal(...a);
      // Armar após a leitura de STOP. O observador só consulta o catálogo
      // de travas. Ele não pede uma nova leitura da relação com DDL na fila.
      if (!disparo.ddl && /\bas stopped\b[\s\S]*\bfrom contacts\b[\s\S]*\bwhere organization_id/.test(sql)) {
        const ddlPid = (await ddl.query('select pg_backend_pid() pid')).rows[0].pid;
        disparo.ddl = acompanhar(ddl.query(
          "set statement_timeout='20s'; begin; lock table contacts in access exclusive mode; commit",
        ));
        await esperarFila(observador, pid, ddlPid, 'relation', 5000, disparo.ddl);
      }
      return r;
    };
    return cliente;
  });

  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  try {
    await ddl.connect();
    const r = await runBeforeSend({
      pool: poolComDdl, log, tenantId: f.org, leadId: f.contact, jobId: f.job, channelSessionId: f.session,
      body: 'Olá! Segue o orçamento que você pediu.', optedOutThisTurn: false, crmDailyLimit: null,
      now: new Date(), rng: () => 0, sleep: async () => {}, gates,
      send: async () => {
        await conferirTrava(observador, f, false);
        const resultado = await send();
        await conferirTrava(observador, f, false);
        return resultado;
      },
    });
    expect(r.status).toBe(esperado);
    if (!disparo.ddl) throw new Error('O DDL nunca entrou na fila. A sonda não armou.');
    const fim = await disparo.ddl.pronto;
    if (!fim.ok) throw fim.erro;
    expect(conferiuCommit).toBe(esperado === 'sent');
    await conferirTrava(observador, f, true);
    await conferirContadores(observador, f, esperado === 'sent' ? 1 : 0);
    expect(log.error.mock.calls.map((c) => c[0]), 'auditoria perdida atrás do DDL').toEqual([]);
    const { rows } = await pool.query(
      'select vetoed_code from before_send_traces where organization_id=$1 and job_id=$2',
      [f.org, f.job],
    );
    expect(rows).toEqual([{ vetoed_code: esperado === 'sent' ? null : 'teste_veto' }]);
  } catch (erro) {
    erros.push(erro);
  } finally {
    if (disparo.ddl) {
      const fim = await disparo.ddl.pronto;
      if (!fim.ok) erros.push(fim.erro);
    }
    await limpar(erros, () => ddl.end());
    await limpar(erros, () => observador.release());
  }
  propagar(erros);
}

it('dois envios do mesmo número respeitam a fila e o segundo já enxerga a cota do primeiro', async () => {
  const f = await fixture();
  const observador = await pool.connect();
  const erros: unknown[] = [];
  const segunda: { tentativa?: ReturnType<typeof runBeforeSend>; monitor?: Monitor } = {};
  try {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const comum = {
      log, tenantId: f.org, leadId: f.contact, channelSessionId: f.session,
      body: 'Mensagem de controle', optedOutThisTurn: false, crmDailyLimit: null,
      now: new Date(), rng: () => 0, sleep: async () => {}, resposta: false,
    };
    const enviarDeNovo = vi.fn(sendStub);
    let pidPrimeiro: number | undefined;
    const a = await runBeforeSend({
      ...comum, jobId: f.job, gates: [],
      pool: observarClientes((c, pid) => {
        pidPrimeiro = pid;
        return c;
      }),
      send: async () => {
        const bloqueador = pidPrimeiro;
        if (bloqueador === undefined || segunda.tentativa) throw new Error('Primeiro envio inesperado.');
        let avisar!: (pid: number) => void;
        const conectado = new Promise<number>((resolve) => { avisar = resolve; });
        // Não aguardar a conclusão da segunda operação com a primeira
        // transação em aberto. Só a aquisição do cliente e a espera da trava.
        segunda.tentativa = runBeforeSend({
          ...comum,
          pool: observarClientes((c, pid) => {
            avisar(pid);
            return c;
          }),
          gates: [{
            name: 'cota_de_teste',
            evaluate: (ctx) => ctx.pacing.state.sentToday === 1
              ? { pass: false, code: 'cota_observada', reason: 'O envio anterior já foi contado.' }
              : { pass: true },
          }],
          send: enviarDeNovo,
        });
        segunda.monitor = acompanhar(segunda.tentativa);
        // Conexão recusada ou saída prematura também encerram a espera.
        const pidSegundo = await Promise.race([conectado, segunda.monitor.pronto]);
        if (typeof pidSegundo !== 'number') terminouAntes(pidSegundo);
        expect(pidSegundo).not.toBe(bloqueador);
        // O orçamento de 2,5 s só começa depois de conhecer ambos os PIDs.
        await esperarFila(observador, bloqueador, pidSegundo, 'advisory', 2500, segunda.monitor);
        return sendStub();
      },
    });
    expect(a.status).toBe('sent');
    if (!segunda.tentativa) throw new Error('A tentativa concorrente não começou.');
    const b = await segunda.tentativa;
    expect(b).toMatchObject({ status: 'vetoed', code: 'cota_observada' });
    expect(enviarDeNovo).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
    await conferirContadores(observador, f, 1);
    await conferirTrava(observador, f, true);
  } catch (erro) {
    erros.push(erro);
  } finally {
    if (segunda.monitor) {
      const fim = await segunda.monitor.pronto;
      if (!fim.ok) erros.push(fim.erro);
    }
    await limpar(erros, () => observador.release());
  }
  propagar(erros);
});

it('falha no envio desfaz a transação, libera o número e mantém o trace da tentativa', async () => {
  const f = await fixture();
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const erro = new Error('falha sintética do transporte');
  await expect(runBeforeSend({
    pool, log, tenantId: f.org, leadId: f.contact, channelSessionId: f.session, jobId: f.job,
    body: 'Mensagem de controle', optedOutThisTurn: false, crmDailyLimit: null,
    now: new Date(), rng: () => 0, sleep: async () => {}, gates: [],
    send: async () => { throw erro; },
  })).rejects.toBe(erro);
  const observador = await pool.connect();
  const erros: unknown[] = [];
  try {
    await conferirContadores(observador, f, 0);
    await conferirTrava(observador, f, true);
    const { rows } = await observador.query(
      'select count(*)::int n from before_send_traces where organization_id=$1 and job_id=$2',
      [f.org, f.job],
    );
    expect(rows[0].n).toBe(1);
    expect(log.error).not.toHaveBeenCalled();
  } catch (falha) {
    erros.push(falha);
  } finally {
    await limpar(erros, () => observador.release());
  }
  propagar(erros);
});
