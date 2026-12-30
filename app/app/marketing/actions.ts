"use server";
import { medidasDaImagemExterna } from "./_lib/midia-do-compositor";
import { podeEditarPoliticaDaMarca, POLITICA_RESTRITA } from "@/lib/channels/marketing/aprovacao-da-marca";
import { medirUploadDeFoto, type MedidasDaFoto } from "@/lib/marketing/foto-da-biblioteca";
import { isMarketingDriveMode, DRIVE_ONLY_MESSAGE } from "@/lib/marketing/drive-mode";
import { assertOrganizationStoragePath, computeAspectRatioLabel, validateExternalMediaUrl } from "@/lib/channels/marketing/media-inspector";
import { getMarketingAnalyticsReport, resolveAuthorizedMarketingOrgs } from "@/lib/marketing/queries";
import { computeNextReportRunAtUtc } from "@/lib/marketing/report-schedule";
import { emailConfigurado } from "@/lib/email/roteador";

import { randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin } from "@/lib/auth/types";
import {
  MARKETING_PROVIDERS,
  isSafePublicHttpsMediaUrl,
  isValidIanaTimeZone,
  type MarketingOperationalHealth,
} from "@/lib/channels/marketing/contracts";
import {
  saveProviderConnection,
  syncProviderConnection,
  grantMarketingDestination,
} from "@/lib/channels/marketing/store";
import { supportWriteError } from "@/lib/impersonate/support";
import { generateExternalToken, hashExternalToken } from "@/lib/marketing/external-links";
import {
  replyToMarketingInteraction,
  saveMarketingSavedReply,
  updateMarketingInteraction,
} from "@/lib/marketing/interactions";
import { parseIcsCalendarEvents } from "@/lib/marketing/ics";
import { importarEventosCalendario } from "@/lib/marketing/importar-calendario";
import { createAdminClient } from "@/lib/supabase/admin";

import { loadOperationalHealth } from "./_lib/context";

type ActionResult<T = Record<string, unknown>> =
  | { ok: true; data: T }
  | { ok: false; error: string };

function asUntyped(db: ReturnType<typeof createAdminClient>) {
  return db as unknown as {
    from: (table: string) => ReturnType<ReturnType<typeof createAdminClient>["from"]>;
  };
}

function slugify(value: string): string {
  const base = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return base || `item-${randomBytes(3).toString("hex")}`;
}

const VALID_CAMPAIGN_OBJECTIVES = [
  "awareness",
  "engagement",
  "traffic",
  "leads",
  "sales",
  "retention",
  "institutional",
] as const;

type CampaignObjective = (typeof VALID_CAMPAIGN_OBJECTIVES)[number];

function normalizeCampaignObjective(raw: string): {
  objective: CampaignObjective;
  extraBriefingNote: string | null;
} {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if ((VALID_CAMPAIGN_OBJECTIVES as readonly string[]).includes(lower)) {
    return { objective: lower as CampaignObjective, extraBriefingNote: null };
  }
  if (/lead|captac|cadastro/.test(lower)) {
    return { objective: "leads", extraBriefingNote: trimmed || null };
  }
  if (/vend|convers|receit|comerc|oferta/.test(lower)) {
    return { objective: "sales", extraBriefingNote: trimmed || null };
  }
  if (/engaj|interac|comunidad/.test(lower)) {
    return { objective: "engagement", extraBriefingNote: trimmed || null };
  }
  if (/trafeg|clique|visita|site/.test(lower)) {
    return { objective: "traffic", extraBriefingNote: trimmed || null };
  }
  if (/retenc|fideliz|recorren/.test(lower)) {
    return { objective: "retention", extraBriefingNote: trimmed || null };
  }
  if (/instituc|reputac|posicionament/.test(lower)) {
    return { objective: "institutional", extraBriefingNote: trimmed || null };
  }
  return { objective: "awareness", extraBriefingNote: trimmed || null };
}

function mapEventTypeToDbKind(
  eventType: "seasonal" | "holiday" | "milestone" | "campaign_window" | "note",
): "seasonal" | "holiday" | "launch" | "reminder" {
  if (eventType === "holiday") return "holiday";
  if (eventType === "milestone" || eventType === "campaign_window") return "launch";
  if (eventType === "note") return "reminder";
  return "seasonal";
}


export async function pollMarketingOperationalHealthAction(input: {
  orgIdDaAba: string;
  consolidated?: boolean;
}): Promise<ActionResult<{ health: MarketingOperationalHealth; orgId: string }>> {
  const parsedInput = z.object({ orgIdDaAba: z.string().uuid(), consolidated: z.boolean().optional() }).safeParse(input);
  if (!parsedInput.success) return { ok: false, error: "Parâmetros de diagnóstico inválidos." };
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para consultar Marketing." };
  if (parsedInput.data.orgIdDaAba !== authz.org.orgId) {
    return { ok: false, error: "A empresa ativa mudou. Atualize a página." };
  }

  const db = createAdminClient();
  const scope = await resolveAuthorizedMarketingOrgs({
    userId: authz.user.id,
    activeOrgId: authz.org.orgId,
    activeOrgName: authz.org.name,
    isPlatformAdminRead: escreveComoPlatformAdmin(authz.user) && !authz.user.support,
    supportOrgId: authz.user.support?.organization_id,
    scope: parsedInput.data.consolidated && !authz.user.support ? "consolidated" : "single",
  });
  if (!scope.ok) return { ok: false, error: scope.message };
  const health = await loadOperationalHealth(db, scope.orgIds);
  return { ok: true, data: { health, orgId: authz.org.orgId } };
}

const saveConnectionInputSchema = z.object({
  orgIdDaAba: z.string().uuid().optional(),
  connectionId: z.string().uuid().optional(),
  provider: z.enum(MARKETING_PROVIDERS),
  label: z.string().trim().min(2, "Informe um nome para identificar a conta contratante.").max(90),
  apiKey: z.string().trim().max(600).optional(),
  scopeMode: z.enum(["all", "selected"]).default("selected"),
  allowedOrganizationIds: z.array(z.string().uuid()).max(100).default([]),
  validateNow: z.boolean().default(true),
});

