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
import { lerConjunto } from "@/lib/operacoes/paginas";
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
        // Um 307/308 também pode repetir o POST sem passar pelo laço de tentativas.
        ...(maxRetries === 0 ? { redirect: "error" as const } : {}),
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

function rejeitado(item: Record<string, unknown>): boolean {
  return (
    ("ok" in item && item.ok !== true) ||
    ("success" in item && item.success !== true) ||
    Boolean(item.error) ||
    stringOrNull(item.action)?.toLowerCase() === "error"
  );
}

function aceiteDoLead(item: Record<string, unknown>) {
  if (rejeitado(item)) return null;
  if (
    "action" in item &&
    item.action !== "created" &&
    item.action !== "updated" &&
    item.action !== "unchanged"
  )
    return null;
  const cliente = stringOrNull(item.customer_id);
  const vinculo = stringOrNull(item.newlauncher_customer_id);
  const customerId = cliente ?? vinculo;
  if (!customerId || (cliente && vinculo && cliente !== vinculo)) return null;
  const normalizedDue = normalizeDateYmd(stringOrNull(item.next_due_date));
  const nextDueDate = /^\d{4}-\d{2}-\d{2}$/.test(normalizedDue) ? normalizedDue : null;
  return { customerId, nextDueDate, syncHash: stringOrNull(item.sync_hash) };
}

// Só a devolução do id esperado comprova que o CRM gravou o aceite do parceiro.
async function registrarAceite(
  admin: SupabaseClient,
  organizationId: string,
  leadId: string,
  update: Record<string, unknown>,
): Promise<boolean> {
  try {
    const { data, error } = await admin
      .from("crm_leads")
      .update(update)
      .eq("organization_id", organizationId)
      .eq("id", leadId)
      .select("id")
      .maybeSingle();
    return !error && data?.id === leadId;
  } catch {
    return false;
  }
}

const ENTREGA_INCERTA =
  "O CRM não conseguiu confirmar a sincronização. Confira o resultado antes de reenviar.";

const FALHA_CONCILIACAO =
  "NewLauncher aceitou, mas o CRM não confirmou a gravação. Confira o vínculo antes de reenviar.";

const inFlightLeadSyncs = new Map<string, Promise<SyncLeadOutboundResult>>();
const inFlightContactSyncs = new Map<string, Promise<void>>();

