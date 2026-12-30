import { createHash, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { loadAuthUser } from "@/lib/auth/server";
import { escreveComoPlatformAdmin } from "@/lib/auth/types";
import { grantMarketingDestination, loadMarketingAccounts, MarketingGrantDenied } from "@/lib/channels/marketing/store";
import { requireRole } from "@/lib/auth/require-role";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdminEscrita,
} from "@/lib/auth/requirePlatformAdmin";
import {
  type ConnectionLifecycleState,
  getProviderTitle,
  MARKETING_CAPABILITY_MATRIX,
  MARKETING_PROVIDER_CATALOG,
  MARKETING_PROVIDERS,
  type MarketingProviderId,
} from "@/lib/channels/marketing/contracts";
import { discoverDetailedDestinations } from "@/lib/channels/marketing/providers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";

const postAccountsSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save_connection"),
    provider: z.enum(MARKETING_PROVIDERS),
    label: z.string().trim().min(2, "Informe um nome de identificação.").max(120),
    api_key: z.string().trim().min(10, "Informe uma chave de API válida.").max(500),
    scope_mode: z.enum(["all", "selected"]).default("selected"),
    allowed_organization_ids: z.array(z.string().uuid()).max(200).default([]),
  }),
  z.object({
    action: z.literal("sync_connection"),
    connection_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("upsert_grant"),
    destination_uuid: z.string().uuid(),
    brand_id: z.string().uuid().nullable().optional(),
    enabled: z.boolean().optional(),
    is_preferred_provider: z.boolean().optional(),
    min_role: z.enum(["agent", "manager", "admin"]).optional(),
    allowed_user_ids: z.array(z.string().uuid()).max(100).nullable().optional(),
    native_target_override: z.string().trim().max(160).nullable().optional(),
  }),
]);

const patchConnectionSchema = z.object({
  connection_id: z.string().uuid(),
  label: z.string().trim().min(2).max(120).optional(),
  enabled: z.boolean().optional(),
  scope_mode: z.enum(["all", "selected"]).optional(),
  allowed_organization_ids: z.array(z.string().uuid()).max(200).optional(),
});

const deleteAccountsQuerySchema = z.object({
  connection_id: z.string().uuid().optional(),
  grant_id: z.string().uuid().optional(),
});

function normalizeDiscoveredPlatform(rawPlatform: string): { network: string; accountType: string } {
  const lower = rawPlatform.toLowerCase();
  if (lower.includes("facebook")) return { network: "facebook", accountType: "page" };
  if (lower.includes("instagram")) return { network: "instagram", accountType: "business" };
  if (lower.includes("linkedin-community")) return { network: "linkedin", accountType: "organization" };
  if (lower.includes("linkedin")) return { network: "linkedin", accountType: "personal" };
  if (lower.includes("google")) return { network: "googlebusiness", accountType: "location" };
  if (lower.includes("tiktok")) return { network: "tiktok", accountType: "creator" };
  if (lower.includes("youtube")) return { network: "youtube", accountType: "channel" };
  if (lower.includes("telegram")) return { network: "telegram", accountType: "channel" };
  if (lower === "x" || lower.includes("twitter")) return { network: "twitter", accountType: "user" };
  if (lower.includes("threads")) return { network: "threads", accountType: "user" };
  if (lower.includes("pinterest")) return { network: "pinterest", accountType: "board" };
  if (lower.includes("bluesky")) return { network: "bluesky", accountType: "user" };
  return { network: lower, accountType: "page" };
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_accounts",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const isPlatformAdmin = escreveComoPlatformAdmin(authz.user) && !authz.user.support;
  try {
    const bundle = await loadMarketingAccounts(createAdminClient(), {
      organizationId: authz.org.orgId,
      userId: authz.user.id,
      userRole: authz.user.support ? "manager" : authz.org.role,
      isPlatformAdmin,
    });
    return ok({
      authorizedDestinations: bundle.authorizedDestinations.filter((item) => bundle.grantsAtuais.has(item.id)),
      providerCatalog: MARKETING_PROVIDER_CATALOG,
      capabilityMatrix: MARKETING_CAPABILITY_MATRIX,
      ...(isPlatformAdmin ? {
        platformConnections: bundle.connections,
        availableRemoteDestinations: bundle.remoteDestinations,
      } : {}),
    }, { requestId });
  } catch {
    return fail("internal_error", "Não foi possível carregar as contas sociais autorizadas.", 500, { requestId });
  }
}

