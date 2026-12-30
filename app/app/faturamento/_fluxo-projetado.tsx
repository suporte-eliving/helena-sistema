"use client";

import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  ReferenceLine,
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
  ChartCard,
  ChartTooltip,
  KpiMetricCard,
} from "@/components/charts";
import { useT } from "@/hooks/i18n/useT";
import { apiDoFaturamento } from "./_api";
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

function formatarDiaCurto(diaIso: string): string {
  const partes = diaIso.split("-");
  if (partes.length === 3) {
    return `${partes[2]}/${partes[1]}`;
  }
  return diaIso;
}

function formatarDataLegivel(diaIso: string): string {
  const partes = diaIso.split("-");
  if (partes.length === 3) {
    return `${partes[2]}/${partes[1]}/${partes[0]}`;
  }
  return diaIso;
}

export function AbaFluxoProjetado({ moedaDaOrg, orgId }: { moedaDaOrg: string; orgId?: string }) {
  const apiClient = apiDoFaturamento(orgId);
  const t = useT();
  const [dias, setDias] = useState<30 | 60 | 90>(30);

  const consulta = useQuery({
    queryKey: ["relatorio", "fluxo-projetado", orgId, dias],
    queryFn: async () =>
      (
        await apiClient.get<{ data: RespostaFluxoProjetado }>(
          `/api/v1/reports/financeiro/fluxo-projetado?dias=${dias}`,
        )
      ).data,
  });

  const blocos = blocosPorMoedaGenerico(consulta.data?.por_moeda, FLUXO_VAZIO, moedaDaOrg);

  return (
    <div className="flex flex-col gap-5" data-testid="aba-fluxo-projetado">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 shadow-xs">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold tracking-tight text-text">
            {t("Fluxo de Caixa Projetado")}
          </h2>
          <p className="text-xs text-text-muted">
            {t(
              "Combina saldo real das contas, lançamentos pendentes e recorrências futuras sem dupla contagem.",
            )}
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-md border border-border bg-surface-elevated p-1">
          {([30, 60, 90] as const).map((horizonte) => (
            <button
              key={horizonte}
              type="button"
              onClick={() => setDias(horizonte)}
              data-testid={`fluxo-dias-${horizonte}`}
              aria-pressed={dias === horizonte}
              className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                dias === horizonte
                  ? "bg-accent text-accent-foreground shadow-xs"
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
        <p className="rounded-lg border border-[color:var(--color-error)]/30 bg-[color:var(--color-error-bg)] px-4 py-3 text-sm text-[color:var(--color-error-fg)]">
          {t("Não foi possível carregar o fluxo projetado.")}
        </p>
      ) : (
        blocos.map(([moeda, fluxo]) => {
          const maxConta = Math.max(
            ...fluxo.contas.map((c) => Math.abs(c.saldo_atual_cents)),
            1,
          );
          return (
            <section key={moeda} className="flex flex-col gap-4">
              {blocos.length > 1 ? (
                <div className="border-b border-border/70 pb-1.5">
                  <h3 className="text-base font-semibold tracking-tight text-text">{moeda}</h3>
                </div>
              ) : null}

              {fluxo.vencidas_qtd > 0 ? (
                <div className="rounded-lg border border-[color:var(--color-warning)]/40 bg-[color:var(--color-warning-bg)] px-4 py-3 text-sm tabular-nums text-[color:var(--color-warning-fg)]">
                  <strong>{fluxo.vencidas_qtd}</strong>{" "}
                  {t("compromisso(s) pendente(s) com vencimento anterior a hoje:")}{" "}
                  {t("a pagar")} {formatCents(fluxo.vencidas_pagar_cents, moeda)} ·{" "}
                  {t("a receber")} {formatCents(fluxo.vencidas_receber_cents, moeda)}.
                </div>
              ) : null}

              {fluxo.menor_saldo_projetado_cents < 0 ? (
                <div className="rounded-lg border border-[color:var(--color-error)]/40 bg-[color:var(--color-error-bg)] px-4 py-3 text-sm tabular-nums text-[color:var(--color-error-fg)]">
                  {t("Atenção de tesouraria: projeção indica vale negativo em")}{" "}
                  <strong>
                    {fluxo.data_menor_saldo ? formatarDataLegivel(fluxo.data_menor_saldo) : "—"}
                  </strong>{" "}
                  ({formatCents(fluxo.menor_saldo_projetado_cents, moeda)}).
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <KpiMetricCard
                  label={t("Saldo Atual")}
                  value={formatCents(fluxo.saldo_atual_cents, moeda)}
                  tone="default"
                />
                <KpiMetricCard
                  label={t("Entradas Previstas")}
                  value={`+${formatCents(fluxo.entradas_previstas_cents, moeda)}`}
                  tone="success"
                />
                <KpiMetricCard
                  label={t("Saídas Previstas")}
                  value={`-${formatCents(fluxo.saidas_previstas_cents, moeda)}`}
                  tone="error"
                />
                <KpiMetricCard
                  label={t("Saldo Projetado Final")}
                  value={formatCents(fluxo.saldo_final_projetado_cents, moeda)}
                  hint={
                    fluxo.data_menor_saldo
                      ? `${t("Menor saldo:")} ${formatCents(
                          fluxo.menor_saldo_projetado_cents,
                          moeda,
                        )}`
                      : undefined
                  }
                  tone={fluxo.saldo_final_projetado_cents < 0 ? "error" : "accent"}
                  prominent
                />
              </div>

              {fluxo.serie_diaria.length > 0 ? (
                <CurvaDeSaldo serie={fluxo.serie_diaria} moeda={moeda} />
              ) : null}

              <div className="grid gap-4 lg:grid-cols-2">
                <section className="rounded-lg border border-border bg-surface p-4 shadow-xs">
                  <div className="mb-3 flex items-baseline justify-between gap-2 border-b border-border/60 pb-2">
                    <h3 className="text-sm font-semibold tracking-tight text-text">
                      {t("Saldo atual por conta")}
                    </h3>
                    {fluxo.contas.length > 0 ? (
                      <span className="text-xs font-medium text-text-muted tabular-nums">
                        {fluxo.contas.length}
                      </span>
                    ) : null}
                  </div>
                  {fluxo.contas.length === 0 ? (
                    <p className="py-4 text-center text-sm text-text-muted">
                      {t("Nenhuma conta ativa cadastrada.")}
                    </p>
                  ) : (
                    <ul className="divide-y divide-border/50 text-sm">
                      {fluxo.contas.map((c) => {
                        const pct = Math.round(
                          (Math.abs(c.saldo_atual_cents) / maxConta) * 100,
                        );
                        return (
                          <li
                            key={c.id}
                            className="flex items-center justify-between gap-3 py-2.5 transition-colors hover:bg-surface-elevated/40"
                          >
                            <span className="min-w-0 truncate font-medium text-text">
                              {c.name}
                            </span>
                            <div className="flex shrink-0 flex-col items-end gap-1">
                              <span
                                className={`font-semibold tabular-nums ${
                                  c.saldo_atual_cents < 0
                                    ? "text-[color:var(--color-error-fg)]"
                                    : "text-text"
                                }`}
                              >
                                {formatCents(c.saldo_atual_cents, moeda)}
                              </span>
                              <div
                                aria-hidden
                                className="h-1 w-20 overflow-hidden rounded-full bg-surface-elevated"
                              >
                                <div
                                  className="h-full rounded-full transition-[width] duration-300"
                                  style={{
                                    width: `${Math.min(100, Math.max(0, pct))}%`,
                                    backgroundColor:
                                      c.saldo_atual_cents < 0
                                        ? CHART_COLORS.error
                                        : CHART_COLORS.accent,
                                  }}
                                />
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="rounded-lg border border-border bg-surface p-4 shadow-xs">
                  <div className="mb-3 flex items-baseline justify-between gap-2 border-b border-border/60 pb-2">
                    <h3 className="text-sm font-semibold tracking-tight text-text">
                      {t("Próximos compromissos e recorrências")}
                    </h3>
                    {fluxo.proximos_eventos.length > 0 ? (
                      <span className="text-xs font-medium text-text-muted tabular-nums">
                        {fluxo.proximos_eventos.length}
                      </span>
                    ) : null}
                  </div>
                  {fluxo.proximos_eventos.length === 0 ? (
                    <p className="py-4 text-center text-sm text-text-muted">
                      {t("Nenhum vencimento ou recorrência prevista neste horizonte.")}
                    </p>
                  ) : (
                    <ul className="max-h-72 divide-y divide-border/50 overflow-y-auto text-sm">
                      {fluxo.proximos_eventos.map((ev, idx) => (
                        <li
                          key={`${ev.vencimento}-${ev.titulo}-${idx}`}
                          className="flex items-center justify-between gap-3 py-2.5 transition-colors hover:bg-surface-elevated/40"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="shrink-0 text-xs text-text-muted tabular-nums">
                              {formatarDataLegivel(ev.vencimento)}
                            </span>
                            <span className="truncate font-medium text-text">{ev.titulo}</span>
                            {ev.origem === "recurring_forecast" ? (
                              <span className="shrink-0 text-xs text-text-muted">
                                · {t("recorrência")}
                              </span>
                            ) : null}
                          </div>
                          <span
                            className={`shrink-0 font-semibold tabular-nums ${
                              ev.direction === "in"
                                ? "text-[color:var(--color-success-fg)]"
                                : "text-[color:var(--color-error-fg)]"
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
          );
        })
      )}
    </div>
  );
}

function CurvaDeSaldo({ serie, moeda }: { serie: PontoDiario[]; moeda: string }) {
  const t = useT();
  const rawId = useId();
  const gradId = `saldo-grad-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const primeiro = serie[0];
  const ultimo = serie[serie.length - 1];

  const dados = serie.map((p) => ({
    dia: p.dia,
    entradas: p.entradas_cents,
    saidas: -Math.abs(p.saidas_cents),
    saldo: p.saldo_projetado_cents,
  }));

  return (
    <ChartCard
      title={t("Trajetória diária do saldo projetado")}
      description={t("Entradas, saídas previstas e evolução do saldo dia a dia")}
      action={
        <span className="rounded-md bg-surface-elevated px-2.5 py-1 text-xs text-text-muted tabular-nums">
          {primeiro ? formatarDataLegivel(primeiro.dia) : "—"} (
          {formatCents(primeiro?.saldo_projetado_cents ?? 0, moeda)}) →{" "}
          {ultimo ? formatarDataLegivel(ultimo.dia) : "—"} (
          {formatCents(ultimo?.saldo_projetado_cents ?? 0, moeda)})
        </span>
      }
      footer={
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: CHART_COLORS.success }}
            />
            {t("Entradas")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: CHART_COLORS.error }}
            />
            {t("Saídas")}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              aria-hidden
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: CHART_COLORS.accent }}
            />
            {t("Saldo projetado")}
          </span>
        </div>
      }
    >
      <div
        className="h-64 w-full"
        role="img"
        aria-label={t("Trajetória diária do saldo projetado")}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={dados} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={CHART_COLORS.accent} stopOpacity={0.28} />
                <stop offset="95%" stopColor={CHART_COLORS.accent} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid {...CHART_GRID_PROPS} />
            <XAxis
              dataKey="dia"
              tickFormatter={formatarDiaCurto}
              tick={CHART_AXIS_TICK}
              tickLine={false}
              axisLine={false}
              minTickGap={28}
              interval="preserveStartEnd"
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
              strokeDasharray="4 4"
            />
            <Tooltip
              cursor={CHART_CURSOR_LINE}
              content={
                <ChartTooltip
                  labelFormatter={(label) => formatarDataLegivel(String(label))}
                  valueFormatter={(v) => formatCents(v, moeda)}
                />
              }
            />
            <Bar
              dataKey="entradas"
              name={t("Entradas")}
              fill={CHART_COLORS.success}
              fillOpacity={0.85}
              radius={[4, 4, 0, 0]}
              maxBarSize={18}
              isAnimationActive={false}
            />
            <Bar
              dataKey="saidas"
              name={t("Saídas")}
              fill={CHART_COLORS.error}
              fillOpacity={0.85}
              radius={[0, 0, 4, 4]}
              maxBarSize={18}
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="saldo"
              name={t("Saldo projetado")}
              stroke={CHART_COLORS.accent}
              strokeWidth={2.5}
              fill={`url(#${gradId})`}
              dot={false}
              activeDot={{ r: 4, fill: CHART_COLORS.accent }}
              connectNulls
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </ChartCard>
  );
}

