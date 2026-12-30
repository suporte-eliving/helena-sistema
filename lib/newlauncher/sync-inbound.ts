/**
 * Processador de entrada (NewLauncher → CRM).
 *
 * Regras críticas de negócio e arquitetura:
 *  - Multi-tenancy estrito: toda query com service role filtra `organization_id`.
 *  - Pareamento inteligente sem duplicação: reaproveita leads já cadastrados no
 *    funil de assinaturas (inclusive via `custom_fields->>conta_login` /
 *    `topflix-account:<login>`).
 *  - A Launcher/VPN é serviço auxiliar e o serviço de TV é outro — geridos no
 *    mesmo cliente: `customer.deleted` e `customer.unlinked` JAMAIS movem o card
 *    para `Cancelado`; apenas desvinculam o registro da Launcher e preservam a
 *    assinatura de TV intacta.
 *  - Trava anti-loop: grava `newlauncher_sync_hash` e NUNCA dispara sync de saída.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { encontrarContatoPorTelefone } from "@/lib/channels/contato-por-telefone";
import { normalizePhoneBR } from "@/lib/channels/phone-variants";
import {
  encontrarContatoPorEmail,
  INDICE_EMAIL,
  INDICE_TELEFONE,
  nomeDoIndiceUnico,
} from "@/lib/contacts/conflito-unico";
import type { Json } from "@/lib/database.types";
import { stageChangeReason } from "@/lib/leads/activity-emitter";
import { logger } from "@/lib/logger";
import { registrarAtividadeNewLauncher } from "@/lib/newlauncher/atividade";
import type { NewLauncherSyncConfigStored } from "@/lib/newlauncher/config";
import {
  computeSyncHash,
  daysRemainingUntilDue,
  normalizeDateYmd,
  stageSlugPorVencimento,
  type NewLauncherCustomerPayload,
  type NewLauncherWebhookEvent,
} from "@/lib/newlauncher/protocol";

const BILLING_TASK_TITLE_RX = /cobr|renov|cr[eé]dit|venc|pagament|pix|mensalidad/i;
const SOS_TASK_TITLE_RX = /sos na tv/i;
const VALID_EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NEWLAUNCHER_LOST_REASON_LABEL = "Cancelado no NewLauncher";
const CANONICAL_NEWLAUNCHER_LOST_REASON = "cancelled_by_store";
const LAUNCHER_ACTIVE_TAG = "launcher-ativo";
const NO_PHONE_TAG = "sem-telefone";
const WHATSAPP_LINKED_TAG = "whatsapp-vinculado";
const TV_LOCKED_TAG = "tv-travada";
const TV_SOS_TAG = "sos-tv";

/**
 * Resolve o `lost_reason` aceito pelo trigger Postgres `fn_validate_lost_reason_required`:
 * usa `"Cancelado no NewLauncher"` se o funil o declarar em `settings.lost_reasons`,
 * caso contrário usa o canônico `"cancelled_by_store"` (evita 22023 `lost_reason_invalid`).
 */
function resolveLostReasonForPipeline(pipelineSettings: unknown): string {
  const extras = (pipelineSettings as { lost_reasons?: unknown } | null | undefined)?.lost_reasons;
  if (Array.isArray(extras)) {
    const hasCustomLabel = extras.some((entry) => {
      if (typeof entry === "string") return entry.trim() === NEWLAUNCHER_LOST_REASON_LABEL;
      if (entry && typeof entry === "object" && "label" in entry) {
        const label = (entry as { label?: unknown }).label;
        return typeof label === "string" && label.trim() === NEWLAUNCHER_LOST_REASON_LABEL;
      }
      return false;
    });
    if (hasCustomLabel) return NEWLAUNCHER_LOST_REASON_LABEL;
  }
  return CANONICAL_NEWLAUNCHER_LOST_REASON;
}

interface StageRow {
  id: string;
  pipeline_id: string;
  name: string;
  slug: string;
  position: number;
  is_won: boolean;
  is_lost: boolean;
  is_archived: boolean;
}

interface LeadRow {
  id: string;
  organization_id: string;
  pipeline_id: string;
  stage_id: string;
  contact_id: string | null;
  title: string;
  description: string | null;
  value_cents: number | null;
  recurring_value_cents: number | null;
  recurring_period: "monthly" | null;
  expected_close_date: string | null;
  external_id: string | null;
  lost_reason: string | null;
  status: string;
  tags: string[] | null;
  custom_fields: Record<string, unknown> | null;
}

interface ContactRow {
  id: string;
  organization_id: string;
  name: string | null;
  phone_number: string | null;
  email: string | null;
  tags: string[] | null;
  custom_fields: Record<string, unknown> | null;
}

export interface InboundCustomerResult {
  customer_id?: string;
  crm_lead_id: string | null;
  crm_contact_id: string | null;
  action: "created" | "updated" | "unchanged";
  completed_tasks?: number;
  sos_task_created?: boolean;
  error?: string;
}

export type InboundEventResult =
  | {
      ok: true;
      pong: true;
      organization_id: string;
      pipeline_id: string | null;
    }
  | InboundCustomerResult
  | {
      results: InboundCustomerResult[];
    };

function asObject(val: unknown): Record<string, unknown> {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return { ...(val as Record<string, unknown>) };
  }
  return {};
}

function normalizeTags(tags: string[] | null | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    const clean = tag.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function addTag(tags: string[], tag: string): string[] {
  return tags.includes(tag) ? tags : [...tags, tag];
}

function removeTag(tags: string[], tag: string): string[] {
  return tags.filter((t) => t !== tag);
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, idx) => v === b[idx]);
}

