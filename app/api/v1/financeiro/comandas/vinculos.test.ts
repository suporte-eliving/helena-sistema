// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "./route";

const d = vi.hoisted(() => ({
  cliente: vi.fn(), papel: vi.fn(), auditar: vi.fn(), preparar: vi.fn(),
  reservar: vi.fn(), confirmar: vi.fn(), numero: vi.fn(), inserir: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit: d.auditar }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: d.papel }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: d.cliente }));
vi.mock("@/lib/api/intencao-de-escrita", () => ({ prepararIntencao: d.preparar }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

const id = (n: number) => "92440000-0000-4000-8000-" + String(n).padStart(12, "0");
const org = id(1);
const outra = id(2);
const usuario = id(3);
const contato = id(4);
const outroContato = id(5);
const externo = id(6);
const agenda = id(7);
const agendaExterna = id(8);
const venda = id(9);
const vinculos = { contact_id: contato, appointment_id: agenda };

type Linha = Record<string, unknown>;

// A pessoa tem vínculo com as duas empresas. O teste exige um filtro explícito
// mesmo quando a sessão sozinha poderia consultar os dois contatos.
type Releitura = {
  reler: (registro: string) => PromiseLike<{ data: { id: string } | null; error: unknown }>;
};

function sessao(opcoes: {
  existente?: Linha;
  falha?: string;
  alterarRecibo?: Linha;
  contatoDaAgenda?: string | null;
} = {}) {
  const tabelas: Record<string, Linha[]> = {
    organizations: [{ id: org, currency: "EUR" }],
    contacts: [
      { id: contato, organization_id: org },
      { id: outroContato, organization_id: org },
      { id: externo, organization_id: outra },
    ],
    calendar_appointments: [
      {
        id: agenda, organization_id: org,
        contact_id: opcoes.contatoDaAgenda === undefined ? contato : opcoes.contatoDaAgenda,
      },
      { id: agendaExterna, organization_id: outra, contact_id: externo },
    ],
    sales: opcoes.existente ? [opcoes.existente] : [],
  };
  const from = (tabela: string) => {
    const registros = tabelas[tabela];
    if (!registros) throw new Error("Tabela inesperada");
    const filtros: Array<(linha: Linha) => boolean> = [];
    return {
      select() { return this; },
      eq(campo: string, valor: unknown) {
        filtros.push((linha) => linha[campo] === valor);
        return this;
      },
      neq(campo: string, valor: unknown) {
        filtros.push((linha) => linha[campo] !== valor);
        return this;
      },
      async maybeSingle() {
        if (tabela === opcoes.falha) return { data: null, error: { message: "Falha sintética" } };
        const data = registros.find((linha) => filtros.every((aceita) => aceita(linha))) ?? null;
        return { data, error: null };
      },
      insert(linha: Linha) {
        expect(tabela).toBe("sales");
        d.inserir(linha);
        return {
          select: () => ({
            single: async () => ({
              data: { id: venda, status: "open", ...linha, ...opcoes.alterarRecibo },
              error: null,
            }),
          }),
        };
      },
    };
  };
  d.cliente.mockResolvedValue({ from, rpc: d.numero });
}

function abrir(pedido: Linha) {
  return POST(new NextRequest("http://localhost/api/v1/financeiro/comandas", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(pedido),
  }));
}

function nenhumaEscrita() {
  expect(d.reservar).not.toHaveBeenCalled();
  expect(d.numero).not.toHaveBeenCalled();
  expect(d.inserir).not.toHaveBeenCalled();
  expect(d.confirmar).not.toHaveBeenCalled();
  expect(d.auditar).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  d.papel.mockResolvedValue({ ok: true, user: { id: usuario }, org: { orgId: org } });
  d.preparar.mockResolvedValue({ reservar: d.reservar, confirmar: d.confirmar });
  d.reservar.mockResolvedValue(null);
  d.numero.mockResolvedValue({ data: 18, error: null });
  sessao();
});

