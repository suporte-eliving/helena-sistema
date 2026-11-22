import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  CRON_ROUTES,
  DEFAULT_BASE_URL,
  DEFAULT_TICK_INTERVAL_MS,
  createDevCronsRunner,
  resolveBaseUrl,
  resolveTickIntervalMs,
  type DevCronRoute,
} from "./dev-crons";

const RAIZ = path.resolve(__dirname, "..");

function silentLog() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe("dev-crons: resolução de base URL e intervalo", () => {
  it("usa http://127.0.0.1:3000 por padrão e NUNCA herda NEXT_PUBLIC_APP_URL", () => {
    expect(
      resolveBaseUrl({
        NODE_ENV: "development",
        NEXT_PUBLIC_APP_URL: "https://staging.example.ngrok-free.app",
      }),
    ).toBe(DEFAULT_BASE_URL);
    expect(DEFAULT_BASE_URL).toBe("http://127.0.0.1:3000");
  });

  it("respeita DEV_CRONS_BASE_URL explícito (removendo barra final) e cai no default se vazio", () => {
    expect(
      resolveBaseUrl({
        NODE_ENV: "development",
        DEV_CRONS_BASE_URL: " http://127.0.0.1:3005/// ",
        NEXT_PUBLIC_APP_URL: "https://staging.example.com",
      }),
    ).toBe("http://127.0.0.1:3005");

    expect(
      resolveBaseUrl({
        NODE_ENV: "development",
        DEV_CRONS_BASE_URL: "   ",
        NEXT_PUBLIC_APP_URL: "https://staging.example.com",
      }),
    ).toBe("http://127.0.0.1:3000");
  });

  it("resolveTickIntervalMs valida valores positivos e usa 15s por padrão", () => {
    expect(resolveTickIntervalMs({ NODE_ENV: "development" })).toBe(DEFAULT_TICK_INTERVAL_MS);
    expect(resolveTickIntervalMs({ NODE_ENV: "development", DEV_CRON_INTERVAL_MS: "" })).toBe(15_000);
    expect(resolveTickIntervalMs({ NODE_ENV: "development", DEV_CRON_INTERVAL_MS: "0" })).toBe(15_000);
    expect(resolveTickIntervalMs({ NODE_ENV: "development", DEV_CRON_INTERVAL_MS: "abc" })).toBe(15_000);
    expect(resolveTickIntervalMs({ NODE_ENV: "development", DEV_CRON_INTERVAL_MS: "5000" })).toBe(5_000);
  });
});

