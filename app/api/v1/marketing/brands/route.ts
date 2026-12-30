import { podeEditarPoliticaDaMarca, POLITICA_RESTRITA } from "@/lib/channels/marketing/aprovacao-da-marca";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { isSafePublicHttpsMediaUrl } from "@/lib/channels/marketing/contracts";
import { validateExternalMediaUrl } from "@/lib/channels/marketing/media-inspector";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

const saveBrandSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(2, "Informe o nome da marca ou unidade editorial.").max(120),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/, "Use apenas letras minúsculas, números e hífens.")
    .max(80)
    .optional(),
  description: z.string().max(1000).default(""),
  logo_url: z
    .string()
    .max(2000)
    .refine(isSafePublicHttpsMediaUrl, "Logo precisa ser uma URL HTTPS pública.")
    .nullable()
    .optional(),
  primary_color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Cor primária inválida.")
    .nullable()
    .optional(),
  accent_color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "Cor de destaque inválida.")
    .nullable()
    .optional(),
  tone_of_voice: z.string().max(2000).default(""),
  editorial_pillars: z.array(z.string().trim().min(1).max(80)).max(15).default([]),
  default_ctas: z.array(z.string().trim().min(1).max(160)).max(15).default([]),
  default_links: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(80),
        url: z.string().url().max(1000).refine(isSafePublicHttpsMediaUrl, "Informe uma URL HTTPS pública."),
      }),
    )
    .max(15)
    .default([]),
  utm_defaults: z
    .object({
      utm_source: z.string().trim().max(80).optional(),
      utm_medium: z.string().trim().max(80).optional(),
      utm_campaign_prefix: z.string().trim().max(80).optional(),
    })
    .default({}),
  forbidden_terms: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
  require_approval: z.boolean().default(true),
  approval_roles: z
    .array(z.enum(["manager", "admin"]))
    .min(1)
    .default(["manager", "admin"]),
  is_default: z.boolean().default(false),
});

function buildBrandSlug(name: string): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return base || `marca-${randomUUID().slice(0, 6)}`;
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_brands",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("marketing_brands")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .order("is_default", { ascending: false })
    .order("name", { ascending: true });

  if (error) {
    return fail("internal_error", "Não foi possível carregar as marcas da empresa.", 500, {
      requestId,
    });
  }

  return ok(data ?? [], { requestId });
}

async function handleSaveBrand(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = saveBrandSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados da marca inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_brands",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();
  const b = parsed.data;
  try {
    for (const url of [b.logo_url, ...b.default_links.map((link) => link.url)]) {
      if (url) await validateExternalMediaUrl(url);
    }
  } catch {
    return fail("validation_failed", "Os links da marca precisam apontar para destinos HTTPS públicos.", 422, { requestId });
  }

  const instante = new Date().toISOString();
  async function ajustarPadrao(id: string) {
    if (!b.is_default) return true;
    const { error } = await admin.from("marketing_brands")
      .update({ is_default: false, updated_at: instante })
      .eq("organization_id", orgId).eq("is_default", true)
      .neq("id", id).lt("updated_at", instante);
    return !error;
  }

  if (b.id) {
    const { data: existente, error: erro } = await admin.from("marketing_brands")
      .select("id, updated_at, require_approval, approval_roles")
      .eq("organization_id", orgId).eq("id", b.id).maybeSingle();
    if (erro || !existente?.updated_at) {
      return fail("not_found", "Marca não encontrada nesta empresa.", 404, { requestId });
    }
    const fornecido = rawBody as Record<string, unknown>;
    const exigir = Object.hasOwn(fornecido, "require_approval") ? b.require_approval : existente.require_approval;
    const papeis = Object.hasOwn(fornecido, "approval_roles") ? b.approval_roles : undefined;
    if (!podeEditarPoliticaDaMarca(existente, authz.org.role, exigir, papeis)) {
      return fail("forbidden_role", POLITICA_RESTRITA, 403, { requestId });
    }
    const { data: updated, error } = await admin
      .from("marketing_brands")
      .update({
        name: b.name,
        description: b.description,
        logo_url: b.logo_url ?? null,
        primary_color: b.primary_color ?? null,
        accent_color: b.accent_color ?? null,
        tone_of_voice: b.tone_of_voice,
        editorial_pillars: b.editorial_pillars,
        default_ctas: b.default_ctas,
        default_links: b.default_links,
        utm_defaults: b.utm_defaults,
        forbidden_terms: b.forbidden_terms,
        require_approval: exigir,
        ...(papeis ? { approval_roles: papeis } : {}),
        is_default: b.is_default,
        updated_at: instante,
      })
      .eq("organization_id", orgId)
      .eq("id", b.id)
      .eq("updated_at", existente.updated_at)
      .select("*")
      .maybeSingle();

    if (error || !updated || updated.id !== b.id) {
      return fail("state_conflict", "A marca mudou. Confira o cadastro atualizado antes de salvar.", 409, { requestId });
    }
    if (!await ajustarPadrao(b.id)) {
      return fail("state_conflict", "Marca salva. Não foi possível confirmar o padrão da empresa.", 409, { requestId });
    }

    void audit({
      action: "marketing.brand_saved",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_brand",
      resourceId: updated.id as string,
      requestId,
      metadata: { updated: true, is_default: b.is_default },
    });

    return ok(updated, { requestId });
  }

  const insertBrandRow = {
    organization_id: orgId,
    name: b.name,
    slug: b.slug ?? buildBrandSlug(b.name),
    description: b.description,
    logo_url: b.logo_url ?? null,
    primary_color: b.primary_color ?? null,
    accent_color: b.accent_color ?? null,
    tone_of_voice: b.tone_of_voice,
    editorial_pillars: b.editorial_pillars,
    default_ctas: b.default_ctas,
    default_links: b.default_links,
    utm_defaults: b.utm_defaults,
    forbidden_terms: b.forbidden_terms,
    require_approval: b.require_approval,
    approval_roles: b.approval_roles,
    is_default: b.is_default,
    created_by: authz.user.id,
  };

  const { data: created, error } = await admin
    .from("marketing_brands")
    .insert(insertBrandRow)
    .select("*")
    .single();

  if (error || !created) {
    if (error?.code === "23505") {
      return fail("state_conflict", "Já existe uma marca com este identificador na empresa.", 409, {
        requestId,
      });
    }
    return fail("internal_error", "Não foi possível salvar a marca.", 500, { requestId });
  }

  if (!await ajustarPadrao(created.id)) {
    return fail("state_conflict", "Marca salva. Não foi possível confirmar o padrão da empresa.", 409, { requestId });
  }
  void audit({
    action: "marketing.brand_saved",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_brand",
    resourceId: created.id as string,
    requestId,
    metadata: { is_default: b.is_default },
  });

  return ok(created, { status: 201, requestId });
}

export async function POST(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  return handleSaveBrand(req);
}

export async function PATCH(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  return handleSaveBrand(req);
}
