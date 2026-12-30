/**
 * Persistência de configuração da integração NewLauncher em
 * `organizations.settings.newlauncher_sync`.
 *
 * Mantém zero mudança de colunas no schema e preserva 100% das demais chaves
 * existentes em `organizations.settings`.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { pilot } from "./commercial/contract";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { ActiveOrg, AuthUser } from "@/lib/auth/types";
import type { Json } from "@/lib/database.types";
import { encryptNewLauncherSecret } from "@/lib/newlauncher/crypto";
import type { NewLauncherConfigPatchInput } from "@/lib/newlauncher/protocol";
import type { createAdminClient } from "@/lib/supabase/admin";

export interface NewLauncherSyncConfigStored {
  enabled: boolean;
  base_url: string | null;
  tenant_slug: string | null;
  pipeline_id: string | null;
  sync_inbound: boolean;
  sync_outbound: boolean;
  auto_move_stage: boolean;
  complete_tasks_on_paid: boolean;
  /** Padrão `false`: a Launcher/VPN é serviço auxiliar e não trava a TV sem escolha explícita. */
  lock_tv_on_cancel: boolean;
  webhook_path_token: string | null;
  shared_secret_enc: string | null;
  shared_secret_last4: string | null;
  last_sync_at: string | null;
  last_sync_status: "ok" | "error" | null;
  last_sync_error: string | null;
  last_sync_direction: "inbound" | "outbound" | null;
  updated_at: string | null;
}

export interface NewLauncherSyncConfigPublic {
  enabled: boolean;
  base_url: string | null;
  tenant_slug: string | null;
  pipeline_id: string | null;
  sync_inbound: boolean;
  sync_outbound: boolean;
  auto_move_stage: boolean;
  complete_tasks_on_paid: boolean;
  lock_tv_on_cancel: boolean;
  webhook_path_token: string | null;
  has_shared_secret: boolean;
  shared_secret_last4: string | null;
  last_sync_at: string | null;
  last_sync_status: "ok" | "error" | null;
  last_sync_error: string | null;
  last_sync_direction: "inbound" | "outbound" | null;
  updated_at: string | null;
}

export interface NewLauncherSyncTelemetry {
  last_sync_at?: string;
  last_sync_status: "ok" | "error";
  last_sync_error: string | null;
  last_sync_direction: "inbound" | "outbound";
}

const DEFAULT_CONFIG: NewLauncherSyncConfigStored = {
  enabled: false,
  base_url: null,
  tenant_slug: null,
  pipeline_id: null,
  sync_inbound: true,
  sync_outbound: true,
  auto_move_stage: true,
  complete_tasks_on_paid: true,
  lock_tv_on_cancel: false,
  webhook_path_token: null,
  shared_secret_enc: null,
  shared_secret_last4: null,
  last_sync_at: null,
  last_sync_status: null,
  last_sync_error: null,
  last_sync_direction: null,
  updated_at: null,
};

function asPlainObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function parseStoredNewLauncherConfig(rawSettings: unknown): NewLauncherSyncConfigStored {
  const settingsObj = asPlainObject(rawSettings);
  const raw = asPlainObject(settingsObj.newlauncher_sync);
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_CONFIG.enabled,
    base_url:
      typeof raw.base_url === "string" && raw.base_url.trim()
        ? raw.base_url.trim().replace(/\/+$/, "")
        : null,
    tenant_slug:
      typeof raw.tenant_slug === "string" && raw.tenant_slug.trim() ? raw.tenant_slug.trim() : null,
    pipeline_id:
      typeof raw.pipeline_id === "string" && raw.pipeline_id.trim() ? raw.pipeline_id.trim() : null,
    sync_inbound:
      typeof raw.sync_inbound === "boolean" ? raw.sync_inbound : DEFAULT_CONFIG.sync_inbound,
    sync_outbound:
      typeof raw.sync_outbound === "boolean" ? raw.sync_outbound : DEFAULT_CONFIG.sync_outbound,
    auto_move_stage:
      typeof raw.auto_move_stage === "boolean"
        ? raw.auto_move_stage
        : DEFAULT_CONFIG.auto_move_stage,
    complete_tasks_on_paid:
      typeof raw.complete_tasks_on_paid === "boolean"
        ? raw.complete_tasks_on_paid
        : DEFAULT_CONFIG.complete_tasks_on_paid,
    lock_tv_on_cancel:
      typeof raw.lock_tv_on_cancel === "boolean"
        ? raw.lock_tv_on_cancel
        : DEFAULT_CONFIG.lock_tv_on_cancel,
    webhook_path_token:
      typeof raw.webhook_path_token === "string" && raw.webhook_path_token.trim()
        ? raw.webhook_path_token.trim()
        : null,
    shared_secret_enc:
      typeof raw.shared_secret_enc === "string" && raw.shared_secret_enc.trim()
        ? raw.shared_secret_enc.trim()
        : null,
    shared_secret_last4:
      typeof raw.shared_secret_last4 === "string" && raw.shared_secret_last4.trim()
        ? raw.shared_secret_last4.trim()
        : null,
    last_sync_at: typeof raw.last_sync_at === "string" ? raw.last_sync_at : null,
    last_sync_status:
      raw.last_sync_status === "ok" || raw.last_sync_status === "error"
        ? raw.last_sync_status
        : null,
    last_sync_error: typeof raw.last_sync_error === "string" ? raw.last_sync_error : null,
    last_sync_direction:
      raw.last_sync_direction === "inbound" || raw.last_sync_direction === "outbound"
        ? raw.last_sync_direction
        : null,
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : null,
  };
}

function salesPilotActive(organizationId: string): boolean {
  return pilot(process.env.NEWLAUNCHER_SALES_PILOT)?.organization === organizationId;
}

/** A sessão de suporte pode representar um admin, mas não recebe as credenciais da empresa. */
export function canManageNewLauncher(
  org: Pick<ActiveOrg, "orgId" | "role"> | null,
  user: Pick<AuthUser, "support"> | null,
): boolean {
  return Boolean(
    org?.role === "admin" && user && !user.support && !salesPilotActive(org.orgId),
  );
}

/** Falha fechada para novos chamadores. Nunca serializar a cifra nem a chave completa. */
export function toPublicNewLauncherConfig(
  stored: NewLauncherSyncConfigStored,
  isAdmin = false,
): NewLauncherSyncConfigPublic {
  return {
    enabled: stored.enabled,
    base_url: isAdmin ? stored.base_url : null,
    tenant_slug: stored.tenant_slug,
    pipeline_id: stored.pipeline_id,
    sync_inbound: stored.sync_inbound,
    sync_outbound: stored.sync_outbound,
    auto_move_stage: stored.auto_move_stage,
    complete_tasks_on_paid: stored.complete_tasks_on_paid,
    lock_tv_on_cancel: stored.lock_tv_on_cancel,
    webhook_path_token: isAdmin ? stored.webhook_path_token : null,
    has_shared_secret: Boolean(stored.shared_secret_enc),
    shared_secret_last4: isAdmin ? stored.shared_secret_last4 : null,
    last_sync_at: stored.last_sync_at,
    last_sync_status: stored.last_sync_status,
    last_sync_error: isAdmin ? stored.last_sync_error : null,
    last_sync_direction: stored.last_sync_direction,
    updated_at: stored.updated_at,
  };
}

export async function getNewLauncherConfig(
  admin: SupabaseClient,
  organizationId: string,
): Promise<NewLauncherSyncConfigStored | null> {
  const { data, error } = await admin
    .from("organizations")
    .select("settings")
    .eq("id", organizationId)
    .maybeSingle();

  if (error || !data) return null;
  const cfg = parseStoredNewLauncherConfig((data as { settings?: unknown }).settings);
  // Empresa exclusiva do piloto. Nunca exportar leads de venda no canal de TV.
  if (salesPilotActive(organizationId)) {
    // O ping do conector v1 pode testar uma URL mesmo quando enabled=false.
    return { ...DEFAULT_CONFIG, sync_outbound: false, sync_inbound: false, auto_move_stage: false };
  }
  return cfg;
}

