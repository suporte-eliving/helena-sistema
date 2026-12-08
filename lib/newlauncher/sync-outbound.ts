/**
 * Sincronização de saída (CRM → NewLauncher).
 *
 * Regras críticas:
 *  - Early return silencioso se a integração estiver desligada ou fora do funil configurado.
 *  - Fail-closed se o segredo compartilhado não puder ser decifrado.
 *  - Proteção SSRF em produção via `assertSafeOutboundUrl`; permite loopback fora de produção.
 *  - Trava anti-loop: se `event === "lead.updated"` e `computeSyncHash` bater com
 *    `crm_leads.custom_fields.newlauncher_sync_hash`, não dispara envio redundante.
 *  - `lock_tv_on_cancel` nasce `false` por padrão: a Launcher é serviço auxiliar.
 *  - `pushAllPipelineLeadsToNewLauncher` oferece filtro `only_linked` vs `all`.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { normalizePhoneBR } from "@/lib/channels/phone-variants";
import type { Json } from "@/lib/database.types";
import { logger } from "@/lib/logger";
import {
  getNewLauncherConfig,
  updateNewLauncherSyncTelemetry,
  type NewLauncherSyncConfigStored,
} from "@/lib/newlauncher/config";
import { decryptNewLauncherSecret } from "@/lib/newlauncher/crypto";
import {
  computeSyncHash,
  normalizeDateYmd,
  signSyncPayload,
  SYNC_HEADER_DELIVERY,
  SYNC_HEADER_ORIGIN,
  SYNC_HEADER_SIGNATURE,
  SYNC_HEADER_TIMESTAMP,
  type CrmLeadSyncPayload,
  type NewLauncherCustomerStatus,
  type NewLauncherOutboundEvent,
} from "@/lib/newlauncher/protocol";
import { createAdminClient } from "@/lib/supabase/admin";

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_RETRIES = 2; // 3 tentativas totais
const BATCH_CHUNK_SIZE = 50;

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
  expected_close_date: string | null;
  external_id: string | null;
  status: string;
  tags: string[] | null;
  custom_fields: Record<string, unknown> | null;
}

interface ContactRow {
  id: string;
  name: string | null;
  phone_number: string | null;
  email: string | null;
}

interface StageRow {
  id: string;
  slug: string;
  is_lost: boolean;
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return { ...(value as Record<string, unknown>) };
  }
  return {};
}

function stringOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  return clean.length > 0 ? clean : null;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).replace(",", "."));
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

function extractBillingDueDay(dueYmd: string | null): number | null {
  if (!dueYmd) return null;
  const match = /^\d{4}-\d{2}-(\d{2})$/.exec(dueYmd);
  if (!match?.[1]) return null;
  const day = Number(match[1]);
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
}

/** Valida URL de destino (anti-SSRF em produção; aceita loopback fora de produção). */
export function validateNewLauncherOutboundUrl(url: string): void {
  if (process.env.NODE_ENV === "production") {
    assertSafeOutboundUrl(url);
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("unsafe_url:invalid");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("unsafe_url:scheme");
  }
}

export function buildNewLauncherSyncEndpoint(baseUrl: string, tenantSlug: string): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const cleanSlug = encodeURIComponent(tenantSlug.trim());
  return `${cleanBase}/api/v1/integrations/crm/sync/${cleanSlug}`;
}

function resolveCustomerStatus(
  lead: LeadRow,
  stage: StageRow | null,
  event: NewLauncherOutboundEvent | "sync.batch",
): NewLauncherCustomerStatus {
  if (event === "lead.cancelled") return "SUSPENDED";
  if (lead.status === "lost" || stage?.is_lost || stage?.slug === "cancelado") {
    return "SUSPENDED";
  }
  return "ACTIVE";
}

