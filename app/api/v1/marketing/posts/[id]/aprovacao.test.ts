import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "../route";
import { PATCH } from "./route";

const m = vi.hoisted(() => ({
  read: vi.fn(), eq: vi.fn(), rpc: vi.fn(), role: vi.fn(),
  create: vi.fn(), grants: vi.fn(), drive: vi.fn(), audit: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: m.rpc,
    from: (tabela: string) => ({
      select() { return this; },
      eq(...args: unknown[]) { m.eq(...args); return this; },
      is() { return this; },
      maybeSingle: () => m.read(tabela),
    }),
  }),
}));
vi.mock("@/lib/marketing/queries", () => ({ listMarketingPostsPaginated: vi.fn() }));
vi.mock("@/lib/marketing/drive-mode", () => ({ validateDriveMediaReferences: m.drive }));
vi.mock("@/lib/channels/marketing/media-inspector", () => ({
  assertOrganizationStoragePath: vi.fn(), validateExternalMediaUrl: vi.fn(),
}));
vi.mock("@/lib/channels/marketing/service", () => ({
  createMarketingPost: m.create,
  validateAndEnrichAuthorizedTargets: m.grants,
  duplicateMarketingPost: vi.fn(),
  MarketingServiceError: class extends Error {},
}));

const orgId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const brand = "33333333-3333-4333-8333-333333333333";
const titular = { ok: true, user: { id: "operador" }, org: { orgId, role: "manager" } };
const salvo = {
  id, organization_id: orgId, revision: 3, approval_required: true, title: "Postagem de teste",
  content: "Legenda que deve permanecer", targets: [], media_items: [], brand_id: brand, tags: ["original"],
};
function request(method: string, body: unknown) {
  return new NextRequest("https://crm.invalid/api/v1/marketing/posts", {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}
function editar(payload: unknown, revision = 3) {
  return PATCH(request("PATCH", { command: "save", revision, payload }), { params: Promise.resolve({ id }) });
}
beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue(titular);
  m.read.mockResolvedValue({ data: salvo, error: null });
  m.grants.mockResolvedValue([]);
  m.create.mockResolvedValue(salvo);
  m.rpc.mockResolvedValue({ data: { ...salvo, revision: 4 }, error: null });
});

describe("API de postagens e revisão obrigatória", () => {
  it.each(["manager", "agent"])("rejeita retirar a aprovação obrigatória por %s antes de gravar", async (role) => {
    m.role.mockResolvedValue({ ...titular, org: { orgId, role } });
    const result = await editar({ approval_required: false });
    expect(result.status).toBe(422);
    expect((await result.json()).error.code).toBe("marketing_aprovacao_obrigatoria");
    expect(m.eq).toHaveBeenCalledWith("organization_id", orgId);
    expect(m.eq).toHaveBeenCalledWith("id", id);
    expect(m.grants).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
  it("não troca uma marca restrita nem aprova sem o papel permitido", async () => {
    m.read.mockImplementation(async (tabela: string) => {
      if (tabela === "marketing_brands") return { data: {
        id: brand, organization_id: orgId, require_approval: true, approval_roles: ["admin"],
      } };
      if (tabela === "user_organizations") return { data: {
        organization_id: orgId, user_id: titular.user.id, revoked_at: null, role: "manager",
      } };
      return { data: salvo };
    });
    expect((await editar({ brand_id: null })).status).toBe(403);
    const req = request("PATCH", { command: "approve", revision: 3 });
    expect((await PATCH(req, { params: Promise.resolve({ id }) })).status).toBe(403);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
  it("não baixa a exigência de aprovação de uma revisão mais recente", async () => {
    expect((await editar({ approval_required: false }, 2)).status).toBe(409);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("preserva campos e valida a marca mesmo quando apenas o título foi alterado", async () => {
    const res = await editar({ title: "  Título novo  " });
    expect(res.status).toBe(200);
    expect(m.grants).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ organizationId: orgId }), [], brand);
    expect(m.rpc).toHaveBeenCalledWith("fn_marketing_command", expect.objectContaining({
      p_org: orgId, p_id: id, p_command: "save", p_revision: 3, p_payload: { title: "Título novo" },
    }));
    expect(m.rpc.mock.calls[0]?.[1].p_payload).toStrictEqual({ title: "Título novo" });
  });
  it("aceita dispensa preexistente e revalida a nova marca", async () => {
    m.read.mockResolvedValueOnce({ data: { ...salvo, approval_required: false }, error: null })
      .mockResolvedValueOnce({ data: { id: brand, organization_id: orgId, require_approval: false } })
      .mockResolvedValueOnce({ data: { id, organization_id: orgId, require_approval: false } });
    const res = await editar({ approval_required: false, brand_id: id });
    expect(res.status).toBe(200);
    expect(m.grants).toHaveBeenCalledWith(expect.anything(), expect.anything(), [], id);
    expect(m.rpc.mock.calls[0]?.[1].p_payload).toEqual({ approval_required: false, brand_id: id });
  });
  it.each([{}, { campo_inexistente: true }])("não cria uma revisão por um PATCH sem campos válidos", async (patch) => {
    expect((await editar(patch)).status).toBe(422);
    expect(m.rpc).not.toHaveBeenCalled();
  });
  it("exige manager para criar com dispensa, sem tirar do agente a criação para revisão", async () => {
    m.role.mockImplementation(async (min: string) => min === "manager"
      ? { ok: false, response: new Response(null, { status: 403 }) }
      : { ...titular, org: { orgId, role: "agent" } });
    const payload = { title: "Editorial", content: "Notícia" };
    expect((await POST(request("POST", { ...payload, approval_required: false }))).status).toBe(403);
    expect(m.create).not.toHaveBeenCalled();
    expect((await POST(request("POST", payload))).status).toBe(201);
    expect(m.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ approval_required: true }));
  });
  it("mantém a criação com dispensa para um gestor autorizado", async () => {
    const payload = { title: "Editorial", content: "Anúncio", approval_required: false };
    expect((await POST(request("POST", { action: "create", payload }))).status).toBe(201);
    expect(m.role).toHaveBeenCalledWith("manager", expect.anything());
    expect(m.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ approval_required: false }));
  });
});