export interface SyncLeadOutboundResult {
  sent: boolean;
  remote_accepted?: boolean;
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
        : Promise.resolve({ data: null, error: null }),
      admin
        .from("crm_stages")
        .select("id, slug, is_lost")
        .eq("organization_id", params.organizationId)
        .eq("id", lead.stage_id)
        .maybeSingle(),
    ]);

    const contact = (contactRes.data as unknown as ContactRow | null) ?? null;
    const stage = (stageRes.data as unknown as StageRow | null) ?? null;
    if (contactRes.error || (lead.contact_id && !contact) || stageRes.error || !stage) {
      return { sent: false, error: "Não foi possível carregar o contato ou a etapa do lead." };
    }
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

    // O destinatário deduplica atualizações por hash, mas trata cada
    // pagamento ou cancelamento como uma instrução nova. Até um 429 de
    // intermediário pode chegar sem comprovação de recusa pelo parceiro.
    const semRepeticao = params.event === "lead.paid" || params.event === "lead.cancelled";
    const postResult = await postSignedToNewLauncher({
      maxRetries: semRepeticao ? 0 : MAX_RETRIES,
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
      const { status } = postResult;
      const incerto = semRepeticao && (
        status < 400 || status >= 500 || status === 408 || status === 425 || status === 429
      );
      const error = incerto ? ENTREGA_INCERTA : postResult.error ?? `HTTP ${status}`;
      logger.warn("[newlauncher.outbound] falha ao sincronizar lead para NewLauncher", {
        organizationId: params.organizationId,
        leadId: params.leadId,
        event: params.event,
        status: postResult.status,
        error,
      });
      await updateNewLauncherSyncTelemetry(admin, params.organizationId, {
        last_sync_status: "error",
        last_sync_error: error,
        last_sync_direction: "outbound",
      });
      return { sent: false, status, error, ...(incerto ? { reason: "delivery_uncertain" } : {}) };
    }

    const envelope = asObject(postResult.body);
    const item = "data" in envelope ? asObject(envelope.data) : envelope;
    const aceite = aceiteDoLead(item);
    if (
      rejeitado(envelope) ||
      !aceite ||
      (item.event != null && item.event !== params.event) ||
      ("crm_lead_id" in item && item.crm_lead_id !== lead.id) ||
      // Compatibilidade com recibos antigos sem crm_lead_id: o vínculo
      // conhecido é a única referência segura nesse formato.
      (semRepeticao && !("crm_lead_id" in item) && aceite.customerId !== leadPayload.newlauncher_customer_id)
    ) {
      const error = semRepeticao ? ENTREGA_INCERTA : "O NewLauncher não confirmou o lead enviado.";
      await updateNewLauncherSyncTelemetry(admin, params.organizationId, {
        last_sync_status: "error",
        last_sync_error: error,
        last_sync_direction: "outbound",
      });
      return {
        sent: false,
        status: postResult.status,
        error,
        ...(semRepeticao ? { reason: "delivery_uncertain" } : {}),
      };
    }

    const {
      customerId: returnedCustomerId,
      nextDueDate: returnedNextDueDate,
      syncHash: returnedSyncHash,
    } = aceite;
    const shouldUpdateDueDate = params.event === "lead.paid" && Boolean(returnedNextDueDate);

    const nextCf: Record<string, unknown> = {
      ...currentCf,
      newlauncher_sync_hash: returnedSyncHash ?? leadPayload.sync_hash,
      ...(shouldUpdateDueDate ? { data_vencimento: returnedNextDueDate } : {}),
      newlauncher_customer_id: returnedCustomerId,
      newlauncher_launcher_ativo: true,
    };

    const leadUpdate: Record<string, unknown> = {
      custom_fields: nextCf as Json,
      ...(shouldUpdateDueDate ? { expected_close_date: returnedNextDueDate } : {}),
    };

    // Grava via admin direto sem acionar updateLeadHandler (sem loop).
    if (!(await registrarAceite(admin, params.organizationId, lead.id, leadUpdate))) {
      await updateNewLauncherSyncTelemetry(admin, params.organizationId, {
        last_sync_status: "error",
        last_sync_error: FALHA_CONCILIACAO,
        last_sync_direction: "outbound",
      });
      return {
        sent: false,
        remote_accepted: true,
        status: postResult.status,
        customer_id: returnedCustomerId,
        reason: "local_write_failed",
        error: FALHA_CONCILIACAO,
      };
    }

    await updateNewLauncherSyncTelemetry(admin, params.organizationId, {
      last_sync_status: "ok",
      last_sync_error: null,
      last_sync_direction: "outbound",
    });

    return {
      sent: true,
      status: postResult.status,
      customer_id: returnedCustomerId,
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

  // O parceiro permite o ping mesmo com a entrada do CRM desligada.
  const envelope = asObject(res.body);
  const ping = "data" in envelope ? asObject(envelope.data) : envelope;
  let error: string | undefined;
  if (!res.ok) {
    error = res.error ?? `HTTP ${res.status}`;
  } else if (
    rejeitado(envelope) ||
    rejeitado(ping) ||
    ping.pong !== true ||
    ping.event !== "sync.ping" ||
    stringOrNull(ping.tenant_slug)?.toLowerCase() !== config.tenant_slug.toLowerCase() ||
    typeof ping.enabled !== "boolean" ||
    typeof ping.sync_inbound !== "boolean"
  ) {
    error = "O NewLauncher não confirmou a conexão com o revendedor configurado.";
  } else if (!ping.enabled || !ping.sync_inbound) {
    error =
      "Conexão confirmada. Ative a integração e a entrada de dados do CRM no NewLauncher para sincronizar.";
  }
  await updateNewLauncherSyncTelemetry(admin, organizationId, {
    last_sync_status: error ? "error" : "ok",
    last_sync_error: error ?? null,
    last_sync_direction: "outbound",
  });

  return {
    ok: !error,
    status: res.status,
    latency_ms: res.latencyMs,
    remote: res.body,
    ...(error ? { error } : {}),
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
  /** Subconjunto de failed aceito pelo parceiro, ainda sem recibo de gravação local. */
  reconciliation_failed?: number;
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
  const semSelecao = (message: string): PushPipelineLeadsResult => ({
    ok: false,
    mode,
    pipeline_id: pipelineId,
    total_in_pipeline: 0,
    selected: 0,
    synced: 0,
    failed: 0,
    batches: 0,
    errors: [message],
  });
  if (!pipelineId) {
    const { data: pipe, error } = await admin
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("slug", "assinaturas-topflix")
      .eq("is_archived", false)
      .maybeSingle();
    if (error)
      return semSelecao("Falha ao consultar o funil de assinaturas. Nenhum envio foi feito.");
    pipelineId = (pipe as { id?: string } | null)?.id ?? null;
  }
  if (!pipelineId) {
    const { data: defaultPipe, error } = await admin
      .from("crm_pipelines")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("is_default", true)
      .eq("is_archived", false)
      .limit(1)
      .maybeSingle();
    if (error) return semSelecao("Falha ao consultar o funil padrão. Nenhum envio foi feito.");
    pipelineId = (defaultPipe as { id?: string } | null)?.id ?? null;
  }

  if (!pipelineId) {
    return semSelecao("Nenhum funil ativo encontrado para sincronizar.");
  }

  // Ler a seleção completa antes do primeiro envio, mesmo quando o servidor limita uma página.
  const { data: leadsData, error: leadsErr } = await lerConjunto((inicio, fim) =>
    admin
      .from("crm_leads")
      .select(
        "id, organization_id, pipeline_id, stage_id, contact_id, title, description, value_cents, recurring_value_cents, expected_close_date, external_id, status, tags, custom_fields",
        { count: "exact" },
      )
      .eq("organization_id", organizationId)
      .eq("pipeline_id", pipelineId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(inicio, fim),
  );

  if (leadsErr) return semSelecao(leadsErr.message);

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

  const contactIds = [
    ...new Set(selectedLeads.map((l) => l.contact_id).filter(Boolean) as string[]),
  ];
  const stagesRes = await lerConjunto((inicio, fim) =>
    admin
      .from("crm_stages")
      .select("id, slug, is_lost", { count: "exact" })
      .eq("organization_id", organizationId)
      .eq("pipeline_id", pipelineId)
      .order("id")
      .range(inicio, fim),
  );
  // O filtro por IDs também tem limite de tamanho na URL do PostgREST.
  const contactsMap = new Map<string, ContactRow>();
  for (let i = 0; i < contactIds.length; i += BATCH_CHUNK_SIZE) {
    const ids = contactIds.slice(i, i + BATCH_CHUNK_SIZE);
    const contacts = await lerConjunto((inicio, fim) =>
      admin
        .from("contacts")
        .select("id, name, phone_number, email", { count: "exact" })
        .eq("organization_id", organizationId)
        .in("id", ids)
        .order("id")
        .range(inicio, fim),
    );
    if (contacts.error) break;
    for (const c of contacts.data as unknown as ContactRow[]) contactsMap.set(c.id, c);
  }
  const stagesMap = new Map<string, StageRow>(
    ((stagesRes.data ?? []) as unknown as StageRow[]).map((s) => [s.id, s]),
  );

  if (
    stagesRes.error ||
    selectedLeads.some(
      (lead) =>
        !stagesMap.has(lead.stage_id) || (lead.contact_id && !contactsMap.has(lead.contact_id)),
    )
  ) {
    return {
      ok: false,
      mode,
      pipeline_id: pipelineId,
      total_in_pipeline: allLeads.length,
      selected: selectedLeads.length,
      synced: 0,
      failed: selectedLeads.length,
      batches: 0,
      errors: ["Não foi possível carregar todos os contatos e etapas. Nenhum lote foi enviado."],
    };
  }

  let synced = 0;
  let reconciliationFailed = 0;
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
      errors.push(`Lote ${batches}: ${postRes.error ?? `HTTP ${postRes.status}`}`);
      continue;
    }

    const envelope = asObject(postRes.body);
    const data = "data" in envelope ? asObject(envelope.data) : envelope;
    // O contrato de sync.batch sempre informa results. Um 2xx sem recibos não identifica aceites.
    if (
      rejeitado(envelope) ||
      rejeitado(data) ||
      (data.event != null && data.event !== "sync.batch") ||
      !Array.isArray(data.results)
    ) {
      errors.push(`Lote ${batches}: resposta inválida ou sem confirmações individuais.`);
      continue;
    }

    // Indexar primeiro para que um resultado duplicado, mesmo contraditório, não cause gravação.
    const enviados = new Set(chunk.map((lead) => lead.id));
    const porId = new Map<string, Record<string, unknown> | null>();
    let semId = 0;
    let alheios = 0;
    for (const raw of data.results) {
      const item = asObject(raw);
      const id = stringOrNull(item.crm_lead_id);
      if (!id) semId += 1;
      else if (!enviados.has(id)) alheios += 1;
      else porId.set(id, porId.has(id) ? null : item);
    }
    if (semId || alheios) {
      errors.push(`Lote ${batches}: ${semId} resultado(s) sem ID e ${alheios} fora do lote.`);
    }

    let aceitos = 0;
    const acoes = { created: 0, updated: 0, unchanged: 0 };
    for (const [indice, lead] of chunk.entries()) {
      const item = porId.get(lead.id);
      const aceite = item && aceiteDoLead(item);
      if (!item || !aceite) {
        const motivo =
          item === null
            ? "resultado duplicado"
            : !item
              ? "sem confirmação"
              : (stringOrNull(item.error) ?? "aceite não confirmado");
        errors.push(`Lead ${lead.id}: ${motivo}.`);
        continue;
      }
      aceitos += 1;
      if (item.action === "created" || item.action === "updated" || item.action === "unchanged") {
        acoes[item.action] += 1;
      }
      const { customerId, syncHash } = aceite;
      const nextCf = {
        ...asObject(lead.custom_fields),
        newlauncher_sync_hash: syncHash ?? payloads[indice]!.sync_hash,
        newlauncher_customer_id: customerId,
        newlauncher_launcher_ativo: true,
      };
      if (
        await registrarAceite(admin, organizationId, lead.id, { custom_fields: nextCf as Json })
      ) {
        synced += 1;
      } else {
        reconciliationFailed += 1;
        errors.push(`Lead ${lead.id}: ${FALHA_CONCILIACAO}`);
      }
    }

    // Os totais remotos devem bater com os recibos, sem criar falhas extras por pessoa.
    const esperado = {
      total: chunk.length,
      failed: chunk.length - aceitos,
      synced: aceitos,
      ...acoes,
    };
    for (const [campo, valor] of Object.entries(esperado)) {
      if (campo in data && data[campo] !== valor) {
        errors.push(`Lote ${batches}: divergência no total ${campo}. Esperado ${valor}.`);
      }
    }
  }

  const failed = selectedLeads.length - synced;
  const ok = failed === 0 && errors.length === 0;
  await updateNewLauncherSyncTelemetry(admin, organizationId, {
    last_sync_status: ok ? "ok" : "error",
    last_sync_error: errors.length > 0 ? errors.slice(0, 3).join("; ") : null,
    last_sync_direction: "outbound",
  });

  return {
    ok,
    mode,
    pipeline_id: pipelineId,
    total_in_pipeline: allLeads.length,
    selected: selectedLeads.length,
    synced,
    failed,
    reconciliation_failed: reconciliationFailed,
    batches,
    errors,
  };
}
