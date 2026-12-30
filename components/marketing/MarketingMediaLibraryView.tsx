"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, useTransition } from "react";

import {
  createSignedMediaUploadAction,
  registerMediaAssetAction,
} from "@/app/app/marketing/actions";
import type {
  EstudioExportItem,
  MarketingMediaAssetRecord,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import { linkDaBiblioteca, medidasDaImagemExterna, midiaDisponivel, mimeDaFotoNoLink } from "@/app/app/marketing/_lib/midia-do-compositor";
import { formatBytesHuman, formatMarketingDateTime } from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { isSafePublicHttpsMediaUrl } from "@/lib/channels/marketing/contracts";
import {
  ArrowsClockwise,
  ArrowSquareOut,
  Check,
  CheckCircle,
  CircleNotch,
  Eye,
  FileText,
  Globe,
  ImageIcon,
  LinkIcon,
  MagnifyingGlass,
  MonitorPlay,
  Palette,
  Plus,
  Tag,
  UploadSimple,
  VideoCamera,
  Warning,
  X,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

type ActiveTab = "library" | "upload" | "external_url" | "estudio";
type TypeFilter = "all" | "image" | "video" | "document";
type SourceFilter = "all" | "upload" | "estudio_export" | "external_url";

interface ClientMediaMetadata {
  mediaType: "image" | "video" | "document";
  mimeType: string;
  width: number | null;
  height: number | null;
  aspectRatio: string | null;
  durationSeconds: number | null;
}

const SOURCE_LABELS: Record<MarketingMediaAssetRecord["sourceKind"], string> = {
  upload: "Upload seguro",
  estudio_export: "Estúdio (referência)",
  external_url: "URL HTTPS",
  derived_variant: "Variante derivada",
};

function computeGcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const temp = y;
    y = x % y;
    x = temp;
  }
  return x || 1;
}

function formatAspectRatio(width: number | null, height: number | null): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const divisor = computeGcd(width, height);
  const rw = Math.round(width / divisor);
  const rh = Math.round(height / divisor);
  if (rw > 40 || rh > 40) {
    return `${(width / height).toFixed(2)}:1`;
  }
  return `${rw}:${rh}`;
}

function inferMediaTypeFromMimeOrName(
  mimeType: string,
  fileName: string,
): { mediaType: "image" | "video" | "document"; mimeType: string } {
  const lowerMime = mimeType.trim().toLowerCase();
  const lowerName = fileName.trim().toLowerCase();

  if (lowerMime === "application/pdf" || lowerName.endsWith(".pdf")) {
    return { mediaType: "document", mimeType: "application/pdf" };
  }
  if (lowerMime.startsWith("video/") || /\.(mp4|mov|webm)(\?|$)/i.test(lowerName)) {
    const resolvedMime =
      lowerMime.startsWith("video/")
        ? lowerMime
        : lowerName.endsWith(".mov")
          ? "video/quicktime"
          : lowerName.endsWith(".webm")
            ? "video/webm"
            : "video/mp4";
    return { mediaType: "video", mimeType: resolvedMime };
  }
  const resolvedImageMime =
    lowerMime.startsWith("image/")
      ? lowerMime
      : lowerName.endsWith(".png")
        ? "image/png"
        : lowerName.endsWith(".webp")
          ? "image/webp"
          : lowerName.endsWith(".gif")
            ? "image/gif"
            : "image/jpeg";
  return { mediaType: "image", mimeType: resolvedImageMime };
}

async function inspectLocalFileMetadata(file: File): Promise<ClientMediaMetadata> {
  const inferred = inferMediaTypeFromMimeOrName(file.type, file.name);
  if (inferred.mediaType === "document") {
    return {
      mediaType: "document",
      mimeType: inferred.mimeType,
      width: null,
      height: null,
      aspectRatio: null,
      durationSeconds: null,
    };
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    if (inferred.mediaType === "image") {
      const dims = await new Promise<{ width: number | null; height: number | null }>((resolve) => {
        const img = new window.Image();
        const timer = setTimeout(() => resolve({ width: null, height: null }), 4000);
        img.onload = () => {
          clearTimeout(timer);
          resolve({
            width: img.naturalWidth > 0 ? img.naturalWidth : null,
            height: img.naturalHeight > 0 ? img.naturalHeight : null,
          });
        };
        img.onerror = () => {
          clearTimeout(timer);
          resolve({ width: null, height: null });
        };
        img.src = objectUrl;
      });

      return {
        mediaType: "image",
        mimeType: inferred.mimeType,
        width: dims.width,
        height: dims.height,
        aspectRatio: formatAspectRatio(dims.width, dims.height),
        durationSeconds: null,
      };
    }

    const videoMeta = await new Promise<{
      width: number | null;
      height: number | null;
      durationSeconds: number | null;
    }>((resolve) => {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      const timer = setTimeout(
        () => resolve({ width: null, height: null, durationSeconds: null }),
        5000,
      );
      video.onloadedmetadata = () => {
        clearTimeout(timer);
        const dur =
          Number.isFinite(video.duration) && video.duration >= 0
            ? Math.round(video.duration * 10) / 10
            : null;
        resolve({
          width: video.videoWidth > 0 ? video.videoWidth : null,
          height: video.videoHeight > 0 ? video.videoHeight : null,
          durationSeconds: dur,
        });
      };
      video.onerror = () => {
        clearTimeout(timer);
        resolve({ width: null, height: null, durationSeconds: null });
      };
      video.src = objectUrl;
    });

    return {
      mediaType: "video",
      mimeType: inferred.mimeType,
      width: videoMeta.width,
      height: videoMeta.height,
      aspectRatio: formatAspectRatio(videoMeta.width, videoMeta.height),
      durationSeconds: videoMeta.durationSeconds,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function parseTagsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, 20),
    ),
  );
}

