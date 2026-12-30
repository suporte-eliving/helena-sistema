import { raizDaApiZernio } from "../zernio/raiz-api";
import { graphVersion } from "@/lib/graph-version";
import { z } from "zod";
import { SocialError, socialRequest } from "../social/client";
import {
  MARKETING_NETWORKS,
  findCapabilityEntry,
  getNetworkLabel,
  type CapabilityMatrixEntry,
  type MarketingNetworkId,
  type MarketingProviderId,
} from "./contracts";
import {
  extractNativePlatformId,
  normalizeMarketingNetwork,
  resolveCanonicalSocialIdentity,
} from "./identity";
import type { MarketingDestination } from "./model";

export const ZERNIO_EXCLUDED_AD_PLATFORMS = [
  "metaads",
  "googleads",
  "linkedinads",
  "pinterestads",
  "tiktokads",
] as const;

const ZERNIO_EXCLUDED_SET = new Set<string>([
  ...ZERNIO_EXCLUDED_AD_PLATFORMS,
  "whatsapp",
]);

const SUPPORTED_NETWORKS_SET = new Set<string>(MARKETING_NETWORKS);

/**
 * Slugs reais suportados no gateway complementar Maton.
 * Conectores inexistentes no gateway (como instagram, tiktok, threads, twitter, x,
 * pinterest ou facebook-pages) são deliberadamente excluídos.
 */
export const MATON_SUPPORTED_APPS = [
  "facebook-page",
  "linkedin",
  "linkedin-community-management",
  "google-business-profile",
  "telegram",
] as const;

export type MatonSupportedAppSlug = (typeof MATON_SUPPORTED_APPS)[number];

const MATON_SUPPORTED_SET = new Set<string>(MATON_SUPPORTED_APPS);

const LINKEDIN_RESTLI_HEADERS: Record<string, string> = {
  "X-Restli-Protocol-Version": "2.0.0",
  "LinkedIn-Version": "202606",
};

export class ProviderDiscoveryError extends Error {
  constructor(
    message: string,
    public readonly provider: MarketingProviderId,
    public readonly upstreamStatus?: number,
  ) {
    super(message);
    this.name = "ProviderDiscoveryError";
  }
}

export interface ProviderDiscoveredDestination {
  providerId: MarketingProviderId;
  remoteDestinationId: string;
  remoteConnectionRef: string | null;
  network: string;
  networkLabel: string;
  accountType: string;
  displayName: string;
  handle: string | null;
  nativePlatformId: string | null;
  canonicalIdentityKey: string | null;
  remoteStatus: string;
  healthStatus: "healthy" | "warning" | "error" | "unknown";
  grantedScopes: string[];
  missingScopes: string[];
  capabilities: CapabilityMatrixEntry | null;
  metadata: Record<string, unknown>;
}

export interface ProviderCredentialValidationResult {
  valid: boolean;
  providerId: MarketingProviderId;
  connectionState: "invalid" | "credential_validated" | "account_connected";
  destinations: ProviderDiscoveredDestination[];
  activeDestinationsCount: number;
  remoteAccountInfo: Record<string, unknown>;
  error: string | null;
}

export interface ResolvedMatonTelegramChat {
  chatId: string;
  title: string;
  username: string | null;
  type: string;
  canonicalIdentityKey: string;
}

export function resolveZernioApiV1BaseUrl(): string {
  return raizDaApiZernio() + "/v1";
}

export function resolveMatonApiBaseUrl(): string {
  const custom = process.env.MATON_API_BASE_URL?.trim();
  return (custom || "https://api.maton.ai").replace(/\/+$/, "");
}

// ============================================================================
// ZERNIO — DESCOBERTA PAGINADA, SAÚDE/ESCOPOS E VALIDAÇÃO DE CREDENCIAL
// ============================================================================

const zernioAccountItemSchema = z
  .object({
    _id: z.string(),
    platform: z.string(),
    username: z.string().nullish(),
    displayName: z.string().nullish(),
    isActive: z.boolean(),
    profileId: z.union([z.string(), z.object({ _id: z.string() })]).nullish(),
    accountType: z.string().nullish(),
    platformUserId: z.union([z.string(), z.number()]).nullish(),
    platformAccountId: z.union([z.string(), z.number()]).nullish(),
    vanityName: z.string().nullish(),
    channelId: z.string().nullish(),
    pageId: z.union([z.string(), z.number()]).nullish(),
    organizationId: z.union([z.string(), z.number()]).nullish(),
    locationName: z.string().nullish(),
    placeId: z.string().nullish(),
    boardId: z.string().nullish(),
    did: z.string().nullish(),
    metadata: z.record(z.string(), z.unknown()).nullish(),
  })
  .passthrough();

const zernioAccountsPageSchema = z.object({
  accounts: z.array(zernioAccountItemSchema),
  pagination: z.object({ nextCursor: z.string().nullish() }).nullish(),
});

interface ParsedZernioHealth {
  healthStatus: "healthy" | "warning" | "error" | "unknown";
  grantedScopes: string[];
  missingScopes: string[];
  accountType: string | null;
}

