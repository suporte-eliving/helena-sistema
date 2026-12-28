// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  perfil: vi.fn(),
  suporte: vi.fn(),
  auditoria: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.perfil }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.suporte }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: mocks.from }) }));
vi.mock("@/lib/audit", () => ({ audit: mocks.auditoria }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import { PERSONAGENS_DEC023_PADRAO } from "@/lib/branding/dossie";
import { GET, POST } from "./route";
import { DELETE, PATCH } from "./[id]/route";

const empresa = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const outra = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const agente = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const personagem = {
  code: "exemplo",
  name: "Exemplo",
  role_title: "Atendimento",
  pillar: "Suporte",
  tone_voice: "Objetivo",
};
const pedido = (dados: unknown, method = "POST") =>
  new NextRequest("https://example.invalid/api/v1/marca/personagens", {
    method,
    body: JSON.stringify(dados),
    headers: { "Content-Type": "application/json" },
  });
const contexto = { params: Promise.resolve({ id }) };
const apagar = () => DELETE(new NextRequest("https://example.invalid", { method: "DELETE" }), contexto);
const alterar = (dados: unknown) => PATCH(pedido(dados, "PATCH"), contexto);

// Uma resposta por tabela consultada. As verificações conferem filtros e payloads reais da rota.
function proximaConsulta(data: unknown, error: { message: string; code?: string } | null = null) {
  const resposta = { data, error };
  const consulta = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(),
    upsert: vi.fn().mockReturnValue({ select: vi.fn().mockResolvedValue(resposta) }),
    order: vi.fn().mockResolvedValue(resposta),
    maybeSingle: vi.fn().mockResolvedValue(resposta),
    single: vi.fn().mockResolvedValue(resposta),
  };
  mocks.from.mockReturnValueOnce(consulta);
  return consulta;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.perfil.mockResolvedValue({ ok: true, org: { orgId: empresa }, user: { id: "operador" } });
  mocks.suporte.mockResolvedValue(null);
});

