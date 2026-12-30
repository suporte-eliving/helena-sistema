"use client";

import Link from "next/link";
import { useState } from "react";

import { ChartCard } from "@/components/charts";
import { EmptyState } from "@/components/empty";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { useActivityReport } from "@/hooks/reports/useActivityReport";
import type {
  LinhaDeAtividade,
  LinhaDeAtor,
  LinhaDeTipo,
  LinhaDoDia,
} from "@/lib/reports/atividades";
import { ClockCounterClockwise } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

const PERIODOS = [7, 30, 90] as const;

/**
 * Marcador do ator: FORMA, nunca cor — os mesmos três desenhos do kanban e da
 * timeline. Preenchido = gente, anel = agente, tracejado = nem um nem outro.
 * Um quarto alfabeto nesta tela obrigaria a decorar dois.
 */
function MarcadorDeAtor({ forma }: { forma: LinhaDeAtor["forma"] }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "h-2 w-2 shrink-0",
        forma === "filled" && "rounded-full bg-accent",
        forma === "ring" && "rounded-full border border-accent bg-surface",
        forma === "dashed" && "rounded-full border border-dashed border-border-strong",
      )}
    />
  );
}

const COR_BARRA_ORIGEM: Record<LinhaDeAtor["forma"], string> = {
  filled: "bg-accent",
  ring: "bg-accent/55",
  dashed: "bg-border-strong",
};

function BarraDeLinha({ fatia }: { fatia: number }) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(fatia) ? fatia : 0));
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-surface-elevated">
      <div
        className="h-full rounded-full bg-accent transition-[width] duration-200 ease-out"
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