async function impedirGestaoEmAcompanhamento(requestId: string) {
  try {
    const user = await loadAuthUser();
    if (!user || user.support) {
      return fail("forbidden", "Saia do acompanhamento para administrar contas sociais.", 403, { requestId });
    }
  } catch {
    return fail("upstream_unavailable", "Não foi possível confirmar a sessão.", 503, { requestId });
  }
  return null;
}

async function syncDiscoveredRows(
  connectionId: string,
  provider: MarketingProviderId,
  apiKey: string,
) {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();
  const discovered = await discoverDetailedDestinations(provider, apiKey);

  for (const item of discovered) {
    const { network } = normalizeDiscoveredPlatform(item.network);
    const accountType = item.accountType;
    await admin.from("marketing_remote_destinations").upsert(
      {
        connection_id: connectionId,
        provider,
        remote_destination_id: item.remoteDestinationId,
        remote_connection_ref: item.remoteConnectionRef ?? null,
        network,
        account_type: accountType,
        display_name: item.displayName,
        remote_status: item.remoteStatus,
        health_status: item.healthStatus,
        canonical_identity_key: item.canonicalIdentityKey,
        synced_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: "connection_id,remote_destination_id" },
    );
  }

  const nextState: ConnectionLifecycleState =
    discovered.length > 0 ? "account_connected" : "credential_validated";

  await admin
    .from("marketing_provider_connections")
    .update({
      connection_state: nextState,
      last_validated_at: nowIso,
      last_synced_at: nowIso,
      last_error: null,
      updated_at: nowIso,
    })
    .eq("id", connectionId);

  return { discoveredCount: discovered.length, connectionState: nextState };
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = postAccountsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados de conta social inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const admin = createAdminClient();

  if (parsed.data.action === "save_connection") {
    let paCtx;
    try {
      paCtx = await requirePlatformAdminEscrita();
    } catch (err) {
      return falhaDaEscritaDePlatformAdmin(err, requestId);
    }

    const supportErr = await requireSupportWrite() ?? await impedirGestaoEmAcompanhamento(requestId);
    if (supportErr) return supportErr;

    const cleanKey = parsed.data.api_key.trim();
    const fingerprint = createHash("sha256")
      .update(`${parsed.data.provider}:${cleanKey}`)
      .digest("hex");
    const last4 = cleanKey.slice(-4);
    const encrypted = await encryptWebhookSecret(admin, cleanKey);

    const { data: savedConn, error: saveErr } = await admin
      .from("marketing_provider_connections")
      .upsert(
        {
          provider: parsed.data.provider,
          label: parsed.data.label,
          credential_encrypted: encrypted,
          credential_fingerprint: fingerprint,
          key_last4: last4,
          connection_state: "key_saved",
          scope_mode: parsed.data.scope_mode,
          allowed_organization_ids: parsed.data.allowed_organization_ids,
          enabled: true,
          created_by: paCtx.user.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "provider,credential_fingerprint" },
      )
      .select("id, provider, label, key_last4, scope_mode, allowed_organization_ids, created_at")
      .single();

    if (saveErr || !savedConn) {
      return fail("internal_error", "Não foi possível salvar a credencial contratante.", 500, {
        requestId,
      });
    }

    try {
      const syncInfo = await syncDiscoveredRows(
        savedConn.id as string,
        parsed.data.provider,
        cleanKey,
      );

      void audit({
        action: "marketing.connection_saved",
        actorUserId: paCtx.user.id,
        actingAsPlatformAdmin: true,
        resourceType: "marketing_provider_connection",
        resourceId: savedConn.id as string,
        requestId,
        metadata: {
          provider: parsed.data.provider,
          discovered_count: syncInfo.discoveredCount,
        },
      });

      return ok(
        {
          id: savedConn.id,
          providerTitle: getProviderTitle(parsed.data.provider),
          label: savedConn.label,
          keyLast4: last4,
          connectionState: syncInfo.connectionState,
          discoveredDestinationsCount: syncInfo.discoveredCount,
        },
        { status: 201, requestId },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Credencial recusada pelo conector social.";
      await admin
        .from("marketing_provider_connections")
        .update({
          connection_state: "invalid",
          last_error: msg,
          updated_at: new Date().toISOString(),
        })
        .eq("id", savedConn.id as string);

      return fail("marketing_conexao_invalida", msg, 422, { requestId });
    }
  }

  if (parsed.data.action === "sync_connection") {
    let paCtx;
    try {
      paCtx = await requirePlatformAdminEscrita();
    } catch (err) {
      return falhaDaEscritaDePlatformAdmin(err, requestId);
    }

    const supportErr = await requireSupportWrite() ?? await impedirGestaoEmAcompanhamento(requestId);
    if (supportErr) return supportErr;

    const { data: conn } = await admin
      .from("marketing_provider_connections")
      .select("id, provider, credential_encrypted")
      .eq("id", parsed.data.connection_id)
      .maybeSingle();

    if (!conn) {
      return fail("not_found", "Conexão contratante não encontrada.", 404, { requestId });
    }

    const decrypted = await decryptWebhookSecret(admin, conn.credential_encrypted as string);
    if (!decrypted) {
      return fail(
        "marketing_conexao_invalida",
        "Não foi possível ler a credencial cifrada. Salve a chave novamente.",
        422,
        { requestId },
      );
    }

    try {
      const syncInfo = await syncDiscoveredRows(
        conn.id as string,
        conn.provider as MarketingProviderId,
        decrypted,
      );

      void audit({
        action: "marketing.connection_synced",
        actorUserId: paCtx.user.id,
        actingAsPlatformAdmin: true,
        resourceType: "marketing_provider_connection",
        resourceId: conn.id as string,
        requestId,
        metadata: { discovered_count: syncInfo.discoveredCount },
      });

      return ok(syncInfo, { requestId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Falha ao sincronizar contas remotas.";
      await admin
        .from("marketing_provider_connections")
        .update({
          connection_state: "invalid",
          last_error: msg,
          updated_at: new Date().toISOString(),
        })
        .eq("id", conn.id as string);

      return fail("marketing_conexao_invalida", msg, 502, { requestId });
    }
  }

  // action === "upsert_grant"
  const authz = await requireRole("admin", {
    requestId,
    resource: "marketing_destination_grants",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  if (authz.user.support) return fail("forbidden", "Saia do acompanhamento para administrar contas sociais.", 403, { requestId });
  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const g = parsed.data;

  let savedGrant;
  try {
    savedGrant = await grantMarketingDestination(
      admin,
      { organizationId: orgId, actorUserId: authz.user.id, isPlatformAdmin: escreveComoPlatformAdmin(authz.user) },
      {
        destinationUuid: g.destination_uuid,
        brandId: g.brand_id,
        enabled: g.enabled,
        isPreferredProvider: g.is_preferred_provider,
        minRole: g.min_role,
        allowedUserIds: g.allowed_user_ids,
        nativeTargetOverride: g.native_target_override,
      },
    );
  } catch (err) {
    if (err instanceof MarketingGrantDenied) {
      return fail("marketing_destino_nao_autorizado", err.message, 403, { requestId });
    }
    return fail("internal_error", "Não foi possível salvar a permissão do destino social.", 500, { requestId });
  }

  void audit({
    action: "marketing.destination_grant_updated",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_destination_grant",
    resourceId: savedGrant.id as string,
    requestId,
    metadata: {
      destination_uuid: g.destination_uuid,
      enabled: savedGrant.enabled,
      min_role: savedGrant.min_role,
    },
  });

  return ok(savedGrant, { status: 201, requestId });
}

export async function PATCH(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let paCtx;
  try {
    paCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const supportErr = await requireSupportWrite() ?? await impedirGestaoEmAcompanhamento(requestId);
  if (supportErr) return supportErr;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = patchConnectionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", "Parâmetros de atualização inválidos.", 422, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const admin = createAdminClient();
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (parsed.data.label !== undefined) patch.label = parsed.data.label;
  if (parsed.data.enabled !== undefined) {
    patch.enabled = parsed.data.enabled;
    if (!parsed.data.enabled) patch.connection_state = "disabled";
  }
  if (parsed.data.scope_mode !== undefined) patch.scope_mode = parsed.data.scope_mode;
  if (parsed.data.allowed_organization_ids !== undefined) {
    patch.allowed_organization_ids = parsed.data.allowed_organization_ids;
  }

  const { data: updated, error } = await admin
    .from("marketing_provider_connections")
    .update(patch)
    .eq("id", parsed.data.connection_id)
    .select("id, provider, label, enabled, scope_mode, allowed_organization_ids, connection_state")
    .maybeSingle();

  if (error || !updated) {
    return fail("not_found", "Conexão não encontrada.", 404, { requestId });
  }

  void audit({
    action: "marketing.connection_toggled",
    actorUserId: paCtx.user.id,
    actingAsPlatformAdmin: true,
    resourceType: "marketing_provider_connection",
    resourceId: updated.id as string,
    requestId,
    metadata: { enabled: updated.enabled, scope_mode: updated.scope_mode },
  });

  return ok(updated, { requestId });
}

export async function DELETE(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = deleteAccountsQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success || (!parsed.data.connection_id && !parsed.data.grant_id)) {
    return fail(
      "validation_failed",
      "Informe connection_id ou grant_id para remover.",
      422,
      { requestId },
    );
  }

  const admin = createAdminClient();

  if (parsed.data.connection_id) {
    let paCtx;
    try {
      paCtx = await requirePlatformAdminEscrita();
    } catch (err) {
      return falhaDaEscritaDePlatformAdmin(err, requestId);
    }

    const supportErr = await requireSupportWrite() ?? await impedirGestaoEmAcompanhamento(requestId);
    if (supportErr) return supportErr;

    const { data: deleted, error } = await admin
      .from("marketing_provider_connections")
      .delete()
      .eq("id", parsed.data.connection_id)
      .select("id, provider")
      .maybeSingle();

    if (error || !deleted) {
      return fail("not_found", "Conexão contratante não encontrada.", 404, { requestId });
    }

    void audit({
      action: "marketing.connection_deleted",
      actorUserId: paCtx.user.id,
      actingAsPlatformAdmin: true,
      resourceType: "marketing_provider_connection",
      resourceId: parsed.data.connection_id,
      requestId,
    });

    return ok({ deleted: true, id: parsed.data.connection_id }, { requestId });
  }

  const authz = await requireRole("admin", {
    requestId,
    resource: "marketing_destination_grants",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  if (authz.user.support) return fail("forbidden", "Saia do acompanhamento para administrar contas sociais.", 403, { requestId });
  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const grantId = parsed.data.grant_id!;

  const { data: deletedGrant, error } = await admin
    .from("marketing_destination_grants")
    .delete()
    .eq("organization_id", orgId)
    .eq("id", grantId)
    .select("id")
    .maybeSingle();

  if (error || !deletedGrant) {
    return fail("not_found", "Permissão de destino não encontrada nesta empresa.", 404, {
      requestId,
    });
  }

  void audit({
    action: "marketing.destination_grant_updated",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_destination_grant",
    resourceId: grantId,
    requestId,
    metadata: { revoked: true },
  });

  return ok({ deleted: true, id: grantId }, { requestId });
}
