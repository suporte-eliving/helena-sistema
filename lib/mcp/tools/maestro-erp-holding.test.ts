// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { McpContext } from "@/lib/mcp/types";
import { crmGetHoldingSummary } from "./maestro-erp-holding";

vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));

type Linha = Record<string, string | number | boolean | null>;

function contexto(falha?: string) {
  const base: Record<string, Linha[]> = {
    user_organizations: [
      { user_id: "u", organization_id: "b", role: "manager", accepted_at: "2025-01-01", revoked_at: null },
      { user_id: "u", organization_id: "c", role: "admin", accepted_at: null, revoked_at: null },
      { user_id: "u", organization_id: "d", role: "manager", accepted_at: "2025-01-01", revoked_at: null },
    ],
    holding_groups: [{ id: "grupo", owner_user_id: "u", name: "Teste", slug: "teste" }],
    holding_group_organizations: ["a", "b", "c", "d"].map((id, index) => ({
      holding_id: "grupo", organization_id: id, unit_code: id, unit_label: id, is_personal_context: false,
      display_order: index, theme_hex: "#112233",
    })),
    organizations: [
      { id: "a", currency: "brl", pessoal: "false" },
      { id: "b", currency: "USD", pessoal: "false" },
      { id: "d", currency: "BRL", pessoal: "true" },
    ],
    financial_accounts: [
      { id: "a1", organization_id: "a", currency: "BRL", opening_balance_cents: 500, is_active: true },
      { id: "a2", organization_id: "a", currency: "USD", opening_balance_cents: 999999, is_active: true },
      { id: "a3", organization_id: "a", currency: "BRL", opening_balance_cents: 90, is_active: false },
      { id: "b1", organization_id: "b", currency: "USD", opening_balance_cents: 350, is_active: true },
    ],
    financial_entries: [
      { id: "e1", organization_id: "a", currency: "brl", direction: "in", amount_cents: 1600, status: "paid", entry_date: "2027-01-26", paid_at: "2027-02-01" },
      { id: "e2", organization_id: "a", currency: "USD", direction: "in", amount_cents: 8888, status: "paid", entry_date: "2027-01-27" },
      { id: "e3", organization_id: "a", currency: "BRL", direction: "out", amount_cents: 30, status: "paid", entry_date: "2026-12-01" },
      { id: "e4", organization_id: "b", currency: "USD", direction: "out", amount_cents: 120, status: "paid", entry_date: "2027-01-20" },
    ],
    sales: [
      { id: "v1", organization_id: "a", currency: "BRL", total_cents: 400, status: "finalized", finalized_at: "2027-01-31T23:59:59.999999Z" },
      { id: "v2", organization_id: "a", currency: "USD", total_cents: 777, status: "finalized", finalized_at: "2027-01-20T00:00:00Z" },
    ],
    llm_calls: [{ id: "r1", organization_id: "a", cost_cents: 90, created_at: "2027-01-17T12:00:00Z" }],
  };
  const supabase = {
    from(tabela: string) {
      let linhas = base[tabela] ?? [];
      const q = {
        select() { return this; },
        order() { return this; },
        eq(k: string, v: unknown) { linhas = linhas.filter((l) => l[k] === v); return this; },
        is(k: string, v: unknown) { return this.eq(k, v); },
        not(k: string, operador: string, v: unknown) {
          expect(operador).toBe("is");
          linhas = linhas.filter((l) => l[k] !== v);
          return this;
        },
        in(k: string, lista: string[]) { linhas = linhas.filter((l) => lista.includes(String(l[k]))); return this; },
        ilike(k: string, v: string) { linhas = linhas.filter((l) => String(l[k]).toUpperCase() === v); return this; },
        gte(k: string, v: string) { linhas = linhas.filter((l) => String(l[k]) >= v); return this; },
        lt(k: string, v: string) { linhas = linhas.filter((l) => String(l[k]) < v); return this; },
        maybeSingle() { return Promise.resolve({ data: linhas[0], error: null }); },
        range(i: number) {
          return Promise.resolve({ data: linhas.slice(i, i + 1), error: null, count: tabela === falha ? null : linhas.length });
        },
        then(resolve: (valor: unknown) => void) { resolve({ data: linhas, error: null }); },
      };
      return q;
    },
  };
  return { actor: { type: "user", id: "u" }, organizationId: "a", supabase } as unknown as McpContext;
}

const consulta = (falha?: string) =>
  crmGetHoldingSummary.handler({ from_date: "2027-01-01", to_date: "2027-01-31" }, contexto(falha));

describe("Resumo da holding por moeda da unidade", () => {
  it("mantém a moeda, usa a data de entrada e exclui convites pendentes e contextos pessoais", async () => {
    const r = await consulta();
    expect(r).toMatchObject({
      consolidado: {
        excluidas_pessoais: 1,
        ia_total_usd_cents: 90,
        empresas: [{ organization_id: "a" }, { organization_id: "b" }],
        por_moeda: {
          BRL: { empresas_count: 1, saldo_contas_cents: 2070, entradas_cents: 1600, saidas_cents: 0, faturado_comandas_cents: 400 },
          USD: { empresas_count: 1, saldo_contas_cents: 230, entradas_cents: 0, saidas_cents: 120 },
        },
      },
    });
  });

  it.each(["financial_entries", "financial_accounts", "sales", "llm_calls"])(
    "não informa um total quando a contagem de %s falta",
    async (tabela) => expect(await consulta(tabela)).toHaveProperty("error"),
  );
});
