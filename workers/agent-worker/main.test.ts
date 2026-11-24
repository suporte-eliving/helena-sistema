import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@sentry/nextjs", () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(async () => true),
}));

import { startMaestroMissionsTicker } from "./main";

function makeLog() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("workers/agent-worker/main — isolamento de missões do Maestro fora do runReaperTick", () => {
  it("runReaperTick não invoca claimAndRunPendingMaestroMissions (trava reaperRunning isolada)", () => {
    const source = readFileSync(path.join(__dirname, "main.ts"), "utf8");
    const inicio = source.indexOf("const runReaperTick = async");
    const fim = source.indexOf("const reaperTimer = setInterval", inicio);
    expect(inicio).toBeGreaterThan(-1);
    expect(fim).toBeGreaterThan(inicio);
    const corpoReaper = source.slice(inicio, fim);

    expect(corpoReaper).toContain("carregarComportamentoPorPool");
    expect(corpoReaper).toContain("reapExpiredJobs");
    expect(corpoReaper).toContain("sincronizarAvisoDoDrain");
    expect(corpoReaper).not.toContain("claimAndRunPendingMaestroMissions");
  });

  it("usa lock independente (maestroRunning): pula tique sobreposto e retoma após conclusão", async () => {
    vi.useFakeTimers();
    const log = makeLog();
    const abort = new AbortController();

    let resolverPrimeira!: (v: {
      claimed: number;
      completed: number;
      awaitingConfirmation: number;
      failed: number;
    }) => void;
    const runMissions = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolverPrimeira = resolve;
          }),
      )
      .mockResolvedValueOnce({ claimed: 1, completed: 1, awaitingConfirmation: 0, failed: 0 });

    const ticker = startMaestroMissionsTicker({
      intervalMs: 1_000,
      workerId: "worker-test-1",
      signal: abort.signal,
      log: log as never,
      runMissions,
    });

    // 1º tique inicia missão demorada
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runMissions).toHaveBeenCalledTimes(1);
    expect(ticker.isRunning()).toBe(true);

    // 2º tique enquanto a 1ª missão ainda corre deve ser pulado pelo lock próprio
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runMissions).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      "drenagem anterior de missões do Maestro ainda em execução — pulando tique",
    );

    // Conclui 1ª missão -> lock libera -> 3º tique roda normalmente
    resolverPrimeira({ claimed: 1, completed: 1, awaitingConfirmation: 0, failed: 0 });
    await Promise.resolve();
    await Promise.resolve();
    expect(ticker.isRunning()).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(runMissions).toHaveBeenCalledTimes(2);

    abort.abort();
    await ticker.drainOnShutdown();
  });

  it("propaga AbortSignal para runMissions e encerra limpo quando abortado no shutdown", async () => {
    vi.useFakeTimers();
    const log = makeLog();
    const abort = new AbortController();
    let sinalRecebido: AbortSignal | null = null;

    const runMissions = vi.fn(
      ({ signal }: { limit: number; workerId: string; signal: AbortSignal }) => {
        sinalRecebido = signal;
        return new Promise<{
          claimed: number;
          completed: number;
          awaitingConfirmation: number;
          failed: number;
        }>((resolve) => {
          signal.addEventListener(
            "abort",
            () => resolve({ claimed: 0, completed: 0, awaitingConfirmation: 0, failed: 0 }),
            { once: true },
          );
        });
      },
    );

    const ticker = startMaestroMissionsTicker({
      intervalMs: 1_000,
      workerId: "worker-test-2",
      signal: abort.signal,
      log: log as never,
      shutdownGraceMs: 2_000,
      runMissions,
    });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(runMissions).toHaveBeenCalledTimes(1);
    expect(sinalRecebido).toBe(abort.signal);

    abort.abort();
    await ticker.drainOnShutdown();
    expect(ticker.isRunning()).toBe(false);
    expect(log.warn).not.toHaveBeenCalled();

    // Nenhum novo tique após abort
    await vi.advanceTimersByTimeAsync(5_000);
    expect(runMissions).toHaveBeenCalledTimes(1);
  });

  it("não trava o shutdown se uma missão ignorar AbortSignal (encerra após shutdownGraceMs)", async () => {
    vi.useFakeTimers();
    const log = makeLog();
    const abort = new AbortController();

    const runMissions = vi.fn(() => new Promise<never>(() => undefined));

    const ticker = startMaestroMissionsTicker({
      intervalMs: 1_000,
      workerId: "worker-test-3",
      signal: abort.signal,
      log: log as never,
      shutdownGraceMs: 500,
      runMissions,
    });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(ticker.isRunning()).toBe(true);

    abort.abort();
    const drain = ticker.drainOnShutdown();
    await vi.advanceTimersByTimeAsync(500);
    await drain;

    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining("não encerrou após sinal"),
      expect.objectContaining({ grace_ms: 500 }),
    );
  });
});
