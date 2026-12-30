import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { validateAndEnrichAuthorizedTargets } from "./service";

const conexao = "c1";
const destino = "dest-1";
const empresa = "empresa-1";
const alvo = {
  connection_id: conexao, destination_id: destino, provider: "maton", platform: "instagram",
  native_target: "nao-confie-no-cliente", canonical_identity_key: "nao-confie-no-cliente",
} as unknown as Parameters<typeof validateAndEnrichAuthorizedTargets>[2][number];
const titular = { organizationId: empresa, actorUserId: "gestor", actorRole: "manager" };

function banco(falha?: string, ausente?: string, marca: string | null = null) {
  const consultas: Record<string, Record<string, unknown>> = {};
  const linhas: Record<string, object> = {
    marketing_destination_grants: {
      brand_id: marca, id: "concessao-1", enabled: true, destination_uuid: "item-1", connection_id: conexao,
      remote_destination_id: destino, min_role: "manager", allowed_user_ids: ["gestor"],
      native_target_override: "destino-do-servidor",
    },
    marketing_provider_connections: {
      id: conexao, provider: "maton", enabled: true, connection_state: "active",
      scope_mode: "selected", allowed_organization_ids: [empresa],
    },
    marketing_remote_destinations: {
      id: "item-1", remote_status: "ACTIVE", provider: "maton", network: "instagram",
      canonical_identity_key: "insta:1", account_type: "business",
    },
  };
  const db = {
    from(tabela: string) {
      if (!linhas[tabela]) throw new Error("A consulta saiu da lista de permissões");
      const filtros: Record<string, unknown> = {};
      consultas[tabela] = filtros;
      const q = {
        select: () => q,
        eq(chave: string, valor: unknown) {
          filtros[chave] = valor;
          return q;
        },
        async maybeSingle() {
          return { data: ausente === tabela ? null : linhas[tabela], error: falha === tabela ? { message: "indisponível" } : null };
        },
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return { db, consultas };
}

describe("concessão de publicação por organização", () => {
  it("consulta somente o destino vinculado e ignora a identidade enviada pelo navegador", async () => {
    const { db, consultas } = banco();
    const res = await validateAndEnrichAuthorizedTargets(db, titular, [alvo]);
    expect(res).toMatchObject([{ grant_id: "concessao-1", canonical_identity_key: "insta:1", native_target: "destino-do-servidor" }]);
    expect(consultas.marketing_destination_grants).toEqual({ organization_id: empresa, connection_id: conexao, remote_destination_id: destino });
    expect(consultas.marketing_remote_destinations).toEqual({ id: "item-1", connection_id: conexao, remote_destination_id: destino });
  });

  it.each([null, "outra"])("recusa marca incompatível ou ausente (%s) antes de acionar a conta", async (marca) => {
    const { db, consultas } = banco(undefined, undefined, "marca-1");
    await expect(validateAndEnrichAuthorizedTargets(db, titular, [alvo], marca)).rejects.toMatchObject({ httpStatus: 403 });
    expect(consultas.marketing_provider_connections).toBeUndefined();
  });
  it("autoriza a marca certa ou um destino sem marca exclusiva", async () => {
    for (const restricao of [null, "marca-1"]) {
      const { db } = banco(undefined, undefined, restricao);
      await expect(validateAndEnrichAuthorizedTargets(db, titular, [alvo], "marca-1")).resolves.toHaveLength(1);
    }
  });

  for (const tabela of ["marketing_destination_grants", "marketing_provider_connections", "marketing_remote_destinations"]) {
    it("recusa falha durante a consulta de " + tabela, async () => {
      const { db } = banco(tabela);
      await expect(validateAndEnrichAuthorizedTargets(db, titular, [alvo])).rejects.toMatchObject({ httpStatus: 403 });
    });
  }
  it("sem o vínculo do destino, não confirma a autorização", async () => {
    const { db } = banco(undefined, "marketing_remote_destinations");
    await expect(validateAndEnrichAuthorizedTargets(db, titular, [alvo])).rejects.toMatchObject({ httpStatus: 403 });
  });
  it("sem concessão, não recorre às credenciais comuns da instalação", async () => {
    const { db, consultas } = banco(undefined, "marketing_destination_grants");
    await expect(validateAndEnrichAuthorizedTargets(db, titular, [alvo])).rejects.toMatchObject({ httpStatus: 403 });
    expect(Object.keys(consultas)).toEqual(["marketing_destination_grants"]);
  });
  it.each([
    { ...titular, actorRole: "agent" },
    { ...titular, actorRole: "owner" },
    { ...titular, actorRole: "viewer" },
    { ...titular, actorRole: undefined },
    { ...titular, actorUserId: null },
    { ...titular, actorUserId: "terceiro" },
    { ...titular, organizationId: "empresa-2" },
  ])("nega papel, titular ou empresa sem permissão %#", async (ator) => {
    const { db } = banco();
    await expect(validateAndEnrichAuthorizedTargets(db, ator, [alvo])).rejects.toMatchObject({ httpStatus: 403 });
  });
});