export async function saveProviderConnectionAction(
  rawInput: unknown,
): Promise<ActionResult<{ connectionId: string; discoveredCount: number; state: string }>> {
  const authz = await requireRole("admin");
  if (!authz.ok) return { ok: false, error: "Apenas administradores podem gerenciar credenciais." };
  if (authz.user.support) return { ok: false, error: "Saia do acompanhamento para administrar contas sociais." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsed = saveConnectionInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  const db = createAdminClient();
  if (parsed.data.orgIdDaAba !== undefined && parsed.data.orgIdDaAba !== authz.org.orgId) {
    return { ok: false, error: "A empresa ativa mudou. Atualize a página." };
  }
  const input = parsed.data;
  const orgId = authz.org.orgId;
  const isPlatform = escreveComoPlatformAdmin(authz.user) && !authz.user.support;

  const effectiveScopeMode = !isPlatform && input.scopeMode === "all" ? "selected" : input.scopeMode;
  const allowedOrgs =
    effectiveScopeMode === "all"
      ? []
      : isPlatform
        ? Array.from(new Set([orgId, ...input.allowedOrganizationIds]))
        : [orgId];

  try {
    const saved = await saveProviderConnection(
      {
        id: input.connectionId,
        provider: input.provider,
        label: input.label,
        apiKey: input.apiKey?.trim() || undefined,
        scopeMode: effectiveScopeMode,
        allowedOrganizationIds: allowedOrgs,
        enabled: true,
        validateNow: input.validateNow,
      },
      { db, actorUserId: authz.user.id, actorGuard: { organizationId: orgId, isPlatformAdmin: isPlatform } },
    );

    void audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: "marketing.connection_saved",
      resourceType: "marketing_provider_connection",
      resourceId: saved.connection.id,
      metadata: {
        provider: input.provider,
        scope_mode: effectiveScopeMode,
        discovered_count: saved.destinations.length,
        connection_state: saved.connection.connectionState,
      },
    });

    revalidatePath("/app/marketing", "layout");
    return {
      ok: true,
      data: {
        connectionId: saved.connection.id,
        discoveredCount: saved.destinations.length,
        state: saved.connection.connectionState,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Não foi possível salvar a conexão no banco de dados.",
    };
  }
}

export async function syncProviderConnectionAction(rawInput: {
  orgIdDaAba?: string;
  connectionId: string;
}): Promise<ActionResult<{ discoveredCount: number; state: string }>> {
  const authz = await requireRole("admin");
  if (!authz.ok) return { ok: false, error: "Sem permissão para sincronizar contas." };
  if (authz.user.support) return { ok: false, error: "Saia do acompanhamento para administrar contas sociais." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  if (rawInput?.orgIdDaAba !== undefined && rawInput?.orgIdDaAba !== authz.org.orgId) {
    return { ok: false, error: "A empresa ativa mudou. Atualize a página." };
  }
  const cid = z.string().uuid().safeParse(rawInput?.connectionId);
  if (!cid.success) return { ok: false, error: "Identificador de conexão inválido." };

  const db = createAdminClient();
  const udb = asUntyped(db);
  const orgId = authz.org.orgId;
  const isPlatform = escreveComoPlatformAdmin(authz.user) && !authz.user.support;

  const { data: connRow, error: connError } = await udb
    .from("marketing_provider_connections")
    .select("id, scope_mode, allowed_organization_ids")
    .eq("id", cid.data)
    .maybeSingle();

  const row = connRow as Record<string, unknown> | null;
  if (connError || !row) {
    return { ok: false, error: "Conexão não localizada para sincronização." };
  }

  if (!isPlatform) {
    const scopeMode = row.scope_mode === "selected" ? "selected" : "all";
    const allowed = Array.isArray(row.allowed_organization_ids)
      ? (row.allowed_organization_ids as unknown[]).map(String)
      : [];
    if (scopeMode !== "selected" || allowed.length !== 1 || allowed[0] !== orgId) {
      return { ok: false, error: "Esta conexão não está autorizada para a empresa ativa." };
    }
  }

  try {
    const synced = await syncProviderConnection(cid.data, {
      db,
      actorUserId: authz.user.id,
      actorGuard: { organizationId: orgId, isPlatformAdmin: isPlatform },
    });

    const connectionId = cid.data;
    void audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: "marketing.connection_synced",
      resourceType: "marketing_provider_connection",
      resourceId: connectionId,
      metadata: {
        discovered_count: synced.destinations.length,
        connection_state: synced.connection.connectionState,
      },
    });

    revalidatePath("/app/marketing", "layout");
    return {
      ok: true,
      data: {
        discoveredCount: synced.destinations.length,
        state: synced.connection.connectionState,
      },
    };
  } catch (err) {
    revalidatePath("/app/marketing", "layout");
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Falha na consulta ao provedor.",
    };
  }
}

const destinationGrantSchema = z.object({
  orgIdDaAba: z.string().uuid().optional(),
  remoteDestinationUuid: z.string().uuid(),
  brandId: z.string().uuid().nullable().optional(),
  enabled: z.boolean(),
  isPreferredProvider: z.boolean().optional(),
  minRole: z.enum(["agent", "manager", "admin"]).optional(),
  nativeTargetOverride: z.string().trim().max(160).nullable().optional(),
});

export async function saveDestinationGrantAction(
  rawInput: unknown,
): Promise<ActionResult<{ grantId: string }>> {
  const authz = await requireRole("admin");
  if (!authz.ok) return { ok: false, error: "Sem permissão para alterar autorizações." };
  if (authz.user.support) return { ok: false, error: "Saia do acompanhamento para administrar contas sociais." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsed = destinationGrantSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: "Parâmetros de autorização inválidos." };

  const db = createAdminClient();
  const orgId = authz.org.orgId;
  if (parsed.data.orgIdDaAba !== undefined && parsed.data.orgIdDaAba !== authz.org.orgId) {
    return { ok: false, error: "A empresa ativa mudou. Atualize a página." };
  }
  const data = parsed.data;
  try {
    const savedGrant = await grantMarketingDestination(
      db,
      { organizationId: orgId, actorUserId: authz.user.id, isPlatformAdmin: escreveComoPlatformAdmin(authz.user) },
      { ...data, destinationUuid: data.remoteDestinationUuid },
      true,
    );

    void audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: "marketing.destination_grant_updated",
      resourceType: "marketing_destination_grant",
      resourceId: savedGrant.id,
      metadata: {
        destination_uuid: savedGrant.destination_uuid,
        remote_destination_id: savedGrant.remote_destination_id,
        enabled: savedGrant.enabled,
        min_role: savedGrant.min_role,
      },
    });

    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { grantId: savedGrant.id } };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Não foi possível gravar a autorização deste destino.",
    };
  }
}

const saveBrandSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(2, "Informe o nome da marca ou unidade.").max(90),
  description: z.string().trim().max(600).default(""),
  toneOfVoice: z.string().trim().max(2000).default(""),
  editorialPillars: z.array(z.string().trim().min(1).max(80)).max(15).default([]),
  defaultCtas: z.array(z.string().trim().min(1).max(160)).max(15).default([]),
  utmSource: z.string().trim().max(80).optional(),
  utmMedium: z.string().trim().max(80).optional(),
  utmCampaignPrefix: z.string().trim().max(80).optional(),
  forbiddenTerms: z.array(z.string().trim().min(1).max(100)).max(40).default([]),
  requireApproval: z.boolean().default(true),
  approvalRoles: z.array(z.enum(["manager", "admin"])).min(1).max(2).optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  expectedUpdatedAt: z.string().min(1).optional(),
  organizationId: z.string().uuid().optional(),
  isDefault: z.boolean().default(false),
});

export async function saveMarketingBrandAction(
  rawInput: unknown,
): Promise<ActionResult<{ brandId: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para gerenciar marcas." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsed = saveBrandSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados da marca inválidos." };
  }

  const db = createAdminClient();
  const udb = asUntyped(db);
  const orgId = authz.org.orgId;
  const input = parsed.data;
  const nowIso = new Date().toISOString();
  if (input.organizationId && input.organizationId !== orgId) {
    return { ok: false, error: "A empresa ativa mudou. Reabra o editor na empresa correta." };
  }
  const camposConfirmados = "id, require_approval, approval_roles, primary_color, accent_color";
  function confirmouMarca(row: Record<string, unknown> | null, id: string): boolean {
    return Boolean(row && row.id === id && row.require_approval === input.requireApproval &&
      (input.primaryColor === undefined || row.primary_color === input.primaryColor) &&
      (input.accentColor === undefined || row.accent_color === input.accentColor) &&
      (!input.approvalRoles || JSON.stringify(input.approvalRoles) === JSON.stringify(row.approval_roles)));
  }

  // Só retirar o padrão anterior depois de confirmar a marca de destino.
  async function atualizarPadrao(brandId: string): Promise<boolean> {
    if (!input.isDefault) return true;
    const { error } = await udb
      .from("marketing_brands")
      .update({ is_default: false, updated_at: nowIso })
      .eq("organization_id", orgId)
      .eq("is_default", true)
      .neq("id", brandId)
      .lt("updated_at", nowIso);
    return !error;
  }
  const conferirPadrao = "Marca salva. Não foi possível confirmar o padrão da empresa.";

  const commonFields = {
    name: input.name,
    description: input.description,
    tone_of_voice: input.toneOfVoice,
    editorial_pillars: input.editorialPillars,
    default_ctas: input.defaultCtas,
    utm_defaults: {
      utm_source: input.utmSource || undefined,
      utm_medium: input.utmMedium || undefined,
      utm_campaign_prefix: input.utmCampaignPrefix || undefined,
    },
    forbidden_terms: input.forbiddenTerms,
    require_approval: input.requireApproval,
    ...(input.approvalRoles ? { approval_roles: input.approvalRoles } : {}),
    ...(input.primaryColor !== undefined ? { primary_color: input.primaryColor } : {}),
    ...(input.accentColor !== undefined ? { accent_color: input.accentColor } : {}),
    is_default: input.isDefault,
    updated_at: nowIso,
  };

  if (input.id) {
    const { data: existing } = await udb
      .from("marketing_brands")
      .select("id, updated_at, require_approval, approval_roles")
      .eq("organization_id", orgId)
      .eq("id", input.id)
      .maybeSingle();

    if (!existing) {
      return { ok: false, error: "Marca editorial não encontrada nesta empresa." };
    }
    if (!existing.updated_at || (input.expectedUpdatedAt && input.expectedUpdatedAt !== existing.updated_at)) {
      return { ok: false, error: "A marca mudou. Confira o cadastro atualizado antes de salvar." };
    }
    if (!podeEditarPoliticaDaMarca(existing, authz.org.role, input.requireApproval, input.approvalRoles)) {
      return { ok: false, error: POLITICA_RESTRITA };
    }

    const { data: saved, error } = await udb
      .from("marketing_brands")
      .update(commonFields)
      .eq("organization_id", orgId)
      .eq("id", input.id)
      .eq("updated_at", existing.updated_at)
      .select(camposConfirmados).maybeSingle();

    if (error || !confirmouMarca(saved, input.id)) return { ok: false, error: "Não foi possível atualizar a marca editorial." };
    if (!await atualizarPadrao(input.id)) return { ok: false, error: conferirPadrao };

    void audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: "marketing.brand_saved",
      resourceType: "marketing_brand",
      resourceId: input.id,
      metadata: { name: input.name, require_approval: input.requireApproval },
    });

    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { brandId: input.id } };
  }

  const brandId = randomUUID();
  const baseSlug = slugify(input.name);
  const { data: slugTaken } = await udb
    .from("marketing_brands")
    .select("id")
    .eq("organization_id", orgId)
    .eq("slug", baseSlug)
    .maybeSingle();

  const finalSlug = slugTaken ? `${baseSlug.slice(0, 56)}-${brandId.slice(0, 6)}` : baseSlug;

  const { data: inserted, error } = await udb.from("marketing_brands").insert({
    id: brandId,
    organization_id: orgId,
    slug: finalSlug,
    ...commonFields,
    created_by: authz.user.id,
  }).select(camposConfirmados).maybeSingle();

  if (error || !confirmouMarca(inserted, brandId)) return { ok: false, error: "Não foi possível salvar a marca editorial." };
  if (!await atualizarPadrao(brandId)) return { ok: false, error: conferirPadrao };

  void audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "marketing.brand_saved",
    resourceType: "marketing_brand",
    resourceId: brandId,
    metadata: { name: input.name, require_approval: input.requireApproval },
  });

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { brandId } };
}

