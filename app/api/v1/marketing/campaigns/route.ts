import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { MARKETING_NETWORKS } from "@/lib/channels/marketing/contracts";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { getMarketingCampaignAttribution } from "@/lib/marketing/queries";
import { createAdminClient } from "@/lib/supabase/admin";

const listCampaignsQuerySchema = z.object({
  status: z
    .enum(["planning", "active", "paused", "completed", "archived", "template"])
    .optional(),
  brand_id: z.string().uuid().optional(),
  include_templates: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

const saveCampaignSchema = z.object({
  id: z.string().uuid().optional(),
  source_template_id: z.string().uuid().optional(),
  brand_id: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(2, "Informe o nome da campanha.").max(140),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/, "Use apenas letras minúsculas, números e hífens no identificador.")
    .max(100)
    .optional(),
  objective: z
    .enum([
      "awareness",
      "engagement",
      "traffic",
      "leads",
      "sales",
      "retention",
      "institutional",
    ])
    .default("awareness"),
  status: z
    .enum(["planning", "active", "paused", "completed", "archived", "template"])
    .default("planning"),
  is_template: z.boolean().default(false),
  briefing: z.string().max(4000).default(""),
  target_audience: z.string().max(1500).default(""),
  channels: z.array(z.enum(MARKETING_NETWORKS)).max(15).default([]),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  utm_campaign: z.string().trim().max(120).nullable().optional(),
  utm_source: z.string().trim().max(120).nullable().optional(),
  utm_medium: z.string().trim().max(120).nullable().optional(),
  utm_content: z.string().trim().max(120).nullable().optional(),
  meta_ad_campaign_id: z.string().trim().max(120).nullable().optional(),
  budget_cents: z.number().int().min(0).max(10_000_000_000).default(0),
  currency: z.string().trim().length(3).default("BRL"),
  starts_at: z.string().regex(isoDateRegex).nullable().optional(),
  ends_at: z.string().regex(isoDateRegex).nullable().optional(),
  owner_user_id: z.string().uuid().nullable().optional(),
});

function buildCampaignSlug(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return `${base || "campanha"}-${randomUUID().slice(0, 6)}`;
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = listCampaignsQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Filtros de campanha inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_campaigns",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  try {
    const campaigns = await getMarketingCampaignAttribution({
      organizationId: authz.org.orgId,
      status: parsed.data.status,
      brandId: parsed.data.brand_id,
      includeTemplates: parsed.data.include_templates,
    });
    return ok(campaigns, { requestId });
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao carregar campanhas.",
      500,
      { requestId },
    );
  }
}

async function handleUpsertCampaign(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = saveCampaignSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados da campanha inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  if (parsed.data.starts_at && parsed.data.ends_at && parsed.data.ends_at < parsed.data.starts_at) {
    return fail(
      "validation_failed",
      "A data de encerramento da campanha não pode ser anterior ao início.",
      422,
      { requestId },
    );
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_campaigns",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();
  const d = parsed.data;

  let templateDefaults: Record<string, unknown> = {};
  if (d.source_template_id && !d.id) {
    const { data: tpl } = await admin
      .from("marketing_campaigns")
      .select("id, organization_id, objective, briefing, target_audience, channels, tags, utm_source, utm_medium")
      .eq("organization_id", orgId)
      .eq("id", d.source_template_id)
      .maybeSingle();
    if (tpl) {
      templateDefaults = tpl as Record<string, unknown>;
    }
  }

  if (d.id) {
    const { data: updated, error } = await admin
      .from("marketing_campaigns")
      .update({
        brand_id: d.brand_id ?? null,
        name: d.name,
        objective: d.objective,
        status: d.is_template ? "template" : d.status,
        is_template: d.is_template,
        briefing: d.briefing,
        target_audience: d.target_audience,
        channels: d.channels,
        tags: d.tags,
        utm_campaign: d.utm_campaign?.trim() || null,
        utm_source: d.utm_source?.trim() || null,
        utm_medium: d.utm_medium?.trim() || null,
        utm_content: d.utm_content?.trim() || null,
        meta_ad_campaign_id: d.meta_ad_campaign_id?.trim() || null,
        budget_cents: d.budget_cents,
        currency: d.currency.toUpperCase(),
        starts_at: d.starts_at ?? null,
        ends_at: d.ends_at ?? null,
        owner_user_id: d.owner_user_id ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", orgId)
      .eq("id", d.id)
      .select("*")
      .maybeSingle();

    if (error || !updated) {
      return fail("not_found", "Campanha não encontrada nesta empresa.", 404, { requestId });
    }

    void audit({
      action: "marketing.campaign_saved",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_campaign",
      resourceId: updated.id as string,
      requestId,
      metadata: { updated: true, status: updated.status },
    });

    return ok(updated, { requestId });
  }

  const slug = d.slug ?? buildCampaignSlug(d.name);
  const insertRow = {
    organization_id: orgId,
    brand_id: d.brand_id ?? null,
    name: d.name,
    slug,
    objective: d.objective || String(templateDefaults.objective ?? "awareness"),
    status: d.is_template ? "template" : d.status,
    is_template: d.is_template,
    briefing: d.briefing || String(templateDefaults.briefing ?? ""),
    target_audience: d.target_audience || String(templateDefaults.target_audience ?? ""),
    channels:
      d.channels.length > 0
        ? d.channels
        : Array.isArray(templateDefaults.channels)
          ? (templateDefaults.channels as string[])
          : [],
    tags:
      d.tags.length > 0
        ? d.tags
        : Array.isArray(templateDefaults.tags)
          ? (templateDefaults.tags as string[])
          : [],
    utm_campaign: d.utm_campaign?.trim() || null,
    utm_source: d.utm_source?.trim() || (templateDefaults.utm_source as string | null) || null,
    utm_medium: d.utm_medium?.trim() || (templateDefaults.utm_medium as string | null) || null,
    utm_content: d.utm_content?.trim() || null,
    meta_ad_campaign_id: d.meta_ad_campaign_id?.trim() || null,
    budget_cents: d.budget_cents,
    currency: d.currency.toUpperCase(),
    starts_at: d.starts_at ?? null,
    ends_at: d.ends_at ?? null,
    owner_user_id: d.owner_user_id ?? authz.user.id,
    created_by: authz.user.id,
  };

  const { data: created, error } = await admin
    .from("marketing_campaigns")
    .insert(insertRow)
    .select("*")
    .single();

  if (error || !created) {
    if (error?.code === "23505") {
      return fail(
        "state_conflict",
        "Já existe uma campanha com este identificador (slug) nesta empresa.",
        409,
        { requestId },
      );
    }
    return fail("internal_error", "Não foi possível criar a campanha.", 500, { requestId });
  }

  void audit({
    action: "marketing.campaign_saved",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_campaign",
    resourceId: created.id as string,
    requestId,
    metadata: { is_template: d.is_template, objective: d.objective },
  });

  return ok(created, { status: 201, requestId });
}

export async function POST(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  return handleUpsertCampaign(req);
}

export async function PATCH(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  return handleUpsertCampaign(req);
}