export class NewLauncherConfigConflict extends Error {
  constructor() {
    super("A configuração mudou. Recarregue a página e tente novamente.");
  }
}

export interface SaveNewLauncherConfigResult {
  config: NewLauncherSyncConfigStored;
  generated_secret: string | null;
}

/**
 * Salva configuração da integração mesclando dentro de `organizations.settings`
 * sem sobrescrever nenhuma outra chave da organização.
 */
export async function saveNewLauncherConfig(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  patch: NewLauncherConfigPatchInput,
): Promise<SaveNewLauncherConfigResult> {
  if (salesPilotActive(organizationId)) throw new NewLauncherConfigConflict();
  const { data: orgRow, error: selErr } = await admin
    .from("organizations")
    .select("id, settings, updated_at")
    .eq("id", organizationId)
    .maybeSingle();

  if (selErr || !orgRow || orgRow.id !== organizationId || !orgRow.updated_at) {
    throw new Error("Não foi possível ler as configurações desta organização.");
  }

  const currentSettings = asPlainObject((orgRow as { settings?: unknown }).settings);
  const current = parseStoredNewLauncherConfig(currentSettings);

  if (patch.expected_updated_at !== undefined && patch.expected_updated_at !== current.updated_at) {
    throw new NewLauncherConfigConflict();
  }

  let webhookToken = current.webhook_path_token;
  if (!webhookToken || patch.regenerate_token) {
    webhookToken = randomBytes(24).toString("hex");
  }

  let secretEnc = current.shared_secret_enc;
  let secretLast4 = current.shared_secret_last4;
  let generatedSecret: string | null = null;

  let plaintextSecret: string | null = null;
  if (patch.generate_secret) {
    generatedSecret = randomBytes(32).toString("hex");
    plaintextSecret = generatedSecret;
  } else if (typeof patch.shared_secret === "string" && patch.shared_secret.trim()) {
    plaintextSecret = patch.shared_secret.trim();
  }

  if (plaintextSecret) {
    const encrypted = await encryptNewLauncherSecret(admin, plaintextSecret);
    if (!encrypted) {
      throw new Error(
        "Cifra indisponível neste ambiente: não foi possível proteger o segredo compartilhado.",
      );
    }
    secretEnc = encrypted;
    secretLast4 = plaintextSecret.slice(-4);
  }

  const normalizedBaseUrl =
    patch.base_url === undefined
      ? current.base_url
      : patch.base_url === null || patch.base_url.trim() === ""
        ? null
        : patch.base_url.trim().replace(/\/+$/, "");

  const normalizedSlug =
    patch.tenant_slug === undefined
      ? current.tenant_slug
      : patch.tenant_slug === null || patch.tenant_slug.trim() === ""
        ? null
        : patch.tenant_slug.trim();

  const agora = Date.now();
  const versao = new Date(agora).toISOString();
  const nextConfig: NewLauncherSyncConfigStored = {
    enabled: patch.enabled ?? current.enabled,
    base_url: normalizedBaseUrl,
    tenant_slug: normalizedSlug,
    pipeline_id: patch.pipeline_id === undefined ? current.pipeline_id : patch.pipeline_id,
    sync_inbound: patch.sync_inbound ?? current.sync_inbound,
    sync_outbound: patch.sync_outbound ?? current.sync_outbound,
    auto_move_stage: patch.auto_move_stage ?? current.auto_move_stage,
    complete_tasks_on_paid: patch.complete_tasks_on_paid ?? current.complete_tasks_on_paid,
    lock_tv_on_cancel: patch.lock_tv_on_cancel ?? current.lock_tv_on_cancel,
    webhook_path_token: webhookToken,
    shared_secret_enc: secretEnc,
    shared_secret_last4: secretLast4,
    last_sync_at: current.last_sync_at,
    last_sync_status: current.last_sync_status,
    last_sync_error: current.last_sync_error,
    last_sync_direction: current.last_sync_direction,
    updated_at: versao === current.updated_at ? new Date(agora + 1).toISOString() : versao,
  };

  const mergedSettings: Record<string, unknown> = {
    ...currentSettings,
    newlauncher_sync: { ...asPlainObject(currentSettings.newlauncher_sync), ...nextConfig },
  };

  // O gatilho de organizations renova updated_at. Preserve a precisão devolvida pelo banco.
  const { data: salva, error: updErr } = await admin
    .from("organizations")
    .update({ settings: mergedSettings as Json })
    .eq("id", organizationId)
    .eq("updated_at", orgRow.updated_at)
    .select("id")
    .maybeSingle();

  if (updErr) throw new Error("Não foi possível salvar a configuração do NewLauncher.");
  if (!salva || salva.id !== organizationId) throw new NewLauncherConfigConflict();

  return { config: nextConfig, generated_secret: generatedSecret };
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Resolve organização a partir do `webhook_path_token` (fonte confiável, nunca do body).
 * Rejeita tokens fora do formato hex esperado e confirma igualdade em tempo constante.
 */
export async function findOrgByNewLauncherWebhookToken(
  admin: SupabaseClient,
  pathToken: string,
): Promise<{ organizationId: string; config: NewLauncherSyncConfigStored } | null> {
  const clean = pathToken.trim();
  if (!/^[a-f0-9]{24,128}$/i.test(clean)) return null;

  const { data, error } = await admin
    .from("organizations")
    .select("id, settings")
    .filter("settings->newlauncher_sync->>webhook_path_token", "eq", clean)
    .limit(2);

  if (error || !data || !Array.isArray(data) || data.length !== 1) {
    return null;
  }

  const row = data[0] as { id: string; settings?: unknown };
  const config = parseStoredNewLauncherConfig(row.settings);
  if (!config.webhook_path_token || !safeTokenEquals(config.webhook_path_token, clean)) {
    return null;
  }

  if (salesPilotActive(row.id)) return null;
  return { organizationId: row.id, config };
}

/** Atualiza telemetria de última sincronização preservando demais chaves de `settings`. */
export async function updateNewLauncherSyncTelemetry(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  telemetry: NewLauncherSyncTelemetry,
): Promise<void> {
  const quando = telemetry.last_sync_at ?? new Date().toISOString();
  let ultimaLeitura: string | null = null;

  // Em caso de disputa, releia as preferências uma vez. Nunca reenvie o evento ao parceiro.
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    const { data: org, error: erroLeitura } = await admin
      .from("organizations")
      .select("id, settings, updated_at")
      .eq("id", organizationId)
      .maybeSingle();

    if (erroLeitura || !org || org.id !== organizationId || !org.updated_at) return;

    const settings = asPlainObject(org.settings);
    const original = asPlainObject(settings.newlauncher_sync);
    const anterior = parseStoredNewLauncherConfig(settings).last_sync_at;
    if (tentativa > 0 && anterior !== ultimaLeitura) return;
    ultimaLeitura = anterior;
    const atualizadas = {
      ...settings,
      newlauncher_sync: {
        ...original,
        last_sync_at: quando,
        last_sync_status: telemetry.last_sync_status,
        last_sync_error: telemetry.last_sync_error,
        last_sync_direction: telemetry.last_sync_direction,
      },
    };

    const { data, error } = await admin
      .from("organizations")
      .update({ settings: atualizadas as Json })
      .eq("id", organizationId)
      .eq("updated_at", org.updated_at)
      .select("id")
      .maybeSingle();

    if (error || data) return;
  }
}