const saveCampaignSchema = z.object({
  id: z.string().uuid().optional(),
  brandId: z.string().uuid().nullable().optional(),
  name: z.string().trim().min(2, "Informe o nome da campanha.").max(120),
  objective: z.string().trim().max(400).default(""),
  briefing: z.string().trim().max(4000).default(""),
  targetAudience: z.string().trim().max(800).default(""),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  status: z.enum(["planning", "active", "paused", "completed", "archived"]).default("planning"),
  isTemplate: z.boolean().default(false),
  templateName: z.string().trim().max(120).nullable().optional(),
  channels: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  utmSource: z.string().trim().max(80).nullable().optional(),
  utmMedium: z.string().trim().max(80).nullable().optional(),
  utmCampaign: z.string().trim().max(120).nullable().optional(),
  utmContent: z.string().trim().max(120).nullable().optional(),
  budgetCents: z.number().int().nonnegative().nullable().optional(),
});

export async function saveMarketingCampaignAction(
  rawInput: unknown,
): Promise<ActionResult<{ campaignId: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para gerenciar campanhas." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsed = saveCampaignSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados da campanha inválidos." };
  }

  const db = createAdminClient();
  const udb = asUntyped(db);
  const orgId = authz.org.orgId;
  const input = parsed.data;
  const { objective, extraBriefingNote } = normalizeCampaignObjective(input.objective);
  const finalBriefing =
    input.briefing || (extraBriefingNote ? `Objetivo descrito: ${extraBriefingNote}` : "");
  const displayName =
    input.isTemplate && input.templateName?.trim() ? input.templateName.trim() : input.name;
  const nowIso = new Date().toISOString();

  const commonFields = {
    brand_id: input.brandId ?? null,
    name: displayName,
    objective,
    briefing: finalBriefing,
    target_audience: input.targetAudience,
    starts_at: input.startDate || null,
    ends_at: input.endDate || null,
    status: input.isTemplate ? "template" : input.status,
    is_template: input.isTemplate,
    channels: input.channels,
    tags: input.tags,
    utm_source: input.utmSource || null,
    utm_medium: input.utmMedium || null,
    utm_campaign: input.utmCampaign || slugify(displayName),
    utm_content: input.utmContent || null,
    budget_cents: input.budgetCents ?? 0,
    updated_at: nowIso,
  };

  if (input.id) {
    const { data: existing } = await udb
      .from("marketing_campaigns")
      .select("id")
      .eq("organization_id", orgId)
      .eq("id", input.id)
      .maybeSingle();

    if (!existing) {
      return { ok: false, error: "Campanha não encontrada nesta empresa." };
    }

    const { data: saved, error } = await udb
      .from("marketing_campaigns")
      .update(commonFields)
      .eq("organization_id", orgId)
      .eq("id", input.id)
      .select("id").maybeSingle();

    if (error || saved?.id !== input.id) return { ok: false, error: "Não foi possível atualizar a campanha." };

    void audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: "marketing.campaign_saved",
      resourceType: "marketing_campaign",
      resourceId: input.id,
      metadata: { name: displayName, is_template: input.isTemplate },
    });

    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { campaignId: input.id } };
  }

  const campaignId = randomUUID();
  const slug = `${slugify(displayName).slice(0, 56)}-${campaignId.slice(0, 6)}`;

  const { error } = await udb.from("marketing_campaigns").insert({
    id: campaignId,
    organization_id: orgId,
    slug,
    ...commonFields,
    owner_user_id: authz.user.id,
    created_by: authz.user.id,
  });

  if (error) return { ok: false, error: "Não foi possível salvar a campanha." };

  void audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "marketing.campaign_saved",
    resourceType: "marketing_campaign",
    resourceId: campaignId,
    metadata: { name: displayName, is_template: input.isTemplate },
  });

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { campaignId } };
}

const dataDoEvento = z.iso.date("Informe uma data válida no formato AAAA-MM-DD.")
  .refine((dia) => !dia.startsWith("0000-"), "Informe um ano válido.");
const calendarEventSchema = z.object({
  orgIdDaAba: z.string().uuid(),
  brandId: z.string().uuid().nullable().optional(),
  campaignId: z.string().uuid().nullable().optional(),
  eventType: z.enum(["seasonal", "holiday", "milestone", "campaign_window", "note"]),
  title: z.string().trim().min(2, "Informe o título da data sazonal ou marco.").max(140),
  description: z.string().trim().max(1000).default(""),
  startsOn: dataDoEvento,
  endsOn: dataDoEvento.optional(),
});

export async function saveCalendarEventAction(
  rawInput: unknown,
): Promise<ActionResult<{ eventId: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para editar o calendário." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsed = calendarEventSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Evento inválido." };
  }

  if (parsed.data.orgIdDaAba !== authz.org.orgId) {
    return { ok: false, error: "A empresa ativa mudou. Recarregue a página." };
  }
  if (parsed.data.endsOn && parsed.data.endsOn < parsed.data.startsOn) {
    return { ok: false, error: "A data de término não pode ser anterior à data de início." };
  }

  const db = createAdminClient();
  const udb = asUntyped(db);
  const orgId = authz.org.orgId;
  const d = parsed.data;
  const eventId = randomUUID();

  const { error } = await udb.from("marketing_calendar_events").insert({
    id: eventId,
    organization_id: orgId,
    brand_id: d.brandId ?? null,
    campaign_id: d.campaignId ?? null,
    event_kind: mapEventTypeToDbKind(d.eventType),
    title: d.title,
    description: d.description,
    starts_on: d.startsOn,
    ends_on: d.endsOn ?? d.startsOn,
    created_by: authz.user.id,
  });

  if (error) return { ok: false, error: "Não foi possível criar o evento no calendário." };

  void audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "marketing.calendar_event_saved",
    resourceType: "marketing_calendar_event",
    resourceId: eventId,
    metadata: { title: d.title, starts_on: d.startsOn },
  });

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { eventId } };
}

