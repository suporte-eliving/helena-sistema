import { describe, it, expect, vi, beforeEach } from "vitest";
const mocks = vi.hoisted(() => ({ load: vi.fn(), tokens: vi.fn(), modulo: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.modulo }));
vi.mock("@/lib/ai/credentials", () => ({ loadCredential: mocks.load }));
vi.mock("@/lib/ai/credenciais/login-codex", () => ({
  lerLoginCodexRenovandoSeProxima: mocks.tokens,
}));
import {
  empresaAutorizada,
  compartilhamentoSchema,
  origemCompartilhada,
  lerEstadoCompartilhamento,
  resolverConexaoCompartilhada,
  lerLoginParaExecucao,
} from "@/lib/ai/credenciais/compartilhamento";
import type { SupabaseClient } from "@supabase/supabase-js";
const source = "11111111-1111-4111-8111-111111111111",
  target = "22222222-2222-4222-8222-222222222222",
  other = "33333333-3333-4333-8333-333333333333",
  cred = "44444444-4444-4444-8444-444444444444";
function db({
  mode = "selected",
  ids = [target],
  provider = "openai-assinatura",
  active = true,
  sourceStatus = "active",
  targetStatus = "active",
  validationError = null as string | null,
  broken = false,
} = {}) {
  const tables: Record<string, Record<string, unknown>[]> = {
    platform_config: [
      {
        chave: "AI_SHARED_CREDENTIAL_POLICY",
        valor: broken ? "{}" : JSON.stringify({ mode, credentialId: cred, organizationIds: ids }),
      },
    ],
    ai_provider_credentials_safe: [
      {
        id: cred,
        organization_id: source,
        provider,
        label: "Conta",
        is_active: active,
        validated_at: "2026-11-11",
        validation_error: validationError,
      },
    ],
    organizations: [
      { id: source, status: sourceStatus },
      { id: target, status: targetStatus },
      { id: other, status: "active" },
    ],
  };
  return {
    from: (table: string) => {
      let rows = tables[table] ?? [];
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => {
          rows = rows.filter((r) => r[k] === v);
          return q;
        },
        in: (k: string, vs: unknown[]) => {
          rows = rows.filter((r) => vs.includes(r[k]));
          return q;
        },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (value: { data: Record<string, unknown>[]; error: null }) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}
beforeEach(() => {
  mocks.load.mockReset();
  mocks.tokens.mockReset();
  mocks.modulo.mockReset().mockResolvedValue(true);
});
describe("compartilhamento de credenciais", () => {
  it("sem preferência, resolve exclusivamente a conexão da política e mantém a origem", async () => {
    mocks.tokens.mockResolvedValue({ access_token: "exemplo" });
    expect(await resolverConexaoCompartilhada(db(), target)).toEqual({
      provider: "openai-assinatura", apiKey: "exemplo", sourceOrgId: source, credentialId: cred,
    });
    expect(await resolverConexaoCompartilhada(db(), other)).toBeNull();
    expect(mocks.tokens).toHaveBeenCalledOnce();
  });

  it("reserva OpenAI não resolve a própria assinatura compartilhada", async () => {
    expect(await resolverConexaoCompartilhada(db(), target, "openai")).toBeNull();
    expect(mocks.tokens).not.toHaveBeenCalled();
  });
  it("carrega a origem junto dos tokens compartilhados para renovação e orçamento", async () => {
    mocks.tokens.mockResolvedValueOnce(null).mockResolvedValueOnce({ access_token: "shared" });
    expect(await lerLoginParaExecucao({ admin: db(), orgId: target })).toEqual({ access_token: "shared", sourceOrgId: source, credentialId: cred });
    expect(mocks.tokens).toHaveBeenLastCalledWith(expect.objectContaining({ orgId: source, credentialId: cred }));
  });
  it("não permite selecionadas vazias", () =>
    expect(
      compartilhamentoSchema.safeParse({
        mode: "selected",
        credentialId: cred,
        organizationIds: [],
      }).success,
    ).toBe(false));
  it("off nunca autoriza", () =>
    expect(
      empresaAutorizada({ mode: "off", credentialId: cred, organizationIds: [target] }, target),
    ).toBe(false));
  it("permite somente a empresa escolhida", async () => {
    expect(await origemCompartilhada(db(), target)).not.toBeNull();
    expect(await origemCompartilhada(db(), other)).toBeNull();
  });
  it("legado global exige revisão e não libera nem empresas previamente listadas", async () => {
    const admin = db({ mode: "all" });
    expect(await lerEstadoCompartilhamento(admin)).toMatchObject({
      pendente: true, policy: { mode: "off", credentialId: null, organizationIds: [] },
    });
    expect(await origemCompartilhada(admin, other)).toBeNull();
    expect(await origemCompartilhada(admin, target)).toBeNull();
    expect(compartilhamentoSchema.safeParse({ mode: "all", credentialId: cred, organizationIds: [target] }).success).toBe(false);
  });
  it("recusa destino suspenso, origem como destino e conexão com erro", async () => {
    expect(await origemCompartilhada(db({ targetStatus: "suspended" }), target)).toBeNull();
    expect(await origemCompartilhada(db({ ids: [source] }), source)).toBeNull();
    expect(await origemCompartilhada(db({ validationError: "invalid" }), target)).toBeNull();
  });
  it("respeita o módulo desligado e não renova por outra empresa", async () => {
    mocks.modulo.mockResolvedValue(false);
    expect(await resolverConexaoCompartilhada(db(), target, "openai-assinatura")).toBeNull();
    expect(mocks.tokens).not.toHaveBeenCalled();
  });
  it("recusa credencial desativada", async () =>
    expect(await origemCompartilhada(db({ active: false }), target)).toBeNull());
  it("recusa origem suspensa", async () =>
    expect(await origemCompartilhada(db({ sourceStatus: "suspended" }), target)).toBeNull());
  it("configuração inválida falha fechada", async () =>
    expect(await origemCompartilhada(db({ broken: true }), target)).toBeNull());
  it("não troca o provedor solicitado", async () =>
    expect(await origemCompartilhada(db(), target, "openai")).toBeNull());
  it("lê e renova a assinatura apenas na origem", async () => {
    mocks.tokens.mockResolvedValue({ access_token: "test" });
    expect((await resolverConexaoCompartilhada(db(), target, "openai-assinatura"))?.provider).toBe("openai-assinatura");
    expect(mocks.tokens).toHaveBeenCalledWith(expect.objectContaining({ orgId: source, credentialId: cred }));
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it("não decifra chave para empresa sem grant", async () => {
    await resolverConexaoCompartilhada(db({ provider: "openai" }), other, "openai");
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.tokens).not.toHaveBeenCalled();
  });
  it("API usa o cofre original após autorizar destino", async () => {
    mocks.load.mockResolvedValue({ apiKey: "test", provider: "openai" });
    expect((await resolverConexaoCompartilhada(db({ provider: "openai" }), target, "openai"))?.apiKey).toBe(
      "test",
    );
    expect(mocks.load).toHaveBeenCalledWith(cred, source);
  });
  it("assinatura própria precede a compartilhada e conserva sua origem", async () => {
    mocks.tokens.mockResolvedValue({ access_token: "own" });
    expect((await lerLoginParaExecucao({ admin: db(), orgId: target }))?.access_token).toBe("own");
    expect(mocks.tokens).toHaveBeenCalledTimes(1);
    expect((await lerLoginParaExecucao({ admin: db(), orgId: target }))?.sourceOrgId).toBe(target);
  });
});
