/**
 * Regras puras, schemas Zod e ordenação por moeda do Financeiro Gerencial:
 * - Grupos canônicos do DRE Gerencial (`account_plans.dre_group`)
 * - Orçamento mensal (`financial_budgets` / Orçado × Realizado)
 * - Fluxo de Caixa Projetado (30 / 60 / 90 dias)
 *
 * Princípios inegociáveis:
 * 1. Moeda NUNCA vem do corpo (`currency` e `organization_id` ficam fora dos schemas de escrita).
 * 2. Moedas diferentes NUNCA são somadas: cada relatório devolve `por_moeda`.
 * 3. Toda agregação pesada mora nas RPCs `INVOKER` do Postgres (PostgREST corta em 1000 linhas).
 */
import { z } from "zod";

export const GRUPOS_DRE = [
  "receita_bruta",
  "deducoes_impostos",
  "custos_variaveis",
  "despesas_pessoal",
  "despesas_comerciais",
  "despesas_fixas",
  "resultado_financeiro",
  "impostos_lucro",
  "investimentos_societario",
] as const;

export type GrupoDre = (typeof GRUPOS_DRE)[number];

export const ROTULO_GRUPO_DRE: Record<GrupoDre, string> = {
  receita_bruta: "Receita Bruta",
  deducoes_impostos: "Deduções e Impostos sobre Receita",
  custos_variaveis: "Custos Diretos e Variáveis",
  despesas_pessoal: "Despesas com Pessoal",
  despesas_comerciais: "Despesas Comerciais e Marketing",
  despesas_fixas: "Despesas Administrativas e Fixas",
  resultado_financeiro: "Resultado Financeiro",
  impostos_lucro: "Impostos sobre o Lucro (IRPJ/CSLL)",
  investimentos_societario: "Investimentos, CAPEX e Societário",
};

export function grupoDrePadrao(direction: "in" | "out"): GrupoDre {
  return direction === "in" ? "receita_bruta" : "despesas_fixas";
}

/**
 * Converte `YYYY-MM` ou `YYYY-MM-01` para `YYYY-MM-01`.
 * Qualquer outro dia ou mês inválido devolve `null`.
 */
export function normalizarMesOrcamento(valor: string): string | null {
  const limpo = valor.trim();
  const matchCurto = /^(\d{4})-(\d{2})$/.exec(limpo);
  if (matchCurto) {
    const mes = Number(matchCurto[2]);
    if (mes < 1 || mes > 12) return null;
    return `${matchCurto[1]}-${matchCurto[2]}-01`;
  }
  const matchCompleto = /^(\d{4})-(\d{2})-01$/.exec(limpo);
  if (matchCompleto) {
    const mes = Number(matchCompleto[2]);
    if (mes < 1 || mes > 12) return null;
    return `${matchCompleto[1]}-${matchCompleto[2]}-01`;
  }
  return null;
}

const mesOrcamentoSchema = z
  .string()
  .transform((v, ctx) => {
    const normalizado = normalizarMesOrcamento(v);
    if (!normalizado) {
      ctx.addIssue({
        code: "custom",
        message: "Competência inválida. Use o formato AAAA-MM.",
      });
      return z.NEVER;
    }
    return normalizado;
  });

/**
 * Escrita de meta mensal por plano de contas.
 * Sem `currency` e sem `organization_id` (#3379): ambos são resolvidos no servidor.
 */
export const orcamentoUpsertSchema = z.object({
  account_plan_id: z.string().uuid("Plano de contas inválido."),
  period_month: mesOrcamentoSchema,
  budget_cents: z.number().int().min(0, "O valor orçado não pode ser negativo.").max(10_000_000_000),
  notes: z.string().trim().max(300).optional(),
});

export const copiarOrcamentoSchema = z
  .object({
    from_month: mesOrcamentoSchema,
    to_month: mesOrcamentoSchema,
  })
  .refine((v) => v.from_month !== v.to_month, {
    message: "O mês de destino precisa ser diferente do mês de origem.",
  });

export type FaixaExecucaoOrcamento =
  | "saudavel"
  | "atencao"
  | "estouro"
  | "meta_batida"
  | "em_andamento"
  | "abaixo_da_meta";