export async function importCalendarIcsAction(rawInput: {
  orgIdDaAba: string;
  icsContent: string;
  brandId?: string | null;
}): Promise<ActionResult<{ importedCount: number }>> {
  const parsed = z.object({
    orgIdDaAba: z.string().uuid(),
    icsContent: z.string().max(500_000),
    brandId: z.string().uuid().nullable().optional(),
  }).safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: "Dados de importação inválidos." };
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para importar calendário." };
  const orgId = authz.org.orgId;
  if (parsed.data.orgIdDaAba !== orgId) {
    return { ok: false, error: "A empresa ativa mudou. Recarregue a página." };
  }
  const supportErr = supportWriteError(authz.user.support, orgId);
  if (supportErr) return { ok: false, error: supportErr };

  let eventos;
  try {
    eventos = parseIcsCalendarEvents(parsed.data.icsContent);
  } catch {
    return { ok: false, error: "Arquivo .ics inválido ou acima do limite de eventos." };
  }
  if (eventos.length === 0) {
    return { ok: false, error: "Nenhum evento com data e título válidos foi encontrado no arquivo .ics." };
  }
  const salvos = await importarEventosCalendario(createAdminClient(), eventos, {
    organizationId: orgId,
    userId: authz.user.id,
    brandId: parsed.data.brandId,
  });
  if (!salvos) {
    return { ok: false, error: "Não foi possível confirmar a importação. Confira o calendário antes de tentar novamente." };
  }
  const importedCount = salvos.length;

  void audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "marketing.calendar_event_saved",
    resourceType: "marketing_calendar_event",
    resourceId: orgId,
    metadata: { imported_count: importedCount, source: "ics" },
  });

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { importedCount } };
}

const extensoesDeUpload = new Map([
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"],
  ["image/gif", "gif"], ["video/mp4", "mp4"], ["video/quicktime", "mov"],
  ["video/webm", "webm"], ["application/pdf", "pdf"],
]);
const formatosDeFoto = new Set(["image/jpeg", "image/png", "image/webp"]);
const limiteDeFoto = 8 * 1024 * 1024;
const formatoInvalido = "Envie uma foto JPG, PNG ou WebP de até 8 MB.";
const empresaDaMidiaInvalida = "Confira a empresa e a marca antes de enviar a mídia.";
const fonteNaoConfirmada = "Não foi possível verificar a fonte de mídias desta empresa.";

// Só o carrossel local exige confirmar a ausência de marcas na empresa.
// O usuário informado pela aba serve apenas para recusar divergências.
const escopoCarrossel = z.strictObject({ usuarioIdDaAba: z.string().uuid() }).optional();

async function marcaDaEmpresa(
  db: ReturnType<typeof createAdminClient>, orgId: string, marca?: string | null, conferirAusencia = false,
) {
  if (!marca) {
    if (!conferirAusencia) return true;
    const { data, error } = await asUntyped(db).from("marketing_brands")
      .select("id").eq("organization_id", orgId).limit(1);
    return !error && Array.isArray(data) && data.length === 0;
  }
  const { data, error } = await asUntyped(db).from("marketing_brands")
    .select("id,organization_id").eq("id", marca).eq("organization_id", orgId).maybeSingle();
  const confirmada = data as unknown as { id?: string; organization_id?: string } | null;
  return !error && confirmada?.id === marca && confirmada.organization_id === orgId;
}

export async function createSignedMediaUploadAction(rawInput: {
  orgIdDaAba: string;
  carrosselLocal?: { usuarioIdDaAba: string };
  brandId?: string | null;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
}): Promise<
  ActionResult<{
    bucket: string;
    storagePath: string;
    signedUploadUrl: string;
    token: string;
  }>
> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para enviar arquivos." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const schema = z.object({
    orgIdDaAba: z.string().uuid(),
    carrosselLocal: escopoCarrossel,
    brandId: z.string().uuid().nullable().optional(),
    fileName: z.string().trim().min(1).max(200),
    mimeType: z
      .string()
      .trim()
      .regex(/^(image\/(jpeg|png|webp|gif)|video\/(mp4|quicktime|webm)|application\/pdf)$/i, {
        message: "Formato não suportado. Use JPG, PNG, WebP, GIF, MP4, MOV, WebM ou PDF.",
      }),
    fileSizeBytes: z.number().int().positive().max(250 * 1024 * 1024),
  });

  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.path[0] === "orgIdDaAba")) {
      return { ok: false, error: empresaDaMidiaInvalida };
    }
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Arquivo inválido." };
  }

  const orgId = authz.org.orgId;
  if (parsed.data.orgIdDaAba !== orgId ||
      (parsed.data.carrosselLocal && parsed.data.carrosselLocal.usuarioIdDaAba !== authz.user.id)) {
    return { ok: false, error: empresaDaMidiaInvalida };
  }
  const db = createAdminClient();
  const mime = parsed.data.mimeType.toLowerCase();
  const ext = extensoesDeUpload.get(mime);
  const foto = formatosDeFoto.has(mime);
  if (!ext || (foto && parsed.data.fileSizeBytes > limiteDeFoto)) return { ok: false, error: formatoInvalido };
  try {
    if (await isMarketingDriveMode(db, orgId) && !foto) return { ok: false, error: DRIVE_ONLY_MESSAGE };
    if (!(await marcaDaEmpresa(db, orgId, parsed.data.brandId, Boolean(parsed.data.carrosselLocal)))) {
      return { ok: false, error: empresaDaMidiaInvalida };
    }
  } catch {
    return { ok: false, error: fonteNaoConfirmada };
  }
  const bucket = "whatsapp-media";
  // O CHECK constraint de marketing_media_assets exige o primeiro segmento igual a organization_id
  const storagePath = `${orgId}/marketing/${new Date().toISOString().slice(0, 10)}/${randomUUID()}.${ext}`;

  const { data, error } = await db.storage.from(bucket).createSignedUploadUrl(storagePath);
  if (error || !data?.signedUrl || !data.token || data.path !== storagePath) {
    return { ok: false, error: "Não foi possível gerar URL assinada no Storage privado." };
  }

  return {
    ok: true,
    data: {
      bucket,
      storagePath,
      signedUploadUrl: data.signedUrl,
      token: data.token,
    },
  };
}