function asObj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  if (typeof value === "string") {
    const t = value.trim();
    return t.length > 0 ? t : null;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push(item.trim());
    }
  }
  return out;
}

function extractUpstreamStatus(err: unknown): number | undefined {
  if (typeof SocialError === "function" && err instanceof SocialError) {
    return err.upstreamStatus;
  }
  if (err instanceof Error && "upstreamStatus" in err) {
    const val = (err as { upstreamStatus?: unknown }).upstreamStatus;
    return typeof val === "number" ? val : undefined;
  }
  return undefined;
}

async function zernioGet(apiKey: string, relativePath: string): Promise<unknown> {
  const customBase = process.env.ZERNIO_API_BASE_URL?.trim();
  if (customBase && customBase.replace(/\/+$/, "").endsWith("/v1")) {
    const base = resolveZernioApiV1BaseUrl();
    const response = await fetch(`${base}/${relativePath.replace(/^\/+/, "")}`, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
    });
    if (!response.ok) {
      throw new ProviderDiscoveryError(
        response.status === 401 || response.status === 403
          ? "Acesso recusado. Confira a chave e as permissões no provedor."
          : `O provedor não concluiu a operação (HTTP ${response.status}).`,
        "zernio",
        response.status,
      );
    }
    return response.json();
  }
  return socialRequest(apiKey, relativePath);
}

function defaultZernioAccountType(network: string, rawNativeId: string | null): string {
  switch (network as MarketingNetworkId) {
    case "instagram":
      return "business";
    case "facebook":
      return "page";
    case "linkedin":
      if (rawNativeId && /^urn:li:person:/i.test(rawNativeId)) return "personal";
      return "organization";
    case "tiktok":
      return "creator";
    case "youtube":
      return "channel";
    case "googlebusiness":
      return "location";
    case "telegram":
      return "channel";
    case "pinterest":
      return "board";
    case "twitter":
    case "threads":
    case "bluesky":
    default:
      return "user";
  }
}

function extractZernioPermissions(rawHealth: Record<string, unknown>): {
  grantedScopes: string[];
  missingScopes: string[];
} {
  const granted = new Set<string>();
  const missing = new Set<string>();

  const permissions = rawHealth.permissions;
  if (Array.isArray(permissions)) {
    for (const item of permissions) {
      if (typeof item === "string" && item.trim()) granted.add(item.trim());
      else {
        const pObj = asObj(item);
        const scope = asString(pObj.scope ?? pObj.name);
        if (scope) {
          if (pObj.granted === false) missing.add(scope);
          else granted.add(scope);
        }
      }
    }
  } else {
    const pObj = asObj(permissions);
    for (const domain of ["posting", "analytics", "comments", "messaging"] as const) {
      const val = pObj[domain];
      if (val === true) {
        granted.add(domain);
      } else if (Array.isArray(val)) {
        for (const s of asStringArray(val)) granted.add(s);
      } else if (val && typeof val === "object") {
        const sub = asObj(val);
        if (sub.granted === true || sub.enabled === true || sub.allowed === true) {
          granted.add(domain);
        }
        for (const s of asStringArray(sub.scopes ?? sub.grantedScopes)) granted.add(s);
        for (const m of asStringArray(sub.missing ?? sub.missingRequired)) missing.add(m);
      }
    }
    for (const s of asStringArray(pObj.scopes ?? pObj.granted ?? pObj.grantedScopes)) {
      granted.add(s);
    }
    for (const m of asStringArray(pObj.missingRequired ?? pObj.missingScopes ?? pObj.missing)) {
      missing.add(m);
    }
  }

  for (const s of asStringArray(rawHealth.grantedScopes ?? rawHealth.scopes)) {
    granted.add(s);
  }
  for (const m of asStringArray(rawHealth.missingRequired ?? rawHealth.missingScopes)) {
    missing.add(m);
  }

  return {
    grantedScopes: [...granted].sort(),
    missingScopes: [...missing].sort(),
  };
}

function normalizeZernioHealthStatus(
  rawStatus: string | null,
  missingScopesCount: number,
  isActive: boolean,
): "healthy" | "warning" | "error" | "unknown" {
  if (!isActive) return "warning";
  const normalized = rawStatus?.toLowerCase() ?? null;
  if (
    normalized &&
    ["error", "expired", "invalid", "revoked", "disconnected", "unhealthy", "failed"].includes(
      normalized,
    )
  ) {
    return "error";
  }
  if (
    normalized &&
    ["warning", "degraded", "expiring", "needs_reconnection", "partial"].includes(normalized)
  ) {
    return "warning";
  }
  if (normalized && ["healthy", "ok", "valid", "active", "connected"].includes(normalized)) {
    return missingScopesCount > 0 ? "warning" : "healthy";
  }
  if (missingScopesCount > 0) return "warning";
  return "unknown";
}

