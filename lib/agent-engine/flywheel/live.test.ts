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

import { runFlywheelOnce } from './live';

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
});
