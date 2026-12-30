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
  erroDoPeriodo,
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

  it.each([
    ["in", 69_99, "abaixo_da_meta"],
    ["in", 70_00, "em_andamento"],
    ["in", 99_99, "em_andamento"],
    ["in", 100_00, "meta_batida"],
    ["out", 84_99, "saudavel"],
    ["out", 85_00, "atencao"],
    ["out", 100_00, "atencao"],
    ["out", 100_01, "estouro"],
  ] as const)("decide a faixa por centavos em %s com %i", (sentido, valor, faixa) => {
    expect(statusExecucaoOrcamento(sentido, 100_00, valor)).toMatchObject({
      faixa, percentual: valor / 100,
    });
  });

  it("não usa o percentual arredondado para decidir nem com valores grandes ou teto zero", () => {
    expect(statusExecucaoOrcamento("in", 1_000_000, 999_999).faixa).toBe("em_andamento");
    expect(statusExecucaoOrcamento("out", 1_000_000, 1_000_001).faixa).toBe("estouro");
    expect(statusExecucaoOrcamento("out", 0, 1).faixa).toBe("estouro");
    expect(statusExecucaoOrcamento("out", 0, 0).faixa).toBe("saudavel");
    expect(statusExecucaoOrcamento("in", 0, 0).faixa).toBe("abaixo_da_meta");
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

describe("validação do período do relatório", () => {
  it("mantém a mensagem do servidor e aceita a tradução da interface", () => {
    expect(erroDoPeriodo("2026-02-29", "2026-03-01")).toBe("Data inicial inválida.");
    expect(erroDoPeriodo("2026-02-29", "2026-03-01", (texto) =>
      texto === "Data inicial inválida." ? "Fecha inicial no válida." : texto,
    )).toBe("Fecha inicial no válida.");
    expect(erroDoPeriodo("2026-02-28", "2026-03-01", () => "erro")).toBeNull();
  });
});

describe("queries de DRE, Orçado × Realizado e Fluxo Projetado", () => {
  it.each([
    ["", "2026-11-10"],
    ["0000-01-01", "0000-01-15"],
    ["2026-02-29", "2026-03-01"],
    ["2026-11-01", "2026-11-31"],
    ["2026-11-01T00:00:00Z", "2026-11-30"],
  ])("recusa período com datas inválidas (%s a %s)", (de, ate) => {
    expect(dreQuerySchema.safeParse({ de, ate }).success).toBe(false);
  });

  it("aceita 29 de fevereiro em ano bissexto e o limite do período", () => {
    expect(dreQuerySchema.safeParse({ de: "2024-02-29", ate: "2024-02-29" }).success).toBe(true);
    expect(dreQuerySchema.safeParse({ de: "2026-01-01", ate: "2027-02-05" }).success).toBe(true);
    expect(dreQuerySchema.safeParse({ de: "2026-01-01", ate: "2027-02-06" }).success).toBe(false);
  });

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
