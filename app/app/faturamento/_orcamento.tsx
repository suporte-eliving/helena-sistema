"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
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
  ChartCard,
  ChartTooltip,
  KpiMetricCard,
} from "@/components/charts";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { apiDoFaturamento } from "./_api";
import {
  blocosPorMoedaGenerico,
  normalizarMesOrcamento,
  statusExecucaoOrcamento,
  type GrupoDre,
} from "@/lib/financeiro/gerencial";
import { formatCents, parseReaisToCents } from "@/lib/money";

import { traduzirGrupoDre } from "./_grupos-dre-i18n";

type LinhaOrcamento = {
  account_plan_id: string;
  code: string | null;
  name: string;
  direction: "in" | "out";
  dre_group: GrupoDre | string;
  budget_id: string | null;
  budget_cents: number;
  paid_cents: number;
  pending_cents: number;
  realized_cents: number;
  notes: string | null;
};

type BlocoOrcamentoMoeda = {
  orcado_entradas_cents: number;
  realizado_entradas_cents: number;
  pago_entradas_cents: number;
  orcado_saidas_cents: number;
  realizado_saidas_cents: number;
  pago_saidas_cents: number;
  sem_plano_qtd: number;
  sem_plano_cents: number;
  linhas: LinhaOrcamento[];
};

type RespostaOrcamento = {
  mes: string;
  por_moeda: Record<string, BlocoOrcamentoMoeda>;
};

const BLOCO_VAZIO: BlocoOrcamentoMoeda = {
  orcado_entradas_cents: 0,
  realizado_entradas_cents: 0,
  pago_entradas_cents: 0,
  orcado_saidas_cents: 0,
  realizado_saidas_cents: 0,
  pago_saidas_cents: 0,
  sem_plano_qtd: 0,
  sem_plano_cents: 0,
  linhas: [],
};

type Meta = { account_plan_id: string; period_month: string; budget_cents: number };
type Copia = { from_month: string; to_month: string };

function mesExibido(mes: string): string {
  return `${mes.slice(5, 7)}/${mes.slice(0, 4)}`;
}

function mesAnterior(competenciaYm: string): string {
  const [anoStr, mesStr] = competenciaYm.split("-");
  const ano = Number(anoStr);
  const mes = Number(mesStr);
  if (mes === 1) return `${ano - 1}-12`;
  return `${ano}-${String(mes - 1).padStart(2, "0")}`;
}

