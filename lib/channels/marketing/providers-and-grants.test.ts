import { graphVersion } from "@/lib/graph-version";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type * as Configuracao from "@/lib/instalacao/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { encryptMock, decryptMock, chaveInstalacaoMock, valorInstalacaoMock } = vi.hoisted(() => ({
  encryptMock: vi.fn(async (_db: unknown, plain: string) => `enc::${plain}`),
  decryptMock: vi.fn(async (_db: unknown, cipher: string) =>
    cipher.startsWith("enc::") ? cipher.slice("enc::".length) : null,
  ),
  chaveInstalacaoMock: vi.fn<() => Promise<string | null>>(async () => null),
  valorInstalacaoMock: vi.fn(async (chave: string) => ({ valor: process.env[chave] ?? null, fonte: "env" })),
}));

vi.mock("@/lib/instalacao/config", async (importOriginal) => ({
  ...await importOriginal<typeof Configuracao>(),
  valorDaInstalacao: valorInstalacaoMock,
}));

vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: encryptMock,
  decryptWebhookSecret: decryptMock,
}));

vi.mock("@/lib/channels/zernio/credentials", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    chaveDaInstalacao: chaveInstalacaoMock,
  };
});

import {
  extractGbpLocationId,
  extractLinkedInOrganizationId,
  extractNativePlatformId,
  resolveCanonicalSocialIdentity,
} from "./identity";
import {
  computeCredentialFingerprint,
  resolveConnectionLifecycleState,
  type MarketingConnection,
} from "./model";
import {
  MATON_SUPPORTED_APPS,
  ProviderDiscoveryError,
  ZERNIO_EXCLUDED_AD_PLATFORMS,
  discoverMatonDestinations,
  discoverZernioDestinations,
  matonGatewayRequest,
  resolveMatonTelegramChat,
  validateMatonCredential,
  validateZernioCredential,
} from "./providers";
import {
  MARKETING_PREFIX,
  deleteProviderConnection,
  ensureLegacyConnectionsMigrated,
  getDecryptedConnectionForAuthorizedTarget,
  listAuthorizedDestinationsForOrg,
  listSafeMarketingConnections,
  markDestinationPublishVerified,
  recordKey,
  resetDismissedLegacyFingerprintsForTests,
  revokeDestinationGrant,
  saveProviderConnection,
  syncProviderConnection,
  toggleProviderConnection,
  upsertDestinationGrant,
} from "./store";

// ============================================================================
// BANCO SUPABASE EM MEMÓRIA FIEL ÀS CONSTRAINTS DO SCHEMA 9228
// ============================================================================

type RowRecord = Record<string, unknown>;

interface InMemoryTables {
  organizations: RowRecord[];
  platform_config: RowRecord[];
  channel_integrations: RowRecord[];
  marketing_provider_connections: RowRecord[];
  marketing_remote_destinations: RowRecord[];
  marketing_destination_grants: RowRecord[];
}