async function fetchZernioHealthMap(apiKey: string): Promise<Map<string, ParsedZernioHealth>> {
  const map = new Map<string, ParsedZernioHealth>();
  try {
    const raw = await zernioGet(apiKey, "accounts/health");
    const root = asObj(raw);
    const items = Array.isArray(raw)
      ? raw
      : Array.isArray(root.accounts)
        ? root.accounts
        : Array.isArray(root.health)
          ? root.health
          : Array.isArray(root.data)
            ? root.data
            : [];

    for (const entry of items) {
      const row = asObj(entry);
      const id = asString(row.accountId ?? row._id ?? row.id);
      if (!id) continue;
      const { grantedScopes, missingScopes } = extractZernioPermissions(row);
      const rawStatus = asString(row.status ?? row.healthStatus ?? row.tokenStatus ?? row.state);
      const isActive = row.isActive === false ? false : true;
      const healthStatus = normalizeZernioHealthStatus(rawStatus, missingScopes.length, isActive);
      const accountType = asString(row.accountType ?? row.type);
      map.set(id, {
        healthStatus,
        grantedScopes,
        missingScopes,
        accountType,
      });
    }
  } catch {
    // Degradação graciosa: 404 ou indisponibilidade do endpoint /accounts/health não interrompe a descoberta
  }
  return map;
}