function buildLeadSyncPayload(
  lead: LeadRow,
  contact: ContactRow | null,
  stage: StageRow | null,
  config: NewLauncherSyncConfigStored,
  event: NewLauncherOutboundEvent | "sync.batch",
): CrmLeadSyncPayload {
  const cf = asObject(lead.custom_fields);
  const titleClean = lead.title?.replace(/\s*·\s*[a-z0-9_-]+$/i, "").trim() ?? "";
  const name =
    stringOrNull(cf.titular_casa_1) ??
    contact?.name?.trim() ??
    (titleClean || "Cliente");
  const phone =
    normalizePhoneBR(contact?.phone_number ?? null) ?? (contact?.phone_number?.trim() || null);
  const email = contact?.email?.trim().toLowerCase() || null;
  const status = resolveCustomerStatus(lead, stage, event);
  const tvUsername = stringOrNull(cf.conta_login);
  const tvPassword =
    typeof cf.conta_senha === "string" && cf.conta_senha.length > 0 ? cf.conta_senha : null;

  const cents = lead.recurring_value_cents ?? lead.value_cents;
  const monthlyPrice =
    cents != null
      ? Number((cents / 100).toFixed(2))
      : numberOrNull(cf.valor_por_casa);

  const dueYmd =
    normalizeDateYmd(stringOrNull(cf.data_vencimento) ?? lead.expected_close_date) || null;
  const billingDueDay = extractBillingDueDay(dueYmd);
  const notes = stringOrNull(cf.observacoes_cobranca) ?? stringOrNull(lead.description);

  const syncHash = computeSyncHash({
    name,
    phone,
    email,
    status,
    tv_username: tvUsername,
    tv_password: tvPassword,
    monthly_price_brl: monthlyPrice,
    next_due_date: dueYmd,
    notes,
  });

  const existingCustomerId =
    stringOrNull(cf.newlauncher_customer_id) ??
    (lead.external_id?.startsWith("newlauncher:customer:")
      ? lead.external_id.slice("newlauncher:customer:".length)
      : null);

  const shouldLockTv = event === "lead.cancelled" ? Boolean(config.lock_tv_on_cancel) : false;

  return {
    crm_lead_id: lead.id,
    crm_contact_id: lead.contact_id,
    newlauncher_customer_id: existingCustomerId,
    name,
    phone,
    email,
    status,
    tv_username: tvUsername,
    tv_password: tvPassword,
    monthly_price_brl: monthlyPrice,
    next_due_date: dueYmd,
    ...(billingDueDay !== null ? { billing_due_day: billingDueDay } : {}),
    notes,
    stage_slug: stage?.slug ?? null,
    tags: Array.isArray(lead.tags) ? lead.tags : [],
    sync_hash: syncHash,
    lock_devices: shouldLockTv,
    options: {
      lock_tv_on_cancel: shouldLockTv,
    },
  };
}

function isLeadLinkedToLauncher(lead: LeadRow): boolean {
  const cf = asObject(lead.custom_fields);
  if (stringOrNull(cf.newlauncher_customer_id)) return true;
  if (cf.newlauncher_launcher_ativo === true) return true;
  if (lead.external_id?.startsWith("newlauncher:customer:")) return true;
  if (Array.isArray(lead.tags) && lead.tags.includes("launcher-ativo")) return true;
  return false;
}

interface SignedPostResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  body: unknown;
  error?: string;
}

