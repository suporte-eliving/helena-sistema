import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { redisCtorMock, redisSetMock, redisDelMock } = vi.hoisted(() => ({
  redisCtorMock: vi.fn(),
  redisSetMock: vi.fn(),
  redisDelMock: vi.fn(),
}));

vi.mock("@upstash/redis", () => ({
  Redis: class FakeRedis {
    constructor(opts: unknown) {
      redisCtorMock(opts);
    }
    set = redisSetMock;
    del = redisDelMock;
  },
}));

describe("lib/ai/rag/debounce — retry:false e limpeza do timer no finally", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    redisCtorMock.mockReset();
    redisSetMock.mockReset();
    redisDelMock.mockReset();
    vi.doMock("@/lib/env", () => ({
      env: {
        UPSTASH_REDIS_REST_URL: "https://redis-teste.exemplo",
        UPSTASH_REDIS_REST_TOKEN: "tok-teste",
      },
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("@/lib/env");
  });

  it("instancia Redis com retry: false e não deixa timer pendente após acquireDebounce", async () => {
    redisSetMock.mockResolvedValue("OK");
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");

    const { acquireDebounce } = await import("./debounce");
    const acquired = await acquireDebounce("org:kb:1", 30);

    expect(acquired).toBe(true);
    expect(redisCtorMock).toHaveBeenCalledWith({
      url: "https://redis-teste.exemplo",
      token: "tok-teste",
      retry: false,
    });
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    clearSpy.mockRestore();
  });

  it("limpa o timer no finally também em caso de falha do Redis e no releaseDebounce", async () => {
    redisSetMock.mockRejectedValue(new Error("ECONNREFUSED"));
    redisDelMock.mockResolvedValue(1);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");

    const { acquireDebounce, releaseDebounce } = await import("./debounce");
    const acquired = await acquireDebounce("org:kb:2", 30);
    await releaseDebounce("org:kb:2");

    // Falha aberta no acquire
    expect(acquired).toBe(true);
    expect(clearSpy).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);

    clearSpy.mockRestore();
    warnSpy.mockRestore();
  });
});