export async function discoverZernioDestinations(
  apiKey: string,
): Promise<ProviderDiscoveredDestination[]> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new ProviderDiscoveryError("Informe uma chave de API Zernio válida.", "zernio", 401);
  }

  type ZernioRawAccount = z.infer<typeof zernioAccountItemSchema>;
  const collected: ZernioRawAccount[] = [];
  let cursor: string | undefined;
  const seenCursors = new Set<string>();

  do {
    const query = `accounts?limit=100&excludeHidden=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    let pageRaw: unknown;
    try {
      pageRaw = await zernioGet(cleanKey, query);
    } catch (err) {
      if (err instanceof ProviderDiscoveryError) {
        throw err;
      }
      const upstreamStatus = extractUpstreamStatus(err);
      if (upstreamStatus !== undefined && err instanceof Error) {
        throw new ProviderDiscoveryError(err.message, "zernio", upstreamStatus);
      }
      throw err;
    }

    const page = zernioAccountsPageSchema.parse(pageRaw);
    for (const acc of page.accounts) {
      const rawPlatform = acc.platform.trim().toLowerCase();
      if (ZERNIO_EXCLUDED_SET.has(rawPlatform)) continue;
      const normalizedNet = normalizeMarketingNetwork(rawPlatform);
      if (!SUPPORTED_NETWORKS_SET.has(normalizedNet)) continue;
      collected.push(acc);
    }

    cursor = page.pagination?.nextCursor ?? undefined;
    if (cursor && seenCursors.has(cursor)) {
      throw new ProviderDiscoveryError(
        "O provedor repetiu a paginação; a sincronização foi interrompida.",
        "zernio",
      );
    }
    if (cursor) seenCursors.add(cursor);
  } while (cursor);

  const uniqueAccounts = [...new Map(collected.map((a) => [a._id, a])).values()];
  const healthMap =
    uniqueAccounts.length > 0
      ? await fetchZernioHealthMap(cleanKey)
      : new Map<string, ParsedZernioHealth>();

  return uniqueAccounts.map((acc) => {
    const network = normalizeMarketingNetwork(acc.platform);
    const meta = asObj(acc.metadata);
    const health = healthMap.get(acc._id);

    const rawNativeCandidate =
      asString(acc.platformUserId) ??
      asString(acc.platformAccountId) ??
      asString(acc.pageId) ??
      asString(acc.organizationId) ??
      asString(acc.channelId) ??
      asString(acc.locationName) ??
      asString(acc.did) ??
      asString(acc.boardId) ??
      asString(meta.platformUserId ?? meta.pageId ?? meta.channelId ?? meta.organizationUrn ?? meta.igUserId);

    const accountType = (
      health?.accountType ??
      asString(acc.accountType) ??
      asString(meta.accountType) ??
      defaultZernioAccountType(network, rawNativeCandidate)
    ).toLowerCase();

    const profileRef =
      typeof acc.profileId === "string"
        ? acc.profileId
        : acc.profileId && typeof acc.profileId === "object"
          ? acc.profileId._id
          : null;

    const vanityName = asString(acc.vanityName ?? meta.vanityName);
    const locationResourceName = asString(acc.locationName ?? meta.locationName ?? meta.resourceName);
    const placeId = asString(acc.placeId ?? meta.placeId);
    const channelId = asString(acc.channelId ?? meta.channelId);
    const boardId = asString(acc.boardId ?? meta.boardId);
    const did = asString(acc.did ?? meta.did);
    const chatId = network === "telegram" ? (rawNativeCandidate ?? asString(meta.chatId)) : null;

    const identityInput = {
      provider: "zernio" as const,
      network,
      accountType,
      nativePlatformId: rawNativeCandidate,
      platformUserId: asString(acc.platformUserId),
      vanityName,
      placeId,
      locationResourceName,
      chatId,
      channelId,
      boardId,
      did,
      handle: acc.username ?? null,
      displayName: acc.displayName ?? null,
    };

    const canonicalIdentityKey = resolveCanonicalSocialIdentity(identityInput);
    const nativePlatformId = extractNativePlatformId(identityInput);
    const displayName = acc.displayName?.trim() || acc.username?.trim() || acc._id;
    const handle = acc.username?.trim()
      ? acc.username.trim().startsWith("@") || acc.username.trim().startsWith("did:")
        ? acc.username.trim()
        : `@${acc.username.trim()}`
      : null;

    const remoteStatus = acc.isActive ? "ACTIVE" : "INACTIVE";
    const healthStatus = health
      ? health.healthStatus
      : acc.isActive
        ? "healthy"
        : "warning";

    const capabilities = findCapabilityEntry("zernio", network, accountType);

    return {
      providerId: "zernio",
      remoteDestinationId: acc._id,
      remoteConnectionRef: profileRef,
      network,
      networkLabel: getNetworkLabel(network),
      accountType,
      displayName,
      handle,
      nativePlatformId,
      canonicalIdentityKey,
      remoteStatus,
      healthStatus,
      grantedScopes: health?.grantedScopes ?? [],
      missingScopes: health?.missingScopes ?? [],
      capabilities,
      metadata: {
        profileId: profileRef,
        rawPlatform: acc.platform,
      },
    };
  });
}

export async function validateZernioCredential(
  apiKey: string,
): Promise<ProviderCredentialValidationResult> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return {
      valid: false,
      providerId: "zernio",
      connectionState: "invalid",
      destinations: [],
      activeDestinationsCount: 0,
      remoteAccountInfo: {},
      error: "Informe uma chave de API Zernio válida.",
    };
  }

  try {
    const destinations = await discoverZernioDestinations(cleanKey);
    const activeDestinationsCount = destinations.filter((d) => d.remoteStatus === "ACTIVE").length;
    return {
      valid: true,
      providerId: "zernio",
      connectionState: activeDestinationsCount > 0 ? "account_connected" : "credential_validated",
      destinations,
      activeDestinationsCount,
      remoteAccountInfo: {
        totalDiscovered: destinations.length,
        activeCount: activeDestinationsCount,
      },
      error: null,
    };
  } catch (err) {
    const upstreamStatus =
      err instanceof ProviderDiscoveryError ? err.upstreamStatus : extractUpstreamStatus(err);
    if (upstreamStatus === 401 || upstreamStatus === 403) {
      return {
        valid: false,
        providerId: "zernio",
        connectionState: "invalid",
        destinations: [],
        activeDestinationsCount: 0,
        remoteAccountInfo: {},
        error: "Credencial Zernio recusada pelo provedor (HTTP 401/403). Confira a chave de API.",
      };
    }
    throw err;
  }
}

// ============================================================================
// MATON — CONEXÕES EXPLÍCITAS POR CABEÇALHO Maton-Connection E EXPANSÃO NATIVA
// ============================================================================

const matonConnectionsListSchema = z.object({
  connections: z.array(
    z.object({
      connection_id: z.string().min(1),
      app: z.string().min(1),
      status: z.string().min(1),
    }),
  ),
});

interface MatonConnectionSummary {
  connection_id: string;
  app: string;
  status: string;
}

async function fetchMatonConnectionsList(apiKey: string): Promise<MatonConnectionSummary[]> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    throw new ProviderDiscoveryError("Informe uma chave de API Maton válida.", "maton", 401);
  }
  const baseUrl = resolveMatonApiBaseUrl();
  const response = await fetch(`${baseUrl}/connections`, {
    method: "GET",
    headers: { Authorization: `Bearer ${cleanKey}` },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new ProviderDiscoveryError(
      `Maton recusou a consulta (HTTP ${response.status}). Confira a chave e as permissões.`,
      "maton",
      response.status,
    );
  }
  const parsed = matonConnectionsListSchema.parse(await response.json());
  // Descarta explicitamente quaisquer links OAuth ou metadados extras retornados pelo endpoint
  return parsed.connections.map((c) => ({
    connection_id: c.connection_id,
    app: c.app,
    status: c.status,
  }));
}

/**
 * Chamada estrita ao gateway Maton: exige `connectionId` não vazio e injeta
 * obrigatoriamente o cabeçalho `Maton-Connection` em 100% das requisições.
 */
export async function matonGatewayRequest(
  apiKey: string,
  connectionId: string,
  gatewayPath: string,
  options?: {
    method?: "GET" | "POST";
    body?: unknown;
    extraHeaders?: Record<string, string>;
    timeoutMs?: number;
  },
): Promise<unknown> {
  const cleanKey = apiKey.trim();
  const cleanConnId = connectionId.trim();
  if (!cleanKey) {
    throw new ProviderDiscoveryError("Chave de API Maton obrigatória.", "maton", 401);
  }
  if (!cleanConnId) {
    throw new ProviderDiscoveryError(
      "Cabeçalho Maton-Connection obrigatório: connectionId ausente na chamada ao gateway Maton.",
      "maton",
      400,
    );
  }

  const baseUrl = resolveMatonApiBaseUrl();
  const normalizedPath = gatewayPath.startsWith("/") ? gatewayPath : `/${gatewayPath}`;
  const method = options?.method ?? (options?.body !== undefined ? "POST" : "GET");

  const headers: Record<string, string> = {
    Authorization: `Bearer ${cleanKey}`,
    "Maton-Connection": cleanConnId,
    ...(options?.body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(options?.extraHeaders ?? {}),
  };

  const response = await fetch(`${baseUrl}${normalizedPath}`, {
    method,
    headers,
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(options?.timeoutMs ?? 20_000),
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });

  if (!response.ok) {
    throw new ProviderDiscoveryError(
      `Gateway Maton recusou a operação em ${normalizedPath.split("?")[0]} (HTTP ${response.status}).`,
      "maton",
      response.status,
    );
  }

  const text = await response.text();
  if (!text) return {};
  return JSON.parse(text) as unknown;
}

async function expandMatonFacebookPages(
  apiKey: string,
  connId: string,
): Promise<ProviderDiscoveredDestination[]> {
  const destinations: ProviderDiscoveredDestination[] = [];
  let afterCursor: string | null = null;
  const seenAfter = new Set<string>();

  for (let pageIdx = 0; pageIdx < 10; pageIdx += 1) {
    const query = `/facebook-page/${graphVersion()}/me/accounts?fields=id,name,category,username${afterCursor ? `&after=${encodeURIComponent(afterCursor)}` : ""}`;
    const raw = asObj(await matonGatewayRequest(apiKey, connId, query));
    const list = Array.isArray(raw.data) ? raw.data : [];

    for (const item of list) {
      const page = asObj(item);
      const pageId = asString(page.id);
      if (!pageId) continue;
      const name = asString(page.name) ?? asString(page.username) ?? `Página ${pageId}`;
      const username = asString(page.username);
      const category = asString(page.category);
      const canonicalIdentityKey = resolveCanonicalSocialIdentity({
        provider: "maton",
        network: "facebook",
        accountType: "page",
        nativePlatformId: pageId,
        displayName: name,
      });

      destinations.push({
        providerId: "maton",
        remoteDestinationId: `maton:facebook-page:${connId}:${pageId}`,
        remoteConnectionRef: connId,
        network: "facebook",
        networkLabel: getNetworkLabel("facebook"),
        accountType: "page",
        displayName: name,
        handle: username ? `@${username.replace(/^@/, "")}` : null,
        nativePlatformId: pageId,
        canonicalIdentityKey,
        remoteStatus: "ACTIVE",
        healthStatus: "healthy",
        grantedScopes: ["pages_show_list", "pages_manage_posts", "pages_read_engagement"],
        missingScopes: [],
        capabilities: findCapabilityEntry("maton", "facebook", "page"),
        // Jamais persiste access_token de página retornado pela Graph API
        metadata: {
          matonApp: "facebook-page",
          category,
        },
      });
    }

    const paging = asObj(raw.paging);
    const cursors = asObj(paging.cursors);
    const nextAfter = paging.next ? asString(cursors.after) : null;
    if (!nextAfter || seenAfter.has(nextAfter)) break;
    seenAfter.add(nextAfter);
    afterCursor = nextAfter;
  }

  return destinations;
}

function formatLinkedInPersonName(me: Record<string, unknown>, fallbackId: string): string {
  const first = asString(me.localizedFirstName);
  const last = asString(me.localizedLastName);
  const combined = [first, last].filter(Boolean).join(" ").trim();
  if (combined) return combined;
  const fullName = asString(me.name);
  if (fullName) return fullName;
  const vanity = asString(me.vanityName);
  if (vanity) return vanity;
  return `LinkedIn (${fallbackId})`;
}

async function expandMatonLinkedInPersonal(
  apiKey: string,
  connId: string,
): Promise<ProviderDiscoveredDestination[]> {
  const me = asObj(
    await matonGatewayRequest(apiKey, connId, "/linkedin/rest/me", {
      extraHeaders: LINKEDIN_RESTLI_HEADERS,
    }),
  );
  const rawId = asString(me.id ?? me.sub);
  if (!rawId) return [];
  const cleanPersonId = rawId.replace(/^urn:li:(?:person|member):/i, "");
  const vanityName = asString(me.vanityName);
  const displayName = formatLinkedInPersonName(me, cleanPersonId);
  const nativePlatformId = `urn:li:person:${cleanPersonId}`;

  const canonicalIdentityKey = resolveCanonicalSocialIdentity({
    provider: "maton",
    network: "linkedin",
    accountType: "personal",
    nativePlatformId,
    vanityName,
    displayName,
  });

  return [
    {
      providerId: "maton",
      remoteDestinationId: `maton:linkedin:${connId}:${cleanPersonId}`,
      remoteConnectionRef: connId,
      network: "linkedin",
      networkLabel: getNetworkLabel("linkedin"),
      accountType: "personal",
      displayName,
      handle: vanityName ? `@${vanityName.replace(/^@/, "")}` : null,
      nativePlatformId,
      canonicalIdentityKey,
      remoteStatus: "ACTIVE",
      healthStatus: "healthy",
      grantedScopes: ["openid", "profile", "w_member_social"],
      missingScopes: [],
      capabilities: findCapabilityEntry("maton", "linkedin", "personal"),
      metadata: {
        matonApp: "linkedin",
        personId: cleanPersonId,
        vanityName,
      },
    },
  ];
}

async function expandMatonLinkedInOrganizations(
  apiKey: string,
  connId: string,
): Promise<ProviderDiscoveredDestination[]> {
  const aclRaw = asObj(
    await matonGatewayRequest(
      apiKey,
      connId,
      "/linkedin-community-management/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED",
      { extraHeaders: LINKEDIN_RESTLI_HEADERS },
    ),
  );

  const elements = Array.isArray(aclRaw.elements) ? aclRaw.elements : [];
  const orgIds = new Set<string>();

  for (const el of elements) {
    const row = asObj(el);
    const orgRef = asString(row.organization ?? row.organizationTarget ?? row.id);
    if (!orgRef) continue;
    const match = /^(?:urn:li:(?:organization|company):)?(\d+)$/i.exec(orgRef);
    if (match?.[1]) orgIds.add(match[1]);
  }

  const destinations: ProviderDiscoveredDestination[] = [];
  for (const orgId of orgIds) {
    let localizedName = `LinkedIn Company ${orgId}`;
    let vanityName: string | null = null;

    try {
      const orgDetail = asObj(
        await matonGatewayRequest(
          apiKey,
          connId,
          `/linkedin-community-management/rest/organizations/${encodeURIComponent(orgId)}`,
          { extraHeaders: LINKEDIN_RESTLI_HEADERS },
        ),
      );
      localizedName =
        asString(orgDetail.localizedName) ??
        asString(orgDetail.name) ??
        asString(orgDetail.vanityName) ??
        localizedName;
      vanityName = asString(orgDetail.vanityName);
    } catch {
      // Se o detalhe opcional falhar, mantém a organização descoberta via ACL aprovada
    }

    const nativePlatformId = `urn:li:organization:${orgId}`;
    const canonicalIdentityKey = resolveCanonicalSocialIdentity({
      provider: "maton",
      network: "linkedin",
      accountType: "organization",
      nativePlatformId,
      displayName: localizedName,
    });

    destinations.push({
      providerId: "maton",
      remoteDestinationId: `maton:linkedin-org:${connId}:${orgId}`,
      remoteConnectionRef: connId,
      network: "linkedin",
      networkLabel: getNetworkLabel("linkedin"),
      accountType: "organization",
      displayName: localizedName,
      handle: vanityName ? `@${vanityName.replace(/^@/, "")}` : null,
      nativePlatformId,
      canonicalIdentityKey,
      remoteStatus: "ACTIVE",
      healthStatus: "healthy",
      grantedScopes: ["rw_organization_admin", "w_organization_social", "r_organization_social"],
      missingScopes: [],
      capabilities: findCapabilityEntry("maton", "linkedin", "organization"),
      metadata: {
        matonApp: "linkedin-community-management",
        organizationId: orgId,
        vanityName,
      },
    });
  }

  return destinations;
}

async function expandMatonGoogleBusinessLocations(
  apiKey: string,
  connId: string,
): Promise<ProviderDiscoveredDestination[]> {
  const accountsRaw = asObj(
    await matonGatewayRequest(apiKey, connId, "/google-business-profile/v1/accounts"),
  );
  const accounts = Array.isArray(accountsRaw.accounts) ? accountsRaw.accounts : [];
  const destinations: ProviderDiscoveredDestination[] = [];

  for (const rawAcc of accounts) {
    const acc = asObj(rawAcc);
    const accName = asString(acc.name)?.replace(/^\/+/, "");
    if (!accName) continue;
    const accountLabel = asString(acc.accountName);

    let pageToken: string | null = null;
    const seenTokens = new Set<string>();

    for (let i = 0; i < 10; i += 1) {
      const locPath = `/google-business-profile/v1/${accName}/locations?readMask=name,title,metadata${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
      const locRaw = asObj(await matonGatewayRequest(apiKey, connId, locPath));
      const locations = Array.isArray(locRaw.locations) ? locRaw.locations : [];

      for (const rawLoc of locations) {
        const loc = asObj(rawLoc);
        const locName = asString(loc.name)?.replace(/^\/+/, "");
        if (!locName) continue;
        const title = asString(loc.title) ?? accountLabel ?? locName;
        const meta = asObj(loc.metadata);
        const placeId = asString(meta.placeId);

        const canonicalIdentityKey = resolveCanonicalSocialIdentity({
          provider: "maton",
          network: "googlebusiness",
          accountType: "location",
          locationResourceName: locName,
          placeId,
          displayName: title,
        });

        destinations.push({
          providerId: "maton",
          remoteDestinationId: `maton:gbp:${connId}:${locName}`,
          remoteConnectionRef: connId,
          network: "googlebusiness",
          networkLabel: getNetworkLabel("googlebusiness"),
          accountType: "location",
          displayName: title,
          handle: null,
          nativePlatformId: locName,
          canonicalIdentityKey,
          remoteStatus: "ACTIVE",
          healthStatus: "healthy",
          grantedScopes: ["business.manage"],
          missingScopes: [],
          capabilities: findCapabilityEntry("maton", "googlebusiness", "location"),
          metadata: {
            matonApp: "google-business-profile",
            accountName: accName,
            locationName: locName,
            placeId,
          },
        });
      }

      const nextToken = asString(locRaw.nextPageToken);
      if (!nextToken || seenTokens.has(nextToken)) break;
      seenTokens.add(nextToken);
      pageToken = nextToken;
    }
  }

  return destinations;
}

