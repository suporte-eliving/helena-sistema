import { MARKETING_PROVIDERS } from "@/lib/channels/marketing/contracts";
import { describe, expect, it, vi } from "vitest";
import type * as MarketingStore from "@/lib/channels/marketing/store";

const controle = vi.hoisted(() => ({
  auth: vi.fn(),
  org: vi.fn(),
  migrar: vi.fn(),
  legado: vi.fn(async () => []),
  cliente: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuth: controle.auth,
  resolveActiveOrg: controle.org,
}));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: vi.fn() }));
vi.mock("@/lib/webhooks/secrets", () => ({}));
vi.mock("@/lib/channels/marketing/providers", () => ({}));
vi.mock("@/lib/channels/marketing/store", async (original) => ({
  ...(await original<typeof MarketingStore>()),
  ensureLegacyConnectionsMigrated: controle.migrar,
  readConnections: controle.legado,
}));
vi.mock("@/lib/instalacao/modulos", () => ({ modulosLigados: async () => [] }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: controle.cliente }));

import {
  loadConnectionsAndDestinations,
  loadMarketingWorkspaceContext,
  loadOperationalHealth,
} from "./context";

type Linha = Record<string, unknown>;

function preparar(opcoes: { falha?: string; suporte?: boolean; plataforma?: boolean } = {}) {
  vi.clearAllMocks();
  const selecoes: Array<[string, string]> = [];
  const permissoes = ["a", "b"].map((id) => ({
    organization_id: id,
    id: "grant-" + id,
    destination_uuid: "d-" + id,
    remote_destination_id: "r-" + id,
    connection_id: "compartilhada",
    min_role: "manager",
    enabled: true,
    allowed_user_ids: null,
  }));
  const dados: Record<string, Linha[]> = {
    organizations: ["a", "b"].map((id) => ({
      id,
      status: "active",
      display_name: id,
      legal_name: id,
    })),
    user_organizations: ["a", "b"].map((id) => ({
      user_id: "gestor",
      organization_id: id,
      role: "manager",
      revoked_at: null,
    })),
    marketing_destination_grants: permissoes,
    marketing_remote_destinations: ["a", "b"].map((id) => ({
      id: "d-" + id,
      remote_destination_id: "r-" + id,
      connection_id: "compartilhada",
      display_name: "pagina-" + id,
      provider: MARKETING_PROVIDERS[0],
      network: "facebook",
      account_type: "page",
      remote_status: "ACTIVE",
      granted_scopes: [],
      missing_scopes: [],
    })),
    marketing_provider_connections: [
      {
        id: "compartilhada",
        provider: MARKETING_PROVIDERS[0],
        label: "Rede",
        enabled: true,
        key_last4: "XXXX",
        last_error: "diagnostico-de-b",
        scope_mode: "all",
        connection_state: "account_connected",
        allowed_organization_ids: [],
      },
    ],
  };
  const db = {
    from(tabela: string) {
      let linhas = dados[tabela] ?? [];
      let falha = false;
      return {
        select(cols: string) {
          selecoes.push([tabela, cols]);
          falha = opcoes.falha === tabela;
          return this;
        },
        order() {
          return this;
        },
        contains(k: string, values: string[]) {
          linhas = linhas.filter((r) =>
            values.every((v) => Array.isArray(r[k]) && r[k].includes(v)),
          );
          return this;
        },
        limit() {
          return this;
        },
        in(k: string, values: string[]) {
          linhas = linhas.filter((r) => values.includes(String(r[k])));
          return this;
        },
        eq(k: string, v: unknown) {
          linhas = linhas.filter((r) => r[k] === v);
          return this;
        },
        is(k: string, v: unknown) {
          return this.eq(k, v);
        },
        maybeSingle() {
          return { data: linhas[0], error: falha ? {} : null };
        },
        then(done: (value: unknown) => void) {
          done({ data: linhas, error: falha ? {} : null });
        },
      };
    },
  } as unknown as Parameters<typeof loadConnectionsAndDestinations>[0];
  controle.auth.mockResolvedValue({
    id: "gestor",
    organizations: dados.user_organizations,
    is_platform_admin: !!(opcoes.plataforma || opcoes.suporte),
    platform_admin_scope: "full",
    support: opcoes.suporte
      ? { organization_id: "a", access_mode: "full", status: "active" }
      : null,
  });
  controle.org.mockResolvedValue({ orgId: "a", role: opcoes.suporte ? "admin" : "manager" });
  controle.cliente.mockReturnValue(db);
  return { db, dados, selecoes };
}

