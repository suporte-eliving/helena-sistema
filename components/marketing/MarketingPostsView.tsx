"use client";

import Link from "next/link";
import { roleAtLeast } from "@/lib/auth/types";
import { ImportarCarrossel } from "./ImportarCarrossel";
import { enviarCarrossel, type CarrosselLido } from "./enviar-carrossel";
import { impedimentoDoDestino } from "./destino-do-compositor";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react";
import { medidasDaImagemExterna, mimeDaFotoNoLink, referenciaDaBiblioteca } from "@/app/app/marketing/_lib/midia-do-compositor";

import {
  createSignedMediaUploadAction,
  registerMediaAssetAction,
} from "@/app/app/marketing/actions";
import type {
  EstudioExportItem,
  MarketingCampaignRecord,
  MarketingMediaAssetRecord,
  MarketingPostRecord,
  MarketingTeamMember,
  MarketingWorkspaceContext,
} from "@/app/app/marketing/_lib/types";
import {
  duplicateMarketingPostAction,
  saveMarketingPostDraftAction,
  transitionMarketingPostWorkflowAction,
} from "@/app/app/marketing/workflow-actions";
import {
  formatBytesHuman,
  formatMarketingDateTime,
} from "@/components/marketing/date-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { ApiResponse } from "@/lib/api/wrappers";
import {
  findCapabilityEntry,
  getNetworkLabel,
  getProviderTitle,
  isSafePublicHttpsMediaUrl,
  isValidIanaTimeZone,
  localDateTimeToUtcIso,
  marketingPostPayloadSchema,
  utcIsoToLocalDateTime,
  type AuthorizedDestination,
  type MarketingMediaReference,
  type PostTargetOverride,
  type PostTargetSelection,
} from "@/lib/channels/marketing/contracts";
import type { MarketingDriveFile, MarketingDriveWorkspace } from "@/lib/marketing/drive";
import { horarioEditorial } from "@/lib/marketing/horario-editorial";
import { statusEditorialNoBanco, temInstante } from "@/lib/marketing/status-editorial";
import { aceitaFormatoDePagina, impedimentoDaPagina } from "@/lib/channels/marketing/facebook-formatos";
import { formatoDeFotosDoDestino, impedimentoDeVideosInstagram } from "@/lib/channels/marketing/instagram-imagens";
import { resolveEffectiveTargetPayload, resolveTargetOverride } from "@/lib/channels/marketing/workflow-model";
import {
  ArrowsClockwise,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  Check,
  CheckCircle,
  Clock,
  Copy,
  Eye,
  FileText,
  ImageIcon,
  MagnifyingGlass,
  PaperPlaneTilt,
  PencilSimple,
  Plus,
  Sparkle,
  Trash,
  UploadSimple,
  VideoCamera,
  Warning,
  X,
} from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

const IANA_TIMEZONES = [
  "America/Sao_Paulo",
  "America/Manaus",
  "America/Fortaleza",
  "America/Recife",
  "America/Bahia",
  "America/Belem",
  "America/Cuiaba",
  "America/Buenos_Aires",
  "America/New_York",
  "Europe/Lisbon",
  "Europe/Madrid",
  "UTC",
] as const;

const POST_STATUS_LABELS = {
  draft: "Rascunho",
  review: "Em aprovação",
  changes_requested: "Ajustes pedidos",
  approved: "Aprovado",
  scheduled: "Agendado",
  processing: "Publicando",
  published: "Publicado",
  partial: "Falha parcial",
  failed: "Falhou",
  unknown: "Reconciliando",
  cancelled: "Cancelado",
} as const;

const DELIVERY_STATUS_LABELS = {
  queued: "Na fila",
  preparing: "Preparando…",
  sending: "Enviando",
  submitted: "Aguardando confirmação",
  unknown: "Reconciliando",
  awaiting_reconciliation: "Aguardando confirmação",
  published: "Publicado",
  failed: "Falhou",
  cancelled: "Cancelado",
} as const;

function statusDaPostagem(status: string): keyof typeof POST_STATUS_LABELS {
  const chave = statusEditorialNoBanco(status);
  return Object.hasOwn(POST_STATUS_LABELS, chave) ? chave as keyof typeof POST_STATUS_LABELS : "unknown";
}

const ENTRY_KIND_LABELS = {
  post: "Postagem",
  idea: "Ideia",
  demand: "Demanda",
} as const;

const FORMAT_TYPE_LABELS = {
  feed: "Feed / Publicação padrão",
  reel: "Reels / Vídeo vertical",
  story: "Story (24h)",
  short: "Short vertical",
  document: "Documento / PDF Carrossel",
} as const;

const YOUTUBE_VISIBILITY_LABELS = {
  public: "Público",
  unlisted: "Não listado",
  private: "Privado",
} as const;

const VERTICAL_PRIVACY_LABELS = {
  PUBLIC_TO_EVERYONE: "Público para todos",
  MUTUAL_FOLLOW_FRIENDS: "Amigos em comum",
  FOLLOWER_OF_CREATOR: "Seguidores",
  SELF_ONLY: "Somente eu (privado)",
} as const;

interface LocalComposerDraftSnapshot {
  savedAt: string;
  title: string;
  content: string;
  entryKind: "post" | "idea" | "demand";
  brandId: string;
  campaignId: string;
  tagsText: string;
}

function makeTargetKey(target: { connection_id: string; destination_id: string }): string {
  return `${target.connection_id}:${target.destination_id}`;
}

// O nome exibido é o atual da conta autorizada, não uma cópia gravada na entrega.
// O número vale só nesta postagem e se repete para a mesma conta em versões anteriores.
function rotulosDasEntregas(
  post: MarketingPostRecord,
  ctx: MarketingWorkspaceContext,
  destinos: ReadonlyMap<string, AuthorizedDestination>,
  t: (texto: string) => string,
): string[] {
  const numeros = new Map<string, number>();
  const selecao = {
    organizationId: ctx.activeOrg.id, userId: ctx.userId, role: ctx.activeOrg.role, brandId: post.brandId ?? "",
  };
  return post.deliveries.map((entrega) => {
    const { connectionId, destinationId, platform, provider } = entrega;
    const chave = JSON.stringify([connectionId, destinationId, platform, provider]);
    const numero = numeros.get(chave) ?? numeros.size + 1;
    numeros.set(chave, numero);
    const rotulo = t("Destino") + " " + numero;
    if (post.organizationId !== ctx.activeOrg.id || !connectionId || !destinationId) return rotulo;
    const destino = destinos.get(connectionId + ":" + destinationId);
    if (!destino || destino.connectionId !== connectionId || destino.remoteDestinationId !== destinationId ||
        destino.network !== platform || destino.providerId !== provider ||
        impedimentoDoDestino(destino, selecao) !== null) return rotulo;

    const nome = destino.displayName?.trim();
    if (!nome || [destinationId, connectionId, destino.id, destino.nativePlatformId, destino.remoteConnectionRef].includes(nome)) {
      return rotulo;
    }
    return rotulo + " · " + nome;
  });
}