async function expandMatonTelegramBot(
  apiKey: string,
  connId: string,
): Promise<ProviderDiscoveredDestination[]> {
  const raw = asObj(await matonGatewayRequest(apiKey, connId, "/telegram/:token/getMe"));
  if (raw.ok === false) {
    throw new ProviderDiscoveryError(
      "O Telegram recusou a identificação do bot conectado no Maton.",
      "maton",
      422,
    );
  }
  const bot = asObj(raw.result);
  const botId = asString(bot.id);
  if (!botId) return [];
  const username = asString(bot.username);
  const displayName = asString(bot.first_name) ?? username ?? `Bot ${botId}`;

  return [
    {
      providerId: "maton",
      remoteDestinationId: `maton:telegram:${connId}:${botId}`,
      remoteConnectionRef: connId,
      network: "telegram",
      networkLabel: getNetworkLabel("telegram"),
      accountType: "bot",
      displayName,
      handle: username ? `@${username.replace(/^@/, "")}` : null,
      nativePlatformId: botId,
      canonicalIdentityKey: null,
      remoteStatus: "ACTIVE",
      healthStatus: "healthy",
      grantedScopes: ["can_post_messages"],
      missingScopes: [],
      capabilities: findCapabilityEntry("maton", "telegram", "bot"),
      metadata: {
        matonApp: "telegram",
        botId,
        botUsername: username,
      },
    },
  ];
}