function createFakeMarketingDb(seed?: Partial<InMemoryTables>): {
  db: SupabaseClient;
  tables: InMemoryTables;
} {
  const tables: InMemoryTables = {
    organizations: seed?.organizations ?? [],
    platform_config: seed?.platform_config ?? [],
    channel_integrations: seed?.channel_integrations ?? [],
    marketing_provider_connections: seed?.marketing_provider_connections ?? [],
    marketing_remote_destinations: seed?.marketing_remote_destinations ?? [],
    marketing_destination_grants: seed?.marketing_destination_grants ?? [],
  };

  function getTable(name: string): RowRecord[] {
    if (!(name in tables)) {
      throw new Error(`Tabela não simulada no teste: ${name}`);
    }
    return tables[name as keyof InMemoryTables];
  }

  function applyDefaults(tableName: string, row: RowRecord): RowRecord {
    const now = new Date().toISOString();
    const copy: RowRecord = { ...row };
    if (tableName !== "platform_config" && !copy.id) {
      copy.id = randomUUID();
    }
    if (!copy.created_at) copy.created_at = now;
    if (!copy.updated_at) copy.updated_at = now;

    if (tableName === "marketing_provider_connections") {
      copy.connection_state ??= "key_saved";
      copy.scope_mode ??= "selected";
      copy.allowed_organization_ids ??= [];
      copy.enabled ??= true;
      copy.remote_team_or_account ??= {};
      copy.last_validated_at ??= null;
      copy.last_synced_at ??= null;
      copy.last_error ??= null;
      copy.created_by ??= null;
    } else if (tableName === "marketing_remote_destinations") {
      copy.remote_connection_ref ??= null;
      copy.account_type ??= "account";
      copy.handle ??= null;
      copy.native_platform_id ??= null;
      copy.canonical_identity_key ??= null;
      copy.remote_status ??= "ACTIVE";
      copy.health_status ??= "unknown";
      copy.granted_scopes ??= [];
      copy.missing_scopes ??= [];
      copy.capabilities ??= {};
      copy.publish_verified_at ??= null;
      copy.metadata ??= {};
      copy.synced_at ??= now;
    } else if (tableName === "marketing_destination_grants") {
      copy.brand_id ??= null;
      copy.enabled ??= true;
      copy.is_preferred_provider ??= false;
      copy.min_role ??= "manager";
      copy.allowed_user_ids ??= null;
      copy.native_target_override ??= null;
      copy.granted_by ??= null;
    }
    return copy;
  }

  function createQueryBuilder(tableName: string) {
    const rows = getTable(tableName);
    const predicates: Array<(r: RowRecord) => boolean> = [];
    let operation: "select" | "insert" | "update" | "delete" | "upsert" = "select";
    let mutationPayload: RowRecord | RowRecord[] | null = null;
    let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
    let orderCol: string | null = null;
    let orderAsc = true;

    function execute(): { data: RowRecord[]; error: null } {
      if (operation === "select") {
        let matched = rows.filter((r) => predicates.every((fn) => fn(r)));
        if (orderCol) {
          const col = orderCol;
          matched = [...matched].sort((a, b) => {
            const va = String(a[col] ?? "");
            const vb = String(b[col] ?? "");
            return orderAsc ? va.localeCompare(vb) : vb.localeCompare(va);
          });
        }
        return { data: matched.map((r) => ({ ...r })), error: null };
      }

      if (operation === "insert") {
        const items = Array.isArray(mutationPayload)
          ? mutationPayload
          : mutationPayload
            ? [mutationPayload]
            : [];
        const inserted: RowRecord[] = [];
        for (const item of items) {
          const prepared = applyDefaults(tableName, item);
          rows.push(prepared);
          inserted.push({ ...prepared });
        }
        return { data: inserted, error: null };
      }

      if (operation === "update") {
        const patch = (mutationPayload ?? {}) as RowRecord;
        const updated: RowRecord[] = [];
        for (const r of rows) {
          if (predicates.every((fn) => fn(r))) {
            Object.assign(r, patch);
            updated.push({ ...r });
          }
        }
        return { data: updated, error: null };
      }

      if (operation === "delete") {
        const kept: RowRecord[] = [];
        const removed: RowRecord[] = [];
        for (const r of rows) {
          if (predicates.every((fn) => fn(r))) {
            removed.push({ ...r });
          } else {
            kept.push(r);
          }
        }
        if (tableName === "marketing_provider_connections" && removed.length > 0) {
          const removedIds = new Set(removed.map((r) => String(r.id)));
          tables.marketing_remote_destinations = tables.marketing_remote_destinations.filter(
            (d) => !removedIds.has(String(d.connection_id)),
          );
          tables.marketing_destination_grants = tables.marketing_destination_grants.filter(
            (g) => !removedIds.has(String(g.connection_id)),
          );
        }
        rows.length = 0;
        rows.push(...kept);
        return { data: removed, error: null };
      }

      // upsert
      const items = Array.isArray(mutationPayload)
        ? mutationPayload
        : mutationPayload
          ? [mutationPayload]
          : [];
      const conflictCols = (upsertOpts.onConflict ?? "id")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      const upserted: RowRecord[] = [];

      for (const item of items) {
        const existing = rows.find((r) =>
          conflictCols.every((col) => r[col] !== undefined && r[col] === item[col]),
        );
        if (existing) {
          if (!upsertOpts.ignoreDuplicates) {
            const { id: _keepId, created_at: _keepCreated, ...rest } = item;
            Object.assign(existing, rest);
            upserted.push({ ...existing });
          }
        } else {
          const prepared = applyDefaults(tableName, item);
          rows.push(prepared);
          upserted.push({ ...prepared });
        }
      }
      return { data: upserted, error: null };
    }

    const builder = {
      select(_cols?: string) {
        return builder;
      },
      insert(payload: RowRecord | RowRecord[]) {
        operation = "insert";
        mutationPayload = payload;
        return builder;
      },
      update(payload: RowRecord) {
        operation = "update";
        mutationPayload = payload;
        return builder;
      },
      delete() {
        operation = "delete";
        return builder;
      },
      upsert(
        payload: RowRecord | RowRecord[],
        opts?: { onConflict?: string; ignoreDuplicates?: boolean },
      ) {
        operation = "upsert";
        mutationPayload = payload;
        upsertOpts = opts ?? {};
        return builder;
      },
      eq(col: string, val: unknown) {
        predicates.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: readonly unknown[]) {
        const set = new Set(vals);
        predicates.push((r) => set.has(r[col]));
        return builder;
      },
      like(col: string, pattern: string) {
        if (pattern.endsWith("%")) {
          const prefix = pattern.slice(0, -1);
          predicates.push((r) => typeof r[col] === "string" && String(r[col]).startsWith(prefix));
        } else {
          predicates.push((r) => r[col] === pattern);
        }
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCol = col;
        orderAsc = opts?.ascending ?? true;
        return builder;
      },
      maybeSingle: async () => {
        const res = execute();
        return { data: res.data[0] ?? null, error: null };
      },
      single: async () => {
        const res = execute();
        if (!res.data[0]) {
          return { data: null, error: { message: "Nenhum registro retornado" } };
        }
        return { data: res.data[0], error: null };
      },
      then<TResult1 = { data: RowRecord[]; error: null }, TResult2 = never>(
        onfulfilled?:
          | ((value: { data: RowRecord[]; error: null }) => TResult1 | PromiseLike<TResult1>)
          | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ): Promise<TResult1 | TResult2> {
        return Promise.resolve(execute()).then(onfulfilled, onrejected);
      },
    };

    return builder;
  }

  const db = {
    from(tableName: string) {
      return createQueryBuilder(tableName);
    },
  } as unknown as SupabaseClient;

  return { db, tables };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// UUIDs determinísticos de teste
const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const ORG_C = "33333333-3333-4333-8333-333333333333";
const USER_ADMIN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_MANAGER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_AGENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BRAND_PRIME = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BRAND_SEC = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

beforeEach(() => {
  resetDismissedLegacyFingerprintsForTests();
  delete process.env.ZERNIO_PLATFORM_API_KEY;
  delete process.env.MATON_API_KEY;
  delete process.env.ZERNIO_API_BASE_URL;
  delete process.env.MATON_API_BASE_URL;
  chaveInstalacaoMock.mockResolvedValue(null);
  valorInstalacaoMock.mockImplementation(async (chave: string) => ({ valor: process.env[chave] ?? null, fonte: "env" }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// ============================================================================
// 1. IDENTIDADE SOCIAL CANÔNICA DETERMINÍSTICA
// ============================================================================

describe("Identidade Social Canônica (resolveCanonicalSocialIdentity)", () => {
  it("reconcilia Página do Facebook pelo page_id numérico entre Zernio e Maton e recusa perfil pessoal", () => {
    const zernioFb = resolveCanonicalSocialIdentity({
      provider: "zernio",
      network: "facebook",
      accountType: "page",
      nativePlatformId: "109283746501",
      displayName: "Clínica Bela Vista",
    });
    const matonFb = resolveCanonicalSocialIdentity({
      provider: "maton",
      network: "facebook-page",
      accountType: "page",
      nativePlatformId: "page:109283746501",
      displayName: "Bela Vista Oficial",
    });
    expect(zernioFb).toBe("facebook:page:109283746501");
    expect(matonFb).toBe("facebook:page:109283746501");

    expect(
      resolveCanonicalSocialIdentity({
        network: "facebook",
        accountType: "personal",
        nativePlatformId: "109283746501",
      }),
    ).toBeNull();
  });

  it("reconcilia LinkedIn Company Page por URN ou ID numérico e diferencia perfil pessoal com/sem vanityName", () => {
    expect(extractLinkedInOrganizationId("urn:li:organization:778899", false)).toBe("778899");
    expect(extractLinkedInOrganizationId("778899", true)).toBe("778899");
    expect(extractLinkedInOrganizationId("778899", false)).toBeNull();

    const zernioOrg = resolveCanonicalSocialIdentity({
      provider: "zernio",
      network: "linkedin",
      accountType: "organization",
      nativePlatformId: "778899",
    });
    const matonOrg = resolveCanonicalSocialIdentity({
      provider: "maton",
      network: "linkedin-community-management",
      accountType: "organization",
      nativePlatformId: "urn:li:organization:778899",
    });
    expect(zernioOrg).toBe("linkedin:organization:778899");
    expect(matonOrg).toBe("linkedin:organization:778899");

    // Perfil pessoal sem vanityName: person.id varia por app OAuth -> retorna null e preserva nativePlatformId
    const personalInput = {
      provider: "maton" as const,
      network: "linkedin",
      accountType: "personal",
      nativePlatformId: "urn:li:person:AbCdEf123",
      displayName: "Maria Oliveira",
    };
    expect(resolveCanonicalSocialIdentity(personalInput)).toBeNull();
    expect(extractNativePlatformId(personalInput)).toBe("urn:li:person:AbCdEf123");

    // Perfil pessoal com vanityName verificado pela API -> reconcilia em minúsculas
    expect(
      resolveCanonicalSocialIdentity({
        provider: "zernio",
        network: "linkedin",
        accountType: "personal",
        nativePlatformId: "urn:li:person:OutroIdOAuth",
        vanityName: "Maria-Oliveira-CEO",
      }),
    ).toBe("linkedin:vanity:maria-oliveira-ceo");
  });

  it("normaliza Perfil da Empresa no Google (GBP) extraindo {loc} mesmo com contas de administradores distintos", () => {
    expect(extractGbpLocationId("accounts/100200300/locations/9988776655")).toBe("9988776655");
    expect(extractGbpLocationId("locations/9988776655")).toBe("9988776655");

    const admin1Zernio = resolveCanonicalSocialIdentity({
      provider: "zernio",
      network: "googlebusiness",
      accountType: "location",
      locationResourceName: "accounts/111111111/locations/4455667788",
      displayName: "Unidade Paulista",
    });
    const admin2Maton = resolveCanonicalSocialIdentity({
      provider: "maton",
      network: "google-business-profile",
      accountType: "location",
      locationResourceName: "accounts/999999999/locations/4455667788",
      displayName: "Unidade Av. Paulista - Matriz",
    });
    expect(admin1Zernio).toBe("gbp:location:4455667788");
    expect(admin2Maton).toBe("gbp:location:4455667788");

    expect(
      resolveCanonicalSocialIdentity({
        network: "googlebusiness",
        accountType: "location",
        placeId: "ChIJ0WGkg4FEzpQRrlsz_whLqZs",
      }),
    ).toBe("gbp:place:ChIJ0WGkg4FEzpQRrlsz_whLqZs");
  });

  it("reconcilia YouTube, Telegram (-100...), Instagram, Twitter, Bluesky e Pinterest", () => {
    expect(
      resolveCanonicalSocialIdentity({
        network: "youtube",
        accountType: "channel",
        channelId: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
      }),
    ).toBe("youtube:channel:UC_x5XG1OV2P6uZZ5FSM9Ttw");

    // Telegram: Zernio (platformUserId) vs Maton (getChat)
    const zernioTg = resolveCanonicalSocialIdentity({
      provider: "zernio",
      network: "telegram",
      accountType: "channel",
      platformUserId: -1001827364555,
    });
    const matonTg = resolveCanonicalSocialIdentity({
      provider: "maton",
      network: "telegram",
      accountType: "supergroup",
      chatId: "-1001827364555",
    });
    expect(zernioTg).toBe("telegram:chat:-1001827364555");
    expect(matonTg).toBe("telegram:chat:-1001827364555");

    // Bot Telegram antes de getChat não representa um canal
    expect(
      resolveCanonicalSocialIdentity({
        provider: "maton",
        network: "telegram",
        accountType: "bot",
        nativePlatformId: "654321987",
      }),
    ).toBeNull();

    expect(
      resolveCanonicalSocialIdentity({
        network: "instagram",
        accountType: "business",
        nativePlatformId: "17841405822304914",
      }),
    ).toBe("instagram:ig_user:17841405822304914");

    expect(
      resolveCanonicalSocialIdentity({
        network: "twitter",
        accountType: "user",
        nativePlatformId: "2244994945",
      }),
    ).toBe("twitter:user:2244994945");

    expect(
      resolveCanonicalSocialIdentity({
        network: "bluesky",
        accountType: "user",
        did: "did:plc:z72i7hdynmk6r22z27h6tvur",
      }),
    ).toBe("bluesky:did:did:plc:z72i7hdynmk6r22z27h6tvur");

    expect(
      resolveCanonicalSocialIdentity({
        network: "pinterest",
        accountType: "board",
        boardId: "887766554433",
      }),
    ).toBe("pinterest:board:887766554433");
  });

  it("NUNCA deduz identidade canônica apenas por displayName ou handle mutável", () => {
    const networks = [
      "facebook",
      "linkedin",
      "googlebusiness",
      "youtube",
      "telegram",
      "instagram",
      "twitter",
      "bluesky",
      "pinterest",
      "tiktok",
      "threads",
    ];
    for (const network of networks) {
      expect(
        resolveCanonicalSocialIdentity({
          provider: "zernio",
          network,
          accountType: "page",
          displayName: "Loja Oficial Centro",
          handle: "@lojaoficialcentro",
        }),
      ).toBeNull();
    }
  });
});

// ============================================================================
// 2. DESCOBERTA E VALIDAÇÃO ZERNIO + MATON
// ============================================================================

describe("Provedor Zernio: paginação, exclusão de Ads, saúde/escopos e validação", () => {
  it("pagina por cursor, filtra plataformas de anúncios e enriquece saúde e escopos", async () => {
    expect(ZERNIO_EXCLUDED_AD_PLATFORMS).toEqual([
      "metaads",
      "googleads",
      "linkedinads",
      "pinterestads",
      "tiktokads",
    ]);

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url === "https://zernio.com/api/v1/accounts?limit=100&excludeHidden=true") {
        return jsonResponse({
          accounts: [
            {
              _id: "z_fb_1",
              platform: "facebook",
              displayName: "Página Matriz",
              username: "paginamatriz",
              isActive: true,
              profileId: { _id: "prof_1" },
              pageId: "555666777",
            },
            {
              _id: "z_ads_1",
              platform: "metaads",
              displayName: "Conta de Anúncios Meta",
              isActive: true,
              profileId: "prof_1",
            },
            {
              _id: "z_ads_2",
              platform: "googleads",
              displayName: "Conta Google Ads",
              isActive: true,
              profileId: "prof_1",
            },
          ],
          pagination: { nextCursor: "cur_2" },
        });
      }
      if (url === "https://zernio.com/api/v1/accounts?limit=100&excludeHidden=true&cursor=cur_2") {
        return jsonResponse({
          accounts: [
            {
              _id: "z_gbp_1",
              platform: "googlebusiness",
              displayName: "Ficha Google Matriz",
              isActive: true,
              profileId: "prof_1",
              locationName: "accounts/42/locations/777888999",
            },
            {
              _id: "z_ads_3",
              platform: "tiktokads",
              displayName: "TikTok Ads",
              isActive: true,
            },
          ],
          pagination: { nextCursor: null },
        });
      }
      if (url === "https://zernio.com/api/v1/accounts/health") {
        return jsonResponse({
          accounts: [
            {
              accountId: "z_fb_1",
              status: "healthy",
              accountType: "page",
              permissions: {
                posting: true,
                analytics: true,
                comments: { granted: true, scopes: ["pages_manage_engagement"] },
                messaging: false,
              },
              missingRequired: [],
            },
            {
              accountId: "z_gbp_1",
              status: "healthy",
              accountType: "location",
              permissions: { posting: true },
              missingRequired: ["business.manage"],
            },
          ],
        });
      }
      return jsonResponse({ error: "not_found" }, 404);
    });

    vi.stubGlobal("fetch", fetchMock);

    const discovered = await discoverZernioDestinations("zk_live_chave_1");
    expect(discovered).toHaveLength(2);

    const fb = discovered.find((d) => d.remoteDestinationId === "z_fb_1")!;
    expect(fb.network).toBe("facebook");
    expect(fb.accountType).toBe("page");
    expect(fb.canonicalIdentityKey).toBe("facebook:page:555666777");
    expect(fb.healthStatus).toBe("healthy");
    expect(fb.grantedScopes).toEqual([
      "analytics",
      "comments",
      "pages_manage_engagement",
      "posting",
    ]);
    expect(fb.missingScopes).toEqual([]);

    const gbp = discovered.find((d) => d.remoteDestinationId === "z_gbp_1")!;
    expect(gbp.network).toBe("googlebusiness");
    expect(gbp.canonicalIdentityKey).toBe("gbp:location:777888999");
    // missingRequired > 0 rebaixa healthy -> warning
    expect(gbp.healthStatus).toBe("warning");
    expect(gbp.missingScopes).toEqual(["business.manage"]);
  });

  it("degrada graciosamente se /accounts/health retornar 404 e diferencia invalid, credential_validated e account_connected", async () => {
    // 1. Credencial inválida (401)
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ message: "Unauthorized" }, 401)),
    );
    const invalidRes = await validateZernioCredential("zk_invalida");
    expect(invalidRes.valid).toBe(false);
    expect(invalidRes.connectionState).toBe("invalid");

    // 2. Credencial válida porém sem contas conectadas
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ accounts: [], pagination: {} }, 200)),
    );
    const emptyValidRes = await validateZernioCredential("zk_sem_contas");
    expect(emptyValidRes.valid).toBe(true);
    expect(emptyValidRes.connectionState).toBe("credential_validated");
    expect(emptyValidRes.activeDestinationsCount).toBe(0);

    // 3. Credencial válida com conta ativa e /accounts/health retornando 404
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        if (String(input).endsWith("/accounts/health")) {
          return jsonResponse({ error: "not_found" }, 404);
        }
        return jsonResponse({
          accounts: [
            {
              _id: "z_yt_1",
              platform: "youtube",
              displayName: "Canal Oficial",
              isActive: true,
              channelId: "UC1234567890abcdef",
            },
          ],
        });
      }),
    );
    const connectedRes = await validateZernioCredential("zk_com_youtube");
    expect(connectedRes.valid).toBe(true);
    expect(connectedRes.connectionState).toBe("account_connected");
    expect(connectedRes.destinations[0]?.canonicalIdentityKey).toBe(
      "youtube:channel:UC1234567890abcdef",
    );
    expect(connectedRes.destinations[0]?.healthStatus).toBe("healthy");
  });
});

