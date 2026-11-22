"use client";

import {
  Bar,
  BarChart,
  CartesianGrid,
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
  CHART_SERIES_PALETTE,
  ChartTooltip,
} from "@/components/charts";
import { useT } from "@/hooks/i18n/useT";
import { usePrevisaoFunil } from "@/hooks/metrics/usePrevisaoFunil";
import { formatValorDoNegocio } from "@/lib/money";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Painel "Previsão" de `/app/metrics` (issue #1535) — mês × moeda.
 *
 * Duas regras de honestidade que a apresentação não pode quebrar:
 *
 * 1. **Moeda diferente não soma.** Cada moeda tem a sua coluna de saldo; não
 *    existe total único na tela, porque não existe na regra
 *    (`lib/leads/previsao.ts`).
 * 2. **"Sem data" e "sem probabilidade" aparecem.** São o que falta calibrar,
 *    não zero: somá-los em silêncio faria a promessa sumir com o valor que não
 *    foi contado.
 */
export function PrevisaoPanel() {
  const t = useT();
  const { data, isLoading, isError } = usePrevisaoFunil();

  if (isLoading) {
    return (
      <Card aria-busy="true" aria-label={t("Previsão")}>
        <CardHeader>
          <CardTitle className="text-base">{t("Previsão")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-8 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (isError || !data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Previsão")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-destructive">{t("Erro ao carregar a previsão.")}</p>
        </CardContent>
      </Card>
    );
  }

  const vazia =
    data.meses.length === 0 &&
    data.sem_data.length === 0 &&
    data.sem_probabilidade.length === 0;

  // Agrupa estritamente por moeda — moedas diferentes nunca são somadas.
  const mesesPorMoeda = new Map<string, typeof data.meses>();
  for (const faixa of data.meses) {
    const lista = mesesPorMoeda.get(faixa.moeda) ?? [];
    lista.push(faixa);
    mesesPorMoeda.set(faixa.moeda, lista);
  }
  const gruposDeMoeda = Array.from(mesesPorMoeda.entries());

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="text-base">{t("Previsão")}</CardTitle>
        <p className="text-xs text-muted-foreground">
          {data.fonte === "ia_quando_houver"
            ? t("Chance vinda da inteligência artificial quando existe, e da etapa quando não.")
            : t("Chance de fechamento definida em cada etapa do funil.")}
        </p>
      </CardHeader>
      <CardContent className="space-y-5">
        {vazia ? (
          <p className="text-sm text-muted-foreground">
            {t("Nenhum negócio aberto com valor neste funil.")}
          </p>
        ) : null}

        {gruposDeMoeda.length > 0 && (
          <div className="space-y-4">
            {gruposDeMoeda.map(([moeda, faixas]) => (
              <div
                key={`chart-${moeda}`}
                className="rounded-md border border-border/80 bg-surface-elevated/35 p-3.5"
              >
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs font-semibold tracking-wide text-text">
                    {moeda}
                  </span>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-text-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden
                        className="h-2.5 w-2.5 rounded-xs"
                        style={{ backgroundColor: CHART_COLORS.accent }}
                      />
                      {t("Ponderado")}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden
                        className="h-2.5 w-2.5 rounded-xs"
                        style={{ backgroundColor: CHART_SERIES_PALETTE[1] }}
                      />
                      {t("Bruto")}
                    </span>
                  </div>
                </div>
                <div className="h-52 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={faixas}
                      margin={{ top: 4, right: 8, bottom: 0, left: 4 }}
                      barGap={4}
                    >
                      <CartesianGrid {...CHART_GRID_PROPS} />
                      <XAxis
                        dataKey="mes"
                        tick={CHART_AXIS_TICK}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        tick={CHART_AXIS_TICK}
                        tickLine={false}
                        axisLine={false}
                        width={84}
                        tickFormatter={(v: number) => formatValorDoNegocio(v, moeda)}
                      />
                      <Tooltip
                        cursor={CHART_CURSOR_BAR}
                        content={
                          <ChartTooltip
                            valueFormatter={(value) => formatValorDoNegocio(value, moeda)}
                          />
                        }
                      />
                      <Bar
                        dataKey="ponderado_cents"
                        name={t("Ponderado")}
                        fill={CHART_COLORS.accent}
                        radius={[4, 4, 0, 0]}
                        maxBarSize={28}
                      />
                      <Bar
                        dataKey="bruto_cents"
                        name={t("Bruto")}
                        fill={CHART_SERIES_PALETTE[1]}
                        radius={[4, 4, 0, 0]}
                        maxBarSize={28}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* A caixa que rola é a da tabela, não a tela: cinco colunas de valor em
            reais não quebram linha e passam dos 390px do celular. */}
        {data.meses.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 font-medium">{t("Mês")}</th>
                  <th className="py-2 font-medium">{t("Moeda")}</th>
                  <th className="py-2 text-right font-medium">{t("Ponderado")}</th>
                  <th className="py-2 text-right font-medium">{t("Bruto")}</th>
                  <th className="py-2 text-right font-medium">{t("Negócios")}</th>
                </tr>
              </thead>
              <tbody>
                {data.meses.map((faixa) => (
                  <tr
                    key={`${faixa.moeda}-${faixa.mes}`}
                    className="border-b border-border/50 transition-colors hover:bg-surface-elevated/45"
                  >
                    <td className="py-2 font-medium tabular-nums">{faixa.mes}</td>
                    <td className="py-2">{faixa.moeda}</td>
                    <td className="py-2 text-right font-medium tabular-nums">
                      {formatValorDoNegocio(faixa.ponderado_cents, faixa.moeda)}
                    </td>
                    <td className="py-2 text-right tabular-nums text-muted-foreground">
                      {formatValorDoNegocio(faixa.bruto_cents, faixa.moeda)}
                    </td>
                    <td className="py-2 text-right tabular-nums">{faixa.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(data.sem_data.length > 0 || data.sem_probabilidade.length > 0) && (
          <div className="grid gap-3 md:grid-cols-2">
            {data.sem_data.length > 0 && (
              <div className="space-y-1 rounded-md border border-border/80 bg-surface-elevated/45 px-3.5 py-2.5 text-sm">
                <p className="text-xs font-medium text-muted-foreground">
                  {t("Sem data prevista — entram, mas sem mês no cronograma")}
                </p>
                {data.sem_data.map((balde) => (
                  <p key={`sem-data-${balde.moeda}`} className="tabular-nums">
                    {balde.moeda}: {formatValorDoNegocio(balde.ponderado_cents, balde.moeda)} ·{" "}
                    {t("bruto")} {formatValorDoNegocio(balde.bruto_cents, balde.moeda)} · {balde.n}{" "}
                    {t("negócios")}
                  </p>
                ))}
              </div>
            )}

            {data.sem_probabilidade.length > 0 && (
              <div className="space-y-1 rounded-md border border-border/80 bg-surface-elevated/45 px-3.5 py-2.5 text-sm">
                <p className="text-xs font-medium text-muted-foreground">
                  {t("Sem chance definida na etapa — falta calibrar")}
                </p>
                {data.sem_probabilidade.map((balde) => (
                  <p key={`sem-prob-${balde.moeda}`} className="tabular-nums">
                    {balde.moeda}: {formatValorDoNegocio(balde.bruto_cents, balde.moeda)} · {balde.n}{" "}
                    {t("negócios")}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
