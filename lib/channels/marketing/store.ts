import { STATUS_OPERANTE, ehOperante } from "@/lib/organizacao/operante";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Role } from "@/lib/auth/types";
import { chaveDaInstalacao } from "@/lib/channels/zernio/credentials";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";
import {
  findCapabilityEntry,
  getNetworkLabel,
  getProviderTitle,
  type AuthorizedDestination,
  type ConnectionLifecycleState,
  type DiscoveredRemoteDestination,
  type MarketingProviderId,
  type SafeProviderConnection,
} from "./contracts";
import { resolveCanonicalSocialIdentity } from "./identity";
import {
  attachDuplicateIdentityWarnings,
  computeCredentialFingerprint,
  connectionSchema,
  destinationGrantInputSchema,
  isConnectionAuthorizedForOrg,
  isGrantAuthorizedForActor,
  isSingleOrgScopedConnection,
  maskKeyLast4,
  resolveConnectionLifecycleState,
  saveProviderConnectionInputSchema,
  toDiscoveredRemoteDestination,
  toSafeProviderConnection,
  type DestinationGrantInput,
  type DestinationGrantRow,
  type MarketingConnection,
  type ProviderConnectionRow,
  type RemoteDestinationRow,
  type SaveProviderConnectionInput,
} from "./model";
import {
  resolveMatonTelegramChat,
  validateMatonCredential,
  validateZernioCredential,
  type ProviderDiscoveredDestination,
} from "./providers";

export const MARKETING_PREFIX = "MARKETING_ACCOUNT_";

export function recordKey(id: string): string {
  return MARKETING_PREFIX + id.replaceAll("-", "").toUpperCase();
}

/**
 * Evita reimportar na mesma execução uma credencial de ambiente/legado que o administrador
 * acabou de excluir explicitamente via `deleteProviderConnection`.
 */
const dismissedLegacyFingerprints = new Set<string>();

export function resetDismissedLegacyFingerprintsForTests(): void {
  dismissedLegacyFingerprints.clear();
}

export interface StoreActorOptions {
  db?: SupabaseClient;
  actorUserId?: string | null;
  actorGuard?: { organizationId: string; isPlatformAdmin: boolean };
}

export interface AuthorizedTargetActorContext {
  db?: SupabaseClient;
  userId?: string | null;
  userRole?: Role | string | null;
}

export interface DecryptedAuthorizedTarget {
  connectionId: string;
  provider: MarketingProviderId;
  apiKey: string;
  /** Alias retrocompatível consumido por fluxos anteriores (`resolveMarketingDestination`). */
  key: string;
  connectionLabel: string;
  connectionState: ConnectionLifecycleState;
  grantId: string;
  nativeTargetOverride: string | null;
  destination: AuthorizedDestination;
}

function getDb(db?: SupabaseClient): SupabaseClient {
  return db ?? createAdminClient();
}

async function assertOrganizationActive(db: SupabaseClient, organizationId: string): Promise<void> {
  if (!organizationId || !organizationId.trim()) {
    throw new Error("Empresa não informada.");
  }
  const { data: org, error } = await db
    .from("organizations")
    .select("status")
    .eq("id", organizationId)
    .maybeSingle();

  if (error || !org || !ehOperante(org.status)) {
    throw new Error("Empresa indisponível ou suspensa para operações de Marketing.");
  }
}

// ============================================================================
// MIGRAÇÃO AUTOMÁTICA E IDEMPOTENTE DE CREDENCIAIS LEGADAS E DA INSTALAÇÃO
// ============================================================================

async function resolveOptionalZernioEnvKey(): Promise<string | null> {
  try {
    return await chaveDaInstalacao();
  } catch {
    return null;
  }
}

