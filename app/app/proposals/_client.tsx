"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";

import { KpiMetricCard } from "@/components/charts";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { ApiSuccess } from "@/lib/api/wrappers";
import { formatCents } from "@/lib/money";
import type { ProposalStatus } from "@/lib/propostas/tipos";
import {
  CheckCircle,
  FileText,
  Funnel,
  PaperPlaneTilt,
  Plus,
} from "@/lib/ui/icons";

interface PropostaResumo {
  id: string;
  titulo: string;
  status: ProposalStatus;
  total_cents: number;
  moeda: string;
  numero: number | null;
  ano: number | null;
  versao: number;
  created_at: string;
  drafted_by_agent_id: string | null;
}

const PROPOSAL_STATUSES: ReadonlyArray<ProposalStatus> = [
  "rascunho",
  "enviando",
  "enviada",
  "aceita",
  "recusada",
  "vencida",
  "cancelada",
  "substituida",
];

const STATUS_BADGE_VARIANT: Record<ProposalStatus, NonNullable<BadgeProps["variant"]>> = {
  rascunho: "neutral",
  enviando: "info",
  enviada: "info",
  aceita: "success",
  recusada: "error",
  vencida: "warning",
  cancelada: "neutral",
  substituida: "neutral",
};

function aguardaRevisao(p: PropostaResumo): boolean {
  return p.status === "rascunho" && p.drafted_by_agent_id !== null;
}

/** Rascunho da IA primeiro — é o que espera uma decisão; o resto na ordem da rota (mais novo primeiro). */
function ordenarParaRevisao(lista: PropostaResumo[]): PropostaResumo[] {
  return [...lista.filter(aguardaRevisao), ...lista.filter((p) => !aguardaRevisao(p))];
}

/** Soma o valor apenas quando todas as propostas do grupo usam a mesma moeda. */
function somarMoedaUnica(lista: ReadonlyArray<PropostaResumo>): string | null {
  if (lista.length === 0) return null;
  const moeda = lista[0]!.moeda;
  let total = 0;
  for (const item of lista) {
    if (item.moeda !== moeda) return null;
    total += item.total_cents;
  }
  return formatCents(total, moeda);
}

function buscarLote(orgId: string, offset: number, signal: AbortSignal) {
  const params = new URLSearchParams({ organization_id: orgId, offset: String(offset) });
  return apiClient.get<ApiSuccess<PropostaResumo[]>>("/api/v1/proposals?" + params, { signal });
}

function validarLote(res: ApiSuccess<PropostaResumo[]>, anteriores: PropostaResumo[], previsto?: number) {
  const total = res.meta?.total;
  const final = anteriores.length + res.data.length;
  if (
    typeof total !== "number" || !Number.isSafeInteger(total) || final > total ||
    (previsto !== undefined && total !== previsto) ||
    (final < total && res.data.length === 0) ||
    new Set([...anteriores, ...res.data].map((p) => p.id)).size !== final
  ) {
    throw new Error("Falha ao listar propostas.");
  }
  return total;
}

