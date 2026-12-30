import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { obrigacaoPatchSchema, obrigacaoSchema } from "@/lib/operacoes/schemas";

import {
  DELETE as removerLancamento,
  PATCH as alterarLancamento,
} from "../financeiro/lancamentos/[id]/route";
import { DELETE as removerObrigacao, PATCH as alterarObrigacao } from "./[entidade]/[id]/route";
import { POST as liquidar } from "./obrigacoes/[id]/lancar/route";

const empresa = "11111111-1111-4111-8111-111111111111";
const conta = "22222222-2222-4222-8222-222222222222";
const obrigacao = "33333333-3333-4333-8333-333333333333";
const lancamento = "44444444-4444-4444-8444-444444444444";
const outraEmpresa = "55555555-5555-4555-8555-555555555555";
const mocks = vi.hoisted(() => ({ client: vi.fn(), audit: vi.fn(), rpc: vi.fn() }));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    org: { orgId: empresa, role: "manager" },
    user: { id: "gestor" },
  }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.client }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

type Linha = Record<string, unknown>;

// O resultado depende dos filtros sobre a escrita. Um pré-check separado não
// impede que a obrigação se torne vinculada antes do UPDATE ou DELETE.
function banco(estado: string, vinculo: string | null, org = empresa, erroConsulta?: string) {
  const antesDeGravar = vi.fn();
  const linhas: Record<string, Linha[]> = {
    erp_tax_obligations: [
      {
        id: obrigacao,
        organization_id: org,
        financial_entry_id: vinculo,
        status: estado,
        amount_cents: 2500,
      },
    ],
    financial_accounts: [{ id: conta, organization_id: empresa, currency: "BRL", is_active: true }],
    financial_entries: [
      {
        id: lancamento,
        updated_at: "2026-11-02T14:30:10.000Z",
        currency: "BRL",
        account_id: conta,
        organization_id: empresa,
        status: "pending",
        direction: "out",
        amount_cents: 2500,
        origin: "manual",
      },
    ],
  };
  const escritas = vi.fn();
  function from(tabela: string) {
    const base = linhas[tabela];
    if (!base) throw new Error("Tabela inesperada: " + tabela);
    let itens: Linha[] = base;
    let acao: "ler" | "editar" | "apagar" = "ler";
    let mudancas: Linha = {};
    function executar() {
      if (erroConsulta && tabela === "erp_tax_obligations" && acao === "ler") {
        return { data: null, error: { code: erroConsulta, message: "Falha simulada" } };
      }
      for (const item of itens) {
        if (acao === "ler") continue;
        escritas(tabela, acao, item.id);
        if (acao === "editar") Object.assign(item, mudancas);
        else linhas[tabela] = linhas[tabela]!.filter((l) => l !== item);
      }
      return { data: itens, error: null };
    }
    const consulta = {
      select: () => consulta,
      update: (dados: Linha) => {
        antesDeGravar();
        acao = "editar";
        mudancas = dados;
        return consulta;
      },
      delete: () => {
        antesDeGravar();
        acao = "apagar";
        return consulta;
      },
      eq: (chave: string, valor: unknown) => {
        itens = itens.filter((l) => l[chave] === valor);
        return consulta;
      },
      is: (chave: string, valor: unknown) => consulta.eq(chave, valor),
      in: (chave: string, valores: unknown[]) => {
        itens = itens.filter((l) => valores.includes(l[chave]));
        return consulta;
      },
      limit: (n: number) => {
        itens = itens.slice(0, n);
        return consulta;
      },
      maybeSingle: async () => {
        const resultado = executar();
        return { ...resultado, data: resultado.data?.[0] ? { ...resultado.data[0] } : null };
      },
      then: (resolver: (resultado: ReturnType<typeof executar>) => void) => resolver(executar()),
    };
    return consulta;
  }
  mocks.client.mockResolvedValue({ from, rpc: mocks.rpc });
  return { linhas, escritas, antesDeGravar };
}

