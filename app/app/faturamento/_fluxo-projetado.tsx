"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { blocosPorMoedaGenerico } from "@/lib/financeiro/gerencial";
import { formatCents } from "@/lib/money";

type ContaSaldo = {
  id: string;
  name: string;
  kind: string;
  saldo_atual_cents: number;
};

type EventoPrevisto = {
  vencimento: string;
  titulo: string;
  direction: "in" | "out";
  amount_cents: number;
  origem: "pending_entry" | "recurring_forecast" | string;
};

type PontoDiario = {
  dia: string;
  entradas_cents: number;
  saidas_cents: number;
  saldo_projetado_cents: number;
};

type BlocoFluxoMoeda = {
  saldo_atual_cents: number;
  entradas_previstas_cents: number;
  saidas_previstas_cents: number;
  saldo_final_projetado_cents: number;
  menor_saldo_projetado_cents: number;
  data_menor_saldo: string | null;
  vencidas_receber_cents: number;
  vencidas_pagar_cents: number;
  vencidas_qtd: number;
  contas: ContaSaldo[];
  proximos_eventos: EventoPrevisto[];
  serie_diaria: PontoDiario[];
};

type RespostaFluxoProjetado = {
  hoje: string;
  ate: string;
  dias: 30 | 60 | 90;
  por_moeda: Record<string, BlocoFluxoMoeda>;
};

const FLUXO_VAZIO: BlocoFluxoMoeda = {
  saldo_atual_cents: 0,
  entradas_previstas_cents: 0,
  saidas_previstas_cents: 0,
  saldo_final_projetado_cents: 0,
  menor_saldo_projetado_cents: 0,
  data_menor_saldo: null,
  vencidas_receber_cents: 0,
  vencidas_pagar_cents: 0,
  vencidas_qtd: 0,
  contas: [],
  proximos_eventos: [],
  serie_diaria: [],
};

