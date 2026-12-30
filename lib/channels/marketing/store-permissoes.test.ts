import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: vi.fn() }));
vi.mock("@/lib/channels/zernio/credentials", () => ({ chaveDaInstalacao: vi.fn() }));
vi.mock("@/lib/webhooks/secrets", () => ({}));
vi.mock("./providers", () => ({}));

import {
  listAuthorizedDestinationsForOrg,
  listSafeMarketingConnections,
  readConnections,
  upsertDestinationGrant,
} from "./store";

const empresa = "b2f20f50-c11d-4781-9b72-8b1f32cab0a2";
const outra = "64e1c04b-cc85-4fb1-9bfc-f98e8b051176";
const conta = "af76e26d-670a-46a7-9705-c111747ac218";
const destino = "b4853a77-3c46-4bec-a160-7f6a7a3cc75e";
const input = { organizationId: empresa, connectionId: conta, destinationUuid: destino };

function dados(escopo: string[], falha?: string) {
  const base: Record<string, unknown> = {
    organizations: { id: empresa, status: "active" },
    marketing_provider_connections: {
      id: conta,
      provider: "zernio",
      enabled: true,
      connection_state: "account_connected",
      scope_mode: escopo.length ? "selected" : "all",
      allowed_organization_ids: escopo,
    },
    marketing_remote_destinations: {
      id: destino,
      provider: "zernio",
      connection_id: conta,
      remote_destination_id: "rede1",
    },
  };
  const gravar = vi.fn();
  const chamadas: string[] = [];
  const db = {
    from(tabela: string) {
      chamadas.push(tabela);
      const res = { data: base[tabela] ?? null, error: tabela === falha ? {} : null };
      return {
        eq() {
          return this;
        },
        select() {
          return this;
        },
        order() {
          return this;
        },
        like() {
          return this;
        },
        maybeSingle() {
          return res;
        },
        upsert(grant: unknown) {
          gravar(grant);
          return this;
        },
        single() {
          return { data: { id: "registro" }, error: null };
        },
        then(done: (r: unknown) => void) {
          done({ ...res, data: res.data ? [res.data] : [] });
        },
      };
    },
  } as unknown as SupabaseClient;
  return { db, gravar, chamadas };
}

describe("Permissões das contas contratantes", () => {
  it.each([[], [empresa, outra]].map((escopo) => ({ escopo })))(
    "o administrador da empresa não cria permissões em conta compartilhada ($escopo)",
    async ({ escopo }) => {
      const { db, gravar } = dados(escopo);
      await expect(
        upsertDestinationGrant(input, {
          db,
          actorGuard: { organizationId: empresa, isPlatformAdmin: false },
        }),
      ).rejects.toThrow();
      expect(gravar).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "preserva a gestão de contas dedicadas e da plataforma (plataforma %s)",
    async (isPlatformAdmin) => {
      const { db, gravar } = dados(isPlatformAdmin ? [] : [empresa]);
      await expect(
        upsertDestinationGrant(input, {
          db,
          actorGuard: { organizationId: empresa, isPlatformAdmin },
        }),
      ).resolves.toMatchObject({ id: "registro" });
      expect(gravar).toHaveBeenCalledWith(
        expect.objectContaining({
          organization_id: empresa,
          connection_id: conta,
          destination_uuid: destino,
          remote_destination_id: "rede1",
        }),
      );
    },
  );

  it("o identificador da empresa é confirmado inclusive quando o ator é da plataforma", async () => {
    const { db, gravar } = dados([]);
    await expect(
      upsertDestinationGrant(input, {
        db,
        actorGuard: { organizationId: outra, isPlatformAdmin: true },
      }),
    ).rejects.toThrow();
    expect(gravar).not.toHaveBeenCalled();
  });

  it("não presume poder de plataforma quando o escopo está ausente", async () => {
    const { db, chamadas } = dados([outra]);
    expect(await listSafeMarketingConnections({ db })).toEqual([]);
    expect(chamadas).toEqual([]);
  });

  it("falha ao ler permissões não equivale a uma lista vazia", async () => {
    const { db } = dados([empresa], "marketing_destination_grants");
    await expect(listAuthorizedDestinationsForOrg(empresa, { db })).rejects.toThrow();
  });

  it("erro da tabela atual não permite retomar credenciais antigas de configuração", async () => {
    const { db, chamadas } = dados([empresa], "marketing_provider_connections");
    await expect(readConnections(db)).rejects.toThrow();
    expect(chamadas).toEqual(["marketing_provider_connections"]);
  });
});
