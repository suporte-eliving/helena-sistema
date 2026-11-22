"use client";

/**
 * A EVOLUÇÃO DOS GANHOS no Desempenho (issue #3024, fatia 1).
 *
 * A tela mostrava só número e tabela — dava para saber QUANTO, não PARA ONDE
 * ESTÁ INDO. Este painel entrega a TENDÊNCIA: um gráfico de linha com a
 * quantidade de ganhos por balde de tempo (dia, semana ou mês) e, logo abaixo,
 * no MESMO `Card`, a tabela desses mesmos baldes. Nenhum número que já estava
 * na tela é tocado: a série é um recorte novo, não uma segunda versão do que
 * os outros painéis dizem.
 *
 * O balde sem ganho APARECE com zero — a conta (`lib/metrics/serie-temporal`)
 * nasce dos baldes da janela, não dos dias com ganho, justamente para o vale
 * não sumir do gráfico. Aqui só se apresenta.
 */
import { useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  CHART_AXIS_TICK,
  CHART_COLORS,
  CHART_CURSOR_LINE,
  CHART_GRID_PROPS,
  ChartTooltip,
} from "@/components/charts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { useSerieTemporal } from "@/hooks/metrics/useSerieTemporal";
import { granularidadeValida, type Granularidade } from "@/lib/metrics/serie-temporal";

/**
 * O rótulo do balde na data: `AAAA-MM` vira mês/ano, `AAAA-MM-DD` vira dia/mês.
 * O idioma é o da sessão — o `Intl` do browser segue o `tagDeIdioma` do produto,
 * nunca um "pt-BR" escrito à mão.
 */
function rotuloDoBalde(balde: string, tagDoIdioma: string): string {
  const dia = balde.length === 7 ? `${balde}-01` : balde;
  const d = new Date(`${dia}T00:00:00`);
  if (Number.isNaN(d.getTime())) return balde;
  return balde.length === 7
    ? d.toLocaleDateString(tagDoIdioma, { month: "2-digit", year: "numeric" })
    : d.toLocaleDateString(tagDoIdioma, { day: "2-digit", month: "2-digit" });
}

export function SeriePanel() {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const [granularidade, setGranularidade] = useState<Granularidade>("dia");
  const { data, isLoading, isError } = useSerieTemporal(granularidade);

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label={t("Ganhos por período")}>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Ganhos por período")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-destructive">
            {t("Erro ao carregar a evolução dos ganhos.")}
          </p>
        </CardContent>
      </Card>
    );
  }

  const serie = data.data;
  const baldes = serie.baldes;
  const formatar = (n: number) => n.toLocaleString(tagDoIdioma);
  const pico = baldes.length > 0 ? Math.max(...baldes.map((b) => b.ganhos)) : 0;
  const media = baldes.length > 0 ? serie.total / baldes.length : 0;
  const mediaFormatada = media.toLocaleString(tagDoIdioma, { maximumFractionDigits: 1 });

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <CardTitle className="text-base">
            {t("Ganhos por período")} · {serie.total}
          </CardTitle>
          {baldes.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-text-muted">
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-elevated/70 px-2.5 py-0.5 tabular-nums">
                <span>{t("Pico")}:</span>
                <strong className="font-semibold text-text">{formatar(pico)}</strong>
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-elevated/70 px-2.5 py-0.5 tabular-nums">
                <span>{t("Média")}:</span>
                <strong className="font-semibold text-text">{mediaFormatada}</strong>
              </span>
            </div>
          ) : null}
        </div>
        <Select
          value={granularidade}
          onValueChange={(v) => {
            if (granularidadeValida(v)) setGranularidade(v);
          }}
        >
          <SelectTrigger className="w-32 md:w-40" aria-label={t("Granularidade")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="dia">{t("Dia")}</SelectItem>
            <SelectItem value="semana">{t("Semana")}</SelectItem>
            <SelectItem value="mes">{t("Mês")}</SelectItem>
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {baldes.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("Sem ganhos no período.")}</p>
        ) : (
          <>
            <div data-testid="ganhos-no-tempo" className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={baldes}
                  margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
                >
                  <defs>
                    <linearGradient id="serie-ganhos-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={CHART_COLORS.accent} stopOpacity={0.22} />
                      <stop offset="100%" stopColor={CHART_COLORS.accent} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid {...CHART_GRID_PROPS} />
                  <XAxis
                    dataKey="balde"
                    tickFormatter={(v: string) => rotuloDoBalde(v, tagDoIdioma)}
                    tick={CHART_AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    tick={CHART_AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                    tickFormatter={formatar}
                    width={45}
                  />
                  <Tooltip
                    cursor={CHART_CURSOR_LINE}
                    content={
                      <ChartTooltip
                        labelFormatter={(label) => rotuloDoBalde(String(label), tagDoIdioma)}
                        valueFormatter={(value) => formatar(value)}
                      />
                    }
                  />
                  <Area
                    type="monotone"
                    dataKey="ganhos"
                    name={t("Ganhos")}
                    stroke={CHART_COLORS.accent}
                    strokeWidth={2}
                    fill="url(#serie-ganhos-fill)"
                    dot={false}
                    activeDot={{
                      r: 5,
                      fill: CHART_COLORS.accent,
                      stroke: CHART_COLORS.surface,
                      strokeWidth: 2,
                    }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            <div className="border-t border-border/70 pt-3">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Período")}</TableHead>
                    <TableHead className="text-right">{t("Ganhos")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {baldes.map((b) => (
                    <TableRow key={b.balde}>
                      <TableCell className="font-medium tabular-nums">
                        {rotuloDoBalde(b.balde, tagDoIdioma)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatar(b.ganhos)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {serie.truncado && (
              <p className="text-xs text-muted-foreground">
                {t("Série cortada no teto de leitura.")}
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
