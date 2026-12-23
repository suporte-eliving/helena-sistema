"use client";

/**
 * Quadro "POR CANAL" (issue #2390) — linha = canal/conexão, colunas = volume de
 * conversas, 1ª resposta (média) e vazamento ("Sem resposta").
 *
 * É o corte que faltava em `/app/metrics`: as telas existentes cortam por
 * atendente e por atividade, e a operação se organiza por NÚMERO (rodízio
 * #1330, paixa por conexão #2318). A conta mora na RPC `fn_channel_metrics`
 * (migration 0590) com a régua da irmã; esta tela só apresenta — somar de novo
 * aqui faria a tela e o teste dizerem coisas diferentes.
 *
 * Mesma forma da tabela "Performance por atendente" ao lado: mesmo `Card`,
 * mesma `Table`, o mesmo filtro de atendente da página e a mesma frase de
 * período vazio. Canal arquivado APARECE, marcado — a conversa existiu.
 */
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
  ChartTooltip,
} from "@/components/charts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useT } from "@/hooks/i18n/useT";
import { useChannelMetrics } from "@/hooks/metrics/useChannelMetrics";
import { formatarDuracao, rotuloCanal, totalDeConversas } from "@/lib/metrics/canais";

/** A mesma célula do ranking de `MetricsClient`: "Rótulo valor" no cartão do celular. */
const CELULA_DE_NUMERO = "text-right tabular-nums max-md:p-0 max-md:text-left max-md:before:mr-1 max-md:before:text-muted-foreground max-md:before:content-[attr(data-rotulo)]";

interface Props {
  /** O filtro de atendente da página (`null` = todos); a RLS escopa quem olha. */
  owner: string | null;
}

export function CanaisPanel({ owner }: Props) {
  const t = useT();
  const { data, isLoading, isError } = useChannelMetrics(owner);

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-label={t("Por canal")}>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Por canal")}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-destructive">{t("Erro ao carregar os canais.")}</p>
        </CardContent>
      </Card>
    );
  }

  const canais = data.data.channels;
  const total = totalDeConversas(canais);
  const dadosGrafico = canais.map((c) => ({
    nome: rotuloCanal(c, t),
    conversas: c.conversations_handled,
    semResposta: c.sem_resposta,
  }));
  const alturaGrafico = Math.max(140, Math.min(320, canais.length * 46 + 36));

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-4">
        <CardTitle className="text-base">
          {t("Por canal")} · {total} {total === 1 ? t("conversa") : t("conversas")}
          {owner ? ` ${t("do atendente")}` : ""}
        </CardTitle>
        {canais.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3 text-xs text-text-muted">
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="h-2.5 w-2.5 rounded-xs"
                style={{ backgroundColor: CHART_COLORS.accent }}
              />
              {t("Conversas")}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden
                className="h-2.5 w-2.5 rounded-xs"
                style={{ backgroundColor: CHART_COLORS.warning }}
              />
              {t("Sem resposta")}
            </span>
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {canais.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("Sem atividade no período.")}</p>
        ) : (
          <>
            <div className="w-full" style={{ height: alturaGrafico }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={dadosGrafico}
                  layout="vertical"
                  margin={{ top: 4, right: 16, bottom: 4, left: 4 }}
                  barGap={4}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    horizontal={false}
                    stroke={CHART_COLORS.border}
                    strokeOpacity={0.7}
                  />
                  <XAxis
                    type="number"
                    allowDecimals={false}
                    tick={CHART_AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="nome"
                    width={120}
                    tick={CHART_AXIS_TICK}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip cursor={CHART_CURSOR_BAR} content={<ChartTooltip />} />
                  <Bar
                    dataKey="conversas"
                    name={t("Conversas")}
                    fill={CHART_COLORS.accent}
                    radius={[0, 4, 4, 0]}
                    barSize={12}
                  />
                  <Bar
                    dataKey="semResposta"
                    name={t("Sem resposta")}
                    fill={CHART_COLORS.warning}
                    radius={[0, 4, 4, 0]}
                    barSize={12}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="overflow-x-auto border-t border-border/70 pt-3">
              <Table className="max-md:block">
                <TableHeader className="max-md:hidden">
                  <TableRow>
                    <TableHead>{t("Canal")}</TableHead>
                    <TableHead className="text-right">{t("Conversas")}</TableHead>
                    <TableHead className="text-right">{t("1ª resposta (média)")}</TableHead>
                    <TableHead className="text-right">{t("Sem resposta")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="max-md:block">
                  {canais.map((c) => (
                    <TableRow
                      key={c.channel_session_id}
                      className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3 max-md:py-2"
                    >
                      <TableCell className="font-medium max-md:col-span-2 max-md:p-0">
                        {rotuloCanal(c, t)}
                        {c.is_archived ? (
                          <span className="text-muted-foreground"> ({t("arquivado")})</span>
                        ) : null}
                      </TableCell>
                      <TableCell data-rotulo={t("Conversas")} className={CELULA_DE_NUMERO}>
                        {c.conversations_handled}
                      </TableCell>
                      <TableCell data-rotulo={t("1ª resposta (média)")} className={CELULA_DE_NUMERO}>
                        {formatarDuracao(c.avg_first_response_seconds)}
                      </TableCell>
                      <TableCell data-rotulo={t("Sem resposta")} className={CELULA_DE_NUMERO}>
                        {c.sem_resposta}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