describe("dev-crons: contrato das rotas e cadências", () => {
  it("toda rota configurada existe em app/api/v1/cron e exporta o método HTTP configurado", () => {
    expect(CRON_ROUTES.length).toBeGreaterThanOrEqual(14);
    for (const route of CRON_ROUTES) {
      const slug = route.path.replace(/^\/api\/v1\/cron\//, "");
      const routeFile = path.join(RAIZ, "app", "api", "v1", "cron", slug, "route.ts");
      expect(existsSync(routeFile), `rota ausente no disco: ${routeFile}`).toBe(true);

      const src = readFileSync(routeFile, "utf8");
      const exportsMethod = new RegExp(
        `export\\s+(?:async\\s+function|const)\\s+${route.method}\\b`,
      ).test(src);
      expect(
        exportsMethod,
        `${route.path} configurada como ${route.method}, mas route.ts não exporta ${route.method}`,
      ).toBe(true);
    }
  });

  it("ai-credentials-health e channel-health rodam a cada 15 min e social-metrics-sync a cada 5 min", () => {
    const byPath = new Map(CRON_ROUTES.map((r) => [r.path, r]));

    expect(byPath.get("/api/v1/cron/ai-credentials-health")?.intervalMs).toBe(15 * 60_000);
    expect(byPath.get("/api/v1/cron/channel-health")?.intervalMs).toBe(15 * 60_000);
    expect(byPath.get("/api/v1/cron/social-metrics-sync")?.intervalMs).toBe(5 * 60_000);

    for (const fast of [
      "/api/v1/cron/routing-worker",
      "/api/v1/cron/campaign-worker",
      "/api/v1/cron/recover-stuck-messages",
      "/api/v1/cron/agenda-reminder",
      "/api/v1/cron/task-reminder",
      "/api/v1/cron/snooze-watcher",
    ]) {
      const entry = byPath.get(fast);
      expect(entry, `falta rota rápida ${fast}`).toBeDefined();
      expect(entry!.intervalMs).toBeGreaterThanOrEqual(15_000);
      expect(entry!.intervalMs).toBeLessThanOrEqual(60_000);
    }

    for (const medium of [
      "/api/v1/cron/social-publish",
      "/api/v1/cron/social-comments-automation",
      "/api/v1/cron/prospecting",
    ]) {
      const entry = byPath.get(medium);
      expect(entry, `falta rota ${medium}`).toBeDefined();
      expect(entry!.intervalMs).toBeGreaterThanOrEqual(30_000);
      expect(entry!.intervalMs).toBeLessThanOrEqual(60_000);
    }
  });
});

describe("dev-crons: agendador por rota, guarda de sobreposição e isolamento de erros", () => {
  it("respeita cadências individuais (não martela rotas de 5m/15m a cada 15s)", async () => {
    let clock = 0;
    const calls: Array<{ url: string; method?: string; auth?: string; hasSignal: boolean }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      calls.push({
        url: String(input),
        method: init?.method,
        auth: headers?.Authorization,
        hasSignal: init?.signal instanceof AbortSignal,
      });
      return new Response('{"ok":true}', { status: 200 });
    });

    const runner = createDevCronsRunner({
      baseUrl: "http://127.0.0.1:3000",
      secret: "segredo-local",
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => clock,
      log: silentLog(),
    });

    // t = 0: todas as rotas vencem na primeira rodada
    const r0 = await runner.tick();
    expect(r0.skipped).toBe(false);
    expect(r0.ran).toHaveLength(CRON_ROUTES.length);
    expect(calls.every((c) => c.auth === "Bearer segredo-local" && c.hasSignal)).toBe(true);

    // t = 15s: apenas rotas de 15s rodam; ai-credentials-health NÃO roda
    clock = 15_000;
    const r15 = await runner.tick();
    expect(r15.ran).toEqual(["/api/v1/cron/event-log-drain", "/api/v1/cron/routing-worker"]);
    expect(r15.ran).not.toContain("/api/v1/cron/ai-credentials-health");
    expect(r15.ran).not.toContain("/api/v1/cron/channel-health");
    expect(r15.ran).not.toContain("/api/v1/cron/social-metrics-sync");

    // t = 5 min: social-metrics-sync volta a rodar, health checks ainda não
    clock = 5 * 60_000;
    const r5m = await runner.tick();
    expect(r5m.ran).toContain("/api/v1/cron/social-metrics-sync");
    expect(r5m.ran).not.toContain("/api/v1/cron/ai-credentials-health");
    expect(r5m.ran).not.toContain("/api/v1/cron/channel-health");

    // t = 15 min: health checks rodam novamente
    clock = 15 * 60_000;
    const r15m = await runner.tick();
    expect(r15m.ran).toContain("/api/v1/cron/ai-credentials-health");
    expect(r15m.ran).toContain("/api/v1/cron/channel-health");
  });

  it("impede sobreposição concorrente quando um tick ainda está em andamento", async () => {
    const routes: DevCronRoute[] = [
      { path: "/api/v1/cron/routing-worker", method: "POST", intervalMs: 15_000 },
    ];
    let releaseFirst!: () => void;
    let clock = 0;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          releaseFirst = () => resolve(new Response("ok", { status: 200 }));
        }),
    );
    const log = silentLog();
    const runner = createDevCronsRunner({
      baseUrl: "http://127.0.0.1:3000",
      secret: "s",
      routes,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => clock,
      log,
    });

    const firstTick = runner.tick();
    clock = 15_000;
    const overlapping = await runner.tick();

    expect(overlapping).toEqual({ skipped: true, ran: [], failed: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);

    releaseFirst();
    const firstResult = await firstTick;
    expect(firstResult).toEqual({
      skipped: false,
      ran: ["/api/v1/cron/routing-worker"],
      failed: [],
    });

    // Após concluir, a guarda libera e o próximo tick roda normalmente
    clock = 30_000;
    fetchMock.mockResolvedValueOnce(new Response("ok", { status: 200 }));
    const nextResult = await runner.tick();
    expect(nextResult.skipped).toBe(false);
    expect(nextResult.ran).toEqual(["/api/v1/cron/routing-worker"]);
  });

  it("isola falhas por rota para que um erro/timeout não aborte as demais rotas do tick", async () => {
    const routes: DevCronRoute[] = [
      { path: "/api/v1/cron/routing-worker", method: "POST", intervalMs: 15_000 },
      { path: "/api/v1/cron/campaign-worker", method: "POST", intervalMs: 30_000 },
      { path: "/api/v1/cron/snooze-watcher", method: "POST", intervalMs: 60_000 },
    ];
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/campaign-worker")) {
        throw new Error("The operation was aborted due to timeout");
      }
      return new Response("ok", { status: 200 });
    });
    const log = silentLog();
    const runner = createDevCronsRunner({
      baseUrl: "http://127.0.0.1:3000",
      secret: "s",
      routes,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => 0,
      log,
    });

    const result = await runner.tick();
    expect(result.skipped).toBe(false);
    expect(result.ran).toEqual(["/api/v1/cron/routing-worker", "/api/v1/cron/snooze-watcher"]);
    expect(result.failed).toEqual(["/api/v1/cron/campaign-worker"]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  it("dá timeout ampliado para rotas pesadas de Drive e upload social", () => {
    const drive = CRON_ROUTES.find((r) => r.path === "/api/v1/cron/social-drive-sync");
    const pub = CRON_ROUTES.find((r) => r.path === "/api/v1/cron/social-publish");
    expect(drive?.timeoutMs).toBeGreaterThanOrEqual(120_000);
    expect(pub?.timeoutMs).toBeGreaterThanOrEqual(180_000);
  });
});