async function postSignedToNewLauncher(params: {
  url: string;
  secret: string;
  payload: unknown;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
}): Promise<SignedPostResult> {
  const fetchFn = params.fetchImpl ?? fetch;
  const maxRetries = params.maxRetries ?? MAX_RETRIES;
  const rawBody = JSON.stringify(params.payload);

  let lastStatus = 0;
  let lastError = "Erro de rede ao contatar o NewLauncher.";
  let lastBody: unknown = null;
  let lastLatency = 0;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const deliveryId = randomUUID();
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signSyncPayload(params.secret, timestamp, deliveryId, rawBody);
    const started = Date.now();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetchFn(params.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          [SYNC_HEADER_ORIGIN]: "crm",
          [SYNC_HEADER_DELIVERY]: deliveryId,
          [SYNC_HEADER_TIMESTAMP]: String(timestamp),
          [SYNC_HEADER_SIGNATURE]: signature,
        },
        body: rawBody,
        signal: controller.signal,
      });

      lastLatency = Date.now() - started;
      lastStatus = response.status;
      const text = await response.text();
      try {
        lastBody = text ? JSON.parse(text) : null;
      } catch {
        lastBody = text;
      }

      if (response.ok) {
        return { ok: true, status: response.status, latencyMs: lastLatency, body: lastBody };
      }

      lastError = `HTTP ${response.status}`;
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= maxRetries) {
        return {
          ok: false,
          status: response.status,
          latencyMs: lastLatency,
          body: lastBody,
          error: lastError,
        };
      }
    } catch (err) {
      lastLatency = Date.now() - started;
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt >= maxRetries) {
        return {
          ok: false,
          status: lastStatus,
          latencyMs: lastLatency,
          body: null,
          error: lastError,
        };
      }
    } finally {
      clearTimeout(timer);
    }

    // Backoff curto entre retentativas (150ms, 300ms)
    await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
  }

  return {
    ok: false,
    status: lastStatus,
    latencyMs: lastLatency,
    body: lastBody,
    error: lastError,
  };
}

function extractOutboundResponseMeta(body: unknown): {
  customerId: string | null;
  nextDueDate: string | null;
  syncHash: string | null;
} {
  if (!body || typeof body !== "object") {
    return { customerId: null, nextDueDate: null, syncHash: null };
  }
  const obj = body as Record<string, unknown>;
  const dataObj =
    obj.data && typeof obj.data === "object" ? (obj.data as Record<string, unknown>) : null;
  const customerId =
    stringOrNull(dataObj?.customer_id) ??
    stringOrNull(dataObj?.newlauncher_customer_id) ??
    stringOrNull(obj.customer_id) ??
    stringOrNull(obj.newlauncher_customer_id);
  const rawNextDue = stringOrNull(dataObj?.next_due_date) ?? stringOrNull(obj.next_due_date);
  const normalizedDue = normalizeDateYmd(rawNextDue);
  const nextDueDate = /^\d{4}-\d{2}-\d{2}$/.test(normalizedDue) ? normalizedDue : null;
  const syncHash = stringOrNull(dataObj?.sync_hash) ?? stringOrNull(obj.sync_hash);
  return { customerId, nextDueDate, syncHash };
}

const inFlightLeadSyncs = new Map<string, Promise<SyncLeadOutboundResult>>();
const inFlightContactSyncs = new Map<string, Promise<void>>();

export interface SyncLeadOutboundResult {
  sent: boolean;
  skipped?: boolean;
  reason?: string;
  customer_id?: string | null;
  status?: number;
  error?: string;
}

/**
 * Envia um lead específico do CRM para o NewLauncher (fire-and-forget seguro).
 */
export async function syncLeadToNewLauncher(params: {
  organizationId: string;
  leadId: string;
  event: NewLauncherOutboundEvent;
  fetchImpl?: typeof fetch;
  admin?: SupabaseClient;
}): Promise<SyncLeadOutboundResult> {
  if (!params.admin && !params.fetchImpl) {
    const inFlightKey = `${params.organizationId}:${params.leadId}:${params.event}`;
    const existing = inFlightLeadSyncs.get(inFlightKey);
    if (existing) return existing;
    const run = runSyncLeadToNewLauncher(params).finally(() => {
      inFlightLeadSyncs.delete(inFlightKey);
    });
    inFlightLeadSyncs.set(inFlightKey, run);
    return run;
  }
  return runSyncLeadToNewLauncher(params);
}

