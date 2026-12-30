"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";

import type { MarketingWorkspaceContext } from "@/app/app/marketing/_lib/types";
import { formatBytesHuman, formatMarketingDateTime } from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { ApiResponse } from "@/lib/api/wrappers";
import { roleAtLeast } from "@/lib/auth/types";
import type { MarketingDriveFile, MarketingDriveSettings, MarketingDriveWorkspace } from "@/lib/marketing/drive";
import { ArrowsClockwise, ArrowSquareOut, VideoCamera } from "@/lib/ui/icons";

const API_URL = "/api/v1/marketing/drive";
const DRIVE_FOLDER_ID = /^[A-Za-z0-9_-]{1,180}$/;
const DRIVE_FOLDER_URL = /^https:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([A-Za-z0-9_-]{1,180})(?:[/?#]|$)/i;
type ReviewStatus = MarketingDriveFile["reviewStatus"];
type Filters = { status: ReviewStatus | ""; search: string };

class DriveRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function driveRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const payload = (await response.json()) as ApiResponse<T>;
  if (!payload || typeof payload !== "object" || !response.ok || "error" in payload) {
    const message = payload && typeof payload === "object" && "error" in payload && payload.error?.message;
    if (message) throw new DriveRequestError(message, response.status);
    throw new Error("Falha ao consultar a biblioteca do Drive.");
  }
  return payload.data;
}

function driveAction<T>(payload: Record<string, string | undefined>): Promise<T> {
  return driveRequest<T>(API_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function MarketingDriveLibrary({
  ctx,
  initialWorkspace,
  initialLoadFailed,
  setupConnections,
}: {
  ctx: MarketingWorkspaceContext;
  initialWorkspace: MarketingDriveWorkspace | null;
  initialLoadFailed: boolean;
  setupConnections: { id: string; label: string }[];
}) {
  const t = useT();
  const router = useRouter();
  const localeTag = useTagDeIdioma();
  const organizationId = ctx.activeOrg.id;
  const canReview = roleAtLeast(ctx.activeOrg.role, "manager") || ctx.canManageConnections;
  const reviewLabels = { pending: t("Pendente"), approved: t("Aprovado"), rejected: t("Reprovado") };
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [filters, setFilters] = useState<Filters>({ status: "", search: "" });
  const [appliedFilters, setAppliedFilters] = useState(filters);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const [loadFailed, setLoadFailed] = useState(initialLoadFailed);
  const [selected, setSelected] = useState<MarketingDriveFile | null>(null);
  const reviewTrigger = useRef<HTMLButtonElement | null>(null);
  const [note, setNote] = useState("");
  const [previewFailed, setPreviewFailed] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const refreshButton = useRef<HTMLButtonElement | null>(null);
  const reviewPending = useRef(false);
  const [reviewUncertain, setReviewUncertain] = useState(false);
  const [folder, setFolder] = useState("");
  const [connectionId, setConnectionId] = useState(setupConnections.length === 1 ? setupConnections[0]?.id ?? "" : "");
  const [remoteConnectionId, setRemoteConnectionId] = useState("");
  const settings = workspace?.settings;

  async function load(nextFilters: Filters, cursor?: string) {
    const params = new URLSearchParams({ organizationId, limit: "30" });
    if (nextFilters.status) params.set("status", nextFilters.status);
    if (nextFilters.search) params.set("q", nextFilters.search);
    if (cursor) params.set("cursor", cursor);
    const next = await driveRequest<MarketingDriveWorkspace>(`${API_URL}?${params}`);
    if (!next || !Array.isArray(next.files)) throw new Error("Falha ao consultar a biblioteca do Drive.");
    setWorkspace((prev) => {
      if (!cursor || !prev) return next;
      const byId = new Map(prev.files.map((file) => [file.id, file]));
      for (const file of next.files) byId.set(file.id, file);
      return { ...next, files: [...byId.values()] };
    });
    setLoadFailed(false);
    setAppliedFilters(nextFilters);
  }

  async function refresh(nextFilters: Filters, cursor?: string) {
    setBusy(true);
    setFeedback(null);
    try {
      await load(nextFilters, cursor);
    } catch {
      setFeedback({ error: true, message: t("Falha ao consultar a biblioteca do Drive.") });
    } finally {
      setBusy(false);
    }
  }

  async function sync() {
    setBusy(true);
    setFeedback(null);
    try {
      const result = await driveAction<{ processed: number; hasMore: boolean }>({ action: "sync", organizationId });
      setFeedback({
        error: false,
        message: result.hasMore ? t("O Drive ainda tem arquivos para sincronizar.") : t("Sincronização do Drive concluída."),
      });
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? t(error.message) : t("Falha ao sincronizar o Drive.") });
    } finally {
      try {
        await load(appliedFilters);
      } catch {
        setLoadFailed(true);
      }
      setBusy(false);
    }
  }

  async function review(decision: "approved" | "rejected") {
    if (!selected || busy || reviewPending.current || reviewUncertain || !canReview) return;
    if (selected.reviewStatus !== "pending" || (decision === "approved" && previewFailed)) return;
    const cleanNote = note.trim();
    if (decision === "rejected" && !cleanNote) {
      setReviewError(t("Informe o motivo da reprovação."));
      return;
    }
    reviewPending.current = true;
    setBusy(true);
    setReviewError(null);
    setFeedback(null);
    try {
      const receipt = await driveAction<MarketingDriveFile>({
        action: "review", organizationId, assetId: selected.id, version: selected.version,
        decision, note: cleanNote || undefined,
      });
      if (
        !receipt || receipt.id !== selected.id || receipt.version !== selected.version ||
        receipt.reviewStatus !== decision || receipt.reviewNote !== (cleanNote || null)
      ) {
        setReviewUncertain(true);
        setReviewError(t("Revisão não confirmada. Confira o status do vídeo antes de tentar novamente."));
        return;
      }
      setSelected(null);
      setFeedback({ error: false, message: decision === "approved" ? t("Vídeo aprovado.") : t("Vídeo reprovado.") });
    } catch (error) {
      const detalhe = error instanceof Error ? t(error.message) : t("Falha ao salvar a revisão do vídeo.");
      if (error instanceof DriveRequestError && error.status >= 400 && error.status < 500 && error.status !== 408) {
        setReviewError(detalhe);
      } else {
        setReviewUncertain(true);
        setReviewError(t("Revisão não confirmada. Confira o status do vídeo antes de tentar novamente."));
      }
    } finally {
      try {
        await load(appliedFilters);
      } catch {
        setLoadFailed(true);
      }
      reviewPending.current = false;
      setBusy(false);
    }
  }

  async function setup() {
    const rawFolder = folder.trim();
    const folderId = DRIVE_FOLDER_ID.test(rawFolder) ? rawFolder : DRIVE_FOLDER_URL.exec(rawFolder)?.[1];
    const externalId = remoteConnectionId.trim();
    if (!folderId || !DRIVE_FOLDER_ID.test(externalId)) {
      setFeedback({ error: true, message: t("Informe um link de pasta do Google Drive e um ID de conexão Maton válidos.") });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const settings = await driveAction<MarketingDriveSettings>({ action: "setup", organizationId, folderId, connectionId, remoteConnectionId: externalId });
      setWorkspace({ settings, files: [], nextCursor: null });
      setLoadFailed(false);
      setFeedback({ error: false, message: t("Pasta do Drive vinculada.") });
      router.refresh();
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? t(error.message) : t("Falha ao vincular a pasta do Drive.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Biblioteca de Mídias")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("Revise os vídeos do Google Drive e aprove a versão que poderá ser usada em postagens.")}</p>
      </header>

      <section aria-label={t("Pasta de vídeos no Google Drive")} className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="break-words font-semibold">{settings?.folderName || t("Pasta de vídeos no Google Drive")}</h2>
            {settings ? (
              <p className="mt-1 text-sm text-muted-foreground">
                {t("Última sincronização")} · {settings.lastCompletedAt ? formatMarketingDateTime(settings.lastCompletedAt, localeTag, ctx.activeOrg.timezone) : t("Ainda não sincronizado")}
              </p>
            ) : <p className="mt-1 text-sm text-muted-foreground">{loadFailed ? t("Falha ao consultar a biblioteca do Drive.") : t("Nenhuma pasta do Drive foi vinculada a esta empresa.")}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {settings ? (
              <>
                <Button asChild variant="outline" size="sm">
                  <a href={`https://drive.google.com/drive/folders/${encodeURIComponent(settings.folderId)}`} target="_blank" rel="noopener noreferrer">
                    {t("Abrir pasta no Drive")} <ArrowSquareOut size={14} aria-hidden />
                  </a>
                </Button>
                {canReview ? (
                  <Button type="button" size="sm" onClick={() => void sync()} disabled={busy}>
                    <ArrowsClockwise size={15} aria-hidden /> {t("Sincronizar vídeos")}
                  </Button>
                ) : null}
              </>
            ) : null}
            <Button ref={refreshButton} type="button" size="sm" variant="outline" onClick={() => void refresh(appliedFilters)} disabled={busy}>{t("Atualizar status")}</Button>
          </div>
        </div>
        {settings?.status === "syncing" ? <p role="status" className="text-sm text-muted-foreground">{t("Sincronização em andamento.")}</p> : null}
        {settings?.status === "error" ? <p role="alert" className="text-sm text-destructive">{settings.lastError ? t(settings.lastError) : t("A última sincronização do Drive falhou.")}</p> : null}
      </section>

      {feedback ? <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{feedback.message}</p> : null}
      {settings && loadFailed ? <p role="alert" className="text-sm text-destructive">{t("Falha ao consultar a biblioteca do Drive.")}</p> : null}

      {!settings && !loadFailed && ctx.canManageConnections ? (
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <h2 className="font-semibold">{t("Vincular pasta do Drive")}</h2>
          {setupConnections.length ? (
            <form className="grid gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void setup(); }}>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="drive-folder">{t("Link ou ID da pasta do Google Drive")}</Label>
                <Input id="drive-folder" required value={folder} onChange={(event) => setFolder(event.target.value)} maxLength={600} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="drive-maton-key">{t("Conexão Maton cadastrada")}</Label>
                <select id="drive-maton-key" className="h-9 w-full rounded-md border bg-background px-2 text-sm" required value={connectionId} onChange={(event) => setConnectionId(event.target.value)}>
                  <option value="">{t("Selecione uma conexão")}</option>
                  {setupConnections.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="drive-maton-account">{t("ID da conexão Google Drive no Maton")}</Label>
                <Input id="drive-maton-account" required value={remoteConnectionId} onChange={(event) => setRemoteConnectionId(event.target.value)} maxLength={180} />
              </div>
              <div><Button type="submit" size="sm" disabled={busy}>{t("Vincular pasta do Drive")}</Button></div>
            </form>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">{t("Cadastre uma conexão Maton autorizada para esta empresa em Marketing → Contas.")}</p>
              <Button asChild size="sm" variant="outline"><Link href="/app/marketing/contas" prefetch={false}>{t("Abrir contas")}</Link></Button>
            </div>
          )}
        </section>
      ) : null}

      {settings ? (
        <section className="space-y-3" aria-label={t("Vídeos do Drive")}>
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void refresh({ ...filters, search: filters.search.trim() }); }}>
            <div className="min-w-44 flex-1 space-y-1">
              <Label htmlFor="drive-file-search">{t("Nome do vídeo")}</Label>
              <Input id="drive-file-search" value={filters.search} maxLength={100} onChange={(event) => setFilters({ ...filters, search: event.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="drive-review-filter">{t("Status da revisão")}</Label>
              <select id="drive-review-filter" className="h-9 rounded-md border bg-background px-2 text-sm" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value as Filters["status"] })}>
                <option value="">{t("Todos")}</option>
                {Object.entries(reviewLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            <Button type="submit" size="sm" variant="outline" disabled={busy}>{t("Buscar")}</Button>
          </form>

          {workspace?.files.length ? (
            <ul className="divide-y rounded-xl border bg-card">
              {workspace.files.map((file) => (
                <li key={file.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <VideoCamera size={20} className="shrink-0 text-muted-foreground" aria-hidden />
                    <div className="min-w-0">
                      <h3 className="break-words text-sm font-medium">{file.name}</h3>
                      <p className="text-xs text-muted-foreground">{formatBytesHuman(file.sizeBytes)} · {formatMarketingDateTime(file.modifiedAt, localeTag, ctx.activeOrg.timezone)}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={file.reviewStatus === "approved" ? "default" : "secondary"}>{reviewLabels[file.reviewStatus]}</Badge>
                    <Button type="button" variant="outline" size="sm" disabled={loadFailed} onClick={(event) => {
                      if (busy || reviewPending.current) return;
                      reviewTrigger.current = event.currentTarget;
                      setSelected(file);
                      setNote("");
                      setPreviewFailed(false);
                      setReviewError(null);
                      setReviewUncertain(false);
                    }}>
                      {canReview ? t("Assistir e revisar") : t("Assistir vídeo")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground">{t("Nenhum vídeo encontrado no Drive com esses filtros.")}</p>}

          {workspace?.nextCursor ? (
            <Button type="button" size="sm" variant="outline" onClick={() => void refresh(appliedFilters, workspace.nextCursor ?? undefined)} disabled={busy}>{t("Carregar mais")}</Button>
          ) : null}
        </section>
      ) : null}

      <Dialog open={selected !== null} onOpenChange={(open) => { if (!open && !busy) setSelected(null); }}>
        {selected ? (
          <DialogContent className="sm:max-w-2xl" onCloseAutoFocus={(event) => {
            const target = reviewTrigger.current?.isConnected && !reviewTrigger.current.disabled
              ? reviewTrigger.current : refreshButton.current;
            if (target && !target.disabled) {
              event.preventDefault();
              target.focus();
            }
          }}>
            <DialogHeader>
              <DialogTitle className="break-words">{selected.name}</DialogTitle>
              <DialogDescription>{reviewLabels[selected.reviewStatus]} · {formatMarketingDateTime(selected.modifiedAt, localeTag, ctx.activeOrg.timezone)}</DialogDescription>
            </DialogHeader>
            <video key={`${selected.id}:${selected.version}`} controls playsInline preload="none" src={selected.previewUrl} onPlaying={() => setPreviewFailed(false)} onError={() => setPreviewFailed(true)} className="max-h-[50dvh] w-full rounded-lg bg-black" />
            {previewFailed ? <p role="alert" className="text-sm text-destructive">{t("Não foi possível reproduzir esta versão do vídeo.")}</p> : null}
            {selected.reviewNote ? <p className="whitespace-pre-wrap text-sm text-muted-foreground">{t("Motivo")} · {selected.reviewNote}</p> : null}
            {selected.reviewStatus === "pending" && canReview ? (
              <div className="space-y-1">
                <Label htmlFor="drive-review-note">{t("Motivo da reprovação")}</Label>
                <Textarea id="drive-review-note" rows={3} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} />
              </div>
            ) : null}
            {reviewError ? <p role="alert" className="text-sm text-destructive">{reviewError}</p> : null}
            <DialogFooter>
              {selected.reviewStatus === "pending" && canReview ? (
                <>
                  <Button type="button" variant="outline" onClick={() => void review("rejected")} disabled={busy || loadFailed || reviewUncertain}>{t("Reprovar vídeo")}</Button>
                  <Button type="button" onClick={() => void review("approved")} disabled={busy || loadFailed || reviewUncertain || previewFailed}>{t("Aprovar vídeo")}</Button>
                </>
              ) : null}
              {selected.reviewStatus === "approved" ? (
                <Button asChild>
                  <Link prefetch={false} href={`/app/marketing/postagens?modo=nova&midia=${encodeURIComponent(selected.id)}&versao=${encodeURIComponent(selected.version)}`}>
                    {t("Criar postagem com esta mídia")}
                  </Link>
                </Button>
              ) : null}
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}
