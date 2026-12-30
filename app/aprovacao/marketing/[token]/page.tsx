"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { formatMarketingDateTime } from "@/lib/marketing/date-format";
import { useT } from "@/hooks/i18n/useT";
import { use, useEffect, useRef, useState } from "react";

import {
  APPROVAL_PUBLIC_COPY,
  type SanitizedPublicApprovalView,
} from "@/lib/marketing/public-copy";

type PageProps = {
  params: Promise<{ token: string }>;
};

export default function MarketingExternalApprovalPage({ params }: PageProps) {
  const { token } = use(params);
  return <RevisaoPublica key={token} token={token} />;
}

type ResultadoDaRevisao = {
  dados: SanitizedPublicApprovalView | null;
  erro: { code: string; message: string } | null;
};

async function consultarRevisao(token: string, signal: AbortSignal): Promise<ResultadoDaRevisao> {
  const mensagem = APPROVAL_PUBLIC_COPY.unavailableTitle;
  try {
    const res = await fetch(`/api/v1/marketing/public/aprovacao/${encodeURIComponent(token)}`, {
      method: "GET",
      cache: "no-store",
      signal,
    });
    const json = (await res.json()) as {
      data?: SanitizedPublicApprovalView;
      error?: { code: string; message: string };
    };
    if (!res.ok || !json.data) {
      return {
        dados: null,
        erro: { code: json.error?.code ?? "invalid", message: json.error?.message ?? mensagem },
      };
    }
    return { dados: json.data, erro: null };
  } catch {
    return { dados: null, erro: { code: "network_error", message: mensagem } };
  }
}

