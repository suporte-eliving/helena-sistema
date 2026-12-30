"use client";

import { copyToClipboard as copyText } from "@/lib/clipboard";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

import type {
  MarketingApprovalLinkRecord,
  MarketingPostCommentRecord,
  MarketingPostRecord,
  MarketingVersionRecord,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import {
  addMarketingPostCommentAction,
  createExternalApprovalLinkAction,
  revokeExternalApprovalLinkAction,
  transitionMarketingPostWorkflowAction,
} from "@/app/app/marketing/workflow-actions";
import { formatMarketingDateTime } from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { getNetworkLabel, getProviderTitle } from "@/lib/channels/marketing/contracts";
import {
  ArrowSquareOut,
  ChatCircle,
  Check,
  CheckCircle,
  Clock,
  ClockCounterClockwise,
  Copy,
  FileText,
  LinkIcon,
  ListChecks,
  MagnifyingGlass,
  PencilSimple,
  ShieldCheck,
  VideoCamera,
  Warning,
  XCircle,
} from "@/lib/ui/icons";
import { resolveEffectiveTargetPayload } from "@/lib/channels/marketing/workflow-model";
import { cn } from "@/lib/utils";

type QueueFilter = "all" | "review" | "changes_requested" | "approved";

const STATUS_LABELS: Record<string, string> = {
  draft: "Rascunho",
  review: "Aguardando aprovação",
  changes_requested: "Ajustes solicitados",
  approved: "Aprovada",
  scheduled: "Agendada",
  published: "Publicada",
};

interface NewlyGeneratedLinkState {
  postId: string;
  linkId: string;
  publicUrl: string;
  expiresAt: string;
  revision: number;
  reviewerLabel: string;
}

export function MarketingApprovalsView({
  ctx,
  posts,
  versionsByPost,
  commentsByPost,
  linksByPost,
  initialPostId,
  renderedAtIso,
  page,
  pages,
  unavailable,
}: {
  ctx: MarketingWorkspaceContext;
  posts: MarketingPostRecord[];
  versionsByPost: Record<string, MarketingVersionRecord[]>;
  commentsByPost: Record<string, MarketingPostCommentRecord[]>;
  linksByPost: Record<string, MarketingApprovalLinkRecord[]>;
  initialPostId: string | null;
  renderedAtIso: string;
  page: number;
  pages: number;
  unavailable: boolean;
}) {
  const t = useT();
  const tipoDeMidia = {
    image: t("Imagem"),
    video: t("Vídeo"),
    document: t("Documento"),
  };
  const localeTag = useTagDeIdioma();
  const router = useRouter();
  const tz = ctx.activeOrg.timezone;
  const referenceNowMs = Date.parse(renderedAtIso);

  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selection, setSelection] = useState(() => {
    const initial = initialPostId == null ? posts[0] : posts.find((post) => post.id === initialPostId);
    return initial ? { id: initial.id, revision: initial.revision } : null;
  });

  function pageHref(next: number) {
    const params = new URLSearchParams({ pagina: String(next) });
    if (ctx.selectedBrandId) params.set("marca", ctx.selectedBrandId);
    if (ctx.consolidatedMode) params.set("consolidado", "1");
    return `/app/marketing/aprovacoes?${params.toString()}`;
  }

  const [decisionReason, setDecisionReason] = useState("");
  const [commentBody, setCommentBody] = useState("");
  const [commentRevisionFilter, setCommentRevisionFilter] = useState<"all" | "current">("all");
  const [reviewerLabel, setReviewerLabel] = useState("");
  const [expiresInDays, setExpiresInDays] = useState<number>(7);
  const [expandedVersionId, setExpandedVersionId] = useState<string | null>(null);

  const [generatedLink, setGeneratedLink] = useState<NewlyGeneratedLinkState | null>(null);
  const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const counts = useMemo(() => {
    let review = 0;
    let changesRequested = 0;
    let approved = 0;
    for (const p of posts) {
      if (p.status === "review") review += 1;
      else if (p.status === "changes_requested") changesRequested += 1;
      else if (p.status === "approved") approved += 1;
    }
    return {
      total: posts.length,
      review,
      changesRequested,
      approved,
    };
  }, [posts]);

  const filteredPosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return posts.filter((post) => {
      if (queueFilter !== "all" && post.status !== queueFilter) return false;
      if (!q) return true;
      return (
        post.title.toLowerCase().includes(q) ||
        post.content.toLowerCase().includes(q) ||
        (post.brandName?.toLowerCase().includes(q) ?? false) ||
        (post.campaignName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [posts, queueFilter, searchQuery]);

  const selectedPost = filteredPosts.find((post) => post.id === selection?.id);
  const activePost = !unavailable && selectedPost?.organizationId === ctx.activeOrg.id &&
    selectedPost.revision === selection?.revision ? selectedPost : null;

  const [fotos, setFotos] = useState<Record<string, "carregada" | "erro">>({});
  const variantes = useMemo(() => {
    if (!activePost) return [];
    if (!activePost.targets.length) return [{
      target: null, title: activePost.title, content: activePost.content, mediaItems: activePost.mediaItems,
      altText: null, firstComment: null, linkUrl: null, privacyLevel: null, youtubeVisibility: null,
    }];
    // A mesma prioridade de conta, destino e rede aplicada no momento da entrega.
    const draft = {
      title: activePost.title, content: activePost.content, targets: activePost.targets,
      media_items: activePost.mediaItems, target_overrides: activePost.targetOverrides,
    };
    return activePost.targets.map((target) => ({ target, ...resolveEffectiveTargetPayload(draft, target) }));
  }, [activePost]);
  const chaveFoto = (url: string) => JSON.stringify([activePost?.id, activePost?.revision, url]);
  function estadoFoto(url: string, estado: "carregada" | "erro") {
    const chave = chaveFoto(url);
    setFotos((prev) => prev[chave] === estado ? prev : { ...prev, [chave]: estado });
  }
  // A foto do HTML inicial pode terminar de carregar antes de o React escutar load.
  // Confirme a origem realmente selecionada, sem transformar uma resposta quebrada em aprovação.
  function conferirFotoMontada(img: HTMLImageElement | null, url: string) {
    if (
      !img?.complete || !img.currentSrc || img.currentSrc !== img.src ||
      img.getAttribute("src") !== url || fotos[chaveFoto(url)] !== undefined
    ) return;
    estadoFoto(url, img.naturalWidth > 0 && img.naturalHeight > 0 ? "carregada" : "erro");
  }
  const anexos = variantes.flatMap((variante) => variante.mediaItems);
  const midiaIndisponivel = anexos.some((item) =>
    !item.url || (item.type === "image" && fotos[chaveFoto(item.url)] === "erro"));
  const previaPendente = midiaIndisponivel || anexos.some((item) =>
    item.type === "image" && item.url && fotos[chaveFoto(item.url)] !== "carregada");

  const activeVersions = useMemo(
    () => (activePost ? (versionsByPost[activePost.id] ?? []) : []),
    [activePost, versionsByPost],
  );

  const activeComments = useMemo(() => {
    if (!activePost) return [];
    const list = commentsByPost[activePost.id] ?? [];
    if (commentRevisionFilter === "current") {
      return list.filter((c) => c.revision === activePost.revision);
    }
    return list;
  }, [activePost, commentsByPost, commentRevisionFilter]);

  const activeLinks = useMemo(
    () => (activePost ? (linksByPost[activePost.id] ?? []) : []),
    [activePost, linksByPost],
  );

  const hasPriorInvalidatedApproval = useMemo(() => {
    if (!activePost) return false;
    if (
      activePost.approvedRevision !== null &&
      activePost.approvedRevision !== activePost.revision
    ) {
      return true;
    }
    if (activePost.approvedRevision === null && activePost.revision > 1) {
      const hadApprovedOldLink = activeLinks.some(
        (lnk) => lnk.decision === "approved" && lnk.revision < activePost.revision,
      );
      const hasOutdatedActiveLinks = activeLinks.some(
        (lnk) => !lnk.revokedAt && !lnk.decidedAt && lnk.revision < activePost.revision,
      );
      return hadApprovedOldLink || hasOutdatedActiveLinks;
    }
    return false;
  }, [activePost, activeLinks]);

  function selectPost(post: MarketingPostRecord) {
    setSelection({ id: post.id, revision: post.revision });
    setCommentBody("");
    setReviewerLabel("");
    setGeneratedLink(null);
    setExpandedVersionId(null);
    setFeedback(null);
    setDecisionReason("");
  }

  function handleDecision(operation: "approve" | "request_changes") {
    if (!activePost || (operation === "approve" && previaPendente)) return;
    setFeedback(null);

    const trimmedReason = decisionReason.trim();
    if (operation === "request_changes" && trimmedReason.length < 3) {
      setFeedback({
        kind: "error",
        text: t("Informe a justificativa dos ajustes solicitados (mínimo de 3 caracteres)."),
      });
      return;
    }

    startTransition(async () => {
      const res = await transitionMarketingPostWorkflowAction({
        postId: activePost.id,
        expectedRevision: activePost.revision,
        operation,
        reason: trimmedReason || undefined,
      });

      if (!res.ok) {
        setFeedback({ kind: "error", text: t(res.error) });
        return;
      }

      if (operation === "approve" && trimmedReason.length > 0) {
        await addMarketingPostCommentAction({
          postId: activePost.id,
          expectedRevision: activePost.revision,
          body: `[Aprovação v${activePost.revision}] ${trimmedReason}`,
        });
      }

      setDecisionReason("");
      setFeedback({
        kind: "ok",
        text:
          operation === "approve"
            ? t("Revisão v{rev} aprovada e liberada para agendamento.").replace(
                "{rev}",
                String(activePost.revision),
              )
            : t("Ajustes solicitados registrados na revisão v{rev}.").replace(
                "{rev}",
                String(activePost.revision),
              ),
      });
      router.refresh();
    });
  }

  function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!activePost) return;
    const text = commentBody.trim();
    if (!text) {
      setFeedback({ kind: "error", text: t("Escreva um comentário antes de enviar.") });
      return;
    }

    setFeedback(null);
    startTransition(async () => {
      const res = await addMarketingPostCommentAction({
        postId: activePost.id,
        expectedRevision: activePost.revision,
        body: text,
      });
      if (!res.ok) {
        setFeedback({ kind: "error", text: t(res.error) });
        return;
      }
      setCommentBody("");
      setFeedback({ kind: "ok", text: t("Comentário registrado na revisão atual.") });
      router.refresh();
    });
  }

  function handleCreateExternalLink(e: React.FormEvent) {
    e.preventDefault();
    if (!activePost) return;
    setFeedback(null);

    const safeDays = Math.min(Math.max(Math.round(expiresInDays) || 7, 1), 30);

    startTransition(async () => {
      const res = await createExternalApprovalLinkAction({
        postId: activePost.id,
        expectedRevision: activePost.revision,
        reviewerLabel: reviewerLabel.trim() || undefined,
        expiresInDays: safeDays,
      });

      if (!res.ok) {
        setFeedback({ kind: "error", text: t(res.error) });
        return;
      }

      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const publicUrl = `${origin}/aprovacao/marketing/${res.data.token}`;

      setGeneratedLink({
        postId: activePost.id,
        linkId: res.data.linkId,
        publicUrl,
        expiresAt: res.data.expiresAt,
        revision: res.data.revision,
        reviewerLabel: reviewerLabel.trim() || t("Aprovador externo"),
      });
      setReviewerLabel("");
      setFeedback({
        kind: "ok",
        text: t("Link externo criado para a revisão atual. Copie o endereço abaixo para compartilhar."),
      });
      router.refresh();
    });
  }

  function handleRevokeLink(linkId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await revokeExternalApprovalLinkAction({ linkId });
      if (!res.ok) {
        setFeedback({ kind: "error", text: t(res.error) });
        return;
      }
      if (generatedLink?.linkId === linkId) {
        setGeneratedLink(null);
      }
      setFeedback({ kind: "ok", text: t("Link externo revogado com sucesso.") });
      router.refresh();
    });
  }

  async function copyToClipboard(text: string, idKey: string) {
    try {
      if (!(await copyText(text))) throw new Error("clipboard_unavailable");
      setCopiedLinkId(idKey);
      setTimeout(() => {
        setCopiedLinkId((prev) => (prev === idKey ? null : prev));
      }, 2500);
    } catch {
      setFeedback({
        kind: "error",
        text: t("Não foi possível copiar automaticamente. Selecione e copie o endereço exibido."),
      });
    }
  }

  return (
    <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Aprovações editoriais")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Validação interna e aprovação externa sem login vinculadas criptograficamente à revisão exata da peça.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href="/app/marketing/postagens">
              <PencilSimple size={16} aria-hidden />
              <span>{t("Ir para Postagens")}</span>
            </Link>
          </Button>
        </div>
      </header>

      {/* Indicadores reais da fila */}
      <section
        aria-label={t("Resumo da fila de aprovação")}
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
      >
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">{t("Total na bancada")}</p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-foreground">{counts.total}</p>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Aguardando aprovação")}
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-amber-600">{counts.review}</p>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Ajustes solicitados")}
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-destructive">
            {counts.changesRequested}
          </p>
        </div>
        <div className="rounded-xl border bg-card p-4">
          <p className="text-xs font-medium text-muted-foreground">
            {t("Revisões aprovadas")}
          </p>
          <p className="mt-2 text-2xl font-semibold tabular-nums text-emerald-600">
            {counts.approved}
          </p>
        </div>
      </section>

      {/* Barra de filtro e busca */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("Filtrar por etapa")}>
          {(
            [
              { id: "all", label: t("Todas"), count: counts.total },
              { id: "review", label: t("Em aprovação"), count: counts.review },
              { id: "changes_requested", label: t("Ajustes"), count: counts.changesRequested },
              { id: "approved", label: t("Aprovadas"), count: counts.approved },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setQueueFilter(tab.id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                queueFilter === tab.id
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <span>{tab.label}</span>
              <span
                className={cn(
                  "rounded-full px-1.5 py-0.5 text-[11px] tabular-nums",
                  queueFilter === tab.id ? "bg-primary-foreground/20" : "bg-background",
                )}
              >
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <MagnifyingGlass
            size={15}
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("Buscar por título, legenda ou marca...")}
            aria-label={t("Buscar postagem na fila de aprovação")}
            className="h-9 pl-9 text-xs"
          />
        </div>
      </section>

      {unavailable && (
        <div role="alert" className="flex items-center gap-3">
          {t("Não foi possível carregar a fila de aprovação.")}
          <Button type="button" onClick={() => router.refresh()}>{t("Tentar novamente")}</Button>
        </div>
      )}
      {!unavailable && !activePost && (initialPostId != null || selection || posts.length > 0) && (
        <p role="alert">
          {selectedPost && selectedPost.organizationId !== ctx.activeOrg.id
            ? t("Troque para a empresa desta postagem antes de revisar.")
            : t("A revisão selecionada está indisponível. Escolha uma postagem da lista para continuar.")}
        </p>
      )}
      {!unavailable && (pages > 1 || page > 1) && (
        <nav className="flex flex-wrap items-center gap-4 text-sm" aria-label={t("Páginas da fila de aprovação")}>
          {page > 1 && <Link href={pageHref(page - 1)}>{t("Anterior")}</Link>}
          <span>{t("Página")} {page} / {Math.max(1, pages)}</span>
          {page < pages && <Link href={pageHref(page + 1)}>{t("Próxima")}</Link>}
          <span>{t("Os filtros e totais se referem à página exibida.")}</span>
        </nav>
      )}
      {feedback ? (
        <div
          role={feedback.kind === "error" ? "alert" : "status"}
          className={cn(
            "flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm",
            feedback.kind === "error"
              ? "border-destructive/40 bg-destructive/10 text-destructive"
              : "border-emerald-500/40 bg-emerald-500/10 text-foreground",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            {feedback.kind === "error" ? (
              <Warning size={18} className="shrink-0" aria-hidden />
            ) : (
              <CheckCircle size={18} className="shrink-0 text-emerald-600" aria-hidden />
            )}
            <span className="break-words">{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="shrink-0 rounded-md px-2 py-1 text-xs underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("Fechar")}
          </button>
        </div>
      ) : null}

      {unavailable ? null : filteredPosts.length === 0 ? (
        <section className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-card px-6 py-14 text-center">
          <ListChecks size={36} className="text-muted-foreground" aria-hidden />
          <h2 className="mt-3 text-base font-semibold text-foreground">
            {posts.length === 0
              ? t("Nenhuma peça pendente ou em fluxo de aprovação")
              : t("Nenhuma postagem encontrada para este filtro")}
          </h2>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            {posts.length === 0
              ? t(
                  "Quando uma postagem for enviada para revisão editorial, ela aparecerá aqui com histórico completo de versões e opção de link externo.",
                )
              : t("Altere os filtros de status ou limpe a busca para visualizar as demais peças.")}
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            {posts.length === 0 ? (
              <Button asChild size="sm">
                <Link href="/app/marketing/postagens?modo=nova">{t("Criar nova postagem")}</Link>
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setQueueFilter("all");
                  setSearchQuery("");
                }}
              >
                {t("Limpar filtros")}
              </Button>
            )}
          </div>
        </section>
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Coluna esquerda: Fila de revisão interna */}
          <aside
            aria-label={t("Fila de postagens para revisão")}
            className="min-w-0 space-y-2.5 lg:col-span-4"
          >
            {filteredPosts.map((post) => {
              const isSelected = activePost?.id === post.id;
              const isCurrentApproved =
                post.approvedRevision !== null && post.approvedRevision === post.revision;
              const postCommentsCount = (commentsByPost[post.id] ?? []).length;
              const postLinksCount = (linksByPost[post.id] ?? []).filter(
                (l) => !l.revokedAt,
              ).length;

              return (
                <button
                  key={post.id}
                  type="button"
                  onClick={() => selectPost(post)}
                  disabled={isPending}
                  className={cn(
                    "w-full rounded-xl border p-3.5 text-left transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                    isSelected
                      ? "border-primary bg-primary/5 shadow-xs"
                      : "bg-card hover:bg-muted/40",
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge
                      variant={
                        post.status === "approved"
                          ? "secondary"
                          : post.status === "changes_requested"
                            ? "destructive"
                            : "outline"
                      }
                      className="text-[11px]"
                    >
                      {STATUS_LABELS[post.status] ?? post.status}
                    </Badge>
                    <span className="font-mono text-xs text-muted-foreground">
                      v{post.revision}
                      {isCurrentApproved ? ` ✓` : ""}
                    </span>
                  </div>

                  <p className="mt-2 line-clamp-2 break-words text-sm font-semibold text-foreground">
                    {post.title || t("Postagem sem título")}
                  </p>

                  <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
                    {post.content || t("Peça visual sem texto de legenda.")}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    {ctx.consolidatedMode ? (
                      <span className="rounded-md bg-muted px-1.5 py-0.5 font-medium text-foreground">
                        {post.organizationName}
                      </span>
                    ) : null}
                    {post.brandName ? <span>{post.brandName}</span> : null}
                    {post.scheduledAt ? (
                      <span className="inline-flex items-center gap-1">
                        <Clock size={12} aria-hidden />
                        {formatMarketingDateTime(
                          post.scheduledAt,
                          localeTag,
                          post.scheduledTimezone || tz,
                        )}
                      </span>
                    ) : null}
                    {postCommentsCount > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <ChatCircle size={12} aria-hidden />
                        {postCommentsCount}
                      </span>
                    ) : null}
                    {postLinksCount > 0 ? (
                      <span className="inline-flex items-center gap-1">
                        <LinkIcon size={12} aria-hidden />
                        {postLinksCount}
                      </span>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </aside>

          {/* Coluna direita: Inspeção detalhada, decisão, links externos, versões e comentários */}
          {activePost ? (
            <div className="min-w-0 space-y-6 lg:col-span-8">
              {/* Banner de estado da revisão e regra de invalidação por edição */}
              {activePost.approvedRevision === activePost.revision ? (
                <section className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <ShieldCheck
                        size={20}
                        weight="fill"
                        className="mt-0.5 shrink-0 text-emerald-600"
                        aria-hidden
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-foreground">
                          {t("Revisão v{rev} aprovada e vigente").replace(
                            "{rev}",
                            String(activePost.revision),
                          )}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {t(
                            "Atenção: qualquer nova edição no texto, nas mídias ou nos destinos criará uma nova revisão e invalidará automaticamente esta aprovação e seus links externos.",
                          )}
                        </p>
                      </div>
                    </div>
                    <Button asChild size="sm" variant="outline" className="shrink-0">
                      <Link href={`/app/marketing/postagens?editar=${activePost.id}`}>
                        {t("Agendar ou editar")}
                      </Link>
                    </Button>
                  </div>
                </section>
              ) : hasPriorInvalidatedApproval ? (
                <section className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4">
                  <div className="flex items-start gap-2.5">
                    <Warning
                      size={20}
                      weight="fill"
                      className="mt-0.5 shrink-0 text-amber-600"
                      aria-hidden
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-foreground">
                        {t(
                          "Aprovação anterior invalidada — peça editada na revisão v{rev}",
                        ).replace("{rev}", String(activePost.revision))}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {t(
                          "O conteúdo foi modificado após uma revisão anterior. Links públicos emitidos para revisões antigas foram bloqueados automaticamente e esta versão exige nova aprovação.",
                        )}
                      </p>
                    </div>
                  </div>
                </section>
              ) : null}

              {activePost.status === "changes_requested" && activePost.rejectionReason ? (
                <section className="rounded-xl border border-destructive/40 bg-destructive/5 p-4">
                  <div className="flex items-start gap-2.5">
                    <XCircle
                      size={19}
                      weight="fill"
                      className="mt-0.5 shrink-0 text-destructive"
                      aria-hidden
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold uppercase tracking-wide text-destructive">
                        {t("Ajustes solicitados na revisão")}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">
                        {activePost.rejectionReason}
                      </p>
                    </div>
                  </div>
                </section>
              ) : null}

              {/* Cartão principal: Prévia completa de texto, canais e mídias */}
              <section className="rounded-xl border bg-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="font-mono text-xs">
                        {t("Revisão atual v{rev}").replace("{rev}", String(activePost.revision))}
                      </Badge>
                      <Badge
                        variant={
                          activePost.status === "approved"
                            ? "secondary"
                            : activePost.status === "changes_requested"
                              ? "destructive"
                              : "default"
                        }
                      >
                        {STATUS_LABELS[activePost.status] ?? activePost.status}
                      </Badge>
                      {activePost.brandName ? (
                        <Badge variant="outline">{activePost.brandName}</Badge>
                      ) : null}
                      {activePost.campaignName ? (
                        <Badge variant="outline">{activePost.campaignName}</Badge>
                      ) : null}
                    </div>
                    <h2 className="break-words text-lg font-semibold text-foreground">
                      {activePost.title || t("Postagem sem título")}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>
                        {t("Programação:")}{" "}
                        <strong className="font-medium text-foreground">
                          {activePost.scheduledAt
                            ? `${formatMarketingDateTime(activePost.scheduledAt, localeTag, activePost.scheduledTimezone || tz)} (${activePost.scheduledTimezone || tz})`
                            : t("A definir após aprovação")}
                        </strong>
                      </span>
                      {activePost.assigneeName ? (
                        <span>
                          {t("Responsável:")}{" "}
                          <strong className="font-medium text-foreground">
                            {activePost.assigneeName}
                          </strong>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <Button asChild size="sm" variant="outline">
                    <Link href={`/app/marketing/postagens?editar=${activePost.id}`}>
                      <PencilSimple size={15} aria-hidden />
                      <span>{t("Abrir no editor")}</span>
                    </Link>
                  </Button>
                </div>

                {variantes.map((variante) => (
                  <section
                    key={variante.target ? `${variante.target.connection_id}:${variante.target.destination_id}` : "geral"}
                    className="mt-5 min-w-0 border-t pt-4"
                  >
                    {variante.target ? (
                      <h4 className="break-words text-sm font-semibold">
                        {getNetworkLabel(variante.target.platform)} · {variante.target.destination_id}
                        {variante.target.content_type ? ` · ${variante.target.content_type.toUpperCase()}` : ""}
                        {variante.target.provider ? ` (${getProviderTitle(variante.target.provider)})` : ""}
                      </h4>
                    ) : (
                      <p className="text-xs text-muted-foreground">{t("Nenhuma conta de destino vinculada ainda.")}</p>
                    )}
                    {variante.title !== activePost.title && <p className="mt-2 break-words font-semibold">{variante.title}</p>}
                    {/* Prévia do texto */}
                    <div className="mt-5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                          {t("Texto da publicação")}
                        </p>
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {variante.content.length} {t("caracteres")}
                        </span>
                      </div>
                      <div className="mt-2 whitespace-pre-wrap break-words rounded-lg border bg-muted/30 p-4 text-sm leading-relaxed text-foreground">
                        {variante.content.trim()
                          ? variante.content
                          : t("Sem texto de legenda nesta postagem.")}
                      </div>
                    </div>

                    {variante.firstComment && (
                      <p className="mt-2 whitespace-pre-wrap break-words text-sm">
                        <strong>{t("Primeiro comentário")}</strong> {variante.firstComment}
                      </p>
                    )}
                    {variante.altText && <p className="mt-2 break-words text-sm"><strong>{t("Texto alternativo")}</strong> {variante.altText}</p>}
                    {variante.linkUrl && <p className="mt-2 break-all text-sm">{variante.linkUrl}</p>}
                    {(variante.privacyLevel || variante.youtubeVisibility) && (
                      <p className="mt-2 text-sm">{t("Visibilidade")} · {variante.privacyLevel ?? variante.youtubeVisibility}</p>
                    )}
                    <div className="mt-5">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {t("Mídias anexadas")} ({variante.mediaItems.length})
                      </p>
                      {variante.mediaItems.length === 0 ? (
                        <p className="mt-2 rounded-lg border border-dashed px-3.5 py-4 text-xs text-muted-foreground">
                          {t("Nenhuma mídia anexada a esta revisão.")}
                        </p>
                      ) : (
                        <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {variante.mediaItems.map((media, idx) => (
                            <div
                              key={`${media.asset_id ?? idx}-${idx}`}
                              className="overflow-hidden rounded-lg border bg-muted/20"
                            >
                              {media.type === "video" && media.url ? (
                                <video
                                  src={media.url}
                                  poster={media.cover_url ?? undefined}
                                  controls
                                  preload="metadata"
                                  className="h-56 w-full bg-black object-contain"
                                />
                              ) : media.type === "image" && media.url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  key={chaveFoto(media.url)}
                                  ref={(img) => { if (media.url) conferirFotoMontada(img, media.url); }}
                                  src={media.url}
                                  alt={(variante.mediaItems.length === 1 ? variante.altText : null) || media.alt_text || variante.title || t("Mídia da postagem")}
                                  onLoad={() => { if (media.url) estadoFoto(media.url, "carregada"); }}
                                  onError={() => { if (media.url) estadoFoto(media.url, "erro"); }}
                                  loading="lazy"
                                  className="h-56 w-full bg-muted object-contain"
                                />
                              ) : (
                                <div className="flex h-40 flex-col items-center justify-center gap-2 p-4 text-center">
                                  {media.type === "video" ? (
                                    <VideoCamera size={26} className="text-muted-foreground" aria-hidden />
                                  ) : (
                                    <FileText size={26} className="text-muted-foreground" aria-hidden />
                                  )}
                                  <span className="text-xs font-medium text-foreground">
                                    {media.type === "document"
                                      ? t("Documento / PDF")
                                      : media.estudio_export_ref
                                        ? t("Exportação do Estúdio ({ref})").replace(
                                            "{ref}",
                                            media.estudio_export_ref,
                                          )
                                        : t("Mídia vinculada")}
                                  </span>
                                  {media.url ? (
                                    <a
                                      href={media.url}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inline-flex items-center gap-1 text-xs font-medium text-primary underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                                    >
                                      <span>{t("Abrir arquivo")}</span>
                                      <ArrowSquareOut size={13} aria-hidden />
                                    </a>
                                  ) : null}
                                </div>
                              )}

                              <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 text-[11px] text-muted-foreground">
                                <span className="uppercase">{tipoDeMidia[media.type]}</span>
                                <span>
                                  {media.width && media.height ? `${media.width}×${media.height}` : ""}
                                  {media.duration_seconds
                                    ? ` · ${Math.round(media.duration_seconds)}s`
                                    : ""}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </section>
                ))}

                {/* Painel de decisão editorial interna */}
                <div className="mt-6 rounded-xl border bg-muted/20 p-4">
                  <h3 className="text-sm font-semibold text-foreground">
                    {t("Decisão editorial interna — Revisão v{rev}").replace(
                      "{rev}",
                      String(activePost.revision),
                    )}
                  </h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {t(
                      "Registre sua aprovação para liberar o agendamento ou devolva para ajustes com orientação clara para quem redigiu.",
                    )}
                  </p>

                  <div className="mt-3 space-y-2">
                    <Label htmlFor="approval-decision-reason" className="text-xs">
                      {t("Parecer ou justificativa (obrigatório ao solicitar ajustes)")}
                    </Label>
                    <Textarea
                      id="approval-decision-reason"
                      value={decisionReason}
                      onChange={(e) => setDecisionReason(e.target.value)}
                      rows={3}
                      placeholder={t(
                        "Ex.: Ajustar a chamada final e substituir a segunda imagem pela versão vertical...",
                      )}
                      className="text-sm"
                    />
                  </div>

                  {previaPendente && (
                    <p role="status" className="mt-3 text-sm">
                      {midiaIndisponivel
                        ? t("Há mídia indisponível nesta revisão. Recarregue a página ou solicite ajustes.")
                        : t("Aguarde o carregamento das fotos antes de aprovar.")}
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-2.5">
                    <Button
                      type="button"
                      size="sm"
                      disabled={isPending || previaPendente}
                      onClick={() => handleDecision("approve")}
                    >
                      <Check size={16} aria-hidden />
                      <span>
                        {t("Aprovar revisão v{rev}").replace("{rev}", String(activePost.revision))}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={isPending}
                      onClick={() => handleDecision("request_changes")}
                    >
                      <XCircle size={16} aria-hidden />
                      <span>{t("Solicitar ajustes")}</span>
                    </Button>
                  </div>
                </div>
              </section>

              {/* Geração e controle de links externos de aprovação sem login */}
              <section className="rounded-xl border bg-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
                      <LinkIcon size={18} aria-hidden />
                      <span>{t("Link externo de aprovação (sem login)")}</span>
                    </h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {t(
                        "Compartilhe com clientes ou aprovadores externos. O link vale apenas para a revisão atual e expira automaticamente.",
                      )}
                    </p>
                  </div>
                </div>

                <form
                  onSubmit={handleCreateExternalLink}
                  className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end"
                >
                  <div className="space-y-1.5 sm:col-span-6">
                    <Label htmlFor="external-reviewer-label" className="text-xs">
                      {t("Identificação do aprovador externo")}
                    </Label>
                    <Input
                      id="external-reviewer-label"
                      value={reviewerLabel}
                      onChange={(e) => setReviewerLabel(e.target.value)}
                      maxLength={120}
                      placeholder={t("Ex.: Diretoria da marca / Cliente")}
                      className="h-9 text-xs"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-3">
                    <Label htmlFor="external-expires-days" className="text-xs">
                      {t("Validade (dias)")}
                    </Label>
                    <select
                      id="external-expires-days"
                      value={expiresInDays}
                      onChange={(e) => setExpiresInDays(Number(e.target.value))}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <option value={1}>{t("1 dia")}</option>
                      <option value={3}>{t("3 dias")}</option>
                      <option value={7}>{t("7 dias")}</option>
                      <option value={14}>{t("14 dias")}</option>
                      <option value={30}>{t("30 dias")}</option>
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <Button type="submit" size="sm" className="h-9 w-full" disabled={isPending}>
                      <LinkIcon size={15} aria-hidden />
                      <span>{t("Gerar link")}</span>
                    </Button>
                  </div>
                </form>

                {generatedLink && generatedLink.postId === activePost.id ? (
                  <div className="mt-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-foreground">
                        {t("Link pronto para {nome} (v{rev})")
                          .replace("{nome}", generatedLink.reviewerLabel)
                          .replace("{rev}", String(generatedLink.revision))}
                      </p>
                      <span className="text-[11px] text-muted-foreground">
                        {t("Expira em")}{" "}
                        {formatMarketingDateTime(generatedLink.expiresAt, localeTag, tz)}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <code className="min-w-0 flex-1 break-all rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground">
                        {generatedLink.publicUrl}
                      </code>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => copyToClipboard(generatedLink.publicUrl, generatedLink.linkId)}
                      >
                        {copiedLinkId === generatedLink.linkId ? (
                          <>
                            <Check size={15} aria-hidden />
                            <span>{t("Copiado!")}</span>
                          </>
                        ) : (
                          <>
                            <Copy size={15} aria-hidden />
                            <span>{t("Copiar em 1 clique")}</span>
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* Lista de links emitidos */}
                <div className="mt-4 space-y-2">
                  {activeLinks.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {t("Nenhum link externo emitido para esta postagem até o momento.")}
                    </p>
                  ) : (
                    activeLinks.map((lnk) => {
                      const isExpired = new Date(lnk.expiresAt).getTime() <= referenceNowMs;
                      const isOutdatedRev = lnk.revision !== activePost.revision;
                      const isRevoked = Boolean(lnk.revokedAt);
                      const isActive =
                        !isRevoked && !lnk.decidedAt && !isExpired && !isOutdatedRev;

                      let stateLabel = t("Ativo");
                      let badgeVariant: "default" | "secondary" | "destructive" | "outline" =
                        "secondary";

                      if (isRevoked) {
                        stateLabel = t("Revogado");
                        badgeVariant = "outline";
                      } else if (lnk.decision === "approved") {
                        stateLabel = isOutdatedRev
                          ? t("Aprovado em revisão anterior")
                          : t("Aprovado externamente");
                        badgeVariant = isOutdatedRev ? "outline" : "secondary";
                      } else if (lnk.decision === "changes_requested") {
                        stateLabel = t("Ajustes pedidos externamente");
                        badgeVariant = "destructive";
                      } else if (isOutdatedRev) {
                        stateLabel = t("Invalidado por nova edição");
                        badgeVariant = "outline";
                      } else if (isExpired) {
                        stateLabel = t("Expirado");
                        badgeVariant = "outline";
                      }

                      return (
                        <div
                          key={lnk.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-foreground">
                                {lnk.reviewerLabel || t("Aprovador externo")}
                              </span>
                              <span className="font-mono text-[11px] text-muted-foreground">
                                v{lnk.revision} · {lnk.tokenHint}
                              </span>
                              <Badge variant={badgeVariant} className="text-[11px]">
                                {stateLabel}
                              </Badge>
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              {t("Validade:")}{" "}
                              {formatMarketingDateTime(lnk.expiresAt, localeTag, tz)}
                              {lnk.decidedAt
                                ? ` · ${t("Respondido em")} ${formatMarketingDateTime(lnk.decidedAt, localeTag, tz)}`
                                : ""}
                            </p>
                            {lnk.decisionNote ? (
                              <p className="break-words rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-foreground">
                                {lnk.decisionNote}
                              </p>
                            ) : null}
                          </div>

                          {isActive || (!isRevoked && !lnk.decidedAt && !isExpired) ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isPending}
                              onClick={() => handleRevokeLink(lnk.id)}
                              className="h-8 text-xs"
                            >
                              {t("Revogar link")}
                            </Button>
                          ) : null}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              {/* Histórico de versões (versions) por postagem */}
              <section className="rounded-xl border bg-card p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
                    <ClockCounterClockwise size={18} aria-hidden />
                    <span>{t("Histórico de versões")}</span>
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {activeVersions.length} {t("revisão(ões) registrada(s)")}
                  </span>
                </div>

                {activeVersions.length === 0 ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    {t(
                      "Revisão atual v{rev} ativa. Novas edições aparecerão empilhadas neste histórico.",
                    ).replace("{rev}", String(activePost.revision))}
                  </p>
                ) : (
                  <ul className="mt-4 space-y-2.5">
                    {activeVersions.map((ver) => {
                      const isCurrent = ver.revision === activePost.revision;
                      const isApprovedCurrent =
                        activePost.approvedRevision === ver.revision && isCurrent;
                      const isExpanded = expandedVersionId === ver.id;

                      return (
                        <li key={ver.id} className="rounded-lg border p-3.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-foreground">
                                v{ver.revision}
                              </span>
                              <span className="font-medium text-foreground">
                                {ver.title || t("Sem título")}
                              </span>
                              {isApprovedCurrent ? (
                                <Badge variant="secondary" className="text-[11px]">
                                  {t("Revisão aprovada vigente")}
                                </Badge>
                              ) : isCurrent ? (
                                <Badge variant="default" className="text-[11px]">
                                  {t("Revisão atual")}
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="text-[11px]">
                                  {t("Versão anterior superada")}
                                </Badge>
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              <span className="text-[11px] text-muted-foreground">
                                {formatMarketingDateTime(ver.createdAt, localeTag, tz)}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedVersionId(isExpanded ? null : ver.id)
                                }
                                className="rounded-md px-2 py-1 text-xs font-medium text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                {isExpanded ? t("Ocultar texto") : t("Inspecionar versão")}
                              </button>
                            </div>
                          </div>

                          {isExpanded ? (
                            <div className="mt-3 space-y-2 border-t pt-3">
                              <p className="whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 text-xs text-foreground">
                                {ver.content.trim()
                                  ? ver.content
                                  : t("Sem legenda textual nesta revisão.")}
                              </p>
                              <div className="flex flex-wrap gap-4 text-[11px] text-muted-foreground">
                                <span>
                                  {t("Mídias registradas:")} {ver.mediaUrls.length}
                                </span>
                                <span>
                                  {t("Destinos selecionados:")} {ver.targets.length}
                                </span>
                                {ver.scheduledAt ? (
                                  <span>
                                    {t("Agendamento na época:")}{" "}
                                    {formatMarketingDateTime(ver.scheduledAt, localeTag, tz)}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* Comentários por revisão */}
              <section className="rounded-xl border bg-card p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
                    <ChatCircle size={18} aria-hidden />
                    <span>{t("Comentários por revisão")}</span>
                  </h3>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCommentRevisionFilter("all")}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-xs font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                        commentRevisionFilter === "all"
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t("Todas as revisões")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setCommentRevisionFilter("current")}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-xs font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                        commentRevisionFilter === "current"
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t("Somente v{rev}").replace("{rev}", String(activePost.revision))}
                    </button>
                  </div>
                </div>

                {activeComments.length === 0 ? (
                  <p className="mt-4 rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
                    {t("Nenhum comentário registrado neste filtro de revisão.")}
                  </p>
                ) : (
                  <ul className="mt-4 space-y-2.5">
                    {activeComments.map((comment) => (
                      <li key={comment.id} className="rounded-lg border bg-muted/15 p-3.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-foreground">
                              {comment.authorName}
                            </span>
                            <Badge variant="outline" className="font-mono text-[10px]">
                              v{comment.revision}
                            </Badge>
                            <Badge
                              variant={
                                comment.visibility === "external_review" ? "secondary" : "outline"
                              }
                              className="text-[10px]"
                            >
                              {comment.visibility === "external_review"
                                ? t("Revisão externa")
                                : t("Interno")}
                            </Badge>
                          </div>
                          <span className="text-[11px] text-muted-foreground">
                            {formatMarketingDateTime(comment.createdAt, localeTag, tz)}
                          </span>
                        </div>
                        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-foreground">
                          {comment.body}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}

                <form onSubmit={handleAddComment} className="mt-4 space-y-2.5 border-t pt-4">
                  <Label htmlFor="new-revision-comment" className="text-xs">
                    {t("Adicionar comentário interno na revisão v{rev}").replace(
                      "{rev}",
                      String(activePost.revision),
                    )}
                  </Label>
                  <Textarea
                    id="new-revision-comment"
                    value={commentBody}
                    onChange={(e) => setCommentBody(e.target.value)}
                    rows={2}
                    maxLength={2000}
                    placeholder={t("Escreva observações para a equipe sobre esta versão...")}
                    className="text-sm"
                  />
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" variant="outline" disabled={isPending}>
                      <ChatCircle size={15} aria-hidden />
                      <span>{t("Registrar comentário")}</span>
                    </Button>
                  </div>
                </form>
              </section>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
