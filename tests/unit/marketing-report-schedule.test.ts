import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ send: vi.fn(), configured: vi.fn(), analytics: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/email/roteador", () => ({ sendEmail: h.send, emailConfigurado: h.configured }));
vi.mock("@/lib/marketing/queries", () => ({ getMarketingAnalyticsReport: h.analytics }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
import { computeNextReportRunAtUtc, reportPeriod } from "@/lib/marketing/report-schedule";
import { runDueMarketingReportSchedules } from "@/lib/channels/marketing/worker";
import type { SupabaseClient } from "@supabase/supabase-js";
const org = "11111111-1111-4111-8111-111111111111";
function fakeDb(failInsert = false, editarAntesDaReserva = false) {
  const schedule: Record<string, unknown> = { id: "schedule", organization_id: org, brand_id: null, title: "Resumo", cadence: "monthly", window_days: 30,
    timezone: "America/Sao_Paulo", recipients: ["cliente@example.com"], day_of_week: 1, day_of_month: 15,
    next_run_at: "2026-11-15T12:00:00Z", updated_at: "2026-10-01T12:00:00Z", created_by: null, organizations: { status: "active", display_name: "Empresa" }, enabled: true, processing_started_at: null };
  const reports: Record<string, unknown>[] = [];
  const db = { from: (table: string) => {
    let rows = table === "marketing_report_schedules" ? [schedule] : reports;
    let patch: Record<string, unknown> | null = null;
    let insert: Record<string, unknown> | null = null;
    const read = (r: Record<string, unknown>, key: string): unknown => key === "organizations.status" ? "active" : r[key];
    const run = () => {
      if (insert && failInsert) return { data: null, error: { message: "insert_failed" } };
      if (insert) { const row = { ...insert, id: "report" }; reports.push(row); return { data: [row], error: null }; }
      if (patch) for (const row of rows) Object.assign(row, patch);
      // O PostgREST devolve um instantâneo. Uma alteração subsequente não muda
      // a versão que a execução carregou para iniciar a reserva.
      const data = rows.map((row) => ({ ...row }));
      if (editarAntesDaReserva && !patch && table === "marketing_report_schedules") {
        schedule.updated_at = "2026-11-15T12:59:58Z";
        schedule.recipients = ["novo@example.com"];
      }
      return { data, error: null };
    };
    const q = {
      select: () => q,
      update: (p: Record<string, unknown>) => { patch = p; return q; },
      insert: (p: Record<string, unknown>) => { insert = p; return q; },
      eq: (key: string, value: unknown) => { rows = rows.filter((r) => read(r, key) === value); return q; },
      is: (key: string, value: unknown) => { rows = rows.filter((r) => read(r, key) === value); return q; },
      lte: (key: string, value: string) => { rows = rows.filter((r) => typeof r[key] === "string" && String(r[key]) <= value); return q; },
      lt: (key: string, value: string) => { rows = rows.filter((r) => typeof r[key] === "string" && String(r[key]) < value); return q; },
      order: () => q, limit: () => q,
      maybeSingle: async () => { const result = run(); return { ...result, data: result.data?.[0] ?? null }; },
      then: (resolve: (r: ReturnType<typeof run>) => unknown) => Promise.resolve(run()).then(resolve),
    };
    return q;
  }} as unknown as SupabaseClient;
  return { db, schedule, reports };
}
beforeEach(() => {
  vi.useRealTimers();
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-15T13:00:00Z"));
  h.audit.mockReset();
  h.configured.mockReset().mockResolvedValue(true);
  h.send.mockReset().mockResolvedValue({ ok: true, id: "email-receipt", via: "smtp" });
  h.analytics.mockReset().mockResolvedValue({ totals: { views: null, reach: null, crossNetworkReachTotal: null }, byNetwork: [], period: {}, includedOrganizations: [], costs: {} });
});
describe("relatórios recorrentes", () => {
  it("mantém dia mensal no calendário, não soma 30 dias", () => {
    expect(computeNextReportRunAtUtc({ cadence: "monthly", dayOfMonth: 15, timezone: "America/Sao_Paulo" }, new Date("2026-01-15T13:00:00Z"))).toBe("2026-02-15T12:00:00.000Z");
  });
  it("usa o dia local e permite a ocorrência de hoje ainda futura", () => {
    expect(computeNextReportRunAtUtc({ cadence: "weekly", dayOfWeek: 1, timezone: "Pacific/Kiritimati" }, new Date("2026-11-15T11:00:00Z"))).toBe("2026-11-15T19:00:00.000Z");
    expect(reportPeriod("America/Sao_Paulo", 7, new Date("2026-11-15T01:00:00Z"))).toEqual({ start: "2026-11-08", end: "2026-11-14" });
  });
  it("salva o relatório com null preservado e envia pelo transporte canônico", async () => {
    const { db, schedule, reports } = fakeDb();
    expect(await runDueMarketingReportSchedules(db)).toBe(1);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ to: ["cliente@example.com"], text: expect.stringContaining("/relatorio/marketing/") }));
    expect((reports[0]!.summary_json as { totals: unknown }).totals).toEqual({ views: null, reach: null, crossNetworkReachTotal: null });
    expect(schedule).toMatchObject({ next_run_at: "2026-12-15T12:00:00.000Z", processing_started_at: null, last_email_receipt: { via: "smtp", id: "email-receipt" } });
  });
  it("não envia nem conta sucesso quando o relatório não foi salvo", async () => {
    const { db, schedule } = fakeDb(true);
    expect(await runDueMarketingReportSchedules(db)).toBe(0);
    expect(h.send).not.toHaveBeenCalled();
    expect(schedule.enabled).toBe(false);
    expect(schedule.last_run_at).toBeUndefined();
    expect(schedule.last_error).toContain("nenhum e-mail");
  });
  it("pausa erro de envio sem marcar como concluído nem reenviar no próximo cron", async () => {
    h.send.mockResolvedValue({ ok: false, error: "send_failed", via: "smtp" });
    const { db, schedule } = fakeDb();
    expect(await runDueMarketingReportSchedules(db)).toBe(0);
    expect(await runDueMarketingReportSchedules(db)).toBe(0);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(schedule).toMatchObject({ enabled: false, processing_started_at: null });
    expect(schedule.last_run_at).toBeUndefined();
    expect(schedule.last_error).toContain("não confirmado");
  });
  it("um segundo worker não envia a mesma ocorrência já reclamada", async () => {
    const { db } = fakeDb();
    h.send.mockImplementation(async () => {
      expect(await runDueMarketingReportSchedules(db)).toBe(0);
      return { ok: true, id: "email-receipt", via: "smtp" };
    });
    expect(await runDueMarketingReportSchedules(db)).toBe(1);
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it("recusa envio sem transporte configurado", async () => {
    h.configured.mockResolvedValue(false);
    const { db, schedule } = fakeDb();
    expect(await runDueMarketingReportSchedules(db)).toBe(0);
    expect(h.send).not.toHaveBeenCalled();
    expect(schedule.enabled).toBe(false);
    expect(schedule.last_error).toContain("não configurado");
  });
});

describe("Reserva da ocorrência do relatório", () => {
  it("não utiliza destinatários de uma leitura anterior à edição da agenda", async () => {
    const { db, reports, schedule } = fakeDb(false, true);
    expect(await runDueMarketingReportSchedules(db)).toBe(0);
    expect(schedule.recipients).toEqual(["novo@example.com"]);
    expect(schedule.enabled).toBe(true);
    expect(reports).toHaveLength(0);
    expect(h.analytics).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("não envia nem substitui o recibo se outra execução tomou a reserva", async () => {
    const { db, schedule, reports } = fakeDb();
    h.analytics.mockImplementationOnce(async () => {
      schedule.processing_started_at = "2026-11-15T13:16:00Z";
      schedule.last_report_id = "mais-recente";
      return { byNetwork: [], totals: {}, costs: {} };
    });
    expect(await runDueMarketingReportSchedules(db)).toBe(0);
    expect(reports).toHaveLength(1);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
    expect(schedule).toMatchObject({
      processing_started_at: "2026-11-15T13:16:00Z",
      enabled: true,
      last_report_id: "mais-recente",
    });
  });

  it("não confirma e não reenvia se o transporte aceitou depois da pausa", async () => {
    const { db, schedule } = fakeDb();
    h.send.mockImplementationOnce(async () => {
      schedule.processing_started_at = null;
      schedule.enabled = false;
      schedule.last_error = "Confirme o envio anterior.";
      return { ok: true, id: "recibo-local", via: "smtp" };
    });
    expect(await runDueMarketingReportSchedules(db)).toBe(0);
    expect(await runDueMarketingReportSchedules(db)).toBe(0);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.audit).not.toHaveBeenCalled();
    expect(schedule).toMatchObject({
      enabled: false,
      processing_started_at: null,
      last_error: "Confirme o envio anterior.",
      next_run_at: "2026-11-15T12:00:00Z",
    });
  });
});
