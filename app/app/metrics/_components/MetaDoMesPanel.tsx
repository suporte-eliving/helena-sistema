"use client";

/**
 * Meta do mês e progresso no Desempenho (issue #3025, fatia 1).
 *
 * ─── Por que este painel existe ─────────────────────────────────────────────
 * A tela mostrava só o realizado. Sem ALVO não há percentual, e a comparação
 * mês a mês ficava na cabeça de quem cobra o time. Aqui estão os quatro números,
 * com a MESMA régua de barra do card de funil logo abaixo: o que muda de um
 * painel para o outro é o denominador, não o desenho.
 *
 * ─── Por que o estado chega por prop ────────────────────────────────────────
 * Quem busca é o `MetricsClient` (um pedido só para a tela). O painel recebe
 * carregando/erro/vazio/ok e por isso é medido em DOM sem banco e sem mock de
 * rede — o que precisa de prova aqui é o DESFECHO de cada estado, e o mais
 * importante deles é o VAZIO: "sem meta" é ausência de cadastro, e mostrar
 * `0 de 0` ali seria afirmar que a empresa não vendeu nada.
 *
 * ─── O caso atingido ───────────────────────────────────────────────────────
 * Percentual acima de 100 é informação (vendeu mais do que a meta), mas a barra
 * para em 100% e "quanto falta" fica ausente em vez de negativo: `-7` seria uma
 * dívida que não existe.
 */
import { useT } from "@/hooks/i18n/useT";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { ValoresDoPeriodo } from "@/lib/metrics/valores-do-periodo";
import { mesLegivel } from "@/lib/metas/periodo";
import { MOEDA_PADRAO, formatValorDoNegocio } from "@/lib/money";
import Link from "next/link";

export interface MetaDaEmpresa {
  id: string;
  escopo: "empresa" | "funil";
  pipeline_id: string | null;
  pipeline_nome: string | null;
  alvo: number;
  realizado: number;
  percentual: number;
  falta: number;
  atingida: boolean;
}

export type EstadoDaMeta = "carregando" | "erro" | "vazio" | "ok";

interface Props {
  estado: EstadoDaMeta;
  /** O 1º dia do mês da meta, como `YYYY-MM-01`; nulo quando não há meta. */
  periodo: string | null;
  metas: readonly MetaDaEmpresa[];
  /** manager+: mostra a porta do cadastro em Configurações. */
  podeConfigurar: boolean;
  /**
   * As duas parcelas do período (fatia 2, item 1, da #3602). Ausente ou
   * `null` = nada a mostrar (resposta antiga ou leitura ainda sem o bloco).
   */
  valores?: ValoresDoPeriodo | null;
}