export function statusExecucaoOrcamento(
  direction: "in" | "out",
  budgetCents: number,
  realizedCents: number,
): {
  percentual: number;
  faixa: FaixaExecucaoOrcamento;
  diferenca_cents: number;
} {
  // A faixa usa o valor em centavos. Arredondar antes da comparação pode
  // antecipar o cumprimento da meta ou esconder um excesso de um centavo.
  const proporcao = budgetCents > 0 ? realizedCents / budgetCents : realizedCents > 0 ? 1 : 0;
  const percentual = Math.round(proporcao * 10_000) / 100;

  if (direction === "out") {
    const diferenca_cents = budgetCents - realizedCents;
    const faixa: FaixaExecucaoOrcamento =
      realizedCents > budgetCents
        ? "estouro"
        : proporcao >= 0.85
          ? "atencao"
          : "saudavel";
    return { percentual, faixa, diferenca_cents };
  }

  const diferenca_cents = realizedCents - budgetCents;
  const faixa: FaixaExecucaoOrcamento =
    proporcao >= 1 ? "meta_batida" : proporcao >= 0.7 ? "em_andamento" : "abaixo_da_meta";
  return { percentual, faixa, diferenca_cents };
}

export const JANELA_MAXIMA_DIAS_RELATORIO = 400;

export function dataCivilDoRelatorio(valor: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valor) || valor.startsWith("0000-")) return false;
  const data = new Date(valor + "T00:00:00.000Z");
  return Number.isFinite(data.getTime()) && data.toISOString().slice(0, 10) === valor;
}

export function erroDoPeriodo(
  de: string, ate: string,
  t: (texto: string) => string = (texto) => texto,
): string | null {
  if (!de || !ate) return t("Preencha as duas datas do período.");
  if (!dataCivilDoRelatorio(de)) return t("Data inicial inválida.");
  if (!dataCivilDoRelatorio(ate)) return t("Data final inválida.");
  if (de > ate) return t("A data inicial é depois da final.");
  if ((Date.parse(ate) - Date.parse(de)) / 86_400_000 > JANELA_MAXIMA_DIAS_RELATORIO) {
    return t("O período não pode passar de 400 dias.");
  }
  return null;
}

export const dreQuerySchema = z.object({
  de: z.string(),
  ate: z.string(),
  regime: z.enum(["competencia", "caixa"]).default("competencia"),
}).superRefine(({ de, ate }, ctx) => {
  const message = erroDoPeriodo(de, ate);
  if (message) ctx.addIssue({ code: "custom", message });
});

export type PendenciasDre = { regime: "competencia" | "caixa"; moeda: string };

export function caminhoDosLancamentos(de: string, ate: string, filtro: PendenciasDre | null): string {
  const p = new URLSearchParams({ de, ate });
  if (filtro) {
    p.set("sem_plano", "1");
    p.set("regime", filtro.regime);
    p.set("moeda", filtro.moeda);
  }
  return "/api/v1/financeiro/lancamentos?" + p;
}

export const orcadoVsRealizadoQuerySchema = z.object({
  mes: mesOrcamentoSchema,
});

export const fluxoProjetadoQuerySchema = z.object({
  dias: z.coerce
    .number()
    .int()
    .default(30)
    .refine((n): n is 30 | 60 | 90 => n === 30 || n === 60 || n === 90, {
      message: "O horizonte precisa ser de 30, 60 ou 90 dias.",
    }),
});

/**
 * Ordena os blocos de um mapa `por_moeda` colocando a moeda da organização em
 * primeiro lugar e o restante em ordem alfabética, sem jamais somar moedas distintas.
 */
export function blocosPorMoedaGenerico<T>(
  porMoeda: Record<string, T> | undefined | null,
  vazio: T,
  moedaPadrao: string,
): Array<[string, T]> {
  const entradas = Object.entries(porMoeda ?? {});
  if (entradas.length === 0) return [[moedaPadrao, vazio]];
  return entradas.sort(([a], [b]) =>
    a === moedaPadrao ? -1 : b === moedaPadrao ? 1 : a.localeCompare(b),
  );
}
