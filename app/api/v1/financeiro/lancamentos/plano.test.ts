import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PATCH } from "./[id]/route";
import { POST } from "./route";

const id = (n: number) => "ac000000-0000-4000-8000-" + String(n).padStart(12, "0");
const org = id(1), outra = id(2), agente = id(3), conta = id(4), entrada = id(5), saida = id(6);
const inativo = id(7), alheio = id(8), registro = id(9);
type Linha = Record<string, unknown>;
const f = vi.hoisted(() => ({
  cliente: vi.fn(), audit: vi.fn(), gravar: vi.fn(), reservar: vi.fn(), confirmar: vi.fn(), gate: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: f.gate }));
vi.mock("@/lib/supabase/server", () => ({ createClient: f.cliente }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: f.audit }));
vi.mock("@/lib/api/intencao-de-escrita", () => ({
  prepararIntencao: async () => ({ reservar: f.reservar, confirmar: f.confirmar }),
}));

const principal = {
  account_id: conta, amount_cents: 5432, direction: "in", entry_date: "2026-12-29", description: "Teste de receita",
};
function autenticar(idioma = "pt-BR") {
  f.gate.mockResolvedValue({ ok: true, user: { id: agente, idioma }, org: { orgId: org, role: "agent" } });
}

function preparar(falha = false, mudarDirecao = false) {
  const antigo: Linha = {
    ...principal, id: registro, organization_id: org, currency: "BRL", account_plan_id: saida,
    status: "paid", origin: "manual", updated_at: "2026-12-29T12:00:00Z",
  };
  const tabelas: Record<string, Linha[]> = {
    organizations: [{ id: org, currency: "BRL" }],
    financial_accounts: [{ id: conta, organization_id: org, currency: "BRL", is_active: true }],
    financial_entries: [antigo],
    account_plans: [
      { id: entrada, organization_id: org, direction: "in", is_active: true },
      { id: saida, organization_id: org, direction: "out", is_active: true },
      { id: inativo, organization_id: org, direction: "in", is_active: false },
      { id: alheio, organization_id: outra, direction: "in", is_active: true },
    ],
  };
  function from(tabela: string) {
    const filtros = new Map<string, unknown>();
    let campos = "";
    let inserir: Linha | undefined;
    let alterar: Linha | undefined;
    async function ler() {
      if (tabela === "account_plans") {
        expect(filtros.get("organization_id")).toBe(org);
        expect(filtros.has("id")).toBe(true);
        if (falha) return { data: null, error: { message: "detalhe privado" } };
      }
      if (alterar && mudarDirecao) antigo.direction = "out";
      const linha = tabelas[tabela]!.find((l) => [...filtros].every(([k,v]) => l[k] === v));
      if (inserir) f.gravar(inserir);
      if (linha && alterar) f.gravar(alterar);
      const alvo: Linha | undefined = inserir ? { ...inserir, id: registro } : linha;
      const data = alvo ? Object.fromEntries(campos.split(",").map(k => [k.trim(), alvo[k.trim()]])) : null;
      return { data, error: null };
    }
    const q = {
      select: (v: string) => { campos = v; return q; },
      eq: (k: string, v: unknown) => { filtros.set(k, v); return q; },
      insert: (l: Linha) => { inserir = l; return q; },
      update: (l: Linha) => { alterar = l; return q; },
      maybeSingle: ler, single: ler,
    };
    return q;
  }
  f.cliente.mockResolvedValue({ from });
}

function executar(method: "POST" | "PATCH", dados: Linha) {
  const url = "http://localhost/api/v1/financeiro/lancamentos";
  const req = new NextRequest(method === "POST" ? url : url + "/" + registro, {
    method, body: JSON.stringify(method === "POST" ? { ...principal, ...dados } : dados),
  });
  return method === "POST" ? POST(req) : PATCH(req, { params: Promise.resolve({ id: registro }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  autenticar();
  preparar();
});

describe.each(["POST", "PATCH"] as const)("Plano de contas em %s", (metodo) => {
  it.each([saida, inativo, alheio, id(10)])("recusa categoria incompatível ou ausente %s", async (plano) => {
    const res = await executar(metodo, { account_plan_id: plano, organization_id: outra });
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("validation_failed");
    expect(f.reservar).not.toHaveBeenCalled();
    expect(f.gravar).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
  });

  it("não grava quando a leitura falha nem apresenta detalhes da consulta", async () => {
    preparar(true);
    const res = await executar(metodo, { account_plan_id: entrada });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("detalhe privado");
    expect(f.gravar).not.toHaveBeenCalled();
  });

  it.each([entrada, null])("permite classificar ou remover o vínculo antigo com %s", async (plano) => {
    const res = await executar(metodo, { account_plan_id: plano });
    expect(res.status).toBe(200);
    expect(f.gravar).toHaveBeenCalledTimes(1);
    expect(f.gravar).toHaveBeenCalledWith(expect.objectContaining({ account_plan_id: plano }));
    if (metodo === "POST") {
      expect(f.reservar).toHaveBeenCalledTimes(1);
      expect(f.confirmar).toHaveBeenCalledWith(registro);
    } else {
      expect(f.gravar.mock.calls[0]?.[0]).not.toHaveProperty("direction");
    }
    expect(f.audit).toHaveBeenCalledWith(expect.objectContaining({ organizationId: org, actorUserId: agente }));
  });
});

it("aceita plano compatível na saída e mantém a quantia", async () => {
  const res = await executar("POST", { direction: "out", account_plan_id: saida });
  expect(res.status).toBe(200);
  expect(f.gravar).toHaveBeenCalledWith(expect.objectContaining({ direction: "out", amount_cents: 5432, account_plan_id: saida }));
});

it("não autoriza inverter a direção para enquadrar o plano antigo", async () => {
  const res = await executar("PATCH", { direction: "out", account_plan_id: saida });
  expect(res.status).toBe(422);
  expect(f.gravar).not.toHaveBeenCalled();
});

it("não afirma uma baixa que descartaria a classificação solicitada", async () => {
  const res = await executar("PATCH", { pay: true, account_plan_id: entrada });
  expect(res.status).toBe(422);
  expect(f.gravar).not.toHaveBeenCalled();
});

it("preserva o registro se a direção mudou antes da gravação", async () => {
  preparar(false, true);
  const res = await executar("PATCH", { account_plan_id: entrada });
  expect(res.status).toBe(409);
  expect(f.gravar).not.toHaveBeenCalled();
});

it("uma edição de data não substitui o plano histórico", async () => {
  const res = await executar("PATCH", { competence_date: "2026-12-28" });
  expect(res.status).toBe(200);
  expect(f.gravar.mock.calls[0]?.[0]).toMatchObject({ competence_date: "2026-12-28" });
  expect(f.gravar.mock.calls[0]?.[0]).not.toHaveProperty("account_plan_id");
});