describe("Personagens e agentes da organização", () => {
  it("lista os personagens e somente os agentes disponíveis na empresa ativa", async () => {
    const personagens = proximaConsulta([{ id, is_active: false }]);
    const agentes = proximaConsulta([{ id: agente, name: "Agente" }]);
    const resposta = await GET();
    expect(mocks.perfil).toHaveBeenCalledWith("viewer", expect.objectContaining({ resource: "marca_personagens" }));
    expect(mocks.from.mock.calls).toEqual([["brand_characters"], ["ai_agents"]]);
    for (const consulta of [personagens, agentes]) {
      expect(consulta.eq).toHaveBeenCalledWith("organization_id", empresa);
    }
    expect(agentes.is).toHaveBeenCalledWith("archived_at", null);
    expect(await resposta.json()).toEqual({
      data: { items: [{ id, is_active: false }], agents: [{ id: agente, name: "Agente" }] },
    });
  });

  it.each(["personagens", "agentes"])("não apresenta lista vazia quando falha a leitura de %s", async (nome) => {
    const erro = { message: "detalhe-reservado" };
    proximaConsulta([], nome === "personagens" ? erro : null);
    proximaConsulta([], nome === "agentes" ? erro : null);
    const resposta = await GET();
    expect(resposta.status).toBe(500);
    expect(await resposta.text()).not.toContain(erro.message);
  });

  it("a seleção de exemplos só insere os códigos mostrados, sem substituir coincidências", async () => {
    const code = PERSONAGENS_DEC023_PADRAO[0]!.code;
    const db = proximaConsulta([{ id, code }]);
    const resposta = await POST(pedido({ seed_dec023: true, codes: [code, code] }));
    expect(resposta.status).toBe(201);
    expect(mocks.perfil).toHaveBeenCalledWith("admin", expect.objectContaining({ resource: "marca_personagens" }));
    expect(db.upsert).toHaveBeenCalledExactlyOnceWith(
      [expect.objectContaining({ code, organization_id: empresa, agent_id: null, is_active: true })],
      { onConflict: "organization_id,code", ignoreDuplicates: true },
    );
    expect(await resposta.json()).toEqual({ data: { items: [{ id, code }] } });
  });

  it("um cliente anterior pode repetir o pedido de todos os exemplos sem recriar os existentes", async () => {
    const db = proximaConsulta([]);
    const resposta = await POST(pedido({ seed_dec023: true }));
    expect(resposta.status).toBe(200);
    expect(db.upsert.mock.calls[0]?.[0]).toHaveLength(PERSONAGENS_DEC023_PADRAO.length);
    expect(db.upsert.mock.calls[0]?.[1]).toEqual({ onConflict: "organization_id,code", ignoreDuplicates: true });
    expect(await resposta.json()).toEqual({ data: { items: [] } });
    expect(mocks.auditoria).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: empresa,
      metadata: { seeded_dec023: true, count: 0 },
    }));
  });

  it.each([{ codes: [] }, { codes: ["INEXISTENTE"] }, { organization_id: outra }])(
    "recusa uma seleção inválida de exemplos sem gravar",
    async (extra) => {
      const resposta = await POST(pedido({ seed_dec023: true, ...extra }));
      expect(resposta.status).toBe(422);
      expect(mocks.from).not.toHaveBeenCalled();
    },
  );

  it("a criação manual usa a organização autenticada e recusa colisão sem atualizar o existente", async () => {
    const db = proximaConsulta(null, { code: "23505", message: "detalhe-reservado" });
    const resposta = await POST(pedido({ ...personagem, organization_id: outra }));
    expect(resposta.status).toBe(409);
    expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ code: "EXEMPLO", organization_id: empresa }));
    expect(db.upsert).not.toHaveBeenCalled();
    expect(mocks.auditoria).not.toHaveBeenCalled();
  });

  it("permite criar com um agente disponível da mesma empresa", async () => {
    const consulta = proximaConsulta({ id: agente });
    const db = proximaConsulta({ id, code: "EXEMPLO", agent_id: agente, is_active: true });
    const resposta = await POST(pedido({ ...personagem, agent_id: agente }));
    expect(resposta.status).toBe(201);
    expect(consulta.eq).toHaveBeenCalledWith("organization_id", empresa);
    expect(consulta.eq).toHaveBeenCalledWith("id", agente);
    expect(consulta.is).toHaveBeenCalledWith("archived_at", null);
    expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ agent_id: agente, organization_id: empresa }));
  });

  it.each(["POST", "PATCH"])("em %s recusa agente de outra organização ou arquivado", async (metodo) => {
    const consulta = proximaConsulta(null);
    const resposta = metodo === "POST"
      ? await POST(pedido({ ...personagem, agent_id: agente }))
      : await alterar({ agent_id: agente });
    expect(resposta.status).toBe(404);
    expect(consulta.eq).toHaveBeenCalledWith("id", agente);
    expect(consulta.eq).toHaveBeenCalledWith("organization_id", empresa);
    expect(consulta.is).toHaveBeenCalledWith("archived_at", null);
    expect(mocks.from.mock.calls).toEqual([["ai_agents"]]);
    expect(mocks.auditoria).not.toHaveBeenCalled();
  });

  it.each([{ is_active: false }, { agent_id: null }, { catchphrases: [] }, { forbidden_terms: [] }])(
    "PATCH preserva todos os campos não enviados ao alterar %o",
    async (campos) => {
      const db = proximaConsulta({ id, ...campos });
      const resposta = await alterar(campos);
      expect(resposta.status).toBe(200);
      expect(db.update).toHaveBeenCalledExactlyOnceWith({ ...campos, updated_at: expect.any(String) });
      expect(db.eq).toHaveBeenCalledWith("organization_id", empresa);
      expect(db.eq).toHaveBeenCalledWith("id", id);
    },
  );

  it("PATCH recusa uma tentativa de gravar só campos desconhecidos", async () => {
    expect((await alterar({ organization_id: outra })).status).toBe(422);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("DELETE limita a remoção à empresa da sessão e registra o identificador", async () => {
    const db = proximaConsulta({ id });
    const resposta = await apagar();
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ data: { deleted: true } });
    expect(db.delete).toHaveBeenCalledOnce();
    expect(db.eq).toHaveBeenCalledWith("organization_id", empresa);
    expect(db.eq).toHaveBeenCalledWith("id", id);
    expect(mocks.auditoria).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: empresa, resourceId: id, action: "brand.character_deleted",
    }));
  });

  it("DELETE de um identificador ausente nesta organização não confirma remoção", async () => {
    proximaConsulta(null);
    expect((await apagar()).status).toBe(404);
    expect(mocks.auditoria).not.toHaveBeenCalled();
  });

  it("respeita o suporte somente leitura em todas as escritas", async () => {
    mocks.suporte.mockImplementation(async () => new Response(null, { status: 403 }));
    expect((await POST(pedido(personagem))).status).toBe(403);
    expect((await alterar({ is_active: false })).status).toBe(403);
    expect((await apagar()).status).toBe(403);
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