/**
 * Valida um canal ou supergrupo alvo no Telegram via Maton (`POST /telegram/:token/getChat`
 * com `Maton-Connection: connId`), resolvendo o `chat_id` numérico imutável (`-100...`)
 * e sua chave canônica `telegram:chat:${id}` para reconciliação com Zernio.
 */
export async function resolveMatonTelegramChat(
  apiKey: string,
  connId: string,
  chatRef: string,
): Promise<ResolvedMatonTelegramChat> {
  const cleanChatRef = chatRef.trim();
  if (!cleanChatRef || !/^(@[A-Za-z0-9_]{4,}|-?\d+)$/.test(cleanChatRef)) {
    throw new ProviderDiscoveryError(
      "Informe o @canal público ou o ID numérico (-100...) do grupo/canal no Telegram.",
      "maton",
      422,
    );
  }

  const raw = asObj(
    await matonGatewayRequest(apiKey, connId, "/telegram/:token/getChat", {
      method: "POST",
      body: { chat_id: cleanChatRef },
    }),
  );

  if (raw.ok === false) {
    throw new ProviderDiscoveryError(
      "Não foi possível localizar ou acessar este canal/grupo no Telegram. Confira se o bot é administrador.",
      "maton",
      422,
    );
  }

  const chat = asObj(raw.result);
  const numericId = asString(chat.id);
  if (!numericId || !/^-?\d+$/.test(numericId)) {
    throw new ProviderDiscoveryError(
      "O Telegram não retornou um identificador numérico válido para o chat informado.",
      "maton",
      502,
    );
  }

  const chatType = asString(chat.type) ?? "channel";
  const canonicalIdentityKey =
    resolveCanonicalSocialIdentity({
      provider: "maton",
      network: "telegram",
      accountType: chatType === "bot" ? "channel" : chatType,
      chatId: numericId,
    }) ?? `telegram:chat:${numericId}`;

  return {
    chatId: numericId,
    title: asString(chat.title) ?? asString(chat.first_name) ?? asString(chat.username) ?? numericId,
    username: asString(chat.username) ? `@${asString(chat.username)!.replace(/^@/, "")}` : null,
    type: chatType,
    canonicalIdentityKey,
  };
}