export function MetaDoMesPanel({ estado, periodo, metas, podeConfigurar, valores }: Props) {
  const t = useT();
  const mes = mesLegivel(periodo);

  return (
    <Card>
      <CardHeader className="pb-4">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span>
            {t("Meta do mês")}
            {mes ? ` · ${mes}` : ""}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {estado === "carregando" ? (
          <div
            className="flex flex-col gap-2.5"
            aria-busy="true"
            aria-label={t("Carregando a meta do mês")}
          >
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-2.5 w-full" />
            <Skeleton className="h-4 w-64" />
          </div>
        ) : null}

        {estado === "erro" ? (
          <p className="text-sm text-muted-foreground">
            {t(
              "Não consegui carregar a meta do mês — isto é uma falha de leitura, não a ausência de meta.",
            )}
          </p>
        ) : null}

        {estado === "vazio" ? (
          <div className="flex flex-col gap-2.5 rounded-md border border-dashed border-border bg-surface-elevated/35 p-4">
            <p className="text-sm font-medium text-text">
              {t("Nenhuma meta cadastrada para este mês.")}
            </p>
            <p className="text-sm text-muted-foreground">
              {t(
                "Defina a meta em Configurações › Meta de vendas para ver aqui o quanto já foi feito e o quanto falta.",
              )}
            </p>
            {podeConfigurar ? (
              <Link
                href="/app/settings/metas"
                className="inline-flex w-fit items-center rounded-md border border-border bg-surface px-3 py-1.5 text-sm font-medium text-accent transition-colors hover:border-border-strong hover:bg-accent-soft"
              >
                {t("Definir a meta")}
              </Link>
            ) : (
              <p className="text-sm text-muted-foreground">
                {t("Só quem administra a empresa define a meta.")}
              </p>
            )}
          </div>
        ) : null}

        {estado === "ok"
          ? metas.map((m) => (
              <div
                key={m.id}
                className="flex flex-col gap-2.5 rounded-md border border-border/75 bg-surface-elevated/30 p-3.5"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="truncate text-sm font-semibold text-text">
                    {m.escopo === "funil" ? (m.pipeline_nome ?? t("Funil")) : t("Empresa")}
                  </span>
                  <span className="shrink-0 text-sm tabular-nums text-text-muted">
                    <span
                      data-meta="percentual"
                      className={`text-base font-semibold ${
                        m.atingida ? "text-[color:var(--color-success-fg)]" : "text-text"
                      }`}
                    >
                      {m.percentual}%
                    </span>{" "}
                    {t("da meta")}
                  </span>
                </div>

                <div className="h-2.5 w-full overflow-hidden rounded-full bg-surface-elevated ring-1 ring-inset ring-border/70">
                  <div
                    data-meta="barra"
                    className={`h-full rounded-full transition-[width] duration-300 ${
                      m.atingida ? "bg-[color:var(--color-success)]" : "bg-accent"
                    }`}
                    style={{ width: `${Math.min(100, Math.max(0, m.percentual))}%` }}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                  <span>
                    <span className="font-semibold tabular-nums text-text" data-meta="realizado">
                      {m.realizado}
                    </span>{" "}
                    {t("de")}{" "}
                    <span className="font-semibold tabular-nums text-text" data-meta="alvo">
                      {m.alvo}
                    </span>{" "}
                    {t("Vendas ganhas")}
                  </span>
                  <span>
                    {m.atingida ? (
                      <span className="inline-flex items-center rounded-full bg-[color:var(--color-success-bg)] px-2.5 py-0.5 text-xs font-medium text-[color:var(--color-success-fg)]">
                        {t("Meta atingida.")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs text-text-muted">
                        {t("Faltam")}{" "}
                        <span className="mx-1 font-semibold tabular-nums text-text" data-meta="falta">
                          {m.falta}
                        </span>{" "}
                        {t("para a meta")}
                      </span>
                    )}
                  </span>
                </div>
              </div>
            ))
          : null}

        {/* As DUAS parcelas do período (fatia 2, item 1, da #3602). Só aparecem
            quando há recorrência preenchida: quem nunca usa o campo continua
            vendo exatamente o painel de antes. Cada moeda na sua linha — somar
            dólar com real produziria um número que não existe (Régua 3). */}
        {valores && valores.negocios_com_recorrencia > 0 ? (
          <div className="flex flex-col gap-2.5 border-t border-border/70 pt-3.5" data-valores="periodo">
            {valores.por_moeda.map((balde) => (
              <div
                key={balde.moeda ?? "sem-moeda"}
                className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-surface-elevated/35 px-3.5 py-2.5 text-sm"
                data-valores="moeda"
              >
                <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
                  <span>
                    <span className="text-muted-foreground">{t("Vendido único")}: </span>
                    <span className="font-semibold tabular-nums text-text" data-valores="unico">
                      {formatValorDoNegocio(balde.unico_centavos, balde.moeda ?? MOEDA_PADRAO)}
                    </span>
                  </span>
                  <span>
                    <span className="text-muted-foreground">
                      {t("Recorrência nova (mensal)")}:{" "}
                    </span>
                    <span
                      className="font-semibold tabular-nums text-accent"
                      data-valores="recorrente-mensal"
                    >
                      {formatValorDoNegocio(
                        balde.recorrente_mensal_centavos,
                        balde.moeda ?? MOEDA_PADRAO,
                      )}
                    </span>
                    <span className="text-muted-foreground">{t("/mês")}</span>
                  </span>
                </div>
                <span className="text-xs text-muted-foreground" data-valores="com-recorrencia">
                  {balde.negocios_com_recorrencia}{" "}
                  {balde.negocios_com_recorrencia === 1
                    ? t("negócio com recorrência")
                    : t("negócios com recorrência")}
                </span>
              </div>
            ))}
            {valores.truncado ? (
              <p className="text-xs text-muted-foreground" data-valores="piso">
                {t("Leitura parcial: as parcelas somam o que foi lido no período.")}
              </p>
            ) : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
