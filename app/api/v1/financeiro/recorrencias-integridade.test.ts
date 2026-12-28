import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET as gerar } from "@/app/api/v1/cron/recurring-entries/route";
import { PATCH, POST } from "@/app/api/v1/financeiro/catalogo/[tipo]/route";

const org = "11111111-1111-4111-8111-111111111111";
const outra = "22222222-2222-4222-8222-222222222222";
const contaId = "33333333-3333-4333-8333-333333333333";
const moldeId = "44444444-4444-4444-8444-444444444444";
const dupla = vi.hoisted(() => ({
  cliente: vi.fn(),
  admin: vi.fn(),
  auditoria: vi.fn(),
  erro: vi.fn(),
  autoriza: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    org: { orgId: org, role: "manager" },
    user: { id: "gestor", idioma: "pt-BR" },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: dupla.cliente }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: dupla.admin }));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: dupla.autoriza }));
vi.mock("@/lib/audit", () => ({ audit: dupla.auditoria }));
vi.mock("@/lib/logger", () => ({ logger: { error: dupla.erro } }));

const modelo = { name: "Aluguel", direction: "out", amount_cents: 31500, day_of_month: 1, account_id: contaId };
type Linha = Record<string, unknown>;

function mundo(conta: Linha = {}, molde: Linha = {}, moeda = "USD", falha?: string) {
  const gravar = vi.fn();
  const tabelas: Record<string, Linha[]> = {
    organizations: [{ id: org, currency: moeda }],
    financial_accounts: [{ id: contaId, organization_id: org, is_active: true, currency: "USD", ...conta }],
    recurring_entries: [{ ...modelo, id: moldeId, organization_id: org, currency: "USD", ...molde }],
  };
  function from(tabela: string) {
    let itens = tabelas[tabela] ?? [];
    let mudancas: Linha | undefined;
    const consulta = {
      select: () => consulta,
      eq: (chave: string, valor: unknown) => {
        itens = itens.filter((linha) => linha[chave] === valor);
        return consulta;
      },
      update: (campos: Linha) => {
        mudancas = campos;
        return consulta;
      },
      insert: (campos: Linha) => {
        gravar(tabela, campos);
        return { select: () => ({ single: async () => ({ data: { id: moldeId, ...campos }, error: null }) }) };
      },
      maybeSingle: async () => {
        if (tabela === falha) return { data: null, error: { message: "diagnóstico privado" } };
        const linha = itens[0];
        if (linha && mudancas) gravar(tabela, mudancas);
        return { data: linha ? { ...linha, ...mudancas } : null, error: null };
      },
    };
    return consulta;
  }
  dupla.cliente.mockResolvedValue({ from });
  return gravar;
}

