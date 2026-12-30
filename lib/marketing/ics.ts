import { createHash } from "node:crypto";
import { statusEditorialNoBanco } from "./status-editorial";

export interface CalendarEventForIcs {
  id: string;
  title: string;
  description?: string | null;
  event_kind?: string | null;
  starts_on: string; // YYYY-MM-DD
  ends_on?: string | null; // YYYY-MM-DD
  recurrence_rule?: string | null;
  external_uid?: string | null;
}

export interface MarketingPostForIcs {
  id: string;
  title: string;
  content?: string | null;
  status: string;
  entry_kind?: string | null;
  scheduled_for?: string | null; // ISO UTC
  due_at?: string | null; // ISO UTC
  platforms?: string[];
}

export interface ParsedIcsEvent {
  external_uid: string;
  title: string;
  description: string;
  starts_on: string; // YYYY-MM-DD
  ends_on: string | null; // YYYY-MM-DD
  recurrence_rule: "YEARLY" | null;
  event_kind: "ics_imported" | "seasonal" | "holiday";
}

const MAX_ICS_BYTES = 1_048_576; // 1 MiB
const MAX_ICS_EVENTS = 500;

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

export function unescapeIcsText(value: string): string {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

function foldIcsLine(line: string): string {
  const maxBytes = 75;
  if (Buffer.byteLength(line, "utf8") <= maxBytes) {
    return line;
  }

  const parts: string[] = [];
  let current = "";
  let currentBytes = 0;

  for (const ch of line) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    const limit = parts.length === 0 ? maxBytes : maxBytes - 1;
    if (currentBytes + chBytes > limit && current.length > 0) {
      parts.push(parts.length === 0 ? current : ` ${current}`);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    parts.push(parts.length === 0 ? current : ` ${current}`);
  }
  return parts.join("\r\n");
}

function formatDateOnlyCompact(isoDate: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return null;
  return `${match[1]}${match[2]}${match[3]}`;
}

function addDaysToIsoDate(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate.trim());
  if (!match) return isoDate;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days);
  const d = new Date(utc);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatUtcTimestampCompact(isoUtc: string): string | null {
  const d = new Date(isoUtc);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
  );
}

function deterministicUid(prefix: string, rawKey: string): string {
  const digest = createHash("sha256").update(`${prefix}:${rawKey}`).digest("hex").slice(0, 28);
  return `${prefix}-${digest}@marketing.local`;
}

/**
 * Gera um calendário iCalendar RFC 5545 válido contendo datas sazonais e postagens agendadas.
 */
export function exportCalendarToIcs(
  events: readonly CalendarEventForIcs[],
  posts: readonly MarketingPostForIcs[],
  orgName: string,
): string {
  const dtstamp = formatUtcTimestampCompact(new Date().toISOString()) ?? "20260101T000000Z";
  const safeOrgName = orgName.trim() || "Calendário Editorial";
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Marketing Editorial//Calendario Sazonal PT-BR//PT",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeIcsText(`${safeOrgName} - Marketing`)}`,
  ];

  for (const ev of events) {
    const dtStart = formatDateOnlyCompact(ev.starts_on);
    if (!dtStart) continue;

    const inclusiveEnd = ev.ends_on && ev.ends_on >= ev.starts_on ? ev.ends_on : ev.starts_on;
    const exclusiveEnd = formatDateOnlyCompact(addDaysToIsoDate(inclusiveEnd, 1)) ?? dtStart;
    const uid =
      ev.external_uid && /^[A-Za-z0-9._@:+/-]{3,200}$/.test(ev.external_uid)
        ? ev.external_uid
        : deterministicUid("sazonal", ev.id || `${ev.starts_on}:${ev.title}`);

    const cleanTitle = ev.title.replace(/^\[SAZONAL\]\s*/i, "").trim();
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(`DTSTART;VALUE=DATE:${dtStart}`);
    lines.push(`DTEND;VALUE=DATE:${exclusiveEnd}`);
    if (ev.recurrence_rule && /YEARLY/i.test(ev.recurrence_rule)) {
      lines.push("RRULE:FREQ=YEARLY");
    }
    lines.push(`SUMMARY:${escapeIcsText(`[SAZONAL] ${cleanTitle}`)}`);
    const descParts = [
      "Tipo: Data sazonal / lembrete editorial (não dispara publicação automática).",
      ev.description?.trim() ? ev.description.trim() : null,
    ].filter((part): part is string => Boolean(part));
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join("\n"))}`);
    lines.push("TRANSP:TRANSPARENT");
    lines.push("END:VEVENT");
  }

  for (const post of posts) {
    const anchorIso = post.scheduled_for ?? post.due_at;
    if (!anchorIso) continue;
    const dtStart = formatUtcTimestampCompact(anchorIso);
    if (!dtStart) continue;

    const startMs = new Date(anchorIso).getTime();
    const dtEnd =
      formatUtcTimestampCompact(new Date(startMs + 30 * 60 * 1000).toISOString()) ?? dtStart;
    const uid = deterministicUid("postagem", post.id);
    // A data persiste no histórico. Uma entrega cancelada isoladamente não cancela os demais destinos.
    const cancelado = statusEditorialNoBanco(post.status) === "cancelled";
    const cleanTitle = post.title.replace(/^\[POSTAGEM\]\s*/i, "").trim();
    const channelsLabel =
      post.platforms && post.platforms.length > 0 ? post.platforms.join(", ") : "Não definido";
    const snippet = (post.content ?? "").trim().slice(0, 280);
    const descParts = [
      `Status editorial: ${cancelado ? "Cancelado" : post.status}`,
      `Tipo: ${post.entry_kind ?? "post"}`,
      `Canais: ${channelsLabel}`,
      snippet ? `Resumo: ${snippet}` : null,
    ].filter((part): part is string => Boolean(part));

    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${uid}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(`DTSTART:${dtStart}`);
    lines.push(`DTEND:${dtEnd}`);
    if (cancelado) lines.push("STATUS:CANCELLED");
    lines.push(`SUMMARY:${escapeIcsText(`[POSTAGEM] ${cancelado ? "[Cancelado] " : ""}${cleanTitle}`)}`);
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join("\n"))}`);
    lines.push(cancelado ? "TRANSP:TRANSPARENT" : "TRANSP:OPAQUE");
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}