async function probeLocalFileMetadata(file: File): Promise<{
  width?: number;
  height?: number;
  durationSeconds?: number;
}> {
  if (typeof window === "undefined") return {};
  const objectUrl = URL.createObjectURL(file);
  try {
    if (file.type.startsWith("image/")) {
      return await new Promise((resolve) => {
        const img = new window.Image();
        img.onload = () =>
          resolve({ width: img.naturalWidth || undefined, height: img.naturalHeight || undefined });
        img.onerror = () => resolve({});
        img.src = objectUrl;
      });
    }
    if (file.type.startsWith("video/")) {
      return await new Promise((resolve) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.onloadedmetadata = () =>
          resolve({
            width: video.videoWidth || undefined,
            height: video.videoHeight || undefined,
            durationSeconds: Number.isFinite(video.duration)
              ? Math.round(video.duration)
              : undefined,
          });
        video.onerror = () => resolve({});
        video.src = objectUrl;
      });
    }
    return {};
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function driveMediaReference(file: MarketingDriveFile, order: number): MarketingMediaReference {
  return {
    asset_id: file.id,
    drive_version: file.version,
    type: "video",
    mime_type: file.mimeType,
    alt_text: file.name,
    order,
  };
}

type ReservaDaPostagem = Pick<MarketingPostRecord,
  "organizationId" | "id" | "title" | "revision" | "updatedAt" | "scheduledAt" | "scheduledTimezone">;

type Cancelamento = ReservaDaPostagem & { alteracoes?: string };
const preservarSeInalterado = ["due_at", "tags", "media_items", "targets", "target_overrides"] as const;

function preservarDaRevisao(antes: string, agora: string) {
  const original = JSON.parse(antes) as Record<string, unknown>;
  const atual = JSON.parse(agora) as Record<string, unknown>;
  return preservarSeInalterado.filter((campo) => JSON.stringify(original[campo]) === JSON.stringify(atual[campo]));
}

function horaDaTela(utc: string, fuso: string) {
  const segundos = new Date(utc).toISOString().slice(17, 19);
  return utcIsoToLocalDateTime(utc, fuso) + (segundos === "00" ? "" : ":" + segundos);
}

export function MarketingPostsView({
  ctx,
  posts,
  totalCount,
  currentPage,
  pageSize,
  authorizedDestinations,
  campaigns,
  mediaAssets,
  driveMode,
  driveUnavailable = false,
  initialBrandId,
  driveFiles: initialDriveFiles,
  driveCursor: initialDriveCursor,
  initialDriveFile,
  initialLibraryAsset,
  libraryUnavailable,
  missingLibraryAsset,
  drivePrefillUnavailable,
  members,
  initialStatusFilter,
  initialCampaignFilter,
  initialKindFilter,
  initialSearch,
  openNewComposer,
  initialEditingPost,
  prefilledDate,
  unavailable,
  missingEdit,
}: {
  ctx: MarketingWorkspaceContext;
  posts: MarketingPostRecord[];
  totalCount: number;
  currentPage: number;
  pageSize: number;
  authorizedDestinations: AuthorizedDestination[];
  campaigns: MarketingCampaignRecord[];
  mediaAssets: MarketingMediaAssetRecord[];
  driveMode: boolean;
  driveUnavailable?: boolean;
  initialBrandId?: string;
  driveFiles: MarketingDriveFile[];
  driveCursor: string | null;
  initialDriveFile: MarketingDriveFile | null;
  drivePrefillUnavailable: boolean;
  initialLibraryAsset?: MarketingMediaAssetRecord | null;
  libraryUnavailable?: boolean;
  missingLibraryAsset?: boolean;
  members: MarketingTeamMember[];
  initialStatusFilter: string;
  initialCampaignFilter: string;
  initialKindFilter: string;
  initialSearch: string;
  openNewComposer: boolean;
  initialEditingPost: MarketingPostRecord | null;
  prefilledDate: string | null;
  unavailable?: boolean;
  missingEdit?: boolean;
}) {
  const t = useT();
  const localeTag = useTagDeIdioma();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const fileUploadRef = useRef<HTMLInputElement | null>(null);
  const enviando = useRef(false);
  const [marcasDosEnvios, setMarcasDosEnvios] = useState<Record<string, string>>({});

  const defaultOrgTz = isValidIanaTimeZone(ctx.activeOrg.timezone)
    ? ctx.activeOrg.timezone
    : "America/Sao_Paulo";

  // Filtros server-side da listagem
  const [searchInput, setSearchInput] = useState(initialSearch);
  const [statusFilter, setStatusFilter] = useState(() => statusEditorialNoBanco(initialStatusFilter));
  const [campaignFilter, setCampaignFilter] = useState(initialCampaignFilter);
  const [kindFilter, setKindFilter] = useState(initialKindFilter);

  // Abertura e estado do Compositor Split-View
  const [composerOpen, setComposerOpen] = useState<boolean>(
    openNewComposer || Boolean(initialEditingPost) || Boolean(prefilledDate),
  );
  const [editingPostId, setEditingPostId] = useState<string | undefined>(
    initialEditingPost?.id,
  );
  const [editingPostStatus, setEditingPostStatus] = useState<string>(
    initialEditingPost?.status ?? "draft",
  );
  const [editingRevision, setEditingRevision] = useState<number>(
    initialEditingPost?.revision ?? 1,
  );
  const [clonedFromId, setClonedFromId] = useState<string | null>(
    initialEditingPost?.clonedFromPostId ?? null,
  );

  const [entryKind, setEntryKind] = useState<"post" | "idea" | "demand">(
    initialEditingPost?.entryKind ?? "post",
  );
  const marcaInicial = (initialBrandId && ctx.brands.some((b) =>
    b.organization_id === ctx.activeOrg.id && b.id === initialBrandId))
    ? initialBrandId : ctx.selectedBrandId ?? "";
  const [brandId, setBrandId] = useState<string>(
    initialEditingPost ? initialEditingPost.brandId ?? "" : initialLibraryAsset?.brandId ?? marcaInicial,
  );
  const [campaignId, setCampaignId] = useState<string>(
    initialEditingPost?.campaignId ?? "",
  );
  const [assigneeUserId, setAssigneeUserId] = useState<string>(
    initialEditingPost?.assigneeUserId ?? "",
  );
  const [dueAtDate, setDueAtDate] = useState<string>(
    initialEditingPost?.dueAt ? initialEditingPost.dueAt.slice(0, 10) : "",
  );
  const [title, setTitle] = useState<string>(initialEditingPost?.title ?? "");
  const [content, setContent] = useState<string>(initialEditingPost?.content ?? "");
  const [tagsText, setTagsText] = useState<string>(
    initialEditingPost ? initialEditingPost.tags.join(", ") : "",
  );
  const [approvalRequired, setApprovalRequired] = useState<boolean>(
    initialEditingPost?.approvalRequired ?? true,
  );
  const [crosspostPolicy, setCrosspostPolicy] = useState<
    "explicit_only" | "meta_native_ig_to_fb"
  >(initialEditingPost?.crosspostPolicy ?? "explicit_only");

  // Mídias e cache local de URLs assinadas para prévia imediata
  const [mediaItems, setMediaItems] = useState<MarketingMediaReference[]>(
    initialEditingPost?.mediaItems ?? (initialDriveFile ? [driveMediaReference(initialDriveFile, 0)]
      : initialLibraryAsset ? [referenciaDaBiblioteca(initialLibraryAsset, 0)] : []),
  );
  const [localMediaPreviews, setLocalMediaPreviews] = useState<Record<string, string>>({});
  const [drivePage, setDrivePage] = useState<{ files: MarketingDriveFile[]; cursor: string | null } | null>(null);
  const [driveLoading, setDriveLoading] = useState(false);
  const driveFiles = drivePage?.files ?? initialDriveFiles;
  const driveCursor = drivePage ? drivePage.cursor : initialDriveCursor;
  const [mediaPickerTab, setMediaPickerTab] = useState<
    "none" | "library" | "estudio" | "external"
  >("none");
  const [externalMediaUrl, setExternalMediaUrl] = useState("");
  const [externalPhotoMime, setExternalPhotoMime] = useState("");
  const [externalPhotoWidth, setExternalPhotoWidth] = useState("");
  const [externalPhotoHeight, setExternalPhotoHeight] = useState("");

  function clearExternalPhoto() {
    setExternalPhotoMime("");
    setExternalPhotoWidth("");
    setExternalPhotoHeight("");
  }

  function clearExternalPicker() {
    clearExternalPhoto();
    setExternalMediaUrl("");
    setExternalMediaType("image");
    setMediaPickerTab("none");
  }

  const [externalMediaType, setExternalMediaType] = useState<"image" | "video" | "document">(
    "image",
  );
  const [uploadingFile, setUploadingFile] = useState(false);
  const [estudioExports, setEstudioExports] = useState<EstudioExportItem[]>([]);
  const [estudioLoading, setEstudioLoading] = useState(false);

  // Destinos selecionados e variações por destino (targetOverrides)
  const [targets, setTargets] = useState<PostTargetSelection[]>(
    initialEditingPost?.targets ?? [],
  );
  const [targetOverrides, setTargetOverrides] = useState<Record<string, PostTargetOverride>>(
    initialEditingPost?.targetOverrides ?? {},
  );
  const [activeEditorTab, setActiveEditorTab] = useState<string>("master");
  const [previewTargetKey, setPreviewTargetKey] = useState<string>("auto");
  const [previewSlideIdx, setPreviewSlideIdx] = useState<number>(0);

  // Agendamento IANA explícito
  const [scheduledTimezone, setScheduledTimezone] = useState<string>(
    initialEditingPost?.scheduledTimezone &&
      isValidIanaTimeZone(initialEditingPost.scheduledTimezone)
      ? initialEditingPost.scheduledTimezone
      : defaultOrgTz,
  );
  const [scheduledLocalAt, setScheduledLocalAt] = useState<string>(() => {
    if (initialEditingPost?.status === "scheduled" && temInstante(initialEditingPost.scheduledAt)) {
      return horaDaTela(initialEditingPost.scheduledAt, scheduledTimezone);
    }
    if (initialEditingPost?.scheduledLocalAt) return initialEditingPost.scheduledLocalAt;
    if (initialEditingPost?.scheduledAt) {
      return utcIsoToLocalDateTime(initialEditingPost.scheduledAt, scheduledTimezone);
    }
    if (prefilledDate && /^\d{4}-\d{2}-\d{2}$/.test(prefilledDate)) {
      return `${prefilledDate}T10:00`;
    }
    return "";
  });

  // O horário pode mudar sem regravar conteúdo e invalidar uma revisão aprovada.
  const approvedRecord = (post: MarketingPostRecord | null) =>
    post && (post.status === "approved" || post.status === "scheduled") && post.approvedRevision === post.revision
      ? JSON.stringify({
          tipo: post.entryKind, marca: post.brandId ?? "", campanha: post.campaignId ?? "",
          membro: post.assigneeUserId ?? "", due_at: post.dueAt?.slice(0, 10) ?? "",
          titulo: post.title, texto: post.content, tags: post.tags.join(", "),
          media_items: post.mediaItems, targets: post.targets, target_overrides: post.targetOverrides,
          politica: post.crosspostPolicy, aprovacao: post.approvalRequired,
        })
      : null;
  const currentContent = JSON.stringify({
    tipo: entryKind, marca: brandId, campanha: campaignId, membro: assigneeUserId, due_at: dueAtDate,
    titulo: title, texto: content, tags: tagsText, media_items: mediaItems, targets,
    target_overrides: targetOverrides, politica: crosspostPolicy, aprovacao: approvalRequired,
  });
  const [approvedContent, setApprovedContent] = useState(() => approvedRecord(initialEditingPost));
  const [reviewLocked, setReviewLocked] = useState(Boolean(initialEditingPost?.approvalRequired));
  const [reserva, setReserva] = useState<ReservaDaPostagem | null>(
    initialEditingPost?.status === "scheduled" ? initialEditingPost : null,
  );
  const [cancelamento, setCancelamento] = useState<Cancelamento | null>(null);
  const agendada = editingPostStatus === "scheduled";
  const reservaAtiva = Boolean(agendada && reserva && reserva.organizationId === ctx.activeOrg.id &&
    reserva.id === editingPostId && reserva.revision === editingRevision && reserva.scheduledAt &&
    temInstante(reserva.scheduledAt) && temInstante(reserva.updatedAt));
  const podeReagendar = reservaAtiva && approvedContent === currentContent;
  const podeSalvarEdicao = reservaAtiva && Boolean(approvedContent && approvedContent !== currentContent);
  const maySchedule = agendada ? podeReagendar : !approvalRequired || Boolean(
    editingPostId && editingPostStatus === "approved" && approvedContent === currentContent,
  );

  // Feedback e rascunho de segurança no navegador
  const [feedback, setFeedback] = useState<{
    type: "ok" | "warn" | "err";
    text: string;
  } | null>(null);
  const [savedLocalSnapshot, setSavedLocalSnapshot] =
    useState<LocalComposerDraftSnapshot | null>(null);

  const localStorageKey = `mkt_composer_draft_${ctx.activeOrg.id}_${ctx.userId}`;

  const copiaImportada = useRef<{ chave: string; valor: string | null } | null>(null);

  // Carrega rascunho de segurança salvo no navegador caso exista
  useEffect(() => {
    if (typeof window === "undefined") return;
    const timer = window.setTimeout(() => {
      try {
        const raw = window.localStorage.getItem(localStorageKey);
        if (!raw) return;
        const parsed = JSON.parse(raw) as LocalComposerDraftSnapshot;
        if (parsed && (parsed.title || parsed.content)) {
          setSavedLocalSnapshot(parsed);
        }
      } catch {
        // Ignora JSON inválido no armazenamento local
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [localStorageKey]);

  // Salva rascunho automático no navegador durante edição de nova peça
  useEffect(() => {
    if (typeof window === "undefined" || !composerOpen || editingPostId) return;
    if (!title.trim() && !content.trim()) return;
    const timer = window.setTimeout(() => {
      try {
        const snap: LocalComposerDraftSnapshot = {
          savedAt: new Date().toISOString(),
          title,
          content,
          entryKind,
          brandId,
          campaignId,
          tagsText,
        };
        const copia = copiaImportada.current;
        if (copia?.chave === localStorageKey && window.localStorage.getItem(localStorageKey) !== copia.valor) return;
        const valor = JSON.stringify(snap);
        window.localStorage.setItem(localStorageKey, valor);
        if (copia?.chave === localStorageKey) copia.valor = valor;
      } catch {
        // Sem espaço em localStorage
      }
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    composerOpen,
    editingPostId,
    title,
    content,
    entryKind,
    brandId,
    campaignId,
    tagsText,
    localStorageKey,
  ]);

  function toggleEstudioPickerTab() {
    if (mediaPickerTab === "estudio") {
      setMediaPickerTab("none");
      return;
    }
    setMediaPickerTab("estudio");
    if (!ctx.estudioEnabled) return;
    setEstudioLoading(true);
    fetch("/api/v1/estudio/status")
      .then(async (r) => {
        if (!r.ok) return null;
        return (await r.json()) as {
          ok?: boolean;
          data?: {
            exports?: Array<{ id: string; name: string; bytes: number; created_at: string }>;
          };
        };
      })
      .then((body) => {
        const list = body?.data?.exports ?? [];
        setEstudioExports(
          list.map((item) => ({
            id: item.id,
            name: item.name,
            bytes: item.bytes,
            createdAt: item.created_at,
          })),
        );
      })
      .catch(() => {
        setEstudioExports([]);
      })
      .finally(() => {
        setEstudioLoading(false);
      });
  }

  const timezoneOptions = useMemo(() => {
    const set = new Set<string>(IANA_TIMEZONES);
    if (isValidIanaTimeZone(defaultOrgTz)) set.add(defaultOrgTz);
    if (isValidIanaTimeZone(scheduledTimezone)) set.add(scheduledTimezone);
    return Array.from(set);
  }, [defaultOrgTz, scheduledTimezone]);

  const mediaAssetsById = useMemo(() => {
    const map = new Map<string, MarketingMediaAssetRecord>();
    for (const a of mediaAssets) map.set(a.id, a);
    return map;
  }, [mediaAssets]);

  const ativosDaMarca = mediaAssets.filter((asset) =>
    asset.organizationId === ctx.activeOrg.id && (!brandId || !asset.brandId || brandId === asset.brandId) &&
    (!driveMode || (asset.mediaType === "image" && asset.sourceKind === "upload" && !asset.publicUrl &&
      !asset.estudioExportRef && asset.storageBucket === "whatsapp-media" && asset.storagePath?.startsWith(ctx.activeOrg.id + "/marketing/"))),
  );

  const destinationsByKey = useMemo(() => {
    const map = new Map<string, AuthorizedDestination>();
    for (const d of authorizedDestinations) {
      map.set(`${d.connectionId}:${d.remoteDestinationId}`, d);
    }
    return map;
  }, [authorizedDestinations]);

  // Identidades canônicas já selecionadas (para bloquear seleção duplicada entre provedores)
  const selectedCanonicalKeys = useMemo(() => {
    const map = new Map<string, string>();
    for (const tg of targets) {
      if (tg.canonical_identity_key) {
        map.set(tg.canonical_identity_key, makeTargetKey(tg));
      }
    }
    return map;
  }, [targets]);

  const selectedCampaignRecord = useMemo(
    () => campaigns.find((c) => c.id === campaignId) ?? null,
    [campaigns, campaignId],
  );

  // Resolve o destino ativo na Prévia à direita
  const activePreviewTarget = useMemo(() => {
    if (targets.length === 0) return null;
    if (previewTargetKey !== "auto") {
      const found = targets.find((tg) => makeTargetKey(tg) === previewTargetKey);
      if (found) return found;
    }
    if (activeEditorTab !== "master") {
      const fromEditor = targets.find((tg) => makeTargetKey(tg) === activeEditorTab);
      if (fromEditor) return fromEditor;
    }
    return targets[0] ?? null;
  }, [targets, previewTargetKey, activeEditorTab]);

  const activePreviewDestination = useMemo(() => {
    if (!activePreviewTarget) return null;
    return destinationsByKey.get(makeTargetKey(activePreviewTarget)) ?? null;
  }, [activePreviewTarget, destinationsByKey]);

  const activePreviewCapabilities = useMemo(() => {
    if (!activePreviewTarget) return null;
    return (
      activePreviewDestination?.capabilities ??
      findCapabilityEntry(
        activePreviewTarget.provider,
        activePreviewTarget.platform,
        activePreviewTarget.account_type,
      )
    );
  }, [activePreviewTarget, activePreviewDestination]);

  const activePreviewOverride = useMemo(() => {
    if (!activePreviewTarget) return undefined;
    return resolveTargetOverride({ target_overrides: targetOverrides }, activePreviewTarget);
  }, [activePreviewTarget, targetOverrides]);

  const previaDoDestino = useMemo(() => activePreviewTarget ? resolveEffectiveTargetPayload({
    title, content, media_items: mediaItems, targets, target_overrides: targetOverrides,
  }, activePreviewTarget) : null, [title, content, mediaItems, targets, targetOverrides, activePreviewTarget]);
  const effectivePreviewMedia = previaDoDestino?.mediaItems ?? mediaItems;
  const effectivePreviewText = previaDoDestino?.content ?? content;

  // A prévia mostra uma conta de cada vez. Cada aviso usa os anexos e o
  // texto efetivos daquela conta, mesmo se a pessoa estiver vendo outra.
  const problemasDeFormato = useMemo(() => {
    const problemas = new Map<string, string>();
    const rascunho = { title, content, media_items: mediaItems, targets, target_overrides: targetOverrides };
    for (const destino of targets) {
      const efetivo = resolveEffectiveTargetPayload(rascunho, destino);
      const motivoDaPagina = impedimentoDaPagina(destino, efetivo, t);
      if (motivoDaPagina) {
        problemas.set(makeTargetKey(destino), motivoDaPagina);
        continue;
      }
      const formato = formatoDeFotosDoDestino(destino);
      if (!efetivo.mediaItems.some((item) => item.type === "image")) {
        const motivo = formato && impedimentoDeVideosInstagram(efetivo, t);
        if (motivo) problemas.set(makeTargetKey(destino), motivo);
        continue;
      }
      if (formato) {
        const motivo = formato.impedimento(efetivo, t) ?? formato.impedimentoDeLinks(efetivo, t);
        if (motivo) problemas.set(makeTargetKey(destino), motivo);
      } else if (efetivo.capability?.requiresVideo && !efetivo.mediaItems.some((item) => item.type === "video")) {
        problemas.set(makeTargetKey(destino), t("Esta rede aceita apenas publicação em formato de vídeo."));
      }
    }
    return problemas;
  }, [title, content, mediaItems, targets, targetOverrides, t]);

  // Avisos preventivos de validação por rede no painel de prévia
  const previewValidationWarnings = useMemo(() => {
    const warnings: string[] = [];
    if (!activePreviewCapabilities) return warnings;

    const erroDeFormato = activePreviewTarget && problemasDeFormato.get(makeTargetKey(activePreviewTarget));
    if (erroDeFormato) warnings.push(erroDeFormato);

    if (effectivePreviewText.length > activePreviewCapabilities.maxTextChars) {
      warnings.push(
        `${t("O texto excede o limite desta rede")} (${effectivePreviewText.length}/${activePreviewCapabilities.maxTextChars}).`,
      );
    }
    if (activePreviewCapabilities.requiresMedia && effectivePreviewMedia.length === 0) {
      warnings.push(t("Esta rede exige pelo menos uma imagem ou vídeo anexado."));
    }
    if (
      !erroDeFormato && activePreviewCapabilities.requiresVideo &&
      !effectivePreviewMedia.some((m) => m.type === "video")
    ) {
      warnings.push(t("Esta rede aceita apenas publicação em formato de vídeo."));
    }
    if (
      activePreviewCapabilities.requiresTitle &&
      !(activePreviewOverride?.custom_title?.trim() || title.trim())
    ) {
      warnings.push(t("Esta rede exige um título preenchido para o vídeo ou publicação."));
    }
    if (effectivePreviewMedia.length > activePreviewCapabilities.maxMediaItems) {
      warnings.push(
        `${t("Quantidade de mídias acima do limite desta conexão")} (${effectivePreviewMedia.length}/${activePreviewCapabilities.maxMediaItems}).`,
      );
    }
    if (
      activePreviewCapabilities.requiresExplicitTargetChat &&
      !activePreviewTarget?.native_target?.trim()
    ) {
      warnings.push(t("Informe o identificador do canal ou grupo de destino para esta conexão."));
    }
    return warnings;
  }, [
    activePreviewCapabilities,
    problemasDeFormato,
    activePreviewOverride,
    activePreviewTarget,
    effectivePreviewMedia,
    effectivePreviewText,
    t,
    title,
  ]);

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const primeiraPostagem = totalCount === 0 && currentPage === 1 && !composerOpen && !editingPostId &&
    !missingEdit && !initialSearch && !ctx.selectedBrandId &&
    [initialStatusFilter, initialKindFilter, initialCampaignFilter].every((valor) => !valor || valor === "all");

  function resolveMediaDisplayUrl(item: MarketingMediaReference): string | null {
    if (driveMode && (item.url || item.storage_path || item.estudio_export_ref || item.cover_url || item.cover_storage_path)) return null;
    if (item.asset_id && item.drive_version) {
      return `/api/v1/marketing/drive/${encodeURIComponent(item.asset_id)}/preview?version=${encodeURIComponent(item.drive_version)}`;
    }
    if (item.url) return item.url;
    if (item.asset_id) {
      if (localMediaPreviews[item.asset_id]) return localMediaPreviews[item.asset_id] ?? null;
      const asset = mediaAssetsById.get(item.asset_id);
      if (asset?.resolvedPreviewUrl) return asset.resolvedPreviewUrl;
      if (!driveMode && asset?.publicUrl) return asset.publicUrl;
    }
    if (item.storage_path && localMediaPreviews[item.storage_path]) {
      return localMediaPreviews[item.storage_path] ?? null;
    }
    return null;
  }

  function resetToFreshComposer() {
    if (enviando.current) return;
    setEditingPostId(undefined);
    setEditingPostStatus("draft");
    setReserva(null);
    setEditingRevision(1);
    setApprovedContent(null);
    setReviewLocked(false);
    setClonedFromId(null);
    setEntryKind("post");
    setBrandId(marcaInicial);
    setCampaignId("");
    setAssigneeUserId("");
    setDueAtDate("");
    setTitle("");
    setContent("");
    setTagsText("");
    setApprovalRequired(true);
    setCrosspostPolicy("explicit_only");
    clearExternalPicker();
    setMediaItems([]);
    setTargets([]);
    setTargetOverrides({});
    setActiveEditorTab("master");
    setPreviewTargetKey("auto");
    setPreviewSlideIdx(0);
    setScheduledTimezone(defaultOrgTz);
    setScheduledLocalAt(prefilledDate ? `${prefilledDate}T10:00` : "");
    setFeedback(null);
    setComposerOpen(true);
  }

  function loadPostIntoComposer(post: MarketingPostRecord) {
    if (enviando.current) return;
    if (post.organizationId !== ctx.activeOrg.id) {
      setFeedback({ type: "err", text: t("Troque para a empresa desta postagem antes de editar.") });
      return;
    }
    clearExternalPicker();
    setApprovedContent(approvedRecord(post));
    setReviewLocked(post.approvalRequired);
    setEditingPostId(post.id);
    setEditingPostStatus(post.status);
    setReserva(post.status === "scheduled" ? post : null);
    setEditingRevision(post.revision);
    setClonedFromId(post.clonedFromPostId);
    setEntryKind(post.entryKind);
    setBrandId(post.brandId ?? "");
    setCampaignId(post.campaignId ?? "");
    setAssigneeUserId(post.assigneeUserId ?? "");
    setDueAtDate(post.dueAt ? post.dueAt.slice(0, 10) : "");
    setTitle(post.title);
    setContent(post.content);
    setTagsText(post.tags.join(", "));
    setApprovalRequired(post.approvalRequired);
    setCrosspostPolicy(post.crosspostPolicy);
    setMediaItems(post.mediaItems);
    setTargets(post.targets);
    setTargetOverrides(post.targetOverrides);
    setActiveEditorTab("master");
    setPreviewTargetKey("auto");
    setPreviewSlideIdx(0);
    const tz = isValidIanaTimeZone(post.scheduledTimezone)
      ? post.scheduledTimezone
      : defaultOrgTz;
    setScheduledTimezone(tz);
    setScheduledLocalAt(
      post.status === "scheduled" && temInstante(post.scheduledAt)
        ? horaDaTela(post.scheduledAt, tz)
        : post.scheduledLocalAt || (post.scheduledAt ? utcIsoToLocalDateTime(post.scheduledAt, tz) : ""),
    );
    setFeedback(null);
    setComposerOpen(true);
  }

  function restoreBrowserSnapshot() {
    if (enviando.current) return;
    if (!savedLocalSnapshot) return;
    setTitle(savedLocalSnapshot.title);
    setContent(savedLocalSnapshot.content);
    setEntryKind(savedLocalSnapshot.entryKind);
    setBrandId(savedLocalSnapshot.brandId);
    setCampaignId(savedLocalSnapshot.campaignId);
    setTagsText(savedLocalSnapshot.tagsText);
    setSavedLocalSnapshot(null);
    setComposerOpen(true);
  }

  function clearBrowserSnapshot() {
    setSavedLocalSnapshot(null);
    if (typeof window !== "undefined") {
      try {
        const copia = copiaImportada.current;
        if (copia?.chave === localStorageKey) {
          copiaImportada.current = null;
          if (window.localStorage.getItem(localStorageKey) !== copia.valor) return;
        }
        window.localStorage.removeItem(localStorageKey);
      } catch {
        // Ignora erro de escrita
      }
    }
  }

  const selecaoAtual = { organizationId: ctx.activeOrg.id, userId: ctx.userId, role: ctx.activeOrg.role, brandId };
  const alvosIndisponiveis = targets.filter((item) =>
    impedimentoDoDestino(destinationsByKey.get(makeTargetKey(item)), selecaoAtual) !== null,
  );

  // Uma seleção só vale para o rascunho e o escopo em que a pessoa a revisou.
  const importacaoLocal = useRef<AbortController | null>(null);
  const marcasLocais = ctx.brands.filter((b) => b.organization_id === ctx.activeOrg.id);
  const marcaLocal = marcasLocais.find((b) => b.id === brandId);
  const limitesLocais = targets.map((alvo) => {
    const destino = destinationsByKey.get(makeTargetKey(alvo));
    return destino?.capabilities ?? findCapabilityEntry(alvo.provider, alvo.platform, alvo.account_type);
  });
  function impedimentoDaImportacao() {
    if (ctx.consolidatedMode || !roleAtLeast(ctx.activeOrg.role, "manager")) {
      return t("Para importar, abra uma empresa em que você possa gerenciar mídias.");
    }
    if ((brandId || marcasLocais.length) && !marcaLocal) {
      return t("Escolha uma marca desta empresa antes de importar.");
    }
    if (editingPostId || clonedFromId || editingPostStatus !== "draft" || entryKind !== "post" ||
        title || content || mediaItems.length || externalMediaUrl || savedLocalSnapshot ||
        Object.keys(targetOverrides).length) {
      return t("Para preservar sua edição, importe em uma postagem nova e vazia.");
    }
    if (!approvalRequired || crosspostPolicy !== "explicit_only") {
      return t("Ative a aprovação e desative a publicação cruzada antes de importar.");
    }
    if (alvosIndisponiveis.length || targets.some((alvo, i) => {
      const limite = limitesLocais[i];
      return (alvo.content_type && alvo.content_type !== "feed") || !limite ||
        limite.requiresVideo || limite.maxMediaItems < 4 || !limite.supportedFormats.includes("carousel");
    })) {
      return t("Escolha apenas destinos de feed que aceitem quatro fotos ou remova as contas por enquanto.");
    }
    return null;
  }
  const bloqueioLocal = impedimentoDaImportacao();
  const escopoLocal = JSON.stringify([
    ctx.activeOrg.id, ctx.userId, ctx.activeOrg.role, ctx.activeOrg.displayName, marcaLocal?.name,
    composerOpen, currentContent, scheduledLocalAt, scheduledTimezone, editingPostId, editingPostStatus,
    editingRevision, bloqueioLocal, isPending, externalMediaUrl, limitesLocais.map((l) => l?.maxTextChars),
  ]);
  useLayoutEffect(() => {
    const cancelar = () => importacaoLocal.current?.abort();
    const aoMudarRascunho = (e: StorageEvent) => {
      if (e.key === null || e.key === localStorageKey) cancelar();
    };
    window.addEventListener("storage", aoMudarRascunho);
    return () => {
      window.removeEventListener("storage", aoMudarRascunho);
      cancelar();
    };
  }, [escopoLocal, localStorageKey]);

  async function importarParaRascunho(dados: CarrosselLido) {
    if (!composerOpen || bloqueioLocal || enviando.current || isPending || uploadingFile) return false;
    if (limitesLocais.some((limite) => limite && dados.legenda.length > limite.maxTextChars)) {
      setFeedback({ type: "err", text: t("A legenda excede o limite de uma conta selecionada.") });
      return false;
    }
    const controle = new AbortController();
    function existeOutraCopia() {
      try {
        return window.localStorage.getItem(localStorageKey) !== null;
      } catch {
        return true;
      }
    }
    if (existeOutraCopia()) {
      setFeedback({ type: "warn", text: t("Confira o rascunho local e o acesso ao armazenamento do navegador antes de importar.") });
      return false;
    }
    importacaoLocal.current = controle;
    enviando.current = true;
    setUploadingFile(true);
    setFeedback(null);
    try {
      const anexos = await enviarCarrossel(dados, {
        orgIdDaAba: ctx.activeOrg.id, usuarioIdDaAba: ctx.userId, brandId: brandId || null,
      }, controle.signal);
      controle.signal.throwIfAborted();
      if (existeOutraCopia() || anexos.length !== 4 || new Set(anexos.map(({ id }) => id)).size !== 4 ||
          anexos.some(({ id, referencia }, i) => !id || referencia.asset_id !== id || referencia.order !== i)) {
        throw new Error("CARROSSEL_INCOMPLETO");
      }
      // Só aplicar o conjunto inteiro. Nada é salvo na fila por esta ação.
      copiaImportada.current = { chave: localStorageKey, valor: null };
      setLocalMediaPreviews((antes) => ({
        ...antes, ...Object.fromEntries(anexos.flatMap(({ id, previa }) => previa ? [[id, previa]] : [])),
      }));
      setMarcasDosEnvios((antes) => ({
        ...antes, ...Object.fromEntries(anexos.map(({ id }) => [id, brandId])),
      }));
      setTitle(dados.titulo);
      setContent(dados.legenda);
      setMediaItems(anexos.map(({ referencia }) => referencia));
      setApprovedContent(null);
      setApprovalRequired(true);
      setReviewLocked(true);
      setPreviewSlideIdx(0);
      setActiveEditorTab("master");
      setMediaPickerTab("none");
      setFeedback({ type: "ok", text: t("Carrossel no editor. Confira o rascunho e envie para aprovação.") });
      return true;
    } catch {
      if (!controle.signal.aborted) {
        setFeedback({ type: "err", text: t("A importação parou. Algumas fotos podem estar na biblioteca. Confira antes de tentar novamente.") });
      }
      return false;
    } finally {
      importacaoLocal.current = null;
      enviando.current = false;
      setUploadingFile(false);
    }
  }

  function removerDestino(key: string) {
    setTargets((prev) => prev.filter((item) => makeTargetKey(item) !== key));
    if (activeEditorTab === key) setActiveEditorTab("master");
    if (previewTargetKey === key) setPreviewTargetKey("auto");
    setTargetOverrides((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function toggleDestination(dest: AuthorizedDestination) {
    const key = `${dest.connectionId}:${dest.remoteDestinationId}`;
    const exists = targets.some((item) => makeTargetKey(item) === key);
    if (exists) {
      removerDestino(key);
      return;
    }
    if (impedimentoDoDestino(dest, selecaoAtual)) return;

    if (
      dest.canonicalIdentityKey &&
      selectedCanonicalKeys.has(dest.canonicalIdentityKey)
    ) {
      setFeedback({
        type: "warn",
        text: t(
          "Esta conta social já está selecionada por outro conector. Mantenha apenas uma rota para evitar publicação duplicada.",
        ),
      });
      return;
    }

    const nextSelection: PostTargetSelection = {
      grant_id: dest.grantId,
      connection_id: dest.connectionId,
      destination_id: dest.remoteDestinationId,
      platform: dest.network,
      provider: dest.providerId,
      account_type: dest.accountType,
      canonical_identity_key: dest.canonicalIdentityKey,
      native_target: dest.nativeTargetOverride ?? undefined,
      content_type: dest.network === "youtube" ? "short" : "feed",
    };

    setTargets((prev) => [...prev, nextSelection]);
  }

  function updateTargetField(targetKey: string, patch: Partial<PostTargetSelection>) {
    setTargets((prev) =>
      prev.map((item) => (makeTargetKey(item) === targetKey ? { ...item, ...patch } : item)),
    );
  }

  function updateTargetOverride(targetKey: string, patch: Partial<PostTargetOverride>) {
    const target = targets.find((item) => makeTargetKey(item) === targetKey);
    setTargetOverrides((prev) => {
      const original = target ? resolveTargetOverride({ target_overrides: prev }, target) : prev[targetKey];
      const next = { ...original, ...patch };
      if (next.custom_content === undefined) delete next.custom_content;
      return { ...prev, [targetKey]: next };
    });
  }

  async function handleDirectFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || enviando.current || isPending) return;
    const foto = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
    if ((driveMode && !foto) || (foto && (!file.size || file.size > 8 * 1024 * 1024))) {
      setFeedback({ type: "err", text: t("Envie uma foto JPG, PNG ou WebP de até 8 MB.") });
      return;
    }
    enviando.current = true;
    setUploadingFile(true);
    setFeedback(null);
    try {
      const meta = await probeLocalFileMetadata(file);
      const signedRes = await createSignedMediaUploadAction({
        orgIdDaAba: ctx.activeOrg.id,
        brandId: brandId || null,
        fileName: file.name,
        mimeType: file.type || "application/octet-stream",
        fileSizeBytes: file.size,
      });

      if (!signedRes.ok) {
        setFeedback({ type: "err", text: t(signedRes.error) });
        return;
      }

      const uploadResp = await fetch(signedRes.data.signedUploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": file.type || "application/octet-stream",
        },
        body: file,
      });

      if (!uploadResp.ok) {
        setFeedback({
          type: "err",
          text: t("Não foi possível enviar o arquivo para o armazenamento seguro."),
        });
        return;
      }

      const mediaType: "image" | "video" | "document" = file.type.startsWith("video/")
        ? "video"
        : file.type === "application/pdf"
          ? "document"
          : "image";

      const regRes = await registerMediaAssetAction({
        orgIdDaAba: ctx.activeOrg.id,
        brandId: brandId || null,
        sourceKind: "upload",
        title: file.name.replace(/\.[^.]+$/, "").slice(0, 120) || "Ativo de mídia",
        altText: "",
        tags: [],
        mediaType,
        mimeType: file.type,
        storageBucket: signedRes.data.bucket,
        storagePath: signedRes.data.storagePath,
        fileSizeBytes: file.size,
        width: meta.width ?? null,
        height: meta.height ?? null,
        durationSeconds: meta.durationSeconds ?? null,
      });

      if (!regRes.ok) {
        setFeedback({ type: "err", text: t(regRes.error) });
        return;
      }

      if (regRes.data.previewUrl) {
        setLocalMediaPreviews((prev) => ({
          ...prev,
          [regRes.data.assetId]: regRes.data.previewUrl as string,
        }));
      }

      setMarcasDosEnvios((prev) => ({ ...prev, [regRes.data.assetId]: brandId }));
      setMediaItems((prev) => [
        ...prev,
        {
          asset_id: regRes.data.assetId,
          type: mediaType,
          mime_type: file.type,
          width: regRes.data.width ?? meta.width,
          height: regRes.data.height ?? meta.height,
          duration_seconds: meta.durationSeconds,
          order: prev.length,
        },
      ]);

      setFeedback({
        type: "ok",
        text: t("Mídia enviada com segurança e vinculada à postagem."),
      });
    } catch {
      setFeedback({
        type: "err",
        text: t("Falha de rede durante o envio do arquivo."),
      });
    } finally {
      enviando.current = false;
      setUploadingFile(false);
    }
  }

  function attachFromLibrary(asset: MarketingMediaAssetRecord) {
    if (asset.resolvedPreviewUrl) {
      setLocalMediaPreviews((prev) => ({
        ...prev,
        [asset.id]: asset.resolvedPreviewUrl as string,
      }));
    }
    if (!brandId && asset.brandId) setBrandId(asset.brandId);
    setMediaItems((prev) => [...prev, referenciaDaBiblioteca(asset, prev.length)]);
    setMediaPickerTab("none");
  }

  function attachDriveFile(file: MarketingDriveFile) {
    if (file.reviewStatus !== "approved") return;
    setMediaItems((prev) => {
      const existing = prev.findIndex((item) => item.asset_id === file.id && item.drive_version);
      if (existing === -1) return [...prev, driveMediaReference(file, prev.length)];
      return prev.map((item, index) => index === existing ? driveMediaReference(file, index) : item);
    });
    setMediaPickerTab("none");
  }

  async function loadMoreDriveFiles() {
    if (!driveCursor || driveLoading) return;
    setDriveLoading(true);
    setFeedback(null);
    try {
      const query = new URLSearchParams({ organizationId: ctx.activeOrg.id, status: "approved", cursor: driveCursor, limit: "30" });
      const response = await fetch(`/api/v1/marketing/drive?${query}`, { cache: "no-store" });
      const payload = (await response.json()) as ApiResponse<MarketingDriveWorkspace>;
      if (!response.ok || "error" in payload) throw new Error();
      const byId = new Map(driveFiles.map((file) => [file.id, file]));
      for (const file of payload.data.files) {
        if (file.reviewStatus === "approved") byId.set(file.id, file);
      }
      setDrivePage({ files: [...byId.values()], cursor: payload.data.nextCursor });
    } catch {
      setFeedback({ type: "err", text: t("Falha ao consultar a biblioteca do Drive.") });
    } finally {
      setDriveLoading(false);
    }
  }

  function attachEstudioExport(exp: EstudioExportItem) {
    const isVideo = /\.(mp4|mov|webm)$/i.test(exp.name);
    setMediaItems((prev) => [
      ...prev,
      {
        type: isVideo ? "video" : "image",
        estudio_export_ref: exp.id,
        alt_text: exp.name,
        order: prev.length,
      },
    ]);
    setMediaPickerTab("none");
    setFeedback({
      type: "ok",
      text: t("Exportação do Estúdio vinculada diretamente sem necessidade de novo envio."),
    });
  }

  function attachExternalUrl() {
    const clean = externalMediaUrl.trim();
    if (!isSafePublicHttpsMediaUrl(clean)) {
      setFeedback({
        type: "err",
        text: t("Informe um endereço HTTPS público válido e livre de hosts internos."),
      });
      return;
    }
    const photo = externalMediaType === "image";
    const dimensions = photo ? medidasDaImagemExterna(externalPhotoWidth, externalPhotoHeight) : null;
    if (dimensions === false) {
      setFeedback({ type: "err", text: t("Informe a largura e a altura em pixels, com números inteiros de 1 a 32768, ou deixe os dois campos em branco.") });
      return;
    }
    const mime = photo ? mimeDaFotoNoLink(clean) || externalPhotoMime : "";
    if (photo && !mime) {
      setFeedback({ type: "err", text: t("Selecione o formato da imagem para continuar.") });
      return;
    }
    setMediaItems((prev) => [
      ...prev,
      {
        type: externalMediaType,
        url: clean,
        ...(mime ? { mime_type: mime } : {}),
        ...dimensions,
        order: prev.length,
      },
    ]);
    setFeedback(null);
    clearExternalPicker();
  }

  function moveMediaItem(index: number, delta: -1 | 1) {
    setMediaItems((prev) => {
      const targetIdx = index + delta;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const current = copy[index];
      const other = copy[targetIdx];
      if (!current || !other) return prev;
      copy[index] = other;
      copy[targetIdx] = current;
      return copy.map((m, idx) => ({ ...m, order: idx }));
    });
  }

  function removeMediaItem(index: number) {
    setMediaItems((prev) =>
      prev.filter((_, idx) => idx !== index).map((m, idx) => ({ ...m, order: idx })),
    );
    setPreviewSlideIdx(0);
  }

  function updateMediaItemField(
    index: number,
    patch: Partial<MarketingMediaReference>,
  ) {
    setMediaItems((prev) =>
      prev.map((m, idx) => (idx === index ? { ...m, ...patch } : m)),
    );
  }

  function buildPayloadFromState() {
    const tags = tagsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      entry_kind: entryKind,
      brand_id: brandId || null,
      campaign_id: campaignId || null,
      assignee_user_id: assigneeUserId || null,
      due_at: dueAtDate ? `${dueAtDate}T18:00:00.000Z` : null,
      title: title.trim(),
      content,
      media_items: mediaItems.map((m, idx) => ({
        ...m,
        cover_url: m.cover_url?.trim() ? m.cover_url.trim() : undefined,
        alt_text: m.alt_text?.trim() ? m.alt_text.trim() : undefined,
        order: idx,
      })),
      targets,
      target_overrides: targetOverrides,
      crosspost_policy: crosspostPolicy,
      tags,
      approval_required: approvalRequired,
      scheduled_timezone: scheduledTimezone,
      scheduled_local_at: scheduledLocalAt.trim() || null,
    };
  }

  function mudarFuso(fuso: string) {
    if (agendada && scheduledLocalAt) {
      try {
        const vigente = reserva?.scheduledAt;
        const origem = temInstante(vigente) && horaDaTela(vigente, scheduledTimezone) === scheduledLocalAt
          ? vigente : localDateTimeToUtcIso(scheduledLocalAt, scheduledTimezone);
        const volta = horaDaTela(origem, scheduledTimezone);
        if (volta !== scheduledLocalAt && volta + ":00" !== scheduledLocalAt) {
          setFeedback({ type: "err", text: t("Data ou fuso horário inválido.") });
          return;
        }
        const destino = horaDaTela(origem, fuso);
        if (Date.parse(localDateTimeToUtcIso(destino, fuso)) !== Date.parse(origem)) {
          setFeedback({ type: "err", text: t("Confira a data e o horário local, o fuso e o horário UTC informado.") });
          return;
        }
        setScheduledLocalAt(destino);
      } catch {
        setFeedback({ type: "err", text: t("Data ou fuso horário inválido.") });
        return;
      }
    }
    setScheduledTimezone(fuso);
  }

  function runComposerWorkflow(
    intent: "save_draft" | "submit_review" | "approve" | "schedule" | "publish_now" | "cancel_and_save",
    confirmado?: Cancelamento,
  ) {
    setFeedback(null);
    if (enviando.current || isPending) return;
    const retirarESalvar = intent === "cancel_and_save";
    if (retirarESalvar && (!podeSalvarEdicao || !reserva || !approvedContent)) {
      setFeedback({ type: "err", text: t("A postagem mudou. Atualize a página e confira a revisão antes de continuar.") });
      return;
    }
    if (agendada && !retirarESalvar && (intent !== "schedule" || !podeReagendar)) {
      setFeedback({ type: "err", text: t("Para editar o conteúdo, cancele o agendamento primeiro.") });
      return;
    }
    if (alvosIndisponiveis.length) {
      setFeedback({ type: "err", text: t("Revise as contas selecionadas antes de continuar.") });
      document.getElementById("contas-indisponiveis")?.focus();
      return;
    }
    let horarioPedido: string | undefined;
    if (intent === "schedule" || intent === "publish_now") {
      if (targets.length === 0) {
        setFeedback({ type: "err", text: t("Selecione uma conta") });
        return;
      }
      const incorreto = problemasDeFormato.entries().next().value;
      if (incorreto) {
        const [key, motivo] = incorreto;
        setActiveEditorTab(key);
        setPreviewTargetKey(key);
        setFeedback({ type: "err", text: motivo });
        return;
      }
      if (intent === "schedule") {
        const horario = horarioEditorial(scheduledLocalAt, scheduledTimezone);
        if (!horario.ok) {
          setFeedback({ type: "err", text: t(horario.error) });
          document.getElementById("comp-sched-dt")?.focus();
          return;
        }
        horarioPedido = horario.utc;
      }
    }
    const payload = buildPayloadFromState();
    const anexos = [
      ...payload.media_items,
      ...Object.values(payload.target_overrides).flatMap((override) => override.media_items ?? []),
    ];
    if (anexos.some((item) => {
      if (!item.asset_id || item.drive_version) return false;
      const marcaDaMidia = mediaAssetsById.get(item.asset_id)?.brandId ?? marcasDosEnvios[item.asset_id];
      return marcaDaMidia && marcaDaMidia !== brandId;
    })) {
      setFeedback({ type: "err", text: t("A marca selecionada não corresponde à mídia da biblioteca.") });
      return;
    }

    if (retirarESalvar && reserva) {
      // O horário anterior permanecerá só no histórico. A nova revisão não entra na agenda.
      payload.scheduled_local_at = null;
      const formato = marketingPostPayloadSchema.safeParse(payload);
      if (!formato.success) {
        setFeedback({ type: "err", text: t(formato.error.issues[0]?.message ?? "Revise os dados da postagem.") });
        return;
      }
      if (!confirmado) {
        setCancelamento({ ...reserva, alteracoes: currentContent });
        return;
      }
      if (confirmado.alteracoes !== currentContent || confirmado.id !== reserva.id ||
          confirmado.updatedAt !== reserva.updatedAt || confirmado.revision !== reserva.revision ||
          confirmado.scheduledAt !== reserva.scheduledAt || confirmado.organizationId !== ctx.activeOrg.id) {
        setFeedback({ type: "err", text: t("A postagem mudou. Atualize a página e confira a revisão antes de continuar.") });
        return;
      }
    }
    startTransition(async () => {
      const dispatch = intent === "schedule" || intent === "publish_now";
      if (dispatch && !maySchedule) {
        setFeedback({ type: "err", text: t("Aprove esta revisão antes de agendar ou publicar.") });
        return;
      }

      let savedPostId = editingPostId;
      let savedRevision = editingRevision;
      if (retirarESalvar || (!agendada && !(dispatch && approvalRequired && savedPostId))) {
        if (retirarESalvar && (!confirmado || !approvedContent)) return;
        const saveRes = await saveMarketingPostDraftAction({
          organizationId: ctx.activeOrg.id,
          postId: editingPostId,
          expectedRevision: editingPostId ? editingRevision : undefined,
          ...(retirarESalvar && confirmado && approvedContent ? {
            cancelarESalvar: {
              confirmCancel: true, expectedScheduledFor: confirmado.scheduledAt, expectedUpdatedAt: confirmado.updatedAt,
              preservar: preservarDaRevisao(approvedContent, currentContent),
            },
          } : {}),
          payload,
        }).catch((error: unknown) => {
          if (!retirarESalvar) throw error;
          return { ok: false as const, error: "Gravação não confirmada. Confira as postagens antes de tentar novamente." };
        });
        if (!saveRes.ok) {
          setFeedback({ type: "err", text: t(saveRes.error) });
          return;
        }
        if (retirarESalvar) {
          if (saveRes.data.status !== "draft" || saveRes.data.postId !== editingPostId ||
              saveRes.data.revision !== editingRevision + 1) {
            setFeedback({ type: "err", text: t("Gravação não confirmada. Confira as postagens antes de tentar novamente.") });
            return;
          }
          setReserva(null);
          setScheduledLocalAt("");
        }
        savedPostId = saveRes.data.postId;
        savedRevision = saveRes.data.revision;
        setEditingPostId(savedPostId);
        setEditingRevision(savedRevision);
        setEditingPostStatus(saveRes.data.status);
        setReviewLocked(approvalRequired);
        setApprovedContent(null);
        clearBrowserSnapshot();
      }

      if (retirarESalvar) {
        setFeedback({ type: "ok", text: t("Agendamento cancelado. Alterações salvas como novo rascunho, sem publicação.") });
        router.refresh();
        return;
      }
      if (intent === "save_draft") {
        setFeedback({
          type: "ok",
          text: `${t("Rascunho salvo com sucesso")} (v${savedRevision}).`,
        });
        router.refresh();
        return;
      }

      if (intent === "submit_review") {
        const revRes = await transitionMarketingPostWorkflowAction({
          postId: savedPostId,
          expectedRevision: savedRevision,
          operation: "review",
        });
        if (!revRes.ok) {
          setFeedback({ type: "err", text: t(revRes.error) });
          return;
        }
        setEditingPostStatus("review");
        setFeedback({
          type: "ok",
          text: t("Postagem enviada para fila de aprovação."),
        });
        router.refresh();
        return;
      }

      if (intent === "approve") {
        const appRes = await transitionMarketingPostWorkflowAction({
          postId: savedPostId,
          expectedRevision: savedRevision,
          operation: "approve",
        });
        if (!appRes.ok) {
          setFeedback({ type: "err", text: t(appRes.error) });
          return;
        }
        setEditingPostStatus("approved");
        setApprovedContent(currentContent);
        setFeedback({
          type: "ok",
          text: t("Revisão atual aprovada e liberada para agendamento."),
        });
        router.refresh();
        return;
      }

      if (intent === "schedule") {
        const schedRes = await transitionMarketingPostWorkflowAction({
          postId: savedPostId,
          expectedRevision: savedRevision,
          operation: agendada ? "reschedule" : "schedule",
          ...(agendada ? { expectedScheduledFor: reserva?.scheduledAt, expectedUpdatedAt: reserva?.updatedAt } : {}),
          localDateTime: scheduledLocalAt,
          timeZone: scheduledTimezone,
        });
        if (!schedRes.ok) {
          setFeedback({ type: "err", text: t(schedRes.error) });
          return;
        }
        if (!savedPostId || schedRes.data.status !== "scheduled" || !horarioPedido ||
            schedRes.data.scheduledFor !== horarioPedido || !temInstante(schedRes.data.updatedAt)) {
          setFeedback({ type: "err", text: t("Não foi possível confirmar o horário. Confira a fila antes de tentar novamente.") });
          router.refresh();
          return;
        }
        setReserva({ id: savedPostId, organizationId: ctx.activeOrg.id, revision: savedRevision,
          scheduledAt: horarioPedido, updatedAt: schedRes.data.updatedAt, scheduledTimezone, title });
        setEditingPostStatus("scheduled");
        setApprovedContent(currentContent);
        setFeedback({
          type: schedRes.data.conflictWarning ? "warn" : "ok",
          text:
            schedRes.data.conflictWarning ??
            `${t("Publicação agendada com sucesso para")} ${scheduledLocalAt} (${scheduledTimezone}).`,
        });
        router.refresh();
        return;
      }

      if (intent === "publish_now") {
        const pubRes = await transitionMarketingPostWorkflowAction({
          postId: savedPostId,
          expectedRevision: savedRevision,
          operation: "publish_now",
          timeZone: scheduledTimezone,
        });
        if (!pubRes.ok) {
          setFeedback({ type: "err", text: t(pubRes.error) });
          return;
        }
        setEditingPostStatus(pubRes.data.status);
        setFeedback({
          type: pubRes.data.status === "published" ? "ok" : "warn",
          text: pubRes.data.status === "published"
            ? t("Publicação confirmada.")
            : pubRes.data.status === "scheduled"
              ? t("Publicação na fila. Acompanhe a entrega em Postagens.")
              : t("Confira o estado da entrega em Postagens antes de tentar novamente."),
        });
        router.refresh();
      }
    });
  }

  function handleDuplicatePost(sourcePostId: string) {
    setFeedback(null);
    startTransition(async () => {
      const res = await duplicateMarketingPostAction({ sourcePostId });
      if (!res.ok) {
        setFeedback({ type: "err", text: res.error });
        return;
      }
      const qs = new URLSearchParams();
      qs.set("editar", res.data.newPostId);
      if (ctx.selectedBrandId) qs.set("marca", ctx.selectedBrandId);
      if (ctx.consolidatedMode) qs.set("consolidado", "1");
      router.push(`/app/marketing/postagens?${qs.toString()}`);
      router.refresh();
    });
  }

  function handleQuickPostOperation(post: ReservaDaPostagem, operation: "cancel" | "retry") {
    setFeedback(null);
    if (isPending || uploadingFile || post.organizationId !== ctx.activeOrg.id) return;
    startTransition(async () => {
      const res = await transitionMarketingPostWorkflowAction({
        postId: post.id,
        expectedRevision: post.revision,
        operation,
        ...(operation === "cancel" ? { expectedScheduledFor: post.scheduledAt, expectedUpdatedAt: post.updatedAt, confirmCancel: true } : {}),
      });
      if (!res.ok) {
        setFeedback({ type: "err", text: t(res.error) });
        return;
      }
      if (operation === "cancel" && res.data.status !== "cancelled") {
        setFeedback({ type: "err", text: t("Não foi possível confirmar o cancelamento. Verifique o recibo antes de repetir a ação.") });
        router.refresh();
        return;
      }
      if (operation === "cancel" && editingPostId === post.id && editingRevision === post.revision) {
        setReserva(null);
        setEditingPostStatus("cancelled");
        setApprovedContent(null);
      }
      setFeedback({
        type: "ok",
        text:
          operation === "cancel"
            ? t("Agendamento cancelado e entregas pendentes removidas da fila.")
            : t("Reconciliação e nova tentativa disparadas para os destinos com falha."),
      });
      router.refresh();
    });
  }

  function applyServerFilters(nextPage = 1) {
    const qs = new URLSearchParams();
    if (ctx.selectedBrandId) qs.set("marca", ctx.selectedBrandId);
    if (ctx.consolidatedMode) qs.set("consolidado", "1");
    if (statusFilter && statusFilter !== "all") qs.set("status", statusFilter);
    if (campaignFilter && campaignFilter !== "all") qs.set("campanha", campaignFilter);
    if (kindFilter && kindFilter !== "all") qs.set("tipo", kindFilter);
    if (searchInput.trim()) qs.set("q", searchInput.trim());
    if (nextPage > 1) qs.set("pagina", String(nextPage));
    const query = qs.toString();
    router.push(query ? `/app/marketing/postagens?${query}` : "/app/marketing/postagens");
  }

  function insertCampaignUtmIntoContent() {
    if (!selectedCampaignRecord?.utmCampaign) return;
    const utm = `?utm_source=${encodeURIComponent(selectedCampaignRecord.utmSource || "social")}&utm_medium=${encodeURIComponent(selectedCampaignRecord.utmMedium || "organico")}&utm_campaign=${encodeURIComponent(selectedCampaignRecord.utmCampaign)}`;
    setContent((prev) => (prev ? `${prev}\n${utm}` : utm));
  }

  const currentSlideMedia = effectivePreviewMedia[previewSlideIdx] ?? effectivePreviewMedia[0] ?? null;
  const currentSlideUrl = currentSlideMedia ? resolveMediaDisplayUrl(currentSlideMedia) : null;

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      {cancelamento && cancelamento.organizationId === ctx.activeOrg.id && (
        <Dialog open onOpenChange={(aberto) => { if (!aberto) setCancelamento(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{cancelamento.alteracoes
                ? t("Cancelar o agendamento e salvar como rascunho?")
                : t("Cancelar o agendamento desta postagem?")}</DialogTitle>
              <DialogDescription>
                {cancelamento.alteracoes
                  ? t("Esta versão sairá da fila em todas as contas. As alterações serão salvas sem horário nem aprovação. Os links de aprovação anteriores deixarão de valer.")
                  : t("As entregas pendentes serão retiradas da fila. Esta ação não salva o conteúdo editado.")}
              </DialogDescription>
            </DialogHeader>
            <div className="min-w-0 break-words text-sm">
              <p className="font-semibold"><span>{cancelamento.title}</span> · v{cancelamento.revision}</p>
              {cancelamento.alteracoes && <p>{t("Novo rascunho")}: {title.trim()} · v{cancelamento.revision + 1}</p>}
              <p>{ctx.activeOrg.displayName} · {formatMarketingDateTime(
                cancelamento.scheduledAt, localeTag, cancelamento.scheduledTimezone,
              )} ({cancelamento.scheduledTimezone})</p>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setCancelamento(null)}>{t("Manter agendamento")}</Button>
              <Button variant="destructive" disabled={isPending || uploadingFile}
                onClick={() => {
                  setCancelamento(null);
                  if (cancelamento.alteracoes) runComposerWorkflow("cancel_and_save", cancelamento);
                  else handleQuickPostOperation(cancelamento, "cancel");
                }}>{cancelamento.alteracoes
                  ? t("Confirmar e salvar rascunho") : t("Confirmar cancelamento")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {/* Cabeçalho principal */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("Postagens e compositor multicanal")}
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {t(
              "Crie conteúdo mestre com variações por destino, valide limites reais por rede, visualize prévia com vídeo nativo e gerencie entregas auditáveis.",
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {composerOpen ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setComposerOpen(false)}
              disabled={uploadingFile}
            >
              <X size={16} aria-hidden />
              <span>{t("Recolher compositor")}</span>
            </Button>
          ) : (
            <Button type="button" size="sm" onClick={resetToFreshComposer}>
              <Plus size={16} aria-hidden />
              <span>{t("Nova postagem")}</span>
            </Button>
          )}
        </div>
      </header>

      {/* Aviso de rascunho automático salvo no navegador */}
      {savedLocalSnapshot && !editingPostId && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-xs text-foreground">
          <span>
            {t("Há um rascunho não salvo recuperado neste navegador:")}{" "}
            <strong>{savedLocalSnapshot.title || t("Sem título")}</strong>
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={restoreBrowserSnapshot}
              className="h-7 text-xs"
            >
              {t("Restaurar rascunho")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={clearBrowserSnapshot}
              className="h-7 text-xs"
            >
              {t("Descartar")}
            </Button>
          </div>
        </div>
      )}

      {(libraryUnavailable || missingLibraryAsset || drivePrefillUnavailable) && (
        <div role="alert" className="flex items-center gap-3">
          {drivePrefillUnavailable
            ? t("O vídeo selecionado precisa estar aprovado no Drive para ser usado.")
            : t("Confira a empresa, a marca e a disponibilidade da mídia.")}
          <Button type="button" onClick={() => router.refresh()}>{t("Tentar novamente")}</Button>
          <Link href="/app/marketing/midias" prefetch={false}>{t("Biblioteca de mídias")}</Link>
        </div>
      )}
      {(unavailable || missingEdit) && (
        <div role="alert" className="flex items-center gap-3">
          {unavailable
            ? t("Não foi possível carregar as postagens.")
            : t("Postagem indisponível. Confira a empresa ativa e os filtros antes de editar.")}
          <Button type="button" onClick={() => router.refresh()}>{t("Tentar novamente")}</Button>
        </div>
      )}
      {feedback && (
        <div
          role="status"
          className={cn(
            "flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm",
            feedback.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
              : feedback.type === "warn"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200"
                : "border-destructive/40 bg-destructive/10 text-destructive",
          )}
        >
          <div className="flex items-start gap-2">
            {feedback.type === "ok" ? (
              <CheckCircle size={18} className="mt-0.5 shrink-0" aria-hidden />
            ) : (
              <Warning size={18} className="mt-0.5 shrink-0" aria-hidden />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label={t("Fechar mensagem")}
            className="rounded-md p-0.5 opacity-75 hover:opacity-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
          >
            <X size={15} aria-hidden />
          </button>
        </div>
      )}

      {/* COMPOSITOR PROFISSIONAL SPLIT-VIEW */}
      {composerOpen && (
        <section
          aria-label={t("Compositor editorial multicanal")}
          className="rounded-xl border bg-card p-4 shadow-xs sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">
                {editingPostId ? t("Editando publicação") : t("Nova publicação multicanal")}
              </h2>
              {editingPostId && (
                <Badge variant="secondary">
                  v{editingRevision} ·{" "}
                  {t(POST_STATUS_LABELS[statusDaPostagem(editingPostStatus)])}
                </Badge>
              )}
              {clonedFromId && (
                <Badge variant="outline" className="text-xs">
                  {t("Clonado de")} #{clonedFromId.slice(0, 8)}
                </Badge>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {editingPostId && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleDuplicatePost(editingPostId)}
                    disabled={isPending || uploadingFile}
                  >
                    <Copy size={14} aria-hidden />
                    <span>{t("Duplicar como novo rascunho")}</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={resetToFreshComposer}
                    disabled={isPending || uploadingFile}
                  >
                    <Plus size={14} aria-hidden />
                    <span>{t("Criar outra do zero")}</span>
                  </Button>
                </>
              )}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 gap-6 xl:grid-cols-12">
            {/* COLUNA ESQUERDA (7 COLUNAS): EDIÇÃO COMPLETA */}
            <div className="space-y-5 xl:col-span-7">
              {/* 1. Tipo, título e governança */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="comp-kind">{t("Natureza do item")}</Label>
                  <select
                    id="comp-kind"
                    value={entryKind}
                    onChange={(e) =>
                      setEntryKind(e.target.value as "post" | "idea" | "demand")
                    }
                    className="h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                  >
                    <option value="post">{t("Postagem")}</option>
                    <option value="idea">{t("Ideia editorial")}</option>
                    <option value="demand">{t("Demanda de produção")}</option>
                  </select>
                </div>

                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="comp-title">{t("Título de identificação")}</Label>
                  <Input
                    id="comp-title"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={t("Ex.: Reels — 3 sinais de que sua operação precisa escalar")}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1.5">
                  <Label htmlFor="comp-brand">{t("Marca / Unidade")}</Label>
                  <select
                    id="comp-brand"
                    disabled={uploadingFile}
                    value={brandId}
                    onChange={(e) => setBrandId(e.target.value)}
                    className="h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                  >
                    <option value="">{t("Padrão da empresa")}</option>
                    {ctx.brands.filter((b) => b.organization_id === ctx.activeOrg.id).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="comp-campaign">{t("Campanha")}</Label>
                  <select
                    id="comp-campaign"
                    value={campaignId}
                    onChange={(e) => setCampaignId(e.target.value)}
                    className="h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                  >
                    <option value="">{t("Sem campanha")}</option>
                    {campaigns.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="comp-assignee">{t("Responsável")}</Label>
                  <select
                    id="comp-assignee"
                    value={assigneeUserId}
                    onChange={(e) => setAssigneeUserId(e.target.value)}
                    className="h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                  >
                    <option value="">{t("Não atribuído")}</option>
                    {members.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.fullName}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="comp-due">{t("Prazo de produção")}</Label>
                  <Input
                    id="comp-due"
                    type="date"
                    value={dueAtDate}
                    onChange={(e) => setDueAtDate(e.target.value)}
                  />
                </div>
              </div>

              {/* 2. Seleção explícita de Contas Autorizadas */}
              <div className="space-y-2.5 rounded-lg border bg-muted/20 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">
                      {t("Contas sociais autorizadas para esta empresa")}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {t(
                        "Selecione explicitamente cada destino onde esta peça será publicada.",
                      )}
                    </p>
                  </div>
                  <Badge variant="outline" className="text-xs">
                    {targets.length} {t("selecionadas")}
                  </Badge>
                </div>

                {alvosIndisponiveis.length > 0 && (
                  <div id="contas-indisponiveis" role="alert" tabIndex={-1}
                    className="scroll-mt-24 space-y-2 rounded-md border border-warning/40 bg-warning-bg p-3 text-sm text-warning-fg focus-visible:ring-2 focus-visible:ring-ring">
                    <p>{t("Revise as contas selecionadas antes de continuar.")}</p>
                    {alvosIndisponiveis.map((item) => {
                      const key = makeTargetKey(item);
                      const dest = destinationsByKey.get(key);
                      return (
                        <div key={key} className="flex flex-wrap items-center justify-between gap-2">
                          <span className="min-w-0 break-words">{dest?.displayName || item.platform}</span>
                          <Button type="button" variant="outline" size="sm" onClick={() => removerDestino(key)}>
                            {t("Retirar da postagem")}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
                {authorizedDestinations.length === 0 ? (
                  <div className="rounded-lg border border-dashed bg-background p-4 text-xs text-muted-foreground">
                    <p>
                      {t(
                        "Nenhuma conta social está autorizada para esta empresa no momento. Você já pode salvar rascunhos e conectar contas em Contas e integrações.",
                      )}
                    </p>
                    <Button asChild size="sm" variant="outline" className="mt-2 h-7 text-xs">
                      <Link href="/app/marketing/contas">
                        {t("Abrir Contas e integrações")}
                      </Link>
                    </Button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {authorizedDestinations.map((dest) => {
                      const key = `${dest.connectionId}:${dest.remoteDestinationId}`;
                      const checked = targets.some((item) => makeTargetKey(item) === key);
                      const motivo = impedimentoDoDestino(dest, selecaoAtual, t);
                      const formatos = (dest.capabilities ??
                        findCapabilityEntry(dest.providerId, dest.network, dest.accountType))?.supportedFormats;
                      const resumo = [
                        formatos?.includes("single_image") && t("Imagem única"),
                        formatos?.includes("carousel") && t("Carrossel"),
                        formatos?.includes("story") && t("Story"),
                        formatos?.includes("video") && t("Vídeos"),
                        formatos?.includes("document_pdf") && "PDF",
                      ].filter(Boolean).join(" · ");
                      const aviso = activePreviewTarget && makeTargetKey(activePreviewTarget) === key
                        ? null : problemasDeFormato.get(key);
                      const bloqueada = !checked && motivo !== null;
                      const blockedByTwin =
                        !checked &&
                        Boolean(dest.canonicalIdentityKey) &&
                        selectedCanonicalKeys.has(dest.canonicalIdentityKey as string);

                      return (
                        <div
                          key={dest.grantId}
                          className={cn(
                            "flex flex-col gap-1.5 rounded-lg border bg-background p-2.5 text-xs transition-colors",
                            checked && "border-primary ring-1 ring-primary",
                            (bloqueada || blockedByTwin) && "border-dashed bg-muted/40",
                          )}
                        >
                          <label className={cn("flex items-start gap-2", bloqueada || blockedByTwin ? "cursor-not-allowed" : "cursor-pointer")}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={bloqueada || blockedByTwin}
                              aria-describedby={motivo ? "motivo-" + dest.grantId : undefined}
                              onChange={() => toggleDestination(dest)}
                              className="mt-0.5 h-4 w-4 rounded-md border"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-foreground">
                                  {dest.networkLabel}
                                </span>
                                <Badge variant="secondary" className="text-[10px]">
                                  {dest.providerTitle}
                                </Badge>
                              </div>
                              <p className="truncate text-muted-foreground">
                                {dest.displayName}
                              </p>
                              {resumo && <p className="mt-1 break-words text-[11px] font-medium">{resumo}</p>}
                              {dest.capabilities && (
                                <p className="mt-0.5 text-[10px] text-muted-foreground">
                                  {t("Até")} {dest.capabilities.maxTextChars} {t("caracteres")} ·{" "}
                                  {dest.capabilities.maxMediaItems} {t("mídia(s)")}
                                </p>
                              )}
                            </div>
                          </label>

                          {aviso && <p className="text-xs leading-relaxed text-warning-fg">{aviso}</p>}
                          {motivo && (
                            <p id={"motivo-" + dest.grantId} className="text-xs leading-relaxed text-muted-foreground">{motivo}</p>
                          )}
                          {dest.duplicateIdentityWarning && (
                            <p className="rounded-md bg-amber-500/10 px-2 py-1 text-[11px] text-amber-900 dark:text-amber-200">
                              {dest.duplicateIdentityWarning}
                            </p>
                          )}

                          {blockedByTwin && (
                            <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                              {t(
                                "Mesma identidade social já marcada em outro conector (duplicidade bloqueada).",
                              )}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="comp-crosspost" className="text-xs">
                      {t("Política de publicação cruzada (Instagram / Facebook)")}
                    </Label>
                    <select
                      id="comp-crosspost"
                      value={crosspostPolicy}
                      onChange={(e) =>
                        setCrosspostPolicy(
                          e.target.value as "explicit_only" | "meta_native_ig_to_fb",
                        )
                      }
                      className="h-8 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                    >
                      <option value="explicit_only">
                        {t("Somente destinos selecionados explicitamente (recomendado)")}
                      </option>
                      <option value="meta_native_ig_to_fb">
                        {t("Permitir espelhamento nativo Instagram para Página")}
                      </option>
                    </select>
                  </div>

                  <div className="flex items-end pb-1">
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={approvalRequired}
                        disabled={reviewLocked}
                        onChange={(e) => setApprovalRequired(e.target.checked)}
                        className="h-4 w-4 rounded-md border"
                      />
                      <span>{t("Exigir revisão aprovada antes de agendar")}</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* 3. Conteúdo Mestre + Variações por Destino (targetOverrides) */}
              <div className="space-y-3 rounded-lg border bg-background p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
                  <div
                    role="tablist"
                    aria-label={t("Camada de texto e campos por destino")}
                    className="flex flex-wrap gap-1.5"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeEditorTab === "master"}
                      onClick={() => setActiveEditorTab("master")}
                      className={cn(
                        "rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                        activeEditorTab === "master"
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {t("Conteúdo mestre")}
                    </button>

                    {targets.map((tg) => {
                      const key = makeTargetKey(tg);
                      const dest = destinationsByKey.get(key);
                      const variacao = resolveTargetOverride({ target_overrides: targetOverrides }, tg);
                      const hasOverride = Boolean(
                        variacao?.custom_content !== undefined ||
                          variacao?.custom_title ||
                          variacao?.first_comment ||
                          (variacao?.media_items?.length ?? 0) > 0,
                      );
                      return (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={activeEditorTab === key}
                          onClick={() => {
                            setActiveEditorTab(key);
                            setPreviewTargetKey(key);
                          }}
                          className={cn(
                            "rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden",
                            activeEditorTab === key
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {getNetworkLabel(tg.platform)}
                          {dest ? ` · ${dest.displayName}` : ""}
                          {hasOverride ? " •" : ""}
                        </button>
                      );
                    })}
                  </div>

                  {selectedCampaignRecord?.utmCampaign && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={insertCampaignUtmIntoContent}
                      className="h-7 text-xs"
                    >
                      {t("Inserir UTM da campanha")}
                    </Button>
                  )}
                </div>

                {activeEditorTab === "master" ? (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label htmlFor="comp-master-text">
                          {t("Texto principal (herdado por todas as redes sem variação)")}
                        </Label>
                        <span className="font-mono text-xs text-muted-foreground">
                          {content.length} {t("caracteres")}
                        </span>
                      </div>
                      <Textarea
                        id="comp-master-text"
                        rows={6}
                        value={content}
                        onChange={(e) => setContent(e.target.value)}
                        placeholder={t(
                          "Escreva a legenda principal, chamadas para ação e hashtags...",
                        )}
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="comp-tags">
                        {t("Etiquetas internas (separadas por vírgula)")}
                      </Label>
                      <Input
                        id="comp-tags"
                        value={tagsText}
                        onChange={(e) => setTagsText(e.target.value)}
                        placeholder={t("educativo, prova-social, oferta")}
                      />
                    </div>
                  </div>
                ) : (
                  (() => {
                    const selectedTarget = targets.find(
                      (item) => makeTargetKey(item) === activeEditorTab,
                    );
                    if (!selectedTarget) return null;
                    const key = makeTargetKey(selectedTarget);
                    const dest = destinationsByKey.get(key);
                    const cap =
                      dest?.capabilities ??
                      findCapabilityEntry(
                        selectedTarget.provider,
                        selectedTarget.platform,
                        selectedTarget.account_type,
                      );
                    const ov = resolveTargetOverride({ target_overrides: targetOverrides }, selectedTarget) ?? {};
                    const anexos = ov.media_items?.length ? ov.media_items : mediaItems;
                    const formatoDeFoto = anexos.some((item) => item.type === "image")
                      ? formatoDeFotosDoDestino(selectedTarget)
                      : null;
                    const fotoStory = formatoDeFoto && selectedTarget.content_type === "story" && anexos.length === 1
                      ? anexos[0] : undefined;
                    const linkDeclarado = fotoStory?.url ||
                      (fotoStory?.asset_id && mediaAssetsById.get(fotoStory.asset_id)?.publicUrl);

                    return (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-xs">
                          <span>
                            <strong>{getNetworkLabel(selectedTarget.platform)}</strong> ·{" "}
                            {dest?.displayName ?? selectedTarget.destination_id} (
                            {getProviderTitle(selectedTarget.provider)})
                          </span>
                          {cap && (
                            <span className="text-muted-foreground">
                              {t("Limite:")} {cap.maxTextChars} {t("caract.")} · {cap.maxMediaItems}{" "}
                              {t("mídia(s)")}
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor={`fmt-${key}`} className="text-xs">
                              {t("Formato de publicação nesta rede")}
                            </Label>
                            <select
                              id={`fmt-${key}`}
                              value={selectedTarget.content_type ?? "feed"}
                              onChange={(e) =>
                                updateTargetField(key, {
                                  content_type: e.target.value as
                                    | "feed"
                                    | "reel"
                                    | "story"
                                    | "document"
                                    | "short",
                                })
                              }
                              className="h-8 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                            >
                              {(
                                Object.keys(FORMAT_TYPE_LABELS) as Array<
                                  keyof typeof FORMAT_TYPE_LABELS
                                >
                              ).map((fmt) => (
                                <option key={fmt} value={fmt}
                                  disabled={!aceitaFormatoDePagina(selectedTarget, fmt, anexos) ||
                                    (formatoDeFoto !== null && !formatoDeFoto.aceita(fmt, anexos.length))}>
                                  {t(FORMAT_TYPE_LABELS[fmt])}
                                </option>
                              ))}
                            </select>
                            {fotoStory && (
                              <p className="text-xs text-muted-foreground">
                                {linkDeclarado
                                  ? t("Link externo. O Story usa as dimensões informadas para a foto. Para conferir a proporção 9:16 automaticamente, envie o arquivo à biblioteca.")
                                  : t("Use uma foto vertical 9:16. Se você enviou o arquivo à biblioteca, a Helena confere a proporção antes de agendar e ao publicar.")}
                              </p>
                            )}
                          </div>

                          {cap?.requiresExplicitTargetChat && (
                            <div className="space-y-1">
                              <Label htmlFor={`chat-${key}`} className="text-xs">
                                {t("Canal ou chat de destino explícito")}
                              </Label>
                              <Input
                                id={`chat-${key}`}
                                value={selectedTarget.native_target ?? ""}
                                onChange={(e) =>
                                  updateTargetField(key, { native_target: e.target.value })
                                }
                                placeholder={t("Ex.: @meu_canal_oficial ou -100123456789")}
                              />
                            </div>
                          )}

                          {selectedTarget.platform === "youtube" && (
                            <div className="space-y-1">
                              <Label htmlFor={`ytvis-${key}`} className="text-xs">
                                {t("Visibilidade do vídeo")}
                              </Label>
                              <select
                                id={`ytvis-${key}`}
                                value={ov.youtube_visibility ?? "public"}
                                onChange={(e) =>
                                  updateTargetOverride(key, {
                                    youtube_visibility: e.target.value as
                                      | "public"
                                      | "unlisted"
                                      | "private",
                                  })
                                }
                                className="h-8 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                              >
                                {(
                                  Object.keys(YOUTUBE_VISIBILITY_LABELS) as Array<
                                    keyof typeof YOUTUBE_VISIBILITY_LABELS
                                  >
                                ).map((vis) => (
                                  <option key={vis} value={vis}>
                                    {t(YOUTUBE_VISIBILITY_LABELS[vis])}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          {selectedTarget.platform === "tiktok" && (
                            <div className="space-y-1">
                              <Label htmlFor={`ttpriv-${key}`} className="text-xs">
                                {t("Privacidade na rede")}
                              </Label>
                              <select
                                id={`ttpriv-${key}`}
                                value={ov.privacy_level ?? "PUBLIC_TO_EVERYONE"}
                                onChange={(e) =>
                                  updateTargetOverride(key, {
                                    privacy_level: e.target.value as
                                      | "PUBLIC_TO_EVERYONE"
                                      | "MUTUAL_FOLLOW_FRIENDS"
                                      | "FOLLOWER_OF_CREATOR"
                                      | "SELF_ONLY",
                                  })
                                }
                                className="h-8 w-full rounded-md border bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                              >
                                {(
                                  Object.keys(VERTICAL_PRIVACY_LABELS) as Array<
                                    keyof typeof VERTICAL_PRIVACY_LABELS
                                  >
                                ).map((prv) => (
                                  <option key={prv} value={prv}>
                                    {t(VERTICAL_PRIVACY_LABELS[prv])}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor={`title-${key}`} className="text-xs">
                              {t("Título específico do vídeo / publicação")}
                              {cap?.requiresTitle ? ` (${t("obrigatório")})` : ""}
                            </Label>
                            <Input
                              id={`title-${key}`}
                              value={ov.custom_title ?? ""}
                              onChange={(e) =>
                                updateTargetOverride(key, { custom_title: e.target.value })
                              }
                              placeholder={t("Vazio = usa o título geral")}
                            />
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor={`link-${key}`} className="text-xs">
                              {t("Link externo / CTA (quando suportado)")}
                            </Label>
                            <Input
                              id={`link-${key}`}
                              value={ov.link_url ?? ""}
                              onChange={(e) =>
                                updateTargetOverride(key, { link_url: e.target.value })
                              }
                              placeholder={t("Endereço de destino da campanha")}
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <Label htmlFor={`text-${key}`} className="text-xs">
                            {t("Legenda adaptada exclusivamente para este destino")}
                          </Label>
                          <Textarea
                            id={`text-${key}`}
                            rows={4}
                            value={ov.custom_content ?? ""}
                            onChange={(e) =>
                              updateTargetOverride(key, { custom_content: e.target.value })
                            }
                            placeholder={ov.custom_content === undefined ? t("Usando a legenda mestre") : t("Sem legenda neste destino")}
                            aria-describedby={`variacao-${key}`}
                          />
                          <div id={`variacao-${key}`} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="text-muted-foreground">
                              {ov.custom_content === undefined
                                ? t("Usando a legenda mestre")
                                : ov.custom_content.trim() ? t("Legenda personalizada") : t("Sem legenda neste destino")}
                            </span>
                            <Button type="button" size="sm" variant="outline"
                              onClick={() => updateTargetOverride(key, {
                                custom_content: ov.custom_content === undefined ? "" : undefined,
                              })}>
                              {ov.custom_content === undefined ? t("Não usar legenda") : t("Usar legenda mestre")}
                            </Button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor={`fc-${key}`} className="text-xs">
                              {t("Primeiro comentário automático")}
                            </Label>
                            <Input
                              id={`fc-${key}`}
                              value={ov.first_comment ?? ""}
                              onChange={(e) =>
                                updateTargetOverride(key, { first_comment: e.target.value })
                              }
                              placeholder={t("Ex.: Hashtags complementares ou link")}
                            />
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor={`alt-${key}`} className="text-xs">
                              {t("Texto alternativo padrão neste destino")}
                            </Label>
                            <Input
                              id={`alt-${key}`}
                              value={ov.alt_text ?? ""}
                              onChange={(e) =>
                                updateTargetOverride(key, { alt_text: e.target.value })
                              }
                              placeholder={t("Descrição acessível para leitores de tela")}
                            />
                          </div>
                        </div>

                        {/* Variação opcional de mídia específica para este destino */}
                        <div className="space-y-1.5 rounded-md border bg-muted/20 p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium text-foreground">
                              {t("Mídia específica para este destino:")}{" "}
                              {ov.media_items && ov.media_items.length > 0
                                ? `${ov.media_items.length} ${t("item(ns) dedicado(s)")}`
                                : t("Usando mídias do conteúdo mestre")}
                            </span>
                            {ov.media_items && ov.media_items.length > 0 && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  updateTargetOverride(key, { media_items: undefined })
                                }
                                className="h-6 text-[11px]"
                              >
                                {t("Voltar a usar mídia mestre")}
                              </Button>
                            )}
                          </div>
                          {mediaAssets.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              {mediaAssets.slice(0, 6).map((asset) => (
                                <button
                                  key={asset.id}
                                  type="button"
                                  onClick={() =>
                                    updateTargetOverride(key, {
                                      media_items: [
                                        referenciaDaBiblioteca(asset, 0),
                                      ],
                                    })
                                  }
                                  className="rounded-md border bg-background px-2 py-1 text-[11px] text-muted-foreground hover:border-primary hover:text-foreground"
                                >
                                  + {asset.title}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()
                )}
              </div>

              {/* 4. Gerenciador de Mídias, Ordem de Carrossel, Capa e Texto Alternativo */}
              <div className="space-y-3 rounded-lg border bg-background p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-foreground">
                      {t("Mídias, carrossel, capa e acessibilidade")}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {t(
                        driveMode ? "Anexe fotos JPG, PNG ou WebP de até 8 MB e vídeos aprovados do Drive." : "Ordene os slides, defina capa para vídeos e preencha texto alternativo.",
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      ref={fileUploadRef}
                      type="file"
                      accept={driveMode ? "image/jpeg,image/png,image/webp" : "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,application/pdf"}
                      onChange={(e) => void handleDirectFileUpload(e)}
                      className="hidden"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => fileUploadRef.current?.click()}
                      disabled={uploadingFile || isPending}
                      className="h-8 text-xs"
                    >
                      <UploadSimple size={14} aria-hidden />
                      <span>{uploadingFile ? t("Enviando...") : driveMode ? t("Enviar foto") : t("Enviar arquivo")}</span>
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      variant={mediaPickerTab === "library" ? "default" : "outline"}
                      onClick={() =>
                        setMediaPickerTab((prev) =>
                          prev === "library" ? "none" : "library",
                        )
                      }
                      className="h-8 text-xs"
                    >
                      <ImageIcon size={14} aria-hidden />
                      <span>{driveMode ? t("Fotos da biblioteca e vídeos do Drive") : t("Biblioteca")}</span>
                    </Button>

                    {!driveMode && ctx.estudioEnabled && (
                      <Button
                        type="button"
                        size="sm"
                        variant={mediaPickerTab === "estudio" ? "default" : "outline"}
                        onClick={toggleEstudioPickerTab}
                        className="h-8 text-xs"
                      >
                        <Sparkle size={14} aria-hidden />
                        <span>{t("Exportações do Estúdio")}</span>
                      </Button>
                    )}

                    {!driveMode ? <Button
                      type="button"
                      size="sm"
                      variant={mediaPickerTab === "external" ? "default" : "outline"}
                      onClick={() =>
                        setMediaPickerTab((prev) =>
                          prev === "external" ? "none" : "external",
                        )
                      }
                      className="h-8 text-xs"
                    >
                      <span>{t("Endereço externo")}</span>
                    </Button> : null}
                  </div>
                </div>

                {!editingPostId && entryKind === "post" && (
                  <ImportarCarrossel
                    key={JSON.stringify([ctx.activeOrg.id, ctx.userId, brandId])}
                    empresa={ctx.activeOrg.displayName}
                    marca={marcaLocal?.name ?? t("Padrão da empresa")}
                    bloqueio={bloqueioLocal}
                    ocupado={uploadingFile || isPending}
                    aoImportar={importarParaRascunho}
                  />
                )}

                {/* Gaveta: Biblioteca de Mídias */}

                {driveMode && mediaPickerTab === "library" ? (
                  <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                    <h4 className="text-xs font-medium">{t("Vídeos aprovados do Drive")}</h4>
                    {driveUnavailable ? (
                      <p role="alert" className="text-xs">{t("Falha ao consultar a biblioteca do Drive.")}</p>
                    ) : driveFiles.length ? (
                      <div className="grid max-h-52 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                        {driveFiles.map((file) => (
                          <button key={file.id} type="button" onClick={() => attachDriveFile(file)} className="flex items-center justify-between gap-2 rounded-md border bg-background p-2 text-left text-xs hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden">
                            <span className="min-w-0 break-words">{file.name}</span><Plus size={14} className="shrink-0 text-primary" aria-hidden />
                          </button>
                        ))}
                      </div>
                    ) : <p className="text-xs text-muted-foreground">{t("Nenhum vídeo aprovado foi encontrado.")}</p>}
                    {driveCursor ? <Button type="button" size="sm" variant="outline" onClick={() => void loadMoreDriveFiles()} disabled={driveLoading}>{t("Carregar mais")}</Button> : null}
                    <Button asChild size="sm" variant="link"><Link href="/app/marketing/midias" prefetch={false}>{t("Revisar vídeos do Drive")}</Link></Button>
                  </div>
                ) : null}

                {mediaPickerTab === "library" && (
                  <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                    {driveMode && <h4 className="text-xs font-medium">{t("Fotos da biblioteca")}</h4>}
                    {libraryUnavailable ? (
                      <p role="alert" className="text-xs">{t("Não foi possível consultar a biblioteca de mídias.")}</p>
                    ) : ativosDaMarca.length === 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {t("Nenhuma mídia disponível para esta empresa e marca.")}
                      </p>
                    ) : (
                      <div className="grid max-h-52 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                        {ativosDaMarca.map((asset) => (
                          <button
                            key={asset.id}
                            type="button"
                            onClick={() => attachFromLibrary(asset)}
                            className="flex items-center justify-between gap-2 rounded-md border bg-background p-2 text-left text-xs hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-medium text-foreground">
                                {asset.title}
                              </p>
                              <p className="text-[11px] text-muted-foreground">
                                {asset.mediaType.toUpperCase()} ·{" "}
                                {formatBytesHuman(asset.fileSizeBytes)}
                              </p>
                            </div>
                            <Plus size={14} className="shrink-0 text-primary" aria-hidden />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Gaveta: Exportações diretas do Estúdio */}
                {!driveMode && ctx.estudioEnabled && mediaPickerTab === "estudio" && (
                  <div className="rounded-lg border bg-muted/20 p-3">
                    {estudioLoading ? (
                      <p className="text-xs text-muted-foreground">
                        {t("Consultando ativos exportados no Estúdio...")}
                      </p>
                    ) : estudioExports.length === 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          {t("Nenhuma exportação finalizada localizada no Estúdio.")}
                        </span>
                        <Button asChild size="sm" variant="outline" className="h-7 text-xs">
                          <Link href="/app/estudio">{t("Ir para o Estúdio")}</Link>
                        </Button>
                      </div>
                    ) : (
                      <div className="grid max-h-52 grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                        {estudioExports.map((exp) => (
                          <button
                            key={exp.id}
                            type="button"
                            onClick={() => attachEstudioExport(exp)}
                            className="flex items-center justify-between gap-2 rounded-md border bg-background p-2 text-left text-xs hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                          >
                            <div className="min-w-0">
                              <p className="truncate font-medium text-foreground">{exp.name}</p>
                              <p className="text-[11px] text-muted-foreground">
                                {formatBytesHuman(exp.bytes)}
                              </p>
                            </div>
                            <Plus size={14} className="shrink-0 text-primary" aria-hidden />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Gaveta: Endereço HTTPS público seguro */}
                {!driveMode && mediaPickerTab === "external" && (
                  <div className="flex flex-wrap items-end gap-2 rounded-lg border bg-muted/20 p-3">
                    <div className="min-w-44 flex-1 space-y-1">
                      <Label htmlFor="ext-media-url" className="text-xs">
                        {t("Endereço público seguro (HTTPS)")}
                      </Label>
                      <Input
                        id="ext-media-url"
                        value={externalMediaUrl}
                        onChange={(e) => {
                          if (externalMediaUrl.trim() !== e.target.value.trim()) clearExternalPhoto();
                          setExternalMediaUrl(e.target.value);
                        }}
                        placeholder={t("Cole o endereço público seguro (HTTPS) da mídia")}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="ext-media-type" className="text-xs">
                        {t("Tipo")}
                      </Label>
                      <select
                        id="ext-media-type"
                        value={externalMediaType}
                        onChange={(e) => {
                          clearExternalPhoto();
                          setExternalMediaType(e.target.value as "image" | "video" | "document");
                        }}
                        className="h-9 rounded-md border bg-background px-2.5 text-xs text-foreground"
                      >
                        <option value="image">{t("Imagem")}</option>
                        <option value="video">{t("Vídeo")}</option>
                        <option value="document">{t("Documento PDF")}</option>
                      </select>
                    </div>
                    {externalMediaType === "image" && (
                      <div className="grid w-full grid-cols-3 gap-2">
                        <div className="space-y-1">
                          <Label htmlFor="ext-photo-mime" className="text-xs">{t("Formato da imagem")}</Label>
                          <select
                            id="ext-photo-mime"
                            value={mimeDaFotoNoLink(externalMediaUrl) || externalPhotoMime}
                            disabled={Boolean(mimeDaFotoNoLink(externalMediaUrl))}
                            onChange={(e) => setExternalPhotoMime(e.target.value)}
                            className="h-9 w-full rounded-md border bg-background px-2 text-xs text-foreground disabled:opacity-80"
                          >
                            <option value="">{t("Selecione o tipo")}</option>
                            <option value="image/jpeg">JPEG</option>
                            <option value="image/png">PNG</option>
                            <option value="image/webp">WebP</option>
                            <option value="image/gif">GIF</option>
                          </select>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="ext-photo-width" className="text-xs">{t("Largura em pixels")}</Label>
                          <Input id="ext-photo-width" type="text" inputMode="numeric" placeholder="1080"
                            aria-describedby="ext-photo-help" value={externalPhotoWidth}
                            onChange={(e) => setExternalPhotoWidth(e.target.value)} />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="ext-photo-height" className="text-xs">{t("Altura em pixels")}</Label>
                          <Input id="ext-photo-height" type="text" inputMode="numeric" placeholder="1920"
                            aria-describedby="ext-photo-help" value={externalPhotoHeight}
                            onChange={(e) => setExternalPhotoHeight(e.target.value)} />
                        </div>
                        <p id="ext-photo-help" className="col-span-3 text-xs text-muted-foreground">
                          {t("Dimensões declaradas (opcional)")}. {t("Para o Story do Instagram, informe medidas na proporção 9:16, por exemplo, 1080 × 1920. A Helena não mede a foto pelo link. Para conferir automaticamente, envie o arquivo à biblioteca.")}
                        </p>
                      </div>
                    )}
                    <Button type="button" size="sm" onClick={attachExternalUrl}>
                      {t("Anexar")}
                    </Button>
                  </div>
                )}

                {/* Lista ordenada de mídias anexadas */}
                {mediaItems.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                    {driveMode ? t("Escolha uma foto da biblioteca ou um vídeo aprovado do Drive.") : t(
                      "Nenhuma mídia anexada. Envie imagens, vídeos ou PDFs ou selecione ativos prontos da Biblioteca / Estúdio.",
                    )}
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {mediaItems.map((item, idx) => {
                      const previewSrc = resolveMediaDisplayUrl(item);
                      return (
                        <div
                          key={`${item.asset_id ?? item.storage_path ?? item.estudio_export_ref ?? item.url ?? idx}-${idx}`}
                          className="flex flex-col gap-2.5 rounded-lg border bg-muted/15 p-3 sm:flex-row sm:items-start"
                        >
                          <div className="flex h-20 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-background">
                            {item.type === "video" && previewSrc ? (
                              <video
                                src={previewSrc}
                                preload="metadata"
                                controls
                                className="h-full w-full object-cover"
                              />
                            ) : item.type === "image" && previewSrc ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={previewSrc}
                                alt={item.alt_text || t("Miniatura da mídia")}
                                className="h-full w-full object-cover"
                              />
                            ) : item.type === "video" ? (
                              <VideoCamera size={22} className="text-muted-foreground" aria-hidden />
                            ) : item.type === "document" ? (
                              <FileText size={22} className="text-muted-foreground" aria-hidden />
                            ) : (
                              <ImageIcon size={22} className="text-muted-foreground" aria-hidden />
                            )}
                          </div>

                          <div className="min-w-0 flex-1 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <Badge variant="secondary" className="text-[10px]">
                                  #{idx + 1} · {item.type.toUpperCase()}
                                </Badge>
                                {ctx.estudioEnabled && item.estudio_export_ref && (
                                  <Badge variant="outline" className="text-[10px]">
                                    {t("Estúdio:")} {item.estudio_export_ref}
                                  </Badge>
                                )}
                                {item.width && item.height && (
                                  <span className="text-[11px] text-muted-foreground">
                                    {item.width}×{item.height}
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={idx === 0}
                                  title={t("Mover mídia para cima")}
                                  aria-label={t("Mover mídia para cima")}
                                  onClick={() => moveMediaItem(idx, -1)}
                                  className="h-7 w-7 p-0"
                                >
                                  <CaretUp size={14} aria-hidden />
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={idx === mediaItems.length - 1}
                                  title={t("Mover mídia para baixo")}
                                  aria-label={t("Mover mídia para baixo")}
                                  onClick={() => moveMediaItem(idx, 1)}
                                  className="h-7 w-7 p-0"
                                >
                                  <CaretDown size={14} aria-hidden />
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  title={t("Remover mídia")}
                                  aria-label={t("Remover mídia")}
                                  onClick={() => removeMediaItem(idx)}
                                  className="h-7 w-7 p-0 text-destructive"
                                >
                                  <Trash size={14} aria-hidden />
                                </Button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <Input
                                value={item.alt_text ?? ""}
                                onChange={(e) =>
                                  updateMediaItemField(idx, { alt_text: e.target.value })
                                }
                                placeholder={t("Texto alternativo (acessibilidade)")}
                                className="h-8 text-xs"
                              />
                              {!driveMode && item.type === "video" && (
                                <Input
                                  value={item.cover_url ?? ""}
                                  onChange={(e) =>
                                    updateMediaItemField(idx, { cover_url: e.target.value })
                                  }
                                  placeholder={t("Endereço HTTPS da capa/miniatura (opcional)")}
                                  className="h-8 text-xs"
                                />
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 5. Agendamento em Fuso IANA e Comandos Editoriais */}
              <div className="space-y-4 rounded-lg border bg-muted/20 p-4">
                {agendada && (
                  <div className="space-y-2 rounded-md border bg-background p-3 text-sm">
                    {reserva && temInstante(reserva.scheduledAt) && temInstante(reserva.updatedAt) && reserva.organizationId === ctx.activeOrg.id ? (
                      <>
                        <p className="font-medium">{t("Programado:")} {formatMarketingDateTime(
                          reserva.scheduledAt, localeTag, reserva.scheduledTimezone,
                        )} ({reserva.scheduledTimezone})</p>
                        <p>{podeReagendar
                          ? t("Você pode mudar apenas o horário sem uma nova aprovação.")
                          : t("A versão agendada continua na fila. As alterações deste formulário ainda não foram salvas.")}</p>
                        {podeSalvarEdicao ? (
                          <Button type="button" size="sm" disabled={isPending || uploadingFile}
                            className="h-auto max-w-full whitespace-normal"
                            onClick={() => runComposerWorkflow("cancel_and_save")}>
                            {t("Cancelar e salvar como rascunho")}
                          </Button>
                        ) : <p>{t("Para editar o conteúdo, cancele o agendamento primeiro.")}</p>}
                        <Button type="button" variant="outline" size="sm" disabled={isPending || uploadingFile}
                          onClick={() => setCancelamento(reserva)}>{t("Cancelar agendamento")}</Button>
                      </>
                    ) : <p role="alert">{t("Não foi possível confirmar o horário. Confira a fila antes de tentar novamente.")}</p>}
                  </div>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="comp-sched-dt">
                      {t("Data e horário local do agendamento")}
                    </Label>
                    <Input
                      id="comp-sched-dt"
                      type="datetime-local"
                      step={1}
                      value={scheduledLocalAt}
                      onChange={(e) => setScheduledLocalAt(e.target.value)}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="comp-sched-tz">{t("Fuso horário IANA explícito")}</Label>
                    {agendada && <p className="text-xs text-muted-foreground">{t("Ao trocar o fuso, a hora local muda e o instante é mantido.")}</p>}
                    <select
                      id="comp-sched-tz"
                      value={scheduledTimezone}
                      onChange={(e) => mudarFuso(e.target.value)}
                      className="h-9 w-full rounded-md border bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                    >
                      {timezoneOptions.map((tz) => (
                        <option key={tz} value={tz}>
                          {tz}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={isPending || uploadingFile || agendada}
                      title={t("Salvar rascunho")}
                      onClick={() => runComposerWorkflow("save_draft")}
                    >
                      {t("Salvar rascunho")}
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      disabled={isPending || uploadingFile || agendada}
                      title={t("Enviar para aprovação")}
                      onClick={() => runComposerWorkflow("submit_review")}
                    >
                      {t("Enviar para aprovação")}
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      disabled={isPending || uploadingFile || agendada}
                      title={t("Aprovar revisão atual")}
                      onClick={() => runComposerWorkflow("approve")}
                    >
                      <Check size={15} aria-hidden />
                      <span>{t("Aprovar")}</span>
                    </Button>
                  </div>

                  {!maySchedule && !agendada && (
                    <p className="text-xs text-muted-foreground">{t("Aprove esta revisão antes de agendar ou publicar.")}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={isPending || uploadingFile || !maySchedule}
                      title={agendada ? t("Reagendar item editorial") : t("Agendar no fuso selecionado")}
                      onClick={() => runComposerWorkflow("schedule")}
                    >
                      <Clock size={15} aria-hidden />
                      <span>{agendada ? t("Reagendar") : t("Agendar")}</span>
                    </Button>

                    {!agendada && (
                      <Button
                        type="button"
                        disabled={isPending || uploadingFile || !maySchedule}
                        title={t("Publicar agora")}
                        onClick={() => runComposerWorkflow("publish_now")}
                      >
                        <PaperPlaneTilt size={15} aria-hidden />
                        <span>{t("Publicar agora")}</span>
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* COLUNA DIREITA (5 COLUNAS): PRÉVIA APROXIMADA POR REDE COM PLAYER DE VÍDEO */}
            <aside
              aria-label={t("Prévia aproximada por rede social")}
              className="space-y-4 xl:col-span-5"
            >
              <div className="rounded-xl border bg-muted/15 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                  <div className="flex items-center gap-2">
                    <Eye size={16} className="text-muted-foreground" aria-hidden />
                    <h3 className="text-sm font-semibold text-foreground">
                      {t("Simulador por destino")}
                    </h3>
                  </div>
                  <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-900 dark:text-amber-200">
                    {t("Prévia aproximada")}
                  </Badge>
                </div>

                <p className="mt-2 text-[11px] text-muted-foreground">
                  {t(
                    "Representação visual aproximada para conferência de corte, vídeo, quebras de linha e limites. A renderização final pertence a cada rede social.",
                  )}
                </p>

                {targets.length > 0 && (
                  <div className="mt-3 space-y-1">
                    <Label htmlFor="preview-dest-select" className="text-xs">
                      {t("Visualizando destino:")}
                    </Label>
                    <select
                      id="preview-dest-select"
                      value={
                        activePreviewTarget ? makeTargetKey(activePreviewTarget) : "auto"
                      }
                      onChange={(e) => {
                        setPreviewTargetKey(e.target.value);
                        setPreviewSlideIdx(0);
                      }}
                      className="h-8 w-full rounded-md border bg-background px-2.5 text-xs text-foreground"
                    >
                      {targets.map((tg) => {
                        const key = makeTargetKey(tg);
                        const dest = destinationsByKey.get(key);
                        return (
                          <option key={key} value={key}>
                            {getNetworkLabel(tg.platform)} ·{" "}
                            {dest?.displayName ?? tg.destination_id} (
                            {getProviderTitle(tg.provider)})
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}

                {/* Alertas de validação específicos da rede selecionada */}
                {previewValidationWarnings.length > 0 && (
                  <div className="mt-3 space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200">
                    {previewValidationWarnings.map((w) => (
                      <p key={w} className="flex items-start gap-1.5">
                        <Warning size={14} className="mt-0.5 shrink-0" aria-hidden />
                        <span>{w}</span>
                      </p>
                    ))}
                  </div>
                )}

                {/* Moldura do Card Social */}
                <div className="mt-4 overflow-hidden rounded-xl border bg-card shadow-xs">
                  <div className="flex items-center justify-between border-b px-3.5 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-foreground">
                        {activePreviewDestination?.displayName ??
                          ctx.activeOrg.displayName}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {activePreviewTarget
                          ? `${getNetworkLabel(activePreviewTarget.platform)} · ${t(
                              FORMAT_TYPE_LABELS[
                                (activePreviewTarget.content_type ??
                                  "feed") as keyof typeof FORMAT_TYPE_LABELS
                              ],
                            )}`
                          : t("Selecione um destino para validar regras da rede")}
                      </p>
                    </div>
                    {activePreviewTarget && (
                      <Badge variant="secondary" className="text-[10px]">
                        {getProviderTitle(activePreviewTarget.provider)}
                      </Badge>
                    )}
                  </div>

                  {/* Palco de Mídia (Imagem, Carrossel ou Player de Vídeo funcional) */}
                  {currentSlideMedia ? (
                    <div className="relative bg-muted/40">
                      <div
                        className={cn(
                          "flex items-center justify-center overflow-hidden bg-black/5 dark:bg-black/40",
                          activePreviewTarget?.content_type === "reel" ||
                            activePreviewTarget?.content_type === "story" ||
                            activePreviewTarget?.content_type === "short"
                            ? "aspect-[9/16] max-h-96"
                            : "aspect-square max-h-80",
                        )}
                      >
                        {currentSlideMedia.type === "video" ? (
                          currentSlideUrl ? (
                            <video
                              key={currentSlideUrl}
                              src={currentSlideUrl}
                              poster={driveMode ? undefined : currentSlideMedia.cover_url || undefined}
                              controls
                              preload="metadata"
                              className="h-full w-full object-contain"
                            />
                          ) : (
                            <div className="flex flex-col items-center gap-1.5 p-6 text-center text-xs text-muted-foreground">
                              <VideoCamera size={28} aria-hidden />
                              <span>
                                {currentSlideMedia.estudio_export_ref
                                  ? `${t("Vídeo do Estúdio:")} ${currentSlideMedia.estudio_export_ref}`
                                  : t("Vídeo vinculado no armazenamento seguro")}
                              </span>
                            </div>
                          )
                        ) : currentSlideMedia.type === "image" && currentSlideUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={currentSlideUrl}
                            alt={
                              currentSlideMedia.alt_text ||
                              t("Prévia aproximada da imagem da postagem")
                            }
                            className="h-full w-full object-contain"
                          />
                        ) : (
                          <div className="flex flex-col items-center gap-1.5 p-6 text-center text-xs text-muted-foreground">
                            <FileText size={28} aria-hidden />
                            <span>
                              {currentSlideMedia.estudio_export_ref
                                ? `${t("Ativo do Estúdio:")} ${currentSlideMedia.estudio_export_ref}`
                                : t("Documento / ativo vinculado")}
                            </span>
                          </div>
                        )}
                      </div>

                      {effectivePreviewMedia.length > 1 && (
                        <div className="flex items-center justify-between border-t bg-card/90 px-3 py-1.5 text-xs">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={previewSlideIdx === 0}
                            title={t("Slide anterior")}
                            aria-label={t("Slide anterior")}
                            onClick={() =>
                              setPreviewSlideIdx((i) => Math.max(0, i - 1))
                            }
                            className="h-6 px-2"
                          >
                            <CaretLeft size={14} aria-hidden />
                          </Button>
                          <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
                            {t("Slide")} {previewSlideIdx + 1} /{" "}
                            {effectivePreviewMedia.length}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              setPreviewSlideIdx((i) =>
                                Math.min(effectivePreviewMedia.length - 1, i + 1),
                              )
                            }
                            disabled={
                              previewSlideIdx >= effectivePreviewMedia.length - 1
                            }
                            title={t("Próximo slide")}
                            aria-label={t("Próximo slide")}
                            className="h-6 px-2"
                          >
                            <CaretRight size={14} aria-hidden />
                          </Button>
                        </div>
                      )}
                    </div>
                  ) : null}

                  {/* Texto, título de vídeo e primeiro comentário na prévia */}
                  <div className="space-y-2 p-3.5 text-xs">
                    {(activePreviewOverride?.custom_title ||
                      activePreviewCapabilities?.requiresTitle) && (
                      <p className="text-sm font-semibold text-foreground">
                        {activePreviewOverride?.custom_title ||
                          title ||
                          t("Sem título definido")}
                      </p>
                    )}

                    <p className="whitespace-pre-wrap break-words text-foreground">
                      {effectivePreviewText || (
                        <span className="italic text-muted-foreground">
                          {activePreviewOverride?.custom_content === ""
                            ? t("Sem legenda neste destino")
                            : t("O texto da publicação aparecerá aqui...")}
                        </span>
                      )}
                    </p>

                    {activePreviewOverride?.link_url && (
                      <p className="truncate rounded-md border bg-muted/30 px-2 py-1 font-mono text-[11px] text-primary">
                        {activePreviewOverride.link_url}
                      </p>
                    )}

                    {activePreviewOverride?.first_comment && (
                      <div className="rounded-md border-l-2 border-primary bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                        <span className="font-semibold text-foreground">
                          {t("1º comentário:")}{" "}
                        </span>
                        {activePreviewOverride.first_comment}
                      </div>
                    )}

                    <div className="flex items-center justify-between border-t pt-2 text-[11px] text-muted-foreground">
                      <span>
                        {effectivePreviewText.length}
                        {activePreviewCapabilities
                          ? ` / ${activePreviewCapabilities.maxTextChars}`
                          : ""}{" "}
                        {t("caracteres")}
                      </span>
                      {scheduledLocalAt && (
                        <span>
                          {scheduledLocalAt.replace("T", " ")} ({scheduledTimezone})
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </aside>
          </div>
        </section>
      )}

      {/* FILTROS E BUSCA SERVER-SIDE DA FILA DE POSTAGENS */}
      <section
        aria-label={t("Filtros e listagem de postagens")}
        className="space-y-4 rounded-xl border bg-card p-4 sm:p-5"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            applyServerFilters(1);
          }}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5"
        >
          <div className="space-y-1 lg:col-span-2">
            <Label htmlFor="list-search" className="text-xs">
              {t("Buscar por título ou conteúdo")}
            </Label>
            <div className="relative">
              <MagnifyingGlass
                size={15}
                className="pointer-events-none absolute top-2.5 left-2.5 text-muted-foreground"
                aria-hidden
              />
              <Input
                id="list-search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t("Pesquisar postagens, ideias ou demandas...")}
                className="pl-8"
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="list-status" className="text-xs">
              {t("Status")}
            </Label>
            <select
              id="list-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground"
            >
              <option value="all">{t("Todos os status")}</option>
              {(Object.keys(POST_STATUS_LABELS) as Array<keyof typeof POST_STATUS_LABELS>).map(
                (st) => (
                  <option key={st} value={st}>
                    {t(POST_STATUS_LABELS[st])}
                  </option>
                ),
              )}
            </select>
          </div>

          <div className="space-y-1">
            <Label htmlFor="list-camp" className="text-xs">
              {t("Campanha")}
            </Label>
            <select
              id="list-camp"
              value={campaignFilter}
              onChange={(e) => setCampaignFilter(e.target.value)}
              className="h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground"
            >
              <option value="all">{t("Todas as campanhas")}</option>
              {campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1 space-y-1">
              <Label htmlFor="list-kind" className="text-xs">
                {t("Natureza")}
              </Label>
              <select
                id="list-kind"
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value)}
                className="h-9 w-full rounded-md border bg-background px-2.5 text-xs text-foreground"
              >
                <option value="all">{t("Todas")}</option>
                <option value="post">{t("Postagens")}</option>
                <option value="idea">{t("Ideias")}</option>
                <option value="demand">{t("Demandas")}</option>
              </select>
            </div>
            <Button type="submit" size="sm" className="h-9">
              {t("Filtrar")}
            </Button>
          </div>
        </form>

        {/* Listagem real de postagens */}
        {unavailable ? null : posts.length === 0 ? (
          <div className="rounded-xl border border-dashed bg-background p-8 text-center">
            <PaperPlaneTilt size={28} className="mx-auto text-muted-foreground" aria-hidden />
            <h2 className="mt-3 text-base font-semibold text-foreground">
              {t("Nenhuma publicação encontrada")}
            </h2>
            {primeiraPostagem ? (
              <>
                <p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground">
                  {t(
                    "Inicie um novo rascunho no compositor acima para estruturar conteúdo, mídias, aprovações e agendamentos.",
                  )}
                </p>
                <div className="mt-4 flex justify-center">
                  <Button type="button" size="sm" onClick={resetToFreshComposer}>
                    <Plus size={16} aria-hidden />
                    <span>{t("Criar primeira postagem")}</span>
                  </Button>
                </div>
              </>
            ) : !composerOpen && <p className="mt-1 text-sm text-muted-foreground">
              {t("Altere os filtros ou confira os rascunhos.")}
            </p>}
          </div>
        ) : (
          <div className="space-y-3">
            {posts.map((post) => {
              const statusKey = statusDaPostagem(post.status);
              const rotulos = rotulosDasEntregas(post, ctx, destinationsByKey, t);
              const hasFailedDelivery = statusKey === "failed" || statusKey === "partial" ||
                (statusKey === "unknown" && post.status === "unknown" && post.deliveries.some(
                  (d) => d.revision === post.revision &&
                    ["failed", "unknown", "awaiting_reconciliation"].includes(d.status),
                ));

              return (
                <article
                  key={post.id}
                  className="flex flex-col gap-3 rounded-xl border bg-background p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="secondary" className="text-[11px]">
                          {t(ENTRY_KIND_LABELS[post.entryKind])}
                        </Badge>
                        <Badge
                          variant={
                            post.status === "published"
                              ? "default"
                              : statusKey === "failed" || statusKey === "partial"
                                ? "destructive"
                                : "outline"
                          }
                          className="text-[11px]"
                        >
                          {t(POST_STATUS_LABELS[statusKey])}
                        </Badge>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          v{post.revision}
                        </span>
                        {ctx.consolidatedMode && (
                          <Badge variant="outline" className="text-[11px]">
                            {post.organizationName}
                          </Badge>
                        )}
                        {post.brandName && (
                          <Badge variant="outline" className="text-[11px]">
                            {post.brandName}
                          </Badge>
                        )}
                        {post.campaignName && (
                          <Badge variant="outline" className="text-[11px]">
                            {post.campaignName}
                          </Badge>
                        )}
                        {post.clonedFromPostId && (
                          <Badge variant="outline" className="text-[10px]">
                            {t("Clonado de")} #{post.clonedFromPostId.slice(0, 8)}
                          </Badge>
                        )}
                      </div>

                      <h3 className="text-sm font-semibold text-foreground">{post.title}</h3>
                      {post.content && (
                        <p className="line-clamp-2 text-xs text-muted-foreground">
                          {post.content}
                        </p>
                      )}

                      <p className="text-[11px] text-muted-foreground">
                        {post.scheduledAt && statusKey === "scheduled"
                          ? `${t("Programado:")} ${formatMarketingDateTime(
                              post.scheduledAt,
                              localeTag,
                              post.scheduledTimezone,
                            )} (${post.scheduledTimezone})`
                          : `${t("Atualizado:")} ${formatMarketingDateTime(
                              post.updatedAt,
                              localeTag,
                              defaultOrgTz,
                            )}`}
                        {post.assigneeName ? ` · ${post.assigneeName}` : ""}
                      </p>

                      {post.lastError && (
                        <p className="rounded-md bg-destructive/10 px-2.5 py-1 text-xs text-destructive">
                          {t(post.lastError)}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => loadPostIntoComposer(post)}
                        disabled={uploadingFile}
                      >
                        <PencilSimple size={14} aria-hidden />
                        <span>{t("Abrir")}</span>
                      </Button>

                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isPending || uploadingFile}
                        title={t("Duplicar como novo rascunho")}
                        onClick={() => handleDuplicatePost(post.id)}
                      >
                        <Copy size={14} aria-hidden />
                        <span>{t("Duplicar")}</span>
                      </Button>

                      {post.status === "scheduled" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={isPending || uploadingFile || !temInstante(post.scheduledAt) || !temInstante(post.updatedAt) || post.organizationId !== ctx.activeOrg.id}
                          title={t("Cancelar agendamento")}
                          onClick={() => setCancelamento(post)}
                        >
                          <X size={14} aria-hidden />
                          <span>{t("Cancelar")}</span>
                        </Button>
                      )}

                      {hasFailedDelivery && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={isPending || uploadingFile}
                          title={t("Reconciliar e repetir entregas pendentes")}
                          onClick={() => handleQuickPostOperation(post, "retry")}
                        >
                          <ArrowsClockwise size={14} aria-hidden />
                          <span>{t("Reconciliar / Repetir")}</span>
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Trilha de Entregas por Destino */}
                  {post.deliveries.length > 0 && (
                    <div className="flex flex-wrap gap-2 border-t pt-2.5">
                      {post.deliveries.map((del, indice) => {
                        const estado = del.status === "canceled" ? "cancelled" : del.status;
                        const delKey = (Object.hasOwn(DELIVERY_STATUS_LABELS, estado)
                          ? estado : "unknown") as keyof typeof DELIVERY_STATUS_LABELS;
                        return (
                          <div
                            key={del.id}
                            className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded-md border bg-muted/20 px-2.5 py-1 text-[11px]"
                          >
                            <span className="font-medium text-foreground">
                              {getNetworkLabel(del.platform)}
                            </span>
                            <span className="text-muted-foreground">
                              ({getProviderTitle(del.provider)})
                            </span>
                            <span className="min-w-0 max-w-full font-medium [overflow-wrap:anywhere]">
                              {rotulos[indice]}
                            </span>
                            {del.revision !== post.revision && (
                              <span className="text-muted-foreground">{t("Versão anterior")} · v{del.revision}</span>
                            )}
                            <Badge variant="outline" className="text-[10px]">
                              {t(DELIVERY_STATUS_LABELS[delKey])}
                            </Badge>
                            {del.remotePostUrl && (
                              <a
                                href={del.remotePostUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-medium text-primary underline"
                              >
                                {t("Ver post")}
                              </a>
                            )}
                            {del.lastError && (
                              <span className="text-destructive">{t(del.lastError)}</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {/* Paginação Server-Side */}
        {totalCount > pageSize && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
            <span>
              {t("Página")} {currentPage} {t("de")} {totalPages} ({totalCount}{" "}
              {t("registros")})
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={currentPage <= 1}
                title={t("Página anterior")}
                onClick={() => applyServerFilters(currentPage - 1)}
              >
                <CaretLeft size={14} aria-hidden />
                <span>{t("Anterior")}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => applyServerFilters(currentPage + 1)}
                disabled={currentPage >= totalPages}
                title={t("Próxima página")}
              >
                <span>{t("Próxima")}</span>
                <CaretRight size={14} aria-hidden />
              </Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
