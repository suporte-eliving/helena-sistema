// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  perfil: vi.fn(),
  cliente: vi.fn(),
  ler: vi.fn(),
  aviso: vi.fn(),
  erro: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.perfil }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.cliente }));
vi.mock("@/lib/logger", () => ({ logger: { warn: mocks.aviso, error: mocks.erro } }));

import { GET } from "./route";

const empresa = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const outra = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const permitida = (orgId: string) => ({ ok: true, org: { orgId } });
const bloqueada = (status: number) => ({ ok: false, response: new Response(null, { status }) });
const marca = { tag: "Em atendimento", cor: "#0b7a9a" };
const sucesso = {
  data: { settings: { tags: [marca, { tag: "Sem cor" }, { tag: "Inválida", cor: "inexistente" }] } },
  error: null,
};
const indisponivel = { data: null, error: { message: "detalhe-reservado" } };
const db = {
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  maybeSingle: mocks.ler,
};

beforeEach(() => {
  vi.resetAllMocks();
  db.from.mockReturnThis();
  db.select.mockReturnThis();
  db.eq.mockReturnThis();
  mocks.cliente.mockResolvedValue(db);
  mocks.perfil.mockResolvedValue(permitida(empresa));
  mocks.ler.mockResolvedValue(sucesso);
});

describe("Cores das etiquetas da organização", () => {
  it("autoriza leitura e filtra as cores a cada troca de empresa", async () => {
    mocks.perfil.mockResolvedValueOnce(permitida(empresa)).mockResolvedValueOnce(permitida(outra));
    mocks.ler.mockResolvedValueOnce(sucesso).mockResolvedValueOnce({
      data: { settings: { tags: [] } }, error: null,
    });
    const primeira = await GET();
    const segunda = await GET();
    expect(mocks.perfil).toHaveBeenCalledWith("viewer", expect.objectContaining({ resource: "settings_tags" }));
    expect(db.from).toHaveBeenCalledWith("organizations");
    expect(db.select).toHaveBeenCalledWith("settings");
    expect(db.eq.mock.calls).toEqual([["id", empresa], ["id", outra]]);
    expect(await primeira.json()).toEqual({ data: [marca], meta: { total: 1 } });
    expect(await segunda.json()).toEqual({ data: [], meta: { total: 0 } });
  });

  it("repete uma falha transitória e devolve a cor da leitura recuperada", async () => {
    mocks.ler.mockResolvedValueOnce(indisponivel);
    const resposta = await GET();
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ data: [marca], meta: { total: 1 } });
    expect(mocks.ler).toHaveBeenCalledTimes(2);
    expect(db.eq.mock.calls).toEqual([["id", empresa], ["id", empresa]]);
    expect(mocks.perfil).toHaveBeenCalledOnce();
  });

  it("repete uma leitura interrompida na criação do cliente", async () => {
    mocks.cliente.mockRejectedValueOnce(new Error("detalhe-reservado"));
    expect((await GET()).status).toBe(200);
    expect(mocks.cliente).toHaveBeenCalledTimes(2);
    expect(mocks.ler).toHaveBeenCalledOnce();
  });

  it.each([indisponivel, { data: null, error: null }])(
    "responde 500 após duas leituras sem dados da empresa, sem declarar um catálogo vazio",
    async (resultado) => {
      mocks.ler.mockResolvedValue(resultado);
      const resposta = await GET();
      expect(resposta.status).toBe(500);
      const corpo = await resposta.json();
      expect(corpo.error.code).toBe("internal_error");
      expect(corpo).not.toHaveProperty("data");
      expect(mocks.ler).toHaveBeenCalledTimes(2);
      expect(JSON.stringify([corpo, mocks.aviso.mock.calls, mocks.erro.mock.calls])).not.toContain("detalhe-reservado");
    },
  );

  it("a ausência de etiquetas em uma empresa encontrada é um resultado vazio válido", async () => {
    mocks.ler.mockResolvedValue({ data: { settings: null }, error: null });
    const resposta = await GET();
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toEqual({ data: [], meta: { total: 0 } });
    expect(mocks.ler).toHaveBeenCalledOnce();
  });

  it.each([401, 403])("preserva a recusa %i sem consultar a organização", async (status) => {
    mocks.perfil.mockResolvedValueOnce(bloqueada(status));
    expect((await GET()).status).toBe(status);
    expect(mocks.perfil).toHaveBeenCalledOnce();
    expect(mocks.cliente).not.toHaveBeenCalled();
  });

  it("uma falha de autorização seguida de recusa não chega ao banco", async () => {
    mocks.perfil.mockResolvedValueOnce(bloqueada(500)).mockResolvedValueOnce(bloqueada(403));
    expect((await GET()).status).toBe(403);
    expect(mocks.perfil).toHaveBeenCalledTimes(2);
    expect(mocks.cliente).not.toHaveBeenCalled();
  });

  it("duas interrupções na autorização encerram a consulta com erro", async () => {
    mocks.perfil.mockRejectedValue(new Error("detalhe-reservado"));
    const resposta = await GET();
    expect(resposta.status).toBe(500);
    expect(mocks.perfil).toHaveBeenCalledTimes(2);
    expect(mocks.cliente).not.toHaveBeenCalled();
    expect(JSON.stringify([await resposta.json(), mocks.aviso.mock.calls])).not.toContain("detalhe-reservado");
  });
});
