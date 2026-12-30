/**
 * Relógio local dos crons HTTP. Em prod o crontab da VPS chama as mesmas
 * rotas; o Next em `pnpm dev` não chama sozinho.
 *
 * Não mexe em produção por acidente: por padrão chama SEMPRE
 * `http://127.0.0.1:3000` — só muda quando `DEV_CRONS_BASE_URL` for passado
 * explicitamente (nunca herda `NEXT_PUBLIC_APP_URL` de staging/ngrok).
 * O risco continua sendo o *banco*: se .env.local aponta para o mesmo Supabase
 * da VPS, este loop compete com o cron de lá.
 *
 * Uso (app já no ar):
 *   pnpm dev:crons
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_BASE_URL = "http://127.0.0.1:3000";
export const DEFAULT_TICK_INTERVAL_MS = 15_000;
export const REQUEST_TIMEOUT_MS = 25_000;

export interface DevCronRoute {
  readonly path: string;
  readonly method: "POST" | "GET";
  readonly intervalMs: number;
  readonly timeoutMs?: number;
}

const SEC = 1_000;
const MIN = 60 * SEC;

/**
 * Cadências locais por rota (métodos verificados em `app/api/v1/cron/<rota>/route.ts`).
 * - Filas e workers rápidos: 15s–60s
 * - Social e prospecção: 60s (drive sync a cada 5 min; timeout ampliado p/ uploads/Drive)
 * - Métricas sociais: 5 min
 * - Saúde de credenciais e canais: 15 min (nunca a cada 15s)
 */
export const CRON_ROUTES: readonly DevCronRoute[] = [
  { path: "/api/v1/cron/event-log-drain", method: "POST", intervalMs: 15 * SEC },
  { path: "/api/v1/cron/routing-worker", method: "POST", intervalMs: 15 * SEC },
  { path: "/api/v1/cron/followup-flow-worker", method: "POST", intervalMs: 30 * SEC },
  { path: "/api/v1/cron/campaign-worker", method: "POST", intervalMs: 30 * SEC },
  { path: "/api/v1/cron/recover-stuck-messages", method: "POST", intervalMs: 60 * SEC },
  { path: "/api/v1/cron/agenda-reminder", method: "POST", intervalMs: 60 * SEC },
  { path: "/api/v1/cron/task-reminder", method: "POST", intervalMs: 60 * SEC },
  { path: "/api/v1/cron/snooze-watcher", method: "POST", intervalMs: 60 * SEC },
  { path: "/api/v1/cron/prospecting", method: "POST", intervalMs: 60 * SEC, timeoutMs: 60 * SEC },
  { path: "/api/v1/cron/marketing-publish", method: "POST", intervalMs: 60 * SEC, timeoutMs: 180 * SEC },
  { path: "/api/v1/cron/social-publish", method: "POST", intervalMs: 60 * SEC, timeoutMs: 180 * SEC },
  { path: "/api/v1/cron/social-comments-automation", method: "POST", intervalMs: 60 * SEC, timeoutMs: 60 * SEC },
  { path: "/api/v1/cron/social-drive-sync", method: "POST", intervalMs: 5 * MIN, timeoutMs: 120 * SEC },
  { path: "/api/v1/cron/social-metrics-sync", method: "POST", intervalMs: 5 * MIN, timeoutMs: 60 * SEC },
  { path: "/api/v1/cron/ai-credentials-health", method: "POST", intervalMs: 15 * MIN },
  { path: "/api/v1/cron/channel-health", method: "POST", intervalMs: 15 * MIN },
] as const;

export interface DevCronsLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface DevCronsRunnerOptions {
  baseUrl: string;
  secret: string;
  routes?: readonly DevCronRoute[];
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  log?: DevCronsLogger;
}

export interface TickResult {
  skipped: boolean;
  ran: string[];
  failed: string[];
}

export function resolveBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.DEV_CRONS_BASE_URL?.trim();
  return (raw || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

export function resolveTickIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.DEV_CRON_INTERVAL_MS?.trim();
  if (!raw) return DEFAULT_TICK_INTERVAL_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TICK_INTERVAL_MS;
}

function requiredEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) {
    throw new Error(`${name} ausente — rode com --env-file-if-exists=.env.local`);
  }
  return v;
}

function supabaseHost(): string {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").host || "(sem URL)";
  } catch {
    return "(URL inválida)";
  }
}

export function createDevCronsRunner(options: DevCronsRunnerOptions): {
  tick: () => Promise<TickResult>;
} {
  const routes = options.routes ?? CRON_ROUTES;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const log = options.log ?? console;

  let running = false;
  const lastRunAt = new Map<string, number>();

  async function tick(): Promise<TickResult> {
    if (running) {
      log.warn("[dev-crons] tick anterior ainda em execução — pulando rodada");
      return { skipped: true, ran: [], failed: [] };
    }
    running = true;
    const ran: string[] = [];
    const failed: string[] = [];
    const tickStartedAt = now();

    try {
      for (const route of routes) {
        const last = lastRunAt.get(route.path);
        if (last !== undefined && tickStartedAt - last < route.intervalMs) {
          continue;
        }
        lastRunAt.set(route.path, tickStartedAt);
        try {
          const routeTimeoutMs = route.timeoutMs ?? timeoutMs;
          const res = await fetchImpl(`${options.baseUrl}${route.path}`, {
            method: route.method,
            headers: { Authorization: `Bearer ${options.secret}` },
            signal: AbortSignal.timeout(routeTimeoutMs),
          });
          const body = await res.text();
          const snippet = body.length > 240 ? `${body.slice(0, 240)}…` : body;
          log.info(`[dev-crons] ${route.method} ${route.path} → ${res.status} ${snippet}`);
          ran.push(route.path);
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          log.error(`[dev-crons] ${route.method} ${route.path} falhou: ${detail}`);
          failed.push(route.path);
        }
      }
      return { skipped: false, ran, failed };
    } finally {
      running = false;
    }
  }

  return { tick };
}

export async function main(): Promise<void> {
  const base = resolveBaseUrl();
  const intervalMs = resolveTickIntervalMs();
  const secret = process.env.INTERNAL_CRON_SECRET?.trim() || requiredEnv("INTERNAL_SECRET");

  console.info("[dev-crons] alvo HTTP", base);
  console.info("[dev-crons] banco (Supabase)", supabaseHost());
  console.info(
    "[dev-crons] se esse host for o da VPS, pare — o drain local disputa event_log/job_queue com produção",
  );
  console.info(
    `[dev-crons] tick ${intervalMs}ms (${CRON_ROUTES.length} rotas com cadência individual) — Ctrl+C encerra`,
  );

  const runner = createDevCronsRunner({ baseUrl: base, secret });
  await runner.tick();
  setInterval(() => {
    void runner.tick().catch((err: unknown) => {
      console.error("[dev-crons] tick falhou", err instanceof Error ? err.message : err);
    });
  }, intervalMs);
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const resolvedEntry = path.resolve(entry);
  const resolvedSelf = path.resolve(fileURLToPath(import.meta.url));
  return process.platform === "win32"
    ? resolvedEntry.toLowerCase() === resolvedSelf.toLowerCase()
    : resolvedEntry === resolvedSelf;
}

if (isDirectExecution()) {
  void main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
