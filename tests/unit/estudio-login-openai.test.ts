// @vitest-environment node
import type * as ModuloPkce from "@/lib/ai/pontos/pkce-da-assinatura";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  servidor: vi.fn(),
  aviso: vi.fn(),
  inserir: vi.fn(),
  trocar: vi.fn(),
  gerarNonce: vi.fn(),
}));

// O callback é invocado diretamente. Nenhuma porta é aberta durante estes testes.
vi.mock("node:http", () => ({ default: { createServer: mocks.servidor } }));
vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "somente-para-o-teste-local" } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: mocks.aviso } }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/ai/credenciais/host-siwc", () => ({ lerOuCriarHostIdSiwc: async () => "host-ficticio" }));
vi.mock("@/lib/ai/credenciais/login-codex", () => ({
  lerLoginCodex: async () => ({ client_id: "editor-ficticio" }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => ({ insert: mocks.inserir }) }),
}));
vi.mock("@/lib/agenda/google/estado", () => ({
  emitirEstado: (_dados: unknown, opcoes: { nonce: string }) => opcoes.nonce,
  verificarEstado: (nonce: string) => ({
    organizationId: "empresa",
    userId: "operador",
    authSessionId: "editor-ficticio",
    expiraEmMs: Date.now() + 60_000,
    nonce,
  }),
}));
vi.mock("@/lib/ai/pontos/pkce-da-assinatura", async (importOriginal) => {
  const base = await importOriginal<typeof ModuloPkce>();
  return {
    ...base,
    gerarNonceSiwc: mocks.gerarNonce,
    criarSessaoPkce: (estado: string) => ({ codeVerifier: "prova-" + estado, url: "https://example.invalid" }),
    lerRetornoColado: (url: string) => ({
      state: new URL(url).searchParams.get("state"),
      code: "codigo-simulado",
    }),
    trocarCodigoPorTokens: mocks.trocar,
  };
});

import { ErroDeToken } from "@/lib/ai/pontos/pkce-da-assinatura";
import {
  concluirLoginOauthOpenAiEstudio,
  consultarFluxoOauthOpenAiEstudio,
  iniciarLoginOauthOpenAiEstudio,
} from "@/lib/estudio/contas-ia";

const operador = { orgId: "empresa", userId: "operador", requestId: "tentativa-local" };
const retorno = (nonce: string) => "/auth/callback?state=" + nonce;

async function iniciar(nonce: string) {
  mocks.gerarNonce.mockReturnValueOnce(nonce);
  const inicio = await iniciarLoginOauthOpenAiEstudio({ ...operador, isPlatformAdmin: false });
  if (!inicio.ok) throw new Error("Não foi possível preparar o fluxo de teste.");
  return inicio.flowId;
}

function concluir(flowId: string, nonce: string) {
  return concluirLoginOauthOpenAiEstudio({
    ...operador,
    flowId,
    callbackUrl: "https://example.invalid" + retorno(nonce),
  });
}

describe("Login por assinatura no Estúdio", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.servidor.mockReturnValue({ on: vi.fn(), listen: vi.fn(), unref: vi.fn() });
    mocks.inserir.mockResolvedValue({ error: null });
  });

  it("distingue indisponibilidade de rede e registra apenas o diagnóstico", async () => {
    const flowId = await iniciar("rede");
    mocks.trocar.mockRejectedValue(new ErroDeToken("rede", null, "detalhe-reservado"));
    const resultado = await concluir(flowId, "rede");
    expect(resultado).toMatchObject({ ok: false, error: expect.stringContaining("conectar") });
    expect(consultarFluxoOauthOpenAiEstudio({ flowId, orgId: operador.orgId })).toMatchObject({
      status: "failed",
      error: expect.stringContaining("conectar"),
    });
    expect(mocks.aviso.mock.calls).toEqual([[
      expect.any(String),
      { requestId: operador.requestId, motivo: "rede", status: null },
    ]]);
    expect(JSON.stringify([resultado, mocks.aviso.mock.calls])).not.toContain("detalhe-reservado");
  });

  it.each([
    { erro: new ErroDeToken("recusado", 400, "detalhe-reservado"), motivo: "recusado", status: 400 },
    { erro: new Error("detalhe-reservado"), motivo: "inesperado", status: null },
  ])("orienta um novo login em erro $motivo sem revelar a resposta", async ({ erro, motivo, status }) => {
    const flowId = await iniciar(motivo);
    mocks.trocar.mockRejectedValue(erro);
    const resultado = await concluir(flowId, motivo);
    expect(resultado).toMatchObject({ ok: false, error: expect.stringContaining("novo login") });
    expect(mocks.aviso.mock.calls).toEqual([[
      expect.any(String),
      { requestId: operador.requestId, motivo, status },
    ]]);
    expect(JSON.stringify([resultado, mocks.aviso.mock.calls])).not.toContain("detalhe-reservado");
  });

  it("um retorno de outra janela não consome o fluxo selecionado", async () => {
    const flowId = await iniciar("aba-atual");
    expect(await concluir(flowId, "outra-aba")).toMatchObject({ ok: false });
    expect(mocks.inserir).not.toHaveBeenCalled();
    expect(mocks.trocar).not.toHaveBeenCalled();
    expect(consultarFluxoOauthOpenAiEstudio({ flowId, orgId: operador.orgId }).status).toBe("pending");
  });

  it("uma resposta recebida sem as permissões exigidas mantém o diagnóstico específico", async () => {
    const flowId = await iniciar("sem-escopos");
    mocks.trocar.mockResolvedValue({ scopes: [] });
    expect(await concluir(flowId, "sem-escopos")).toMatchObject({
      ok: false,
      error: expect.stringContaining("escopos"),
    });
    expect(mocks.aviso).not.toHaveBeenCalled();
  });

  it("o callback de duas tentativas do mesmo operador escolhe a janela correspondente", async () => {
    const primeira = await iniciar("primeira");
    const segunda = await iniciar("segunda");
    mocks.trocar.mockRejectedValue(new ErroDeToken("rede", null));
    const callback = mocks.servidor.mock.calls[0]?.[0];
    await callback({ url: retorno("segunda") }, { writeHead: vi.fn(), end: vi.fn() });
    expect(mocks.trocar).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      codeVerifier: "prova-segunda",
    }));
    const status = (flowId: string) =>
      consultarFluxoOauthOpenAiEstudio({ flowId, orgId: operador.orgId }).status;
    expect(status(primeira)).toBe("pending");
    expect(status(segunda)).toBe("failed");
  });
});