export function MarketingMediaLibraryView({
  ctx,
  assets,
  estudioExports: initialEstudioExports,
}: {
  ctx: MarketingWorkspaceContext;
  assets: MarketingMediaAssetRecord[];
  estudioExports: EstudioExportItem[];
}) {
  const t = useT();
  const localeTag = useTagDeIdioma();
  const router = useRouter();
  const tz = ctx.activeOrg.timezone;

  const [activeTab, setActiveTab] = useState<ActiveTab>("library");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [inspectedAsset, setInspectedAsset] = useState<MarketingMediaAssetRecord | null>(null);

  // A leitura consolidada pode incluir outras empresas. O cadastro pertence à empresa ativa.
  const marcasDeCadastro = ctx.brands.filter((b) => b.organization_id === ctx.activeOrg.id);
  const marcaInicial = marcasDeCadastro.find((b) => b.id === ctx.selectedBrandId)?.id ?? "";

  // Estado do upload assinado
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [fileMeta, setFileMeta] = useState<ClientMediaMetadata | null>(null);
  const [inspectingFile, setInspectingFile] = useState(false);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadAltText, setUploadAltText] = useState("");
  const [uploadTags, setUploadTags] = useState("");
  const [uploadBrandId, setUploadBrandId] = useState<string>(marcaInicial);
  const [uploadProgressStep, setUploadProgressStep] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  // Estado do cadastro por URL HTTPS
  const [extUrl, setExtUrl] = useState("");
  const [extMime, setExtMime] = useState("");
  const [extWidth, setExtWidth] = useState("");
  const [extHeight, setExtHeight] = useState("");
  const limparMedidas = () => {
    setExtMime("");
    setExtWidth("");
    setExtHeight("");
  };
  const [extTitle, setExtTitle] = useState("");
  const [extAltText, setExtAltText] = useState("");
  const [extTags, setExtTags] = useState("");
  const [extMediaType, setExtMediaType] = useState<"image" | "video" | "document">("image");
  const [extBrandId, setExtBrandId] = useState<string>(marcaInicial);

  // Estado das exportações do Estúdio
  const [estudioExports, setEstudioExports] = useState<EstudioExportItem[]>(initialEstudioExports);
  const [syncingEstudio, setSyncingEstudio] = useState(false);
  const [linkingExportId, setLinkingExportId] = useState<string | null>(null);
  const [estudioTagInput, setEstudioTagInput] = useState("");
  const [estudioBrandId, setEstudioBrandId] = useState<string>(marcaInicial);

  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    return () => {
      if (localPreviewUrl) {
        URL.revokeObjectURL(localPreviewUrl);
      }
    };
  }, [localPreviewUrl]);

  useEffect(() => {
    if (!inspectedAsset) return;
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === "Escape") setInspectedAsset(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectedAsset]);

  const stats = useMemo(() => {
    let images = 0;
    let videos = 0;
    let documents = 0;
    let estudioLinked = 0;
    for (const a of assets) {
      if (a.mediaType === "image") images += 1;
      else if (a.mediaType === "video") videos += 1;
      else if (a.mediaType === "document") documents += 1;
      if (a.sourceKind === "estudio_export") estudioLinked += 1;
    }
    return { total: assets.length, images, videos, documents, estudioLinked };
  }, [assets]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of assets) {
      for (const tg of a.tags) {
        counts.set(tg, (counts.get(tg) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [assets]);

  const linkedEstudioRefs = useMemo(() => {
    const map = new Map<string, MarketingMediaAssetRecord>();
    for (const a of assets) {
      if (a.estudioExportRef) {
        map.set(a.estudioExportRef, a);
      }
    }
    return map;
  }, [assets]);

  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assets.filter((asset) => {
      if (typeFilter !== "all" && asset.mediaType !== typeFilter) return false;
      if (sourceFilter !== "all" && asset.sourceKind !== sourceFilter) return false;
      if (selectedTag && !asset.tags.includes(selectedTag)) return false;
      if (!q) return true;
      return (
        asset.title.toLowerCase().includes(q) ||
        asset.altText.toLowerCase().includes(q) ||
        (asset.estudioExportRef?.toLowerCase().includes(q) ?? false) ||
        asset.tags.some((tg) => tg.toLowerCase().includes(q))
      );
    });
  }, [assets, typeFilter, sourceFilter, selectedTag, searchQuery]);

  function resolveAssetPreviewSrc(asset: MarketingMediaAssetRecord): string | null {
    if (asset.resolvedPreviewUrl) return asset.resolvedPreviewUrl;
    if (
      asset.sourceKind === "estudio_export" &&
      asset.estudioExportRef &&
      ctx.estudioEnabled
    ) {
      return `/api/v1/estudio/ui/api/workspace/assets?id=${encodeURIComponent(asset.estudioExportRef)}`;
    }
    return null;
  }

  async function handleFileSelection(e: React.ChangeEvent<HTMLInputElement>) {
    setFeedback(null);
    const file = e.target.files?.[0] ?? null;
    if (localPreviewUrl) {
      URL.revokeObjectURL(localPreviewUrl);
      setLocalPreviewUrl(null);
    }

    if (!file) {
      setSelectedFile(null);
      setFileMeta(null);
      return;
    }

    setSelectedFile(file);
    if (!uploadTitle.trim()) {
      const cleanName = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
      setUploadTitle(cleanName.slice(0, 140));
    }
    setLocalPreviewUrl(URL.createObjectURL(file));
    setInspectingFile(true);
    try {
      const meta = await inspectLocalFileMetadata(file);
      setFileMeta(meta);
    } finally {
      setInspectingFile(false);
    }
  }

  async function handleSignedUploadSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFile || !fileMeta) {
      setFeedback({ kind: "error", text: t("Selecione um arquivo válido antes de enviar.") });
      return;
    }
    if (!uploadTitle.trim()) {
      setFeedback({ kind: "error", text: t("Informe um título para identificar o ativo.") });
      return;
    }

    setFeedback(null);
    setIsUploading(true);
    try {
      setUploadProgressStep(t("1/3 Solicitando URL assinada de armazenamento..."));
      const signedRes = await createSignedMediaUploadAction({
        orgIdDaAba: ctx.activeOrg.id,
        brandId: uploadBrandId || null,
        fileName: selectedFile.name,
        mimeType: fileMeta.mimeType,
        fileSizeBytes: selectedFile.size,
      });

      if (!signedRes.ok) {
        setFeedback({ kind: "error", text: signedRes.error });
        return;
      }

      setUploadProgressStep(t("2/3 Enviando arquivo diretamente para o Storage privado..."));
      const putRes = await fetch(signedRes.data.signedUploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": fileMeta.mimeType,
        },
        body: selectedFile,
      });

      if (!putRes.ok) {
        setFeedback({
          kind: "error",
          text: t("A transferência para o Storage falhou. Verifique sua conexão e tente novamente."),
        });
        return;
      }

      setUploadProgressStep(t("3/3 Registrando dimensões, duração e metadados na biblioteca..."));
      const regRes = await registerMediaAssetAction({
        orgIdDaAba: ctx.activeOrg.id,
        brandId: uploadBrandId || null,
        sourceKind: "upload",
        title: uploadTitle.trim(),
        altText: uploadAltText.trim(),
        tags: parseTagsInput(uploadTags),
        mediaType: fileMeta.mediaType,
        mimeType: fileMeta.mimeType,
        storageBucket: signedRes.data.bucket,
        storagePath: signedRes.data.storagePath,
        fileSizeBytes: selectedFile.size,
        width: fileMeta.width,
        height: fileMeta.height,
        aspectRatio: fileMeta.aspectRatio,
        durationSeconds: fileMeta.durationSeconds,
      });

      if (!regRes.ok) {
        setFeedback({ kind: "error", text: regRes.error });
        return;
      }

      if (localPreviewUrl) {
        URL.revokeObjectURL(localPreviewUrl);
      }
      setSelectedFile(null);
      setLocalPreviewUrl(null);
      setFileMeta(null);
      setUploadTitle("");
      setUploadAltText("");
      setUploadTags("");
      setActiveTab("library");
      setFeedback({
        kind: "ok",
        text: t("Arquivo enviado e catalogado com sucesso na biblioteca da empresa."),
      });
      router.refresh();
    } catch {
      setFeedback({
        kind: "error",
        text: t("Erro inesperado ao transferir o arquivo. Tente novamente."),
      });
    } finally {
      setIsUploading(false);
      setUploadProgressStep(null);
    }
  }

  function handleExternalUrlSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);

    const trimmedUrl = extUrl.trim();
    if (!isSafePublicHttpsMediaUrl(trimmedUrl)) {
      setFeedback({
        kind: "error",
        text: t(
          "Informe uma URL HTTPS pública válida (endereços locais ou privados são bloqueados por segurança).",
        ),
      });
      return;
    }
    if (!extTitle.trim()) {
      setFeedback({ kind: "error", text: t("Informe um título para o ativo externo.") });
      return;
    }

    const medidas = extMediaType === "image" ? medidasDaImagemExterna(extWidth, extHeight) : null;
    if (medidas === false) {
      setFeedback({ kind: "error", text: t("Informe a largura e a altura em pixels, com números inteiros de 1 a 32768, ou deixe os dois campos em branco.") });
      return;
    }

    const inferred = inferMediaTypeFromMimeOrName("", trimmedUrl);
    const mimeType =
      extMediaType === "document"
        ? "application/pdf"
        : extMediaType === "video"
          ? inferred.mediaType === "video" ? inferred.mimeType : "video/mp4"
          : mimeDaFotoNoLink(trimmedUrl) || extMime;
    if (!mimeType) {
      setFeedback({ kind: "error", text: t("Selecione o formato da imagem para continuar.") });
      return;
    }

    startTransition(async () => {
      const res = await registerMediaAssetAction({
        orgIdDaAba: ctx.activeOrg.id,
        brandId: extBrandId || null,
        sourceKind: "external_url",
        title: extTitle.trim(),
        altText: extAltText.trim(),
        tags: parseTagsInput(extTags),
        mediaType: extMediaType,
        mimeType,
        publicUrl: trimmedUrl,
        ...medidas,
      });

      if (!res.ok) {
        setFeedback({ kind: "error", text: t(res.error) });
        return;
      }

      setExtUrl("");
      limparMedidas();
      setExtTitle("");
      setExtAltText("");
      setExtTags("");
      setActiveTab("library");
      setFeedback({ kind: "ok", text: t("Mídia HTTPS cadastrada na biblioteca da empresa.") });
      router.refresh();
    });
  }

  async function handleRefreshEstudioExports() {
    setFeedback(null);
    setSyncingEstudio(true);
    try {
      const res = await fetch("/api/v1/estudio/status", {
        method: "GET",
        cache: "no-store",
      });
      const json = (await res.json()) as {
        data?: {
          exports?: Array<{ id: string; name: string; bytes: number; created_at: string }>;
          media_assets?: Array<{ id: string; name: string; bytes: number; created_at: string }>;
        };
        error?: { message?: string };
      };

      if (!res.ok || !json.data) {
        setFeedback({
          kind: "error",
          text: json.error?.message ?? t("Não foi possível consultar o Estúdio neste momento."),
        });
        return;
      }

      const rawList = json.data.media_assets ?? json.data.exports ?? [];
      const seen = new Set<string>();
      const normalized: EstudioExportItem[] = [];
      for (const item of rawList) {
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        normalized.push({
          id: item.id,
          name: item.name || "exportacao.mp4",
          bytes: item.bytes ?? 0,
          createdAt: item.created_at || new Date().toISOString(),
        });
      }
      setEstudioExports(normalized);
      setFeedback({
        kind: "ok",
        text: t("Sincronização concluída: {n} ativo(s) localizado(s) no Estúdio.").replace(
          "{n}",
          String(normalized.length),
        ),
      });
    } catch {
      setFeedback({
        kind: "error",
        text: t("Falha de comunicação ao atualizar as exportações do Estúdio."),
      });
    } finally {
      setSyncingEstudio(false);
    }
  }

  function handleLinkEstudioExport(item: EstudioExportItem) {
    if (linkedEstudioRefs.has(item.id)) return;
    setFeedback(null);
    setLinkingExportId(item.id);

    const inferred = inferMediaTypeFromMimeOrName("", item.name);
    const cleanTitle = item.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim();

    startTransition(async () => {
      try {
        const res = await registerMediaAssetAction({
          orgIdDaAba: ctx.activeOrg.id,
          brandId: estudioBrandId || null,
          sourceKind: "estudio_export",
          estudioExportRef: item.id,
          title: (cleanTitle || item.name).slice(0, 180),
          altText: "",
          tags: parseTagsInput(estudioTagInput),
          mediaType: inferred.mediaType,
          mimeType: inferred.mimeType,
          fileSizeBytes: item.bytes > 0 ? item.bytes : null,
        });

        if (!res.ok) {
          setFeedback({ kind: "error", text: res.error });
          return;
        }

        setFeedback({
          kind: "ok",
          text: t(
            "\"{nome}\" vinculado por referência sem duplicar armazenamento. Já disponível para postagens!",
          ).replace("{nome}", item.name),
        });
        router.refresh();
      } finally {
        setLinkingExportId(null);
      }
    });
  }

  return (
    <div className="mx-auto flex min-w-0 max-w-7xl flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Biblioteca de Mídias")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Acervo único da empresa com upload direto por URL assinada, leitura automática de dimensões/duração e vínculo direto com exportações do Estúdio.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {ctx.canManageConnections ? (
            <Button asChild size="sm" variant="outline">
              <Link href="/app/marketing/midias?fonte=drive" prefetch={false}>{t("Vincular pasta do Drive")}</Link>
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            onClick={() => setActiveTab("upload")}
          >
            <UploadSimple size={16} aria-hidden />
            <span>{t("Enviar arquivo")}</span>
          </Button>
          {ctx.estudioEnabled ? (
            <Button asChild size="sm" variant="secondary">
              <Link href="/app/estudio">
                <Palette size={16} aria-hidden />
                <span>{t("Abrir Estúdio")}</span>
              </Link>
            </Button>
          ) : null}
        </div>
      </header>

      {/* Resumo quantitativo real */}
      <section
        aria-label={t("Resumo do acervo da empresa")}
        className="grid grid-cols-2 gap-3 sm:grid-cols-5"
      >
        <div className="rounded-xl border bg-card p-3.5">
          <p className="text-xs text-muted-foreground">{t("Total de ativos")}</p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
            {stats.total}
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3.5">
          <p className="text-xs text-muted-foreground">{t("Imagens")}</p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
            {stats.images}
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3.5">
          <p className="text-xs text-muted-foreground">{t("Vídeos")}</p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
            {stats.videos}
          </p>
        </div>
        <div className="rounded-xl border bg-card p-3.5">
          <p className="text-xs text-muted-foreground">{t("Documentos PDF")}</p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
            {stats.documents}
          </p>
        </div>
        <div className="col-span-2 rounded-xl border bg-card p-3.5 sm:col-span-1">
          <p className="text-xs text-muted-foreground">{t("Vindos do Estúdio")}</p>
          <p className="mt-1.5 text-2xl font-semibold tabular-nums text-foreground">
            {stats.estudioLinked}
          </p>
        </div>
      </section>

      {/* Navegação interna da biblioteca */}
      <nav
        aria-label={t("Seções da biblioteca de mídias")}
        className="flex flex-wrap items-center gap-2 border-b pb-3"
      >
        {(
          [
            { id: "library", label: t("Acervo da empresa"), icon: ImageIcon, badge: stats.total },
            { id: "upload", label: t("Upload seguro"), icon: UploadSimple },
            { id: "external_url", label: t("Cadastrar URL HTTPS"), icon: Globe },
            {
              id: "estudio",
              label: t("Exportações do Estúdio"),
              icon: MonitorPlay,
              badge: estudioExports.length,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon size={15} aria-hidden />
              <span>{tab.label}</span>
              {"badge" in tab && typeof tab.badge === "number" ? (
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[11px] tabular-nums",
                    active ? "bg-primary-foreground/20" : "bg-background",
                  )}
                >
                  {tab.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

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

      {/* ABA 1: UPLOAD ASSINADO REAL */}
      {activeTab === "upload" ? (
        <section className="rounded-xl border bg-card p-5">
          <h2 className="text-base font-semibold text-foreground">
            {t("Enviar novo arquivo para o Storage privado")}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "Formatos aceitos: JPG, PNG, WebP, GIF, MP4, MOV, WebM e PDF (até 250 MB). As dimensões, proporção e duração são lidas automaticamente antes do registro.",
            )}
          </p>

          <form onSubmit={handleSignedUploadSubmit} className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-7">
              <div className="space-y-1.5">
                <Label htmlFor="media-file-input" className="text-xs">
                  {t("Arquivo de mídia")}
                </Label>
                <Input
                  id="media-file-input"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,application/pdf"
                  onChange={handleFileSelection}
                  disabled={isUploading}
                  className="text-xs file:mr-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-1 file:text-xs file:font-medium file:text-primary"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="upload-title" className="text-xs">
                    {t("Título do ativo")}
                  </Label>
                  <Input
                    id="upload-title"
                    value={uploadTitle}
                    onChange={(e) => setUploadTitle(e.target.value)}
                    maxLength={180}
                    placeholder={t("Ex.: Criativo vertical campanha de inverno")}
                    required
                    className="h-9 text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="upload-brand" className="text-xs">
                    {t("Marca associada (opcional)")}
                  </Label>
                  <select
                    id="upload-brand"
                    value={uploadBrandId}
                    onChange={(e) => setUploadBrandId(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">{t("Todas as marcas da empresa")}</option>
                    {marcasDeCadastro.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="upload-alt" className="text-xs">
                    {t("Texto alternativo (acessibilidade)")}
                  </Label>
                  <Input
                    id="upload-alt"
                    value={uploadAltText}
                    onChange={(e) => setUploadAltText(e.target.value)}
                    maxLength={1000}
                    placeholder={t("Descreva a cena ou conteúdo visual...")}
                    className="h-9 text-xs"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="upload-tags" className="text-xs">
                    {t("Etiquetas separadas por vírgula")}
                  </Label>
                  <Input
                    id="upload-tags"
                    value={uploadTags}
                    onChange={(e) => setUploadTags(e.target.value)}
                    placeholder={t("Ex.: institucional, reels, produto")}
                    className="h-9 text-xs"
                  />
                </div>
              </div>

              {uploadProgressStep ? (
                <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3.5 py-2.5 text-xs font-medium text-foreground">
                  <CircleNotch size={16} className="animate-spin text-primary" aria-hidden />
                  <span>{uploadProgressStep}</span>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={!selectedFile || inspectingFile || isUploading}
                >
                  <UploadSimple size={16} aria-hidden />
                  <span>{isUploading ? t("Enviando...") : t("Enviar e catalogar")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isUploading}
                  onClick={() => setActiveTab("library")}
                >
                  {t("Cancelar")}
                </Button>
              </div>
            </div>

            {/* Painel lateral de leitura técnica client-side antes do envio */}
            <div className="rounded-xl border bg-muted/20 p-4 lg:col-span-5">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("Inspeção técnica do arquivo")}
              </p>

              {!selectedFile ? (
                <p className="mt-3 text-xs text-muted-foreground">
                  {t(
                    "Ao escolher um arquivo no computador ou celular, a prévia e os metadados reais aparecerão aqui antes do envio.",
                  )}
                </p>
              ) : inspectingFile ? (
                <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                  <CircleNotch size={16} className="animate-spin" aria-hidden />
                  <span>{t("Lendo dimensões e duração do arquivo...")}</span>
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  {localPreviewUrl && fileMeta?.mediaType === "video" ? (
                    <video
                      src={localPreviewUrl}
                      controls
                      preload="metadata"
                      className="h-48 w-full rounded-lg bg-black object-contain"
                    />
                  ) : localPreviewUrl && fileMeta?.mediaType === "image" ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={localPreviewUrl}
                      alt={uploadTitle || selectedFile.name}
                      className="h-48 w-full rounded-lg bg-muted object-contain"
                    />
                  ) : (
                    <div className="flex h-32 items-center justify-center rounded-lg border bg-background">
                      <FileText size={32} className="text-muted-foreground" aria-hidden />
                    </div>
                  )}

                  <dl className="grid grid-cols-2 gap-2 text-xs">
                    <div className="rounded-md border bg-background p-2">
                      <dt className="text-[11px] text-muted-foreground">{t("Formato MIME")}</dt>
                      <dd className="mt-0.5 truncate font-mono font-medium text-foreground">
                        {fileMeta?.mimeType ?? selectedFile.type}
                      </dd>
                    </div>
                    <div className="rounded-md border bg-background p-2">
                      <dt className="text-[11px] text-muted-foreground">{t("Tamanho")}</dt>
                      <dd className="mt-0.5 font-medium text-foreground">
                        {formatBytesHuman(selectedFile.size)}
                      </dd>
                    </div>
                    <div className="rounded-md border bg-background p-2">
                      <dt className="text-[11px] text-muted-foreground">{t("Dimensões / Proporção")}</dt>
                      <dd className="mt-0.5 font-medium text-foreground">
                        {fileMeta?.width && fileMeta?.height
                          ? `${fileMeta.width}×${fileMeta.height} (${fileMeta.aspectRatio ?? "—"})`
                          : t("Não aplicável")}
                      </dd>
                    </div>
                    <div className="rounded-md border bg-background p-2">
                      <dt className="text-[11px] text-muted-foreground">{t("Duração")}</dt>
                      <dd className="mt-0.5 font-medium text-foreground">
                        {fileMeta?.durationSeconds !== null && fileMeta?.durationSeconds !== undefined
                          ? `${fileMeta.durationSeconds}s`
                          : t("Não aplicável")}
                      </dd>
                    </div>
                  </dl>
                </div>
              )}
            </div>
          </form>
        </section>
      ) : null}

      {/* ABA 2: CADASTRO POR URL HTTPS SEGURA */}
      {activeTab === "external_url" ? (
        <section className="rounded-xl border bg-card p-5">
          <h2 className="text-base font-semibold text-foreground">
            {t("Cadastrar ativo por URL HTTPS externa")}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "Vincule arquivos hospedados em CDNs públicos com HTTPS. Endereços HTTP sem criptografia ou IPs internos são recusados automaticamente.",
            )}
          </p>

          <form onSubmit={handleExternalUrlSubmit} className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="space-y-1.5 sm:col-span-8">
                <Label htmlFor="ext-https-url" className="text-xs">
                  {t("URL HTTPS pública")}
                </Label>
                <Input
                  id="ext-https-url"
                  type="url"
                  value={extUrl}
                  onChange={(e) => {
                    if (extUrl.trim() && extUrl.trim() !== e.target.value.trim()) limparMedidas();
                    setExtUrl(e.target.value);
                  }}
                  placeholder={t("Informe o endereço seguro da mídia (/midias/criativo.mp4)")}
                  required
                  className="h-9 text-xs"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-4">
                <Label htmlFor="ext-media-type" className="text-xs">
                  {t("Tipo de mídia")}
                </Label>
                <select
                  id="ext-media-type"
                  value={extMediaType}
                  onChange={(e) => {
                    setExtMediaType(e.target.value as "image" | "video" | "document");
                    limparMedidas();
                  }}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="image">{t("Imagem")}</option>
                  <option value="video">{t("Vídeo")}</option>
                  <option value="document">{t("Documento PDF")}</option>
                </select>
              </div>
            </div>

            {extMediaType === "image" && (
              <fieldset className="min-w-0 space-y-2">
                <legend className="text-xs font-medium">{t("Dimensões declaradas (opcional)")}</legend>
                <div className="space-y-1">
                  <Label htmlFor="ext-photo-mime" className="text-xs">{t("Formato da imagem")}</Label>
                  <select
                    id="ext-photo-mime"
                    value={mimeDaFotoNoLink(extUrl) || extMime}
                    disabled={Boolean(mimeDaFotoNoLink(extUrl))}
                    onChange={(e) => setExtMime(e.target.value)}
                    className="h-9 w-full rounded-md border bg-background px-2 text-xs text-foreground disabled:opacity-80"
                  >
                    <option value="">{t("Selecione o tipo")}</option>
                    <option value="image/jpeg">JPEG</option>
                    <option value="image/png">PNG</option>
                    <option value="image/webp">WebP</option>
                    <option value="image/gif">GIF</option>
                  </select>
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2 sm:max-w-md">
                  <div className="space-y-1.5">
                    <Label htmlFor="ext-width" className="text-xs">{t("Largura em pixels")}</Label>
                    <Input id="ext-width" type="text" inputMode="numeric" value={extWidth}
                      onChange={(e) => setExtWidth(e.target.value)} aria-describedby="ext-dimensions-help"
                      placeholder="1080" className="h-9 text-xs" />
                  </div>
                  <span aria-hidden className="flex h-9 items-center text-muted-foreground">×</span>
                  <div className="space-y-1.5">
                    <Label htmlFor="ext-height" className="text-xs">{t("Altura em pixels")}</Label>
                    <Input id="ext-height" type="text" inputMode="numeric" value={extHeight}
                      onChange={(e) => setExtHeight(e.target.value)} aria-describedby="ext-dimensions-help"
                      placeholder="1920" className="h-9 text-xs" />
                  </div>
                </div>
                <p id="ext-dimensions-help" className="max-w-2xl text-xs text-muted-foreground">
                  {t("Para o Story do Instagram, informe medidas na proporção 9:16, por exemplo, 1080 × 1920. A Helena não mede a foto pelo link. Para conferir automaticamente, envie o arquivo à biblioteca.")}
                </p>
              </fieldset>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="ext-title" className="text-xs">
                  {t("Título do ativo")}
                </Label>
                <Input
                  id="ext-title"
                  value={extTitle}
                  onChange={(e) => setExtTitle(e.target.value)}
                  maxLength={180}
                  placeholder={t("Ex.: Vídeo manifesto institucional")}
                  required
                  className="h-9 text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ext-brand" className="text-xs">
                  {t("Marca associada (opcional)")}
                </Label>
                <select
                  id="ext-brand"
                  value={extBrandId}
                  onChange={(e) => setExtBrandId(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="">{t("Todas as marcas da empresa")}</option>
                  {marcasDeCadastro.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ext-tags" className="text-xs">
                  {t("Etiquetas (vírgula)")}
                </Label>
                <Input
                  id="ext-tags"
                  value={extTags}
                  onChange={(e) => setExtTags(e.target.value)}
                  placeholder={t("Ex.: campanha, manifesto")}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ext-alt" className="text-xs">
                {t("Texto alternativo (opcional)")}
              </Label>
              <Input
                id="ext-alt"
                value={extAltText}
                onChange={(e) => setExtAltText(e.target.value)}
                maxLength={1000}
                placeholder={t("Descrição acessível para leitores de tela...")}
                className="h-9 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={isPending}>
                <Plus size={16} aria-hidden />
                <span>{t("Registrar URL na biblioteca")}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setActiveTab("library")}
              >
                {t("Cancelar")}
              </Button>
            </div>
          </form>
        </section>
      ) : null}

      {/* ABA 3: EXPORTAÇÕES DO ESTÚDIO (VÍNCULO POR REFERÊNCIA SEM REUPLOAD) */}
      {activeTab === "estudio" ? (
        <section className="rounded-xl border bg-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
                <MonitorPlay size={18} aria-hidden />
                <span>{t("Exportações do Estúdio")}</span>
              </h2>
              <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
                {t(
                  "Vincule vídeos e artes renderizados no Estúdio diretamente por referência, sem baixar nem reenviar arquivos duplicados.",
                )}
              </p>
            </div>

            {ctx.estudioEnabled ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={syncingEstudio}
                  onClick={handleRefreshEstudioExports}
                >
                  <ArrowsClockwise
                    size={15}
                    className={cn(syncingEstudio && "animate-spin")}
                    aria-hidden
                  />
                  <span>{syncingEstudio ? t("Sincronizando...") : t("Atualizar lista")}</span>
                </Button>
                <Button asChild size="sm" variant="secondary">
                  <Link href="/app/estudio">
                    <Palette size={15} aria-hidden />
                    <span>{t("Criar no Estúdio")}</span>
                  </Link>
                </Button>
              </div>
            ) : null}
          </div>

          {!ctx.estudioEnabled ? (
            <div className="mt-4 rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
              {t(
                "O módulo opcional do Estúdio não está habilitado nesta instalação. Você ainda pode enviar vídeos e imagens pelo upload seguro acima.",
              )}
            </div>
          ) : (
            <>
              <div className="mt-4 grid grid-cols-1 gap-3 rounded-lg border bg-muted/20 p-3.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="estudio-link-brand" className="text-xs">
                    {t("Marca padrão ao vincular (opcional)")}
                  </Label>
                  <select
                    id="estudio-link-brand"
                    value={estudioBrandId}
                    onChange={(e) => setEstudioBrandId(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-xs text-foreground shadow-xs focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">{t("Todas as marcas da empresa")}</option>
                    {marcasDeCadastro.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="estudio-link-tags" className="text-xs">
                    {t("Etiquetas aplicadas ao vincular (opcional)")}
                  </Label>
                  <Input
                    id="estudio-link-tags"
                    value={estudioTagInput}
                    onChange={(e) => setEstudioTagInput(e.target.value)}
                    placeholder={t("Ex.: estudio, corte-vertical")}
                    className="h-9 text-xs"
                  />
                </div>
              </div>

              {estudioExports.length === 0 ? (
                <div className="mt-4 rounded-lg border border-dashed px-4 py-10 text-center">
                  <p className="text-sm font-medium text-foreground">
                    {t("Nenhuma exportação pronta localizada no Estúdio desta empresa")}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t(
                      "Exporte um vídeo ou peça gráfica no Estúdio e clique em Atualizar lista para vinculá-lo aqui em 1 clique.",
                    )}
                  </p>
                </div>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                  {estudioExports.map((exp) => {
                    const existingAsset = linkedEstudioRefs.get(exp.id);
                    const previewEndpoint = `/api/v1/estudio/ui/api/workspace/assets?id=${encodeURIComponent(exp.id)}`;
                    const inferred = inferMediaTypeFromMimeOrName("", exp.name);

                    return (
                      <article
                        key={exp.id}
                        className="flex flex-col justify-between gap-3 rounded-xl border bg-background p-3.5"
                      >
                        <div className="space-y-2.5">
                          <div className="overflow-hidden rounded-lg border bg-black/95">
                            {inferred.mediaType === "video" ? (
                              <video
                                src={previewEndpoint}
                                controls
                                preload="metadata"
                                className="h-44 w-full object-contain"
                              />
                            ) : (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={previewEndpoint}
                                alt={exp.name}
                                loading="lazy"
                                className="h-44 w-full bg-muted object-contain"
                              />
                            )}
                          </div>

                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-foreground">
                              {exp.name}
                            </p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {formatBytesHuman(exp.bytes)} ·{" "}
                              {formatMarketingDateTime(exp.createdAt, localeTag, tz)}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5">
                          <span className="font-mono text-[11px] text-muted-foreground">
                            ref: {exp.id.slice(0, 14)}
                          </span>
                          {existingAsset ? (
                            <Badge variant="secondary" className="gap-1 text-xs">
                              <Check size={13} aria-hidden />
                              <span>
                                {t("Já vinculado ({n} uso(s))").replace(
                                  "{n}",
                                  String(existingAsset.usedInPostsCount),
                                )}
                              </span>
                            </Badge>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              disabled={isPending && linkingExportId === exp.id}
                              onClick={() => handleLinkEstudioExport(exp)}
                            >
                              <LinkIcon size={14} aria-hidden />
                              <span>{t("Vincular ao Marketing")}</span>
                            </Button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>
      ) : null}

      {/* ABA PRINCIPAL: GRADE E FILTROS DA BIBLIOTECA */}
      {activeTab === "library" ? (
        <>
          <section className="space-y-3 rounded-xl border bg-card p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("Filtrar por tipo")}>
                {(
                  [
                    { id: "all", label: t("Todos") },
                    { id: "image", label: t("Imagens") },
                    { id: "video", label: t("Vídeos") },
                    { id: "document", label: t("Documentos") },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTypeFilter(item.id)}
                    className={cn(
                      "rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                      typeFilter === item.id
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex min-w-0 flex-[1_1_26rem] flex-wrap items-center justify-end gap-2">
                <select
                  aria-label={t("Filtrar por origem do ativo")}
                  value={sourceFilter}
                  onChange={(e) => setSourceFilter(e.target.value as SourceFilter)}
                  className="h-9 max-w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="all">{t("Todas as origens")}</option>
                  <option value="upload">{t("Upload direto")}</option>
                  <option value="estudio_export">{t("Referência do Estúdio")}</option>
                  <option value="external_url">{t("URL HTTPS")}</option>
                </select>

                <div className="relative min-w-0 flex-[1_1_15rem] sm:max-w-xs">
                  <MagnifyingGlass
                    size={15}
                    aria-hidden
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t("Buscar por título, tag ou texto alt...")}
                    aria-label={t("Buscar na biblioteca de mídias")}
                    className="h-9 pl-9 text-xs"
                  />
                </div>
              </div>
            </div>

            {allTags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 border-t pt-2.5">
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                  <Tag size={13} aria-hidden />
                  {t("Tags:")}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedTag(null)}
                  className={cn(
                    "rounded-full px-2.5 py-0.5 text-[11px] font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                    selectedTag === null
                      ? "bg-foreground text-background"
                      : "bg-muted text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t("Todas")}
                </button>
                {allTags.map(([tg, count]) => (
                  <button
                    key={tg}
                    type="button"
                    onClick={() => setSelectedTag(selectedTag === tg ? null : tg)}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[11px] font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                      selectedTag === tg
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground",
                    )}
                  >
                    #{tg} ({count})
                  </button>
                ))}
              </div>
            ) : null}
          </section>

          {filteredAssets.length === 0 ? (
            <section className="flex flex-col items-center justify-center rounded-xl border border-dashed bg-card px-6 py-14 text-center">
              <ImageIcon size={36} className="text-muted-foreground" aria-hidden />
              <h2 className="mt-3 text-base font-semibold text-foreground">
                {assets.length === 0
                  ? t("Sua biblioteca de mídias ainda está vazia")
                  : t("Nenhum ativo corresponde aos filtros aplicados")}
              </h2>
              <p className="mt-1 max-w-md text-sm text-muted-foreground">
                {assets.length === 0
                  ? t(
                      "Envie imagens, vídeos ou PDFs pelo upload assinado ou vincule exportações do Estúdio sem duplicar espaço.",
                    )
                  : t("Limpe a busca, a etiqueta ou o filtro de formato para exibir todo o acervo.")}
              </p>
              <div className="mt-5 flex flex-wrap justify-center gap-2">
                {assets.length === 0 ? (
                  <>
                    <Button type="button" size="sm" onClick={() => setActiveTab("upload")}>
                      <UploadSimple size={15} aria-hidden />
                      <span>{t("Enviar primeiro arquivo")}</span>
                    </Button>
                    {ctx.estudioEnabled ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setActiveTab("estudio")}
                      >
                        <MonitorPlay size={15} aria-hidden />
                        <span>{t("Ver exportações do Estúdio")}</span>
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setTypeFilter("all");
                      setSourceFilter("all");
                      setSelectedTag(null);
                      setSearchQuery("");
                    }}
                  >
                    {t("Limpar todos os filtros")}
                  </Button>
                )}
              </div>
            </section>
          ) : (
            <section
              aria-label={t("Grade de ativos da biblioteca")}
              className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
            >
              {filteredAssets.map((asset) => {
                const previewSrc = resolveAssetPreviewSrc(asset);
                return (
                  <article
                    key={asset.id}
                    className="flex min-w-0 flex-col justify-between overflow-hidden rounded-xl border bg-card transition-shadow hover:shadow-sm"
                  >
                    <div>
                      <div className="relative border-b bg-muted/30">
                        {asset.mediaType === "video" && previewSrc ? (
                          <video
                            src={previewSrc}
                            poster={asset.coverUrl ?? undefined}
                            controls
                            preload="metadata"
                            className="h-48 w-full bg-black object-contain"
                          />
                        ) : asset.mediaType === "image" && previewSrc ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={previewSrc}
                            alt={asset.altText || asset.title}
                            loading="lazy"
                            className="h-48 w-full object-contain"
                          />
                        ) : (
                          <div className="flex h-48 flex-col items-center justify-center gap-2 p-4 text-center">
                            {asset.mediaType === "video" ? (
                              <VideoCamera size={30} className="text-muted-foreground" aria-hidden />
                            ) : (
                              <FileText size={30} className="text-muted-foreground" aria-hidden />
                            )}
                            <span className="text-xs text-muted-foreground">
                              {asset.mediaType === "document"
                                ? t("Documento PDF")
                                : t("Prévia sob demanda")}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="space-y-2 p-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <Badge variant="outline" className="text-[11px]">
                            {SOURCE_LABELS[asset.sourceKind]}
                          </Badge>
                          <Badge
                            variant={asset.usedInPostsCount > 0 ? "secondary" : "outline"}
                            className="text-[11px] tabular-nums"
                          >
                            {asset.usedInPostsCount === 1
                              ? t("Em 1 postagem")
                              : t("Em {n} postagens").replace(
                                  "{n}",
                                  String(asset.usedInPostsCount),
                                )}
                          </Badge>
                        </div>

                        <h3 className="line-clamp-1 break-words text-sm font-semibold text-foreground">
                          {asset.title}
                        </h3>

                        <p className="text-xs text-muted-foreground">
                          {asset.width && asset.height
                            ? `${asset.width}×${asset.height}${asset.aspectRatio ? ` (${asset.aspectRatio})` : ""} · `
                            : ""}
                          {asset.durationSeconds !== null
                            ? `${Math.round(asset.durationSeconds)}s · `
                            : ""}
                          {formatBytesHuman(asset.fileSizeBytes)}
                        </p>

                        {asset.tags.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {asset.tags.slice(0, 4).map((tg) => (
                              <span
                                key={tg}
                                className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground"
                              >
                                #{tg}
                              </span>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/15 px-3.5 py-2.5">
                      <button
                        type="button"
                        onClick={() => setInspectedAsset(asset)}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <Eye size={14} aria-hidden />
                        <span>{t("Inspecionar")}</span>
                      </button>

                      {midiaDisponivel(ctx, asset) ? (
                        <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                          <Link href={linkDaBiblioteca(asset)}>{t("Usar em postagem")}</Link>
                        </Button>
                      ) : (
                        <span className="text-xs">{t("Confira a empresa, a marca e a disponibilidade da mídia.")}</span>
                      )}
                    </div>
                  </article>
                );
              })}
            </section>
          )}
        </>
      ) : null}

      {/* Modal acessível de inspeção e reprodução ampliada */}
      {inspectedAsset ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="asset-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border bg-card p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b pb-3">
              <div className="min-w-0">
                <h2 id="asset-modal-title" className="break-words text-base font-semibold text-foreground">
                  {inspectedAsset.title}
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {SOURCE_LABELS[inspectedAsset.sourceKind]} ·{" "}
                  {formatMarketingDateTime(inspectedAsset.createdAt, localeTag, tz)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedAsset(null)}
                aria-label={t("Fechar detalhes da mídia")}
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X size={18} aria-hidden />
              </button>
            </div>

            <div className="mt-4 overflow-hidden rounded-xl border bg-black/95">
              {(() => {
                const src = resolveAssetPreviewSrc(inspectedAsset);
                if (inspectedAsset.mediaType === "video" && src) {
                  return (
                    <video
                      src={src}
                      poster={inspectedAsset.coverUrl ?? undefined}
                      controls
                      preload="metadata"
                      className="max-h-96 w-full object-contain"
                    />
                  );
                }
                if (inspectedAsset.mediaType === "image" && src) {
                  return (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={src}
                      alt={inspectedAsset.altText || inspectedAsset.title}
                      className="max-h-96 w-full bg-muted object-contain"
                    />
                  );
                }
                return (
                  <div className="flex h-48 flex-col items-center justify-center gap-2 p-6 text-center text-white">
                    <FileText size={32} aria-hidden />
                    <span className="text-xs">{inspectedAsset.mimeType}</span>
                    {src ? (
                      <a
                        href={src}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md bg-white/10 px-3 py-1.5 text-xs underline"
                      >
                        <span>{t("Abrir documento em nova guia")}</span>
                        <ArrowSquareOut size={13} aria-hidden />
                      </a>
                    ) : null}
                  </div>
                );
              })()}
            </div>

            <dl className="mt-4 grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
              <div className="rounded-lg border p-2.5">
                <dt className="text-[11px] text-muted-foreground">{t("Uso em postagens")}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-foreground">
                  {inspectedAsset.usedInPostsCount}
                </dd>
              </div>
              <div className="rounded-lg border p-2.5">
                <dt className="text-[11px] text-muted-foreground">{t("Dimensões")}</dt>
                <dd className="mt-0.5 font-semibold text-foreground">
                  {inspectedAsset.width && inspectedAsset.height
                    ? `${inspectedAsset.width}×${inspectedAsset.height} (${inspectedAsset.aspectRatio ?? "—"})`
                    : "—"}
                </dd>
              </div>
              <div className="rounded-lg border p-2.5">
                <dt className="text-[11px] text-muted-foreground">{t("Duração")}</dt>
                <dd className="mt-0.5 font-semibold text-foreground">
                  {inspectedAsset.durationSeconds !== null
                    ? `${inspectedAsset.durationSeconds}s`
                    : "—"}
                </dd>
              </div>
              <div className="rounded-lg border p-2.5">
                <dt className="text-[11px] text-muted-foreground">{t("Peso")}</dt>
                <dd className="mt-0.5 font-semibold text-foreground">
                  {formatBytesHuman(inspectedAsset.fileSizeBytes)}
                </dd>
              </div>
            </dl>

            {inspectedAsset.altText ? (
              <div className="mt-3 rounded-lg border bg-muted/30 p-3 text-xs">
                <span className="font-semibold text-foreground">{t("Texto alternativo:")} </span>
                <span className="text-muted-foreground">{inspectedAsset.altText}</span>
              </div>
            ) : null}

            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setInspectedAsset(null)}>
                {t("Fechar")}
              </Button>
              {midiaDisponivel(ctx, inspectedAsset) ? (
                <Button asChild size="sm">
                  <Link href={linkDaBiblioteca(inspectedAsset)}>{t("Criar postagem com esta mídia")}</Link>
                </Button>
              ) : (
                <span className="text-xs">{t("Confira a empresa, a marca e a disponibilidade da mídia.")}</span>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
