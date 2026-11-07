"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { blocosPorMoedaGenerico, type GrupoDre } from "@/lib/financeiro/gerencial";
import { formatCents } from "@/lib/money";

import { traduzirGrupoDre } from "./_grupos-dre-i18n";

type PlanoNoDre = {
  account_plan_id: string | null;
  code: string | null;
  name: string;
  dre_group: GrupoDre | string;
  sem_plano: boolean;
  quantidade: number;
  total_cents: number;
};

type CascataDreMoeda = {
  receita_bruta_cents: number;
  deducoes_impostos_cents: number;
  receita_liquida_cents: number;
  custos_variaveis_cents: number;
  margem_contribuicao_cents: number;
  despesas_pessoal_cents: number;
  despesas_comerciais_cents: number;
  despesas_fixas_cents: number;
  ebitda_cents: number;
  resultado_financeiro_cents: number;
  impostos_lucro_cents: number;
  lucro_liquido_cents: number;
  investimentos_societario_cents: number;
  geracao_caixa_liquida_cents: number;
  sem_plano_qtd: number;
  sem_plano_cents: number;
  por_plano: PlanoNoDre[];
};

type RespostaDre = {
  de: string;
  ate: string;
  regime: "competencia" | "caixa";
  por_moeda: Record<string, CascataDreMoeda>;
};

const CASCATA_VAZIA: CascataDreMoeda = {
  receita_bruta_cents: 0,
  deducoes_impostos_cents: 0,
  receita_liquida_cents: 0,
  custos_variaveis_cents: 0,
  margem_contribuicao_cents: 0,
  despesas_pessoal_cents: 0,
  despesas_comerciais_cents: 0,
  despesas_fixas_cents: 0,
  ebitda_cents: 0,
  resultado_financeiro_cents: 0,
  impostos_lucro_cents: 0,
  lucro_liquido_cents: 0,
  investimentos_societario_cents: 0,
  geracao_caixa_liquida_cents: 0,
  sem_plano_qtd: 0,
  sem_plano_cents: 0,
  por_plano: [],
};

function percentualSobreReceita(valor: number, receitaBruta: number): string {
  if (receitaBruta <= 0) return "—";
  return `${((valor / receitaBruta) * 100).toFixed(1)}%`;
}

