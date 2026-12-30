"use client";

import type { PendenciasDre } from "@/lib/financeiro/gerencial";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  CHART_AXIS_TICK,
  CHART_COLORS,
  CHART_CURSOR_BAR,
  CHART_GRID_PROPS,
  ChartCard,
  ChartTooltip,
  KpiMetricCard,
} from "@/components/charts";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiDoFaturamento } from "./_api";
import { blocosPorMoedaGenerico, type GrupoDre } from "@/lib/financeiro/gerencial";
import { formatCents } from "@/lib/money";
import { CaretDown, CaretRight } from "@/lib/ui/icons";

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
  orgId,
  podeClassificar = true,
  regimeInicial = "competencia",
  onMudarRegime,
  onIrParaClassificacao,
}: {
  de: string;
  ate: string;
  moedaDaOrg: string;
  orgId?: string;
  podeClassificar?: boolean;
  regimeInicial?: PendenciasDre["regime"];
  onMudarRegime?: (regime: PendenciasDre["regime"]) => void;
  onIrParaClassificacao: (filtro: PendenciasDre) => void;
}) {
  const t = useT();
  const apiClient = apiDoFaturamento(orgId);
  const [regime, aplicarRegime] = useState(regimeInicial);
  function setRegime(novo: PendenciasDre["regime"]) {
    aplicarRegime(novo);
    onMudarRegime?.(novo);
  }
  const [grupoAberto, setGrupoAberto] = useState<string | null>(null);

  const consulta = useQuery({
    queryKey: ["relatorio", "dre", orgId, de, ate, regime],
    queryFn: async () =>
      (
        await apiClient.get<{ data: RespostaDre }>(
          `/api/v1/reports/financeiro/dre?de=${de}&ate=${ate}&regime=${regime}`,
        )
      ).data,
  });

  const blocos = blocosPorMoedaGenerico(consulta.data?.por_moeda, CASCATA_VAZIA, moedaDaOrg);

  return (
    <div className="flex flex-col gap-5" data-testid="aba-dre-gerencial">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 shadow-xs">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold tracking-tight text-text">
            {t("Demonstrativo de Resultado (DRE Gerencial)")}
          </h2>
          <p className="text-xs text-text-muted">
            {regime === "competencia"
              ? t(
                  "Regime de competência: considera receitas e despesas pela data de competência, pagas ou a vencer.",
                )
              : t(
                  "Regime de caixa: considera apenas lançamentos efetivamente pagos ou recebidos no período.",
                )}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-border bg-surface-elevated p-1">
          <button
            type="button"
            onClick={() => setRegime("competencia")}
            data-testid="dre-regime-competencia"
            aria-pressed={regime === "competencia"}
            className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
              regime === "competencia"
                ? "bg-accent text-accent-foreground shadow-xs"
                : "text-text-muted hover:text-text"
            }`}
          >
            {t("Competência")}
          </button>
          <button
            type="button"
            onClick={() => setRegime("caixa")}
            data-testid="dre-regime-caixa"
            aria-pressed={regime === "caixa"}
            className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
              regime === "caixa"
                ? "bg-accent text-accent-foreground shadow-xs"
                : "text-text-muted hover:text-text"
            }`}
          >
            {t("Caixa")}
          </button>
        </div>
      </div>

      {consulta.isLoading ? (
        <p className="text-sm text-text-muted">{t("Apurando demonstrativo do período…")}</p>
      ) : consulta.isError ? (
        <p className="rounded-lg border border-[color:var(--color-error)]/30 bg-[color:var(--color-error-bg)] px-4 py-3 text-sm text-[color:var(--color-error-fg)]">
          {t("Não foi possível carregar o DRE do período.")}
        </p>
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

          const dadosCascata = [
            {
              nome: t("Receita Bruta"),
              valor: dre.receita_bruta_cents,
              cor: CHART_COLORS.accent,
            },
            {
              nome: t("Receita Líquida"),
              valor: dre.receita_liquida_cents,
              cor: dre.receita_liquida_cents < 0 ? CHART_COLORS.error : CHART_COLORS.accent,
            },
            {
              nome: t("Margem de Contribuição"),
              valor: dre.margem_contribuicao_cents,
              cor:
                dre.margem_contribuicao_cents < 0 ? CHART_COLORS.error : CHART_COLORS.info,
            },
            {
              nome: t("EBITDA"),
              valor: dre.ebitda_cents,
              cor: dre.ebitda_cents < 0 ? CHART_COLORS.error : CHART_COLORS.success,
            },
            {
              nome: t("Lucro Líquido"),
              valor: dre.lucro_liquido_cents,
              cor: dre.lucro_liquido_cents < 0 ? CHART_COLORS.error : CHART_COLORS.success,
            },
            {
              nome: t("Geração de Caixa"),
              valor: dre.geracao_caixa_liquida_cents,
              cor:
                dre.geracao_caixa_liquida_cents < 0 ? CHART_COLORS.error : CHART_COLORS.success,
            },
          ];

          return (
            <section key={moeda} className="flex flex-col gap-4" data-testid={`dre-moeda-${moeda}`}>
              {blocos.length > 1 ? (
                <div className="border-b border-border/70 pb-1.5">
                  <h3 className="text-base font-semibold tracking-tight text-text">{moeda}</h3>
                </div>
              ) : null}

              {dre.sem_plano_qtd > 0 ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[color:var(--color-warning)]/40 bg-[color:var(--color-warning-bg)] px-4 py-3 text-sm text-[color:var(--color-warning-fg)]">
                  <span className="tabular-nums">
                    {dre.sem_plano_qtd}{" "}
                    {t("lançamento(s) manual(is) sem plano de contas neste período")} (
                    {formatCents(dre.sem_plano_cents, moeda)}).
                  </span>
                  <Button variant="outline" size="sm" onClick={() => onIrParaClassificacao({ regime, moeda })}>
                    {podeClassificar ? t("Classificar lançamentos") : t("Ver lançamentos sem plano")}
                  </Button>
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <KpiMetricCard
                  label={t("Receita Líquida")}
                  value={formatCents(dre.receita_liquida_cents, moeda)}
                  hint={`${percentualSobreReceita(
                    dre.receita_liquida_cents,
                    dre.receita_bruta_cents,
                  )} ${t("da receita bruta")}`}
                  tone="default"
                />
                <KpiMetricCard
                  label={t("Margem de Contribuição")}
                  value={formatCents(dre.margem_contribuicao_cents, moeda)}
                  hint={`${percentualSobreReceita(
                    dre.margem_contribuicao_cents,
                    dre.receita_bruta_cents,
                  )} ${t("da receita bruta")}`}
                  tone={dre.margem_contribuicao_cents < 0 ? "error" : "info"}
                />
                <KpiMetricCard
                  label={t("EBITDA")}
                  value={formatCents(dre.ebitda_cents, moeda)}
                  hint={`${percentualSobreReceita(
                    dre.ebitda_cents,
                    dre.receita_bruta_cents,
                  )} ${t("de margem operacional")}`}
                  tone={dre.ebitda_cents < 0 ? "error" : "accent"}
                />
                <KpiMetricCard
                  label={t("Lucro Líquido")}
                  value={formatCents(dre.lucro_liquido_cents, moeda)}
                  hint={`${percentualSobreReceita(
                    dre.lucro_liquido_cents,
                    dre.receita_bruta_cents,
                  )} ${t("de margem líquida")}`}
                  tone={dre.lucro_liquido_cents < 0 ? "error" : "success"}
                  prominent
                />
              </div>

              <ChartCard
                title={t("Cascata gerencial")}
                description={t("Evolução da receita bruta até o lucro líquido e geração de caixa")}
              >
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={dadosCascata}
                      margin={{ top: 8, right: 12, bottom: 0, left: 4 }}
                    >
                      <CartesianGrid {...CHART_GRID_PROPS} />
                      <XAxis
                        dataKey="nome"
                        tick={CHART_AXIS_TICK}
                        tickLine={false}
                        axisLine={false}
                        interval={0}
                      />
                      <YAxis
                        tick={CHART_AXIS_TICK}
                        tickLine={false}
                        axisLine={false}
                        width={78}
                        tickFormatter={(v: number) => formatCents(v, moeda)}
                      />
                      <ReferenceLine
                        y={0}
                        stroke={CHART_COLORS.borderStrong}
                        strokeDasharray="3 3"
                      />
                      <Tooltip
                        cursor={CHART_CURSOR_BAR}
                        content={<ChartTooltip valueFormatter={(v) => formatCents(v, moeda)} />}
                      />
                      <Bar
                        dataKey="valor"
                        name={t("Valor")}
                        radius={[6, 6, 0, 0]}
                        maxBarSize={52}
                      >
                        {dadosCascata.map((item) => (
                          <Cell key={item.nome} fill={item.cor} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </ChartCard>

              <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-xs">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-surface-elevated/80 text-left text-xs font-medium text-text-muted">
                      <th className="px-4 py-3">{t("Linha do Demonstrativo")}</th>
                      <th className="px-4 py-3 text-right">{t("Valor")}</th>
                      <th className="px-4 py-3 text-right">{t("AV %")}</th>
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
        className={`border-b border-border/60 transition-colors ${
          subtotal
            ? "bg-surface-elevated/70 font-semibold text-text"
            : "hover:bg-surface-elevated/35"
        }`}
      >
        <td className="px-4 py-2.5">
          <div className="flex items-center gap-2">
            <span className="w-7 font-mono text-xs text-text-muted">{sinal}</span>
            {podeExpandir ? (
              <button
                type="button"
                onClick={aoAlternar}
                aria-expanded={aberto}
                className="inline-flex items-center gap-1.5 rounded-sm text-left transition-colors hover:text-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                {aberto ? (
                  <CaretDown size={13} aria-hidden className="shrink-0 text-text-muted" />
                ) : (
                  <CaretRight size={13} aria-hidden className="shrink-0 text-text-muted" />
                )}
                <span>{rotulo}</span>
                <span className="text-xs font-normal text-text-muted tabular-nums">
                  ({planos.length})
                </span>
              </button>
            ) : (
              <span>{rotulo}</span>
            )}
          </div>
        </td>
        <td
          className={`px-4 py-2.5 text-right tabular-nums ${
            subtotal && negativo ? "text-[color:var(--color-error-fg)]" : ""
          }`}
        >
          {valorFormatado}
        </td>
        <td className="px-4 py-2.5 text-right text-xs text-text-muted tabular-nums">{av}</td>
      </tr>
      {aberto
        ? planos.map((p) => (
            <tr
              key={`${p.account_plan_id ?? "sem"}-${p.name}`}
              className="border-b border-border/40 bg-surface-elevated/30 text-xs text-text-muted"
            >
              <td className="py-2 pr-4 pl-14">
                {p.code ? `${p.code} · ` : ""}
                {p.sem_plano ? traduzirGrupoDre(p.dre_group, t) : p.name} ({p.quantidade})
              </td>
              <td className="px-4 py-2 text-right font-medium tabular-nums">
                {formatCents(p.total_cents, moeda)}
              </td>
              <td className="px-4 py-2 text-right">—</td>
            </tr>
          ))
        : null}
    </>
  );
}