export function AbaOrcamento({
  orgId,
  moedaDaOrg,
  podeGerirOrcamento,
}: {
  orgId?: string;
  moedaDaOrg: string;
  podeGerirOrcamento: boolean;
}) {
  const t = useT();
  const apiClient = apiDoFaturamento(orgId);
  const idioma = useTagDeIdioma();
  const percentual = new Intl.NumberFormat(idioma, { maximumFractionDigits: 2 });
  const qc = useQueryClient();
  const [mes, setMes] = useState(() => diaDeHojeLocal().slice(0, 7));
  const [edicao, setEdicao] = useState<{
    plano: string;
    mes: string;
    moeda: string;
    valor: string;
  } | null>(null);
  const [confirmacao, setConfirmacao] = useState<Copia | null>(null);
  const [aviso, setAviso] = useState<{ texto: string; erro: boolean } | null>(null);
  const emEnvio = useRef(false);
  const competencia = normalizarMesOrcamento(mes);
  const consulta = useQuery({
    queryKey: ["relatorio", "orcamento", orgId, mes],
    enabled: Boolean(competencia),
    queryFn: async () =>
      (
        await apiClient.get<{ data: RespostaOrcamento }>(
          `/api/v1/reports/financeiro/orcamento?mes=${mes}`,
        )
      ).data,
  });
  const mesConferido = Boolean(
    competencia &&
      consulta.isSuccess &&
      typeof consulta.data?.mes === "string" &&
      normalizarMesOrcamento(consulta.data.mes) === competencia,
  );

  const finalizar = () => {
    emEnvio.current = false;
    void qc.invalidateQueries({ queryKey: ["relatorio", "orcamento"] });
  };

  const salvarMeta = useMutation({
    retry: false,
    mutationFn: async ({ moeda, ...corpo }: Meta & { moeda: string }) => {
      const { data } = await apiClient.post<{ data: Meta & { id: string; currency: string } }>(
        "/api/v1/financeiro/orcamentos",
        corpo,
        { retryOn503: false, headers: { "X-Orcamento-Moeda-Esperada": moeda } },
      );
      if (
        typeof data?.id !== "string" ||
        !data.id.trim() ||
        data.account_plan_id !== corpo.account_plan_id ||
        data.period_month !== normalizarMesOrcamento(corpo.period_month) ||
        data.currency !== moeda ||
        data.budget_cents !== corpo.budget_cents
      ) {
        throw new Error("Recibo de meta divergente");
      }
    },
    onSuccess: () => {
      setEdicao(null);
      setAviso({ texto: t("Meta salva."), erro: false });
    },
    onError: (erro) => {
      setAviso({ texto: t("Não foi possível confirmar a meta. Confira o orçamento antes de repetir."), erro: true });
      showApiError(erro);
    },
    onSettled: finalizar,
  });

  const copiarMesPassado = useMutation({
    retry: false,
    mutationFn: async (pedido: Copia) => {
      const { data } = await apiClient.put<{
        data: Copia & { total_origem: number; copiados: number };
      }>("/api/v1/financeiro/orcamentos", pedido, { retryOn503: false });
      if (
        data?.from_month !== normalizarMesOrcamento(pedido.from_month) ||
        data.to_month !== normalizarMesOrcamento(pedido.to_month) ||
        !Number.isSafeInteger(data.total_origem) ||
        !Number.isSafeInteger(data.copiados) ||
        data.total_origem > 1_000 ||
        data.copiados < 0 ||
        data.copiados > data.total_origem
      ) {
        throw new Error("Recibo de cópia divergente");
      }
      return data;
    },
    onSuccess: ({ copiados, total_origem }) => {
      setAviso({
        texto: total_origem === 0
          ? t("O mês anterior não tem metas para copiar.")
          : `${t("Metas copiadas")} ${copiados} · ${t("Metas já existentes")} ${total_origem - copiados}`,
        erro: false,
      });
    },
    onError: (erro) => {
      setAviso({ texto: t("Não foi possível confirmar a cópia. Confira o mês de destino antes de repetir."), erro: true });
      showApiError(erro);
    },
    onSettled: () => {
      setConfirmacao(null);
      finalizar();
    },
  });
  const gravando = salvarMeta.isPending || copiarMesPassado.isPending;
  const podeCopiar = podeGerirOrcamento && mesConferido && !edicao && !gravando &&
    Boolean(normalizarMesOrcamento(mesAnterior(mes)));

  const blocos = blocosPorMoedaGenerico(consulta.data?.por_moeda, BLOCO_VAZIO, moedaDaOrg);

  return (
    <div className="flex flex-col gap-5" data-testid="aba-orcamento">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 shadow-xs">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-medium text-text-muted">
            <span>{t("Competência")}</span>
            <input
              type="month"
              value={mes}
              data-testid="orcamento-mes"
              disabled={gravando || Boolean(confirmacao)}
              onChange={(e) => {
                if (emEnvio.current || confirmacao) return;
                setEdicao(null);
                setAviso(null);
                setMes(e.target.value);
              }}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-1.5 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
            />
          </label>
          <p className="text-xs text-text-muted">
            {t("Compare metas de entrada e tetos de despesa com o realizado (pago + pendente).")}
          </p>
        </div>

        {podeGerirOrcamento ? (
          <Button
            variant="outline"
            size="sm"
            disabled={!podeCopiar}
            onClick={() => {
              if (emEnvio.current || !podeCopiar) return;
              setAviso(null);
              setConfirmacao({ from_month: mesAnterior(mes), to_month: mes });
            }}
          >
            {t("Copiar metas do mês anterior")}
          </Button>
        ) : null}
      </div>

      {confirmacao && podeGerirOrcamento ? (
        <AlertDialog
          open
          onOpenChange={(aberto) => {
            if (!aberto && !emEnvio.current) setConfirmacao(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Confirmar cópia de metas")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("Origem")} {mesExibido(confirmacao.from_month)} · {t("Destino")}{" "}
                {mesExibido(confirmacao.to_month)}.{" "}
                {t("Copiar apenas as metas ausentes, mantendo cada moeda e as metas já existentes.")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={gravando}>{t("Cancelar")}</AlertDialogCancel>
              <Button
                type="button"
                disabled={!podeCopiar || confirmacao.to_month !== mes}
                onClick={() => {
                  if (emEnvio.current || !podeCopiar || confirmacao.to_month !== mes) return;
                  emEnvio.current = true;
                  copiarMesPassado.mutate(confirmacao);
                }}
              >
                {gravando ? t("Aguarde…") : t("Confirmar cópia")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {aviso ? (
        <p role={aviso.erro ? "alert" : "status"} className="text-sm text-text">
          {aviso.texto}
        </p>
      ) : null}
      {consulta.isSuccess && competencia && !mesConferido ? (
        <p role="alert" className="text-sm text-text">
          {t("A competência recebida é diferente da selecionada. Atualize antes de editar.")}
        </p>
      ) : null}
      {!competencia ? (
        <p role="alert" className="text-sm text-text">{t("Selecione uma competência válida.")}</p>
      ) : consulta.isLoading ? (
        <p className="text-sm text-text-muted">{t("Carregando orçamento do mês…")}</p>
      ) : consulta.isError ? (
        <p className="rounded-lg border border-[color:var(--color-error)]/30 bg-[color:var(--color-error-bg)] px-4 py-3 text-sm text-[color:var(--color-error-fg)]">
          {t("Não foi possível carregar o orçamento.")}
        </p>
      ) : (
        blocos.map(([moeda, bloco]) => {
          const podeEditar = podeGerirOrcamento && mesConferido && moeda === moedaDaOrg;
          const resultadoRealizado =
            bloco.realizado_entradas_cents - bloco.realizado_saidas_cents;
          const resultadoOrcado = bloco.orcado_entradas_cents - bloco.orcado_saidas_cents;
          const saidaEstourou =
            bloco.orcado_saidas_cents > 0 &&
            bloco.realizado_saidas_cents > bloco.orcado_saidas_cents;

          const dadosGrafico =
            bloco.linhas.length > 0
              ? [...bloco.linhas]
                  .sort(
                    (a, b) =>
                      Math.max(b.budget_cents, b.realized_cents) -
                      Math.max(a.budget_cents, a.realized_cents),
                  )
                  .slice(0, 8)
                  .map((l) => ({
                    nome: l.name.length > 22 ? `${l.name.slice(0, 20)}…` : l.name,
                    orcado: l.budget_cents,
                    realizado: l.realized_cents,
                  }))
              : [
                  {
                    nome: t("Entradas"),
                    orcado: bloco.orcado_entradas_cents,
                    realizado: bloco.realizado_entradas_cents,
                  },
                  {
                    nome: t("Saídas"),
                    orcado: bloco.orcado_saidas_cents,
                    realizado: bloco.realizado_saidas_cents,
                  },
                ];

          return (
            <section key={moeda} className="flex flex-col gap-4">
              {blocos.length > 1 ? (
                <div className="border-b border-border/70 pb-1.5">
                  <h3 className="text-base font-semibold tracking-tight text-text">{moeda}</h3>
                </div>
              ) : null}
              {podeGerirOrcamento && moeda !== moedaDaOrg ? (
                <p className="text-xs text-text-muted">
                  {t("Somente leitura. As metas podem ser editadas na moeda da organização.")} {moedaDaOrg}
                </p>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-3">
                <KpiMetricCard
                  label={t("Entradas: Orçado × Realizado")}
                  value={formatCents(bloco.realizado_entradas_cents, moeda)}
                  hint={`${t("Meta:")} ${formatCents(bloco.orcado_entradas_cents, moeda)}`}
                  tone="success"
                />
                <KpiMetricCard
                  label={t("Saídas: Teto × Realizado")}
                  value={formatCents(bloco.realizado_saidas_cents, moeda)}
                  hint={`${t("Teto:")} ${formatCents(bloco.orcado_saidas_cents, moeda)}`}
                  tone={saidaEstourou ? "error" : "default"}
                />
                <KpiMetricCard
                  label={t("Resultado Previsto × Realizado")}
                  value={formatCents(resultadoRealizado, moeda)}
                  hint={`${t("Planejado:")} ${formatCents(resultadoOrcado, moeda)}`}
                  tone={resultadoRealizado < 0 ? "error" : "accent"}
                  prominent
                />
              </div>

              <ChartCard
                title={t("Orçado × Realizado")}
                description={
                  bloco.linhas.length > 0
                    ? t("Principais planos de contas no mês")
                    : t("Resumo consolidado de entradas e saídas")
                }
                footer={
                  <div className="flex flex-wrap items-center gap-4">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: CHART_COLORS.borderStrong }}
                      />
                      {t("Orçado")}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        aria-hidden
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: CHART_COLORS.accent }}
                      />
                      {t("Realizado")}
                    </span>
                  </div>
                }
              >
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={dadosGrafico}
                      margin={{ top: 8, right: 12, bottom: 0, left: 4 }}
                    >
                      <CartesianGrid {...CHART_GRID_PROPS} />
                      <XAxis
                        dataKey="nome"
                        tick={CHART_AXIS_TICK}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        tick={CHART_AXIS_TICK}
                        tickLine={false}
                        axisLine={false}
                        width={78}
                        tickFormatter={(v: number) => formatCents(v, moeda)}
                      />
                      <Tooltip
                        cursor={CHART_CURSOR_BAR}
                        content={<ChartTooltip valueFormatter={(v) => formatCents(v, moeda)} />}
                      />
                      <Bar
                        dataKey="orcado"
                        name={t("Orçado")}
                        fill={CHART_COLORS.borderStrong}
                        radius={[5, 5, 0, 0]}
                        maxBarSize={28}
                      />
                      <Bar
                        dataKey="realizado"
                        name={t("Realizado")}
                        fill={CHART_COLORS.accent}
                        radius={[5, 5, 0, 0]}
                        maxBarSize={28}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </ChartCard>

              {bloco.linhas.length === 0 ? (
                <p className="rounded-lg border border-border bg-surface p-5 text-center text-sm text-text-muted shadow-xs">
                  {t(
                    "Cadastre planos de contas em Configurações › Financeiro para definir metas mensais.",
                  )}
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border bg-surface shadow-xs">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-surface-elevated/80 text-left text-xs font-medium text-text-muted">
                        <th className="px-4 py-3">{t("Plano de contas")}</th>
                        <th className="px-4 py-3 text-right">{t("Orçado")}</th>
                        <th className="px-4 py-3 text-right">{t("Realizado")}</th>
                        <th className="px-4 py-3 text-right">{t("Execução")}</th>
                      {podeEditar ? (
                          <th className="px-4 py-3 text-right">{t("Meta")}</th>
                        ) : null}
                      </tr>
                    </thead>
                    <tbody>
                      {bloco.linhas.map((linha) => {
                        const exec = statusExecucaoOrcamento(
                          linha.direction,
                          linha.budget_cents,
                          linha.realized_cents,
                        );
                        const rascunho = edicao?.plano === linha.account_plan_id &&
                          edicao.mes === mes && edicao.moeda === moeda ? edicao : null;
                        const centsDigitados = rascunho ? parseReaisToCents(rascunho.valor, moeda) : null;
                        const corBarra =
                          exec.faixa === "estouro"
                            ? CHART_COLORS.error
                            : exec.faixa === "atencao" || exec.faixa === "abaixo_da_meta"
                              ? CHART_COLORS.warning
                              : CHART_COLORS.success;
                        const corPercentual =
                          exec.faixa === "estouro"
                            ? "text-[color:var(--color-error-fg)]"
                            : exec.faixa === "atencao" || exec.faixa === "abaixo_da_meta"
                              ? "text-[color:var(--color-warning-fg)]"
                              : "text-[color:var(--color-success-fg)]";

                        return (
                          <tr
                            key={linha.account_plan_id}
                            className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
                          >
                            <td className="px-4 py-3">
                              <div className="font-medium text-text">
                                {linha.code ? `${linha.code} · ` : ""}
                                {linha.name}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-text-muted">
                                <span
                                  className={`font-medium ${
                                    linha.direction === "in"
                                      ? "text-[color:var(--color-success-fg)]"
                                      : "text-text-muted"
                                  }`}
                                >
                                  {linha.direction === "in" ? t("Entrada") : t("Saída")}
                                </span>
                                <span aria-hidden>·</span>
                                <span>{traduzirGrupoDre(linha.dre_group, t)}</span>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right text-text-muted tabular-nums">
                              {formatCents(linha.budget_cents, moeda)}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums">
                              <div className="font-medium text-text">
                                {formatCents(linha.realized_cents, moeda)}
                              </div>
                              {linha.pending_cents > 0 ? (
                                <div className="text-xs text-text-muted">
                                  {formatCents(linha.pending_cents, moeda)} {t("pendente")}
                                </div>
                              ) : null}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <div className="flex flex-col items-end gap-1.5">
                                <span className={`text-xs font-semibold tabular-nums ${corPercentual}`}>
                                  {exec.percentual === 100 && linha.budget_cents > 0 && linha.realized_cents !== linha.budget_cents
                                    ? linha.realized_cents > linha.budget_cents ? ">" : "<"
                                    : null}
                                  {percentual.format(exec.percentual)}%
                                </span>
                                <div className="h-2 w-28 overflow-hidden rounded-full bg-surface-elevated">
                                  <div
                                    className="h-full rounded-full transition-[width] duration-300"
                                    style={{
                                      width: `${Math.min(exec.percentual, 100)}%`,
                                      backgroundColor: corBarra,
                                    }}
                                  />
                                </div>
                              </div>
                            </td>
                            {podeEditar ? (
                              <td className="px-4 py-3 text-right">
                                {rascunho ? (
                                  <div className="inline-flex items-center gap-1.5">
                                    <input
                                      aria-label={t("Valor da meta")}
                                      value={rascunho.valor}
                                      disabled={gravando}
                                      inputMode="decimal"
                                      placeholder="0,00"
                                      onChange={(e) => setEdicao({ ...rascunho, valor: e.target.value })}
                                      className="w-24 rounded-md border border-border bg-surface px-2 py-1 text-right text-xs tabular-nums focus-visible:border-accent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                                    />
                                    <Button
                                      size="sm"
                                      disabled={centsDigitados === null || gravando}
                                      onClick={() => {
                                        if (centsDigitados === null || emEnvio.current || !podeEditar) return;
                                        emEnvio.current = true;
                                        setAviso(null);
                                        salvarMeta.mutate({
                                          moeda: rascunho.moeda,
                                          account_plan_id: rascunho.plano,
                                          period_month: rascunho.mes,
                                          budget_cents: centsDigitados,
                                        });
                                      }}
                                    >
                                      {t("Salvar")}
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      disabled={gravando}
                                      onClick={() => {
                                        setEdicao(null);
                                        setAviso(null);
                                      }}
                                    >
                                      {t("Cancelar")}
                                    </Button>
                                  </div>
                                ) : (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={gravando || Boolean(edicao) || Boolean(confirmacao)}
                                    onClick={() => {
                                      if (emEnvio.current) return;
                                      setAviso(null);
                                      setEdicao({
                                        plano: linha.account_plan_id,
                                        mes,
                                        moeda,
                                        valor: (linha.budget_cents / 100).toFixed(2).replace(".", ","),
                                      });
                                    }}
                                  >
                                    {t("Definir meta")}
                                  </Button>
                                )}
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })
      )}
    </div>
  );
}