async function expandSingleMatonConnection(
  apiKey: string,
  conn: MatonConnectionSummary,
): Promise<ProviderDiscoveredDestination[]> {
  switch (conn.app as MatonSupportedAppSlug) {
    case "facebook-page":
      return expandMatonFacebookPages(apiKey, conn.connection_id);
    case "linkedin":
      return expandMatonLinkedInPersonal(apiKey, conn.connection_id);
    case "linkedin-community-management":
      return expandMatonLinkedInOrganizations(apiKey, conn.connection_id);
    case "google-business-profile":
      return expandMatonGoogleBusinessLocations(apiKey, conn.connection_id);
    case "telegram":
      return expandMatonTelegramBot(apiKey, conn.connection_id);
    default:
      return [];
  }
}

export async function discoverMatonDestinations(
  apiKey: string,
): Promise<ProviderDiscoveredDestination[]> {
  const connections = await fetchMatonConnectionsList(apiKey);
  const activeSupported = connections.filter(
    (c) => MATON_SUPPORTED_SET.has(c.app) && c.status.toUpperCase() === "ACTIVE",
  );

  if (activeSupported.length === 0) {
    return [];
  }

  const destinations: ProviderDiscoveredDestination[] = [];
  let lastError: unknown = null;
  let succeededConnections = 0;

  for (const conn of activeSupported) {
    try {
      const expanded = await expandSingleMatonConnection(apiKey, conn);
      destinations.push(...expanded);
      succeededConnections += 1;
    } catch (err) {
      lastError = err;
    }
  }

  if (succeededConnections === 0 && lastError) {
    throw lastError;
  }

  return [
    ...new Map(destinations.map((item) => [item.remoteDestinationId, item])).values(),
  ];
}

