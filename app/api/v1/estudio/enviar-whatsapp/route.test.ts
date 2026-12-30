// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as NumeroDoAtendente from "@/lib/channels/numero-do-atendente";

import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  org: "00000000-0000-4000-8000-000000000001",
  id: "00000000-0000-4000-8000-000000000002",
  usuario: "00000000-0000-4000-8000-000000000003",
  carregar: vi.fn(),
  ler: vi.fn(),
  consulta: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
  acesso: vi.fn(),
  janela: vi.fn(),
  enviar: vi.fn(),
  ativar: vi.fn(),
  gravar: vi.fn(),
  assumir: vi.fn(),
  auditar: vi.fn(),
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true, org: { orgId: mocks.org }, user: { id: mocks.usuario, idioma: "pt-BR" },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/estudio/modulo", () => ({ seEstudioDesligado: async () => null }));
vi.mock("@/lib/estudio/supervisor", () => ({ garantirEstudioRodando: mocks.ativar }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: async () => ({ nome: "Exemplo" }) }));
vi.mock("@/lib/estudio/assinatura-proxy", () => ({
  cabecalhosAssinadosDoEstudio: () => ({}),
  urlInternaDoEstudio: () => "https://estudio.invalid",
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: mocks.consulta }) }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ storage: { from: () => ({ upload: mocks.gravar }) } }),
}));
vi.mock("@/lib/channels/numero-do-atendente", async (importar) => ({
  ...await importar<typeof NumeroDoAtendente>(),
  quadroDoNumero: mocks.acesso,
}));
vi.mock("@/lib/channels/janela", () => ({ estadoDaJanela: mocks.janela }));
vi.mock("@/app/api/v1/messages/_handler", () => ({ sendMessageHandler: mocks.enviar }));
vi.mock("@/lib/inbox/assumir-conversa-apos-envio", () => ({ assumirConversaAposEnvio: mocks.assumir }));
vi.mock("@/lib/audit", () => ({ audit: mocks.auditar }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (s: string) => s }));

const sessao = { organization_id: mocks.org, id: "sessao", provider: "exemplo", metadata: {}, archived_at: null };
const contato = { organization_id: mocks.org, is_blocked: false, is_personal: false };
const conversa = {
  id: mocks.id, organization_id: mocks.org, channel: "whatsapp", status: "open",
  contacts: contato, channel_session_id: sessao.id, channel_sessions: sessao,
  last_inbound_at: null,
};

