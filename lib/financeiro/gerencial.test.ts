/**
 * Contratos e regras puras do Financeiro Gerencial (DRE, Orçamento e Fluxo Projetado).
 *
 * Princípios verificados aqui:
 * 1. Evolução 100% aditiva sobre `account_plans`, `financial_entries` e `recurring_entries`.
 * 2. Moeda NUNCA vem do corpo (`currency` descartada pelo Zod; o servidor resolve pela organização).
 * 3. Moedas diferentes NUNCA se somam: `blocosPorMoedaGenerico` mantém a moeda da casa primeiro.
 * 4. Execução de orçamento distingue Entrada (meta a atingir) de Saída (teto de gasto).
 */
import { describe, expect, it } from "vitest";

import {
  GRUPOS_DRE,
  ROTULO_GRUPO_DRE,
  blocosPorMoedaGenerico,
  copiarOrcamentoSchema,
  dreQuerySchema,
  fluxoProjetadoQuerySchema,
  grupoDrePadrao,
  normalizarMesOrcamento,
  orcadoVsRealizadoQuerySchema,
  orcamentoUpsertSchema,
  statusExecucaoOrcamento,
} from "./gerencial";
import { COLUNAS_POR_ENTIDADE, lerAlteracao, planoDeContaSchema, recorrenciaSchema } from "./catalogo";

const PLANO_ID = "77777777-7777-4777-8777-777777777777";
const CONTA_ID = "33333333-3333-4333-8333-333333333333";
const FORNECEDOR_ID = "88888888-8888-4888-8888-888888888888";

describe("grupos do DRE Gerencial e extensão aditiva do catálogo", () => {
  it("todo grupo DRE tem rótulo humano em português", () => {
    expect(GRUPOS_DRE.length).toBe(9);
    for (const grupo of GRUPOS_DRE) {
      expect(ROTULO_GRUPO_DRE[grupo]?.length).toBeGreaterThan(3);
    }
  });

  it("deriva grupo padrão coerente com a direção quando omitido", () => {
    expect(grupoDrePadrao("in")).toBe("receita_bruta");
    expect(grupoDrePadrao("out")).toBe("despesas_fixas");
  });

  it("planoDeContaSchema continua aceitando payload legado sem code/dre_group e aceita os novos campos", () => {
    const legado = planoDeContaSchema.parse({ name: "Consultoria", direction: "in" });
    expect(legado).toEqual({ name: "Consultoria", direction: "in" });

    const completo = planoDeContaSchema.parse({
      code: "1.01",
      name: "Assinaturas eLiving",
      direction: "in",
      dre_group: "receita_bruta",
    });
    expect(completo).toEqual({
      code: "1.01",
      name: "Assinaturas eLiving",
      direction: "in",
      dre_group: "receita_bruta",
    });

    expect(
      planoDeContaSchema.safeParse({
        name: "Xpto",
        direction: "out",
        dre_group: "grupo_inventado",
      }).success,
    ).toBe(false);
  });

  it("lerAlteracao não injeta code nem dre_group quando só o nome muda no PATCH", () => {
    expect(lerAlteracao("planos_de_conta", { name: "Serviços Técnicos" })).toEqual({
      ok: true,
      campos: { name: "Serviços Técnicos" },
    });
  });

  it("recorrenciaSchema aceita supplier_id opcional e listagens expõem as colunas aditivas", () => {
    const rec = recorrenciaSchema.parse({
      name: "Servidor VPS",
      account_id: CONTA_ID,
      account_plan_id: PLANO_ID,
      supplier_id: FORNECEDOR_ID,
      direction: "out",
      amount_cents: 25000,
      day_of_month: 10,
    });
    expect(rec.supplier_id).toBe(FORNECEDOR_ID);
    expect(COLUNAS_POR_ENTIDADE.planos_de_conta.split(", ")).toEqual(
      expect.arrayContaining(["code", "dre_group"]),
    );
    expect(COLUNAS_POR_ENTIDADE.recorrencias.split(", ")).toEqual(
      expect.arrayContaining(["account_plan_id", "supplier_id"]),
    );
  });
});