const registerAssetSchema = z.strictObject({
  orgIdDaAba: z.string().uuid(),
  carrosselLocal: escopoCarrossel,
  brandId: z.string().uuid().nullable().optional(),
  parentAssetId: z.string().uuid().nullable().optional(),
  variantLabel: z.string().trim().max(80).nullable().optional(),
  sourceKind: z.enum(["upload", "estudio_export", "external_url", "derived_variant"]),
  estudioExportRef: z.string().trim().max(240).nullable().optional(),
  title: z.string().trim().min(1, "Informe um título para o ativo.").max(180),
  altText: z.string().trim().max(1000).default(""),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).default([]),
  mediaType: z.enum(["image", "video", "document"]),
  mimeType: z.string().trim().min(3).max(120),
  storageBucket: z.string().trim().max(80).nullable().optional(),
  storagePath: z.string().trim().max(500).nullable().optional(),
  publicUrl: z.string().trim().max(3000).nullable().optional(),
  fileSizeBytes: z.number().int().nonnegative().nullable().optional(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  aspectRatio: z.string().trim().max(20).nullable().optional(),
  durationSeconds: z.number().nonnegative().nullable().optional(),
});

export async function registerMediaAssetAction(
  rawInput: unknown,
): Promise<ActionResult<{ assetId: string; previewUrl: string | null; width?: number; height?: number }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para cadastrar mídias." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsed = registerAssetSchema.safeParse(rawInput);
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.path[0] === "orgIdDaAba")) {
      return { ok: false, error: empresaDaMidiaInvalida };
    }
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Metadados inválidos." };
  }

  const d = parsed.data;
  const orgId = authz.org.orgId;
  if (d.orgIdDaAba !== orgId ||
      (d.carrosselLocal && d.carrosselLocal.usuarioIdDaAba !== authz.user.id)) {
    return { ok: false, error: empresaDaMidiaInvalida };
  }
  const db = createAdminClient();
  const udb = asUntyped(db);
  const upload = d.sourceKind === "upload";
  const foto = upload && formatosDeFoto.has(d.mimeType);
  const origemInvalida = "Escolha apenas uma origem válida para esta mídia.";
  if (upload && (d.publicUrl != null || d.estudioExportRef != null || d.parentAssetId != null ||
      d.variantLabel != null || !d.storagePath || d.storageBucket !== "whatsapp-media")) {
    return { ok: false, error: origemInvalida };
  }
  if (d.sourceKind === "external_url" && (!d.publicUrl || d.estudioExportRef != null ||
      d.storagePath != null || d.storageBucket != null || d.parentAssetId != null)) {
    return { ok: false, error: origemInvalida };
  }
  if (d.sourceKind === "external_url" && d.mediaType === "image") {
    const declaradas = medidasDaImagemExterna(d.width, d.height);
    if (declaradas === false) {
      return { ok: false, error: "Informe a largura e a altura em pixels, com números inteiros de 1 a 32768, ou deixe os dois campos em branco." };
    }
    d.aspectRatio = declaradas ? computeAspectRatioLabel(declaradas.width, declaradas.height) : null;
  }
  if (d.sourceKind === "estudio_export" && (!d.estudioExportRef || d.publicUrl != null ||
      d.storagePath != null || d.storageBucket != null || d.parentAssetId != null)) {
    return { ok: false, error: origemInvalida };
  }
  if (d.sourceKind === "derived_variant" && (!d.parentAssetId || !d.storagePath ||
      d.publicUrl != null || d.estudioExportRef != null)) return { ok: false, error: origemInvalida };
  if ((d.storageBucket && d.storageBucket !== "whatsapp-media") ||
      (d.storagePath && (!d.storagePath.startsWith(orgId + "/marketing/") || /[\\?#%]|\.\./.test(d.storagePath)))) {
    return { ok: false, error: "Caminho de armazenamento inválido para esta empresa." };
  }
  let sha256: string | null = null;
  let medidas: MedidasDaFoto | null = null;
  try {
    // Revalide o modo mesmo para URLs, antes de qualquer consulta externa.
    if (await isMarketingDriveMode(db, orgId) && !foto) return { ok: false, error: DRIVE_ONLY_MESSAGE };
    if (!(await marcaDaEmpresa(db, orgId, d.brandId, Boolean(d.carrosselLocal)))) {
      return { ok: false, error: empresaDaMidiaInvalida };
    }
  } catch {
    return { ok: false, error: fonteNaoConfirmada };
  }
  if (upload) {
    const tipo = d.mimeType.startsWith("image/") ? "image" : d.mimeType.startsWith("video/") ? "video" : "document";
    const ext = extensoesDeUpload.get(d.mimeType);
    if (!ext || d.mediaType !== tipo || !d.fileSizeBytes || !d.storagePath ||
        d.fileSizeBytes > (foto ? limiteDeFoto : 250 * 1024 * 1024) || !d.storagePath.endsWith("." + ext)) {
      return { ok: false, error: foto ? formatoInvalido : origemInvalida };
    }
    if (foto) {
      const recusa = "Não foi possível confirmar o conteúdo da foto. Confira o arquivo antes de tentar novamente.";
      try {
        const arquivo = await medirUploadDeFoto(db, orgId, d.storagePath, d.mimeType, d.fileSizeBytes);
        sha256 = arquivo.sha256;
        medidas = arquivo.medidas;
        if (!/^[a-f0-9]{64}$/.test(sha256)) return { ok: false, error: recusa };
      } catch {
        return { ok: false, error: recusa };
      }
    }
  }
  if (d.publicUrl && !isSafePublicHttpsMediaUrl(d.publicUrl)) {
    return {
      ok: false,
      error: "A URL externa precisa ser HTTPS pública e livre de endereços internos.",
    };
  }

  if (d.publicUrl) {
    try {
      d.publicUrl = await validateExternalMediaUrl(d.publicUrl);
    } catch {
      return { ok: false, error: "A URL externa foi bloqueada pela verificação de segurança de mídia." };
    }
  }

  const assetId = randomUUID();
  const dbSourceKind = d.sourceKind === "external_url" ? "external_https" : d.sourceKind;
  const effectiveBucket = d.storageBucket ?? "whatsapp-media";
  if (d.storagePath) assertOrganizationStoragePath(orgId, d.storagePath);

  const { data: salvo, error } = await udb.from("marketing_media_assets").insert({
    id: assetId,
    organization_id: orgId,
    brand_id: d.brandId ?? null,
    parent_asset_id: d.parentAssetId ?? null,
    target_network_variant: d.variantLabel ?? null,
    source_kind: dbSourceKind,
    estudio_export_ref: d.estudioExportRef ?? null,
    title: d.title,
    alt_text: d.altText,
    tags: d.tags,
    media_type: d.mediaType,
    mime_type: d.mimeType,
    storage_bucket: d.storagePath ? effectiveBucket : d.storageBucket ?? null,
    storage_path: d.storagePath ?? null,
    external_url: d.publicUrl ?? null,
    size_bytes: d.fileSizeBytes ?? 0,
    sha256_hash: sha256,
    width: medidas?.width ?? d.width ?? null,
    height: medidas?.height ?? d.height ?? null,
    aspect_ratio: medidas ? computeAspectRatioLabel(medidas.width, medidas.height) : d.aspectRatio ?? null,
    duration_seconds: d.durationSeconds ?? null,
    created_by: authz.user.id,
  }).select("id,organization_id,brand_id,storage_path,sha256_hash").single();

  const recibo = salvo as unknown as { id: string; organization_id: string; brand_id: string | null;
    storage_path: string | null; sha256_hash: string | null } | null;
  if (error || recibo?.id !== assetId || recibo.organization_id !== orgId ||
      recibo.brand_id !== (d.brandId ?? null) || recibo.storage_path !== (d.storagePath ?? null) ||
      recibo.sha256_hash !== sha256) {
    return { ok: false, error: "Cadastro sem confirmação. Confira a biblioteca antes de reenviar." };
  }

  let previewUrl = d.publicUrl ?? null;
  if (!previewUrl && d.storagePath) {
    try {
      const { data: signed, error: signError } = await db.storage
        .from(effectiveBucket)
        .createSignedUrl(d.storagePath, 3600);
      previewUrl = signError ? null : signed?.signedUrl ?? null;
    } catch {
      // A prévia é temporária. O recibo já confirmou a inclusão na biblioteca.
      previewUrl = null;
    }
  }

  void audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "marketing.media_asset_saved",
    resourceType: "marketing_media_asset",
    resourceId: assetId,
    metadata: { source_kind: dbSourceKind, media_type: d.mediaType },
  });

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { assetId, previewUrl, ...medidas } };
}

