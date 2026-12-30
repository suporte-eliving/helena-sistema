import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { validarEmpresaCalendario } from "../validar-empresa";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { getNetworkLabel, MARKETING_NETWORKS } from "@/lib/channels/marketing/contracts";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { exportCalendarToIcs, parseIcsCalendarEvents } from "@/lib/marketing/ics";
import { importarEventosCalendario } from "@/lib/marketing/importar-calendario";
import { getMarketingCalendarRange } from "@/lib/marketing/queries";
import { createAdminClient } from "@/lib/supabase/admin";

const exportIcsQuerySchema = z.object({
  from: z.string().datetime().optional(),
  network: z.enum(MARKETING_NETWORKS).optional(),
  to: z.string().datetime().optional(),
  brand_id: z.string().uuid().optional(),
  campaign_id: z.string().uuid().optional(),
});

const importIcsBodySchema = z.object({
  ics_content: z.string().min(10, "Envie o conteúdo válido do arquivo .ics.").max(1_100_000),
  brand_id: z.string().uuid().nullable().optional(),
  campaign_id: z.string().uuid().nullable().optional(),
});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const rawQuery = Object.fromEntries(req.nextUrl.searchParams.entries());
  // Links antigos usavam "marca". Ignorar o filtro exportaria todas as marcas.
  const marcas = [...req.nextUrl.searchParams.getAll("brand_id"), ...req.nextUrl.searchParams.getAll("marca")];
  if (new Set(marcas).size > 1) {
    return fail("validation_failed", "Selecione uma única marca para exportar.", 422, { requestId });
  }
  const parsed = exportIcsQuerySchema.safeParse({ ...rawQuery, brand_id: marcas[0] });
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Parâmetros de exportação .ics inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_calendar_ics",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;
  const erroEmpresa = validarEmpresaCalendario(req, authz.org.orgId, requestId);
  if (erroEmpresa) return erroEmpresa;

  const now = Date.now();
  const fromIso = parsed.data.from ?? new Date(now - 30 * 86_400_000).toISOString();
  const toIso = parsed.data.to ?? new Date(now + 180 * 86_400_000).toISOString();

  if (Date.parse(fromIso) > Date.parse(toIso)) {
    return fail("validation_failed", "O início do intervalo deve ser anterior ao fim.", 422, { requestId });
  }

  try {
    const calendar = await getMarketingCalendarRange({
      organizationId: authz.org.orgId,
      fromIso,
      toIso,
      network: parsed.data.network,
      brandId: parsed.data.brand_id,
      campaignId: parsed.data.campaign_id,
    });

    const eventsForIcs = calendar.seasonalEvents.map((ev) => ({
      id: `${ev.id}:${ev.occurrence_starts_on}`,
      title: ev.title,
      description: ev.description,
      event_kind: ev.event_kind,
      starts_on: ev.occurrence_starts_on,
      ends_on: ev.occurrence_ends_on,
      recurrence_rule: null, // ocorrência já expandida para o período exportado
      external_uid: ev.external_uid && /YEARLY/i.test(ev.recurrence_rule ?? "")
        ? ev.external_uid + "-" + ev.occurrence_starts_on.slice(0, 4)
        : ev.external_uid,
    }));

    const postsForIcs = calendar.editorialEntries.map((rawEntry) => {
      const p = rawEntry as Record<string, unknown>;
      const conferir = p.requires_reconciliation === true ||
        (p.status === "scheduled" && p.schedule_confirmed !== true);
      const rawTargets = Array.isArray(p.targets) ? p.targets : [];
      const platforms = rawTargets
        .map((t) =>
          t && typeof t === "object" && typeof (t as Record<string, unknown>).platform === "string"
            ? getNetworkLabel((t as Record<string, unknown>).platform as string)
            : null,
        )
        .filter((v): v is string => Boolean(v));

      return {
        id: String(p.id),
        title: (conferir ? "[Conferir agendamento] " : "") + String(p.title ?? "Postagem"),
        content: typeof p.content === "string" ? p.content : "",
        status: conferir ? "Agendamento sem confirmação" : String(p.status ?? "draft"),
        entry_kind: typeof p.entry_kind === "string" ? p.entry_kind : "post",
        scheduled_for: (p.scheduled_for as string | null) ?? null,
        due_at: (p.due_at as string | null) ?? null,
        platforms,
      };
    });

    const icsText = exportCalendarToIcs(eventsForIcs, postsForIcs, authz.org.name);
    const res = new NextResponse(icsText, {
      status: 200,
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'attachment; filename="calendario-marketing.ics"',
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
    return res;
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Não foi possível exportar o calendário .ics.",
      500,
      { requestId },
    );
  }
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = importIcsBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Arquivo .ics inválido.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_calendar_ics",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  const erroEmpresa = validarEmpresaCalendario(req, authz.org.orgId, requestId);
  if (erroEmpresa) return erroEmpresa;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  let events;
  try {
    events = parseIcsCalendarEvents(parsed.data.ics_content);
  } catch (err) {
    return fail(
      "validation_failed",
      err instanceof Error ? err.message : "Não foi possível ler o arquivo .ics.",
      422,
      { requestId },
    );
  }

  if (events.length === 0) {
    return fail(
      "validation_failed",
      "Nenhum evento sazonal válido (VEVENT) foi encontrado no arquivo .ics.",
      422,
      { requestId },
    );
  }

  const orgId = authz.org.orgId;
  const upserted = await importarEventosCalendario(createAdminClient(), events, {
    organizationId: orgId,
    userId: authz.user.id,
    brandId: parsed.data.brand_id,
    campaignId: parsed.data.campaign_id,
  });
  if (!upserted) {
    return fail("internal_error", "Não foi possível confirmar a importação. Confira o calendário antes de tentar novamente.", 500, {
      requestId,
    });
  }

  void audit({
    action: "marketing.calendar_event_saved",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_calendar_ics",
    resourceId: null,
    requestId,
    metadata: {
      imported_count: upserted.length,
    },
  });

  return ok(
    {
      importedCount: upserted.length,
      events: upserted,
    },
    { status: 201, requestId },
  );
}
