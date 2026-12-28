import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "./route";

const empresa = "11111111-1111-4111-8111-111111111111";
const outraEmpresa = "22222222-2222-4222-8222-222222222222";
const conta = "33333333-3333-4333-8333-333333333333";
const outraConta = "44444444-4444-4444-8444-444444444444";
const usuario = "55555555-5555-4555-8555-555555555555";
const mocks = vi.hoisted(() => ({ client: vi.fn(), audit: vi.fn(), insert: vi.fn() }));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    org: { orgId: empresa, role: "agent" },
    user: { id: usuario, idioma: "pt-BR" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

type Linha = Record<string, unknown>;
type Cenario = {
  moeda?: string | null;
  moedaConta?: string | null;
  ativa?: boolean;
  dona?: string;
  ausente?: boolean;
  falha?: "financial_accounts" | "organizations";
};

function banco({
  moeda = "BRL",
  moedaConta = moeda,
  ativa = true,
  dona = empresa,
  ausente,
  falha,
}: Cenario) {
  const tabelas: Record<string, Linha[]> = {
    organizations: [
      { id: outraEmpresa, currency: "EUR" },
      { id: empresa, currency: moeda },
    ],
    // Uma conta elegível diferente não pode liberar o lançamento na conta escolhida.
    financial_accounts: [
      { id: outraConta, organization_id: empresa, is_active: true, currency: moeda },
      ...(ausente
        ? []
        : [{ id: conta, organization_id: dona, is_active: ativa, currency: moedaConta }]),
    ],
    financial_entries: [],
  };
  function from(tabela: string) {
    const dados = tabelas[tabela];
    if (!dados) throw new Error("Tabela inesperada: " + tabela);
    let linhas: Linha[] = dados;
    let campos = "*";
    function resultado() {
      if (falha === tabela) {
        return { data: null, error: { code: "XX000", message: "falha privada da consulta" } };
      }
      const [linha] = linhas;
      if (!linha) return { data: null, error: null };
      const data =
        campos === "*"
          ? linha
          : Object.fromEntries(campos.split(",").map((k) => [k.trim(), linha[k.trim()]]));
      return { data, error: null };
    }
    const consulta = {
      select: (colunas = "*") => {
        campos = colunas;
        return consulta;
      },
      eq: (k: string, v: unknown) => {
        linhas = linhas.filter((l) => l[k] === v);
        return consulta;
      },
      insert: (obj: Linha) => {
        expect(tabela).toBe("financial_entries");
        mocks.insert(obj);
        linhas = [{ id: "registro-ficticio", ...obj }];
        return consulta;
      },
      maybeSingle: async () => resultado(),
      single: async () => resultado(),
    };
    return consulta;
  }
  mocks.client.mockResolvedValue({ from });
}

function lancar(status: "pending" | "paid" = "pending") {
  return POST(
    new NextRequest("http://localhost/api/v1/financeiro/lancamentos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        account_id: conta,
        amount_cents: 123456,
        description: "Materiais da oficina",
        direction: "out",
        entry_date: "2026-12-28",
        status,
        // Nenhum dos dois campos abaixo pode definir o escopo ou a moeda de gravação.
        organization_id: outraEmpresa,
        currency: "EUR",
      }),
    }),
  );
}

beforeEach(() => vi.clearAllMocks());

describe("POST /api/v1/financeiro/lancamentos · moeda da conta", () => {
  it.each([
    ["BRL", "pending"],
    ["USD", "paid"],
  ] as const)("grava uma vez em %s na conta ativa da organização (%s)", async (moeda, status) => {
    banco({ moeda });
    const resposta = await lancar(status);
    expect(resposta.status).toBe(200);
    expect(mocks.insert).toHaveBeenCalledTimes(1);
    expect(mocks.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        account_id: conta,
        organization_id: empresa,
        currency: moeda,
        amount_cents: 123456,
        origin: "manual",
        status,
        paid_at: status === "paid" ? expect.any(String) : null,
      }),
    );
    expect(mocks.audit).toHaveBeenCalledTimes(1);
  });

  const recusas: Array<[string, Cenario]> = [
    ["em USD para uma organização BRL", { moedaConta: "USD" }],
    ["em BRL para uma organização USD", { moeda: "USD", moedaConta: "BRL" }],
    ["sem moeda declarada", { moedaConta: null }],
    ["arquivada", { ativa: false }],
    ["de outra organização", { dona: outraEmpresa }],
    ["inexistente", { ausente: true }],
  ];
  it.each(recusas)("recusa conta %s sem inserir nem registrar sucesso", async (_, cenario) => {
    banco(cenario);
    const resposta = await lancar("paid");
    expect(resposta.status).toBe(422);
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  const erros: Array<[string, Cenario]> = [
    ["a consulta da conta falha", { falha: "financial_accounts" }],
    ["a consulta da organização falha", { falha: "organizations" }],
    ["a organização não tem moeda", { moeda: null, moedaConta: "BRL" }],
  ];
  it.each(erros)("não grava nem expõe detalhes quando %s", async (_, cenario) => {
    banco(cenario);
    const resposta = await lancar();
    expect(resposta.status).toBe(500);
    expect(await resposta.text()).not.toContain("falha privada da consulta");
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
