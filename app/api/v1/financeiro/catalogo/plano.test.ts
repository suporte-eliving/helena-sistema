import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PATCH, POST } from "./[tipo]/route";

const f = vi.hoisted(() => ({
  cliente: vi.fn(), admin: vi.fn(), gate: vi.fn(), audit: vi.fn(), escrever: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: f.gate }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: f.cliente }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: f.admin }));
vi.mock("@/lib/audit", () => ({ audit: f.audit }));

type Linha = Record<string, unknown>;
const id = (n: number) => "ad000000-0000-4000-8000-" + String(n).padStart(12, "0");
const org = id(1), outra = id(2), conta = id(3), rec = id(4), entrada = id(5), saida = id(6);
const inativo = id(7), externo = id(8), gestor = id(9);
const versao = "2026-12-29T10:00:00Z";
const modelo = { name: "Mensalidade", direction: "in", day_of_month: 7, amount_cents: 3900, account_id: conta };
const vinculos = ["financial_entries", "recurring_entries", "financial_budgets", "erp_tax_obligations", "payment_webhook_endpoints"];

function preparar(op: { vinculo?: string; falha?: string; concorrencia?: boolean; semERP?: boolean } = {}) {
  const tabelas: Record<string, Linha[]> = {
    organizations: [{ id: org, currency: "BRL" }],
    financial_accounts: [{ id: conta, organization_id: org, currency: "BRL", is_active: true }],
    recurring_entries: [{ ...modelo, id: rec, organization_id: org, account_plan_id: entrada, updated_at: versao }],
    account_plans: [
      { id: entrada, organization_id: org, direction: "in", is_active: true, updated_at: versao },
      { id: saida, organization_id: org, direction: "out", is_active: true, updated_at: versao },
      { id: inativo, organization_id: org, direction: "in", is_active: false, updated_at: versao },
      { id: externo, organization_id: outra, direction: "in", is_active: true, updated_at: versao },
    ],
  };
  function from(tabela: string) {
    const filtros = new Map<string, unknown>();
    let colunas = "";
    let insert: Linha | undefined;
    let update: Linha | undefined;
    const ler = async () => {
      if (insert) {
        f.escrever(insert);
        return { data: { ...insert, id: rec }, error: null };
      }
      if (tabela !== "organizations") expect(filtros.get("organization_id")).toBe(org);
      const linha = tabelas[tabela]!.find(l => [...filtros].every(([k, v]) => l[k] === v));
      if (update && linha) {
        expect(filtros.get("updated_at")).toBe(versao);
        if (op.concorrencia) return { data: null, error: null };
        f.escrever(update);
      }
      return { data: linha ? { ...linha, ...update } : null, error: null };
    };
    const q = {
      select: (s: string) => { colunas = s; return q; },
      eq: (k: string, v: unknown) => { filtros.set(k, v); return q; },
      limit: async (n: number) => {
        expect(n).toBe(1);
        expect(colunas).toBe("id");
        expect(filtros.get("organization_id")).toBe(org);
        expect(filtros.get("account_plan_id")).toBe(saida);
        if (op.semERP && tabela === "erp_tax_obligations") return { data: null, error: { code: "42P01" } };
        if (tabela === op.falha) return { data: null, error: { code: "42501", message: "detalhe privado" } };
        return { data: tabela === op.vinculo ? [{ id: id(10) }] : [], error: null };
      },
      insert: (linha: Linha) => { insert = linha; return q; },
      update: (linha: Linha) => { update = linha; return q; },
      maybeSingle: ler,
      single: ler,
    };
    return q;
  }
  f.cliente.mockResolvedValue({ from });
}

async function chamar(dados: Linha, tipo = "recorrencias", criar = false) {
  const req = new NextRequest("http://localhost/api/v1/financeiro/catalogo/" + tipo, {
    method: criar ? "POST" : "PATCH", body: JSON.stringify(dados),
  });
  const resposta = await (criar ? POST : PATCH)(req, { params: Promise.resolve({ tipo }) });
  expect(f.admin).not.toHaveBeenCalled();
  return resposta;
}

beforeEach(() => {
  vi.clearAllMocks();
  f.gate.mockResolvedValue({ ok: true, user: { id: gestor, idioma: "pt-BR" }, org: { orgId: org, role: "manager" } });
  preparar();
});

describe("Classificação do molde recorrente", () => {
  it.each([inativo, externo, saida])("recusa plano inválido na criação e edição %s", async plano => {
    expect((await chamar({ ...modelo, account_plan_id: plano }, "recorrencias", true)).status).toBe(422);
    expect((await chamar({ id: rec, account_plan_id: plano })).status).toBe(422);
    expect(f.escrever).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
  });

  it("impede inverter a direção sem revisar a categoria que já estava no molde", async () => {
    expect((await chamar({ id: rec, direction: "out" })).status).toBe(422);
    expect(f.escrever).not.toHaveBeenCalled();
  });

  it.each([saida, null])("aceita troca com classificação corrigida ou removida %s", async plano => {
    expect((await chamar({ id: rec, direction: "out", account_plan_id: plano })).status).toBe(200);
    expect(f.escrever).toHaveBeenCalledWith(expect.objectContaining({ direction: "out", account_plan_id: plano }));
    expect(f.audit).toHaveBeenCalledWith(expect.objectContaining({ organizationId: org, actorUserId: gestor }));
  });

  it("aceita a mesma direção em uma recorrência nova", async () => {
    expect((await chamar({ ...modelo, account_plan_id: entrada }, "recorrencias", true)).status).toBe(201);
    expect(f.escrever).toHaveBeenCalledWith(expect.objectContaining({ account_plan_id: entrada, currency: "BRL" }));
  });

  it("recusa se alteraram o molde entre a leitura e a gravação", async () => {
    preparar({ concorrencia: true });
    expect((await chamar({ id: rec, account_plan_id: entrada })).status).toBe(409);
    expect(f.escrever).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
  });
});

describe("Direção do plano de contas", () => {
  const inverter = () => chamar({ id: saida, direction: "in" }, "planos_de_conta");

  it.each(vinculos)("preserva classificação em uso por %s", async vinculo => {
    preparar({ vinculo });
    expect((await inverter()).status).toBe(409);
    expect(f.escrever).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
  });

  it("permite corrigir um plano sem vínculos em instalação sem Operações", async () => {
    preparar({ semERP: true });
    expect((await inverter()).status).toBe(200);
    expect(f.escrever).toHaveBeenCalledWith(expect.objectContaining({ direction: "in" }));
  });

  it("aceita renomear um plano já utilizado sem trocar a direção", async () => {
    preparar({ vinculo: "financial_entries" });
    expect((await chamar({ id: saida, direction: "out", name: "Materiais" }, "planos_de_conta")).status).toBe(200);
    expect(f.escrever).toHaveBeenCalledWith(expect.objectContaining({ name: "Materiais" }));
  });

  it.each(vinculos)("uma consulta indisponível em %s não é prova de ausência", async falha => {
    preparar({ falha });
    const resposta = await inverter();
    expect(resposta.status).toBe(500);
    expect(await resposta.text()).not.toContain("detalhe privado");
    expect(f.escrever).not.toHaveBeenCalled();
  });

  it("nega um plano de outra empresa antes de consultar vínculos", async () => {
    expect((await chamar({ id: externo, direction: "out" }, "planos_de_conta")).status).toBe(404);
    expect(f.escrever).not.toHaveBeenCalled();
  });
});
