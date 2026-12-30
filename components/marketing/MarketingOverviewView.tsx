"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import type { MarketingOverviewData, MarketingWorkspaceContext } from "@/app/app/marketing/_lib/types";
import { formatMarketingDateTime } from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { getNetworkLabel } from "@/lib/channels/marketing/contracts";
import {
  ArrowRight,
  CalendarBlank,
  CheckCircle,
  ClipboardText,
  Clock,
  Palette,
  PaperPlaneTilt,
  PlugsConnected,
  Plus,
  Warning,
} from "@/lib/ui/icons";

const POST_STATUS_LABELS = {
  draft: "Rascunho",
  review: "Em aprovação",
  changes_requested: "Ajustes solicitados",
  approved: "Aprovado",
  scheduled: "Agendado",
  publishing: "Publicando",
  published: "Publicado",
  partial: "Publicado parcialmente",
  failed: "Falha no envio",
  reconciling: "Em reconciliação",
  canceled: "Cancelado",
} as const;

export function MarketingOverviewView({
  ctx,
  overview,
}: {
  ctx: MarketingWorkspaceContext;
  overview: MarketingOverviewData;
}) {
  const t = useT();
  const localeTag = useTagDeIdioma();
  const tz = ctx.activeOrg.timezone;
  const health = ctx.operationalHealth;
  const router = useRouter();
  const cabecalho = (
    <>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Visão geral de Marketing")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Operação editorial multicanal com aprovações rastreáveis, agendamento em fuso IANA e reconciliação de entregas.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm">
            <Link href="/app/marketing/postagens?modo=nova">
              <Plus size={16} aria-hidden />
              <span>{t("Nova postagem")}</span>
            </Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href="/app/marketing/calendario">
              <CalendarBlank size={16} aria-hidden />
              <span>{t("Abrir calendário")}</span>
            </Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href="/app/marketing/contas">
              <PlugsConnected size={16} aria-hidden />
              <span>{t("Conectar conta")}</span>
            </Link>
          </Button>
          {ctx.estudioEnabled && (
            <Button asChild size="sm" variant="secondary">
              <Link href="/app/estudio">
                <Palette size={16} aria-hidden />
                <span>{t("Abrir Estúdio")}</span>
              </Link>
            </Button>
          )}
        </div>
      </header>

      {/* Alerta proativo de saúde do worker, fila ou contas desconectadas */}
      {health.issues.length > 0 ? (
        <section
          aria-label={t("Alertas operacionais da fila")}
          className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4"
        >
          <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Warning size={18} weight="fill" className="text-amber-600" aria-hidden />
            <span>{t("Atenção operacional na fila ou nas conexões")}</span>
          </div>
          <ul className="mt-3 space-y-2.5">
            {health.issues.map((issue) => (
              <li
                key={issue.code}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3.5 py-2.5 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-medium text-foreground">{issue.message}</p>
                  <p className="text-muted-foreground">{issue.action}</p>
                </div>
                <Button asChild size="sm" variant="outline" className="h-8 text-xs">
                  <Link
                    href={
                      issue.code === "invalid_connections"
                        ? "/app/marketing/contas"
                        : "/app/marketing/postagens?status=failed"
                    }
                  >
                    <span>{t("Resolver agora")}</span>
                    <ArrowRight size={14} aria-hidden />
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : overview.unavailable || overview.recorte ? null : (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-xs">
          <div className="flex items-center gap-2 text-muted-foreground">
            <CheckCircle size={16} weight="fill" className="text-emerald-600" aria-hidden />
            <span>
              {t("Fila editorial saudável e pronta para envios no fuso")} {tz}.
            </span>
          </div>
          <span className="text-muted-foreground">
            {overview.connectedDestinationsCount} {t("conta(s) social(is) autorizada(s) para esta empresa")}
          </span>
        </section>
      )}
    </>
  );

  if (overview.unavailable) {
    return (
      <div className="mx-auto flex max-w-7xl flex-col gap-6">
        {cabecalho}
        <section role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4 text-sm">
          <p>{t("Não foi possível confirmar as postagens e entregas. O resumo está indisponível.")}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => router.refresh()}>
            {t("Tentar novamente")}
          </Button>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      {cabecalho}
      {overview.recorte && (
        <section role="status" className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-4 text-sm">
          <span className="font-semibold">{t("Resumo parcial")}</span>
          <span>{overview.recorte.exibidas} {t("de")} {overview.recorte.total}.</span>
          <span>{t("Os indicadores e as listas consideram apenas as postagens atualizadas mais recentemente.")}</span>
        </section>
      )}

      {/* Cards de indicadores reais */}
      <section
        aria-label={t("Indicadores reais de publicação")}
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
      >
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">{t("Rascunhos")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
            {overview.kpis.drafts}
          </p>
          <Link
            href="/app/marketing/postagens?status=draft"
            className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <span>{t("Abrir rascunhos")}</span>
            <ArrowRight size={12} aria-hidden />
          </Link>
        </div>

        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Aguardando aprovação")}
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
            {overview.kpis.awaitingApproval}
          </p>
          <Link
            href="/app/marketing/aprovacoes"
            className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <span>{t("Revisar fila")}</span>
            <ArrowRight size={12} aria-hidden />
          </Link>
        </div>

        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">{t("Agendados")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
            {overview.kpis.scheduled}
          </p>
          <Link
            href="/app/marketing/calendario"
            className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <span>{t("Ver calendário")}</span>
            <ArrowRight size={12} aria-hidden />
          </Link>
        </div>

        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Publicados (30 dias)")}
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
            {overview.kpis.publishedLast30d}
          </p>
          <Link
            href="/app/marketing/desempenho"
            className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <span>{t("Analisar métricas")}</span>
            <ArrowRight size={12} aria-hidden />
          </Link>
        </div>

        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Falhas / Atenção")}
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">
            {overview.kpis.failedOrAttention}
          </p>
          <Link
            href="/app/marketing/postagens?status=failed"
            className="mt-2 inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <span>{t("Inspecionar entregas")}</span>
            <ArrowRight size={12} aria-hidden />
          </Link>
        </div>
      </section>

      {overview.connectedDestinationsCount === 0 && (
        <section className="rounded-xl border border-dashed bg-card p-6">
          <h2 className="text-base font-semibold text-foreground">
            {t("Nenhuma conta social autorizada ainda")}
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t(
              "Conecte um provedor em Contas e integrações e habilite as páginas ou perfis autorizados para esta empresa antes de publicar.",
            )}
          </p>
          <div className="mt-4">
            <Button asChild size="sm">
              <Link href="/app/marketing/contas">{t("Conectar conta social")}</Link>
            </Button>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Próximas publicações na linha do tempo */}
        <section className="rounded-xl border bg-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <PaperPlaneTilt size={18} className="text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-foreground">
                {t("Próximas publicações na linha do tempo")}
              </h2>
            </div>
            <Link
              href="/app/marketing/calendario"
              className="text-xs font-medium text-primary hover:underline"
            >
              {t("Ver agenda completa")}
            </Link>
          </div>

          {overview.upcomingPosts.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed p-6 text-center">
              <p className="text-sm font-medium text-foreground">
                {overview.recorte
                  ? t("Nenhuma publicação agendada neste recorte.")
                  : t("Nenhuma publicação agendada para os próximos dias")}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("Crie uma nova postagem ou organize pautas e datas sazonais no calendário.")}
              </p>
              <div className="mt-4 flex justify-center gap-2">
                <Button asChild size="sm">
                  <Link href="/app/marketing/postagens?modo=nova">{t("Nova postagem")}</Link>
                </Button>
                <Button asChild size="sm" variant="outline">
                  <Link href="/app/marketing/calendario">{t("Planejar no calendário")}</Link>
                </Button>
              </div>
            </div>
          ) : (
            <ul className="mt-4 divide-y">
              {overview.upcomingPosts.map((post) => {
                const statusKey = (
                  post.status in POST_STATUS_LABELS ? post.status : "scheduled"
                ) as keyof typeof POST_STATUS_LABELS;
                return (
                  <li key={post.id} className="flex flex-col gap-1.5 py-3 first:pt-0 last:pb-0">
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        href={`/app/marketing/postagens?editar=${post.id}`}
                        className="font-medium text-sm text-foreground hover:text-primary hover:underline"
                      >
                        {post.title}
                      </Link>
                      <Badge variant="outline" className="shrink-0 text-[11px]">
                        {t(POST_STATUS_LABELS[statusKey])}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <Clock size={13} aria-hidden />
                        {formatMarketingDateTime(
                          post.scheduledAt,
                          localeTag,
                          post.scheduledTimezone || tz,
                        )}{" "}
                        ({post.scheduledTimezone || tz})
                      </span>
                      {post.brandName && <Badge variant="secondary">{post.brandName}</Badge>}
                      {post.targets.map((tg) => (
                        <Badge
                          key={`${tg.connection_id}:${tg.destination_id}`}
                          variant="outline"
                          className="text-[10px]"
                        >
                          {getNetworkLabel(tg.platform)}
                        </Badge>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Pendências de aprovação */}
        <section className="rounded-xl border bg-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClipboardText size={18} className="text-primary" aria-hidden />
              <h2 className="text-base font-semibold text-foreground">
                {t("Pendências de aprovação editorial")}
              </h2>
            </div>
            <Link
              href="/app/marketing/aprovacoes"
              className="text-xs font-medium text-primary hover:underline"
            >
              {t("Abrir fila de revisão")}
            </Link>
          </div>

          {overview.pendingApprovals.length === 0 ? (
            <div className="mt-4 rounded-lg border border-dashed p-6 text-center">
              <p className="text-sm font-medium text-foreground">
                {overview.recorte
                  ? t("Nenhuma aprovação pendente neste recorte.")
                  : t("Nenhuma peça aguardando aprovação no momento")}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {t(
                  "Quando um redator ou gestor enviar uma versão para revisão, ela aparecerá aqui com diff completo.",
                )}
              </p>
              <div className="mt-4">
                <Button asChild size="sm" variant="outline">
                  <Link href="/app/marketing/aprovacoes">{t("Ir para Aprovações")}</Link>
                </Button>
              </div>
            </div>
          ) : (
            <ul className="mt-4 divide-y">
              {overview.pendingApprovals.map((post) => {
                const statusKey = (
                  post.status in POST_STATUS_LABELS ? post.status : "review"
                ) as keyof typeof POST_STATUS_LABELS;
                return (
                  <li key={post.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {post.title}{" "}
                        <span className="font-mono text-xs text-muted-foreground">
                          v{post.revision}
                        </span>
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t(POST_STATUS_LABELS[statusKey])}
                        {post.dueAt
                          ? ` · ${t("Prazo:")} ${formatMarketingDateTime(post.dueAt, localeTag, tz)}`
                          : ""}
                      </p>
                    </div>
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/app/marketing/aprovacoes?post=${post.id}`}>
                        {t("Revisar")}
                      </Link>
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
