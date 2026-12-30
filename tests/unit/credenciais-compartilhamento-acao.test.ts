import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  autorizacao: vi.fn(),
  sessao: vi.fn(),
  modulo: vi.fn(),
  from: vi.fn(),
  audit: vi.fn(),
  gravar: vi.fn(),
}));
vi.mock("@/lib/auth/escritaDeAdminOuRecusa", () => ({ escritaDeAdminOuRecusa: m.autorizacao }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: m.sessao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: m.from }) }));
vi.mock("@/lib/ai/credentials", () => ({ loadCredential: vi.fn() }));
vi.mock("@/lib/ai/credenciais/login-codex", () => ({ lerLoginCodexRenovandoSeProxima: vi.fn() }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: m.modulo }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { salvarCompartilhamentoIA } from "@/app/actions/settings/compartilhamentoIA";

const origem = "11111111-1111-4111-8111-111111111111";
const destino = "22222222-2222-4222-8222-222222222222";
const cred = "33333333-3333-4333-8333-333333333333";
const policy = { mode: "selected", credentialId: cred, organizationIds: [destino] };
const salvar = (p: unknown = policy) => salvarCompartilhamentoIA({ policy: p, revisao: null });

function tabelas(ativas = [origem, destino]) {
  m.from.mockImplementation((tabela: string) => {
    if (tabela === "platform_config") return { insert: m.gravar, update: m.gravar };
    const query = {
      select: () => query,
      eq: () => query,
      in: () => query,
      maybeSingle: async () => ({
        data: {
          id: cred, organization_id: origem, is_active: true, validated_at: "2026-01-01",
          provider: "openai-assinatura", validation_error: null,
        },
        error: null,
      }),
      then: (resolve: (value: unknown) => void) => resolve({ data: ativas.map((id) => ({ id })), error: null }),
    };
    return query;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.autorizacao.mockResolvedValue({ ok: true, ctx: { user: { id: "admin" } } });
  m.sessao.mockResolvedValue({ id: "admin", support: null });
  m.modulo.mockResolvedValue(true);
  m.gravar.mockReturnValue({
    select: () => ({ maybeSingle: async () => ({ data: { updated_at: "2026-12-12T00:00:00Z" } }) }),
  });
  tabelas();
});

describe("escrita da política pela administração da instalação", () => {
  it.each(["forbidden_scope", "mfa_required"])("respeita a recusa %s", async (error) => {
    m.autorizacao.mockResolvedValue({ ok: false, error });
    expect(await salvar()).toEqual({ ok: false, error });
    expect(m.from).not.toHaveBeenCalled();
  });

  it("não transforma uma sessão de suporte em administrador global", async () => {
    m.sessao.mockResolvedValue({ id: "admin", support: { mode: "full" } });
    expect((await salvar()).ok).toBe(false);
    expect(m.from).not.toHaveBeenCalled();
  });

  it("recusa a configuração global sem substituir a anterior", async () => {
    expect((await salvar({ ...policy, mode: "all" })).ok).toBe(false);
    expect(m.gravar).not.toHaveBeenCalled();
  });

  it("exige o módulo de assinatura e as duas empresas ativas", async () => {
    m.modulo.mockResolvedValueOnce(false);
    expect((await salvar()).ok).toBe(false);
    tabelas([destino]);
    expect((await salvar()).ok).toBe(false);
    tabelas([origem]);
    expect((await salvar()).ok).toBe(false);
    expect(m.gravar).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("grava apenas a conexão e os destinos explícitos, sem duplicatas", async () => {
    const r = await salvar({ ...policy, organizationIds: [destino, destino] });
    expect(r.ok).toBe(true);
    expect(m.gravar).toHaveBeenCalledWith(expect.objectContaining({
      chave: "AI_SHARED_CREDENTIAL_POLICY", valor: JSON.stringify(policy), updated_by: "admin",
    }));
    expect(m.audit).toHaveBeenCalledOnce();
  });

  it("desativar apaga a lista de autorizações sem tocar nas credenciais", async () => {
    expect((await salvar({ ...policy, mode: "off" })).ok).toBe(true);
    expect(m.from.mock.calls).toEqual([["platform_config"]]);
    expect(m.gravar).toHaveBeenCalledWith(expect.objectContaining({
      valor: JSON.stringify({ mode: "off", credentialId: null, organizationIds: [] }),
    }));
  });

  it("não restaura uma autorização revogada por uma aba mais recente", async () => {
    const revisao = "2026-12-12T00:00:00Z";
    const eq = vi.fn();
    const query = {
      eq,
      select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
    };
    eq.mockReturnValue(query);
    m.gravar.mockReturnValueOnce(query);
    expect(await salvarCompartilhamentoIA({ policy, revisao })).toMatchObject({ ok: false, error: "revisao" });
    expect(query.eq).toHaveBeenCalledWith("updated_at", revisao);
    expect(m.audit).not.toHaveBeenCalled();
  });
});
