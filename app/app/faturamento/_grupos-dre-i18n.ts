import type { GrupoDre } from "@/lib/financeiro/gerencial";

/**
 * Traduz cada grupo do DRE com chamadas `t("...")` de literal estático,
 * conforme exigido pela cerca `tests/unit/i18n-espanhol-cobre-a-tela.test.ts`.
 */
export function traduzirGrupoDre(grupo: GrupoDre | string, t: (s: string) => string): string {
  switch (grupo) {
    case "receita_bruta":
      return t("Receita Bruta");
    case "deducoes_impostos":
      return t("Deduções e Impostos sobre Receita");
    case "custos_variaveis":
      return t("Custos Diretos e Variáveis");
    case "despesas_pessoal":
      return t("Despesas com Pessoal");
    case "despesas_comerciais":
      return t("Despesas Comerciais e Marketing");
    case "despesas_fixas":
      return t("Despesas Administrativas e Fixas");
    case "resultado_financeiro":
      return t("Resultado Financeiro");
    case "impostos_lucro":
      return t("Impostos sobre o Lucro (IRPJ/CSLL)");
    case "investimentos_societario":
      return t("Investimentos, CAPEX e Societário");
    default:
      return t("Despesas Administrativas e Fixas");
  }
}

