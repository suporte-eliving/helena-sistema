import { createHash } from "node:crypto";
import { z } from "zod";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import {
  CONNECTION_STATES,
  CONNECTION_STATE_LABELS_PT,
  MARKETING_PROVIDERS,
  findCapabilityEntry,
  getNetworkLabel,
  getProviderTitle,
  type AuthorizedDestination,
  type CapabilityMatrixEntry,
  type ConnectionLifecycleState,
  type DiscoveredRemoteDestination,
  type MarketingProviderId,
  type SafeProviderConnection,
} from "./contracts";

export {
  CONNECTION_STATES,
  CONNECTION_STATE_LABELS_PT,
  MARKETING_PROVIDERS,
  type AuthorizedDestination,
  type ConnectionLifecycleState,
  type DiscoveredRemoteDestination,
  type MarketingProviderId,
  type SafeProviderConnection,
};

// ============================================================================
// SCHEMAS E TIPOS DE CONEXÕES, ESCOPOS E PERMISSÕES GRANULARES (GRANTS)
// ============================================================================

export const accessSchema = z
  .object({
    mode: z.enum(["all", "selected"]),
    organizationIds: z.array(z.string().uuid()).max(1000),
  })
  .refine((p) => p.mode === "all" || p.organizationIds.length > 0, "Escolha ao menos uma empresa.");

export const providerConnectionScopeSchema = z
  .object({
    scopeMode: z.enum(["all", "selected"]),
    allowedOrganizationIds: z.array(z.string().uuid()).max(1000),
  })
  .refine(
    (s) => s.scopeMode === "all" || s.allowedOrganizationIds.length > 0,
    "Escolha ao menos uma empresa quando o escopo for restrito.",
  );

export const saveProviderConnectionInputSchema = z
  .object({
    id: z.string().uuid().optional(),
    provider: z.enum(MARKETING_PROVIDERS),
    label: z.string().trim().min(1, "Informe um nome para identificar esta conexão.").max(100),
    apiKey: z.string().trim().max(2000).optional(),
    key: z.string().trim().max(2000).optional(),
    scopeMode: z.enum(["all", "selected"]).optional(),
    allowedOrganizationIds: z.array(z.string().uuid()).max(1000).optional(),
    access: accessSchema.optional(),
    enabled: z.boolean().default(true),
    validateNow: z.boolean().default(true),
    syncNow: z.boolean().optional(),
    importFromInstallation: z.boolean().default(false),
    importExisting: z.boolean().default(false),
  })
  .superRefine((val, ctx) => {
    const mode = val.scopeMode ?? val.access?.mode ?? "selected";
    const orgs = val.allowedOrganizationIds ?? val.access?.organizationIds ?? [];
    if (mode === "selected" && orgs.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Escolha ao menos uma empresa autorizada.",
        path: ["allowedOrganizationIds"],
      });
    }
  });

export type SaveProviderConnectionInput = z.input<typeof saveProviderConnectionInputSchema>;

export const destinationGrantInputSchema = z
  .object({
    organizationId: z.string().uuid(),
    connectionId: z.string().uuid(),
    destinationUuid: z.string().uuid().optional(),
    remoteDestinationId: z.string().trim().min(1).max(240).optional(),
    brandId: z.string().uuid().nullable().optional(),
    enabled: z.boolean().default(true),
    isPreferredProvider: z.boolean().default(false),
    minRole: z.enum(["agent", "manager", "admin"]).default("manager"),
    allowedUserIds: z.array(z.string().uuid()).max(500).nullable().optional(),
    nativeTargetOverride: z.string().trim().max(160).nullable().optional(),
  })
  .refine(
    (g) => Boolean(g.destinationUuid) || Boolean(g.remoteDestinationId),
    "Informe o destino remoto (destinationUuid ou remoteDestinationId) para salvar a permissão.",
  );

export type DestinationGrantInput = z.input<typeof destinationGrantInputSchema>;

// ============================================================================
// LINHAS DAS TABELAS DE BANCO (USO EXCLUSIVO NO SERVIDOR)
// ============================================================================