function chamar(metodo: "POST" | "PATCH", corpo: Linha, tipo = "recorrencias") {
  const rota = metodo === "POST" ? POST : PATCH;
  const req = new NextRequest("http://localhost/api/v1/financeiro/catalogo/" + tipo, {
    method: metodo,
    body: JSON.stringify(corpo),
  });
  return rota(req, { params: Promise.resolve({ tipo }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  dupla.autoriza.mockReturnValue(true);
});

describe("A recorrência usa uma conta ativa da empresa na moeda do molde", () => {
  it.each(["recorrencias", "contas"])("recusa criar %s se a moeda da empresa não foi confirmada", async (tipo) => {
    const gravar = mundo({}, {}, "USD", "organizations");
    const res = await chamar("POST", tipo === "contas" ? { name: "Banco", kind: "bank" } : modelo, tipo);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("diagnóstico privado");
    expect(gravar).not.toHaveBeenCalled();
  });

  it.each([
    { is_active: false },
    { currency: "BRL" },
    { organization_id: outra },
    { id: outra },
  ])("recusa conta %o na criação e na edição", async (conta) => {
    const gravar = mundo(conta);
    expect((await chamar("POST", { ...modelo, currency: "BRL" })).status).toBe(422);
    expect((await chamar("PATCH", { id: moldeId, account_id: contaId })).status).toBe(422);
    expect(gravar).not.toHaveBeenCalled();
    expect(dupla.auditoria).not.toHaveBeenCalled();
  });

  it("mantém a unidade original na troca de conta após alteração da moeda da organização", async () => {
    const gravar = mundo({}, {}, "EUR");
    const res = await chamar("PATCH", { id: moldeId, account_id: contaId, currency: "EUR", organization_id: outra });
    expect(res.status).toBe(200);
    expect(gravar).toHaveBeenCalledWith("recurring_entries", { account_id: contaId });
    expect(dupla.auditoria).toHaveBeenCalledTimes(1);
  });

  it("impede a associação a uma recorrência fora da empresa atual", async () => {
    const gravar = mundo({}, { organization_id: outra });
    expect((await chamar("PATCH", { id: moldeId, account_id: contaId })).status).toBe(404);
    expect(gravar).not.toHaveBeenCalled();
    expect(dupla.auditoria).not.toHaveBeenCalled();
  });

  it.each(["financial_accounts", "recurring_entries"])("não grava se falhar a consulta a %s", async (falha) => {
    const gravar = mundo({}, {}, "USD", falha);
    const res = await chamar("PATCH", { id: moldeId, account_id: contaId });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("diagnóstico privado");
    expect(gravar).not.toHaveBeenCalled();
    expect(dupla.auditoria).not.toHaveBeenCalled();
  });
});

function rotina(moldes: Linha[], duplicado = false) {
  const inserir = vi.fn(async (_linha: Linha) => ({ error: duplicado ? { code: "23505" } : null }));
  const select = vi.fn(() => {
    const consulta = {
      eq: () => consulta,
      order: () => consulta,
      range: async (de: number, ate: number) => ({
        data: moldes.slice(de, Math.min(de + 2, ate + 1)), count: moldes.length, error: null,
      }),
    };
    return consulta;
  });
  dupla.admin.mockReturnValue({
    from: (tabela: string) => tabela === "recurring_entries" ? { select } : { insert: inserir },
  });
  return { inserir, select };
}

const contaValida = { id: contaId, organization_id: org, currency: "USD", is_active: true };
const ativo = { ...modelo, id: moldeId, organization_id: org, currency: "USD", conta: contaValida };
const rodar = () => gerar(new NextRequest("http://localhost/api/v1/cron/recurring-entries"));

describe("Geração mensal de pendências", () => {
  it("confere a relação com a conta da empresa antes de gerar, inclusive após a primeira página", async () => {
    const { inserir, select } = rotina([
      { ...ativo, id: "1", conta: null },
      { ...ativo, id: "2", conta: { ...contaValida, is_active: false } },
      { ...ativo, id: "3", conta: { ...contaValida, organization_id: outra } },
      { ...ativo, id: "4", conta: { ...contaValida, currency: "BRL" } },
      { ...ativo, id: "5", conta: { ...contaValida, id: outra } },
      ativo,
    ]);
    const res = await rodar();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { gerados: 1, falharam: 5, moldes: 6 } });
    expect(select).toHaveBeenCalledTimes(3);
    expect(select).toHaveBeenCalledWith(
      expect.stringContaining("financial_accounts!recurring_entries_org_account_fkey"),
      { count: "exact" },
    );
    expect(inserir).toHaveBeenCalledTimes(1);
    expect(inserir).toHaveBeenCalledWith(expect.objectContaining({
      recurring_entry_id: moldeId, account_id: contaId, organization_id: org, currency: "USD",
      amount_cents: modelo.amount_cents, status: "pending", origin: "recurring",
    }));
    expect(dupla.auditoria).toHaveBeenCalledTimes(1);
  });

  it("não registra uma nova geração se o índice único identificar o mês repetido", async () => {
    rotina([ativo], true);
    const res = await rodar();
    expect(await res.json()).toMatchObject({ data: { gerados: 0, falharam: 0, ja_existiam: 1 } });
    expect(dupla.auditoria).not.toHaveBeenCalled();
  });

  it("não faz leituras administrativas se a autenticação da rotina falhar", async () => {
    dupla.autoriza.mockReturnValue(false);
    expect((await rodar()).status).toBe(403);
    expect(dupla.admin).not.toHaveBeenCalled();
  });
});