export function AbaFluxoProjetado({ moedaDaOrg }: { moedaDaOrg: string }) {
  const t = useT();
  const [dias, setDias] = useState<30 | 60 | 90>(30);

  const consulta = useQuery({
    queryKey: ["relatorio", "fluxo-projetado", dias],
    queryFn: async () =>
      (
        await apiClient.get<{ data: RespostaFluxoProjetado }>(
          `/api/v1/reports/financeiro/fluxo-projetado?dias=${dias}`,
        )
      ).data,
  });

  const blocos = blocosPorMoedaGenerico(consulta.data?.por_moeda, FLUXO_VAZIO, moedaDaOrg);

  return (
    <div className="flex flex-col gap-4" data-testid="aba-fluxo-projetado">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-elevated p-3">
        <div>
          <h2 className="text-sm font-semibold">{t("Fluxo de Caixa Projetado")}</h2>
          <p className="text-xs text-text-muted">
            {t("Combina saldo real das contas, lançamentos pendentes e recorrências futuras sem dupla contagem.")}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-border bg-surface p-1">
          {([30, 60, 90] as const).map((horizonte) => (
            <button
              key={horizonte}
              type="button"
              onClick={() => setDias(horizonte)}
              data-testid={`fluxo-dias-${horizonte}`}
              className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-colors ${
                dias === horizonte
                  ? "bg-accent text-white"
                  : "text-text-muted hover:text-text"
              }`}
            >
              {horizonte === 30
                ? t("30 dias")
                : horizonte === 60
                  ? t("60 dias")
                  : t("90 dias")}
            </button>
          ))}
        </div>
      </div>

      {consulta.isLoading ? (
        <p className="text-sm text-text-muted">{t("Calculando projeção diária de caixa…")}</p>
      ) : consulta.isError ? (
        <p className="text-sm text-danger">{t("Não foi possível carregar o fluxo projetado.")}</p>
      ) : (
        blocos.map(([moeda, fluxo]) => (
          <section key={moeda} className="flex flex-col gap-4">
            {blocos.length > 1 ? <h3 className="text-base font-semibold">{moeda}</h3> : null}

            {fluxo.vencidas_qtd > 0 ? (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                <strong>{fluxo.vencidas_qtd}</strong>{" "}
                {t("compromisso(s) pendente(s) com vencimento anterior a hoje:")}{" "}
                {t("a pagar")} {formatCents(fluxo.vencidas_pagar_cents, moeda)} ·{" "}
                {t("a receber")} {formatCents(fluxo.vencidas_receber_cents, moeda)}.
              </div>
            ) : null}

            {fluxo.menor_saldo_projetado_cents < 0 ? (
              <div className="rounded-md border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
                {t("Atenção de tesouraria: projeção indica vale negativo em")}{" "}
                <strong>{fluxo.data_menor_saldo ?? "—"}</strong> (
                {formatCents(fluxo.menor_saldo_projetado_cents, moeda)}).
              </div>
            ) : null}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-md border border-border bg-surface-elevated p-3">
                <p className="text-xs text-text-muted">{t("Saldo Atual")}</p>
                <p className="text-lg font-semibold tabular-nums">
                  {formatCents(fluxo.saldo_atual_cents, moeda)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-surface-elevated p-3">
                <p className="text-xs text-text-muted">{t("Entradas Previstas")}</p>
                <p className="text-lg font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                  +{formatCents(fluxo.entradas_previstas_cents, moeda)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-surface-elevated p-3">
                <p className="text-xs text-text-muted">{t("Saídas Previstas")}</p>
                <p className="text-lg font-semibold tabular-nums">
                  -{formatCents(fluxo.saidas_previstas_cents, moeda)}
                </p>
              </div>
              <div className="rounded-md border border-border bg-surface-elevated p-3">
                <p className="text-xs text-text-muted">{t("Saldo Projetado Final")}</p>
                <p
                  className={`text-xl font-semibold tabular-nums ${
                    fluxo.saldo_final_projetado_cents < 0 ? "text-danger" : ""
                  }`}
                >
                  {formatCents(fluxo.saldo_final_projetado_cents, moeda)}
                </p>
              </div>
            </div>

            {fluxo.serie_diaria.length > 1 ? (
              <CurvaDeSaldo serie={fluxo.serie_diaria} moeda={moeda} />
            ) : null}

            <div className="grid gap-4 lg:grid-cols-2">
              <section className="rounded-md border border-border p-3">
                <h3 className="mb-2 text-sm font-semibold">{t("Saldo atual por conta")}</h3>
                {fluxo.contas.length === 0 ? (
                  <p className="text-sm text-text-muted">{t("Nenhuma conta ativa cadastrada.")}</p>
                ) : (
                  <ul className="space-y-1.5 text-sm">
                    {fluxo.contas.map((c) => (
                      <li
                        key={c.id}
                        className="flex items-center justify-between border-b border-border/50 py-1"
                      >
                        <span>{c.name}</span>
                        <span className="font-medium tabular-nums">
                          {formatCents(c.saldo_atual_cents, moeda)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="rounded-md border border-border p-3">
                <h3 className="mb-2 text-sm font-semibold">{t("Próximos compromissos e recorrências")}</h3>
                {fluxo.proximos_eventos.length === 0 ? (
                  <p className="text-sm text-text-muted">
                    {t("Nenhum vencimento ou recorrência prevista neste horizonte.")}
                  </p>
                ) : (
                  <ul className="max-h-72 space-y-1.5 overflow-y-auto text-sm">
                    {fluxo.proximos_eventos.map((ev, idx) => (
                      <li
                        key={`${ev.vencimento}-${ev.titulo}-${idx}`}
                        className="flex items-center justify-between gap-2 border-b border-border/50 py-1"
                      >
                        <div className="min-w-0">
                          <span className="mr-2 font-mono text-xs text-text-muted">
                            {ev.vencimento}
                          </span>
                          <span className="truncate">{ev.titulo}</span>
                          {ev.origem === "recurring_forecast" ? (
                            <span className="ml-2 rounded-sm bg-surface-elevated px-1.5 py-0.5 text-[11px] text-text-muted">
                              {t("recorrência")}
                            </span>
                          ) : null}
                        </div>
                        <span
                          className={`shrink-0 tabular-nums ${
                            ev.direction === "in"
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-text"
                          }`}
                        >
                          {ev.direction === "in" ? "+" : "-"}
                          {formatCents(ev.amount_cents, moeda)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function CurvaDeSaldo({ serie, moeda }: { serie: PontoDiario[]; moeda: string }) {
  const t = useT();
  const valores = serie.map((p) => p.saldo_projetado_cents);
  const min = Math.min(...valores, 0);
  const max = Math.max(...valores, 1);
  const amplitude = Math.max(max - min, 1);

  const largura = 720;
  const altura = 140;
  const pontosSvg = serie
    .map((p, idx) => {
      const x = (idx / Math.max(serie.length - 1, 1)) * largura;
      const y = altura - ((p.saldo_projetado_cents - min) / amplitude) * (altura - 20) - 10;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const yZero = altura - ((0 - min) / amplitude) * (altura - 20) - 10;
  const primeiro = serie[0];
  const ultimo = serie[serie.length - 1];

  return (
    <div className="rounded-md border border-border p-3">
      <div className="mb-2 flex items-center justify-between text-xs text-text-muted">
        <span>{t("Trajetória diária do saldo projetado")}</span>
        <span className="tabular-nums">
          {primeiro?.dia} ({formatCents(primeiro?.saldo_projetado_cents ?? 0, moeda)}) →{" "}
          {ultimo?.dia} ({formatCents(ultimo?.saldo_projetado_cents ?? 0, moeda)})
        </span>
      </div>
      <svg
        viewBox={`0 0 ${largura} ${altura}`}
        className="h-36 w-full overflow-visible"
        role="img"
        aria-label={t("Trajetória diária do saldo projetado")}
      >
        <line
          x1={0}
          y1={yZero}
          x2={largura}
          y2={yZero}
          stroke="currentColor"
          strokeOpacity={0.2}
          strokeDasharray="4 4"
        />
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          className="text-accent"
          points={pontosSvg}
        />
      </svg>
    </div>
  );
}

