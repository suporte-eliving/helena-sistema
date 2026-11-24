import { beforeEach, describe, expect, it, vi } from 'vitest';

const { runModelCallMock, aggregateFollowupOutcomesMock } = vi.hoisted(() => ({
  runModelCallMock: vi.fn(),
  aggregateFollowupOutcomesMock: vi.fn(async () => []),
}));

vi.mock('../edge/llm/run-model-call', () => ({
  runModelCall: runModelCallMock,
}));

vi.mock('../../followup/outcome-stats', () => ({
  aggregateFollowupOutcomes: aggregateFollowupOutcomesMock,
}));

import { runFlywheelLoop, runFlywheelOnce } from './live';

function makeLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe('flywheel/live — org operante e isolamento entre tenants', () => {
  beforeEach(() => {
    runModelCallMock.mockReset();
    aggregateFollowupOutcomesMock.mockReset();
    aggregateFollowupOutcomesMock.mockResolvedValue([]);
  });

  it('filtra collectRecentTurns por public.fn_org_operante(j.organization_id) para org suspensa não gastar LLM', async () => {
    const sqls: string[] = [];
    const pool = {
      query: vi.fn(async (sql: string) => {
        sqls.push(sql);
        return { rows: [], rowCount: 0 };
      }),
    } as never;

    const res = await runFlywheelOnce(pool, {} as never, { limit: 5, log: makeLogger() as never });
    expect(res.judged).toBe(0);
    expect(sqls[0]).toContain('public.fn_org_operante(j.organization_id)');
    expect(runModelCallMock).not.toHaveBeenCalled();
  });

  it('isola falha de um tenant no loop de turnos: loga o erro e continua processando os demais tenants', async () => {
    const turnos = [
      { job_id: '00000001-0000-4000-8000-000000000001', organization_id: 'org-quebrada', contact_id: 'c-1' },
      { job_id: '00000002-0000-4000-8000-000000000002', organization_id: 'org-saudavel', contact_id: 'c-2' },
    ];
    const vereditosGravados: unknown[][] = [];
    const pool = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('from job_queue')) return { rows: turnos, rowCount: turnos.length };
        if (sql.includes('from messages')) return { rows: [{ direction: 'inbound', body: 'oi' }], rowCount: 1 };
        if (sql.includes('from lead_notes')) return { rows: [], rowCount: 0 };
        if (sql.includes('from lead_checkpoints')) return { rows: [], rowCount: 0 };
        if (sql.includes('insert into flywheel_judge_verdicts')) {
          vereditosGravados.push(params);
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    } as never;

    runModelCallMock.mockImplementation(async (_pool: unknown, _cfg: unknown, input: { tenantId: string }) => {
      if (input.tenantId === 'org-quebrada') {
        throw new Error('llm_not_configured para org-quebrada');
      }
      return {
        provider: 'openai',
        model: 'gpt-4o-mini',
        result: { text: '{"verdict":"yes"}' },
      };
    });

    const log = makeLogger();
    const res = await runFlywheelOnce(pool, {} as never, { limit: 10, log: log as never });

    expect(res.judged).toBe(1);
    expect(vereditosGravados).toHaveLength(1);
    expect(vereditosGravados[0]?.[0]).toBe('org-saudavel');
    expect(log.error).toHaveBeenCalledWith(
      'flywheel: erro ao processar turno — seguindo para os demais',
      expect.objectContaining({
        organization_id: 'org-quebrada',
        job_id: turnos[0]!.job_id,
      }),
    );
  });

  it('repassa abortSignal para runModelCall e interrompe a rodada imediatamente ao abortar', async () => {
    const turnos = [
      { job_id: '00000001-0000-4000-8000-000000000001', organization_id: 'org-1', contact_id: 'c-1' },
      { job_id: '00000002-0000-4000-8000-000000000002', organization_id: 'org-1', contact_id: 'c-2' },
      { job_id: '00000003-0000-4000-8000-000000000003', organization_id: 'org-1', contact_id: 'c-3' },
    ];
    const abort = new AbortController();
    const pool = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes('from job_queue')) return { rows: turnos, rowCount: turnos.length };
        if (sql.includes('from messages')) return { rows: [{ direction: 'inbound', body: 'oi' }], rowCount: 1 };
        if (sql.includes('from lead_notes')) return { rows: [], rowCount: 0 };
        if (sql.includes('from lead_checkpoints')) return { rows: [], rowCount: 0 };
        if (sql.includes('insert into flywheel_judge_verdicts')) return { rows: [], rowCount: 1 };
        return { rows: [], rowCount: 0 };
      }),
    } as never;

    const sinaisVistos: Array<AbortSignal | undefined> = [];
    runModelCallMock.mockImplementation(
      async (_pool: unknown, _cfg: unknown, input: { abortSignal?: AbortSignal }) => {
        sinaisVistos.push(input.abortSignal);
        // Aborta durante a 1ª chamada (simula SIGTERM no meio do lote)
        abort.abort();
        throw new Error('aborted');
      },
    );

    const log = makeLogger();
    const res = await runFlywheelOnce(pool, {} as never, {
      limit: 10,
      log: log as never,
      signal: abort.signal,
    });

    expect(runModelCallMock).toHaveBeenCalledTimes(1);
    expect(sinaisVistos).toEqual([abort.signal]);
    expect(aggregateFollowupOutcomesMock).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
    expect(res.judged).toBe(0);
  });

  it('runFlywheelLoop propaga signal para runFlywheelOnce e encerra quando abortado durante a rodada', async () => {
    vi.useFakeTimers();
    try {
      const abort = new AbortController();
      const turnos = [
        { job_id: '00000001-0000-4000-8000-000000000001', organization_id: 'org-1', contact_id: 'c-1' },
        { job_id: '00000002-0000-4000-8000-000000000002', organization_id: 'org-1', contact_id: 'c-2' },
      ];
      const pool = {
        query: vi.fn(async (sql: string) => {
          if (sql.includes('from job_queue')) return { rows: turnos, rowCount: turnos.length };
          if (sql.includes('from messages')) return { rows: [{ direction: 'inbound', body: 'oi' }], rowCount: 1 };
          if (sql.includes('from lead_notes')) return { rows: [], rowCount: 0 };
          if (sql.includes('from lead_checkpoints')) return { rows: [], rowCount: 0 };
          if (sql.includes('insert into flywheel_judge_verdicts')) return { rows: [], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        }),
      } as never;

      runModelCallMock.mockImplementation(
        async (_pool: unknown, _cfg: unknown, input: { abortSignal?: AbortSignal }) => {
          expect(input.abortSignal).toBe(abort.signal);
          abort.abort();
          return { provider: 'openai', model: 'gpt-4o-mini', result: { text: '{"verdict":"yes"}' } };
        },
      );

      const loop = runFlywheelLoop(
        pool,
        {} as never,
        { intervalMs: 1_000, limit: 10, log: makeLogger() as never },
        abort.signal,
      );
      await vi.advanceTimersByTimeAsync(1_000);
      await loop;

      expect(runModelCallMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { rotulo: 'ausente', text: '{"scope":"agent"}' },
    { rotulo: 'vazio/espaços', text: '{"content":"   ","scope":"org"}' },
    { rotulo: 'não-string', text: '{"content":123,"scope":"agent"}' },
    { rotulo: 'array', text: '["invalido"]' },
  ])('descarta proposta do distiller com content inválido ($rotulo) sem inserir no banco', async ({ text }) => {
    const turnos = [
      { job_id: '00000001-0000-4000-8000-000000000001', organization_id: 'org-1', contact_id: 'c-1' },
    ];
    const insertsProposta: unknown[][] = [];
    const pool = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('from job_queue')) return { rows: turnos, rowCount: turnos.length };
        if (sql.includes('from messages')) return { rows: [{ direction: 'inbound', body: 'oi' }], rowCount: 1 };
        if (sql.includes('from lead_notes')) return { rows: [], rowCount: 0 };
        if (sql.includes('from lead_checkpoints')) return { rows: [], rowCount: 0 };
        if (sql.includes('insert into flywheel_judge_verdicts')) return { rows: [], rowCount: 1 };
        if (sql.includes('insert into flywheel_distiller_proposals')) {
          insertsProposta.push(params);
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    } as never;

    runModelCallMock.mockImplementation(
      async (_pool: unknown, _cfg: unknown, input: { purpose: string }) => ({
        provider: 'openai',
        model: 'gpt-4o-mini',
        result: {
          text:
            input.purpose === 'flywheel_judge'
              ? '{"verdict":"no","missing_facts":["produto"]}'
              : text,
        },
      }),
    );

    const log = makeLogger();
    const res = await runFlywheelOnce(pool, {} as never, { limit: 10, log: log as never });

    expect(res.judged).toBe(1);
    expect(res.proposals).toBe(0);
    expect(insertsProposta).toHaveLength(0);
    expect(log.warn).toHaveBeenCalledWith(
      'flywheel: proposta do distiller descartada — content ausente ou vazio',
      expect.objectContaining({ organization_id: 'org-1', job_id: turnos[0]!.job_id }),
    );
  });

  it('insere proposta válida do distiller com content aparado', async () => {
    const turnos = [
      { job_id: '00000001-0000-4000-8000-000000000001', organization_id: 'org-1', contact_id: 'c-1' },
    ];
    const insertsProposta: unknown[][] = [];
    const pool = {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        if (sql.includes('from job_queue')) return { rows: turnos, rowCount: turnos.length };
        if (sql.includes('from messages')) return { rows: [{ direction: 'inbound', body: 'oi' }], rowCount: 1 };
        if (sql.includes('from lead_notes')) return { rows: [], rowCount: 0 };
        if (sql.includes('from lead_checkpoints')) return { rows: [], rowCount: 0 };
        if (sql.includes('insert into flywheel_judge_verdicts')) return { rows: [], rowCount: 1 };
        if (sql.includes('insert into flywheel_distiller_proposals')) {
          insertsProposta.push(params);
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }),
    } as never;

    runModelCallMock.mockImplementation(
      async (_pool: unknown, _cfg: unknown, input: { purpose: string }) => ({
        provider: 'openai',
        model: 'gpt-4o-mini',
        result: {
          text:
            input.purpose === 'flywheel_judge'
              ? '{"verdict":"no","missing_facts":["produto"]}'
              : '{"content":"  Preserve fatos de produto ao consolidar notas.  ","scope":"org"}',
        },
      }),
    );

    const res = await runFlywheelOnce(pool, {} as never, { limit: 10, log: makeLogger() as never });
    expect(res.proposals).toBe(1);
    expect(insertsProposta).toHaveLength(1);
    expect(insertsProposta[0]?.[3]).toBe('org_memory_entry');
    expect(insertsProposta[0]?.[4]).toBe('org');
    expect(insertsProposta[0]?.[5]).toBe('Preserve fatos de produto ao consolidar notas.');
  });
});