export async function validateMatonCredential(
  apiKey: string,
): Promise<ProviderCredentialValidationResult> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return {
      valid: false,
      providerId: "maton",
      connectionState: "invalid",
      destinations: [],
      activeDestinationsCount: 0,
      remoteAccountInfo: {},
      error: "Informe uma chave de API Maton válida.",
    };
  }

  try {
    const connections = await fetchMatonConnectionsList(cleanKey);
    const supportedConnections = connections.filter((c) => MATON_SUPPORTED_SET.has(c.app));
    const activeSupported = supportedConnections.filter(
      (c) => c.status.toUpperCase() === "ACTIVE",
    );

    const destinations: ProviderDiscoveredDestination[] = [];
    for (const conn of activeSupported) {
      try {
        const expanded = await expandSingleMatonConnection(cleanKey, conn);
        destinations.push(...expanded);
      } catch {
        // Se uma conexão OAuth individual estiver expirada, a API key Maton ainda é válida
      }
    }

    const uniqueDestinations = [
      ...new Map(destinations.map((d) => [d.remoteDestinationId, d])).values(),
    ];
    const activeDestinationsCount = uniqueDestinations.filter(
      (d) => d.remoteStatus === "ACTIVE",
    ).length;

    return {
      valid: true,
      providerId: "maton",
      connectionState: activeDestinationsCount > 0 ? "account_connected" : "credential_validated",
      destinations: uniqueDestinations,
      activeDestinationsCount,
      remoteAccountInfo: {
        totalConnectionsInGateway: connections.length,
        supportedConnectionsCount: supportedConnections.length,
        activeDestinationsCount,
      },
      error: null,
    };
  } catch (err) {
    if (
      err instanceof ProviderDiscoveryError &&
      (err.upstreamStatus === 401 || err.upstreamStatus === 403)
    ) {
      return {
        valid: false,
        providerId: "maton",
        connectionState: "invalid",
        destinations: [],
        activeDestinationsCount: 0,
        remoteAccountInfo: {},
        error: "Credencial Maton recusada pelo provedor (HTTP 401/403). Confira a chave de API.",
      };
    }
    throw err;
  }
}

// ============================================================================
// ADAPTADOR RETROCOMPATÍVEL (discoverDestinations -> MarketingDestination[])
// ============================================================================

/**
 * Nunca persista URLs de autorização OAuth do Maton ou metadados arbitrários em registros visíveis no navegador.
 */
export async function discoverDestinations(
  provider: "zernio" | "maton",
  key: string,
): Promise<MarketingDestination[]> {
  if (provider === "zernio") {
    const discovered = await discoverZernioDestinations(key);
    return discovered.map((d) => ({
      id: d.remoteDestinationId,
      platform: d.network,
      label: d.displayName,
      status: d.remoteStatus,
      profileId: d.remoteConnectionRef,
    }));
  }

  const connections = await fetchMatonConnectionsList(key);
  const activeSupported = connections.filter(
    (c) => MATON_SUPPORTED_SET.has(c.app) && c.status.toUpperCase() === "ACTIVE",
  );

  if (activeSupported.length > 0) {
    const expanded: ProviderDiscoveredDestination[] = [];
    for (const conn of activeSupported) {
      try {
        expanded.push(...(await expandSingleMatonConnection(key, conn)));
      } catch {
        // Fallback descritivo caso o chamador legado não tenha subcontas expandidas disponíveis
        expanded.push({
          providerId: "maton",
          remoteDestinationId: conn.connection_id,
          remoteConnectionRef: conn.connection_id,
          network: normalizeMarketingNetwork(conn.app),
          networkLabel: getNetworkLabel(normalizeMarketingNetwork(conn.app)),
          accountType: "account",
          displayName: `${conn.app} · ${conn.connection_id.slice(0, 8)}`,
          handle: null,
          nativePlatformId: null,
          canonicalIdentityKey: null,
          remoteStatus: conn.status,
          healthStatus: "unknown",
          grantedScopes: [],
          missingScopes: [],
          capabilities: null,
          metadata: {},
        });
      }
    }
    return expanded.map((d) => ({
      id: d.remoteDestinationId,
      platform: d.network,
      label: d.displayName,
      status: d.remoteStatus,
      profileId: d.remoteConnectionRef,
    }));
  }

  // Preserva compatibilidade com chamadas legadas sem expor URLs de autorização nem apps alheios
  const legacyAllowed = new Set<string>([...MATON_SUPPORTED_APPS, "youtube"]);
  return connections
    .filter((c) => legacyAllowed.has(c.app))
    .map((c) => ({
      id: c.connection_id,
      platform: c.app,
      label: `${c.app} · ${c.connection_id.slice(0, 8)}`,
      status: c.status,
      profileId: null,
    }));
}

export async function discoverDetailedDestinations(provider: MarketingProviderId, apiKey: string) {
  return provider === "maton" ? discoverMatonDestinations(apiKey) : discoverZernioDestinations(apiKey);
}
