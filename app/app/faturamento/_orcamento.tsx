"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { apiClient } from "@/lib/api/client";
import {
  blocosPorMoedaGenerico,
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

function mesAnterior(competenciaYm: string): string {
  const [anoStr, mesStr] = competenciaYm.split("-");
  const ano = Number(anoStr);
  const mes = Number(mesStr);
  if (mes === 1) return `${ano - 1}-12`;
  return `${ano}-${String(mes - 1).padStart(2, "0")}`;
}

export function AbaOrcamento({
  moedaDaOrg,
  podeGerirOrcamento,
}: {
  moedaDaOrg: string;
  podeGerirOrcamento: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [mes, setMes] = useState(() => diaDeHojeLocal().slice(0, 7));
  const [editandoPlanoId, setEditandoPlanoId] = useState<string | null>(null);
  const [valorDigitado, setValorDigitado] = useState("");

  const consulta = useQuery({
    queryKey: ["relatorio", "orcamento", mes],
    queryFn: async () =>
      (
        await apiClient.get<{ data: RespostaOrcamento }>(
          `/api/v1/reports/financeiro/orcamento?mes=${mes}`,
        )
      ).data,
  });

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["relatorio", "orcamento"] });
  };

  const salvarMeta = useMutation({
    mutationFn: (corpo: { account_plan_id: string; period_month: string; budget_cents: number }) =>
      apiClient.post("/api/v1/financeiro/orcamentos", corpo),
    onSuccess: () => {
      setEditandoPlanoId(null);
      setValorDigitado("");
      recarregar();
    },
    onError: showApiError,
  });

  const copiarMesPassado = useMutation({
    mutationFn: () =>
      apiClient.put("/api/v1/financeiro/orcamentos", {
        from_month: mesAnterior(mes),
        to_month: mes,
      }),
    onSuccess: recarregar,
    onError: showApiError,
  });

  const blocos = blocosPorMoedaGenerico(consulta.data?.por_moeda, BLOCO_VAZIO, moedaDaOrg);

  return (
    <div className="flex flex-col gap-4" data-testid="aba-orcamento">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-border bg-surface-elevated p-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            {t("Competência")}
            <input
              type="month"
              value={mes}
              data-testid="orcamento-mes"
              onChange={(e) => setMes(e.target.value)}
              className="rounded-md border border-border bg-surface p-2 text-sm text-text max-md:min-h-11"
            />
          </label>
          <p className="pb-2 text-xs text-text-muted">
            {t("Compare metas de entrada e tetos de despesa com o realizado (pago + pendente).")}
          </p>
        </div>

        {podeGerirOrcamento ? (
          <Button
            variant="outline"
            size="sm"
            disabled={copiarMesPassado.isPending}
            onClick={() => copiarMesPassado.mutate()}
          >
            {t("Copiar metas do mês anterior")}
          </Button>
        ) : null}
      </div>

      {consulta.isLoading ? (
        <p className="text-sm text-text-muted">{t("Carregando orçamento do mês…")}</p>
      ) : consulta.isError ? (
        <p className="text-sm text-danger">{t("Não foi possível carregar o orçamento.")}</p>
      ) : (
        blocos.map(([moeda, bloco]) => (
          <section key={moeda} className="flex flex-col gap-4">
            {blocos.length > 1 ? <h3 className="text-base font-semibold">{moeda}</h3> : null}

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-md border border-border bg-surface-elevated p-3">
                <p className="text-xs text-text-muted">{t("Entradas: Orçado × Realizado")}</p>
                <p className="text-lg font-semibold tabular-nums">
                  {formatCents(bloco.realizado_entradas_cents, moeda)}
                </p>
                <p className="text-xs text-text-muted tabular-nums">
                  {t("Meta:")} {formatCents(bloco.orcado_entradas_cents, moeda)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-surface-elevated p-3">
                <p className="text-xs text-text-muted">{t("Saídas: Teto × Realizado")}</p>
                <p className="text-lg font-semibold tabular-nums">
                  {formatCents(bloco.realizado_saidas_cents, moeda)}
                </p>
                <p className="text-xs text-text-muted tabular-nums">
                  {t("Teto:")} {formatCents(bloco.orcado_saidas_cents, moeda)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-surface-elevated p-3">
                <p className="text-xs text-text-muted">{t("Resultado Previsto × Realizado")}</p>
                <p className="text-lg font-semibold tabular-nums">
                  {formatCents(
                    bloco.realizado_entradas_cents - bloco.realizado_saidas_cents,
                    moeda,
                  )}
                </p>
                <p className="text-xs text-text-muted tabular-nums">
                  {t("Planejado:")}{" "}
                  {formatCents(bloco.orcado_entradas_cents - bloco.orcado_saidas_cents, moeda)}
                </p>
              </div>
            </div>

            {bloco.linhas.length === 0 ? (
              <p className="rounded-md border border-border p-4 text-sm text-text-muted">
                {t("Cadastre planos de contas em Configurações › Financeiro para definir metas mensais.")}
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-surface-elevated text-left text-xs text-text-muted">
                      <th className="p-2.5">{t("Plano de contas")}</th>
                      <th className="p-2.5 text-right">{t("Orçado")}</th>
                      <th className="p-2.5 text-right">{t("Realizado")}</th>
                      <th className="p-2.5 text-right">{t("Execução")}</th>
                      {podeGerirOrcamento ? <th className="p-2.5 text-right">{t("Meta")}</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {bloco.linhas.map((linha) => {
                      const exec = statusExecucaoOrcamento(
                        linha.direction,
                        linha.budget_cents,
                        linha.realized_cents,
                      );
                      const emEdicao = editandoPlanoId === linha.account_plan_id;
                      const centsDigitados = parseReaisToCents(valorDigitado, moeda);
                      const corBarra =
                        exec.faixa === "estouro"
                          ? "bg-red-500"
                          : exec.faixa === "atencao" || exec.faixa === "abaixo_da_meta"
                            ? "bg-amber-500"
                            : "bg-emerald-500";

                      return (
                        <tr key={linha.account_plan_id} className="border-b border-border/60">
                          <td className="p-2.5">
                            <div className="font-medium">
                              {linha.code ? `${linha.code} · ` : ""}
                              {linha.name}
                            </div>
                            <div className="text-xs text-text-muted">
                              {linha.direction === "in" ? t("Entrada") : t("Saída")} ·{" "}
                              {traduzirGrupoDre(linha.dre_group, t)}
                            </div>
                          </td>
                          <td className="p-2.5 text-right tabular-nums">
                            {formatCents(linha.budget_cents, moeda)}
                          </td>
                          <td className="p-2.5 text-right tabular-nums">
                            <div>{formatCents(linha.realized_cents, moeda)}</div>
                            {linha.pending_cents > 0 ? (
                              <div className="text-xs text-text-muted">
                                {formatCents(linha.pending_cents, moeda)} {t("pendente")}
                              </div>
                            ) : null}
                          </td>
                          <td className="p-2.5 text-right">
                            <div className="flex flex-col items-end gap-1">
                              <span className="text-xs font-medium tabular-nums">
                                {exec.percentual}%
                              </span>
                              <div className="h-1.5 w-24 overflow-hidden rounded-full bg-border">
                                <div
                                  className={`h-full ${corBarra}`}
                                  style={{ width: `${Math.min(exec.percentual, 100)}%` }}
                                />
                              </div>
                            </div>
                          </td>
                          {podeGerirOrcamento ? (
                            <td className="p-2.5 text-right">
                              {emEdicao ? (
                                <div className="inline-flex items-center gap-1">
                                  <input
                                    aria-label={t("Valor da meta")}
                                    value={valorDigitado}
                                    inputMode="decimal"
                                    placeholder="0,00"
                                    onChange={(e) => setValorDigitado(e.target.value)}
                                    className="w-24 rounded-md border border-border bg-surface p-1 text-right text-xs tabular-nums"
                                  />
                                  <Button
                                    size="sm"
                                    disabled={centsDigitados === null || salvarMeta.isPending}
                                    onClick={() => {
                                      if (centsDigitados === null) return;
                                      salvarMeta.mutate({
                                        account_plan_id: linha.account_plan_id,
                                        period_month: mes,
                                        budget_cents: centsDigitados,
                                      });
                                    }}
                                  >
                                    {t("Salvar")}
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setEditandoPlanoId(null)}
                                  >
                                    {t("Cancelar")}
                                  </Button>
                                </div>
                              ) : (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    setEditandoPlanoId(linha.account_plan_id);
                                    setValorDigitado(
                                      (linha.budget_cents / 100).toFixed(2).replace(".", ","),
                                    );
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
        ))
      )}
    </div>
  );
}