describe("Provedor Maton: cabeçalho obrigatório Maton-Connection, slugs reais e subcontas", () => {
  it("mantém apenas os 5 slugs reais no gateway Maton e exige Maton-Connection não vazio", async () => {
    expect(MATON_SUPPORTED_APPS).toEqual([
      "facebook-page",
      "linkedin",
      "linkedin-community-management",
      "google-business-profile",
      "telegram",
    ]);

    await expect(
      matonGatewayRequest("mk_live_1", "   ", `/facebook-page/${graphVersion()}/me/accounts`),
    ).rejects.toThrow(ProviderDiscoveryError);
  });

  it("expande páginas FB, perfil e orgs LinkedIn, locais GBP e bot Telegram enviando sempre Maton-Connection", async () => {
    const gatewayCalls: Array<{ url: string; headers: Record<string, string>; method: string }> =
      [];

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const headers = (init?.headers ?? {}) as Record<string, string>;

      if (url === "https://api.maton.ai/connections") {
        return jsonResponse({
          connections: [
            { connection_id: "conn_fb_1", app: "facebook-page", status: "ACTIVE" },
            { connection_id: "conn_li_me", app: "linkedin", status: "ACTIVE" },
            {
              connection_id: "conn_li_org",
              app: "linkedin-community-management",
              status: "ACTIVE",
            },
            { connection_id: "conn_gbp_1", app: "google-business-profile", status: "ACTIVE" },
            { connection_id: "conn_tg_1", app: "telegram", status: "ACTIVE" },
            // Slugs inexistentes ou inativos que devem ser ignorados:
            { connection_id: "conn_fake_ig", app: "instagram", status: "ACTIVE" },
            { connection_id: "conn_fake_tt", app: "tiktok", status: "ACTIVE" },
            { connection_id: "conn_fake_fbp", app: "facebook-pages", status: "ACTIVE" },
            { connection_id: "conn_inactive", app: "telegram", status: "PENDING" },
          ],
        });
      }

      gatewayCalls.push({ url, headers, method });
      // Invariante inegociável: toda chamada ao gateway precisa carregar Maton-Connection!
      expect(headers["Maton-Connection"]).toBeTruthy();

      if (
        url ===
        `https://api.maton.ai/facebook-page/${graphVersion()}/me/accounts?fields=id,name,category,username`
      ) {
        expect(headers["Maton-Connection"]).toBe("conn_fb_1");
        return jsonResponse({
          data: [
            {
              id: "555666777",
              name: "Página Matriz",
              category: "Saúde",
              username: "paginamatriz",
              access_token: "TOKEN_SENSIVEL_DE_PAGINA_QUE_NAO_PODE_VAZAR",
            },
          ],
        });
      }

      if (url === "https://api.maton.ai/linkedin/rest/me") {
        expect(headers["Maton-Connection"]).toBe("conn_li_me");
        expect(headers["X-Restli-Protocol-Version"]).toBe("2.0.0");
        expect(headers["LinkedIn-Version"]).toBe("202606");
        return jsonResponse({
          id: "person_abc",
          localizedFirstName: "Carlos",
          localizedLastName: "Mendes",
          vanityName: "carlos-mendes",
        });
      }

      if (
        url ===
        "https://api.maton.ai/linkedin-community-management/rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED"
      ) {
        expect(headers["Maton-Connection"]).toBe("conn_li_org");
        expect(headers["X-Restli-Protocol-Version"]).toBe("2.0.0");
        expect(headers["LinkedIn-Version"]).toBe("202606");
        return jsonResponse({
          elements: [{ organization: "urn:li:organization:889900", state: "APPROVED" }],
        });
      }

      if (url === "https://api.maton.ai/linkedin-community-management/rest/organizations/889900") {
        expect(headers["Maton-Connection"]).toBe("conn_li_org");
        return jsonResponse({
          id: 889900,
          localizedName: "Grupo Horizonte S.A.",
          vanityName: "grupo-horizonte",
        });
      }

      if (url === "https://api.maton.ai/google-business-profile/v1/accounts") {
        expect(headers["Maton-Connection"]).toBe("conn_gbp_1");
        return jsonResponse({
          accounts: [{ name: "accounts/999000", accountName: "Conta Google Corporativa" }],
        });
      }

      if (
        url ===
        "https://api.maton.ai/google-business-profile/v1/accounts/999000/locations?readMask=name,title,metadata"
      ) {
        expect(headers["Maton-Connection"]).toBe("conn_gbp_1");
        return jsonResponse({
          locations: [
            {
              name: "accounts/999000/locations/777888999",
              title: "Ficha Google Matriz",
              metadata: { placeId: "ChIJ_place_matriz_01" },
            },
          ],
        });
      }

      if (url === "https://api.maton.ai/telegram/:token/getMe") {
        expect(headers["Maton-Connection"]).toBe("conn_tg_1");
        return jsonResponse({
          ok: true,
          result: { id: 918273645, is_bot: true, first_name: "Bot Avisos", username: "avisos_bot" },
        });
      }

      if (url === "https://api.maton.ai/telegram/:token/getChat") {
        expect(headers["Maton-Connection"]).toBe("conn_tg_1");
        expect(method).toBe("POST");
        return jsonResponse({
          ok: true,
          result: {
            id: -1001827364555,
            title: "Canal Avisos Clientes",
            username: "avisos_clientes",
            type: "channel",
          },
        });
      }

      return jsonResponse({ error: "unexpected_url", url }, 500);
    });

    vi.stubGlobal("fetch", fetchMock);

    const discovered = await discoverMatonDestinations("mk_live_completa");
    expect(discovered).toHaveLength(5);
    expect(gatewayCalls.length).toBeGreaterThanOrEqual(7);

    // Verifica IDs expandidos, tipos e chaves de identidade canônica reconciliáveis com Zernio
    const fb = discovered.find(
      (d) => d.remoteDestinationId === "maton:facebook-page:conn_fb_1:555666777",
    )!;
    expect(fb.network).toBe("facebook");
    expect(fb.accountType).toBe("page");
    expect(fb.canonicalIdentityKey).toBe("facebook:page:555666777");
    expect(JSON.stringify(fb)).not.toContain("TOKEN_SENSIVEL_DE_PAGINA_QUE_NAO_PODE_VAZAR");

    const liPersonal = discovered.find(
      (d) => d.remoteDestinationId === "maton:linkedin:conn_li_me:person_abc",
    )!;
    expect(liPersonal.network).toBe("linkedin");
    expect(liPersonal.accountType).toBe("personal");
    expect(liPersonal.canonicalIdentityKey).toBe("linkedin:vanity:carlos-mendes");

    const liOrg = discovered.find(
      (d) => d.remoteDestinationId === "maton:linkedin-org:conn_li_org:889900",
    )!;
    expect(liOrg.network).toBe("linkedin");
    expect(liOrg.accountType).toBe("organization");
    expect(liOrg.displayName).toBe("Grupo Horizonte S.A.");
    expect(liOrg.canonicalIdentityKey).toBe("linkedin:organization:889900");

    const gbp = discovered.find(
      (d) =>
        d.remoteDestinationId === "maton:gbp:conn_gbp_1:accounts/999000/locations/777888999",
    )!;
    expect(gbp.network).toBe("googlebusiness");
    expect(gbp.accountType).toBe("location");
    expect(gbp.canonicalIdentityKey).toBe("gbp:location:777888999");

    const tgBot = discovered.find(
      (d) => d.remoteDestinationId === "maton:telegram:conn_tg_1:918273645",
    )!;
    expect(tgBot.network).toBe("telegram");
    expect(tgBot.accountType).toBe("bot");
    expect(tgBot.canonicalIdentityKey).toBeNull();

    // Valida canal Telegram via getChat com Maton-Connection explícito
    const resolvedChat = await resolveMatonTelegramChat(
      "mk_live_completa",
      "conn_tg_1",
      "@avisos_clientes",
    );
    expect(resolvedChat.chatId).toBe("-1001827364555");
    expect(resolvedChat.canonicalIdentityKey).toBe("telegram:chat:-1001827364555");

    // Validação de credencial Maton sem conexões suportadas ativas -> credential_validated
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          connections: [{ connection_id: "c_mail", app: "gmail", status: "ACTIVE" }],
        }),
      ),
    );
    const validNoSocial = await validateMatonCredential("mk_so_email");
    expect(validNoSocial.valid).toBe(true);
    expect(validNoSocial.connectionState).toBe("credential_validated");
    expect(validNoSocial.activeDestinationsCount).toBe(0);
  });
});

