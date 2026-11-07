import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireRole: vi.fn(),
  requireSupportWrite: vi.fn(),
  seEstudioDesligado: vi.fn(),
  salvarPreferencia: vi.fn(),
  diagnosticar: vi.fn(),
  testarConexao: vi.fn(),
  atualizarModelos: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: mocks.requireSupportWrite,
}));
vi.mock("@/lib/estudio/modulo", () => ({ seEstudioDesligado: mocks.seEstudioDesligado }));
vi.mock("@/lib/estudio/contas-ia", () => ({
  salvarPreferenciaOpenAiEditorEstudio: mocks.salvarPreferencia,
  diagnosticarContasIaDoEstudio: mocks.diagnosticar,
  testarConexaoVivaEstudio: mocks.testarConexao,
  atualizarModelosOpenAiEditorEstudio: mocks.atualizarModelos,
}));

import { POST } from "@/app/api/v1/estudio/ai/route";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const settings = {
  action: "save_openai_editor_settings",
  authKind: "subscription",
  model: "gpt-6-astra",
};

function request(body: unknown) {
  return new NextRequest("http://localhost:3000/api/v1/estudio/ai", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Preferência OpenAI do editor — contrato autenticado", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireSupportWrite.mockResolvedValue(null);
    mocks.seEstudioDesligado.mockResolvedValue(null);
    mocks.requireRole.mockResolvedValue({
      ok: true,
      org: { orgId: ORG_ID },
      user: { id: USER_ID },
    });
    mocks.salvarPreferencia.mockResolvedValue({ ok: true });
    mocks.diagnosticar.mockResolvedValue({
      openai: { authKind: "subscription", preferredModel: "gpt-6-astra" },
    });
    mocks.testarConexao.mockResolvedValue({ ok: true, model: "gpt-6-astra" });
    mocks.atualizarModelos.mockResolvedValue({ ok: true });
  });

  it("exige admin, usa a organização autenticada e devolve a seleção salva", async () => {
    const response = await POST(request({ ...settings, orgId: "outra-empresa" }));
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith("admin", expect.any(Object));
    expect(mocks.salvarPreferencia).toHaveBeenCalledWith({
      orgId: ORG_ID,
      userId: USER_ID,
      authKind: "subscription",
      model: "gpt-6-astra",
      requestId: expect.any(String),
    });
    expect((await response.json()).data).toEqual({
      saved: true,
      accounts: { openai: { authKind: "subscription", preferredModel: "gpt-6-astra" } },
    });
  });

  it("encaminha API paga sem convertê-la em assinatura", async () => {
    const response = await POST(
      request({ ...settings, authKind: "api_key", model: "gpt-6.1-sol" }),
    );
    expect(response.status).toBe(200);
    expect(mocks.salvarPreferencia).toHaveBeenCalledWith(
      expect.objectContaining({ authKind: "api_key", model: "gpt-6.1-sol" }),
    );
  });

  it.each([
    { ...settings, authKind: "automatic" },
    { ...settings, model: "  " },
    { ...settings, model: "m".repeat(201) },
  ])("recusa seleção inválida antes de qualquer escrita: %j", async (body) => {
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(mocks.salvarPreferencia).not.toHaveBeenCalled();
  });

  it("não altera a preferência de quem está em suporte somente leitura", async () => {
    mocks.requireSupportWrite.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await POST(request(settings))).status).toBe(403);
    expect(mocks.salvarPreferencia).not.toHaveBeenCalled();
  });

  it("não altera a preferência quando a autorização administrativa é recusada", async () => {
    mocks.requireRole.mockResolvedValue({
      ok: false,
      response: new Response(null, { status: 403 }),
    });
    expect((await POST(request(settings))).status).toBe(403);
    expect(mocks.salvarPreferencia).not.toHaveBeenCalled();
  });

  it("mostra a falha do catálogo sem responder como configuração salva", async () => {
    mocks.salvarPreferencia.mockResolvedValue({
      ok: false,
      status: 422,
      error: "Modelo indisponível.",
    });
    const response = await POST(request(settings));
    expect(response.status).toBe(422);
    expect((await response.json()).error.message).toBe("Modelo indisponível.");
    expect(mocks.diagnosticar).not.toHaveBeenCalled();
  });

  it("testa o modo escolhido sem salvar nem trocar a preferência", async () => {
    const response = await POST(
      request({ action: "test_live", provider: "openai", authKind: "api_key" }),
    );
    expect(response.status).toBe(200);
    expect(mocks.testarConexao).toHaveBeenCalledWith({
      orgId: ORG_ID,
      provider: "openai",
      authKind: "api_key",
    });
    expect(mocks.salvarPreferencia).not.toHaveBeenCalled();
  });

  it("atualiza o catálogo da conexão sem gerar texto nem salvar a seleção", async () => {
    const response = await POST(
      request({ action: "refresh_openai_editor_models", authKind: "api_key" }),
    );
    expect(response.status).toBe(200);
    expect(mocks.requireRole).toHaveBeenCalledWith("admin", expect.any(Object));
    expect(mocks.atualizarModelos).toHaveBeenCalledWith({ orgId: ORG_ID, authKind: "api_key" });
    expect(mocks.salvarPreferencia).not.toHaveBeenCalled();
    expect(mocks.testarConexao).not.toHaveBeenCalled();
  });
});
