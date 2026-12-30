// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org-da-sessao" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: h.rpc }) }));

const vazio = {
  entradas_cents: 0, saidas_cents: 0, saldo_cents: 0, faturado_cents: 0,
  comandas_finalizadas: 0, comandas_estornadas: 0, ticket_medio_cents: 0,
  por_forma: [], por_profissional: [], por_cliente: [], por_servico: [],
};

function consultar(data: unknown) {
  h.rpc.mockResolvedValueOnce({ data, error: null });
  return GET(new NextRequest(
    "http://localhost/api/v1/reports/financeiro?de=2026-01-01&ate=2026-01-31&organization_id=outra",
  ));
}

beforeEach(() => {
  h.rpc.mockReset();
});

describe("faturamento sem o módulo de comandas", () => {
  it.each([
    { ...vazio, entradas_cents: 12000, saldo_cents: 12000, por_moeda: {} },
    { ...vazio, entradas_cents: 100, saidas_cents: 100, por_moeda: {} },
    { ...vazio, saidas_cents: 3000, saldo_cents: -3000 },
    { ...vazio, comandas_finalizadas: 1, por_moeda: null },
    null,
  ])("não associa o topo sem moeda à moeda da empresa (%#)", async (dados) => {
    const resposta = await consultar(dados);
    expect(resposta.status).toBe(500);
    expect(await resposta.json()).not.toHaveProperty("data");
  });

  it("preserva o contrato de um mês sem movimento", async () => {
    const dados = { ...vazio, por_moeda: {} };
    const resposta = await consultar(dados);
    expect(resposta.status).toBe(200);
    expect((await resposta.json()).data).toEqual(dados);
  });

  it("entrega os blocos da RPC sem recalcular nem consultar outra empresa", async () => {
    const dados = {
      ...vazio, entradas_cents: 12000, saldo_cents: 12000,
      por_moeda: {
        BRL: { ...vazio, entradas_cents: 10000, saldo_cents: 10000 },
        EUR: { ...vazio, entradas_cents: 2000, saldo_cents: 2000 },
      },
    };
    const resposta = await consultar(dados);
    expect(resposta.status).toBe(200);
    expect((await resposta.json()).data).toEqual(dados);
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.rpc).toHaveBeenCalledWith("fn_relatorio_financeiro", {
      p_org: "org-da-sessao", p_de: "2026-01-01", p_ate: "2026-01-31",
    });
  });
});
