import { localDateTimeToUtcIso, isValidIanaTimeZone } from "@/lib/channels/marketing/contracts";

export interface ReportRecurrence {
  cadence: "weekly" | "monthly";
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  timezone: string;
}
/** Calendar date is computed in the selected timezone, then converted to UTC. */
export function computeNextReportRunAtUtc(params: ReportRecurrence, after = new Date()): string {
  if (!isValidIanaTimeZone(params.timezone)) throw new Error("Fuso horário inválido.");
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: params.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(after);
  const part = (name: string) => Number(parts.find((p) => p.type === name)!.value);
  const localDate = Date.UTC(part("year"), part("month") - 1, part("day"));
  for (let offset = 0; offset <= 62; offset++) {
    const day = new Date(localDate + offset * 86_400_000);
    if (params.cadence === "weekly" && day.getUTCDay() !== (params.dayOfWeek ?? 1)) continue;
    if (params.cadence === "monthly" && day.getUTCDate() !== (params.dayOfMonth ?? 1)) continue;
    const candidate = localDateTimeToUtcIso(`${day.toISOString().slice(0, 10)}T09:00`, params.timezone);
    if (Date.parse(candidate) > after.getTime()) return candidate;
  }
  throw new Error("Recorrência inválida.");
}
export function reportPeriod(timezone: string, windowDays: number, now: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const p = (name: string) => parts.find((part) => part.type === name)!.value;
  const end = `${p("year")}-${p("month")}-${p("day")}`;
  const days = Math.min(90, Math.max(1, windowDays));
  return { end, start: new Date(Date.parse(`${end}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10) };
}
export function escapeReportHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
