import { describe, expect, it } from "vitest";

import {
  consolidarEmpresasHolding,
  criarHoldingSchema,
  mascararValorPrivado,
  UNIDADES_HOLDING_PADRAO,
  vincularEmpresaHoldingSchema,
} from "./consolidado";

describe("Holding Multi-Empresa — Consolidação sem misturar moedas e excluindo contexto pessoal", () => {
  it("declara apenas a unidade oficial BIZ-004 (eLiving) no catálogo padrão da Holding", () => {
    expect(UNIDADES_HOLDING_PADRAO).toEqual([
      {
        unit_code: "BIZ-004",
        unit_label: "eLiving",
        theme_hex: "#0EA5E9",
        display_order: 1,
      },
    ]);
  });

  it("valida criação de holding e vínculo de empresa com código BIZ-004 e cor hexadecimal", () => {
    expect(criarHoldingSchema.safeParse({ name: "Grupo eLiving" }).success).toBe(true);
    expect(
      vincularEmpresaHoldingSchema.safeParse({
        holding_id: "11111111-1111-4111-8111-111111111111",
        organization_id: "22222222-2222-4222-8222-222222222222",
        unit_code: "BIZ-004",
        unit_label: "eLiving",
        theme_hex: "#0EA5E9",
        display_order: 1,
        is_personal_context: false,
      }).success,
    ).toBe(true);
  });

  it("exclui empresas com is_personal_context=true da soma executiva e separa totais por moeda", () => {
    const consolidado = consolidarEmpresasHolding([
      {
        organization_id: "org-1",
        organization_name: "eLiving Brasil",
        unit_code: "BIZ-004",
        unit_label: "eLiving",
        theme_hex: "#0EA5E9",
        display_order: 1,
        is_personal_context: false,
        currency: "BRL",
        saldo_contas_cents: 500000,
        entradas_cents: 300000,
        saidas_cents: 120000,
        resultado_cents: 180000,
        faturado_comandas_cents: 50000,
        ia_cost_usd_cents: 1500,
      },
      {
        organization_id: "org-2",
        organization_name: "eLiving Global",
        unit_code: "ELV-INT",
        unit_label: "eLiving Internacional",
        theme_hex: "#0EA5E9",
        display_order: 2,
        is_personal_context: false,
        currency: "USD",
        saldo_contas_cents: 200000,
        entradas_cents: 100000,
        saidas_cents: 20000,
        resultado_cents: 80000,
        faturado_comandas_cents: 0,
        ia_cost_usd_cents: 900,
      },
      {
        organization_id: "org-pessoal",
        organization_name: "Carteira Pessoal Sócio",
        unit_code: "PER-001",
        unit_label: "Pessoal",
        theme_hex: "#64748B",
        display_order: 99,
        is_personal_context: true,
        currency: "BRL",
        saldo_contas_cents: 9999999,
        entradas_cents: 8888888,
        saidas_cents: 1111111,
        resultado_cents: 7777777,
        faturado_comandas_cents: 0,
        ia_cost_usd_cents: 5000,
      },
    ]);

    expect(consolidado.empresas).toHaveLength(2);
    expect(consolidado.excluidas_pessoais).toBe(1);
    expect(consolidado.por_moeda.BRL?.saldo_contas_cents).toBe(500000);
    expect(consolidado.por_moeda.BRL?.resultado_cents).toBe(180000);
    expect(consolidado.por_moeda.USD?.saldo_contas_cents).toBe(200000);
    expect(consolidado.ia_total_usd_cents).toBe(2400);
  });

  it("mascara valores quando o Modo Privacidade está ativo", () => {
    expect(mascararValorPrivado("R$ 15.000,00", true)).toBe("••••••");
    expect(mascararValorPrivado("R$ 15.000,00", false)).toBe("R$ 15.000,00");
  });
});