export function ProposalsClient({ podeCriar, orgId }: { podeCriar: boolean; orgId: string }) {
  const t = useT();
  const statusLabels: Record<ProposalStatus, string> = {
    rascunho: t("Rascunho"),
    enviando: t("Enviando"),
    enviada: t("Enviada"),
    aceita: t("Aceita"),
    recusada: t("Recusada"),
    vencida: t("Vencida"),
    cancelada: t("Cancelada"),
    substituida: t("Substituída"),
  };
  const [propostas, setPropostas] = useState<PropostaResumo[]>([]);
  const [statusFiltro, setStatusFiltro] = useState<ProposalStatus | "">("");
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [totalDisponivel, setTotalDisponivel] = useState(0);
  const [buscandoMais, setBuscandoMais] = useState(false);
  const adicional = useRef<AbortController | null>(null);
  const parcial = propostas.length < totalDisponivel;

  useEffect(() => {
    const controller = new AbortController();

    buscarLote(orgId, 0, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setTotalDisponivel(validarLote(res, []));
        setPropostas(ordenarParaRevisao(res.data));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setErro(true);
        showApiError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) setCarregando(false);
      });

    return () => {
      controller.abort();
      adicional.current?.abort();
    };
  }, [tentativa, orgId]);

  async function carregarMais() {
    if (!parcial || adicional.current) return;
    const controller = new AbortController();
    adicional.current = controller;
    setBuscandoMais(true);
    try {
      const res = await buscarLote(orgId, propostas.length, controller.signal);
      if (controller.signal.aborted) return;
      // Uma inserção ou remoção entre leituras pode deslocar a página.
      // Nunca apresentar o conjunto como completo depois de tal divergência.
      validarLote(res, propostas, totalDisponivel);
      setPropostas(ordenarParaRevisao([...propostas, ...res.data]));
    } catch (error) {
      if (controller.signal.aborted) return;
      setErro(true);
      showApiError(error);
    } finally {
      if (adicional.current === controller) adicional.current = null;
      if (!controller.signal.aborted) setBuscandoMais(false);
    }
  }

  const resumo = useMemo(() => {
    const total = propostas.length;
    const abertas = propostas.filter(
      (p) => p.status === "rascunho" || p.status === "enviando" || p.status === "enviada",
    );
    const enviadas = propostas.filter(
      (p) => p.status === "enviada" || p.status === "enviando",
    );
    const rascunhos = propostas.filter((p) => p.status === "rascunho");
    const aceitas = propostas.filter((p) => p.status === "aceita");
    const paraRevisar = propostas.filter(aguardaRevisao).length;

    return {
      total,
      emAberto: abertas.length,
      enviadas: enviadas.length,
      rascunhos: rascunhos.length,
      aceitas: aceitas.length,
      paraRevisar,
      valorTotal: somarMoedaUnica(propostas),
      valorAceitas: somarMoedaUnica(aceitas),
    };
  }, [propostas]);

  const propostasFiltradas = useMemo(() => {
    if (statusFiltro === "") return propostas;
    return propostas.filter((p) => p.status === statusFiltro);
  }, [propostas, statusFiltro]);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 md:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-elevated text-accent shadow-xs"
          >
            <FileText size={20} weight="duotone" aria-hidden="true" />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight text-text">{t("Propostas")}</h1>
        </div>
        {podeCriar ? (
          <Button asChild>
            <Link href="/app/proposals/novo">
              <Plus size={16} weight="bold" aria-hidden="true" />
              <span>{t("Nova proposta")}</span>
            </Link>
          </Button>
        ) : null}
      </header>

      {carregando ? (
        <div role="status" className="space-y-4">
          <span className="sr-only">{t("Carregando…")}</span>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-4 shadow-xs"
              >
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-7 w-16" />
                <Skeleton className="h-3 w-32" />
              </div>
            ))}
          </div>
          <div className="space-y-2 rounded-lg border border-border bg-surface p-4 shadow-xs">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-10 w-full rounded-md" />
            ))}
          </div>
        </div>
      ) : erro ? (
        <Card role="alert" className="space-y-3 p-5">
          <p className="text-sm text-error-fg">{t("Falha ao listar propostas.")}</p>
          <Button
            variant="outline"
            onClick={() => {
              setErro(false);
              setCarregando(true);
              setTentativa((atual) => atual + 1);
            }}
          >
            {t("Tentar novamente")}
          </Button>
        </Card>
      ) : propostas.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-surface p-10 text-center">
          <FileText size={28} weight="duotone" className="text-text-muted/60" aria-hidden="true" />
          <p className="text-sm text-text-muted">{t("Nenhuma proposta cadastrada ainda.")}</p>
        </div>
      ) : (
        <>
          {parcial ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4">
              <div role="status" className="space-y-1 text-sm">
                <p className="font-medium text-text tabular-nums">
                  {propostas.length.toLocaleString("pt-BR")} {t("de")} {totalDisponivel.toLocaleString("pt-BR")} {t("propostas")}
                </p>
                <p className="text-text-muted">
                  {t("Indicadores e filtros consideram apenas as propostas carregadas.")}
                </p>
              </div>
              <Button type="button" size="sm" variant="outline" disabled={buscandoMais} onClick={carregarMais}>
                {buscandoMais ? t("Carregando…") : t("Carregar mais")}
              </Button>
            </div>
          ) : null}
          <section
            aria-label={t("Resumo das propostas")}
            className="grid grid-cols-1 gap-3 sm:grid-cols-3"
          >
            <KpiMetricCard
              label={parcial ? t("Propostas carregadas") : t("Total de propostas")}
              value={resumo.total.toLocaleString("pt-BR")}
              tone="accent"
              prominent
              icon={<FileText className="h-4 w-4" aria-hidden="true" />}
              hint={
                resumo.paraRevisar > 0
                  ? `${resumo.paraRevisar.toLocaleString("pt-BR")} ${t("pendentes de revisão")}`
                  : resumo.valorTotal ?? `${resumo.rascunhos.toLocaleString("pt-BR")} ${t("em rascunho")}`
              }
            />
            <KpiMetricCard
              label={t("Em aberto")}
              value={resumo.emAberto.toLocaleString("pt-BR")}
              tone={resumo.emAberto > 0 ? "info" : "default"}
              prominent
              icon={<PaperPlaneTilt className="h-4 w-4" aria-hidden="true" />}
              hint={`${resumo.enviadas.toLocaleString("pt-BR")} ${t("enviadas")} · ${resumo.rascunhos.toLocaleString("pt-BR")} ${t("em rascunho")}`}
            />
            <KpiMetricCard
              label={t("Aceitas")}
              value={resumo.aceitas.toLocaleString("pt-BR")}
              tone={resumo.aceitas > 0 ? "success" : "default"}
              prominent
              icon={<CheckCircle className="h-4 w-4" aria-hidden="true" />}
              hint={
                resumo.aceitas > 0 && resumo.valorAceitas
                  ? `${resumo.valorAceitas} · ${Math.round((resumo.aceitas / resumo.total) * 100)}% ${t("do total")}`
                  : `${Math.round((resumo.aceitas / resumo.total) * 100)}% ${t("do total")}`
              }
            />
          </section>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3.5 py-2.5 shadow-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <label
                htmlFor="filtro-status-proposta"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-text-muted"
              >
                <Funnel size={14} aria-hidden="true" />
                {t("Status")}
              </label>
              <select
                id="filtro-status-proposta"
                value={statusFiltro}
                onChange={(e) => setStatusFiltro(e.target.value as ProposalStatus | "")}
                className="h-9 rounded-md border border-border bg-surface px-2.5 text-sm text-text transition-colors duration-150 ease-out hover:border-border-strong focus:outline-hidden focus-visible:ring-2 focus-visible:ring-accent-500"
              >
                <option value="">{t("Todas")}</option>
                {PROPOSAL_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {statusLabels[s]}
                  </option>
                ))}
              </select>
              {statusFiltro !== "" ? (
                <Button size="sm" variant="ghost" onClick={() => setStatusFiltro("")}>
                  {t("Limpar filtro")}
                </Button>
              ) : null}
            </div>
            <span className="inline-flex items-center rounded-full border border-border bg-surface-elevated px-2.5 py-0.5 text-xs font-medium text-text-muted tabular-nums">
              {propostasFiltradas.length.toLocaleString("pt-BR")}{" "}
              {propostasFiltradas.length === 1 ? t("proposta") : t("propostas")}
            </span>
          </div>

          {propostasFiltradas.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border bg-surface p-8 text-center">
              <p className="text-sm text-text-muted">{parcial ? t("Nenhuma proposta carregada com este status.") : t("Nenhuma proposta com este status.")}</p>
              <Button size="sm" variant="outline" onClick={() => setStatusFiltro("")}>
                {t("Limpar filtro")}
              </Button>
            </div>
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-text max-md:block">
                  <thead className="bg-surface-elevated/45 max-md:hidden">
                    <tr className="border-b border-border text-left">
                      <th
                        scope="col"
                        className="h-10 px-4 text-xs font-medium text-text-muted"
                      >
                        {t("Número")}
                      </th>
                      <th
                        scope="col"
                        className="h-10 px-4 text-xs font-medium text-text-muted"
                      >
                        {t("Título")}
                      </th>
                      <th
                        scope="col"
                        className="h-10 px-4 text-xs font-medium text-text-muted"
                      >
                        {t("Status")}
                      </th>
                      <th
                        scope="col"
                        className="h-10 px-4 text-right text-xs font-medium text-text-muted"
                      >
                        {t("Valor")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/75 max-md:block">
                    {propostasFiltradas.map((p) => (
                      <tr
                        key={p.id}
                        className="group transition-colors duration-150 ease-out hover:bg-surface-elevated/60 max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-1 max-md:px-4 max-md:py-2.5"
                      >
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-text-muted tabular-nums max-md:p-0">
                          {p.numero !== null && p.ano !== null
                            ? `${String(p.numero).padStart(4, "0")}/${p.ano} v${p.versao}`
                            : t("Rascunho")}
                        </td>
                        <td className="px-4 py-3 max-md:order-first max-md:basis-full max-md:p-0">
                          <Link
                            href={`/app/proposals/${p.id}`}
                            className="font-medium text-text underline-offset-4 transition-colors duration-150 ease-out group-hover:text-accent hover:underline max-md:flex max-md:min-h-11 max-md:items-center"
                          >
                            {p.titulo}
                          </Link>
                        </td>
                        <td className="px-4 py-3 max-md:p-0">
                          {aguardaRevisao(p) ? (
                            <Badge variant="warning">{t("Aguardando revisão")}</Badge>
                          ) : (
                            <Badge variant={STATUS_BADGE_VARIANT[p.status]}>
                              {statusLabels[p.status]}
                            </Badge>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right font-medium text-text tabular-nums max-md:ml-auto max-md:p-0 max-md:text-xs">
                          {formatCents(p.total_cents, p.moeda)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
