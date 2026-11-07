/**
 * Domínio da Visão Consolidada da Holding Multi-Empresa.
 *
 * Regras inegociáveis:
 * - Moedas distintas (`BRL`, `USD`, `EUR`) NUNCA são somadas num único escalar (#1531);
 *   os totais consolidados vivem em `por_moeda`.
 * - Carteiras ou empresas marcadas com `is_personal_context = true` são excluídas
 *   da consolidação executiva da Holding.
 * - O consumo de IA (`ia_cost_usd_cents`, em centavos de USD em `ai_usage_daily`)
 *   é consolidado em linha própria.
 */
import { z } from "zod";

export const UNIDADES_HOLDING_PADRAO = [
  {
    unit_code: "BIZ-004",
    unit_label: "eLiving",
    theme_hex: "#0EA5E9",
    display_order: 1,
  },
] as const;

export const criarHoldingSchema = z.object({
  name: z.string().trim().min(2, "Informe o nome da Holding.").max(120),
});

export const vincularEmpresaHoldingSchema = z.object({
  holding_id: z.string().uuid(),
  organization_id: z.string().uuid(),
  unit_code: z.string().trim().min(2).max(24),
  unit_label: z.string().trim().min(2).max(120),
  theme_hex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Informe uma cor hexadecimal (#RRGGBB).")
    .default("#0EA5E9"),
  display_order: z.number().int().min(1).max(999).default(1),
  is_personal_context: z.boolean().default(false),
});

export const desvincularEmpresaHoldingSchema = z.object({
  holding_id: z.string().uuid(),
  organization_id: z.string().uuid(),
});

const dataIsoSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato YYYY-MM-DD.");

export const holdingConsolidadoQuerySchema = z
  .object({
    holding_id: z.string().uuid().optional(),
    de: dataIsoSchema,
    ate: dataIsoSchema,
  })
  .refine((v) => v.de <= v.ate, { message: "Data inicial maior que a data final." });

export interface EmpresaConsolidadaItem {
  organization_id: string;
  organization_name: string;
  unit_code: string;
  unit_label: string;
  theme_hex: string;
  display_order: number;
  is_personal_context: boolean;
  currency: string;
  saldo_contas_cents: number;
  entradas_cents: number;
  saidas_cents: number;
  resultado_cents: number;
  faturado_comandas_cents: number;
  ia_cost_usd_cents: number;
}

export interface TotaisHoldingMoeda {
  saldo_contas_cents: number;
  entradas_cents: number;
  saidas_cents: number;
  resultado_cents: number;
  faturado_comandas_cents: number;
  empresas_count: number;
}

export interface ResumoConsolidadoHolding {
  empresas: EmpresaConsolidadaItem[];
  excluidas_pessoais: number;
  por_moeda: Record<string, TotaisHoldingMoeda>;
  ia_total_usd_cents: number;
}

export function consolidarEmpresasHolding(
  itens: readonly EmpresaConsolidadaItem[],
): ResumoConsolidadoHolding {
  const empresas: EmpresaConsolidadaItem[] = [];
  let excluidasPessoais = 0;
  const porMoeda: Record<string, TotaisHoldingMoeda> = {};
  let iaTotalUsdCents = 0;

  const ordenados = [...itens].sort(
    (a, b) => a.display_order - b.display_order || a.unit_code.localeCompare(b.unit_code),
  );

  for (const item of ordenados) {
    if (item.is_personal_context) {
      excluidasPessoais += 1;
      continue;
    }
    empresas.push(item);
    iaTotalUsdCents += item.ia_cost_usd_cents;

    const moeda = (item.currency || "BRL").toUpperCase();
    const atual = porMoeda[moeda] ?? {
      saldo_contas_cents: 0,
      entradas_cents: 0,
      saidas_cents: 0,
      resultado_cents: 0,
      faturado_comandas_cents: 0,
      empresas_count: 0,
    };
    atual.saldo_contas_cents += item.saldo_contas_cents;
    atual.entradas_cents += item.entradas_cents;
    atual.saidas_cents += item.saidas_cents;
    atual.resultado_cents += item.resultado_cents;
    atual.faturado_comandas_cents += item.faturado_comandas_cents;
    atual.empresas_count += 1;
    porMoeda[moeda] = atual;
  }

  return {
    empresas,
    excluidas_pessoais: excluidasPessoais,
    por_moeda: porMoeda,
    ia_total_usd_cents: iaTotalUsdCents,
  };
}

export function mascararValorPrivado(formatado: string, modoPrivacidade: boolean): string {
  return modoPrivacidade ? "••••••" : formatado;
}

