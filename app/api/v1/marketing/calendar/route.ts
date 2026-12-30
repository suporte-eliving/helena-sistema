import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { validarEmpresaCalendario } from "./validar-empresa";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { MARKETING_NETWORKS } from "@/lib/channels/marketing/contracts";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { getMarketingCalendarRange } from "@/lib/marketing/queries";
import { createAdminClient } from "@/lib/supabase/admin";

const calendarQuerySchema = z.object({
  from: z.string().datetime(),
  to: z.string().datetime(),
  brand_id: z.string().uuid().optional(),
  campaign_id: z.string().uuid().optional(),
  network: z.enum(MARKETING_NETWORKS).optional(),
});

const dataCalendario = z.iso.date("Informe uma data válida no formato AAAA-MM-DD.").refine(
  (data) => !data.startsWith("0000-"),
  "Informe um ano válido.",
);

const saveCalendarEventSchema = z.object({
  id: z.string().uuid().optional(),
  brand_id: z.string().uuid().nullable().optional(),
  campaign_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1, "Informe o título da data sazonal.").max(180),
  description: z.string().max(2000).default(""),
  event_kind: z.enum(["seasonal", "holiday", "launch", "reminder"]).default("seasonal"),
  starts_on: dataCalendario,
  ends_on: dataCalendario.nullable().optional(),
  recurrence_rule: z.enum(["YEARLY"]).nullable().optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Cor inválida.")
    .default("#6366f1"),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
});

const deleteEventQuerySchema = z.object({
  id: z.string().uuid("Informe o identificador do evento sazonal."),
});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const rawQuery = Object.fromEntries(req.nextUrl.searchParams.entries());
  const now = Date.now();
  const withDefaults = {
    from: rawQuery.from ?? new Date(now - 7 * 86_400_000).toISOString(),
    to: rawQuery.to ?? new Date(now + 45 * 86_400_000).toISOString(),
    ...rawQuery,
  };

  const parsed = calendarQuerySchema.safeParse(withDefaults);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Intervalo de calendário inválido.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  if (Date.parse(parsed.data.from) > Date.parse(parsed.data.to)) {
    return fail("validation_failed", "O início do intervalo deve ser anterior ao fim.", 422, {
      requestId,
    });
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_calendar",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;
  const erroEmpresa = validarEmpresaCalendario(req, authz.org.orgId, requestId);
  if (erroEmpresa) return erroEmpresa;

  try {
    const rangeData = await getMarketingCalendarRange({
      organizationId: authz.org.orgId,
      fromIso: parsed.data.from,
      toIso: parsed.data.to,
      brandId: parsed.data.brand_id,
      campaignId: parsed.data.campaign_id,
      network: parsed.data.network,
    });
    return ok(rangeData, { requestId, headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao carregar o calendário editorial.",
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

  const parsed = saveCalendarEventSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados do evento sazonal inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  if (parsed.data.ends_on && parsed.data.ends_on < parsed.data.starts_on) {
    return fail("validation_failed", "A data de término não pode ser anterior à data de início.", 422, {
      requestId,
    });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_calendar",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  const erroEmpresa = validarEmpresaCalendario(req, authz.org.orgId, requestId);
  if (erroEmpresa) return erroEmpresa;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();

  if (parsed.data.id) {
    const { data: updated, error } = await admin
      .from("marketing_calendar_events")
      .update({
        brand_id: parsed.data.brand_id ?? null,
        campaign_id: parsed.data.campaign_id ?? null,
        title: parsed.data.title,
        description: parsed.data.description,
        event_kind: parsed.data.event_kind,
        starts_on: parsed.data.starts_on,
        ends_on: parsed.data.ends_on ?? null,
        recurrence_rule: parsed.data.recurrence_rule ?? null,
        color: parsed.data.color,
        tags: parsed.data.tags,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", orgId)
      .eq("id", parsed.data.id)
      .select("*")
      .maybeSingle();

    if (error || !updated) {
      return fail("not_found", "Evento sazonal não encontrado nesta empresa.", 404, { requestId });
    }

    void audit({
      action: "marketing.calendar_event_saved",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_calendar_event",
      resourceId: updated.id as string,
      requestId,
      metadata: { event_kind: parsed.data.event_kind, updated: true },
    });

    return ok(updated, { requestId });
  }

  const insertPayload = {
    organization_id: orgId,
    brand_id: parsed.data.brand_id ?? null,
    campaign_id: parsed.data.campaign_id ?? null,
    title: parsed.data.title,
    description: parsed.data.description,
    event_kind: parsed.data.event_kind,
    starts_on: parsed.data.starts_on,
    ends_on: parsed.data.ends_on ?? null,
    recurrence_rule: parsed.data.recurrence_rule ?? null,
    color: parsed.data.color,
    tags: parsed.data.tags,
    created_by: authz.user.id,
  };

  const { data: created, error } = await admin
    .from("marketing_calendar_events")
    .insert(insertPayload)
    .select("*")
    .single();

  if (error || !created) {
    return fail("internal_error", "Não foi possível salvar a data sazonal.", 500, { requestId });
  }

  void audit({
    action: "marketing.calendar_event_saved",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_calendar_event",
    resourceId: created.id as string,
    requestId,
    metadata: { event_kind: parsed.data.event_kind },
  });

  return ok(created, { status: 201, requestId });
}

export async function DELETE(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = deleteEventQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", "Identificador do evento inválido.", 422, { requestId });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_calendar",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  const erroEmpresa = validarEmpresaCalendario(req, authz.org.orgId, requestId);
  if (erroEmpresa) return erroEmpresa;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("marketing_calendar_events")
    .delete()
    .eq("organization_id", orgId)
    .eq("id", parsed.data.id)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    return fail("not_found", "Evento sazonal não encontrado.", 404, { requestId });
  }

  return ok({ deleted: true, id: parsed.data.id }, { requestId });
}