describe("Marketing do painel com cliente administrativo", () => {
  it("usa apenas o grant local em uma conexão compartilhada, inclusive nas contagens", async () => {
    const { db, selecoes } = preparar();
    const result = await loadConnectionsAndDestinations(db, "a");
    expect(result.remoteDestinations.map((d) => d.displayName)).toEqual(["pagina-a"]);
    expect(result.authorizedDestinations.map((d) => d.grantId)).toEqual(["grant-a"]);
    expect(result.connections).toMatchObject([
      { discoveredDestinationsCount: 1, keyLast4: "", lastError: null },
    ]);
    expect(JSON.stringify(result)).not.toContain("pagina-b");
    expect(
      selecoes
        .filter(([t]) => t === "marketing_provider_connections")
        .every(([, col]) => !col.includes("*") && !col.includes("credential_encrypted")),
    ).toBe(true);
    expect(controle.migrar).not.toHaveBeenCalled();
  });

  it("permite descobrir destinos sem grant apenas à plataforma plena sem suporte", async () => {
    const { db } = preparar({ plataforma: true });
    const result = await loadConnectionsAndDestinations(db, "a");
    expect(result.remoteDestinations).toHaveLength(2);
    expect(result.authorizedDestinations.find((d) => d.id === "d-b")?.grantEnabled).toBe(false);
    expect(controle.migrar).not.toHaveBeenCalled();
  });

  it("não reutiliza um grant antigo por nome remoto após trocar o UUID do destino", async () => {
    const { db, dados } = preparar();
    dados.marketing_destination_grants![0]!.destination_uuid = "anterior";
    expect((await loadConnectionsAndDestinations(db, "a")).remoteDestinations).toEqual([]);
  });

  it("recusa um grant vinculado a outro operador", async () => {
    const { db, dados } = preparar();
    dados.marketing_destination_grants![0]!.allowed_user_ids = ["outro"];
    expect((await loadConnectionsAndDestinations(db, "a")).authorizedDestinations).toEqual([]);
  });

  it("não usa outra empresa da sessão como alvo da administração de contas", async () => {
    const { db } = preparar();
    await expect(loadConnectionsAndDestinations(db, "b")).rejects.toThrow();
  });

  it("a conta de suporte permanece na empresa acompanhada e sem gestão de conexões", async () => {
    const { db } = preparar({ suporte: true });
    const { ctx, effectiveOrgIds } = await loadMarketingWorkspaceContext({ consolidado: "1" });
    expect(effectiveOrgIds).toEqual(["a"]);
    expect(ctx.canManageConnections).toBe(false);
    expect(ctx.consolidatedMode).toBe(false);
    expect((await loadConnectionsAndDestinations(db, "a")).remoteDestinations).toHaveLength(1);
  });

  it.each([
    "marketing_destination_grants",
    "marketing_remote_destinations",
    "marketing_provider_connections",
  ])("falha de %s não reabre a configuração global nem devolve dados parciais", async (falha) => {
    const { db } = preparar({ falha });
    await expect(loadConnectionsAndDestinations(db, "a")).rejects.toThrow();
    expect(controle.migrar).not.toHaveBeenCalled();
    expect(controle.legado).not.toHaveBeenCalled();
  });

  it("não exibe saúde normal com falha de leitura das entregas", async () => {
    const { db } = preparar({ falha: "marketing_deliveries" });
    const health = await loadOperationalHealth(db, ["a"]);
    expect(health.status).not.toBe("healthy");
    expect(health.issues.length).toBeGreaterThan(0);
  });

  it("não usa dados de uma consulta de empresas com erro", async () => {
    preparar({ falha: "organizations" });
    await expect(loadMarketingWorkspaceContext()).rejects.toThrow("/403");
  });
});