async function resolveOptionalMatonInstallationKey(): Promise<string | null> {
  try {
    const { valor } = await valorDaInstalacao("MATON_API_KEY");
    return valor?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Reaproveita sem exigir recadastro manual (de forma 100% idempotente por
 * `(provider, credential_fingerprint)` SHA-256):
 *  1. Conexões legadas gravadas em `platform_config` (`MARKETING_ACCOUNT_*`);
 *  2. Integrações sociais por empresa em `channel_integrations` (`zernio`);
 *  3. Chaves globais de ambiente/instalação (`ZERNIO_PLATFORM_API_KEY`, `MATON_API_KEY`).
 */
export async function ensureLegacyConnectionsMigrated(dbArg?: SupabaseClient): Promise<void> {
  const db = getDb(dbArg);

  const { data: existingRows, error: existingErr } = await db
    .from("marketing_provider_connections")
    .select("id, provider, credential_fingerprint");

  if (existingErr) {
    // Caso a tabela ainda não esteja disponível num ambiente isolado de teste, degrada sem quebrar
    return;
  }

  const knownByPair = new Map<string, string>();
  for (const row of (existingRows ?? []) as Array<{
    id: string;
    provider: string;
    credential_fingerprint: string;
  }>) {
    knownByPair.set(`${row.provider}:${row.credential_fingerprint}`, row.id);
  }

  // 1. Conexões legadas em platform_config (MARKETING_ACCOUNT_*)
  try {
    const { data: cfgRows, error: cfgErr } = await db
      .from("platform_config")
      .select("chave, valor")
      .like("chave", `${MARKETING_PREFIX}%`);

    if (!cfgErr && Array.isArray(cfgRows)) {
      for (const cfg of cfgRows as Array<{ chave: string; valor: string | null }>) {
        if (!cfg.valor) continue;
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(cfg.valor);
        } catch {
          continue;
        }
        const parsed = connectionSchema.safeParse(parsedJson);
        if (!parsed.success) continue;
        const legacy = parsed.data;
        const pairKey = `${legacy.provider}:${legacy.fingerprint}`;
        if (dismissedLegacyFingerprints.has(pairKey)) continue;

        let connId = knownByPair.get(pairKey);
        if (!connId) {
          const activeDestCount = legacy.destinations.filter((d) => d.status === "ACTIVE").length;
          const initialState = resolveConnectionLifecycleState({
            enabled: legacy.enabled,
            activeDestinationsCount: activeDestCount,
          });

          const { data: upserted, error: upsertErr } = await db
            .from("marketing_provider_connections")
            .upsert(
              {
                id: legacy.id,
                provider: legacy.provider,
                label: legacy.label,
                credential_encrypted: legacy.encryptedKey,
                credential_fingerprint: legacy.fingerprint,
                key_last4: legacy.last4,
                connection_state: initialState,
                scope_mode: legacy.access.mode,
                allowed_organization_ids: legacy.access.organizationIds,
                enabled: legacy.enabled,
                remote_team_or_account: { migratedFrom: "platform_config" },
                last_synced_at: legacy.syncedAt || null,
                updated_at: new Date().toISOString(),
              },
              { onConflict: "provider,credential_fingerprint", ignoreDuplicates: true },
            )
            .select("id")
            .maybeSingle();

          if (!upsertErr && upserted?.id) {
            connId = upserted.id as string;
            knownByPair.set(pairKey, connId);
          } else {
            const { data: fetched } = await db
              .from("marketing_provider_connections")
              .select("id")
              .eq("provider", legacy.provider)
              .eq("credential_fingerprint", legacy.fingerprint)
              .maybeSingle();
            if (fetched?.id) {
              connId = fetched.id as string;
              knownByPair.set(pairKey, connId);
            }
          }
        }

        if (connId && legacy.destinations.length > 0) {
          const insertedDestIds: Array<{ uuid: string; remoteId: string; status: string }> = [];
          for (const d of legacy.destinations) {
            const { data: destRow } = await db
              .from("marketing_remote_destinations")
              .upsert(
                {
                  connection_id: connId,
                  provider: legacy.provider,
                  remote_destination_id: d.id,
                  remote_connection_ref: d.profileId,
                  network: d.platform,
                  account_type: "page",
                  display_name: d.label,
                  remote_status: d.status,
                  health_status: d.status === "ACTIVE" ? "healthy" : "warning",
                  synced_at: legacy.syncedAt || new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                },
                { onConflict: "connection_id,remote_destination_id" },
              )
              .select("id, remote_destination_id, remote_status")
              .maybeSingle();

            if (destRow?.id) {
              insertedDestIds.push({
                uuid: destRow.id as string,
                remoteId: destRow.remote_destination_id as string,
                status: destRow.remote_status as string,
              });
            }
          }

          // Grants automáticos SOMENTE quando restrita a uma única empresa
          if (
            isSingleOrgScopedConnection({
              scopeMode: legacy.access.mode,
              allowedOrganizationIds: legacy.access.organizationIds,
            })
          ) {
            const singleOrgId = legacy.access.organizationIds[0]!;
            for (const dest of insertedDestIds) {
              if (dest.status !== "ACTIVE") continue;
              await db.from("marketing_destination_grants").upsert(
                {
                  organization_id: singleOrgId,
                  connection_id: connId,
                  destination_uuid: dest.uuid,
                  remote_destination_id: dest.remoteId,
                  enabled: true,
                  min_role: "manager",
                },
                { onConflict: "organization_id,destination_uuid", ignoreDuplicates: true },
              );
            }
          }
        }
      }
    }
  } catch {
    // Segue para as demais fontes sem interromper
  }

  // 2. Integrações por empresa em channel_integrations (Zernio social nativo)
  try {
    const { data: integrations, error: intErr } = await db
      .from("channel_integrations")
      .select("*");

    if (!intErr && Array.isArray(integrations) && integrations.length > 0) {
      const grouped = new Map<
        string,
        {
          encrypted: string;
          last4: string;
          orgIds: Set<string>;
          profileIds: string[];
        }
      >();

      for (const rawRow of integrations as Array<Record<string, unknown>>) {
        const providerVal =
          typeof rawRow.provider === "string" ? rawRow.provider.toLowerCase() : "zernio";
        if (providerVal !== "zernio") continue;
        const orgId = typeof rawRow.organization_id === "string" ? rawRow.organization_id : null;
        const credEnc =
          typeof rawRow.credential_encrypted === "string" ? rawRow.credential_encrypted : null;
        if (!orgId || !credEnc) continue;

        const plainKey = await decryptWebhookSecret(db, credEnc);
        if (!plainKey || !plainKey.trim()) continue;
        const fingerprint = computeCredentialFingerprint(plainKey);
        const pairKey = `zernio:${fingerprint}`;
        if (dismissedLegacyFingerprints.has(pairKey)) continue;

        const bucket = grouped.get(fingerprint) ?? {
          encrypted: credEnc,
          last4: maskKeyLast4(plainKey),
          orgIds: new Set<string>(),
          profileIds: [],
        };
        bucket.orgIds.add(orgId);
        if (typeof rawRow.profile_id === "string" && rawRow.profile_id) {
          bucket.profileIds.push(rawRow.profile_id);
        }
        grouped.set(fingerprint, bucket);
      }

      for (const [fingerprint, bucket] of grouped) {
        const pairKey = `zernio:${fingerprint}`;
        if (knownByPair.has(pairKey)) continue;
        const orgIds = [...bucket.orgIds];
        if (orgIds.length === 0) continue;

        const label =
          orgIds.length === 1
            ? "Zernio (importada de Canais Sociais)"
            : `Zernio (compartilhada em ${orgIds.length} empresas)`;

        const { data: inserted } = await db
          .from("marketing_provider_connections")
          .upsert(
            {
              provider: "zernio",
              label,
              credential_encrypted: bucket.encrypted,
              credential_fingerprint: fingerprint,
              key_last4: bucket.last4,
              connection_state: "key_saved",
              scope_mode: "selected",
              allowed_organization_ids: orgIds,
              enabled: true,
              remote_team_or_account: {
                migratedFrom: "channel_integrations",
                profileIds: bucket.profileIds,
              },
              updated_at: new Date().toISOString(),
            },
            { onConflict: "provider,credential_fingerprint", ignoreDuplicates: true },
          )
          .select("id")
          .maybeSingle();

        if (inserted?.id) {
          knownByPair.set(pairKey, inserted.id as string);
        }
      }
    }
  } catch {
    // Segue para chaves de ambiente
  }

  // 3. Chaves de ambiente/instalação (ZERNIO_PLATFORM_API_KEY e MATON_API_KEY)
  const envCandidates: Array<{
    provider: MarketingProviderId;
    label: string;
    rawKey: string | null;
    sourceName: string;
  }> = [
    {
      provider: "zernio",
      label: "Zernio da Instalação",
      rawKey: await resolveOptionalZernioEnvKey(),
      sourceName: "ZERNIO_PLATFORM_API_KEY",
    },
    {
      provider: "maton",
      label: "Maton da Instalação",
      rawKey: await resolveOptionalMatonInstallationKey(),
      sourceName: "MATON_API_KEY",
    },
  ];

  for (const candidate of envCandidates) {
    if (!candidate.rawKey) continue;
    const fingerprint = computeCredentialFingerprint(candidate.rawKey);
    const pairKey = `${candidate.provider}:${fingerprint}`;
    if (knownByPair.has(pairKey) || dismissedLegacyFingerprints.has(pairKey)) continue;

    try {
      const encrypted = await encryptWebhookSecret(db, candidate.rawKey);
      if (!encrypted) continue;

      const { data: inserted } = await db
        .from("marketing_provider_connections")
        .upsert(
          {
            provider: candidate.provider,
            label: candidate.label,
            credential_encrypted: encrypted,
            credential_fingerprint: fingerprint,
            key_last4: maskKeyLast4(candidate.rawKey),
            // Escopo global ("all"): NUNCA cria grants automáticos até concessão explícita!
            connection_state: "key_saved",
            scope_mode: "all",
            allowed_organization_ids: [],
            enabled: true,
            remote_team_or_account: { migratedFrom: candidate.sourceName },
            updated_at: new Date().toISOString(),
          },
          { onConflict: "provider,credential_fingerprint", ignoreDuplicates: true },
        )
        .select("id")
        .maybeSingle();

      if (inserted?.id) {
        knownByPair.set(pairKey, inserted.id as string);
      }
    } catch {
      // Cifra indisponível ou ambiente somente-leitura: ignora silenciosamente
    }
  }
}

// ============================================================================
// PERSISTÊNCIA DE DESTINOS E POLÍTICA ESTRITA DE GRANTS AUTOMÁTICOS VS EXPLÍCITOS
// ============================================================================

async function persistDiscoveredDestinationsAndAutoGrants(
  db: SupabaseClient,
  connection: ProviderConnectionRow,
  discovered: ProviderDiscoveredDestination[],
  actorUserId: string | null,
): Promise<{
  rows: RemoteDestinationRow[];
  activeCount: number;
  hasPublishVerified: boolean;
  autoGrantedCount: number;
}> {
  const nowIso = new Date().toISOString();

  const { data: previousRowsData } = await db
    .from("marketing_remote_destinations")
    .select("*")
    .eq("connection_id", connection.id);

  const previousRows = (previousRowsData ?? []) as RemoteDestinationRow[];
  const previousByRemoteId = new Map<string, RemoteDestinationRow>(
    previousRows.map((r) => [r.remote_destination_id, r]),
  );

  const discoveredRemoteIds = new Set<string>();
  const currentRows: RemoteDestinationRow[] = [];

  for (const item of discovered) {
    discoveredRemoteIds.add(item.remoteDestinationId);
    const prev = previousByRemoteId.get(item.remoteDestinationId);

    const payload = {
      connection_id: connection.id,
      provider: connection.provider,
      remote_destination_id: item.remoteDestinationId,
      remote_connection_ref: item.remoteConnectionRef,
      network: item.network,
      account_type: item.accountType,
      display_name: item.displayName,
      handle: item.handle,
      native_platform_id: item.nativePlatformId,
      canonical_identity_key: item.canonicalIdentityKey,
      remote_status: item.remoteStatus,
      health_status: item.healthStatus,
      granted_scopes: item.grantedScopes,
      missing_scopes: item.missingScopes,
      capabilities: item.capabilities ? (item.capabilities as unknown as Record<string, unknown>) : {},
      publish_verified_at: prev?.publish_verified_at ?? null,
      metadata: item.metadata,
      synced_at: nowIso,
      updated_at: nowIso,
    };

    const { data: savedRow, error: saveErr } = await db
      .from("marketing_remote_destinations")
      .upsert(payload, { onConflict: "connection_id,remote_destination_id" })
      .select("*")
      .single();

    if (saveErr || !savedRow) {
      throw new Error("Não foi possível persistir os destinos remotos descobertos.");
    }
    currentRows.push(savedRow as RemoteDestinationRow);
  }

  // Marca como INACTIVE destinos que deixaram de aparecer na sincronização remota
  for (const prev of previousRows) {
    if (!discoveredRemoteIds.has(prev.remote_destination_id) && prev.remote_status === "ACTIVE") {
      const { data: inactivated } = await db
        .from("marketing_remote_destinations")
        .update({
          remote_status: "INACTIVE",
          health_status: "warning",
          updated_at: nowIso,
        })
        .eq("id", prev.id)
        .eq("connection_id", connection.id)
        .select("*")
        .maybeSingle();

      if (inactivated) {
        currentRows.push(inactivated as RemoteDestinationRow);
      }
    }
  }

  const activeRows = currentRows.filter((r) => r.remote_status === "ACTIVE");
  const hasPublishVerified = activeRows.some((r) => Boolean(r.publish_verified_at));

  // REGRA CRÍTICA DE ISOLAMENTO MULTIEMPRESA:
  // - Conexão dedicada a UMA ÚNICA empresa (`selected` + 1 empresa): cria grants padrão para
  //   destinos novos que ainda não têm linha em `marketing_destination_grants` (respeitando revogações!).
  // - Conexão AMPLA (`all` ou 2+ empresas): NÃO cria grants automáticos! Exige concessão explícita!
  let autoGrantedCount = 0;
  if (
    isSingleOrgScopedConnection({
      scopeMode: connection.scope_mode,
      allowedOrganizationIds: connection.allowed_organization_ids,
    })
  ) {
    const singleOrgId = connection.allowed_organization_ids[0]!;
    const { data: existingGrantsData } = await db
      .from("marketing_destination_grants")
      .select("destination_uuid")
      .eq("organization_id", singleOrgId)
      .eq("connection_id", connection.id);

    const existingDestUuids = new Set(
      ((existingGrantsData ?? []) as Array<{ destination_uuid: string }>).map(
        (g) => g.destination_uuid,
      ),
    );

    for (const dest of activeRows) {
      if (existingDestUuids.has(dest.id)) continue;
      const { error: grantErr } = await db.from("marketing_destination_grants").upsert(
        {
          organization_id: singleOrgId,
          connection_id: connection.id,
          destination_uuid: dest.id,
          remote_destination_id: dest.remote_destination_id,
          enabled: true,
          is_preferred_provider: connection.provider === "zernio",
          min_role: "manager",
          granted_by: actorUserId,
          updated_at: nowIso,
        },
        { onConflict: "organization_id,destination_uuid", ignoreDuplicates: true },
      );
      if (!grantErr) autoGrantedCount += 1;
    }
  }

  return {
    rows: currentRows,
    activeCount: activeRows.length,
    hasPublishVerified,
    autoGrantedCount,
  };
}

// ============================================================================
// CRUD E SINCRONIZAÇÃO DE CONEXÕES CONTRATANTES (MÚLTIPLAS CONTAS ZERNIO/MATON)
// ============================================================================

export interface SaveOrSyncConnectionResult {
  connection: SafeProviderConnection;
  destinations: DiscoveredRemoteDestination[];
  autoGrantedCount: number;
}

function assertConnectionManagementScope(connection: Pick<ProviderConnectionRow, "scope_mode" | "allowed_organization_ids">, options?: StoreActorOptions): void {
  const guard = options?.actorGuard;
  if (!guard || guard.isPlatformAdmin) return;
  if (connection.scope_mode !== "selected" || connection.allowed_organization_ids.length !== 1 || connection.allowed_organization_ids[0] !== guard.organizationId) {
    throw new Error("Somente o administrador da plataforma pode gerenciar conexões compartilhadas.");
  }
}

export async function saveProviderConnection(
  rawInput: SaveProviderConnectionInput,
  options?: StoreActorOptions,
): Promise<SaveOrSyncConnectionResult> {
  const parsed = saveProviderConnectionInputSchema.parse(rawInput);
  const db = getDb(options?.db);
  const actorUserId = options?.actorUserId ?? null;


  const scopeMode: "all" | "selected" = parsed.scopeMode ?? parsed.access?.mode ?? "selected";
  const allowedOrganizationIds =
    scopeMode === "selected"
      ? [...new Set(parsed.allowedOrganizationIds ?? parsed.access?.organizationIds ?? [])]
      : [];

  assertConnectionManagementScope({ scope_mode: scopeMode, allowed_organization_ids: allowedOrganizationIds }, options);

  if (scopeMode === "selected") {
    const { data: activeOrgs, error: orgErr } = await db
      .from("organizations")
      .select("id")
      .in("id", allowedOrganizationIds)
      .eq("status", STATUS_OPERANTE);

    if (orgErr || (activeOrgs ?? []).length !== allowedOrganizationIds.length) {
      throw new Error("Selecione apenas empresas ativas para autorizar nesta conexão.");
    }
  }

  let existing: ProviderConnectionRow | null = null;
  if (parsed.id) {
    const { data: found, error: findErr } = await db
      .from("marketing_provider_connections")
      .select("*")
      .eq("id", parsed.id)
      .maybeSingle();

    if (findErr || !found) {
      throw new Error("Conexão de Marketing não encontrada.");
    }
    existing = found as ProviderConnectionRow;
    assertConnectionManagementScope(existing, options);
    if (existing.provider !== parsed.provider) {
      throw new Error("O provedor de uma conexão já cadastrada não pode ser trocado.");
    }
  }

  let plainKey = parsed.apiKey?.trim() || parsed.key?.trim() || "";
  if (!plainKey && (parsed.importFromInstallation || parsed.importExisting)) {
    const imported =
      parsed.provider === "zernio"
        ? await resolveOptionalZernioEnvKey()
        : await resolveOptionalMatonInstallationKey();
    if (imported) plainKey = imported;
  }
  if (!plainKey && existing) {
    const decrypted = await decryptWebhookSecret(db, existing.credential_encrypted);
    if (decrypted) plainKey = decrypted.trim();
  }
  if (!plainKey) {
    throw new Error("Informe a chave de API desta conta antes de salvar.");
  }

  const fingerprint = computeCredentialFingerprint(plainKey);
  const last4 = maskKeyLast4(plainKey);
  dismissedLegacyFingerprints.delete(`${parsed.provider}:${fingerprint}`);

  const { data: duplicate, error: duplicateError } = await db
    .from("marketing_provider_connections")
    .select("id")
    .eq("provider", parsed.provider)
    .eq("credential_fingerprint", fingerprint)
    .maybeSingle();

  if (duplicateError) throw new Error("Não foi possível verificar a credencial desta conta.");
  if (duplicate && duplicate.id !== existing?.id) {
    throw new Error("Esta chave de API já está cadastrada. Edite a conexão existente ou use outra conta.");
  }

  const encryptedKey =
    existing && existing.credential_fingerprint === fingerprint
      ? existing.credential_encrypted
      : await encryptWebhookSecret(db, plainKey);

  if (!encryptedKey) {
    throw new Error("A cifra do servidor está indisponível; a chave não foi gravada.");
  }

  const nowIso = new Date().toISOString();
  const shouldValidateNow =
    parsed.syncNow !== undefined ? parsed.syncNow : parsed.validateNow;

  // Se o escopo era restrito e diminuiu, desativa imediatamente os grants das empresas removidas
  if (existing && scopeMode === "selected") {
    const allowedSet = new Set(allowedOrganizationIds);
    const { data: currentGrants } = await db
      .from("marketing_destination_grants")
      .select("id, organization_id")
      .eq("connection_id", existing.id)
      .eq("enabled", true);

    for (const g of (currentGrants ?? []) as Array<{ id: string; organization_id: string }>) {
      if (!allowedSet.has(g.organization_id)) {
        await db
          .from("marketing_destination_grants")
          .update({ enabled: false, updated_at: nowIso })
          .eq("id", g.id)
          .eq("organization_id", g.organization_id);
      }
    }
  }

  if (!shouldValidateNow) {
    const existingDestsCount = existing
      ? (
          (
            await db
              .from("marketing_remote_destinations")
              .select("id")
              .eq("connection_id", existing.id)
              .eq("remote_status", "ACTIVE")
          ).data ?? []
        ).length
      : 0;

    const state = resolveConnectionLifecycleState({
      enabled: parsed.enabled,
      validated: false,
      activeDestinationsCount: existingDestsCount,
      previousState:
        existing && existing.credential_fingerprint === fingerprint
          ? existing.connection_state
          : null,
    });

    let savedConn: ProviderConnectionRow;
    if (existing) {
      const { data: updated, error: updErr } = await db
        .from("marketing_provider_connections")
        .update({
          label: parsed.label,
          credential_encrypted: encryptedKey,
          credential_fingerprint: fingerprint,
          key_last4: last4,
          connection_state: state,
          scope_mode: scopeMode,
          allowed_organization_ids: allowedOrganizationIds,
          enabled: parsed.enabled,
          updated_at: nowIso,
        })
        .eq("id", existing.id)
        .select("*")
        .single();
      if (updErr || !updated) throw new Error("Não foi possível atualizar a conexão.");
      savedConn = updated as ProviderConnectionRow;
    } else {
      const { data: inserted, error: insErr } = await db
        .from("marketing_provider_connections")
        .insert({
          id: parsed.id ?? randomUUID(),
          provider: parsed.provider,
          label: parsed.label,
          credential_encrypted: encryptedKey,
          credential_fingerprint: fingerprint,
          key_last4: last4,
          connection_state: state,
          scope_mode: scopeMode,
          allowed_organization_ids: allowedOrganizationIds,
          enabled: parsed.enabled,
          created_by: actorUserId,
          updated_at: nowIso,
        })
        .select("*")
        .single();
      if (insErr || !inserted) throw new Error("Não foi possível gravar a conexão.");
      savedConn = inserted as ProviderConnectionRow;
    }

    const { data: destRows } = await db
      .from("marketing_remote_destinations")
      .select("*")
      .eq("connection_id", savedConn.id);

    const mappedDests = ((destRows ?? []) as RemoteDestinationRow[]).map((r) =>
      toDiscoveredRemoteDestination(r, savedConn.label),
    );
    const activeCount = mappedDests.filter((d) => d.remoteStatus === "ACTIVE").length;

    return {
      connection: toSafeProviderConnection(savedConn, activeCount),
      destinations: mappedDests,
      autoGrantedCount: 0,
    };
  }

  // Persiste inicialmente (ou atualiza metadados) e em seguida valida/sincroniza contra a API
  let baseConn: ProviderConnectionRow;
  if (existing) {
    const { data: updated, error: updErr } = await db
      .from("marketing_provider_connections")
      .update({
        label: parsed.label,
        credential_encrypted: encryptedKey,
        credential_fingerprint: fingerprint,
        key_last4: last4,
        scope_mode: scopeMode,
        allowed_organization_ids: allowedOrganizationIds,
        enabled: parsed.enabled,
        updated_at: nowIso,
      })
      .eq("id", existing.id)
      .select("*")
      .single();
    if (updErr || !updated) throw new Error("Não foi possível atualizar a conexão.");
    baseConn = updated as ProviderConnectionRow;
  } else {
    const { data: inserted, error: insErr } = await db
      .from("marketing_provider_connections")
      .insert({
        id: parsed.id ?? randomUUID(),
        provider: parsed.provider,
        label: parsed.label,
        credential_encrypted: encryptedKey,
        credential_fingerprint: fingerprint,
        key_last4: last4,
        connection_state: parsed.enabled ? "key_saved" : "disabled",
        scope_mode: scopeMode,
        allowed_organization_ids: allowedOrganizationIds,
        enabled: parsed.enabled,
        created_by: actorUserId,
        updated_at: nowIso,
      })
      .select("*")
      .single();
    if (insErr || !inserted) throw new Error("Não foi possível gravar a conexão.");
    baseConn = inserted as ProviderConnectionRow;
  }

  return syncProviderConnectionWithPlainKey(db, baseConn, plainKey, actorUserId);
}

async function syncProviderConnectionWithPlainKey(
  db: SupabaseClient,
  connection: ProviderConnectionRow,
  plainKey: string,
  actorUserId: string | null,
): Promise<SaveOrSyncConnectionResult> {
  const nowIso = new Date().toISOString();

  const validation =
    connection.provider === "zernio"
      ? await validateZernioCredential(plainKey)
      : await validateMatonCredential(plainKey);

  if (!validation.valid) {
    const nextState = resolveConnectionLifecycleState({
      enabled: connection.enabled,
      isInvalid: true,
      activeDestinationsCount: 0,
    });

    const { data: updated, error: updErr } = await db
      .from("marketing_provider_connections")
      .update({
        connection_state: nextState,
        last_validated_at: nowIso,
        last_error: validation.error ?? "Credencial inválida.",
        updated_at: nowIso,
      })
      .eq("id", connection.id)
      .select("*")
      .single();

    if (updErr || !updated) {
      throw new Error("Não foi possível registrar o diagnóstico da conexão.");
    }
    const updatedRow = updated as ProviderConnectionRow;

    const { data: existingDests } = await db
      .from("marketing_remote_destinations")
      .select("*")
      .eq("connection_id", connection.id);

    const mapped = ((existingDests ?? []) as RemoteDestinationRow[]).map((r) =>
      toDiscoveredRemoteDestination(r, updatedRow.label),
    );

    return {
      connection: toSafeProviderConnection(updatedRow, 0),
      destinations: mapped,
      autoGrantedCount: 0,
    };
  }

  const persisted = await persistDiscoveredDestinationsAndAutoGrants(
    db,
    connection,
    validation.destinations,
    actorUserId,
  );

  const nextState = resolveConnectionLifecycleState({
    enabled: connection.enabled,
    validated: true,
    activeDestinationsCount: persisted.activeCount,
    hasPublishVerifiedDestination: persisted.hasPublishVerified,
    previousState: connection.connection_state,
  });

  const { data: syncedConn, error: syncErr } = await db
    .from("marketing_provider_connections")
    .update({
      connection_state: nextState,
      remote_team_or_account: validation.remoteAccountInfo,
      last_validated_at: nowIso,
      last_synced_at: nowIso,
      last_error: null,
      updated_at: nowIso,
    })
    .eq("id", connection.id)
    .select("*")
    .single();

  if (syncErr || !syncedConn) {
    throw new Error("Não foi possível concluir a atualização da conexão sincronizada.");
  }

  const finalConn = syncedConn as ProviderConnectionRow;
  const mappedDests = persisted.rows.map((r) => toDiscoveredRemoteDestination(r, finalConn.label));

  return {
    connection: toSafeProviderConnection(finalConn, persisted.activeCount),
    destinations: mappedDests,
    autoGrantedCount: persisted.autoGrantedCount,
  };
}

export async function syncProviderConnection(
  connectionId: string,
  options?: StoreActorOptions,
): Promise<SaveOrSyncConnectionResult> {
  const db = getDb(options?.db);
  const actorUserId = options?.actorUserId ?? null;


  const { data: found, error } = await db
    .from("marketing_provider_connections")
    .select("*")
    .eq("id", connectionId)
    .maybeSingle();

  if (error || !found) {
    throw new Error("Conexão de Marketing não encontrada para sincronizar.");
  }

  const connection = found as ProviderConnectionRow;
  assertConnectionManagementScope(connection, options);
  const plainKey = await decryptWebhookSecret(db, connection.credential_encrypted);
  if (!plainKey || !plainKey.trim()) {
    throw new Error(
      "Não foi possível abrir a credencial cifrada desta conexão. Cadastre a chave novamente.",
    );
  }

  try {
    return await syncProviderConnectionWithPlainKey(db, connection, plainKey, actorUserId);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Falha ao sincronizar contas com o provedor.";
    await db
      .from("marketing_provider_connections")
      .update({
        last_error: message,
        updated_at: new Date().toISOString(),
      })
      .eq("id", connection.id);
    throw err;
  }
}

export async function toggleProviderConnection(
  connectionId: string,
  enabled: boolean,
  options?: StoreActorOptions,
): Promise<SafeProviderConnection> {
  const db = getDb(options?.db);

  const { data: found, error } = await db
    .from("marketing_provider_connections")
    .select("*")
    .eq("id", connectionId)
    .maybeSingle();

  if (error || !found) {
    throw new Error("Conexão de Marketing não encontrada.");
  }
  const connection = found as ProviderConnectionRow;

  const { data: destRowsData } = await db
    .from("marketing_remote_destinations")
    .select("remote_status, publish_verified_at")
    .eq("connection_id", connectionId);

  const destRows = (destRowsData ?? []) as Array<{
    remote_status: string;
    publish_verified_at: string | null;
  }>;
  const activeCount = destRows.filter((d) => d.remote_status === "ACTIVE").length;
  const hasVerified = destRows.some(
    (d) => d.remote_status === "ACTIVE" && Boolean(d.publish_verified_at),
  );

  const nextState = resolveConnectionLifecycleState({
    enabled,
    isInvalid: enabled && connection.connection_state === "invalid",
    validated: Boolean(connection.last_validated_at),
    activeDestinationsCount: activeCount,
    hasPublishVerifiedDestination: hasVerified,
    previousState: connection.connection_state === "disabled" ? null : connection.connection_state,
  });

  const { data: updated, error: updErr } = await db
    .from("marketing_provider_connections")
    .update({
      enabled,
      connection_state: nextState,
      updated_at: new Date().toISOString(),
    })
    .eq("id", connectionId)
    .select("*")
    .single();

  if (updErr || !updated) {
    throw new Error("Não foi possível atualizar o estado da conexão.");
  }

  return toSafeProviderConnection(updated as ProviderConnectionRow, activeCount);
}

export async function deleteProviderConnection(
  connectionId: string,
  options?: StoreActorOptions,
): Promise<{ deleted: true; id: string }> {
  const db = getDb(options?.db);

  const { data: found, error: findErr } = await db
    .from("marketing_provider_connections")
    .select("id, provider, credential_fingerprint")
    .eq("id", connectionId)
    .maybeSingle();

  if (findErr || !found) {
    throw new Error("Conexão de Marketing não encontrada.");
  }

  const pairKey = `${found.provider as string}:${found.credential_fingerprint as string}`;
  dismissedLegacyFingerprints.add(pairKey);

  // Remove também eventual registro espelhado legado em platform_config
  try {
    await db.from("platform_config").delete().eq("chave", recordKey(connectionId));
  } catch {
    // best-effort
  }

  const { error: delErr } = await db
    .from("marketing_provider_connections")
    .delete()
    .eq("id", connectionId);

  if (delErr) {
    throw new Error("Não foi possível excluir a conexão de Marketing.");
  }

  return { deleted: true, id: connectionId };
}

/**
 * Promove o destino remoto e sua conexão contratante para o estado `publish_verified`
 * após confirmação real de publicação bem-sucedida.
 */
export async function markDestinationPublishVerified(
  connectionId: string,
  remoteDestinationId: string,
  options?: { db?: SupabaseClient; verifiedAt?: string },
): Promise<void> {
  const db = getDb(options?.db);
  const ts = options?.verifiedAt ?? new Date().toISOString();

  await db
    .from("marketing_remote_destinations")
    .update({
      publish_verified_at: ts,
      health_status: "healthy",
      updated_at: ts,
    })
    .eq("connection_id", connectionId)
    .eq("remote_destination_id", remoteDestinationId);

  const { data: conn } = await db
    .from("marketing_provider_connections")
    .select("id, enabled")
    .eq("id", connectionId)
    .maybeSingle();

  if (conn && conn.enabled) {
    await db
      .from("marketing_provider_connections")
      .update({
        connection_state: "publish_verified",
        last_error: null,
        updated_at: ts,
      })
      .eq("id", connectionId);
  }
}

// ============================================================================
// PERMISSÕES GRANULARES POR DESTINO E POR EMPRESA (GRANTS)
// ============================================================================

export class MarketingGrantDenied extends Error {
  constructor() {
    super("A autorização deste destino exige uma conta válida da empresa ativa.");
  }
}

/** A relação entre a concessão e a conta vem do banco, nunca do formulário. */
export async function grantMarketingDestination(
  db: SupabaseClient,
  guard: { organizationId: string; isPlatformAdmin: boolean; actorUserId: string },
  input: {
    destinationUuid: string;
    brandId?: string | null;
    enabled?: boolean;
    isPreferredProvider?: boolean;
    minRole?: "agent" | "manager" | "admin";
    allowedUserIds?: string[] | null;
    nativeTargetOverride?: string | null;
  },
  resolveTelegramLive = false,
): Promise<DestinationGrantRow> {
  const { organizationId, isPlatformAdmin, actorUserId } = guard;
  const { data: dest, error } = await db.from("marketing_remote_destinations")
    .select("id, connection_id, remote_destination_id")
    .eq("id", input.destinationUuid)
    .maybeSingle();
  if (error) throw new Error("Não foi possível conferir o destino.");
  if (!dest) throw new MarketingGrantDenied();
  if (input.brandId) {
    const brand = await db.from("marketing_brands")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("id", input.brandId)
      .maybeSingle();
    if (brand.error) throw new Error("Não foi possível conferir a marca.");
    if (!brand.data) throw new MarketingGrantDenied();
  }
  const users = [...new Set(input.allowedUserIds ?? [])];
  if (users.length) {
    const members = await db.from("user_organizations")
      .select("user_id")
      .eq("organization_id", organizationId)
      .is("revoked_at", null)
      .in("user_id", users);
    if (members.error) throw new Error("Não foi possível conferir os membros da empresa.");
    const valid = new Set((members.data ?? []).map((m) => m.user_id as string));
    if (!users.every((id) => valid.has(id))) throw new MarketingGrantDenied();
  }
  return upsertDestinationGrant({
    ...input,
    organizationId,
    connectionId: dest.connection_id as string,
    destinationUuid: dest.id as string,
    remoteDestinationId: dest.remote_destination_id as string,
  }, {
    db,
    actorUserId,
    actorGuard: { organizationId, isPlatformAdmin },
    resolveTelegramLive,
  });
}


export async function upsertDestinationGrant(
  rawInput: DestinationGrantInput,
  options?: StoreActorOptions & { resolveTelegramLive?: boolean },
): Promise<DestinationGrantRow> {
  const input = destinationGrantInputSchema.parse(rawInput);
  const db = getDb(options?.db);
  const actorUserId = options?.actorUserId ?? null;

  await assertOrganizationActive(db, input.organizationId);

  const { data: connData, error: connErr } = await db
    .from("marketing_provider_connections")
    .select("*")
    .eq("id", input.connectionId)
    .maybeSingle();

  if (connErr || !connData) {
    throw new Error("Conexão contratante não encontrada.");
  }
  const connection = connData as ProviderConnectionRow;

  const guard = options?.actorGuard;
  if (guard && (guard.organizationId !== input.organizationId ||
      (!guard.isPlatformAdmin && (connection.scope_mode !== "selected" ||
        connection.allowed_organization_ids.length !== 1 ||
        connection.allowed_organization_ids[0] !== input.organizationId)))) {
    throw new MarketingGrantDenied();
  }
  if (guard && input.enabled && (!connection.enabled || connection.connection_state === "disabled")) {
    throw new MarketingGrantDenied();
  }
  const orgAllowedInScope =
    connection.scope_mode === "all" ||
    connection.allowed_organization_ids.includes(input.organizationId);

  if (!orgAllowedInScope) {
    if (guard) throw new MarketingGrantDenied();
    throw new Error(
      "Esta empresa não faz parte do escopo permitido desta conexão. Adicione a empresa na conexão antes de liberar destinos.",
    );
  }

  let destQuery = db
    .from("marketing_remote_destinations")
    .select("*")
    .eq("connection_id", connection.id);

  if (input.destinationUuid) {
    destQuery = destQuery.eq("id", input.destinationUuid);
  } else if (input.remoteDestinationId) {
    destQuery = destQuery.eq("remote_destination_id", input.remoteDestinationId);
  }

  const { data: destData, error: destErr } = await destQuery.maybeSingle();
  if (destErr || !destData) {
    throw new Error(
      "Destino social não encontrado nesta conexão. Sincronize a conexão primeiro.",
    );
  }
  const destination = destData as RemoteDestinationRow;

  if (destination.provider !== connection.provider ||
      (input.remoteDestinationId && input.remoteDestinationId !== destination.remote_destination_id)) {
    throw new Error("O destino não corresponde à conexão.");
  }

  let resolvedTargetOverride = input.nativeTargetOverride?.trim() || null;

  if (
    connection.provider === "maton" &&
    destination.network === "telegram" &&
    resolvedTargetOverride &&
    options?.resolveTelegramLive &&
    destination.remote_connection_ref
  ) {
    const plainKey = await decryptWebhookSecret(db, connection.credential_encrypted);
    if (!plainKey) {
      throw new Error("Não foi possível decifrar a chave Maton para validar o canal Telegram.");
    }
    const resolvedChat = await resolveMatonTelegramChat(
      plainKey,
      destination.remote_connection_ref,
      resolvedTargetOverride,
    );
    resolvedTargetOverride = resolvedChat.chatId;
  }

  const nowIso = new Date().toISOString();
  const allowedUsers =
    input.allowedUserIds && input.allowedUserIds.length > 0
      ? [...new Set(input.allowedUserIds)]
      : null;

  const { data: savedGrant, error: grantErr } = await db
    .from("marketing_destination_grants")
    .upsert(
      {
        organization_id: input.organizationId,
        connection_id: connection.id,
        destination_uuid: destination.id,
        remote_destination_id: destination.remote_destination_id,
        ...(input.brandId !== undefined ? { brand_id: input.brandId } : {}),
        // A criação usa o padrão da tabela. Em uma edição parcial via API ou painel,
        // nenhuma opção ausente pode reativar o destino ou reduzir o papel exigido.
        ...(!guard || rawInput.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(!guard || rawInput.isPreferredProvider !== undefined
          ? { is_preferred_provider: input.isPreferredProvider }
          : {}),
        ...(!guard || rawInput.minRole !== undefined ? { min_role: input.minRole } : {}),
        // O formulário comum não edita pessoas. No conflito o banco só deve
        // atualizar as colunas enviadas. Omissão preserva a lista já gravada.
        ...(input.allowedUserIds !== undefined ? { allowed_user_ids: allowedUsers } : {}),
        ...(input.nativeTargetOverride !== undefined ? { native_target_override: resolvedTargetOverride } : {}),
        granted_by: actorUserId,
        updated_at: nowIso,
      },
      { onConflict: "organization_id,destination_uuid" },
    )
    .select("*")
    .single();

  if (grantErr || !savedGrant) {
    throw new Error("Não foi possível gravar a permissão deste destino para a empresa.");
  }

  return savedGrant as DestinationGrantRow;
}

export async function revokeDestinationGrant(
  organizationId: string,
  grantIdOrRemoteDestinationId: string,
  options?: StoreActorOptions & { connectionId?: string },
): Promise<{ revoked: true; grantId: string }> {
  const db = getDb(options?.db);
  if (!organizationId || !grantIdOrRemoteDestinationId.trim()) {
    throw new Error("Informe a empresa e o destino cuja permissão deve ser revogada.");
  }

  const target = grantIdOrRemoteDestinationId.trim();
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target);
  const nowIso = new Date().toISOString();

  let matchedGrant: { id: string } | null = null;

  if (isUuid) {
    const { data: byGrantId } = await db
      .from("marketing_destination_grants")
      .update({ enabled: false, updated_at: nowIso })
      .eq("organization_id", organizationId)
      .eq("id", target)
      .select("id")
      .maybeSingle();

    if (byGrantId?.id) {
      matchedGrant = { id: byGrantId.id as string };
    } else {
      const { data: byDestUuid } = await db
        .from("marketing_destination_grants")
        .update({ enabled: false, updated_at: nowIso })
        .eq("organization_id", organizationId)
        .eq("destination_uuid", target)
        .select("id")
        .maybeSingle();

      if (byDestUuid?.id) {
        matchedGrant = { id: byDestUuid.id as string };
      }
    }
  }

  if (!matchedGrant) {
    let q = db
      .from("marketing_destination_grants")
      .update({ enabled: false, updated_at: nowIso })
      .eq("organization_id", organizationId)
      .eq("remote_destination_id", target);

    if (options?.connectionId) {
      q = q.eq("connection_id", options.connectionId);
    }

    const { data: byRemoteId } = await q.select("id");
    const first = (byRemoteId as Array<{ id: string }> | null)?.[0];
    if (first?.id) {
      matchedGrant = { id: first.id };
    }
  }

  if (!matchedGrant) {
    throw new Error("Permissão de destino não encontrada para esta empresa.");
  }

  return { revoked: true, grantId: matchedGrant.id };
}

export async function listDestinationGrantsForOrg(
  organizationId: string,
  options?: { db?: SupabaseClient; includeDisabled?: boolean },
): Promise<DestinationGrantRow[]> {
  const db = getDb(options?.db);

  let query = db
    .from("marketing_destination_grants")
    .select("*")
    .eq("organization_id", organizationId);

  if (!options?.includeDisabled) {
    query = query.eq("enabled", true);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error("Não foi possível consultar as permissões de destinos desta empresa.");
  }
  return (data ?? []) as DestinationGrantRow[];
}

export async function listDiscoveredDestinations(
  connectionId?: string,
  options?: { db?: SupabaseClient },
): Promise<DiscoveredRemoteDestination[]> {
  const db = getDb(options?.db);

  let connQuery = db.from("marketing_provider_connections").select("id, label");
  if (connectionId) connQuery = connQuery.eq("id", connectionId);
  const { data: conns, error: connErr } = await connQuery;
  if (connErr) {
    throw new Error("Não foi possível carregar as conexões de Marketing.");
  }

  const labelByConn = new Map<string, string>(
    ((conns ?? []) as Array<{ id: string; label: string }>).map((c) => [c.id, c.label]),
  );
  if (labelByConn.size === 0) return [];

  let destQuery = db.from("marketing_remote_destinations").select("*");
  if (connectionId) destQuery = destQuery.eq("connection_id", connectionId);
  const { data: dests, error: destErr } = await destQuery;
  if (destErr) {
    throw new Error("Não foi possível carregar os destinos remotos descobertos.");
  }

  return ((dests ?? []) as RemoteDestinationRow[]).map((row) =>
    toDiscoveredRemoteDestination(row, labelByConn.get(row.connection_id) ?? row.provider),
  );
}

// ============================================================================
// LEITURA ISOLADA DE DESTINOS AUTORIZADOS POR EMPRESA E ATOR + DUPLICIDADE
// ============================================================================

export async function listAuthorizedDestinationsForOrg(
  organizationId: string,
  options?: {
    userId?: string;
    userRole?: Role;
    brandId?: string;
    db?: SupabaseClient;
  },
): Promise<AuthorizedDestination[]> {
  const db = getDb(options?.db);
  if (!organizationId || !organizationId.trim()) return [];

  const { data: org, error: orgError } = await db
    .from("organizations")
    .select("status")
    .eq("id", organizationId)
    .maybeSingle();

  if (orgError) throw new Error("Não foi possível confirmar a empresa ativa.");
  if (!org || !ehOperante(org.status)) {
    return [];
  }


  const { data: grantsData, error: grantsErr } = await db
    .from("marketing_destination_grants")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("enabled", true);

  if (grantsErr || !grantsData) throw new Error("Não foi possível consultar as permissões de destinos desta empresa.");
  if (grantsData.length === 0) {
    return [];
  }

  const grants = grantsData as DestinationGrantRow[];
  const connectionIds = [...new Set(grants.map((g) => g.connection_id))];
  const destinationUuids = [...new Set(grants.map((g) => g.destination_uuid))];

  const [{ data: connsData, error: connsErr }, { data: destsData, error: destsErr }] =
    await Promise.all([
      db.from("marketing_provider_connections").select("*").in("id", connectionIds),
      db.from("marketing_remote_destinations").select("*").in("id", destinationUuids),
    ]);

  if (connsErr || destsErr) {
    throw new Error("Não foi possível carregar os destinos sociais autorizados da empresa.");
  }

  const connById = new Map<string, ProviderConnectionRow>(
    ((connsData ?? []) as ProviderConnectionRow[]).map((c) => [c.id, c]),
  );
  const destById = new Map<string, RemoteDestinationRow>(
    ((destsData ?? []) as RemoteDestinationRow[]).map((d) => [d.id, d]),
  );

  const authorizedItems: AuthorizedDestination[] = [];

  for (const grant of grants) {
    if (!grant.enabled || grant.organization_id !== organizationId) continue;
    if (options?.brandId && grant.brand_id !== null && grant.brand_id !== options.brandId) {
      continue;
    }

    const conn = connById.get(grant.connection_id);
    if (!conn) continue;
    if (!isConnectionAuthorizedForOrg(conn, organizationId)) continue;
    if (conn.connection_state === "disabled" || conn.connection_state === "invalid") continue;

    const dest = destById.get(grant.destination_uuid);
    if (!dest || dest.connection_id !== conn.id || dest.provider !== conn.provider || dest.remote_destination_id !== grant.remote_destination_id) continue;
    if (dest.remote_status !== "ACTIVE") continue;

    if (
      !isGrantAuthorizedForActor(grant, {
        userId: options?.userId,
        userRole: options?.userRole,
      })
    ) {
      continue;
    }

    const baseDiscovered = toDiscoveredRemoteDestination(dest, conn.label);

    const effectiveCanonicalKey =
      baseDiscovered.canonicalIdentityKey ??
      (dest.provider === "maton" &&
      dest.network === "telegram" &&
      grant.native_target_override
        ? resolveCanonicalSocialIdentity({
            provider: "maton",
            network: "telegram",
            accountType: "channel",
            chatId: grant.native_target_override,
          })
        : null);

    authorizedItems.push({
      ...baseDiscovered,
      canonicalIdentityKey: effectiveCanonicalKey,
      grantId: grant.id,
      organizationId: grant.organization_id,
      brandId: grant.brand_id,
      grantEnabled: grant.enabled,
      isPreferredProvider: grant.is_preferred_provider,
      minRole: grant.min_role,
      allowedUserIds: grant.allowed_user_ids ? [...grant.allowed_user_ids] : null,
      nativeTargetOverride: grant.native_target_override,
      connectionEnabled: conn.enabled,
      connectionState: conn.connection_state,
      duplicateIdentityWarning: null,
    });
  }

  return attachDuplicateIdentityWarnings(authorizedItems);
}

// ============================================================================
// REVALIDAÇÃO SERVIDOR-A-SERVIDOR E DECIFRAGEM JUST-IN-TIME PARA PUBLICAÇÃO
// ============================================================================

/**
 * Revalida no servidor, imediatamente antes de qualquer uso da credencial:
 *  1. Empresa ativa (`organizations.status === 'active'`);
 *  2. Conexão existente, habilitada (`enabled = true`), saudável (não `invalid`/`disabled`)
 *     e autorizada para `organizationId` (`scope_mode` / `allowed_organization_ids`);
 *  3. Destino remoto pertencente à conexão e `ACTIVE`;
 *  4. Grant explícito ativo (`marketing_destination_grants.enabled = true`) para a empresa
 *     (bloqueando disparos agendados cujo grant ou conexão tenha sido revogado depois!);
 *  5. Papel mínimo (`min_role`) e lista `allowed_user_ids` quando `actorContext` é informado.
 */
export async function getDecryptedConnectionForAuthorizedTarget(
  organizationId: string,
  connectionId: string,
  remoteDestinationId: string,
  actorContext?: AuthorizedTargetActorContext,
): Promise<DecryptedAuthorizedTarget> {
  const db = getDb(actorContext?.db);

  await assertOrganizationActive(db, organizationId);

  const { data: connData, error: connErr } = await db
    .from("marketing_provider_connections")
    .select("*")
    .eq("id", connectionId)
    .maybeSingle();

  if (connErr || !connData) {
    throw new Error("Conexão de Marketing não encontrada.");
  }
  const conn = connData as ProviderConnectionRow;

  if (!conn.enabled || conn.connection_state === "disabled") {
    throw new Error("Esta conexão de Marketing foi desativada.");
  }
  if (conn.connection_state === "invalid") {
    throw new Error("A credencial desta conexão está inválida. Atualize a chave antes de publicar.");
  }
  if (!isConnectionAuthorizedForOrg(conn, organizationId)) {
    throw new Error("Conexão não autorizada para esta empresa.");
  }

  const { data: destData, error: destErr } = await db
    .from("marketing_remote_destinations")
    .select("*")
    .eq("connection_id", connectionId)
    .eq("remote_destination_id", remoteDestinationId)
    .maybeSingle();

  if (destErr || !destData) {
    throw new Error("Destino social não encontrado nesta conexão. Sincronize a conexão.");
  }
  const dest = destData as RemoteDestinationRow;

  if (dest.remote_status !== "ACTIVE") {
    throw new Error("Destino social desconectado ou inativo no provedor.");
  }

  const { data: grantData, error: grantErr } = await db
    .from("marketing_destination_grants")
    .select("*")
    .eq("organization_id", organizationId)
    .eq("destination_uuid", dest.id)
    .maybeSingle();

  if (grantErr || !grantData) {
    throw new Error("Este destino social não foi liberado para uso nesta empresa.");
  }
  const grant = grantData as DestinationGrantRow;

  if (!grant.enabled || grant.organization_id !== organizationId || grant.connection_id !== connectionId ||
      grant.remote_destination_id !== remoteDestinationId || dest.provider !== conn.provider) {
    throw new Error(
      "A permissão de uso deste destino social foi revogada para esta empresa.",
    );
  }

  if (
    actorContext &&
    (actorContext.userRole !== undefined || actorContext.userId !== undefined)
  ) {
    if (
      !isGrantAuthorizedForActor(grant, {
        userId: actorContext.userId,
        userRole: actorContext.userRole,
      })
    ) {
      throw new Error("Seu usuário ou papel não tem permissão para operar este destino social.");
    }
  }

  const plainKey = await decryptWebhookSecret(db, conn.credential_encrypted);
  if (!plainKey || !plainKey.trim()) {
    throw new Error("Credencial indisponível no cofre do servidor. Atualize a conexão.");
  }

  const baseDiscovered = toDiscoveredRemoteDestination(dest, conn.label);
  const effectiveCanonicalKey =
    baseDiscovered.canonicalIdentityKey ??
    (dest.provider === "maton" &&
    dest.network === "telegram" &&
    grant.native_target_override
      ? resolveCanonicalSocialIdentity({
          provider: "maton",
          network: "telegram",
          accountType: "channel",
          chatId: grant.native_target_override,
        })
      : null);

  const authorizedDest: AuthorizedDestination = {
    ...baseDiscovered,
    canonicalIdentityKey: effectiveCanonicalKey,
    grantId: grant.id,
    organizationId: grant.organization_id,
    brandId: grant.brand_id,
    grantEnabled: grant.enabled,
    isPreferredProvider: grant.is_preferred_provider,
    minRole: grant.min_role,
    allowedUserIds: grant.allowed_user_ids ? [...grant.allowed_user_ids] : null,
    nativeTargetOverride: grant.native_target_override,
    connectionEnabled: conn.enabled,
    connectionState: conn.connection_state,
    duplicateIdentityWarning: null,
  };

  return {
    connectionId: conn.id,
    provider: conn.provider,
    apiKey: plainKey.trim(),
    key: plainKey.trim(),
    connectionLabel: conn.label,
    connectionState: conn.connection_state,
    grantId: grant.id,
    nativeTargetOverride: grant.native_target_override,
    destination: authorizedDest,
  };
}

// ============================================================================
// CONSULTAS SEGURAS DE CONEXÕES E EXPORTS RETROCOMPATÍVEIS
// ============================================================================

export interface MarketingAccountsViewer {
  organizationId: string;
  userId: string;
  userRole: Role;
  isPlatformAdmin: boolean;
}

/**
 * A conta de um provedor pode atender várias empresas. A permissão de descobrir
 * os destinos da conta inteira é da plataforma, ou do administrador da única
 * empresa a que a conexão foi dedicada. Nos outros casos vale a concessão exata.
 */
export async function loadMarketingAccounts(db: SupabaseClient, viewer: MarketingAccountsViewer) {
  const { organizationId, userId, userRole, isPlatformAdmin } = viewer;
  await assertOrganizationActive(db, organizationId);
  const erro = "Não foi possível confirmar as contas de Marketing desta empresa.";
  const { data, error } = await db
    .from("marketing_destination_grants")
    .select("id, organization_id, connection_id, destination_uuid, remote_destination_id, brand_id, enabled, is_preferred_provider, min_role, allowed_user_ids, native_target_override")
    .eq("organization_id", organizationId);
  if (error || !data) throw new Error(erro);
  const grants = (data as DestinationGrantRow[]).filter((row) =>
    row.organization_id === organizationId &&
    (isPlatformAdmin || userRole === "admin" || isGrantAuthorizedForActor(row, { userId, userRole })),
  );
  const porDestino = new Map(grants.map((row) => [row.destination_uuid, row]));
  const concedidas = [...new Set(grants.map((row) => row.connection_id))];

  // A projeção não inclui o segredo cifrado, a impressão digital ou diagnósticos do provedor.
  const colunas = "id, provider, label, connection_state, enabled, scope_mode, allowed_organization_ids, last_validated_at, last_synced_at, created_at";
  const consulta = () => db.from("marketing_provider_connections").select(colunas);
  const consultas = isPlatformAdmin ? [consulta()] : [
    ...(concedidas.length ? [consulta().in("id", concedidas)] : []),
    ...(userRole === "admin" ? [consulta().eq("scope_mode", "selected").contains("allowed_organization_ids", [organizationId])] : []),
  ];
  const conexoes = new Map<string, ProviderConnectionRow>();
  const descoberta = new Set<string>();
  for (const res of await Promise.all(consultas)) {
    if (res.error || !res.data) throw new Error(erro);
    for (const c of res.data as unknown as ProviderConnectionRow[]) {
      const ids = c.allowed_organization_ids ?? [];
      const dedicada = c.scope_mode === "selected" && ids.length === 1 && ids[0] === organizationId;
      if (c.scope_mode !== "all" && !(c.scope_mode === "selected" && ids.includes(organizationId))) continue;
      if (isPlatformAdmin || (userRole === "admin" && dedicada)) descoberta.add(c.id);
      else if (!concedidas.includes(c.id)) continue;
      conexoes.set(c.id, c);
    }
  }

  const ids = grants.filter((g) => conexoes.has(g.connection_id) && !descoberta.has(g.connection_id)).map((g) => g.destination_uuid);
  const destinos = () => db.from("marketing_remote_destinations").select(
    "id, connection_id, provider, remote_destination_id, remote_connection_ref, network, account_type, display_name, handle, native_platform_id, canonical_identity_key, remote_status, health_status, granted_scopes, missing_scopes, publish_verified_at, synced_at",
  ).order("display_name", { ascending: true });
  const lotes = await Promise.all([
    ...(ids.length ? [destinos().in("id", ids)] : []),
    ...(descoberta.size ? [destinos().in("connection_id", [...descoberta])] : []),
  ]);

  const remoteDestinations: DiscoveredRemoteDestination[] = [];
  const authorized: AuthorizedDestination[] = [];
  const grantsAtuais = new Set<string>();
  const contagens = new Map<string, number>();
  for (const lote of lotes) {
    if (lote.error || !lote.data) throw new Error(erro);
    for (const item of lote.data as RemoteDestinationRow[]) {
      const conn = conexoes.get(item.connection_id);
      if (!conn || conn.provider !== item.provider) continue;
      const row = porDestino.get(item.id);
      const grant = row?.connection_id === item.connection_id && row.remote_destination_id === item.remote_destination_id ? row : null;
      if (!grant && !descoberta.has(item.connection_id)) continue;
      if (grant) grantsAtuais.add(item.id);
      const destino = toDiscoveredRemoteDestination(item, conn.label);
      remoteDestinations.push(destino);
      contagens.set(conn.id, (contagens.get(conn.id) ?? 0) + 1);
      authorized.push({
        ...destino,
        grantId: grant?.id ?? item.id,
        organizationId,
        brandId: grant?.brand_id ?? null,
        grantEnabled: grant?.enabled === true,
        isPreferredProvider: grant?.is_preferred_provider === true,
        minRole: grant?.min_role ?? "manager",
        allowedUserIds: grant?.allowed_user_ids ?? null,
        nativeTargetOverride: grant?.native_target_override ?? null,
        connectionEnabled: conn.enabled,
        connectionState: conn.connection_state,
        duplicateIdentityWarning: null,
      });
    }
  }
  const connections = [...conexoes.values()]
    .filter((c) => descoberta.has(c.id) || contagens.has(c.id))
    .map((c) => toSafeProviderConnection(
      { ...c, last_error: null, key_last4: "" },
      contagens.get(c.id) ?? 0,
      isPlatformAdmin ? undefined : { maskTenantViewForOrgId: organizationId },
    ));
  return { connections, remoteDestinations, authorizedDestinations: attachDuplicateIdentityWarnings(authorized), grantsAtuais };
}


export async function listSafeMarketingConnections(options?: {
  db?: SupabaseClient;
  organizationId?: string;
  isPlatformAdmin?: boolean;
}): Promise<SafeProviderConnection[]> {
  const db = getDb(options?.db);

  if (!options?.isPlatformAdmin) {
    if (!options?.organizationId) return [];
    return listAuthorizedMarketingConnections(options.organizationId, { db });
  }

  const [{ data: connsData, error: connsErr }, { data: destsData, error: destsErr }] =
    await Promise.all([
      db
        .from("marketing_provider_connections")
        .select("*")
        .order("created_at", { ascending: true }),
      db
        .from("marketing_remote_destinations")
        .select("connection_id, remote_status"),
    ]);

  if (connsErr || destsErr) {
    throw new Error("Não foi possível listar as conexões de Marketing.");
  }

  const activeCountByConn = new Map<string, number>();
  for (const d of (destsData ?? []) as Array<{ connection_id: string; remote_status: string }>) {
    if (d.remote_status !== "ACTIVE") continue;
    activeCountByConn.set(d.connection_id, (activeCountByConn.get(d.connection_id) ?? 0) + 1);
  }

  const rows = (connsData ?? []) as ProviderConnectionRow[];
  return rows.map((row) => toSafeProviderConnection(row, activeCountByConn.get(row.id) ?? 0));
}

export async function listAuthorizedMarketingConnections(
  organizationId: string,
  options?: {
    db?: SupabaseClient;
    userId?: string;
    userRole?: Role;
  },
): Promise<SafeProviderConnection[]> {
  const db = getDb(options?.db);
  const authorizedDests = await listAuthorizedDestinationsForOrg(organizationId, {
    db,
    userId: options?.userId,
    userRole: options?.userRole,
  });

  if (authorizedDests.length === 0) return [];

  const countByConn = new Map<string, number>();
  for (const d of authorizedDests) {
    countByConn.set(d.connectionId, (countByConn.get(d.connectionId) ?? 0) + 1);
  }

  const connIds = [...countByConn.keys()];
  const { data: connsData, error } = await db
    .from("marketing_provider_connections")
    .select("*")
    .in("id", connIds)
    .eq("enabled", true);

  if (error) {
    throw new Error("Não foi possível carregar as conexões autorizadas da empresa.");
  }

  return ((connsData ?? []) as ProviderConnectionRow[])
    .filter((c) => isConnectionAuthorizedForOrg(c, organizationId))
    .map((c) =>
      toSafeProviderConnection(c, countByConn.get(c.id) ?? 0, {
        maskTenantViewForOrgId: organizationId,
      }),
    );
}

export async function getAuthorizedMarketingSecret(
  organizationId: string,
  connectionId: string,
  remoteDestinationId: string,
  actorContext?: AuthorizedTargetActorContext,
): Promise<DecryptedAuthorizedTarget> {
  return getDecryptedConnectionForAuthorizedTarget(
    organizationId,
    connectionId,
    remoteDestinationId,
    actorContext,
  );
}

/**
 * Compatibilidade retroativa com importadores legados (`app/app/marketing/*`, `editorial.ts`).
 * Delega integralmente para as novas tabelas `marketing_provider_connections` e `marketing_remote_destinations`.
 */
export async function readConnections(dbArg?: SupabaseClient): Promise<MarketingConnection[]> {
  const db = getDb(dbArg);

  const { data: connsData, error: connsErr } = await db
    .from("marketing_provider_connections")
    .select("*")
    .order("created_at", { ascending: true });

  if (connsErr) throw new Error("Não foi possível carregar as conexões de Marketing.");

  const conns = (connsData ?? []) as ProviderConnectionRow[];
  if (conns.length === 0) return [];

  const { data: destsData, error: destsErr } = await db
    .from("marketing_remote_destinations")
    .select("*")
    .in(
      "connection_id",
      conns.map((c) => c.id),
    );

  if (destsErr) {
    throw new Error("Não foi possível carregar os destinos de Marketing.");
  }

  const destsByConn = new Map<string, RemoteDestinationRow[]>();
  for (const d of (destsData ?? []) as RemoteDestinationRow[]) {
    const list = destsByConn.get(d.connection_id) ?? [];
    list.push(d);
    destsByConn.set(d.connection_id, list);
  }

  return conns.map((c) => ({
    id: c.id,
    provider: c.provider,
    label: c.label,
    encryptedKey: c.credential_encrypted,
    fingerprint: c.credential_fingerprint,
    last4: c.key_last4,
    access: {
      mode: c.scope_mode,
      organizationIds:
        c.scope_mode === "selected" ? [...c.allowed_organization_ids] : [],
    },
    enabled: c.enabled,
    syncedAt: c.last_synced_at ?? c.updated_at,
    destinations: (destsByConn.get(c.id) ?? []).map((d) => ({
      id: d.remote_destination_id,
      platform: d.network,
      label: d.display_name,
      status: d.remote_status,
      profileId: d.remote_connection_ref,
    })),
  }));
}

export async function saveConnection(
  db: SupabaseClient,
  c: MarketingConnection,
  userId: string,
): Promise<void> {
  const valid = connectionSchema.parse(c);
  const nowIso = new Date().toISOString();
  const activeCount = valid.destinations.filter((d) => d.status === "ACTIVE").length;
  const state = resolveConnectionLifecycleState({
    enabled: valid.enabled,
    validated: Boolean(valid.syncedAt),
    activeDestinationsCount: activeCount,
  });

  const { data: savedConn, error: connErr } = await db
    .from("marketing_provider_connections")
    .upsert(
      {
        id: valid.id,
        provider: valid.provider,
        label: valid.label,
        credential_encrypted: valid.encryptedKey,
        credential_fingerprint: valid.fingerprint,
        key_last4: valid.last4,
        connection_state: state,
        scope_mode: valid.access.mode,
        allowed_organization_ids:
          valid.access.mode === "selected" ? valid.access.organizationIds : [],
        enabled: valid.enabled,
        last_synced_at: valid.syncedAt || nowIso,
        created_by: userId,
        updated_at: nowIso,
      },
      { onConflict: "provider,credential_fingerprint" },
    )
    .select("*")
    .single();

  if (connErr || !savedConn) {
    throw new Error("Não foi possível salvar a conexão.");
  }

  const connRow = savedConn as ProviderConnectionRow;

  const discovered: ProviderDiscoveredDestination[] = valid.destinations.map((d) => ({
    providerId: valid.provider,
    remoteDestinationId: d.id,
    remoteConnectionRef: d.profileId,
    network: d.platform,
    networkLabel: getNetworkLabel(d.platform),
    accountType: "page",
    displayName: d.label,
    handle: null,
    nativePlatformId: null,
    canonicalIdentityKey: null,
    remoteStatus: d.status,
    healthStatus: d.status === "ACTIVE" ? "healthy" : "warning",
    grantedScopes: [],
    missingScopes: [],
    capabilities: findCapabilityEntry(valid.provider, d.platform),
    metadata: { providerTitle: getProviderTitle(valid.provider) },
  }));

  await persistDiscoveredDestinationsAndAutoGrants(db, connRow, discovered, userId);
}

/**
 * Revalida no servidor a permissão da empresa e do grant do destino antes de decifrar a chave.
 */
export async function resolveMarketingDestination(
  db: SupabaseClient,
  organizationId: string,
  connectionId: string,
  destinationId: string,
) {
  const resolved = await getDecryptedConnectionForAuthorizedTarget(
    organizationId,
    connectionId,
    destinationId,
    { db },
  );

  return {
    provider: resolved.provider,
    key: resolved.apiKey,
    grantId: resolved.grantId,
    nativeTargetOverride: resolved.nativeTargetOverride,
    destination: {
      id: resolved.destination.remoteDestinationId,
      platform: resolved.destination.network,
      label: resolved.destination.displayName,
      status: resolved.destination.remoteStatus,
      profileId: resolved.destination.remoteConnectionRef,
      canonicalIdentityKey: resolved.destination.canonicalIdentityKey,
    },
  };
}