export interface ProviderConnectionRow {
  id: string;
  provider: MarketingProviderId;
  label: string;
  credential_encrypted: string;
  credential_fingerprint: string;
  key_last4: string;
  connection_state: ConnectionLifecycleState;
  scope_mode: "all" | "selected";
  allowed_organization_ids: string[];
  enabled: boolean;
  remote_team_or_account: Record<string, unknown>;
  last_validated_at: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface RemoteDestinationRow {
  id: string;
  connection_id: string;
  provider: MarketingProviderId;
  remote_destination_id: string;
  remote_connection_ref: string | null;
  network: string;
  account_type: string;
  display_name: string;
  handle: string | null;
  native_platform_id: string | null;
  canonical_identity_key: string | null;
  remote_status: string;
  health_status: "healthy" | "warning" | "error" | "unknown";
  granted_scopes: string[];
  missing_scopes: string[];
  capabilities: Record<string, unknown>;
  publish_verified_at: string | null;
  metadata: Record<string, unknown>;
  synced_at: string;
  updated_at: string;
}

export interface DestinationGrantRow {
  id: string;
  organization_id: string;
  connection_id: string;
  destination_uuid: string;
  remote_destination_id: string;
  brand_id: string | null;
  enabled: boolean;
  is_preferred_provider: boolean;
  min_role: "agent" | "manager" | "admin";
  allowed_user_ids: string[] | null;
  native_target_override: string | null;
  granted_by: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================================
// FUNÇÕES PURAS DE CRIPTOGRAFIA DE IMPRESSÃO DIGITAL, ESCOPO E CICLO DE VIDA
// ============================================================================

export function computeCredentialFingerprint(rawKey: string): string {
  return createHash("sha256").update(rawKey.trim()).digest("hex");
}

export function maskKeyLast4(rawKey: string): string {
  const trimmed = rawKey.trim();
  return trimmed.length >= 4 ? trimmed.slice(-4) : trimmed;
}

/**
 * Verdadeiro somente quando a conexão é dedicada a uma única empresa específica.
 * Somente neste caso destinos recém-descobertos recebem grant padrão automático.
 */
export function isSingleOrgScopedConnection(conn: {
  scopeMode: "all" | "selected";
  allowedOrganizationIds: readonly string[];
}): boolean {
  return conn.scopeMode === "selected" && conn.allowedOrganizationIds.length === 1;
}

/**
 * Verdadeiro quando a chave alcança múltiplas empresas (`all` ou 2+ empresas selecionadas).
 * Conexões amplas NUNCA compartilham automaticamente todos os destinos com todas as empresas.
 */
export function isBroadScopedConnection(conn: {
  scopeMode: "all" | "selected";
  allowedOrganizationIds: readonly string[];
}): boolean {
  return conn.scopeMode === "all" || conn.allowedOrganizationIds.length > 1;
}

export function isConnectionAuthorizedForOrg(
  conn: {
    enabled: boolean;
    scope_mode?: "all" | "selected";
    scopeMode?: "all" | "selected";
    allowed_organization_ids?: readonly string[];
    allowedOrganizationIds?: readonly string[];
  },
  organizationId: string,
): boolean {
  if (!conn.enabled || !organizationId) return false;
  const mode = conn.scopeMode ?? conn.scope_mode ?? "selected";
  const orgIds = conn.allowedOrganizationIds ?? conn.allowed_organization_ids ?? [];
  return mode === "all" || orgIds.includes(organizationId);
}

export function isGrantAuthorizedForActor(
  grant: {
    enabled: boolean;
    min_role?: "agent" | "manager" | "admin";
    minRole?: "agent" | "manager" | "admin";
    allowed_user_ids?: readonly string[] | null;
    allowedUserIds?: readonly string[] | null;
  },
  actor?: {
    userId?: string | null;
    userRole?: Role | string | null;
  },
): boolean {
  if (!grant.enabled) return false;
  const minRole = grant.minRole ?? grant.min_role ?? "manager";
  if (actor?.userRole !== undefined && actor.userRole !== null) {
    if (!roleAtLeast(actor.userRole, minRole)) return false;
  }
  const allowedUsers = grant.allowedUserIds ?? grant.allowed_user_ids ?? null;
  if (Array.isArray(allowedUsers) && allowedUsers.length > 0) {
    if (!actor?.userId || !allowedUsers.includes(actor.userId)) {
      return false;
    }
  }
  return true;
}

/**
 * Resolve de forma determinística os estados operacionais da conexão:
 * - `disabled`: desativada pelo administrador
 * - `invalid`: credencial recusada pelo provedor (401/403)
 * - `publish_verified`: ao menos um destino ativo teve publicação homologada/verificada
 * - `account_connected`: credencial válida e ao menos uma conta social ativa descoberta
 * - `credential_validated`: credencial válida no provedor, porém ainda sem contas ativas conectadas
 * - `key_saved`: chave gravada e cifrada no cofre, ainda aguardando validação online
 */
export function resolveConnectionLifecycleState(input: {
  enabled: boolean;
  isInvalid?: boolean;
  validated?: boolean;
  activeDestinationsCount: number;
  hasPublishVerifiedDestination?: boolean;
  previousState?: ConnectionLifecycleState | null;
}): ConnectionLifecycleState {
  if (!input.enabled) return "disabled";
  if (input.isInvalid) return "invalid";
  const wasVerified =
    input.hasPublishVerifiedDestination === true || input.previousState === "publish_verified";
  if (wasVerified && input.activeDestinationsCount > 0) {
    return "publish_verified";
  }
  if (input.activeDestinationsCount > 0) {
    return "account_connected";
  }
  if (
    input.validated ||
    input.previousState === "credential_validated" ||
    input.previousState === "account_connected"
  ) {
    return "credential_validated";
  }
  return "key_saved";
}

export function toSafeProviderConnection(
  row: ProviderConnectionRow,
  discoveredDestinationsCount = 0,
  options?: { maskTenantViewForOrgId?: string },
): SafeProviderConnection {
  const effectiveState: ConnectionLifecycleState = row.enabled ? row.connection_state : "disabled";
  const tenantScopedOrg = options?.maskTenantViewForOrgId;
  return {
    id: row.id,
    providerId: row.provider,
    providerTitle: getProviderTitle(row.provider),
    label: row.label,
    keyLast4: tenantScopedOrg ? "" : row.key_last4,
    connectionState: effectiveState,
    connectionStateLabel: CONNECTION_STATE_LABELS_PT[effectiveState] ?? effectiveState,
    scopeMode: tenantScopedOrg ? "selected" : row.scope_mode,
    allowedOrganizationIds: tenantScopedOrg ? [tenantScopedOrg] : [...row.allowed_organization_ids],
    enabled: row.enabled,
    lastValidatedAt: row.last_validated_at,
    lastSyncedAt: row.last_synced_at,
    lastError: row.last_error,
    discoveredDestinationsCount,
    createdAt: row.created_at,
  };
}

export function toDiscoveredRemoteDestination(
  row: RemoteDestinationRow,
  connectionLabel: string,
): DiscoveredRemoteDestination {
  const matrixCap: CapabilityMatrixEntry | null = findCapabilityEntry(
    row.provider,
    row.network,
    row.account_type,
  );
  return {
    id: row.id,
    connectionId: row.connection_id,
    connectionLabel,
    providerId: row.provider,
    providerTitle: getProviderTitle(row.provider),
    remoteDestinationId: row.remote_destination_id,
    remoteConnectionRef: row.remote_connection_ref,
    network: row.network,
    networkLabel: getNetworkLabel(row.network),
    accountType: row.account_type,
    displayName: row.display_name,
    handle: row.handle,
    nativePlatformId: row.native_platform_id,
    canonicalIdentityKey: row.canonical_identity_key,
    remoteStatus: row.remote_status,
    healthStatus: row.health_status,
    grantedScopes: [...(row.granted_scopes ?? [])],
    missingScopes: [...(row.missing_scopes ?? [])],
    capabilities: matrixCap,
    publishVerifiedAt: row.publish_verified_at,
    syncedAt: row.synced_at,
  };
}

/**
 * Detecta quando a mesma identidade social canônica (`canonicalIdentityKey`) está autorizada
 * na empresa por mais de um provedor ou conexão, preenchendo `duplicateIdentityWarning`.
 */
export function attachDuplicateIdentityWarnings(
  destinations: AuthorizedDestination[],
): AuthorizedDestination[] {
  const byIdentity = new Map<string, AuthorizedDestination[]>();
  for (const dest of destinations) {
    const key = dest.canonicalIdentityKey?.trim();
    if (!key) continue;
    const list = byIdentity.get(key) ?? [];
    list.push(dest);
    byIdentity.set(key, list);
  }

  return destinations.map((dest) => {
    const key = dest.canonicalIdentityKey?.trim();
    if (!key) {
      return { ...dest, duplicateIdentityWarning: null };
    }
    const group = byIdentity.get(key) ?? [];
    const distinctConnections = new Set(
      group.map((item) => `${item.providerId}:${item.connectionId}`),
    );
    if (distinctConnections.size <= 1) {
      return { ...dest, duplicateIdentityWarning: null };
    }
    const others = group
      .filter((item) => item.id !== dest.id)
      .map((item) => `${item.providerTitle} (${item.connectionLabel})`);
    const uniqueOthers = [...new Set(others)];
    return {
      ...dest,
      duplicateIdentityWarning: `Esta mesma conta social (${key}) também está conectada via ${uniqueOthers.join(", ")}. Selecione apenas uma rota ao publicar para evitar postagem em duplicidade.`,
    };
  });
}

// ============================================================================
// CONTRATOS RETROCOMPATÍVEIS (CONSUMIDOS PELOS FLUXOS E TESTES LEGADOS)
// ============================================================================

export const destinationSchema = z.object({
  id: z.string().min(1),
  platform: z.string(),
  label: z.string(),
  status: z.string(),
  profileId: z.string().nullable(),
});

export const connectionSchema = z.object({
  id: z.string().uuid(),
  provider: z.enum(["zernio", "maton"]),
  label: z.string().min(1).max(100),
  encryptedKey: z.string().min(1),
  fingerprint: z.string(),
  last4: z.string(),
  access: accessSchema,
  enabled: z.boolean(),
  syncedAt: z.string(),
  destinations: z.array(destinationSchema),
});

export type MarketingConnection = z.infer<typeof connectionSchema>;
export type MarketingDestination = z.infer<typeof destinationSchema>;
export type SafeMarketingConnection = Omit<MarketingConnection, "encryptedKey" | "fingerprint">;

export function authorized(c: MarketingConnection, organizationId: string): boolean {
  return (
    c.enabled && (c.access.mode === "all" || c.access.organizationIds.includes(organizationId))
  );
}

export function safeConnection(c: MarketingConnection): SafeMarketingConnection {
  const { encryptedKey: _secret, fingerprint: _fingerprint, ...safe } = c;
  return safe;
}