// ============================================================================
// 3. MÚLTIPLAS CONTAS, PERMISSÕES GRANULARES, REVOGAÇÃO E ESTADOS OPERACIONAIS
// ============================================================================

describe("Cofre de Conexões, Múltiplas Contas (3+), Grants Granulares e Ciclo de Estados", () => {
  it("suporta 3+ contas Zernio/Maton, bloqueia destinos sem grant em conexões amplas e alerta identidade duplicada", async () => {
    const { db } = createFakeMarketingDb({
      organizations: [
        { id: ORG_A, status: "active" },
        { id: ORG_B, status: "active" },
        { id: ORG_C, status: "active" },
      ],
    });

    // Mock HTTP roteado pela chave Bearer para simular 4 contas distintas simultâneas
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const auth = ((init?.headers ?? {}) as Record<string, string>).Authorization ?? "";

        // Conta 1: Zernio dedicada exclusivamente à ORG_A (Facebook Page 555666777 + Instagram)
        if (auth === "Bearer zk_conta_org_a") {
          if (url.includes("/accounts/health")) return jsonResponse({ accounts: [] });
          return jsonResponse({
            accounts: [
              {
                _id: "z_a_fb",
                platform: "facebook",
                displayName: "FB Empresa A (Zernio)",
                isActive: true,
                pageId: "555666777",
              },
              {
                _id: "z_a_ig",
                platform: "instagram",
                displayName: "IG Empresa A",
                isActive: true,
                platformUserId: "178400001",
              },
            ],
          });
        }

        // Conta 2: Zernio de Agência com escopo amplo (ORG_A e ORG_B) -> NÃO pode auto-compartilhar!
        if (auth === "Bearer zk_agencia_ampla") {
          if (url.includes("/accounts/health")) return jsonResponse({ accounts: [] });
          return jsonResponse({
            accounts: [
              {
                _id: "z_ag_li_a",
                platform: "linkedin",
                displayName: "LinkedIn Empresa A",
                isActive: true,
                organizationId: "111222",
                accountType: "organization",
              },
              {
                _id: "z_ag_li_b",
                platform: "linkedin",
                displayName: "LinkedIn Empresa B",
                isActive: true,
                organizationId: "333444",
                accountType: "organization",
              },
            ],
          });
        }

        // Conta 3: Zernio global (scope_mode = 'all') ainda sem contas conectadas -> credential_validated
        if (auth === "Bearer zk_global_vazia") {
          return jsonResponse({ accounts: [] });
        }

        // Conta 4: Maton compartilhada (ORG_A e ORG_C) expondo a MESMA Página FB 555666777 + Bot Telegram
        if (auth === "Bearer mk_gateway_compartilhado") {
          if (url === "https://api.maton.ai/connections") {
            return jsonResponse({
              connections: [
                { connection_id: "m_fb_conn", app: "facebook-page", status: "ACTIVE" },
                { connection_id: "m_tg_conn", app: "telegram", status: "ACTIVE" },
              ],
            });
          }
          if (url.includes(`/facebook-page/${graphVersion()}/me/accounts`)) {
            return jsonResponse({
              data: [{ id: "555666777", name: "FB Empresa A (Maton)" }],
            });
          }
          if (url.includes("/telegram/:token/getMe")) {
            return jsonResponse({
              ok: true,
              result: { id: 909090, first_name: "Bot Corporativo", username: "corp_bot" },
            });
          }
        }

        return jsonResponse({ error: "unauthorized" }, 401);
      }),
    );

    // 1. Cadastra Conta 1 (Zernio dedicada a UMA empresa: ORG_A) -> recebe grants automáticos!
    const c1 = await saveProviderConnection(
      {
        provider: "zernio",
        label: "Zernio Exclusiva Empresa A",
        apiKey: "zk_conta_org_a",
        scopeMode: "selected",
        allowedOrganizationIds: [ORG_A],
        enabled: true,
        validateNow: true,
      },
      { db, actorUserId: USER_ADMIN },
    );
    expect(c1.connection.connectionState).toBe("account_connected");
    expect(c1.autoGrantedCount).toBe(2);

    // 2. Cadastra Conta 2 (Zernio Agência com 2 empresas: ORG_A e ORG_B) -> ZERO grants automáticos!
    const c2 = await saveProviderConnection(
      {
        provider: "zernio",
        label: "Zernio Agência Multicliente",
        apiKey: "zk_agencia_ampla",
        scopeMode: "selected",
        allowedOrganizationIds: [ORG_A, ORG_B],
        enabled: true,
        validateNow: true,
      },
      { db, actorUserId: USER_ADMIN },
    );
    expect(c2.connection.connectionState).toBe("account_connected");
    expect(c2.autoGrantedCount).toBe(0);

    // 3. Cadastra Conta 3 (Zernio Global sem contas conectadas) -> credential_validated e ZERO grants
    const c3 = await saveProviderConnection(
      {
        provider: "zernio",
        label: "Zernio Reserva Global",
        apiKey: "zk_global_vazia",
        scopeMode: "all",
        enabled: true,
        validateNow: true,
      },
      { db, actorUserId: USER_ADMIN },
    );
    expect(c3.connection.connectionState).toBe("credential_validated");
    expect(c3.autoGrantedCount).toBe(0);

    // 4. Cadastra Conta 4 (Maton com escopo amplo: ORG_A e ORG_C) -> ZERO grants automáticos!
    const c4 = await saveProviderConnection(
      {
        provider: "maton",
        label: "Maton Gateway Corporativo",
        apiKey: "mk_gateway_compartilhado",
        scopeMode: "selected",
        allowedOrganizationIds: [ORG_A, ORG_C],
        enabled: true,
        validateNow: true,
      },
      { db, actorUserId: USER_ADMIN },
    );
    expect(c4.connection.connectionState).toBe("account_connected");
    expect(c4.autoGrantedCount).toBe(0);

    const allConns = await listSafeMarketingConnections({ db, isPlatformAdmin: true });
    expect(allConns).toHaveLength(4);

    // ORG_B ainda NÃO recebeu nenhum grant explícito da Conta 2 -> não enxerga nem decifra destinos da ORG_A!
    expect(await listAuthorizedDestinationsForOrg(ORG_B, { db })).toEqual([]);
    await expect(
      getDecryptedConnectionForAuthorizedTarget(ORG_B, c2.connection.id, "z_ag_li_a", { db }),
    ).rejects.toThrow(/não foi liberado/i);

    // ORG_A só enxerga até aqui os 2 destinos da sua conexão exclusiva (c1)
    const orgAInitial = await listAuthorizedDestinationsForOrg(ORG_A, { db });
    expect(orgAInitial.map((d) => d.remoteDestinationId)).toEqual(["z_a_fb", "z_a_ig"]);
    expect(orgAInitial.every((d) => d.duplicateIdentityWarning === null)).toBe(true);

    // Concede explicitamente LinkedIn B apenas para ORG_B (com minRole = 'admin' e lista de usuários)
    await upsertDestinationGrant(
      {
        organizationId: ORG_B,
        connectionId: c2.connection.id,
        remoteDestinationId: "z_ag_li_b",
        brandId: BRAND_PRIME,
        enabled: true,
        minRole: "admin",
        allowedUserIds: [USER_ADMIN],
      },
      { db, actorUserId: USER_ADMIN },
    );

    // Verifica filtragem por papel (agent/manager barrados, admin liberado) e allowed_user_ids + brandId
    expect(
      await listAuthorizedDestinationsForOrg(ORG_B, {
        db,
        userId: USER_MANAGER,
        userRole: "manager",
      }),
    ).toHaveLength(0);

    expect(
      await listAuthorizedDestinationsForOrg(ORG_B, {
        db,
        userId: USER_AGENT,
        userRole: "admin",
      }),
    ).toHaveLength(0);

    expect(
      await listAuthorizedDestinationsForOrg(ORG_B, {
        db,
        userId: USER_ADMIN,
        userRole: "admin",
        brandId: BRAND_SEC,
      }),
    ).toHaveLength(0);

    const orgBAdmin = await listAuthorizedDestinationsForOrg(ORG_B, {
      db,
      userId: USER_ADMIN,
      userRole: "admin",
      brandId: BRAND_PRIME,
    });
    expect(orgBAdmin).toHaveLength(1);
    expect(orgBAdmin[0]?.remoteDestinationId).toBe("z_ag_li_b");

    // Tentativa de conceder destino de c4 (ORG_A, ORG_C) para ORG_B (fora do escopo da conexão) falha!
    await expect(
      upsertDestinationGrant(
        {
          organizationId: ORG_B,
          connectionId: c4.connection.id,
          remoteDestinationId: "maton:facebook-page:m_fb_conn:555666777",
          enabled: true,
          minRole: "manager",
        },
        { db },
      ),
    ).rejects.toThrow(/escopo permitido/i);

    // Concede para ORG_A a mesma Página FB 555666777 via Maton -> dispara duplicateIdentityWarning!
    const matonGrantA = await upsertDestinationGrant(
      {
        organizationId: ORG_A,
        connectionId: c4.connection.id,
        remoteDestinationId: "maton:facebook-page:m_fb_conn:555666777",
        enabled: true,
        minRole: "manager",
      },
      { db, actorUserId: USER_ADMIN },
    );

    const orgAWithDup = await listAuthorizedDestinationsForOrg(ORG_A, { db });
    expect(orgAWithDup).toHaveLength(3);
    const fbZernio = orgAWithDup.find((d) => d.remoteDestinationId === "z_a_fb")!;
    const fbMaton = orgAWithDup.find(
      (d) => d.remoteDestinationId === "maton:facebook-page:m_fb_conn:555666777",
    )!;
    expect(fbZernio.canonicalIdentityKey).toBe("facebook:page:555666777");
    expect(fbMaton.canonicalIdentityKey).toBe("facebook:page:555666777");
    expect(fbZernio.duplicateIdentityWarning).toContain("facebook:page:555666777");
    expect(fbZernio.duplicateIdentityWarning).toContain("Maton");
    expect(fbMaton.duplicateIdentityWarning).toContain("Zernio");

    // Decifragem autorizada funciona enquanto o grant está ativo
    const decryptedOk = await getDecryptedConnectionForAuthorizedTarget(
      ORG_A,
      c4.connection.id,
      "maton:facebook-page:m_fb_conn:555666777",
      { db, userId: USER_MANAGER, userRole: "manager" },
    );
    expect(decryptedOk.apiKey).toBe("mk_gateway_compartilhado");
    expect(decryptedOk.grantId).toBe(matonGrantA.id);

    // Revogação do grant bloqueia imediatamente publicação agendada (getDecryptedConnectionForAuthorizedTarget)
    await revokeDestinationGrant(ORG_A, matonGrantA.id, { db });
    await expect(
      getDecryptedConnectionForAuthorizedTarget(
        ORG_A,
        c4.connection.id,
        "maton:facebook-page:m_fb_conn:555666777",
        { db },
      ),
    ).rejects.toThrow(/revogada/i);

    // Alerta de duplicidade desaparece para ORG_A assim que a rota duplicada é revogada
    const orgAAfterRevoke = await listAuthorizedDestinationsForOrg(ORG_A, { db });
    expect(orgAAfterRevoke).toHaveLength(2);
    expect(orgAAfterRevoke.every((d) => d.duplicateIdentityWarning === null)).toBe(true);
  });

  it("percorre e diferencia fielmente os estados key_saved -> credential_validated -> account_connected -> publish_verified -> disabled -> invalid", async () => {
    expect(
      resolveConnectionLifecycleState({ enabled: true, activeDestinationsCount: 0 }),
    ).toBe("key_saved");
    expect(
      resolveConnectionLifecycleState({
        enabled: true,
        validated: true,
        activeDestinationsCount: 0,
      }),
    ).toBe("credential_validated");
    expect(
      resolveConnectionLifecycleState({
        enabled: true,
        validated: true,
        activeDestinationsCount: 2,
      }),
    ).toBe("account_connected");
    expect(
      resolveConnectionLifecycleState({
        enabled: true,
        validated: true,
        activeDestinationsCount: 2,
        hasPublishVerifiedDestination: true,
      }),
    ).toBe("publish_verified");

    const { db } = createFakeMarketingDb({
      organizations: [{ id: ORG_A, status: "active" }],
    });

    // 1. Salva chave sem validar online -> key_saved
    const saved = await saveProviderConnection(
      {
        provider: "zernio",
        label: "Zernio Ciclo Completo",
        apiKey: "zk_ciclo_1234",
        scopeMode: "selected",
        allowedOrganizationIds: [ORG_A],
        enabled: true,
        validateNow: false,
      },
      { db },
    );
    expect(saved.connection.connectionState).toBe("key_saved");
    const connId = saved.connection.id;

    // 2. Sincroniza quando ainda não há contas conectadas -> credential_validated
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ accounts: [] })),
    );
    const validatedEmpty = await syncProviderConnection(connId, { db });
    expect(validatedEmpty.connection.connectionState).toBe("credential_validated");

    // 3. Sincroniza após conectar conta social -> account_connected
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        if (String(input).includes("/accounts/health")) return jsonResponse({ accounts: [] });
        return jsonResponse({
          accounts: [
            {
              _id: "z_ig_ciclo",
              platform: "instagram",
              displayName: "IG Ciclo",
              isActive: true,
              platformUserId: "178499999",
            },
          ],
        });
      }),
    );
    const connected = await syncProviderConnection(connId, { db });
    expect(connected.connection.connectionState).toBe("account_connected");

    // 4. Confirma publicação real -> publish_verified (e mantém em novo sync!)
    await markDestinationPublishVerified(connId, "z_ig_ciclo", { db });
    const afterVerifyList = await listSafeMarketingConnections({ db, isPlatformAdmin: true });
    expect(afterVerifyList[0]?.connectionState).toBe("publish_verified");

    const resynced = await syncProviderConnection(connId, { db });
    expect(resynced.connection.connectionState).toBe("publish_verified");

    // 5. Desativa e reativa conexão -> disabled e de volta a publish_verified
    const disabledConn = await toggleProviderConnection(connId, false, { db });
    expect(disabledConn.connectionState).toBe("disabled");
    await expect(
      getDecryptedConnectionForAuthorizedTarget(ORG_A, connId, "z_ig_ciclo", { db }),
    ).rejects.toThrow(/desativada/i);

    const reenabledConn = await toggleProviderConnection(connId, true, { db });
    expect(reenabledConn.connectionState).toBe("publish_verified");

    // 6. Chave revogada no provedor (HTTP 401) -> invalid
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: "revoked" }, 401)),
    );
    const invalidSync = await syncProviderConnection(connId, { db });
    expect(invalidSync.connection.connectionState).toBe("invalid");
    await expect(
      getDecryptedConnectionForAuthorizedTarget(ORG_A, connId, "z_ig_ciclo", { db }),
    ).rejects.toThrow(/inválida/i);
  });

  it("migra conexões legadas (platform_config, channel_integrations e chaves de ambiente) de forma idempotente sem recadastro", async () => {
    const legacyId = "99999999-9999-4999-8999-999999999999";
    const legacyPlainKey = "zk_legada_platform_cfg";
    const legacyConn: MarketingConnection = {
      id: legacyId,
      provider: "zernio",
      label: "Zernio Legada",
      encryptedKey: `enc::${legacyPlainKey}`,
      fingerprint: computeCredentialFingerprint(legacyPlainKey),
      last4: "m_cfg".slice(-4),
      access: { mode: "selected", organizationIds: [ORG_A] },
      enabled: true,
      syncedAt: "2026-11-10T12:00:00.000Z",
      destinations: [
        {
          id: "z_leg_fb",
          platform: "facebook",
          label: "Página Legada",
          status: "ACTIVE",
          profileId: "prof_leg",
        },
      ],
    };

    process.env.MATON_API_KEY = "mk_env_desatualizada_0000";
    valorInstalacaoMock.mockResolvedValue({ valor: "mk_painel_instalacao_9876", fonte: "banco" });
    // O valor editado no painel vence o arquivo de ambiente ainda desatualizado.
    process.env.ZERNIO_PLATFORM_API_KEY = "zk_env_desatualizada_0000";
    chaveInstalacaoMock.mockResolvedValue("zk_env_instalacao_1234");

    const { db, tables } = createFakeMarketingDb({
      organizations: [
        { id: ORG_A, status: "active" },
        { id: ORG_B, status: "active" },
      ],
      platform_config: [
        {
          chave: `${MARKETING_PREFIX}LEGADA`,
          valor: JSON.stringify(legacyConn),
        },
      ],
      channel_integrations: [
        {
          organization_id: ORG_B,
          profile_id: "prof_b",
          credential_encrypted: "enc::zk_social_org_b_5555",
        },
      ],
    });

    // Executa duas vezes seguidas para provar idempotência por (provider, credential_fingerprint)
    await ensureLegacyConnectionsMigrated(db);
    await ensureLegacyConnectionsMigrated(db);

    expect(tables.marketing_provider_connections).toHaveLength(4);
    expect(tables.marketing_provider_connections.some(
      (c) => c.credential_encrypted === "enc::zk_env_instalacao_1234",
    )).toBe(true);
    expect(tables.marketing_provider_connections.some(
      (c) => c.credential_encrypted === "enc::zk_env_desatualizada_0000",
    )).toBe(false);

    // Conexão legada de 1 empresa (ORG_A) recebeu grant automático para z_leg_fb
    const orgADests = await listAuthorizedDestinationsForOrg(ORG_A, { db });
    expect(orgADests.map((d) => d.remoteDestinationId)).toEqual(["z_leg_fb"]);

    // Chaves de ambiente globais (scope_mode = 'all') entraram como key_saved e SEM grants automáticos
    const envMaton = tables.marketing_provider_connections.find((c) => c.provider === "maton")!;
    expect(envMaton.scope_mode).toBe("all");
    expect(envMaton.connection_state).toBe("key_saved");
    expect(envMaton.credential_encrypted).toBe("enc::mk_painel_instalacao_9876");
    expect(tables.marketing_provider_connections.some(
      (c) => c.credential_encrypted === "enc::mk_env_desatualizada_0000",
    )).toBe(false);

    // Excluir uma conexão impede que ela ressuscite automaticamente do ambiente na mesma sessão
    await deleteProviderConnection(String(envMaton.id), { db });
    await ensureLegacyConnectionsMigrated(db);
    expect(tables.marketing_provider_connections).toHaveLength(3);
    expect(recordKey(legacyId)).toContain(MARKETING_PREFIX);
  });
});


describe("Connection management ownership", () => {
  it.each([
    ["all", []],
    ["selected", [ORG_B]],
    ["selected", [ORG_A, ORG_B]],
  ] as const)("rejects tenant takeover of scope %s", async (scope, organizations) => {
    const id = randomUUID();
    const { db, tables } = createFakeMarketingDb({
      organizations: [{ id: ORG_A, status: "active" }],
      marketing_provider_connections: [{ id, provider: "zernio", scope_mode: scope,
        allowed_organization_ids: [...organizations], credential_encrypted: "enc::shared-key" }],
    });
    await expect(saveProviderConnection({ id, provider: "zernio", label: "Conexão", scopeMode: "selected",
      allowedOrganizationIds: [ORG_A], validateNow: false }, {
      db, actorGuard: { organizationId: ORG_A, isPlatformAdmin: false },
    })).rejects.toThrow("Somente o administrador da plataforma");
    expect(tables.marketing_provider_connections.find((r) => r.id === id)?.scope_mode).toBe(scope);
    await expect(syncProviderConnection(id, { db,
      actorGuard: { organizationId: ORG_A, isPlatformAdmin: false },
    })).rejects.toThrow("Somente o administrador da plataforma");
  });
});
