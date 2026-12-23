"use client";
/**
 * A lista de campanhas (PRD §24).
 *
 * Mostra o que decide o próximo clique: em que pé está, para quantas pessoas,
 * quantas saíram e quando. Quem quiser o detalhe abre a campanha — a lista não
 * tenta ser o painel.
 */
import Link from "next/link";
import { useMemo, useState } from "react";

import { EstadoDaCampanha } from "@/components/campanhas/EstadoDaCampanha";
import { KpiMetricCard } from "@/components/charts";
import { EmptyState } from "@/components/empty";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useCampanhas } from "@/hooks/campanhas/useCampanhas";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import {
  CaretRight,
  CheckCircle,
  Clock,
  Funnel,
  Gear,
  Megaphone,
  PaperPlaneTilt,
  Plus,
  Users,
} from "@/lib/ui/icons";
import { STATUS_DA_CAMPANHA } from "@/lib/campanhas/tipos";

export function ListaDeCampanhas() {
  const t = useT();
  // A data segue quem está lendo, não o idioma de quem escreveu a tela.
  const idioma = useTagDeIdioma();
  const [status, setStatus] = useState<string>("");
  const filtros = useMemo(() => ({ status: status || undefined, limit: 30 }), [status]);
  const q = useCampanhas(filtros);
  const campanhas = useMemo(() => q.data?.pages.flatMap((p) => p.data) ?? [], [q.data]);

  const resumo = useMemo(() => {
    const total = campanhas.length;
    let enviando = 0;
    let agendadas = 0;
    let concluidas = 0;
    let rascunhoOuProntas = 0;
    let contatosNaLista = 0;
    let excluidos = 0;
    let comListaPreparada = 0;

    for (const c of campanhas) {
      if (c.status === "running") enviando += 1;
      else if (c.status === "scheduled") agendadas += 1;
      else if (c.status === "completed") concluidas += 1;
      else if (c.status === "draft" || c.status === "ready" || c.status === "preparing") {
        rascunhoOuProntas += 1;
      }

      if (c.snapshot_eligible > 0) {
        contatosNaLista += c.snapshot_eligible;
        comListaPreparada += 1;
      }
      if (c.snapshot_excluded > 0) {
        excluidos += c.snapshot_excluded;
      }
    }

    return {
      total,
      enviando,
      agendadas,
      ativasOuAgendadas: enviando + agendadas,
      concluidas,
      rascunhoOuProntas,
      contatosNaLista,
      excluidos,
      comListaPreparada,
    };
  }, [campanhas]);

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-elevated text-accent shadow-xs"
          >
            <Megaphone size={20} weight="duotone" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight text-text">{t("Campanhas")}</h1>
            <p className="mt-0.5 max-w-3xl text-sm text-muted-foreground">
              {t("Escolha o público, escreva a mensagem e acompanhe quem recebeu.")}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button variant="outline" asChild>
            <Link href="/app/campaigns/settings">
              <Gear size={16} aria-hidden="true" />
              <span>{t("Configuração")}</span>
            </Link>
          </Button>
          <Button asChild>
            <Link href="/app/campaigns/new">
              <Plus size={16} weight="bold" aria-hidden="true" />
              <span>{t("Nova campanha")}</span>
            </Link>
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-3.5 py-2.5 shadow-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <label
            className="inline-flex items-center gap-1.5 text-xs font-medium text-text-muted"
            htmlFor="filtro-status"
          >
            <Funnel size={14} aria-hidden="true" />
            {t("Situação")}
          </label>
          <select
            id="filtro-status"
            className="h-9 rounded-md border border-border bg-surface px-2.5 text-sm text-text transition-colors duration-150 ease-out hover:border-border-strong focus:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="">{t("Todas")}</option>
            {STATUS_DA_CAMPANHA.map((s) => (
              <option key={s} value={s}>
                {t(rotulo(s))}
              </option>
            ))}
          </select>
          {status !== "" && (
            <Button size="sm" variant="ghost" onClick={() => setStatus("")}>
              {t("Limpar filtro")}
            </Button>
          )}
        </div>
        {!q.isLoading && !q.isError && campanhas.length > 0 && (
          <span className="text-xs font-medium text-text-muted tabular-nums">
            {campanhas.length.toLocaleString(idioma)}{" "}
            {campanhas.length === 1 ? t("campanha") : t("campanhas")}
          </span>
        )}
      </div>

      {q.isLoading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="flex flex-col gap-2.5 rounded-lg border border-border bg-surface p-4 shadow-xs"
              >
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="h-7 w-20" />
                <Skeleton className="h-3 w-28" />
              </div>
            ))}
          </div>
          <div className="space-y-2">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        </div>
      ) : q.isError ? (
        <Card className="p-6 text-center">
          <p className="text-sm text-error-fg">{t("Erro ao carregar as campanhas.")}</p>
          <Button size="sm" variant="outline" className="mt-2" onClick={() => q.refetch()}>
            {t("Tentar novamente")}
          </Button>
        </Card>
      ) : campanhas.length === 0 ? (
        <Card className="p-2">
          <EmptyState
            icon={Megaphone}
            headline={t("Nenhuma campanha ainda.")}
            subcopy={t(
              "Uma campanha fala com uma lista de contatos que você escolhe, no ritmo do número — nunca em rajada.",
            )}
            primary={{ label: t("Nova campanha"), href: "/app/campaigns/new" }}
          />
        </Card>
      ) : (
        <>
          <section
            aria-label={t("Resumo das campanhas")}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
          >
            <KpiMetricCard
              label={t("Total de campanhas")}
              value={resumo.total.toLocaleString(idioma)}
              tone="accent"
              prominent
              icon={<Megaphone className="h-4 w-4" aria-hidden="true" />}
              hint={
                resumo.rascunhoOuProntas > 0
                  ? `${resumo.rascunhoOuProntas.toLocaleString(idioma)} ${t("em rascunho ou prontas")}`
                  : q.hasNextPage
                    ? t("Mais páginas disponíveis")
                    : t("Lista completa")
              }
            />
            <KpiMetricCard
              label={t("Ativas / Agendadas")}
              value={resumo.ativasOuAgendadas.toLocaleString(idioma)}
              tone={resumo.ativasOuAgendadas > 0 ? "info" : "default"}
              prominent
              icon={<PaperPlaneTilt className="h-4 w-4" aria-hidden="true" />}
              hint={`${resumo.enviando.toLocaleString(idioma)} ${t("enviando")} · ${resumo.agendadas.toLocaleString(idioma)} ${t("agendadas")}`}
            />
            <KpiMetricCard
              label={t("Concluídas")}
              value={resumo.concluidas.toLocaleString(idioma)}
              tone={resumo.concluidas > 0 ? "success" : "default"}
              prominent
              icon={<CheckCircle className="h-4 w-4" aria-hidden="true" />}
              hint={`${Math.round((resumo.concluidas / resumo.total) * 100)}% ${t("das exibidas")}`}
            />
            <KpiMetricCard
              label={t("Total de contatos na lista")}
              value={resumo.contatosNaLista.toLocaleString(idioma)}
              tone="default"
              prominent
              icon={<Users className="h-4 w-4" aria-hidden="true" />}
              hint={
                resumo.excluidos > 0
                  ? `${resumo.excluidos.toLocaleString(idioma)} ${t("fora da lista")}`
                  : `${resumo.comListaPreparada.toLocaleString(idioma)} ${t("de")} ${resumo.total.toLocaleString(idioma)} ${t("com lista preparada")}`
              }
            />
          </section>

          <Card className="divide-y divide-border overflow-hidden">
            {campanhas.map((c) => (
              <Link
                key={c.id}
                href={`/app/campaigns/${c.id}`}
                className="group flex flex-col gap-3 px-4 py-3.5 transition-[background-color,border-color,color] duration-150 ease-out hover:bg-surface-elevated/70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    aria-hidden="true"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-surface-elevated/70 text-text-muted transition-[border-color,color] duration-150 ease-out group-hover:border-border-strong group-hover:text-accent"
                  >
                    <Megaphone size={16} aria-hidden="true" />
                  </span>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <p className="truncate font-medium text-text transition-colors duration-150 ease-out group-hover:text-accent">
                        {c.name}
                      </p>
                      {c.message_mode === "template" && (
                        <span className="shrink-0 text-xs text-text-muted">
                          · {t("Modelo aprovado")}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                      {c.snapshot_eligible > 0 ? (
                        <span className="inline-flex items-center gap-1 font-medium text-text">
                          <Users size={12} className="text-text-muted" aria-hidden="true" />
                          {c.snapshot_eligible.toLocaleString(idioma)} {t("contatos na lista")}
                        </span>
                      ) : (
                        <span>{t("lista ainda não preparada")}</span>
                      )}
                      {c.snapshot_excluded > 0 && (
                        <span className="text-text-muted">
                          · {c.snapshot_excluded.toLocaleString(idioma)} {t("fora")}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
                  <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                    <Clock size={13} aria-hidden="true" />
                    {quando(c, t, idioma)}
                  </span>
                  <div className="flex items-center gap-2">
                    <EstadoDaCampanha status={c.status} />
                    <CaretRight
                      size={14}
                      aria-hidden="true"
                      className="text-text-muted transition-[transform,color] duration-150 ease-out group-hover:translate-x-0.5 group-hover:text-text"
                    />
                  </div>
                </div>
              </Link>
            ))}
          </Card>
          {q.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                onClick={() => q.fetchNextPage()}
                disabled={q.isFetchingNextPage}
              >
                {q.isFetchingNextPage ? t("Carregando…") : t("Carregar mais")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function rotulo(status: string): string {
  const mapa: Record<string, string> = {
    draft: "Rascunho",
    preparing: "Montando a lista",
    ready: "Pronta para iniciar",
    scheduled: "Agendada",
    running: "Enviando",
    paused: "Pausada",
    completed: "Concluída",
    cancelled: "Cancelada",
    failed: "Falhou",
  };
  return mapa[status] ?? status;
}

/** A data que importa depende do estado — mostrar "criada em" numa campanha que já terminou é ruído. */
function quando(
  c: { status: string; scheduled_at: string | null; started_at: string | null; completed_at: string | null; created_at: string },
  t: (s: string) => string,
  idioma: string,
): string {
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(idioma, { dateStyle: "short", timeStyle: "short" });
  if (c.status === "scheduled" && c.scheduled_at) return `${t("começa")} ${fmt(c.scheduled_at)}`;
  if (c.completed_at) return `${t("terminou")} ${fmt(c.completed_at)}`;
  if (c.started_at) return `${t("começou")} ${fmt(c.started_at)}`;
  return `${t("criada")} ${fmt(c.created_at)}`;
}