export async function createShareableReportAction(rawInput: {
  title: string;
  brandId?: string | null;
  periodStart: string;
  periodEnd: string;
  networks: string[];
  summaryPayload: Record<string, unknown>;
  expiresInDays?: number;
}): Promise<ActionResult<{ reportId: string; shareToken: string; tokenHint: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para criar relatórios." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const schema = z.object({
    title: z.string().trim().min(2).max(160),
    brandId: z.string().uuid().nullable().optional(),
    periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    networks: z.array(z.string().max(40)).max(20).default([]),
    expiresInDays: z.number().int().min(1).max(90).default(14),
  });

  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: "Dados do relatório inválidos." };

  const rawToken = generateExternalToken();
  const tokenHash = hashExternalToken(rawToken);
  const tokenHint = `${rawToken.slice(0, 4)}…${rawToken.slice(-4)}`;
  const expiresAt = new Date(Date.now() + parsed.data.expiresInDays * 86_400_000).toISOString();

  const db = createAdminClient();
  const udb = asUntyped(db);
  const reportId = randomUUID();
  const orgId = authz.org.orgId;

  const analytics = await getMarketingAnalyticsReport({
    orgIds: [orgId], includedOrganizations: [{ id: orgId, display_name: authz.org.name }],
    fromDate: parsed.data.periodStart, toDate: parsed.data.periodEnd,
    brandId: parsed.data.brandId ?? undefined, networks: parsed.data.networks,
  });
  const summaryJson = { ...analytics, share_token_hint: tokenHint };

  const { error } = await udb.from("marketing_reports").insert({
    id: reportId,
    organization_id: orgId,
    brand_id: parsed.data.brandId ?? null,
    title: parsed.data.title,
    period_start: parsed.data.periodStart,
    period_end: parsed.data.periodEnd,
    networks: parsed.data.networks,
    summary_json: summaryJson,
    share_token_hash: tokenHash,
    share_expires_at: expiresAt,
    created_by: authz.user.id,
  });

  if (error) return { ok: false, error: "Não foi possível salvar o link de relatório." };

  void audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "marketing.report_created",
    resourceType: "marketing_report",
    resourceId: reportId,
    metadata: { expires_at: expiresAt },
  });

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { reportId, shareToken: rawToken, tokenHint } };
}

export async function revokeShareableReportAction(rawInput: {
  reportId: string;
}): Promise<ActionResult<{ revoked: true }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const idParsed = z.string().uuid().safeParse(rawInput?.reportId);
  if (!idParsed.success) return { ok: false, error: "Relatório inválido." };

  const db = createAdminClient();
  const udb = asUntyped(db);
  const { data: revoked, error } = await udb
    .from("marketing_reports")
    .update({ share_revoked_at: new Date().toISOString() })
    .eq("id", idParsed.data)
    .eq("organization_id", authz.org.orgId)
    .select("id")
    .maybeSingle();
  if (error || revoked?.id !== idParsed.data) {
    return { ok: false, error: "Não foi possível confirmar a revogação do link deste relatório." };
  }

  const reportId = idParsed.data;
  void audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "marketing.report_share_revoked",
    resourceType: "marketing_report",
    resourceId: reportId,
  });

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { revoked: true } };
}

