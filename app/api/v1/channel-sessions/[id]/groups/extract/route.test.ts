import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sim = vi.hoisted(() => ({
  support: vi.fn(), role: vi.fn(), admin: vi.fn(), groups: vi.fn(), members: vi.fn(), pool: vi.fn(),
  extract: vi.fn(), getAdapter: vi.fn(),
}));

vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: sim.pool }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: sim.support }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: sim.role }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: sim.admin }));
vi.mock("@/lib/channels", () => ({
  getAdapter: sim.getAdapter, DEFAULT_CHANNEL_PROVIDER: "teste",
  CHANNEL_SESSION_REF_COLUMNS: "id, provider", resolveSessionRef: () => "sessao-ficticia",
}));
vi.mock("@/lib/grupos/extrair-contatos", () => ({
  criarDepsDeExtracaoDeGrupos: (_: unknown, listar: (grupo: string) => unknown) => ({ listar }),
  extrairContatosDosGrupos: sim.extract,
  ExtracaoIndisponivel: class extends Error {},
}));

import { POST } from "./route";

const org = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const entrada = { group_chat_ids: ["1@g.us"] };
const consulta = {
  select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
  maybeSingle: vi.fn(),
};
const chamar = (corpo: unknown = entrada) => POST(
  new NextRequest("http://teste.invalid/", { method: "POST", body: JSON.stringify(corpo) }),
  { params: Promise.resolve({ id }) },
);

beforeEach(() => {
  vi.clearAllMocks();
  sim.support.mockResolvedValue(null);
  sim.pool.mockReturnValue({});
  sim.role.mockResolvedValue({ ok: true, user: { id: "u1", idioma: "pt" }, org: { orgId: org } });
  sim.admin.mockReturnValue({ from: () => consulta });
  consulta.maybeSingle.mockResolvedValue({ data: { status: "WORKING" }, error: null });
  sim.getAdapter.mockReturnValue({ listGroups: sim.groups, listGroupParticipants: sim.members });
  sim.groups.mockResolvedValue([{ chatId: "1@g.us", subject: "Clientes" }]);
  sim.extract.mockResolvedValue({ modo: "csv", resumo: {} });
});

describe("extrair contatos de grupos", () => {
  it("nega suporte em leitura antes de também consultar o gerente", async () => {
    sim.support.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await chamar()).status).toBe(403);
    expect(sim.role).not.toHaveBeenCalled();
    expect(sim.admin).not.toHaveBeenCalled();
  });

  it("nega atendente inclusive em CSV", async () => {
    sim.role.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await chamar({ ...entrada, modo: "csv" })).status).toBe(403);
    expect(sim.role).toHaveBeenCalledWith("manager", expect.anything());
    expect(sim.admin).not.toHaveBeenCalled();
  });

  it("rejeita mais de vinte grupos antes da leitura", async () => {
    expect((await chamar({ group_chat_ids: Array(21).fill("1@g.us") })).status).toBe(422);
    expect(sim.admin).not.toHaveBeenCalled();
  });

  it("busca o canal ativo só na empresa da sessão", async () => {
    consulta.maybeSingle.mockResolvedValue({ data: null });
    expect((await chamar({ ...entrada, organization_id: "outra" })).status).toBe(404);
    expect(consulta.eq.mock.calls).toEqual([["id", id], ["organization_id", org]]);
    expect(consulta.is).toHaveBeenCalledWith("archived_at", null);
    expect(sim.groups).not.toHaveBeenCalled();
  });

  it("recusa sessão desconectada", async () => {
    consulta.maybeSingle.mockResolvedValue({ data: { status: "STOPPED" } });
    expect((await chamar()).status).toBe(409);
    expect(sim.extract).not.toHaveBeenCalled();
  });

  it("recusa o pedido inteiro se um grupo não pertence mais ao número", async () => {
    expect((await chamar({ group_chat_ids: ["1@g.us", "2@g.us"] })).status).toBe(409);
    expect(sim.extract).not.toHaveBeenCalled();
    expect(sim.members).not.toHaveBeenCalled();
  });

  it("não tenta importar se a consulta de grupos falhou", async () => {
    sim.groups.mockRejectedValue(new Error("falha na lista"));
    expect((await chamar()).status).toBe(502);
    expect(sim.extract).not.toHaveBeenCalled();
  });

  it("sem acesso transacional não inicia a importação nem anuncia sucesso", async () => {
    sim.pool.mockImplementationOnce(() => { throw new Error("banco indisponível"); });
    const res = await chamar();
    expect(res.status).toBe(503);
    expect((await res.json()).error.message).toContain("banco de dados");
    expect(sim.extract).not.toHaveBeenCalled();
    expect(sim.members).not.toHaveBeenCalled();
  });

  it("deduplica pelo ID e usa apenas o nome fornecido pelo canal", async () => {
    const response = await chamar({
      group_chat_ids: ["1@g.us", "1@g.us"], group_subjects: { "1@g.us": "Adulterado" }, modo: "csv",
    });
    expect(response.status).toBe(200);
    expect(sim.groups).toHaveBeenCalledWith({ sessionRef: "sessao-ficticia" });
    expect(sim.extract).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      organizationId: org, actorUserId: "u1", modo: "csv",
      grupos: [{ chatId: "1@g.us", subject: "Clientes" }],
    }));
    await sim.extract.mock.calls[0]?.[0].listar("1@g.us");
    expect(sim.members).toHaveBeenCalledWith({ sessionRef: "sessao-ficticia", groupChatId: "1@g.us" });
  });
});