describe("Abertura de comanda no escopo do contato", () => {
  it("não transforma JSON incompleto em abertura avulsa", async () => {
    const res = await POST(new NextRequest("http://localhost/api/v1/financeiro/comandas", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: '{"contact_id":',
    }));
    expect(res.status).toBe(422);
    nenhumaEscrita();
  });

  it.each([
    { contact_id: externo },
    { contact_id: id(88) },
    { appointment_id: agendaExterna },
    { appointment_id: id(89) },
    { appointment_id: agenda, contact_id: outroContato },
    { appointment_id: agendaExterna, contact_id: contato },
  ])("recusa a referência incompatível %j antes de reservar ou numerar", async (pedido) => {
    const res = await abrir(pedido);
    expect(res.status).toBe(422);
    expect(await res.json()).not.toHaveProperty("data");
    nenhumaEscrita();
  });

  it.each(["contacts", "calendar_appointments"])("não grava após erro ao consultar %s", async (falha) => {
    sessao({ falha });
    expect((await abrir(vinculos)).status).toBe(500);
    nenhumaEscrita();
  });

  it.each([{ contact_id: outroContato }, { appointment_id: agendaExterna }])(
    "reconfere os vínculos ao recuperar uma intenção antiga com %j",
    async (alteracao) => {
      sessao({ existente: {
        id: venda, organization_id: org, created_by_user_id: usuario, status: "open",
        ...vinculos, ...alteracao,
      } });
      d.preparar.mockImplementationOnce(async ({ reler }: Releitura) => {
        const r = await reler(venda);
        expect(r.data).toBeNull();
        return { resposta: new Response(null, { status: 409 }) };
      });
      expect((await abrir(vinculos)).status).toBe(409);
      expect(d.preparar).toHaveBeenCalledTimes(1);
      nenhumaEscrita();
    },
  );

  it("não entrega a comanda preexistente de outro contato do mesmo agendamento", async () => {
    sessao({ existente: {
      id: venda, organization_id: org, number: 12, status: "open",
      appointment_id: agenda, contact_id: outroContato,
    } });
    const res = await abrir(vinculos);
    expect(res.status).toBe(409);
    expect(await res.json()).not.toHaveProperty("data");
    nenhumaEscrita();
  });

  it("retorna a comanda compatível sem abrir outra nem expor chaves internas", async () => {
    sessao({ existente: { id: venda, organization_id: org, number: 12, status: "open", ...vinculos } });
    const res = await abrir(vinculos);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toStrictEqual({ id: venda, number: 12, status: "open", ja_existia: true });
    nenhumaEscrita();
  });

  it.each([{}, { contact_id: contato }, vinculos])("mantém a abertura válida %j na moeda da empresa", async (pedido) => {
    const res = await abrir({ ...pedido, currency: "BRL", organization_id: outra });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toStrictEqual({ id: venda, number: 18, status: "open" });
    expect(d.inserir).toHaveBeenCalledWith(expect.objectContaining({
      organization_id: org, currency: "EUR", number: 18, ...pedido,
    }));
    expect(d.confirmar).toHaveBeenCalledWith(venda);
    expect(d.auditar).toHaveBeenCalledTimes(1);
  });

  it.each([
    { contact_id: outroContato }, { appointment_id: agendaExterna },
    { currency: "BRL" }, { organization_id: outra },
  ])("não conclui a intenção se o recibo de abertura divergir em %j", async (alterarRecibo) => {
    sessao({ alterarRecibo });
    const res = await abrir(vinculos);
    expect(res.status).toBe(409);
    expect(d.inserir).toHaveBeenCalledTimes(1);
    expect(d.confirmar).not.toHaveBeenCalled();
    expect(d.auditar).not.toHaveBeenCalled();
  });
});

describe("Pedido que informa apenas o agendamento", () => {
  it.each([contato, null])("não copia o contato da agenda para a abertura avulsa (%#)", async (contatoDaAgenda) => {
    sessao({ contatoDaAgenda });
    const res = await abrir({ appointment_id: agenda });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toStrictEqual({ id: venda, number: 18, status: "open" });
    expect(d.inserir).toHaveBeenCalledTimes(1);
    expect(d.inserir).toHaveBeenCalledWith(expect.objectContaining({
      organization_id: org, appointment_id: agenda, contact_id: null, currency: "EUR",
    }));
    expect(d.confirmar).toHaveBeenCalledWith(venda);
  });

  const exemplos = [
    { contatoDaAgenda: contato, contatoDaVenda: outroContato, esperado: 409 },
    { contatoDaAgenda: contato, contatoDaVenda: contato, esperado: 200 },
    { contatoDaAgenda: contato, contatoDaVenda: null, esperado: 200 },
    { contatoDaAgenda: null, contatoDaVenda: null, esperado: 200 },
    { contatoDaAgenda: null, contatoDaVenda: outroContato, esperado: 409 },
  ];

  it.each(exemplos)("confere o contato antes do atalho de venda existente em %j", async ({
    contatoDaAgenda, contatoDaVenda, esperado,
  }) => {
    sessao({ contatoDaAgenda, existente: {
      id: venda, organization_id: org, appointment_id: agenda, contact_id: contatoDaVenda,
      number: 17, status: "open",
    } });
    const res = await abrir({ appointment_id: agenda });
    expect(res.status).toBe(esperado);
    const resposta = await res.json();
    if (esperado === 200) {
      expect(resposta.data).toStrictEqual({ id: venda, number: 17, status: "open", ja_existia: true });
    } else {
      expect(resposta).not.toHaveProperty("data");
    }
    nenhumaEscrita();
  });

  it.each(exemplos)("confere o contato na releitura da intenção em %j", async ({
    contatoDaAgenda, contatoDaVenda, esperado,
  }) => {
    sessao({ contatoDaAgenda, existente: {
      id: venda, organization_id: org, appointment_id: agenda, contact_id: contatoDaVenda,
      number: 17, status: "open", created_by_user_id: usuario,
    } });
    const conferir = vi.fn(async ({ reler }: Releitura) => {
      const { data, error } = await reler(venda);
      expect(error).toBeNull();
      // O contrato da intenção exige que o consumidor devolva null se não
      // conseguir comprovar a identidade da linha, sem repetir o INSERT.
      if (esperado === 409) expect(data).toBeNull();
      else expect(data).toStrictEqual({ id: venda, number: 17, status: "open" });
      return { resposta: new Response(null, { status: data ? 200 : 409 }) };
    });
    d.preparar.mockImplementationOnce(conferir);
    const res = await abrir({ appointment_id: agenda });
    expect(res.status).toBe(esperado);
    expect(conferir).toHaveBeenCalledTimes(1);
    nenhumaEscrita();
  });
});