function enviar() {
  return POST(new NextRequest("https://crm.invalid/api/v1/estudio/enviar-whatsapp", {
    method: "POST",
    body: JSON.stringify({ conversation_id: mocks.id, asset_id: "ficticio.mp4" }),
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.carregar);
  mocks.carregar.mockImplementation(async () => new Response("arquivo sintético"));
  mocks.ativar.mockResolvedValue({ online: true });
  mocks.gravar.mockResolvedValue({ error: null });
  const query = { select: mocks.select, eq: mocks.eq, maybeSingle: mocks.ler };
  mocks.consulta.mockReturnValue(query);
  mocks.select.mockReturnValue(query);
  mocks.eq.mockReturnValue(query);
  mocks.ler.mockResolvedValue({ data: conversa, error: null });
  mocks.acesso.mockResolvedValue({ leitura: "ok", quadro: { roteamentoPorVendedor: false } });
  mocks.janela.mockReturnValue({ tipo: "sem_restricao" });
  mocks.enviar.mockResolvedValue({ id: "mensagem", conversation_id: mocks.id, status: "sent" });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("Permissões do Estúdio antes da cópia de mídia para o WhatsApp", () => {
  it.each([
    ["inacessível", null, 404],
    ["de outra empresa", { organization_id: "outra" }, 404],
    ["com contato de outra empresa", { contacts: { ...contato, organization_id: "outra" } }, 404],
    ["com sessão de outra empresa", { channel_sessions: { ...sessao, organization_id: "outra" } }, 404],
    ["sem acesso ao contato", { contacts: null }, 404],
    ["outro canal", { channel: "instagram" }, 404],
    ["encerrada", { status: "closed" }, 404],
    ["arquivada", { status: "archived" }, 404],
    ["sem estado válido", { status: null }, 404],
    ["contato pessoal", { contacts: { ...contato, is_personal: true } }, 404],
    ["contato bloqueado", { contacts: { ...contato, is_blocked: true } }, 403],
    ["sessão inacessível", { channel_sessions: null }, 404],
    ["sessão arquivada", { channel_sessions: { ...sessao, archived_at: "2026-01-01" } }, 404],
    ["sessão desativada", { channel_sessions: { ...sessao, metadata: { disabled: true } } }, 404],
  ] as const)("recusa a conversa %s", async (_nome, dados, codigo) => {
    mocks.ler.mockResolvedValue({ data: dados ? { ...conversa, ...dados } : null, error: null });
    const resposta = await enviar();
    expect(resposta.status).toBe(codigo);
    expect(mocks.eq).toHaveBeenCalledWith("organization_id", mocks.org);
    expect(mocks.eq).toHaveBeenCalledWith("id", mocks.id);
    semEfeito();
  });

  it("falha de leitura da conversa não dispara o motor", async () => {
    mocks.ler.mockResolvedValue({ data: null, error: { code: "timeout" } });
    expect((await enviar()).status).toBe(500);
    semEfeito();
  });

  it("preserva a consulta em base antiga apenas quando falta archived_at", async () => {
    mocks.ler.mockResolvedValueOnce({ data: null, error: { code: "42703", message: "missing archived_at" } });
    expect((await enviar()).status).toBe(200);
    expect(mocks.ler).toHaveBeenCalledTimes(2);
    expect(mocks.select.mock.calls[0]?.[0]).toContain("archived_at");
    expect(mocks.select.mock.calls[1]?.[0]).not.toContain("archived_at");
    expect(mocks.gravar).toHaveBeenCalledTimes(1);
  });

  it("falha de leitura do número do atendente fecha o envio", async () => {
    mocks.acesso.mockResolvedValue({ leitura: "indisponivel" });
    expect((await enviar()).status).toBe(503);
    semEfeito();
  });

  it("respeita a regra do número de outro atendente", async () => {
    mocks.acesso.mockResolvedValue({
      leitura: "ok",
      quadro: { roteamentoPorVendedor: true, atendenteRespondePelaSessao: false, atendenteTemNumero: true },
    });
    expect((await enviar()).status).toBe(409);
    semEfeito();
  });

  it("não copia vídeo para janela fechada", async () => {
    mocks.janela.mockReturnValue({ tipo: "fechada" });
    expect((await enviar()).status).toBe(422);
    semEfeito();
  });

  it.each([
    { status: "sent", conversation_id: mocks.id, id: "" },
    { status: "sent", conversation_id: "outra", id: "mensagem" },
  ])("não confirma recibo estranho %o", async (recibo) => {
    mocks.enviar.mockResolvedValue(recibo);
    const resposta = await enviar();
    expect(resposta.status).toBe(409);
    expect((await resposta.json()).error.code).toBe("idempotency_in_progress");
    expect(mocks.assumir).not.toHaveBeenCalled();
    expect(mocks.auditar).not.toHaveBeenCalled();
  });

  it.each(["sent", "queued", "failed"])("preserva o resultado %s do serviço de mensagens", async (status) => {
    const recibo = { id: "mensagem", conversation_id: mocks.id, status };
    mocks.enviar.mockResolvedValue(recibo);
    const resposta = await enviar();
    expect(resposta.status).toBe(200);
    expect((await resposta.json()).data).toEqual(recibo);
    const acao = status === "sent" ? "sent" : status === "queued" ? "queued" : "unconfirmed";
    expect(mocks.auditar).toHaveBeenCalledWith(expect.objectContaining({ action: "estudio.whatsapp_" + acao }));
    expect(mocks.acesso).toHaveBeenCalledWith(expect.anything(), {
      organizationId: mocks.org, userId: mocks.usuario, channelSessionId: sessao.id, provider: sessao.provider,
    });
    expect(mocks.select).toHaveBeenCalledWith(expect.stringContaining("is_personal"));
    expect(mocks.janela).toHaveBeenCalledWith(sessao.provider, null, expect.any(Date));
    expect(mocks.gravar).toHaveBeenCalledTimes(1);
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
  });
});

function semEfeito() {
  for (const executar of [mocks.ativar, mocks.carregar, mocks.gravar, mocks.enviar, mocks.assumir, mocks.auditar]) {
    expect(executar).not.toHaveBeenCalled();
  }
}