function RevisaoPublica({ token }: { token: string }) {
  const copy = APPROVAL_PUBLIC_COPY;
  const t = useT();
  const localeTag = useTagDeIdioma();

  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<SanitizedPublicApprovalView | null>(null);
  const [errorInfo, setErrorInfo] = useState<{ code: string; message: string } | null>(null);
  const [note, setNote] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<"approve" | "request_changes" | null>(null);

  const emAndamento = useRef(false);
  const agora = useRef<AbortController | null>(null);

  function exibir({ dados, erro }: ResultadoDaRevisao) {
    setView(dados);
    setErrorInfo(erro);
    setLoading(false);
  }

  useEffect(() => {
    const controller = new AbortController();
    agora.current = controller;
    void consultarRevisao(token, controller.signal).then((resultado) => {
      if (!controller.signal.aborted) exibir(resultado);
    });
    return () => {
      controller.abort();
      agora.current = null;
    };
  }, [token]);

  async function atualizarRevisao() {
    const signal = agora.current?.signal;
    if (!signal || signal.aborted) return;
    setLoading(true);
    const resultado = await consultarRevisao(token, signal);
    if (!signal.aborted) exibir(resultado);
  }

  async function submitDecision(decision: "approve" | "request_changes") {
    if (emAndamento.current) return;
    setFormError(null);
    if (decision === "request_changes" && note.trim().length < 3) {
      setFormError(copy.noteRequiredError);
      return;
    }

    emAndamento.current = true;
    setSubmitting(decision);
    try {
      const res = await fetch(`/api/v1/marketing/public/aprovacao/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          note: note.trim() || undefined,
        }),
      });
      const json = (await res.json()) as {
        error?: { code: string; message: string };
      };

      if (!res.ok) {
        if (json.error?.code === "marketing_revisao_desatualizada") {
          setView(null);
          setErrorInfo({
            code: json.error.code,
            message: json.error.message,
          });
          return;
        }
        setFormError(json.error?.message ?? copy.unavailableTitle);
        return;
      }

      await atualizarRevisao();
    } catch {
      // A resposta pode ter se perdido após a gravação. Conferir sem reenviar.
      setFormError(t("Não foi possível confirmar a decisão. Confira a revisão antes de tentar novamente."));
      await atualizarRevisao();
    } finally {
      emAndamento.current = false;
      setSubmitting(null);
    }
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-zinc-50 px-4 py-12 text-zinc-900">
        <div className="mx-auto max-w-2xl rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
          <div className="h-4 w-48 animate-pulse rounded-md bg-zinc-200" />
          <div className="mt-4 h-7 w-3/4 animate-pulse rounded-md bg-zinc-200" />
          <div className="mt-6 h-32 animate-pulse rounded-md bg-zinc-100" />
        </div>
      </main>
    );
  }

  if (errorInfo || !view) {
    const isOutdated = errorInfo?.code === "marketing_revisao_desatualizada";
    return (
      <main className="min-h-screen bg-zinc-50 px-4 py-12 text-zinc-900">
        <div className="mx-auto max-w-xl rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
          <span
            className={
              isOutdated
                ? "inline-block rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-900"
                : "inline-block rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700"
            }
          >
            {copy.badge}
          </span>
          <h1 className="mt-4 text-xl font-semibold text-zinc-950">{copy.unavailableTitle}</h1>
          <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-relaxed text-amber-950">
            {errorInfo?.message ?? copy.unavailableTitle}
          </p>
          <p className="mt-6 text-xs text-zinc-500">{copy.securityFooter}</p>
        </div>
      </main>
    );
  }

  const accent = view.brand.accent;
  const accentFg = view.brand.accentFg;

  return (
    <main className="min-h-screen bg-zinc-50 px-4 py-10 text-zinc-900">
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="inline-block rounded-full bg-zinc-100 px-3 py-1 text-xs font-medium text-zinc-700">
              {copy.badge}
            </span>
            <span className="text-xs font-medium text-zinc-500">
              {copy.revisionLabelPrefix} #{view.post.revision}
            </span>
          </div>
          <p className="mt-3 text-sm font-medium text-zinc-600">{view.organizationDisplayName}</p>
          <h1 className="mt-1 text-2xl font-semibold text-zinc-950">{view.post.title}</h1>
          <p className="mt-2 text-sm text-zinc-600">{copy.subtitle}</p>
          <div className="mt-4 flex flex-wrap gap-4 border-t border-zinc-100 pt-4 text-xs text-zinc-600">
            <span>
              {copy.reviewerLabelPrefix} <strong>{view.reviewerLabel}</strong>
            </span>
            <span>
              {copy.scheduledForLabel}:{" "}
              <strong>{view.post.scheduledFor
                ? formatMarketingDateTime(view.post.scheduledFor, localeTag, view.post.scheduledTimezone)
                : view.post.scheduledFormatted ?? copy.notScheduledYet}</strong>
            </span>
          </div>
        </header>

        <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
          {view.post.networkLabels.length > 0 ? (
            <div className="mb-5">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                {copy.channelsLabel}
              </h2>
              <div className="mt-2 flex flex-wrap gap-2">
                {view.post.networkLabels.map((net) => (
                  <span
                    key={net}
                    className="rounded-md border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-800"
                  >
                    {net}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          {view.post.variants?.map((variant, index) => (
            <article key={index} className="mb-6 rounded-lg border border-zinc-200 p-4">
              <h2 className="font-semibold">{variant.networkLabel} · {variant.title}</h2>
              <p className="mt-2 whitespace-pre-wrap text-sm">{variant.content}</p>
              {variant.mediaPreviews.map((media, mediaIndex) => media.url ? (
                media.type === "video" ? (
                  <video key={mediaIndex} src={media.url} controls preload="metadata" className="mt-3 max-h-96 w-full object-contain" />
                ) : (
                  // Prévia assinada e temporária. O navegador deve buscar direto na origem, sem cache do otimizador.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={mediaIndex} src={media.url} referrerPolicy="no-referrer" alt={media.altText || variant.title} className="mt-3 max-h-96 w-full object-contain" />
                )
              ) : <p key={mediaIndex} className="mt-3 text-sm text-amber-800">{t("Mídia indisponível para conferência.")}</p>)}
            </article>
          ))}
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              {copy.contentLabel}
            </h2>
            <div className="mt-2 whitespace-pre-wrap rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm leading-relaxed text-zinc-900">
              {view.post.content.trim() ? view.post.content : copy.emptyContent}
            </div>
          </div>

          {view.post.mediaPreviews.length > 0 ? (
            <div className="mt-6">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                {copy.mediaLabel}
              </h2>
              <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
                {view.post.mediaPreviews.map((m, idx) => (
                  <div
                    key={`media-${idx}`}
                    className="overflow-hidden rounded-lg border border-zinc-200 bg-zinc-100"
                  >
                    {m.url && m.type === "image" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={m.url}
                        referrerPolicy="no-referrer"
                        alt={m.altText || view.post.title}
                        className="max-h-[min(65vh,640px)] w-full bg-zinc-50 object-contain"
                      />
                    ) : m.url && m.type === "video" ? (
                      <video src={m.url} controls className="h-56 w-full bg-black object-contain" />
                    ) : (
                      <div className="flex h-32 items-center justify-center p-4 text-xs text-zinc-600">
                        {m.type.toUpperCase()}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>

        {view.alreadyDecided ? (
          <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 shadow-sm">
            <span className="inline-block rounded-full bg-white px-3 py-1 text-xs font-semibold text-emerald-900">
              {view.decision === "approved"
                ? copy.alreadyApprovedBadge
                : copy.alreadyChangesRequestedBadge}
            </span>
            {view.decidedAtFormatted ? (
              <p className="mt-2 text-sm text-emerald-900">
                {copy.decidedAtPrefix} {view.decidedAt
                  ? formatMarketingDateTime(view.decidedAt, localeTag, view.post.scheduledTimezone)
                  : view.decidedAtFormatted}
              </p>
            ) : null}
            {view.decisionNote ? (
              <p className="mt-3 rounded-lg bg-white p-3 text-sm text-zinc-800">
                {view.decisionNote}
              </p>
            ) : null}
          </section>
        ) : view.canDecide ? (
          <section className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm">
            <h2 className="text-base font-semibold text-zinc-950">{copy.decisionBoxTitle}</h2>
            <div className="mt-4">
              <label htmlFor="approval-note" className="block text-xs font-medium text-zinc-700">
                {copy.noteLabel}
              </label>
              <textarea
                id="approval-note"
                rows={4}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder={copy.notePlaceholder}
                className="mt-1.5 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-hidden"
              />
            </div>

            {formError ? (
              <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                {formError}
              </p>
            ) : null}

            <div className="mt-5 flex flex-wrap items-center gap-3">
              {view.canApprove === true ? (
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => void submitDecision("approve")}
                style={{ backgroundColor: accent, color: accentFg }}
                className="rounded-lg px-5 py-2.5 text-sm font-medium transition-opacity disabled:opacity-50"
              >
                {submitting === "approve" ? copy.approveButtonBusy : copy.approveButton}
              </button>
              ) : (
                <p role="status" className="text-sm text-zinc-700">
                  {t("A aprovação desta revisão exige conferência da equipe responsável. Você pode solicitar ajustes.")}
                </p>
              )}
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => void submitDecision("request_changes")}
                className="rounded-lg border border-zinc-300 bg-white px-5 py-2.5 text-sm font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
              >
                {submitting === "request_changes"
                  ? copy.requestChangesButtonBusy
                  : copy.requestChangesButton}
              </button>
            </div>
          </section>
        ) : null}

        <footer className="pb-6 text-center text-xs text-zinc-500">{copy.securityFooter}</footer>
      </div>
    </main>
  );
}