function requisicao(rota: string, metodo: string, corpo?: Linha) {
  return new NextRequest("http://localhost/api/v1/" + rota, {
    method: metodo,
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
}

function operar(metodo: "PATCH" | "DELETE", dados: Linha = { amount_cents: 3000 }) {
  const rota = "operacoes/obrigacoes/" + obrigacao;
  const ctx = { params: Promise.resolve({ entidade: "obrigacoes", id: obrigacao }) };
  return metodo === "PATCH"
    ? alterarObrigacao(requisicao(rota, metodo, dados), ctx)
    : removerObrigacao(requisicao(rota, metodo), ctx);
}

function caixa(acao: "pagar" | "classificar" | "excluir") {
  const rota = "financeiro/lancamentos/" + lancamento;
  const ctx = { params: Promise.resolve({ id: lancamento }) };
  if (acao === "excluir") return removerLancamento(requisicao(rota, "DELETE"), ctx);
  const corpo = acao === "pagar" ? { pay: true } : { due_date: "2026-12-29" };
  return alterarLancamento(requisicao(rota, "PATCH", corpo), ctx);
}

describe("Operações e caixa preservam a mesma obrigação", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["paga", "provisionada"])("exige a RPC para definir status %s", async (status) => {
    const dados = {
      title: "Taxa",
      competence_month: "2026-12-01",
      due_date: "2026-12-25",
      amount_cents: 2500,
    };
    expect(obrigacaoSchema.safeParse(dados).success).toBe(true);
    expect(obrigacaoSchema.safeParse({ ...dados, status }).success).toBe(false);
    expect(obrigacaoPatchSchema.safeParse({ status }).success).toBe(false);
    const { escritas } = banco("pendente", null);
    expect((await operar("PATCH", { status })).status).toBe(422);
    expect(escritas).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  describe.each(["PATCH", "DELETE"] as const)("%s pela obrigação", (metodo) => {
    it.each([
      ["provisionada", lancamento],
      ["paga", lancamento],
      ["pendente", lancamento],
      ["provisionada", null],
      ["paga", null],
    ] as const)("recusa estado %s com vínculo %s", async (estado, vinculo) => {
      const { escritas } = banco(estado, vinculo);
      expect((await operar(metodo)).status).toBe(409);
      expect(escritas).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    });

    it("preserva a empresa ativa no filtro de escrita", async () => {
      const { escritas } = banco("pendente", null, outraEmpresa);
      expect((await operar(metodo)).status).toBe(409);
      expect(escritas).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    });

    it("mantém a operação normal para uma obrigação sem lançamento", async () => {
      const { linhas, escritas } = banco("cancelada", null);
      expect((await operar(metodo)).status).toBe(200);
      expect(escritas).toHaveBeenCalledTimes(1);
      expect(mocks.audit).toHaveBeenCalledTimes(1);
      expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({
        organizationId: empresa, actorUserId: "gestor", resourceId: obrigacao,
      }));
      if (metodo === "PATCH") {
        expect(linhas.erp_tax_obligations?.[0]).toMatchObject({
          status: "cancelada",
          amount_cents: 3000,
        });
      } else expect(linhas.erp_tax_obligations).toHaveLength(0);
    });
  });

  describe.each(["pagar", "classificar", "excluir"] as const)("%s pelo caixa", (acao) => {
    it("impede que um lançamento vinculado seja tratado como manual", async () => {
      const { escritas } = banco("provisionada", lancamento);
      expect((await caixa(acao)).status).toBe(409);
      expect(escritas).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    });
    it("não bloqueia lançamento avulso sem vínculo na empresa ativa", async () => {
      const { escritas } = banco("provisionada", lancamento, outraEmpresa);
      expect((await caixa(acao)).status).toBe(200);
      expect(escritas).toHaveBeenCalledTimes(1);
      expect(mocks.audit).toHaveBeenCalledTimes(1);
    });
  });

  it("uma segunda baixa em paralelo confirma a primeira sem trocar data nem duplicar auditoria", async () => {
    const { linhas, escritas, antesDeGravar } = banco("pendente", null);
    const outraBaixa = { status: "paid", paid_at: "2026-11-05T17:30:10.000Z" };
    antesDeGravar.mockImplementationOnce(() => Object.assign(linhas.financial_entries![0]!, outraBaixa));
    const res = await caixa("pagar");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { id: lancamento, status: "paid", ja_pago: true } });
    expect(linhas.financial_entries![0]).toMatchObject(outraBaixa);
    expect(escritas).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each(["pagar", "classificar", "excluir"] as const)(
    "recusa %s se a versão mudou após a leitura e não produz auditoria falsa",
    async (acao) => {
      const { linhas, escritas, antesDeGravar } = banco("pendente", null);
      antesDeGravar.mockImplementationOnce(() => {
        linhas.financial_entries![0]!.updated_at = "2026-11-04T11:00:00.000Z";
      });
      expect((await caixa(acao)).status).toBe(409);
      expect(escritas).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    },
  );

  it.each(["currency", "account_id", "amount_cents", "direction", "origin"])(
    "antes de pagar, confirma que %s não mudou entre leitura e gravação",
    async (campo) => {
      const { linhas, escritas, antesDeGravar } = banco("pendente", null);
      antesDeGravar.mockImplementationOnce(() => {
        linhas.financial_entries![0]![campo] = "outro valor";
      });
      expect((await caixa("pagar")).status).toBe(409);
      expect(escritas).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    },
  );

  it("não apaga pendência paga por outro operador", async () => {
    const { linhas, escritas, antesDeGravar } = banco("pendente", null);
    antesDeGravar.mockImplementationOnce(() => {
      linhas.financial_entries![0]!.status = "paid";
    });
    expect((await caixa("excluir")).status).toBe(409);
    expect(escritas).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["recurring", "desative a recorrência"],
    ["sale", "estorne a comanda"],
    ["reversal", "um estorno"],
  ] as const)("explica a origem %s quando a exclusão é proibida", async (origem, orientacao) => {
    const { linhas, escritas } = banco("pendente", null);
    linhas.financial_entries![0]!.origin = origem;
    const res = await caixa("excluir");
    expect(res.status).toBe(409);
    expect(await res.text()).toContain(orientacao);
    expect(escritas).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("recusa baixa recorrente com conta arquivada", async () => {
    const { linhas, escritas } = banco("pendente", null);
    linhas.financial_entries![0]!.origin = "recurring";
    linhas.financial_accounts![0]!.is_active = false;
    expect((await caixa("pagar")).status).toBe(422);
    expect(escritas).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("recusa a baixa de um lançamento manual antigo com conta em outra moeda", async () => {
    const { linhas, escritas } = banco("pendente", null);
    linhas.financial_accounts![0]!.currency = "USD";
    expect((await caixa("pagar")).status).toBe(422);
    expect(escritas).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("impede alterações se a consulta de vínculo falhar", async () => {
    const { escritas } = banco("provisionada", lancamento, empresa, "57014");
    expect((await caixa("pagar")).status).toBe(500);
    expect(escritas).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["vinculo_financeiro_inconsistente", "P0001", 409, "conflict"],
    ["moeda_obrigacao_divergente", "22023", 422, "validation_failed"],
  ] as const)("traduz %s sem registrar baixa", async (message, code, http, erro) => {
    banco("provisionada", lancamento);
    mocks.rpc.mockResolvedValue({ data: null, error: { code, message } });
    const res = await liquidar(
      requisicao("operacoes/obrigacoes/" + obrigacao + "/lancar", "POST", {
        account_id: conta,
        pagar_agora: true,
      }),
      { params: Promise.resolve({ id: obrigacao }) },
    );
    expect(res.status).toBe(http);
    expect(await res.json()).toMatchObject({ error: { code: erro } });
    expect(mocks.rpc).toHaveBeenCalledWith("fn_erp_obrigacao_provisionar_ou_pagar", {
      p_org: empresa,
      p_obligation_id: obrigacao,
      p_account_id: conta,
      p_pagar_agora: true,
    });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