describe("orçamento mensal (financial_budgets)", () => {
  it("normaliza competência YYYY-MM ou YYYY-MM-01 para o primeiro dia do mês", () => {
    expect(normalizarMesOrcamento("2026-11")).toBe("2026-11-01");
    expect(normalizarMesOrcamento("2026-11-01")).toBe("2026-11-01");
    expect(normalizarMesOrcamento("2026-11-15")).toBeNull();
    expect(normalizarMesOrcamento("2026-13-01")).toBeNull();
  });

  it("valida criação/edição de meta mensal e descarta currency e organization_id do corpo", () => {
    const lido = orcamentoUpsertSchema.parse({
      account_plan_id: PLANO_ID,
      period_month: "2026-11",
      budget_cents: 500000,
      notes: "Meta de marketing novembro",
      currency: "USD",
      organization_id: CONTA_ID,
    });

    expect(lido).toEqual({
      account_plan_id: PLANO_ID,
      period_month: "2026-11-01",
      budget_cents: 500000,
      notes: "Meta de marketing novembro",
    });
    expect(lido).not.toHaveProperty("currency");
    expect(lido).not.toHaveProperty("organization_id");
  });

  it("recusa copiar orçamento para o próprio mês de origem", () => {
    expect(
      copiarOrcamentoSchema.safeParse({ from_month: "2026-11", to_month: "2026-11-01" }).success,
    ).toBe(false);
    expect(
      copiarOrcamentoSchema.safeParse({ from_month: "2026-10", to_month: "2026-11" }).success,
    ).toBe(true);
  });

  it("classifica execução de despesa (teto) vs receita (meta) sem inverter semântica", () => {
    // Despesa: gastar 50% é saudável; 90% é atenção; 110% é estouro
    expect(statusExecucaoOrcamento("out", 100_00, 50_00)).toEqual({
      percentual: 50,
      faixa: "saudavel",
      diferenca_cents: 50_00,
    });
    expect(statusExecucaoOrcamento("out", 100_00, 90_00).faixa).toBe("atencao");
    expect(statusExecucaoOrcamento("out", 100_00, 115_00)).toEqual({
      percentual: 115,
      faixa: "estouro",
      diferenca_cents: -15_00,
    });

    // Receita: realizar 110% é meta batida; 50% é abaixo da meta
    expect(statusExecucaoOrcamento("in", 100_00, 110_00)).toEqual({
      percentual: 110,
      faixa: "meta_batida",
      diferenca_cents: 10_00,
    });
    expect(statusExecucaoOrcamento("in", 100_00, 80_00).faixa).toBe("em_andamento");
    expect(statusExecucaoOrcamento("in", 100_00, 40_00).faixa).toBe("abaixo_da_meta");
  });
});

describe("queries de DRE, Orçado × Realizado e Fluxo Projetado", () => {
  it("valida janela e regime do DRE Gerencial", () => {
    expect(
      dreQuerySchema.parse({ de: "2026-11-01", ate: "2026-11-30", regime: "competencia" }),
    ).toEqual({ de: "2026-11-01", ate: "2026-11-30", regime: "competencia" });
    expect(
      dreQuerySchema.safeParse({ de: "2026-11-30", ate: "2026-11-01", regime: "caixa" }).success,
    ).toBe(false);
    expect(
      dreQuerySchema.safeParse({ de: "2024-01-01", ate: "2026-11-30", regime: "caixa" }).success,
    ).toBe(false);
  });

  it("valida competência do Orçado × Realizado e horizonte 30/60/90 do Fluxo Projetado", () => {
    expect(orcadoVsRealizadoQuerySchema.parse({ mes: "2026-11" })).toEqual({
      mes: "2026-11-01",
    });
    expect(fluxoProjetadoQuerySchema.parse({ dias: "60" })).toEqual({ dias: 60 });
    expect(fluxoProjetadoQuerySchema.safeParse({ dias: "45" }).success).toBe(false);
  });

  it("ordena blocos por moeda mantendo a moeda da organização na frente", () => {
    const blocos = blocosPorMoedaGenerico(
      { EUR: { total: 10 }, BRL: { total: 20 }, USD: { total: 30 } },
      { total: 0 },
      "BRL",
    );
    expect(blocos.map(([m]) => m)).toEqual(["BRL", "EUR", "USD"]);
  });
});

