import { beforeEach, describe, expect, it, vi } from "vitest";
import { pollMarketingOperationalHealthAction } from "./actions";

const m = vi.hoisted(() => ({ role: vi.fn(), db: vi.fn(), scope: vi.fn(), health: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.role }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.db }));
vi.mock("@/lib/marketing/queries", () => ({ resolveAuthorizedMarketingOrgs: m.scope }));
vi.mock("./_lib/context", () => ({ loadOperationalHealth: m.health }));

const orgId = "11111111-1111-4111-8111-111111111111";
const outra = "22222222-2222-4222-8222-222222222222";
const auth = { ok: true, org: { orgId, name: "Alfa" }, user: { id: "gestor", is_platform_admin: false } };
beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue(auth);
  m.db.mockReturnValue({});
  m.scope.mockResolvedValue({ ok: true, orgIds: [orgId] });
  m.health.mockResolvedValue({ queuedCount: 7 });
});

describe("Atualização da fila da empresa da aba", () => {
  it.each(["", "chave-inválida", outra])("nega %s antes de consultar a fila", async (orgIdDaAba) => {
    expect(await pollMarketingOperationalHealthAction({ orgIdDaAba, consolidated: true })).toMatchObject({ ok: false });
    expect(m.db).not.toHaveBeenCalled();
    expect(m.scope).not.toHaveBeenCalled();
    expect(m.health).not.toHaveBeenCalled();
  });

  it("exige a função de gestor", async () => {
    m.role.mockResolvedValueOnce({ ok: false });
    expect(await pollMarketingOperationalHealthAction({ orgIdDaAba: orgId })).toMatchObject({ ok: false });
    expect(m.role).toHaveBeenCalledWith("manager");
    expect(m.db).not.toHaveBeenCalled();
  });

  it("usa somente as empresas elegíveis da visão consolidada", async () => {
    m.scope.mockResolvedValueOnce({ ok: true, orgIds: [orgId, outra] });
    expect(await pollMarketingOperationalHealthAction({ orgIdDaAba: orgId, consolidated: true }))
      .toEqual({ ok: true, data: { orgId, health: { queuedCount: 7 } } });
    expect(m.scope).toHaveBeenCalledWith(expect.objectContaining({ activeOrgId: orgId, scope: "consolidated" }));
    expect(m.health).toHaveBeenCalledWith({}, [orgId, outra]);
  });

  it("não amplia o escopo da sessão de suporte", async () => {
    m.role.mockResolvedValueOnce({ ...auth, user: { ...auth.user, support: { organization_id: orgId } } });
    await pollMarketingOperationalHealthAction({ orgIdDaAba: orgId, consolidated: true });
    expect(m.scope).toHaveBeenCalledWith(expect.objectContaining({ scope: "single", supportOrgId: orgId }));
    expect(m.health).toHaveBeenCalledWith({}, [orgId]);
  });
});