export function AbaDreGerencial({
  de,
  ate,
  moedaDaOrg,
  onIrParaClassificacao,
}: {
  de: string;
  ate: string;
  moedaDaOrg: string;
  onIrParaClassificacao: () => void;
}) {
  const t = useT();
  const [regime, setRegime] = useState<"competencia" | "caixa">("competencia");
  const [grupoAberto, setGrupoAberto] = useState<string | null>(null);

  const consulta = useQuery({
    queryKey: ["relatorio", "dre", de, ate, regime],
    queryFn: async () =>
      (
        await apiClient.get<{ data: RespostaDre }>(
          `/api/v1/reports/financeiro/dre?de=${de}&ate=${ate}&regime=${regime}`,
        )
      ).data,
  });

  const blocos = blocosPorMoedaGenerico(consulta.data?.por_moeda, CASCATA_VAZIA, moedaDaOrg);

  return (
    <div className="flex flex-col gap-4" data-testid="aba-dre-gerencial">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-elevated p-3">
        <div>
          <h2 className="text-sm font-semibold">{t("Demonstrativo de Resultado (DRE Gerencial)")}</h2>
          <p className="text-xs text-text-muted">
            {regime === "competencia"
              ? t("Regime de competência: considera receitas e despesas pela data de competência, pagas ou a vencer.")
              : t("Regime de caixa: considera apenas lançamentos efetivamente pagos ou recebidos no período.")}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-border bg-surface p-1">
          <button
            type="button"
            onClick={() => setRegime("competencia")}
            data-testid="dre-regime-competencia"
            className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-colors ${
              regime === "competencia"
                ? "bg-accent text-white"
                : "text-text-muted hover:text-text"
            }`}
          >
            {t("Competência")}
          </button>
          <button
            type="button"
            onClick={() => setRegime("caixa")}
            data-testid="dre-regime-caixa"
            className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-colors ${
              regime === "caixa" ? "bg-accent text-white" : "text-text-muted hover:text-text"
            }`}
          >
            {t("Caixa")}
          </button>
        </div>
      </div>

      {consulta.isLoading ? (
        <p className="text-sm text-text-muted">{t("Apurando demonstrativo do período…")}</p>
      ) : consulta.isError ? (
        <p className="text-sm text-danger">{t("Não foi possível carregar o DRE do período.")}</p>
      ) : (
        blocos.map(([moeda, dre]) => {
          const linhasCascata: Array<{
            chave: string;
            sinal: string;
            rotulo: string;
            valor: number;
            subtotal?: boolean;
            grupoDrill?: GrupoDre;
          }> = [
            {
              chave: "receita_bruta",
              sinal: "(+)",
              rotulo: t("Receita Bruta"),
              valor: dre.receita_bruta_cents,
              grupoDrill: "receita_bruta",
            },
            {
              chave: "deducoes_impostos",
              sinal: "(-)",
              rotulo: t("Deduções e Impostos sobre Receita"),
              valor: -dre.deducoes_impostos_cents,
              grupoDrill: "deducoes_impostos",
            },
            {
              chave: "receita_liquida",
              sinal: "(=)",
              rotulo: t("Receita Líquida"),
              valor: dre.receita_liquida_cents,
              subtotal: true,
            },
            {
              chave: "custos_variaveis",
              sinal: "(-)",
              rotulo: t("Custos Diretos e Variáveis"),
              valor: -dre.custos_variaveis_cents,
              grupoDrill: "custos_variaveis",
            },
            {
              chave: "margem_contribuicao",
              sinal: "(=)",
              rotulo: t("Margem de Contribuição"),
              valor: dre.margem_contribuicao_cents,
              subtotal: true,
            },
            {
              chave: "despesas_pessoal",
              sinal: "(-)",
              rotulo: t("Despesas com Pessoal"),
              valor: -dre.despesas_pessoal_cents,
              grupoDrill: "despesas_pessoal",
            },
            {
              chave: "despesas_comerciais",
              sinal: "(-)",
              rotulo: t("Despesas Comerciais e Marketing"),
              valor: -dre.despesas_comerciais_cents,
              grupoDrill: "despesas_comerciais",
            },
            {
              chave: "despesas_fixas",
              sinal: "(-)",
              rotulo: t("Despesas Administrativas e Fixas"),
              valor: -dre.despesas_fixas_cents,
              grupoDrill: "despesas_fixas",
            },
            {
              chave: "ebitda",
              sinal: "(=)",
              rotulo: t("EBITDA (Resultado Operacional)"),
              valor: dre.ebitda_cents,
              subtotal: true,
            },
            {
              chave: "resultado_financeiro",
              sinal: "(±)",
              rotulo: t("Resultado Financeiro"),
              valor: dre.resultado_financeiro_cents,
              grupoDrill: "resultado_financeiro",
            },
            {
              chave: "impostos_lucro",
              sinal: "(-)",
              rotulo: t("Impostos sobre o Lucro (IRPJ/CSLL)"),
              valor: -dre.impostos_lucro_cents,
              grupoDrill: "impostos_lucro",
            },
            {
              chave: "lucro_liquido",
              sinal: "(=)",
              rotulo: t("Lucro Líquido do Exercício"),
              valor: dre.lucro_liquido_cents,
              subtotal: true,
            },
            {
              chave: "investimentos_societario",
              sinal: "(-)",
              rotulo: t("Investimentos, CAPEX e Societário"),
              valor: -dre.investimentos_societario_cents,
              grupoDrill: "investimentos_societario",
            },
            {
              chave: "geracao_caixa_liquida",
              sinal: "(=)",
              rotulo: t("Geração Líquida de Caixa"),
              valor: dre.geracao_caixa_liquida_cents,
              subtotal: true,
            },
          ];

          return (
            <section key={moeda} className="flex flex-col gap-4" data-testid={`dre-moeda-${moeda}`}>
              {blocos.length > 1 ? <h3 className="text-base font-semibold">{moeda}</h3> : null}

              {dre.sem_plano_qtd > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                  <span>
                    {dre.sem_plano_qtd}{" "}
                    {t("lançamento(s) manual(is) sem plano de contas neste período")} (
                    {formatCents(dre.sem_plano_cents, moeda)}).
                  </span>
                  <Button variant="outline" size="sm" onClick={onIrParaClassificacao}>
                    {t("Classificar lançamentos")}
                  </Button>
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-md border border-border bg-surface-elevated p-3">
                  <p className="text-xs text-text-muted">{t("Receita Líquida")}</p>
                  <p className="text-lg font-semibold tabular-nums">
                    {formatCents(dre.receita_liquida_cents, moeda)}
                  </p>
                  <p className="text-xs text-text-muted">
                    {percentualSobreReceita(dre.receita_liquida_cents, dre.receita_bruta_cents)}{" "}
                    {t("da receita bruta")}
                  </p>
                </div>
                <div className="rounded-md border border-border bg-surface-elevated p-3">
                  <p className="text-xs text-text-muted">{t("Margem de Contribuição")}</p>
                  <p className="text-lg font-semibold tabular-nums">
                    {formatCents(dre.margem_contribuicao_cents, moeda)}
                  </p>
                  <p className="text-xs text-text-muted">
                    {percentualSobreReceita(dre.margem_contribuicao_cents, dre.receita_bruta_cents)}{" "}
                    {t("da receita bruta")}
                  </p>
                </div>
                <div className="rounded-md border border-border bg-surface-elevated p-3">
                  <p className="text-xs text-text-muted">{t("EBITDA")}</p>
                  <p
                    className={`text-lg font-semibold tabular-nums ${
                      dre.ebitda_cents < 0 ? "text-danger" : ""
                    }`}
                  >
                    {formatCents(dre.ebitda_cents, moeda)}
                  </p>
                  <p className="text-xs text-text-muted">
                    {percentualSobreReceita(dre.ebitda_cents, dre.receita_bruta_cents)}{" "}
                    {t("de margem operacional")}
                  </p>
                </div>
                <div className="rounded-md border border-border bg-surface-elevated p-3">
                  <p className="text-xs text-text-muted">{t("Lucro Líquido")}</p>
                  <p
                    className={`text-xl font-semibold tabular-nums ${
                      dre.lucro_liquido_cents < 0 ? "text-danger" : "text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {formatCents(dre.lucro_liquido_cents, moeda)}
                  </p>
                  <p className="text-xs text-text-muted">
                    {percentualSobreReceita(dre.lucro_liquido_cents, dre.receita_bruta_cents)}{" "}
                    {t("de margem líquida")}
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-surface-elevated text-left text-xs text-text-muted">
                      <th className="p-2.5">{t("Linha do Demonstrativo")}</th>
                      <th className="p-2.5 text-right">{t("Valor")}</th>
                      <th className="p-2.5 text-right">{t("AV %")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {linhasCascata.map((linha) => {
                      const chaveExpandida = `${moeda}:${linha.chave}`;
                      const planosDoGrupo = linha.grupoDrill
                        ? dre.por_plano.filter((p) => p.dre_group === linha.grupoDrill)
                        : [];
                      const podeExpandir = planosDoGrupo.length > 0;
                      const aberto = grupoAberto === chaveExpandida;

                      return (
                        <FragmentDre
                          key={linha.chave}
                          sinal={linha.sinal}
                          rotulo={linha.rotulo}
                          valorFormatado={formatCents(linha.valor, moeda)}
                          av={percentualSobreReceita(linha.valor, dre.receita_bruta_cents)}
                          negativo={linha.valor < 0}
                          subtotal={Boolean(linha.subtotal)}
                          podeExpandir={podeExpandir}
                          aberto={aberto}
                          aoAlternar={() =>
                            setGrupoAberto(aberto ? null : chaveExpandida)
                          }
                          planos={planosDoGrupo}
                          moeda={moeda}
                          t={t}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}

function FragmentDre({
  sinal,
  rotulo,
  valorFormatado,
  av,
  negativo,
  subtotal,
  podeExpandir,
  aberto,
  aoAlternar,
  planos,
  moeda,
  t,
}: {
  sinal: string;
  rotulo: string;
  valorFormatado: string;
  av: string;
  negativo: boolean;
  subtotal: boolean;
  podeExpandir: boolean;
  aberto: boolean;
  aoAlternar: () => void;
  planos: PlanoNoDre[];
  moeda: string;
  t: (s: string) => string;
}) {
  return (
    <>
      <tr
        className={`border-b border-border/60 ${
          subtotal ? "bg-surface-elevated/70 font-semibold" : ""
        }`}
      >
        <td className="p-2.5">
          <div className="flex items-center gap-2">
            <span className="w-7 font-mono text-xs text-text-muted">{sinal}</span>
            {podeExpandir ? (
              <button
                type="button"
                onClick={aoAlternar}
                className="text-left hover:underline"
              >
                {rotulo}{" "}
                <span className="text-xs text-text-muted">({planos.length})</span>
              </button>
            ) : (
              <span>{rotulo}</span>
            )}
          </div>
        </td>
        <td
          className={`p-2.5 text-right tabular-nums ${
            subtotal && negativo ? "text-danger" : ""
          }`}
        >
          {valorFormatado}
        </td>
        <td className="p-2.5 text-right text-xs text-text-muted tabular-nums">{av}</td>
      </tr>
      {aberto
        ? planos.map((p) => (
            <tr
              key={`${p.account_plan_id ?? "sem"}-${p.name}`}
              className="border-b border-border/40 bg-surface/50 text-xs text-text-muted"
            >
              <td className="py-1.5 pr-2.5 pl-11">
                {p.code ? `${p.code} · ` : ""}
                {p.sem_plano ? traduzirGrupoDre(p.dre_group, t) : p.name} ({p.quantidade})
              </td>
              <td className="py-1.5 px-2.5 text-right tabular-nums">
                {formatCents(p.total_cents, moeda)}
              </td>
              <td className="py-1.5 px-2.5 text-right">—</td>
            </tr>
          ))
        : null}
    </>
  );
}