function normalizeSlugText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function resolveTargetPipelineAndStages(
  admin: SupabaseClient,
  organizationId: string,
  config: NewLauncherSyncConfigStored,
): Promise<{ pipelineId: string; pipelineSettings: unknown; stages: StageRow[] } | null> {
  let pipelineId: string | null = null;
  let pipelineSettings: unknown = null;

  if (config.pipeline_id) {
    const { data } = await admin
      .from("crm_pipelines")
      .select("id, settings")
      .eq("organization_id", organizationId)
      .eq("id", config.pipeline_id)
      .eq("is_archived", false)
      .maybeSingle();
    if (data && typeof (data as { id?: unknown }).id === "string") {
      pipelineId = (data as { id: string; settings?: unknown }).id;
      pipelineSettings = (data as { settings?: unknown }).settings ?? null;
    }
  }

  if (!pipelineId) {
    const { data: topflixPipe } = await admin
      .from("crm_pipelines")
      .select("id, settings")
      .eq("organization_id", organizationId)
      .eq("slug", "assinaturas-topflix")
      .eq("is_archived", false)
      .maybeSingle();
    if (topflixPipe && typeof (topflixPipe as { id?: unknown }).id === "string") {
      pipelineId = (topflixPipe as { id: string; settings?: unknown }).id;
      pipelineSettings = (topflixPipe as { settings?: unknown }).settings ?? null;
    }
  }

  if (!pipelineId) {
    const { data: defaultPipe } = await admin
      .from("crm_pipelines")
      .select("id, settings")
      .eq("organization_id", organizationId)
      .eq("is_default", true)
      .eq("is_archived", false)
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (defaultPipe && typeof (defaultPipe as { id?: unknown }).id === "string") {
      pipelineId = (defaultPipe as { id: string; settings?: unknown }).id;
      pipelineSettings = (defaultPipe as { settings?: unknown }).settings ?? null;
    }
  }

  if (!pipelineId) {
    const { data: firstPipe } = await admin
      .from("crm_pipelines")
      .select("id, settings")
      .eq("organization_id", organizationId)
      .eq("is_archived", false)
      .order("position", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (firstPipe && typeof (firstPipe as { id?: unknown }).id === "string") {
      pipelineId = (firstPipe as { id: string; settings?: unknown }).id;
      pipelineSettings = (firstPipe as { settings?: unknown }).settings ?? null;
    }
  }

  if (!pipelineId) return null;

  const { data: stagesData } = await admin
    .from("crm_stages")
    .select("id, pipeline_id, name, slug, position, is_won, is_lost, is_archived")
    .eq("organization_id", organizationId)
    .eq("pipeline_id", pipelineId)
    .eq("is_archived", false)
    .order("position", { ascending: true });

  const stages = ((stagesData ?? []) as StageRow[]).filter((s) => !s.is_archived);
  return { pipelineId, pipelineSettings, stages };
}

function pickStageBySlug(stages: StageRow[], targetSlug: string | null): StageRow | null {
  if (stages.length === 0) return null;
  if (targetSlug) {
    const exact = stages.find((s) => s.slug === targetSlug);
    if (exact) return exact;
    const byNormalizedName = stages.find((s) => normalizeSlugText(s.name) === targetSlug);
    if (byNormalizedName) return byNormalizedName;
  }
  return null;
}

function pickInitialStage(stages: StageRow[]): StageRow | null {
  if (stages.length === 0) return null;
  return stages.find((s) => !s.is_won && !s.is_lost) ?? stages[0] ?? null;
}

interface LeadMatchRef {
  crm_lead_id?: string | null;
  customer_id?: string | null;
  tv_username?: string | null;
}

const LEAD_SELECT =
  "id, organization_id, pipeline_id, stage_id, contact_id, title, description, value_cents, recurring_value_cents, recurring_period, expected_close_date, external_id, lost_reason, status, tags, custom_fields";

/**
 * Pareamento inteligente do lead SEM duplicação, seguindo a ordem canônica:
 *  1) `id = crm_lead_id`
 *  2) `external_id = "newlauncher:customer:" + customer_id`
 *  3) `custom_fields->>newlauncher_customer_id = customer_id`
 *  4) `custom_fields->>conta_login = tv_username`
 *  5) `external_id = "topflix-account:" + tv_username`
 */
async function findMatchingLead(
  admin: SupabaseClient,
  organizationId: string,
  ref: LeadMatchRef,
): Promise<LeadRow | null> {
  if (ref.crm_lead_id) {
    const { data } = await admin
      .from("crm_leads")
      .select(LEAD_SELECT)
      .eq("organization_id", organizationId)
      .eq("id", ref.crm_lead_id)
      .maybeSingle();
    if (data) return data as unknown as LeadRow;
  }

  const customerId = ref.customer_id?.trim() ?? "";
  if (customerId) {
    const { data: byExt } = await admin
      .from("crm_leads")
      .select(LEAD_SELECT)
      .eq("organization_id", organizationId)
      .eq("external_id", `newlauncher:customer:${customerId}`)
      .limit(1)
      .maybeSingle();
    if (byExt) return byExt as unknown as LeadRow;

    const { data: byCf } = await admin
      .from("crm_leads")
      .select(LEAD_SELECT)
      .eq("organization_id", organizationId)
      .filter("custom_fields->>newlauncher_customer_id", "eq", customerId)
      .limit(1)
      .maybeSingle();
    if (byCf) return byCf as unknown as LeadRow;
  }

  const tvUsername = ref.tv_username?.trim() ?? "";
  if (tvUsername) {
    const { data: byLogin } = await admin
      .from("crm_leads")
      .select(LEAD_SELECT)
      .eq("organization_id", organizationId)
      .filter("custom_fields->>conta_login", "eq", tvUsername)
      .limit(1)
      .maybeSingle();
    if (byLogin) return byLogin as unknown as LeadRow;

    const { data: byTopflixExt } = await admin
      .from("crm_leads")
      .select(LEAD_SELECT)
      .eq("organization_id", organizationId)
      .eq("external_id", `topflix-account:${tvUsername}`)
      .limit(1)
      .maybeSingle();
    if (byTopflixExt) return byTopflixExt as unknown as LeadRow;
  }

  return null;
}

const CONTACT_SELECT = "id, organization_id, name, phone_number, email, tags, custom_fields";

async function loadContactById(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string,
): Promise<ContactRow | null> {
  const { data } = await admin
    .from("contacts")
    .select(CONTACT_SELECT)
    .eq("organization_id", organizationId)
    .eq("id", contactId)
    .is("is_merged_into", null)
    .maybeSingle();
  return (data as unknown as ContactRow | null) ?? null;
}

async function upsertCustomerContact(
  admin: SupabaseClient,
  organizationId: string,
  existingLead: LeadRow | null,
  customer: NewLauncherCustomerPayload,
): Promise<{ contactId: string | null; phoneEnriched: boolean }> {
  const normalizedPhone = normalizePhoneBR(customer.phone ?? null);
  const rawEmail = customer.email?.trim().toLowerCase() || null;
  const normalizedEmail = rawEmail && VALID_EMAIL_RX.test(rawEmail) ? rawEmail : null;
  const tvUsername = customer.tv_username?.trim() || null;

  let contact: ContactRow | null = null;
  if (existingLead?.contact_id) {
    contact = await loadContactById(admin, organizationId, existingLead.contact_id);
  }
  if (!contact && customer.crm_contact_id) {
    contact = await loadContactById(admin, organizationId, customer.crm_contact_id);
  }
  if (!contact && normalizedPhone) {
    const foundByPhone = await encontrarContatoPorTelefone(admin, organizationId, normalizedPhone);
    if (foundByPhone?.id) {
      contact = await loadContactById(admin, organizationId, foundByPhone.id);
    }
  }

  if (contact) {
    const currentTags = normalizeTags(contact.tags);
    let nextTags = [...currentTags];
    let phoneEnriched = false;
    const patch: Record<string, unknown> = {};

    const existingPhoneRaw = contact.phone_number?.trim() || null;
    const existingPhoneCanonical = existingPhoneRaw
      ? (normalizePhoneBR(existingPhoneRaw) ?? existingPhoneRaw)
      : null;

    if (normalizedPhone && normalizedPhone !== existingPhoneCanonical) {
      const phoneOwner = await encontrarContatoPorTelefone(admin, organizationId, normalizedPhone);
      if (!phoneOwner || phoneOwner.id === contact.id) {
        patch.phone_number = normalizedPhone;
        nextTags = addTag(removeTag(nextTags, NO_PHONE_TAG), WHATSAPP_LINKED_TAG);
        phoneEnriched = true;
      }
    } else if (existingPhoneRaw && currentTags.includes(NO_PHONE_TAG)) {
      nextTags = addTag(removeTag(nextTags, NO_PHONE_TAG), WHATSAPP_LINKED_TAG);
    }

    if (!contact.name?.trim() && customer.name.trim()) {
      patch.name = customer.name.trim();
    }

    const existingEmail = contact.email?.trim().toLowerCase() || null;
    if (normalizedEmail && normalizedEmail !== existingEmail) {
      const emailOwnerByNorm = await encontrarContatoPorEmail(admin, organizationId, normalizedEmail);
      let emailCollision = Boolean(emailOwnerByNorm && emailOwnerByNorm.id !== contact.id);
      if (!emailCollision) {
        const { data: emailOwnerByRaw } = await admin
          .from("contacts")
          .select("id")
          .eq("organization_id", organizationId)
          .eq("email", normalizedEmail)
          .is("is_merged_into", null)
          .limit(1);
        const firstRaw = ((emailOwnerByRaw ?? []) as Array<{ id: string }>)[0];
        if (firstRaw && firstRaw.id !== contact.id) {
          emailCollision = true;
        }
      }
      if (!emailCollision) {
        patch.email = normalizedEmail;
      }
    }

    const currentCf = asObject(contact.custom_fields);
    const nextCf: Record<string, unknown> = {
      ...currentCf,
      newlauncher_customer_id: customer.id,
      ...(tvUsername ? { topflix_conta: tvUsername } : {}),
    };

    const cfChanged =
      currentCf.newlauncher_customer_id !== nextCf.newlauncher_customer_id ||
      (tvUsername !== null && currentCf.topflix_conta !== nextCf.topflix_conta);

    if (!sameStringArray(currentTags, nextTags)) {
      patch.tags = nextTags;
    }
    if (cfChanged) {
      patch.custom_fields = nextCf as Json;
    }

    if (Object.keys(patch).length > 0) {
      const { error } = await admin
        .from("contacts")
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("organization_id", organizationId)
        .eq("id", contact.id);
      if (error && error.code === "23505" && ("phone_number" in patch || "email" in patch)) {
        // Outro contato já ocupa este telefone/e-mail: preserva o restante sem derrubar o sync.
        const indice = nomeDoIndiceUnico(error);
        const restPatch = { ...patch };
        if (indice === INDICE_EMAIL) {
          delete restPatch.email;
        } else if (indice === INDICE_TELEFONE) {
          delete restPatch.phone_number;
          phoneEnriched = false;
        } else {
          delete restPatch.phone_number;
          delete restPatch.email;
          phoneEnriched = false;
        }
        if (Object.keys(restPatch).length > 0) {
          await admin
            .from("contacts")
            .update({ ...restPatch, updated_at: new Date().toISOString() })
            .eq("organization_id", organizationId)
            .eq("id", contact.id);
        }
      }
    }

    return { contactId: contact.id, phoneEnriched };
  }

  const initialTags = normalizedPhone ? [WHATSAPP_LINKED_TAG] : [NO_PHONE_TAG];
  const initialCf: Record<string, unknown> = {
    newlauncher_customer_id: customer.id,
    ...(tvUsername ? { topflix_conta: tvUsername } : {}),
  };

  const { data: created, error: insErr } = await admin
    .from("contacts")
    .insert({
      organization_id: organizationId,
      name: customer.name.trim(),
      phone_number: normalizedPhone,
      email: normalizedEmail,
      source: "integration",
      tags: initialTags,
      custom_fields: initialCf as Json,
    })
    .select("id")
    .single();

  if (insErr && insErr.code === "23505" && normalizedPhone) {
    const existing = await encontrarContatoPorTelefone(admin, organizationId, normalizedPhone);
    return { contactId: existing?.id ?? null, phoneEnriched: false };
  }

  if (insErr || !created) {
    logger.warn("[newlauncher.inbound] falha ao criar contato vinculado", {
      organizationId,
      error: insErr?.message ?? "unknown",
    });
    return { contactId: null, phoneEnriched: false };
  }

  return { contactId: (created as { id: string }).id, phoneEnriched: Boolean(normalizedPhone) };
}

async function completePendingBillingTasks(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
): Promise<number> {
  const { data: tasks, error } = await admin
    .from("crm_tasks")
    .select("id, title, status")
    .eq("organization_id", organizationId)
    .eq("lead_id", leadId)
    .in("status", ["pending", "in_progress"]);

  if (error || !tasks || !Array.isArray(tasks)) return 0;

  const billingIds = (tasks as Array<{ id: string; title: string }>)
    .filter((t) => BILLING_TASK_TITLE_RX.test(t.title ?? ""))
    .map((t) => t.id);

  if (billingIds.length === 0) return 0;

  const { error: updErr } = await admin
    .from("crm_tasks")
    .update({ status: "done", updated_at: new Date().toISOString() })
    .eq("organization_id", organizationId)
    .in("id", billingIds);

  if (updErr) {
    logger.warn("[newlauncher.inbound] falha ao concluir tarefas de cobrança", {
      organizationId,
      leadId,
      error: updErr.message,
    });
    return 0;
  }

  return billingIds.length;
}

async function upsertSingleCustomer(
  admin: SupabaseClient,
  organizationId: string,
  config: NewLauncherSyncConfigStored,
  pipeline: { pipelineId: string; pipelineSettings: unknown; stages: StageRow[] },
  eventType: "customer.created" | "customer.updated" | "customer.paid" | "sync.batch",
  customer: NewLauncherCustomerPayload,
  opts: { refDate?: Date; requestId?: string; paymentMethod?: string | null } = {},
): Promise<InboundCustomerResult> {
  const refDate = opts.refDate ?? new Date();
  const existingLead = await findMatchingLead(admin, organizationId, {
    crm_lead_id: customer.crm_lead_id ?? null,
    customer_id: customer.id,
    tv_username: customer.tv_username ?? null,
  });

  const { contactId, phoneEnriched } = await upsertCustomerContact(
    admin,
    organizationId,
    existingLead,
    customer,
  );

  const dueYmd = normalizeDateYmd(customer.next_due_date);
  const daysRemaining = daysRemainingUntilDue(dueYmd || null, refDate);
  const isOverdueOrInactive =
    customer.status === "SUSPENDED" ||
    customer.status === "ARCHIVED" ||
    (daysRemaining !== null && daysRemaining < 0);

  // Normaliza o telefone com a mesma regra salva no contato para o hash anti-loop
  // bater byte-a-byte com o hash calculado no sync outbound.
  const normalizedPhoneForHash =
    normalizePhoneBR(customer.phone ?? null) ?? (customer.phone?.trim() || null);

  const syncHash = computeSyncHash({
    name: customer.name,
    phone: normalizedPhoneForHash,
    email: customer.email ?? null,
    status: customer.status,
    tv_username: customer.tv_username ?? null,
    tv_password: customer.tv_password ?? null,
    monthly_price_brl: customer.monthly_price_brl ?? null,
    next_due_date: dueYmd || null,
    notes: customer.notes ?? null,
  });

  const targetSlug =
    config.auto_move_stage !== false
      ? stageSlugPorVencimento(customer.status, dueYmd || null, refDate)
      : null;

  // Se o lead já existe em outro funil, busca etapas daquele funil apenas se necessário.
  let stagesForLead = pipeline.stages;
  let pipelineSettingsForLead = pipeline.pipelineSettings;
  if (existingLead && existingLead.pipeline_id !== pipeline.pipelineId) {
    const [{ data: leadStages }, { data: leadPipe }] = await Promise.all([
      admin
        .from("crm_stages")
        .select("id, pipeline_id, name, slug, position, is_won, is_lost, is_archived")
        .eq("organization_id", organizationId)
        .eq("pipeline_id", existingLead.pipeline_id)
        .eq("is_archived", false)
        .order("position", { ascending: true }),
      admin
        .from("crm_pipelines")
        .select("settings")
        .eq("organization_id", organizationId)
        .eq("id", existingLead.pipeline_id)
        .maybeSingle(),
    ]);
    if (leadStages && leadStages.length > 0) {
      stagesForLead = leadStages as StageRow[];
    }
    if (leadPipe && "settings" in (leadPipe as Record<string, unknown>)) {
      pipelineSettingsForLead = (leadPipe as { settings?: unknown }).settings ?? null;
    }
  }

  const matchedStage = pickStageBySlug(stagesForLead, targetSlug);
  const fallbackStage = pickInitialStage(stagesForLead);

  const currentCf = asObject(existingLead?.custom_fields);
  const trimmedCustomerName = customer.name.trim();
  const existingTitular =
    typeof currentCf.titular_casa_1 === "string" ? currentCf.titular_casa_1.trim() : "";
  const titularChanged = Boolean(
    existingTitular && trimmedCustomerName && existingTitular !== trimmedCustomerName,
  );
  const tvUsername = customer.tv_username?.trim() || "";
  const tvPassword =
    typeof customer.tv_password === "string" && customer.tv_password.length > 0
      ? customer.tv_password
      : null;

  const quickCode = customer.quick_code ?? customer.quick_install_code;
  const effectiveLocked =
    customer.locked !== undefined && customer.locked !== null
      ? customer.locked
      : Array.isArray(customer.devices)
        ? customer.devices.some((d) => d.launcher_locked === true)
        : undefined;
  const effectiveDevicesCount =
    customer.devices_count !== undefined && customer.devices_count !== null
      ? customer.devices_count
      : Array.isArray(customer.devices)
        ? customer.devices.length
        : undefined;

  const nextCustomFields: Record<string, unknown> = {
    ...currentCf,
    ...(titularChanged ? { titular_casa_1: trimmedCustomerName } : {}),
    ...(tvUsername ? { conta_login: tvUsername } : {}),
    ...(tvPassword ? { conta_senha: tvPassword } : {}),
    ...(dueYmd ? { data_vencimento: dueYmd } : {}),
    ...(customer.monthly_price_brl != null
      ? { valor_por_casa: customer.monthly_price_brl }
      : {}),
    status_painel: isOverdueOrInactive ? "vencido" : "ativo",
    ...(customer.notes !== undefined ? { observacoes_cobranca: customer.notes } : {}),
    newlauncher_launcher_ativo: true,
    newlauncher_customer_id: customer.id,
    newlauncher_sync_hash: syncHash,
    ...(quickCode !== undefined ? { newlauncher_quick_code: quickCode } : {}),
    ...(customer.pix_cent_code !== undefined
      ? { newlauncher_pix_cent_code: customer.pix_cent_code }
      : {}),
    ...(effectiveDevicesCount !== undefined
      ? { newlauncher_devices_count: effectiveDevicesCount }
      : {}),
    ...(effectiveLocked !== undefined ? { newlauncher_locked: effectiveLocked } : {}),
  };

  const valueCents =
    customer.monthly_price_brl != null
      ? Math.round(customer.monthly_price_brl * 100)
      : existingLead?.value_cents ?? null;

  const currentTags = normalizeTags(existingLead?.tags);
  let nextTags = addTag(currentTags, LAUNCHER_ACTIVE_TAG);
  if (effectiveLocked === true) {
    nextTags = addTag(nextTags, TV_LOCKED_TAG);
  } else if (effectiveLocked === false) {
    nextTags = removeTag(nextTags, TV_LOCKED_TAG);
  }
  if (customer.sos === true) {
    nextTags = addTag(nextTags, TV_SOS_TAG);
  } else if (customer.sos === false) {
    nextTags = removeTag(nextTags, TV_SOS_TAG);
  }

  const nowIso = new Date().toISOString();

  if (existingLead) {
    const desiredStage =
      config.auto_move_stage !== false && matchedStage ? matchedStage : null;
    const nextStageId = desiredStage ? desiredStage.id : existingLead.stage_id;
    const stageChanged = nextStageId !== existingLead.stage_id;
    const currentStage = stagesForLead.find((s) => s.id === existingLead.stage_id) ?? null;
    const effectiveTargetStage = stageChanged ? desiredStage : currentStage;
    const needsLostReason = Boolean(
      effectiveTargetStage?.is_lost && !existingLead.lost_reason?.trim(),
    );

    const alreadySynced =
      eventType !== "customer.paid" &&
      !stageChanged &&
      !phoneEnriched &&
      !titularChanged &&
      !needsLostReason &&
      currentCf.newlauncher_sync_hash === syncHash &&
      currentCf.newlauncher_customer_id === customer.id &&
      currentCf.newlauncher_launcher_ativo === true &&
      sameStringArray(currentTags, nextTags) &&
      (contactId === null || existingLead.contact_id === contactId);

    if (alreadySynced) {
      return {
        customer_id: customer.id,
        crm_lead_id: existingLead.id,
        crm_contact_id: contactId ?? existingLead.contact_id,
        action: "unchanged",
      };
    }

    const updatePatch: Record<string, unknown> = {
      title: trimmedCustomerName,
      contact_id: contactId ?? existingLead.contact_id,
      value_cents: valueCents,
      recurring_value_cents: valueCents,
      recurring_period: valueCents != null ? "monthly" : null,
      expected_close_date: dueYmd || existingLead.expected_close_date,
      tags: nextTags,
      custom_fields: nextCustomFields as Json,
      updated_at: nowIso,
    };

    if (!existingLead.external_id) {
      updatePatch.external_id = `newlauncher:customer:${customer.id}`;
    }

    if (stageChanged && desiredStage) {
      updatePatch.stage_id = desiredStage.id;
    }
    if (needsLostReason) {
      updatePatch.lost_reason = resolveLostReasonForPipeline(pipelineSettingsForLead);
    }

    const { error: updErr } = await admin
      .from("crm_leads")
      .update(updatePatch)
      .eq("organization_id", organizationId)
      .eq("id", existingLead.id);

    if (updErr) {
      throw new Error(`Falha ao atualizar lead no CRM: ${updErr.message}`);
    }

    let completedTasks = 0;
    if (eventType === "customer.paid") {
      if (config.complete_tasks_on_paid !== false) {
        completedTasks = await completePendingBillingTasks(admin, organizationId, existingLead.id);
      }
      await registrarAtividadeNewLauncher(admin, {
        organizationId,
        leadId: existingLead.id,
        contactId: contactId ?? existingLead.contact_id,
        type: "note",
        sourceModule: "newlauncher",
        sourceId: customer.id,
        actor: { type: "webhook_source", id: "newlauncher" },
        reason:
          completedTasks > 0
            ? `Pagamento confirmado no NewLauncher (${opts.paymentMethod ?? "PIX"}) — renovação aplicada e ${completedTasks} tarefa(s) de cobrança concluída(s)`
            : `Pagamento confirmado no NewLauncher (${opts.paymentMethod ?? "PIX"}) — vencimento atualizado`,
        payload: {
          event: eventType,
          next_due_date: dueYmd || null,
          completed_tasks: completedTasks,
        },
      });
    } else if (stageChanged && desiredStage) {
      const fromStage = stagesForLead.find((s) => s.id === existingLead.stage_id);
      await registrarAtividadeNewLauncher(admin, {
        organizationId,
        leadId: existingLead.id,
        contactId: contactId ?? existingLead.contact_id,
        type: "stage_changed",
        sourceModule: "newlauncher",
        sourceId: customer.id,
        actor: { type: "webhook_source", id: "newlauncher" },
        reason: `${stageChangeReason(fromStage?.name ?? null, desiredStage.name)} via sincronização NewLauncher`,
        payload: {
          from_stage_id: existingLead.stage_id,
          to_stage_id: desiredStage.id,
          event: eventType,
        },
      });
    } else {
      await registrarAtividadeNewLauncher(admin, {
        organizationId,
        leadId: existingLead.id,
        contactId: contactId ?? existingLead.contact_id,
        type: "lead_edited",
        sourceModule: "newlauncher",
        sourceId: customer.id,
        actor: { type: "webhook_source", id: "newlauncher" },
        reason: "Dados da assinatura e Launcher/VPN atualizados pelo NewLauncher",
        payload: { event: eventType, phone_enriched: phoneEnriched },
      });
    }

    await audit({
      action: "newlauncher.sync_inbound",
      organizationId,
      resourceType: "crm_lead",
      resourceId: existingLead.id,
      requestId: opts.requestId ?? null,
      bypassedRls: true,
      metadata: {
        event: eventType,
        action: "updated",
        stage_changed: stageChanged,
        completed_tasks: completedTasks,
      },
    });

    return {
      customer_id: customer.id,
      crm_lead_id: existingLead.id,
      crm_contact_id: contactId ?? existingLead.contact_id,
      action: "updated",
      ...(eventType === "customer.paid" ? { completed_tasks: completedTasks } : {}),
    };
  }

  // Novo lead no funil alvo
  const createStage = matchedStage ?? fallbackStage;
  if (!createStage) {
    throw new Error("Funil alvo não possui nenhuma etapa ativa para criar o cliente.");
  }

  const { data: createdLead, error: insErr } = await admin
    .from("crm_leads")
    .insert({
      organization_id: organizationId,
      pipeline_id: pipeline.pipelineId,
      stage_id: createStage.id,
      contact_id: contactId,
      title: customer.name.trim(),
      value_cents: valueCents,
      recurring_value_cents: valueCents,
      recurring_period: valueCents != null ? "monthly" : null,
      currency: "BRL",
      expected_close_date: dueYmd || null,
      source: "integration",
      external_id: `newlauncher:customer:${customer.id}`,
      tags: nextTags,
      custom_fields: nextCustomFields as Json,
      status: createStage.is_lost ? "lost" : createStage.is_won ? "won" : "open",
      ...(createStage.is_lost
        ? { lost_reason: resolveLostReasonForPipeline(pipeline.pipelineSettings) }
        : {}),
      position_in_stage: 1000,
    })
    .select("id")
    .single();

  if (insErr || !createdLead) {
    throw new Error(`Falha ao criar lead no CRM: ${insErr?.message ?? "unknown"}`);
  }

  const newLeadId = (createdLead as { id: string }).id;

  await registrarAtividadeNewLauncher(admin, {
    organizationId,
    leadId: newLeadId,
    contactId,
    type: "lead_created",
    sourceModule: "newlauncher",
    sourceId: customer.id,
    actor: { type: "webhook_source", id: "newlauncher" },
    reason: "Cliente sincronizado a partir do NewLauncher (Launcher/VPN vinculada)",
    payload: {
      event: eventType,
      stage_id: createStage.id,
      pipeline_id: pipeline.pipelineId,
    },
  });

  await audit({
    action: "newlauncher.sync_inbound",
    organizationId,
    resourceType: "crm_lead",
    resourceId: newLeadId,
    requestId: opts.requestId ?? null,
    bypassedRls: true,
    metadata: {
      event: eventType,
      action: "created",
      pipeline_id: pipeline.pipelineId,
    },
  });

  return {
    customer_id: customer.id,
    crm_lead_id: newLeadId,
    crm_contact_id: contactId,
    action: "created",
  };
}

/**
 * Desvincula a Launcher/VPN sem tocar na assinatura de TV nem mover para `Cancelado`.
 */
async function handleLauncherUnlinkOrDelete(
  admin: SupabaseClient,
  organizationId: string,
  event: Extract<NewLauncherWebhookEvent, { event: "customer.deleted" | "customer.unlinked" }>,
  requestId?: string,
): Promise<InboundCustomerResult> {
  const customerId = event.customer?.id ?? event.customer_id ?? null;
  const existingLead = await findMatchingLead(admin, organizationId, {
    crm_lead_id: event.customer?.crm_lead_id ?? event.crm_lead_id ?? null,
    customer_id: customerId,
    tv_username: event.customer?.tv_username ?? event.tv_username ?? null,
  });

  if (!existingLead) {
    return {
      ...(customerId ? { customer_id: customerId } : {}),
      crm_lead_id: null,
      crm_contact_id: null,
      action: "unchanged",
    };
  }

  const currentCf = asObject(existingLead.custom_fields);
  const nextCf: Record<string, unknown> = {
    ...currentCf,
    newlauncher_launcher_ativo: false,
    newlauncher_customer_id: null,
    newlauncher_locked: false,
    newlauncher_sync_hash: null,
  };

  const currentTags = normalizeTags(existingLead.tags);
  const nextTags = removeTag(removeTag(currentTags, LAUNCHER_ACTIVE_TAG), TV_LOCKED_TAG);

  const nextExternalId =
    existingLead.external_id && existingLead.external_id.startsWith("newlauncher:customer:")
      ? null
      : existingLead.external_id;

  const { error: updErr } = await admin
    .from("crm_leads")
    .update({
      // NUNCA altera stage_id nem status: a assinatura de TV permanece ativa/intacta.
      custom_fields: nextCf as Json,
      tags: nextTags,
      external_id: nextExternalId,
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", organizationId)
    .eq("id", existingLead.id);

  if (updErr) {
    throw new Error(`Falha ao desvincular Launcher do lead: ${updErr.message}`);
  }

  // Limpa também `newlauncher_customer_id` em `contacts.custom_fields`, mantendo
  // intactos os demais dados do contato e da assinatura de TV.
  if (existingLead.contact_id) {
    const contact = await loadContactById(admin, organizationId, existingLead.contact_id);
    if (contact) {
      const contactCf = asObject(contact.custom_fields);
      if (contactCf.newlauncher_customer_id != null) {
        const nextContactCf: Record<string, unknown> = {
          ...contactCf,
          newlauncher_customer_id: null,
        };
        const { error: ctUpdErr } = await admin
          .from("contacts")
          .update({
            custom_fields: nextContactCf as Json,
            updated_at: new Date().toISOString(),
          })
          .eq("organization_id", organizationId)
          .eq("id", contact.id);
        if (ctUpdErr) {
          logger.warn("[newlauncher.inbound] falha ao limpar vínculo Launcher no contato", {
            organizationId,
            contactId: contact.id,
            error: ctUpdErr.message,
          });
        }
      }
    }
  }

  await registrarAtividadeNewLauncher(admin, {
    organizationId,
    leadId: existingLead.id,
    contactId: existingLead.contact_id,
    type: "note",
    sourceModule: "newlauncher",
    sourceId: customerId,
    actor: { type: "webhook_source", id: "newlauncher" },
    reason: "Launcher/VPN desvinculada no NewLauncher — assinatura de TV mantida intacta",
    payload: {
      event: event.event,
      launcher_ativo: false,
    },
  });

  await audit({
    action: "newlauncher.sync_inbound",
    organizationId,
    resourceType: "crm_lead",
    resourceId: existingLead.id,
    requestId: requestId ?? null,
    bypassedRls: true,
    metadata: {
      event: event.event,
      action: "updated",
      launcher_unlinked: true,
      tv_preserved: true,
    },
  });

  return {
    ...(customerId ? { customer_id: customerId } : {}),
    crm_lead_id: existingLead.id,
    crm_contact_id: existingLead.contact_id,
    action: "updated",
  };
}

async function handleDeviceStatusChanged(
  admin: SupabaseClient,
  organizationId: string,
  event: Extract<NewLauncherWebhookEvent, { event: "device.status_changed" }>,
  requestId?: string,
): Promise<InboundCustomerResult> {
  const customerId = event.customer?.id ?? event.customer_id ?? null;
  const existingLead = await findMatchingLead(admin, organizationId, {
    crm_lead_id: event.customer?.crm_lead_id ?? event.crm_lead_id ?? null,
    customer_id: customerId,
    tv_username: event.customer?.tv_username ?? event.tv_username ?? null,
  });

  if (!existingLead) {
    return {
      ...(customerId ? { customer_id: customerId } : {}),
      crm_lead_id: null,
      crm_contact_id: null,
      action: "unchanged",
    };
  }

  const effectiveLocked = event.locked ?? event.device_event?.locked;
  const effectiveSos = event.sos ?? event.device_event?.sos;
  const effectiveDeviceId = event.device_id ?? event.device_event?.device_id ?? null;
  const effectiveDevicesCount =
    event.devices_count !== undefined && event.devices_count !== null
      ? event.devices_count
      : event.customer?.devices_count !== undefined && event.customer?.devices_count !== null
        ? event.customer.devices_count
        : undefined;
  const effectiveReason =
    event.reason ?? event.device_event?.reason ?? event.device_event?.lock_message ?? null;

  const currentCf = asObject(existingLead.custom_fields);
  const nextCf: Record<string, unknown> = {
    ...currentCf,
    newlauncher_launcher_ativo: true,
    ...(customerId ? { newlauncher_customer_id: customerId } : {}),
    ...(effectiveLocked !== undefined ? { newlauncher_locked: effectiveLocked } : {}),
    ...(effectiveDevicesCount !== undefined
      ? { newlauncher_devices_count: effectiveDevicesCount }
      : {}),
  };

  let nextTags = addTag(normalizeTags(existingLead.tags), LAUNCHER_ACTIVE_TAG);
  if (effectiveLocked === true) {
    nextTags = addTag(nextTags, TV_LOCKED_TAG);
  } else if (effectiveLocked === false) {
    nextTags = removeTag(nextTags, TV_LOCKED_TAG);
  }
  if (effectiveSos === true) {
    nextTags = addTag(nextTags, TV_SOS_TAG);
  } else if (effectiveSos === false) {
    nextTags = removeTag(nextTags, TV_SOS_TAG);
  }

  const { error: updErr } = await admin
    .from("crm_leads")
    .update({
      custom_fields: nextCf as Json,
      tags: nextTags,
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", organizationId)
    .eq("id", existingLead.id);

  if (updErr) {
    throw new Error(`Falha ao atualizar status de dispositivo no lead: ${updErr.message}`);
  }

  let sosTaskCreated = false;
  let sosTasksResolved = 0;

  if (effectiveSos === true) {
    const { data: openTasks } = await admin
      .from("crm_tasks")
      .select("id, title, status")
      .eq("organization_id", organizationId)
      .eq("lead_id", existingLead.id)
      .in("status", ["pending", "in_progress"]);

    const hasPendingSosTask = (
      (openTasks ?? []) as Array<{ id: string; title?: string | null }>
    ).some((t) => SOS_TASK_TITLE_RX.test(t.title ?? ""));

    if (!hasPendingSosTask) {
      const { error: taskErr } = await admin.from("crm_tasks").insert({
        organization_id: organizationId,
        lead_id: existingLead.id,
        contact_id: existingLead.contact_id,
        title: "SOS na TV Box / Fire Stick — verificar suporte do cliente",
        description:
          effectiveReason?.trim() ||
          "O cliente acionou alerta SOS no dispositivo conectado à Launcher/VPN.",
        priority: "urgent",
        status: "pending",
        due_date: new Date().toISOString(),
      });
      if (!taskErr) {
        sosTaskCreated = true;
      } else {
        logger.warn("[newlauncher.inbound] falha ao criar tarefa SOS urgente", {
          organizationId,
          leadId: existingLead.id,
          error: taskErr.message,
        });
      }
    }
  } else if (effectiveSos === false) {
    const { data: openTasks } = await admin
      .from("crm_tasks")
      .select("id, title, status")
      .eq("organization_id", organizationId)
      .eq("lead_id", existingLead.id)
      .in("status", ["pending", "in_progress"]);

    const sosTaskIds = ((openTasks ?? []) as Array<{ id: string; title?: string | null }>)
      .filter((t) => SOS_TASK_TITLE_RX.test(t.title ?? ""))
      .map((t) => t.id);

    if (sosTaskIds.length > 0) {
      const { error: doneErr } = await admin
        .from("crm_tasks")
        .update({ status: "done", updated_at: new Date().toISOString() })
        .eq("organization_id", organizationId)
        .in("id", sosTaskIds);
      if (!doneErr) {
        sosTasksResolved = sosTaskIds.length;
      } else {
        logger.warn("[newlauncher.inbound] falha ao concluir tarefas SOS pendentes", {
          organizationId,
          leadId: existingLead.id,
          error: doneErr.message,
        });
      }
    }
  }

  const statusReason =
    effectiveSos === true
      ? sosTaskCreated
        ? "Alerta SOS recebido da Launcher/VPN — tarefa urgente aberta para a equipe"
        : "Alerta SOS reforçado pela Launcher/VPN — tarefa urgente já em aberto"
      : effectiveSos === false
        ? sosTasksResolved > 0
          ? `Alerta SOS resolvido no NewLauncher — ${sosTasksResolved} tarefa(s) de SOS concluída(s)`
          : "Alerta SOS resolvido no NewLauncher"
        : effectiveLocked === true
          ? "Dispositivo TV travado na Launcher/VPN"
          : effectiveLocked === false
            ? "Dispositivo TV liberado na Launcher/VPN"
            : "Status de dispositivo atualizado na Launcher/VPN";

  await registrarAtividadeNewLauncher(admin, {
    organizationId,
    leadId: existingLead.id,
    contactId: existingLead.contact_id,
    type: "note",
    sourceModule: "newlauncher",
    sourceId: effectiveDeviceId ?? customerId,
    actor: { type: "webhook_source", id: "newlauncher" },
    reason: statusReason,
    payload: {
      event: event.event,
      locked: effectiveLocked ?? null,
      sos: effectiveSos ?? false,
      devices_count: effectiveDevicesCount ?? null,
      sos_task_created: sosTaskCreated,
      ...(sosTasksResolved > 0 ? { sos_tasks_resolved: sosTasksResolved } : {}),
    },
  });

  await audit({
    action: "newlauncher.sync_inbound",
    organizationId,
    resourceType: "crm_lead",
    resourceId: existingLead.id,
    requestId: requestId ?? null,
    bypassedRls: true,
    metadata: {
      event: event.event,
      locked: effectiveLocked ?? null,
      sos: effectiveSos ?? false,
      sos_task_created: sosTaskCreated,
      ...(sosTasksResolved > 0 ? { sos_tasks_resolved: sosTasksResolved } : {}),
    },
  });

  return {
    ...(customerId ? { customer_id: customerId } : {}),
    crm_lead_id: existingLead.id,
    crm_contact_id: existingLead.contact_id,
    action: "updated",
    sos_task_created: sosTaskCreated,
  };
}

/**
 * Ponto único de entrada de eventos validados vindos do NewLauncher.
 */
export async function processNewLauncherInboundEvent(
  admin: SupabaseClient,
  organizationId: string,
  config: NewLauncherSyncConfigStored,
  eventPayload: NewLauncherWebhookEvent,
  opts: { refDate?: Date; requestId?: string } = {},
): Promise<InboundEventResult> {
  if (eventPayload.event === "sync.ping") {
    const resolved = await resolveTargetPipelineAndStages(admin, organizationId, config);
    return {
      ok: true,
      pong: true,
      organization_id: organizationId,
      pipeline_id: resolved?.pipelineId ?? config.pipeline_id ?? null,
    };
  }

  if (eventPayload.event === "customer.deleted" || eventPayload.event === "customer.unlinked") {
    return handleLauncherUnlinkOrDelete(admin, organizationId, eventPayload, opts.requestId);
  }

  if (eventPayload.event === "device.status_changed") {
    return handleDeviceStatusChanged(admin, organizationId, eventPayload, opts.requestId);
  }

  const pipeline = await resolveTargetPipelineAndStages(admin, organizationId, config);
  if (!pipeline) {
    throw new Error("Nenhum funil ativo encontrado na organização para sincronizar clientes.");
  }

  if (eventPayload.event === "sync.batch") {
    const results: InboundCustomerResult[] = [];
    for (const customer of eventPayload.customers) {
      try {
        const res = await upsertSingleCustomer(
          admin,
          organizationId,
          config,
          pipeline,
          "sync.batch",
          customer,
          opts,
        );
        results.push(res);
      } catch (err) {
        results.push({
          customer_id: customer.id,
          crm_lead_id: null,
          crm_contact_id: null,
          action: "unchanged",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { results };
  }

  return upsertSingleCustomer(
    admin,
    organizationId,
    config,
    pipeline,
    eventPayload.event,
    eventPayload.customer,
    {
      ...opts,
      paymentMethod:
        eventPayload.payment?.method?.trim() ||
        eventPayload.payment?.source?.trim() ||
        "PIX",
    },
  );
}