function quandoLegivel(iso: string, idioma: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(idioma, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function SerieDiaria({ dias }: { dias: LinhaDoDia[] }) {
  const teto = Math.max(1, ...dias.map((d) => d.quantidade));
  const maiorValor = Math.max(0, ...dias.map((d) => d.quantidade));

  return (
    <div className="relative">
      {/* Guias sutis atrás da área de barras (88px de altura + 8px de respiro superior). */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-2 flex h-[88px] flex-col justify-between"
      >
        <div className="border-t border-dashed border-border/50" />
        <div className="border-t border-dashed border-border/50" />
        <div className="border-b border-border/80" />
      </div>

      <div
        className="relative flex items-end gap-1.5 overflow-x-auto pb-1"
        data-testid="serie-diaria"
      >
        {dias.map((d) => {
          const ehPico = maiorValor > 0 && d.quantidade === maiorValor;
          const altura =
            d.quantidade === 0 ? 2 : Math.max(4, Math.round((d.quantidade / teto) * 88));

          return (
            <div
              key={d.data}
              className="group flex min-w-[20px] flex-1 flex-col items-center justify-end gap-1.5 pt-2"
            >
              <div
                className={cn(
                  "w-full max-w-[36px] origin-bottom rounded-t-sm transition-[background-color,transform] duration-150 ease-out group-hover:scale-y-[1.04]",
                  ehPico
                    ? "bg-accent shadow-xs ring-1 ring-accent/25"
                    : d.quantidade > 0
                      ? "bg-accent/65 group-hover:bg-accent"
                      : "bg-border/75 group-hover:bg-border-strong",
                )}
                style={{ height: `${altura}px` }}
                title={`${d.rotulo}: ${d.quantidade}`}
                data-dia={d.data}
                data-quantidade={d.quantidade}
              />
              <span
                className={cn(
                  "h-4 text-[11px] leading-none tabular-nums",
                  ehPico ? "font-semibold text-text" : "text-text-muted",
                )}
              >
                {d.rotulo}
              </span>
              {/* O número do dia, escrito. Com mouse ele mora no `title` da barra
                  (passar o cursor mostra); no dedo não há hover, e a altura da
                  barra sozinha não diz quanto foi. */}
              <span className="h-4 text-[11px] leading-none font-medium tabular-nums text-text [@media(hover:hover)]:sr-only">
                {d.quantidade}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function EsqueletoDoRelatorio({ rotuloCarregando }: { rotuloCarregando: string }) {
  return (
    <div className="flex flex-col gap-6" role="status" aria-busy="true">
      <span className="sr-only">{rotuloCarregando}</span>
      <div className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-3">
          {Array.from({ length: 3 }).map((_, idx) => (
            <Card key={idx}>
              <CardContent className="flex flex-col gap-3 p-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-7 w-16" />
                <Skeleton className="h-1.5 w-full rounded-full" />
              </CardContent>
            </Card>
          ))}
        </div>
        <Card>
          <CardContent className="flex flex-col gap-2.5 px-4 py-3">
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="h-2 w-full rounded-full" />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-4 p-5">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-5 w-32 rounded-full" />
          </div>
          <Skeleton className="h-28 w-full" />
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 2 }).map((_, idx) => (
          <Card key={idx}>
            <CardContent className="flex flex-col gap-3.5 p-5">
              <Skeleton className="h-4 w-28" />
              {Array.from({ length: 4 }).map((__, row) => (
                <div key={row} className="flex flex-col gap-1.5">
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-2 w-full rounded-full" />
                </div>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardContent className="flex flex-col gap-2.5 p-5">
          <Skeleton className="h-4 w-44" />
          {Array.from({ length: 4 }).map((_, idx) => (
            <Skeleton key={idx} className="h-10 w-full rounded-lg" />
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

export function ActivityReportClient() {
  const t = useT();
  const [dias, setDias] = useState<number>(7);
  const { data, isLoading, isError } = useActivityReport(dias);

  const relatorio = data?.data;

  const seletor = (
    <Select value={String(dias)} onValueChange={(v) => setDias(Number(v))}>
      <SelectTrigger className="w-44" aria-label={t("Período")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {PERIODOS.map((p) => (
          <SelectItem key={p} value={String(p)}>
            {t("Últimos")} {p} {t("dias")}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  if (isLoading) {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex items-center justify-between gap-3">
          {seletor}
          <Skeleton className="h-5 w-28 rounded-full" />
        </div>
        <EsqueletoDoRelatorio rotuloCarregando={t("Carregando…")} />
      </div>
    );
  }

  if (isError || !relatorio) {
    return (
      <div className="flex flex-col gap-6">
        {seletor}
        <p role="alert" className="text-sm text-error-fg">{t("Erro ao carregar o relatório.")}</p>
      </div>
    );
  }

  const { total, resumo, atores, tipos, atividades, truncado, vocabulario } = relatorio;

  const pctPessoas = total > 0 ? Math.round((resumo.pessoas / total) * 100) : 0;
  const pctAgentes = total > 0 ? Math.round((resumo.agentes / total) * 100) : 0;
  const pctAutomatico = total > 0 ? Math.round((resumo.automatico / total) * 100) : 0;

  const picoDia = relatorio.dias.reduce<LinhaDoDia | null>(
    (melhor, atual) => (!melhor || atual.quantidade > melhor.quantidade ? atual : melhor),
    null,
  );
  const mediaDiaria = relatorio.dias.length > 0 ? total / relatorio.dias.length : 0;
  const mediaFormatada = mediaDiaria.toLocaleString("pt-BR", { maximumFractionDigits: 1 });

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {seletor}
        <p
          className="inline-flex items-center rounded-full border border-border bg-surface-elevated/70 px-3 py-1 text-xs font-medium tabular-nums text-text-muted"
          data-testid="total-de-atividades"
        >
          {total} {total === 1 ? t("acontecimento") : t("acontecimentos")}
        </p>
      </div>

      {total === 0 ? (
        // Zero é RESPOSTA, não erro: "ninguém mexeu em nada neste período" é
        // exatamente o que o gestor precisa saber, e um gráfico de zeros diria
        // a mesma coisa em silêncio.
        <EmptyState
          icon={ClockCounterClockwise}
          headline={t("Nada aconteceu neste período")}
          subcopy={t(
            "Nenhum acontecimento foi registrado na janela escolhida — nem por pessoas, nem pelos agentes. Aumente o período ou confira se o atendimento está de pé.",
          )}
          primary={{ label: t("Ver conversas"), href: "/app/inbox" }}
        />
      ) : (
        <>
          {/* A PERGUNTA, respondida em três números: quanto foi gente, quanto
              foi agente, quanto não foi nem um nem outro. */}
          <section className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-3">
              <CartaoDeOrigem
                rotulo={t("A equipe")}
                valor={resumo.pessoas}
                total={total}
                forma="filled"
              />
              <CartaoDeOrigem
                rotulo={t("Os agentes")}
                valor={resumo.agentes}
                total={total}
                forma="ring"
              />
              <CartaoDeOrigem
                rotulo={t("Automático")}
                valor={resumo.automatico}
                total={total}
                forma="dashed"
              />
            </div>

            <div className="rounded-lg border border-border bg-surface px-4 py-3 shadow-xs">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-text-muted">{t("Proporção por origem")}</span>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 tabular-nums text-text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <MarcadorDeAtor forma="filled" />
                    <span>{t("A equipe")}</span>
                    <span className="font-semibold text-text">{pctPessoas}%</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <MarcadorDeAtor forma="ring" />
                    <span>{t("Os agentes")}</span>
                    <span className="font-semibold text-text">{pctAgentes}%</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <MarcadorDeAtor forma="dashed" />
                    <span>{t("Automático")}</span>
                    <span className="font-semibold text-text">{pctAutomatico}%</span>
                  </span>
                </div>
              </div>
              <div className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full bg-surface-elevated">
                {resumo.pessoas > 0 && (
                  <div
                    className="h-full rounded-l-full bg-accent transition-[width] duration-200 ease-out first:rounded-l-full last:rounded-r-full"
                    style={{ width: `${(resumo.pessoas / total) * 100}%` }}
                    title={`${t("A equipe")}: ${resumo.pessoas} (${pctPessoas}%)`}
                  />
                )}
                {resumo.agentes > 0 && (
                  <div
                    className="h-full bg-accent/55 transition-[width] duration-200 ease-out first:rounded-l-full last:rounded-r-full"
                    style={{ width: `${(resumo.agentes / total) * 100}%` }}
                    title={`${t("Os agentes")}: ${resumo.agentes} (${pctAgentes}%)`}
                  />
                )}
                {resumo.automatico > 0 && (
                  <div
                    className="h-full rounded-r-full bg-border-strong transition-[width] duration-200 ease-out first:rounded-l-full last:rounded-r-full"
                    style={{ width: `${(resumo.automatico / total) * 100}%` }}
                    title={`${t("Automático")}: ${resumo.automatico} (${pctAutomatico}%)`}
                  />
                )}
              </div>
            </div>
          </section>

          <ChartCard
            title={t("Quando")}
            action={
              <div className="flex flex-wrap items-center gap-1.5">
                {picoDia && picoDia.quantidade > 0 && (
                  <Badge variant="default" className="tabular-nums">
                    {t("Pico")}: {picoDia.quantidade} ({picoDia.rotulo})
                  </Badge>
                )}
                <Badge variant="neutral" className="tabular-nums">
                  {t("Média")}: {mediaFormatada}
                </Badge>
              </div>
            }
          >
            <SerieDiaria dias={relatorio.dias} />
          </ChartCard>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard title={t("Quem fez")}>
              <div className="flex flex-col gap-3.5" data-testid="ranking-de-atores">
                {atores.map((a) => (
                  <LinhaComBarra
                    key={a.chave}
                    forma={a.forma}
                    nome={a.nome}
                    quantidade={a.quantidade}
                    fatia={a.fatia}
                  />
                ))}
              </div>
            </ChartCard>

            <ChartCard title={t("O que foi feito")}>
              <div className="flex flex-col gap-3.5" data-testid="ranking-de-tipos">
                {tipos.map((tp: LinhaDeTipo) => (
                  <LinhaComBarra
                    key={tp.type}
                    nome={tp.rotulo}
                    quantidade={tp.quantidade}
                    fatia={tp.fatia}
                  />
                ))}
              </div>
            </ChartCard>
          </div>

          <ChartCard title={t("Linha do tempo da operação")}>
            <ul className="flex flex-col gap-2" data-testid="lista-de-atividades">
              {atividades.map((i: LinhaDeAtividade) => (
                <li
                  key={i.id}
                  className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 rounded-lg border border-border/80 bg-surface px-3 py-2.5 text-sm transition-colors duration-150 ease-out hover:border-border-strong hover:bg-surface-elevated/40"
                >
                  <span className="shrink-0 tabular-nums text-xs text-text-muted">
                    {quandoLegivel(i.quando, "pt-BR")}
                  </span>
                  <MarcadorDeAtor forma={i.atorForma} />
                  <span className="font-medium text-text">{i.rotulo}</span>
                  <span className="text-xs text-text-muted">{i.atorNome}</span>
                  {/* O "e daí" da linha: daqui se chega ao negócio. Um
                      relatório que só lista é decorativo. */}
                  {i.negocioId && (
                    <Link
                      href={`/app/leads/${i.negocioId}`}
                      className="text-xs font-medium text-accent underline underline-offset-2 transition-colors duration-150 ease-out hover:text-accent-hover max-md:inline-flex max-md:min-h-11 max-md:items-center"
                    >
                      {i.negocioTitulo ?? `${t(vocabulario.deal)} ${i.negocioId.slice(0, 8)}`}
                    </Link>
                  )}
                  {i.contatoNome && (
                    <span className="text-xs text-text-muted">· {i.contatoNome}</span>
                  )}
                  {i.motivo && (
                    <span className="w-full text-xs text-text-muted max-md:wrap-anywhere md:truncate">
                      {i.motivo}
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {truncado && (
              // O corte é DITO. Sem esta frase, um período movimentado
              // pareceria calmo — a lista terminaria e ninguém saberia que
              // ela terminou antes do período.
              <p className="mt-1 text-xs text-text-muted" data-testid="aviso-de-corte">
                {t("A lista mostra só os mais recentes.")} {t("No período houve")} {total}{" "}
                {t("acontecimentos.")}
              </p>
            )}
          </ChartCard>
        </>
      )}
    </div>
  );
}

function CartaoDeOrigem({
  rotulo,
  valor,
  total,
  forma,
}: {
  rotulo: string;
  valor: number;
  total: number;
  forma: LinhaDeAtor["forma"];
}) {
  const fatia = total > 0 ? Math.round((valor / total) * 100) : 0;
  return (
    <Card
      data-testid={`origem-${forma}`}
      className="group relative overflow-hidden border-border bg-surface shadow-xs transition-[border-color,box-shadow] duration-150 ease-out hover:border-border-strong hover:shadow-sm"
    >
      <CardContent className="flex flex-col gap-2.5 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-text-muted">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/80 bg-surface-elevated/70">
              <MarcadorDeAtor forma={forma} />
            </span>
            <span className="truncate">{rotulo}</span>
          </div>
          <span className="shrink-0 rounded-full bg-surface-elevated px-2 py-0.5 text-[11px] font-medium tabular-nums text-text-muted">
            {fatia}%
          </span>
        </div>

        <div className="text-2xl font-semibold tracking-tight tabular-nums text-text">{valor}</div>

        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated">
          <div
            className={cn(
              "h-full rounded-full transition-[width] duration-200 ease-out",
              COR_BARRA_ORIGEM[forma],
            )}
            style={{ width: `${fatia}%` }}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function LinhaComBarra({
  forma,
  nome,
  quantidade,
  fatia,
}: {
  forma?: LinhaDeAtor["forma"];
  nome: string;
  quantidade: number;
  fatia: number;
}) {
  const percentual = Math.round(Number.isFinite(fatia) ? fatia : 0);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          {forma && <MarcadorDeAtor forma={forma} />}
          <span className="truncate font-medium text-text">{nome}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2 tabular-nums">
          <span className="font-semibold text-text">{quantidade}</span>
          <span className="rounded-sm bg-surface-elevated px-1.5 py-0.5 text-[11px] font-medium text-text-muted">
            {percentual}%
          </span>
        </span>
      </div>
      <BarraDeLinha fatia={fatia} />
    </div>
  );
}