async function runSyncLeadToNewLauncher(params: {
  organizationId: string;
  leadId: string;
  event: NewLauncherOutboundEvent;
  fetchImpl?: typeof fetch;
  admin?: SupabaseClient;
}): Promise<SyncLeadOutboundResult> {
  try {
    const admin = params.admin ?? createAdminClient();
    if (!admin || typeof admin.from !== "function") {
      return { sent: false, skipped: true, reason: "disabled" };
    }
    const config = await getNewLauncherConfig(admin, params.organizationId);
    if (!config || !config.enabled || !config.sync_outbound || !config.base_url || !config.tenant_slug) {
      return { sent: false, skipped: true, reason: "disabled" };
    }

    const { data: leadData, error: leadErr } = await admin
      .from("crm_leads")
      .select(
        "id, organization_id, pipeline_id, stage_id, contact_id, title, description, value_cents, recurring_value_cents, expected_close_date, external_id, status, tags, custom_fields",
      )
      .eq("organization_id", params.organizationId)
      .eq("id", params.leadId)
      .maybeSingle();

    if (leadErr || !leadData) {
      return { sent: false, skipped: true, reason: "lead_not_found" };
    }

    const lead = leadData as unknown as LeadRow;
    if (config.pipeline_id && lead.pipeline_id !== config.pipeline_id) {
      return { sent: false, skipped: true, reason: "different_pipeline" };
    }

    const [contactRes, stageRes] = await Promise.all([
      lead.contact_id
        ? admin
            .from("contacts")
            .select("id, name, phone_number, email")
            .eq("organization_id", params.organizationId)
            .eq("id", lead.contact_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      admin
        .from("crm_stages")
        .select("id, slug, is_lost")
        .eq("organization_id", params.organizationId)
        .eq("id", lead.stage_id)
        .maybeSingle(),
    ]);

    const contact = (contactRes.data as unknown as ContactRow | null) ?? null;
    const stage = (stageRes.data as unknown as StageRow | null) ?? null;
    const leadPayload = buildLeadSyncPayload(lead, contact, stage, config, params.event);
    const currentCf = asObject(lead.custom_fields);

    // Trava anti-loop: não reenvia se o conteúdo sincronizável é idêntico ao último hash.
    if (params.event === "lead.updated" && currentCf.newlauncher_sync_hash === leadPayload.sync_hash) {
      return { sent: false, skipped: true, reason: "hash_unchanged" };
    }

    const secret = await decryptNewLauncherSecret(admin, config.shared_secret_enc);
    if (!secret) {
      logger.warn("[newlauncher.outbound] segredo compartilhado indisponível (fail-closed)", {
        organizationId: params.organizationId,
        leadId: params.leadId,
      });
      await updateNewLauncherSyncTelemetry(admin, params.organizationId, {
        last_sync_status: "error",
        last_sync_error: "Segredo compartilhado ausente ou ilegível.",
        last_sync_direction: "outbound",
      });
      return { sent: false, error: "missing_secret" };
    }

    const targetUrl = buildNewLauncherSyncEndpoint(config.base_url, config.tenant_slug);
    validateNewLauncherOutboundUrl(targetUrl);

    const postResult = await postSignedToNewLauncher({
      url: targetUrl,
      secret,
      payload: {
        event: params.event,
        lead: leadPayload,
        options: leadPayload.options,
      },
      fetchImpl: params.fetchImpl,
    });

    if (!postResult.ok) {
      logger.warn("[newlauncher.outbound] falha ao sincronizar lead para NewLauncher", {
        organizationId: params.organizationId,
        leadId: params.leadId,
        event: params.event,
        status: postResult.status,
        error: postResult.error,
      });
      await updateNewLauncherSyncTelemetry(admin, params.organizationId, {
        last_sync_status: "error",
        last_sync_error: postResult.error ?? `HTTP ${postResult.status}`,
        last_sync_direction: "outbound",
      });
      return { sent: false, status: postResult.status, error: postResult.error };
    }

    const {
      customerId: returnedCustomerId,
      nextDueDate: returnedNextDueDate,
      syncHash: returnedSyncHash,
    } = extractOutboundResponseMeta(postResult.body);
    const shouldUpdateDueDate = params.event === "lead.paid" && Boolean(returnedNextDueDate);

    const nextCf: Record<string, unknown> = {
      ...currentCf,
      newlauncher_sync_hash: returnedSyncHash ?? leadPayload.sync_hash,
      ...(shouldUpdateDueDate ? { data_vencimento: returnedNextDueDate } : {}),
      ...(returnedCustomerId
        ? {
            newlauncher_customer_id: returnedCustomerId,
            newlauncher_launcher_ativo: true,
          }
        : {}),
    };

    const leadUpdate: Record<string, unknown> = {
      custom_fields: nextCf as Json,
      ...(shouldUpdateDueDate ? { expected_close_date: returnedNextDueDate } : {}),
    };

    // Grava via admin direto sem acionar updateLeadHandler (sem loop).
    await admin
      .from("crm_leads")
      .update(leadUpdate)
      .eq("organization_id", params.organizationId)
      .eq("id", lead.id);

    await updateNewLauncherSyncTelemetry(admin, params.organizationId, {
      last_sync_status: "ok",
      last_sync_error: null,
      last_sync_direction: "outbound",
    });

    return {
      sent: true,
      status: postResult.status,
      customer_id: returnedCustomerId ?? leadPayload.newlauncher_customer_id,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn("[newlauncher.outbound] exceção no sync de saída", {
      organizationId: params.organizationId,
      leadId: params.leadId,
      error: msg,
    });
    return { sent: false, error: msg };
  }
}

/**
 * Propaga edição de contato (nome/telefone/e-mail) para os leads ativos (`open` e `won`) no funil configurado.
 */
export async function syncContactLeadsToNewLauncher(
  organizationId: string,
  contactId: string,
  opts: { fetchImpl?: typeof fetch; admin?: SupabaseClient } = {},
): Promise<void> {
  if (!opts.admin && !opts.fetchImpl) {
    const inFlightKey = `${organizationId}:${contactId}`;
    const existing = inFlightContactSyncs.get(inFlightKey);
    if (existing) return existing;
    const run = runSyncContactLeadsToNewLauncher(organizationId, contactId, opts).finally(() => {
      inFlightContactSyncs.delete(inFlightKey);
    });
    inFlightContactSyncs.set(inFlightKey, run);
    return run;
  }
  return runSyncContactLeadsToNewLauncher(organizationId, contactId, opts);
}

async function runSyncContactLeadsToNewLauncher(
  organizationId: string,
  contactId: string,
  opts: { fetchImpl?: typeof fetch; admin?: SupabaseClient } = {},
): Promise<void> {
  try {
    const admin = opts.admin ?? createAdminClient();
    if (!admin || typeof admin.from !== "function") return;
    const config = await getNewLauncherConfig(admin, organizationId);
    if (!config || !config.enabled || !config.sync_outbound || !config.base_url || !config.tenant_slug) {
      return;
    }

    let query = admin
      .from("crm_leads")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("contact_id", contactId)
      .in("status", ["open", "won"]);

    if (config.pipeline_id) {
      query = query.eq("pipeline_id", config.pipeline_id);
    }

    const { data: leads, error } = await query;
    if (error || !leads || leads.length === 0) return;

    for (const row of leads as Array<{ id: string }>) {
      await syncLeadToNewLauncher({
        organizationId,
        leadId: row.id,
        event: "lead.updated",
        fetchImpl: opts.fetchImpl,
        admin,
      });
    }
  } catch (err) {
    logger.warn("[newlauncher.outbound] falha ao sincronizar leads do contato", {
      organizationId,
      contactId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface TestNewLauncherConnectionResult {
  ok: boolean;
  status: number;
  latency_ms: number;
  remote: unknown;
  error?: string;
}

/**
 * Envia um `sync.ping` assinado ao NewLauncher para validar URL, slug e segredo HMAC.
 */
export async function testNewLauncherConnection(
  organizationId: string,
  opts: { fetchImpl?: typeof fetch; admin?: SupabaseClient } = {},
): Promise<TestNewLauncherConnectionResult> {
  const admin = opts.admin ?? createAdminClient();
  const config = await getNewLauncherConfig(admin, organizationId);
  if (!config || !config.base_url || !config.tenant_slug) {
    return {
      ok: false,
      status: 0,
      latency_ms: 0,
      remote: null,
      error: "Configure a URL base e o slug do tenant do NewLauncher antes de testar.",
    };
  }

  const secret = await decryptNewLauncherSecret(admin, config.shared_secret_enc);
  if (!secret) {
    return {
      ok: false,
      status: 0,
      latency_ms: 0,
      remote: null,
      error: "Configure e salve o segredo compartilhado HMAC antes de testar.",
    };
  }

  const targetUrl = buildNewLauncherSyncEndpoint(config.base_url, config.tenant_slug);
  try {
    validateNewLauncherOutboundUrl(targetUrl);
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latency_ms: 0,
      remote: null,
      error: err instanceof Error ? err.message : "URL de destino não permitida.",
    };
  }

  const res = await postSignedToNewLauncher({
    url: targetUrl,
    secret,
    payload: {
      event: "sync.ping",
      timestamp: new Date().toISOString(),
    },
    fetchImpl: opts.fetchImpl,
    maxRetries: 0,
  });

  await updateNewLauncherSyncTelemetry(admin, organizationId, {
    last_sync_status: res.ok ? "ok" : "error",
    last_sync_error: res.ok ? null : (res.error ?? `HTTP ${res.status}`),
    last_sync_direction: "outbound",
  });

  return {
    ok: res.ok,
    status: res.status,
    latency_ms: res.latencyMs,
    remote: res.body,
    ...(res.error ? { error: res.error } : {}),
  };
}

export type BatchPushMode = "only_linked" | "all";

export interface PushPipelineLeadsResult {
  ok: boolean;
  mode: BatchPushMode;
  pipeline_id: string | null;
  total_in_pipeline: number;
  selected: number;
  synced: number;
  failed: number;
  batches: number;
  errors: string[];
}

/**
 * Empurra leads do funil configurado em lotes de 50 (`event: "sync.batch"`)
 * para o NewLauncher e persiste os `newlauncher_customer_id` retornados.
 *
 * - `mode: "only_linked"` (padrão): envia somente clientes já vinculados à Launcher/VPN.
 * - `mode: "all"`: envia todos os clientes de TV do funil selecionado.
 */
export async function pushAllPipelineLeadsToNewLauncher(
  organizationId: string,
  opts: { mode?: BatchPushMode; fetchImpl?: typeof fetch; admin?: SupabaseClient } = {},
): Promise<PushPipelineLeadsResult> {
  const mode: BatchPushMode = opts.mode ?? "only_linked";
  const admin = opts.admin ?? createAdminClient();
  const config = await getNewLauncherConfig(admin, organizationId);

  if (!config || !config.base_url || !config.tenant_slug) {
    return {
      ok: false,
      mode,
      pipeline_id: config?.pipeline_id ?? null,
      total_in_pipeline: 0,
      selected: 0,
      synced: 0,
      failed: 0,
      batches: 0,
      errors: ["Configure URL base e slug do tenant antes de sincronizar."],
    };
  }

  const secret = await decryptNewLauncherSecret(admin, config.shared_secret_enc);
  if (!secret) {
    return {
      ok: false,
      mode,
      pipeline_id: config.pipeline_id,
      total_in_pipeline: 0,
      selected: 0,
      synced: 0,
      failed: 0,
      batches: 0,
      errors: ["Segredo compartilhado HMAC não configurado."],
    };
  }

  const targetUrl = buildNewLauncherSyncEndpoint(config.base_url, config.tenant_slug);
  validateNewLauncherOutboundUrl(targetUrl);

  let pipelineId = config.pipeline_id;
  if (!pipelineId) {
    const { data: pipe } = await admin
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("slug", "assinaturas-topflix")
      .eq("is_archived", false)
      .maybeSingle();
    pipelineId = (pipe as { id?: string } | null)?.id ?? null;
  }
  if (!pipelineId) {
    const { data: defaultPipe } = await admin
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("is_default", true)
      .eq("is_archived", false)
      .limit(1)
      .maybeSingle();
    pipelineId = (defaultPipe as { id?: string } | null)?.id ?? null;
  }

  if (!pipelineId) {
    return {
      ok: false,
      mode,
      pipeline_id: null,
      total_in_pipeline: 0,
      selected: 0,
      synced: 0,
      failed: 0,
      batches: 0,
      errors: ["Nenhum funil ativo encontrado para sincronizar."],
    };
  }

  const { data: leadsData, error: leadsErr } = await admin
    .from("crm_leads")
    .select(
      "id, organization_id, pipeline_id, stage_id, contact_id, title, description, value_cents, recurring_value_cents, expected_close_date, external_id, status, tags, custom_fields",
    )
    .eq("organization_id", organizationId)
    .eq("pipeline_id", pipelineId)
    .order("created_at", { ascending: true });

  if (leadsErr) {
    return {
      ok: false,
      mode,
      pipeline_id: pipelineId,
      total_in_pipeline: 0,
      selected: 0,
      synced: 0,
      failed: 0,
      batches: 0,
      errors: [leadsErr.message],
    };
  }

  const allLeads = (leadsData ?? []) as unknown as LeadRow[];
  const selectedLeads =
    mode === "only_linked" ? allLeads.filter((l) => isLeadLinkedToLauncher(l)) : allLeads;

  if (selectedLeads.length === 0) {
    return {
      ok: true,
      mode,
      pipeline_id: pipelineId,
      total_in_pipeline: allLeads.length,
      selected: 0,
      synced: 0,
      failed: 0,
      batches: 0,
      errors: [],
    };
  }

  const contactIds = [...new Set(selectedLeads.map((l) => l.contact_id).filter(Boolean) as string[])];
  const [contactsRes, stagesRes] = await Promise.all([
    contactIds.length > 0
      ? admin
          .from("contacts")
          .select("id, name, phone_number, email")
          .eq("organization_id", organizationId)
          .in("id", contactIds)
      : Promise.resolve({ data: [] }),
    admin
      .from("crm_stages")
      .select("id, slug, is_lost")
      .eq("organization_id", organizationId)
      .eq("pipeline_id", pipelineId),
  ]);

  const contactsMap = new Map<string, ContactRow>(
    ((contactsRes.data ?? []) as unknown as ContactRow[]).map((c) => [c.id, c]),
  );
  const stagesMap = new Map<string, StageRow>(
    ((stagesRes.data ?? []) as unknown as StageRow[]).map((s) => [s.id, s]),
  );

  let synced = 0;
  let failed = 0;
  let batches = 0;
  const errors: string[] = [];

  for (let i = 0; i < selectedLeads.length; i += BATCH_CHUNK_SIZE) {
    const chunk = selectedLeads.slice(i, i + BATCH_CHUNK_SIZE);
    batches += 1;

    const payloads = chunk.map((lead) =>
      buildLeadSyncPayload(
        lead,
        lead.contact_id ? (contactsMap.get(lead.contact_id) ?? null) : null,
        stagesMap.get(lead.stage_id) ?? null,
        config,
        "sync.batch",
      ),
    );

    const postRes = await postSignedToNewLauncher({
      url: targetUrl,
      secret,
      payload: {
        event: "sync.batch",
        leads: payloads,
        options: { lock_tv_on_cancel: false },
      },
      fetchImpl: opts.fetchImpl,
    });

    if (!postRes.ok) {
      failed += chunk.length;
      errors.push(`Lote ${batches}: ${postRes.error ?? `HTTP ${postRes.status}`}`);
      continue;
    }

    const responseObj =
      postRes.body && typeof postRes.body === "object"
        ? (postRes.body as Record<string, unknown>)
        : null;
    const dataObj =
      responseObj?.data && typeof responseObj.data === "object"
        ? (responseObj.data as Record<string, unknown>)
        : responseObj;
    const resultsList = Array.isArray(dataObj?.results)
      ? (dataObj.results as Array<Record<string, unknown>>)
      : null;
    const reportedFailed =
      typeof dataObj?.failed === "number" && Number.isFinite(dataObj.failed) && dataObj.failed > 0
        ? Math.floor(dataObj.failed)
        : 0;

    if (resultsList) {
      const byLeadId = new Map<string, LeadRow>(chunk.map((l) => [l.id, l]));
      const hashByLeadId = new Map<string, string>(payloads.map((p) => [p.crm_lead_id, p.sync_hash]));
      let batchFailedFromItems = 0;

      for (const item of resultsList) {
        const crmLeadId = stringOrNull(item.crm_lead_id);
        const customerId =
          stringOrNull(item.customer_id) ?? stringOrNull(item.newlauncher_customer_id);
        const itemError = stringOrNull(item.error);
        const itemAction = stringOrNull(item.action);
        const itemFailed =
          Boolean(itemError) ||
          item.ok === false ||
          itemAction?.toLowerCase() === "error";

        if (itemFailed) {
          batchFailedFromItems += 1;
          failed += 1;
          errors.push(
            `Lead ${crmLeadId ?? "?"}: ${itemError ?? "Falha reportada pelo NewLauncher"}`,
          );
          continue;
        }

        synced += 1;
        if (crmLeadId) {
          const lead = byLeadId.get(crmLeadId);
          if (lead) {
            const returnedItemHash = stringOrNull(item.sync_hash);
            const currentCf = asObject(lead.custom_fields);
            const nextCf: Record<string, unknown> = {
              ...currentCf,
              newlauncher_sync_hash:
                returnedItemHash ?? hashByLeadId.get(crmLeadId) ?? currentCf.newlauncher_sync_hash,
              ...(customerId
                ? {
                    newlauncher_customer_id: customerId,
                    newlauncher_launcher_ativo: true,
                  }
                : {}),
            };
            await admin
              .from("crm_leads")
              .update({ custom_fields: nextCf as Json })
              .eq("organization_id", organizationId)
              .eq("id", crmLeadId);
          }
        }
      }

      if (reportedFailed > batchFailedFromItems) {
        const extraFailed = reportedFailed - batchFailedFromItems;
        failed += extraFailed;
        errors.push(
          `Lote ${batches}: ${extraFailed} falha(s) adicional(is) reportada(s) pelo NewLauncher.`,
        );
      }
    } else if (reportedFailed > 0) {
      failed += reportedFailed;
      synced += Math.max(0, chunk.length - reportedFailed);
      errors.push(`Lote ${batches}: ${reportedFailed} lead(s) falharam no NewLauncher.`);
    } else {
      // Resposta 2xx sem array detalhado: grava o hash calculado em cada lead do lote.
      for (const payload of payloads) {
        synced += 1;
        const lead = chunk.find((l) => l.id === payload.crm_lead_id);
        if (lead) {
          const currentCf = asObject(lead.custom_fields);
          await admin
            .from("crm_leads")
            .update({
              custom_fields: {
                ...currentCf,
                newlauncher_sync_hash: payload.sync_hash,
              } as Json,
            })
            .eq("organization_id", organizationId)
            .eq("id", lead.id);
        }
      }
    }
  }

  await updateNewLauncherSyncTelemetry(admin, organizationId, {
    last_sync_status: failed === 0 ? "ok" : "error",
    last_sync_error: errors.length > 0 ? errors.slice(0, 3).join("; ") : null,
    last_sync_direction: "outbound",
  });

  return {
    ok: failed === 0,
    mode,
    pipeline_id: pipelineId,
    total_in_pipeline: allLeads.length,
    selected: selectedLeads.length,
    synced,
    failed,
    batches,
    errors,
  };
}