export async function saveReportScheduleAction(
  rawInput: unknown,
): Promise<ActionResult<{ scheduleId: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const schema = z.object({
    id: z.string().uuid().optional(),
    brandId: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(2).max(160),
    cadence: z.enum(["weekly", "monthly"]),
    dayOfWeek: z.number().int().min(0).max(6).nullable().optional(),
    dayOfMonth: z.number().int().min(1).max(28).nullable().optional(),
    timezone: z.string().refine(isValidIanaTimeZone, "Fuso horário inválido."),
    recipientEmails: z.array(z.string().email()).max(20).default([]),
    enabled: z.boolean().default(true),
  });

  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Dados da recorrência inválidos.",
    };
  }

  const db = createAdminClient();
  const udb = asUntyped(db);
  const orgId = authz.org.orgId;
  const nowIso = new Date().toISOString();
  if (parsed.data.enabled && parsed.data.recipientEmails.length > 0 && !(await emailConfigurado())) {
    return { ok: false, error: "Configure o transporte de e-mail da instalação (SMTP ou Resend) antes de ativar o envio recorrente. O consumo segue o plano desse provedor." };
  }
  const windowDays = parsed.data.cadence === "monthly" ? 30 : 7;
  const nextRunAt = computeNextReportRunAtUtc({
    cadence: parsed.data.cadence,
    dayOfWeek: parsed.data.dayOfWeek,
    dayOfMonth: parsed.data.dayOfMonth,
    timezone: parsed.data.timezone,
  });

  const commonFields = {
    brand_id: parsed.data.brandId ?? null,
    title: parsed.data.title,
    cadence: parsed.data.cadence,
    window_days: windowDays,
    day_of_week: parsed.data.dayOfWeek ?? 1,
    day_of_month: parsed.data.dayOfMonth ?? 1,
    processing_started_at: null,
    last_error: null,
    timezone: parsed.data.timezone,
    recipients: parsed.data.recipientEmails,
    enabled: parsed.data.enabled,
    next_run_at: nextRunAt,
    updated_at: nowIso,
  };

  if (parsed.data.id) {
    const { data: existing } = await udb
      .from("marketing_report_schedules")
      .select("id,processing_started_at")
      .eq("organization_id", orgId)
      .eq("id", parsed.data.id)
      .maybeSingle();

    if (!existing) {
      return { ok: false, error: "Agendamento de relatório não encontrado nesta empresa." };
    }

    if (existing.processing_started_at) return { ok: false, error: "Este relatório está em processamento. Aguarde a conclusão antes de alterar a agenda." };
    const { data: savedSchedule, error } = await udb
      .from("marketing_report_schedules")
      .update(commonFields)
      .eq("organization_id", orgId)
      .eq("id", parsed.data.id)
      .is("processing_started_at", null)
      .select("id").maybeSingle();

    if (error || !savedSchedule) return { ok: false, error: "Não foi possível atualizar o relatório recorrente; confira se entrou em processamento." };

    void audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: "marketing.report_schedule_saved",
      resourceType: "marketing_report_schedule",
      resourceId: parsed.data.id,
    });

    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { scheduleId: parsed.data.id } };
  }

  const scheduleId = randomUUID();
  const { error } = await udb.from("marketing_report_schedules").insert({
    id: scheduleId,
    organization_id: orgId,
    ...commonFields,
    created_by: authz.user.id,
  });

  if (error) return { ok: false, error: "Não foi possível salvar o relatório recorrente." };

  void audit({
    organizationId: orgId,
    actorUserId: authz.user.id,
    action: "marketing.report_schedule_saved",
    resourceType: "marketing_report_schedule",
    resourceId: scheduleId,
  });

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { scheduleId } };
}

export async function updateSocialInteractionAction(
  rawInput: unknown,
): Promise<ActionResult<{ interactionId: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para atualizar interações." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const schema = z.object({
    interactionId: z.string().uuid(),
    status: z.enum(["unresolved", "in_progress", "resolved"]).optional(),
    assigneeUserId: z.string().uuid().nullable().optional(),
    contactId: z.string().uuid().nullable().optional(),
    internalNotes: z.string().trim().max(3000).optional(),
    tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
    replyText: z.string().trim().max(2200).optional(),
  });

  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: "Dados inválidos para atualizar a interação." };

  const orgId = authz.org.orgId;
  const d = parsed.data;
  const hasReply = Boolean(d.replyText && d.replyText.trim().length > 0);
  const hasMetadataChanges =
    d.status !== undefined ||
    d.assigneeUserId !== undefined ||
    d.contactId !== undefined ||
    (d.internalNotes !== undefined && d.internalNotes.length > 0) ||
    d.tags !== undefined;

  try {
    if (hasMetadataChanges || !hasReply) {
      await updateMarketingInteraction({
        organizationId: orgId,
        interactionId: d.interactionId,
        actorUserId: authz.user.id,
        resolutionStatus: d.status,
        assigneeUserId: d.assigneeUserId,
        contactId: d.contactId,
        tags: d.tags,
        internalNoteBody: d.internalNotes,
      });
    }

    if (hasReply && d.replyText) {
      await replyToMarketingInteraction({
        organizationId: orgId,
        interactionId: d.interactionId,
        actorUserId: authz.user.id,
        actorRole: authz.org.role,
        replyText: d.replyText,
        markResolved: d.status ? d.status === "resolved" : true,
      });
    }

    void audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: hasReply ? "marketing.interaction_replied" : "marketing.interaction_updated",
      resourceType: "marketing_social_interaction",
      resourceId: d.interactionId,
    });

    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { interactionId: d.interactionId } };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Não foi possível atualizar esta interação.",
    };
  }
}

export async function saveMarketingSavedReplyAction(
  rawInput: unknown,
): Promise<ActionResult<{ replyId: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const schema = z.object({
    id: z.string().uuid().optional(),
    brandId: z.string().uuid().nullable().optional(),
    title: z.string().trim().min(2).max(120),
    shortcut: z.string().trim().max(40).nullable().optional(),
    platform: z.string().trim().max(40).nullable().optional(),
    body: z.string().trim().min(2).max(2200),
  });

  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: "Preencha título e texto da resposta salva." };

  const orgId = authz.org.orgId;
  try {
    const saved = await saveMarketingSavedReply({
      organizationId: orgId,
      actorUserId: authz.user.id,
      id: parsed.data.id,
      title: parsed.data.title,
      body: parsed.data.body,
      networks: parsed.data.platform ? [parsed.data.platform] : [],
      tags: parsed.data.shortcut ? [parsed.data.shortcut] : [],
    });

    const replyId = String(saved.id);
    void audit({
      organizationId: orgId,
      actorUserId: authz.user.id,
      action: "marketing.saved_reply_updated",
      resourceType: "marketing_saved_reply",
      resourceId: replyId,
    });

    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { replyId } };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : "Não foi possível salvar a resposta rápida social.",
    };
  }
}