function parseIcsDateValue(rawValue: string): { date: string; isDateOnly: boolean } | null {
  const clean = rawValue.trim();
  const m = /^(\d{4})(\d{2})(\d{2})(?:T\d{6}Z?)?$/.exec(clean);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  const isoDate = `${m[1]}-${m[2]}-${m[3]}`;
  return { date: isoDate, isDateOnly: !clean.includes("T") };
}

/**
 * Interpreta um arquivo `.ics` (RFC 5545) com limites seguros de tamanho e quantidade,
 * devolvendo eventos prontos para gravação idempotente por `(organization_id, external_uid)`.
 */
export function parseIcsCalendarEvents(icsContent: string): ParsedIcsEvent[] {
  if (typeof icsContent !== "string" || !icsContent.trim()) {
    throw new Error("O arquivo .ics enviado está vazio.");
  }
  if (Buffer.byteLength(icsContent, "utf8") > MAX_ICS_BYTES) {
    throw new Error("O arquivo .ics excede o tamanho máximo permitido de 1 MB.");
  }

  const unfolded = icsContent.replace(/\r?\n[ \t]/g, "");
  if (!/BEGIN:VCALENDAR/i.test(unfolded) || !/END:VCALENDAR/i.test(unfolded)) {
    throw new Error("Formato iCalendar inválido: bloco VCALENDAR ausente.");
  }

  const lines = unfolded.split(/\r?\n/);
  const parsed: ParsedIcsEvent[] = [];
  const seenUids = new Set<string>();

  let insideEvent = false;
  let props: Record<string, { params: string; value: string }> = {};

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^BEGIN:VEVENT$/i.test(line)) {
      insideEvent = true;
      props = {};
      continue;
    }

    if (/^END:VEVENT$/i.test(line)) {
      if (!insideEvent) continue;
      insideEvent = false;

      if (parsed.length >= MAX_ICS_EVENTS) {
        throw new Error(`O arquivo .ics ultrapassa o limite de ${MAX_ICS_EVENTS} eventos por importação.`);
      }

      const dtStartProp = props.DTSTART;
      const summaryProp = props.SUMMARY;
      if (!dtStartProp || !summaryProp) {
        continue;
      }

      const startParsed = parseIcsDateValue(dtStartProp.value);
      if (!startParsed) continue;

      const rawSummary = unescapeIcsText(summaryProp.value).trim();
      // Ignora postagens operacionais reimportadas por engano caso venham de um export misto
      if (/^\[POSTAGEM\]\s*/i.test(rawSummary)) {
        continue;
      }

      const cleanTitle = rawSummary.replace(/^\[SAZONAL\]\s*/i, "").trim().slice(0, 180);
      if (!cleanTitle) continue;

      let endsOn: string | null = null;
      const dtEndProp = props.DTEND;
      if (dtEndProp) {
        const endParsed = parseIcsDateValue(dtEndProp.value);
        if (endParsed) {
          const adjustedEnd =
            endParsed.isDateOnly && endParsed.date > startParsed.date
              ? addDaysToIsoDate(endParsed.date, -1)
              : endParsed.date;
          endsOn = adjustedEnd > startParsed.date ? adjustedEnd : null;
        }
      }

      const rruleRaw = props.RRULE?.value ?? "";
      const recurrenceRule: "YEARLY" | null = /FREQ=YEARLY/i.test(rruleRaw) ? "YEARLY" : null;
      const description = unescapeIcsText(props.DESCRIPTION?.value ?? "")
        .replace(/^Tipo:\s*Data sazonal[^\n]*\n?/i, "")
        .trim()
        .slice(0, 2000);

      const rawUid = unescapeIcsText(props.UID?.value ?? "").trim();
      const externalUid =
        rawUid.length >= 3 && rawUid.length <= 200
          ? rawUid
          : `ics-${createHash("sha256")
              .update(`${startParsed.date}|${cleanTitle}|${recurrenceRule ?? ""}`)
              .digest("hex")
              .slice(0, 28)}`;

      if (seenUids.has(externalUid)) {
        continue;
      }
      seenUids.add(externalUid);

      const eventKind: ParsedIcsEvent["event_kind"] = /feriado|natal|ano novo|carnaval|pascoa|páscoa/i.test(
        cleanTitle,
      )
        ? "holiday"
        : /^\[SAZONAL\]/i.test(rawSummary)
          ? "seasonal"
          : "ics_imported";

      parsed.push({
        external_uid: externalUid,
        title: cleanTitle,
        description,
        starts_on: startParsed.date,
        ends_on: endsOn,
        recurrence_rule: recurrenceRule,
        event_kind: eventKind,
      });
      continue;
    }

    if (!insideEvent) continue;

    const colonIndex = line.indexOf(":");
    if (colonIndex <= 0) continue;

    const head = line.slice(0, colonIndex);
    const value = line.slice(colonIndex + 1);
    const semiIndex = head.indexOf(";");
    const key = (semiIndex >= 0 ? head.slice(0, semiIndex) : head).toUpperCase();
    const params = semiIndex >= 0 ? head.slice(semiIndex + 1) : "";

    if (!(key in props)) {
      props[key] = { params, value };
    }
  }

  return parsed;
}
