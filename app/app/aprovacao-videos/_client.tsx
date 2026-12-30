"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { lerFiltros, lembrarFiltros, type TipoMidia, type StatusTab } from "./_filtros";
import { useRouter, useSearchParams } from "next/navigation";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  BarChart3,
  CalendarClock,
  Check,
  CheckCheck,
  Images,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Copy,
  ExternalLink,
  Film,
  FolderSync,
  HardDrive,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Settings2,
  Sparkles,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";

import {
  CHART_AXIS_TICK,
  CHART_COLORS,
  CHART_CURSOR_BAR,
  CHART_GRID_PROPS,
  ChartCard,
  ChartTooltip,
  corDaSerie,
} from "@/components/charts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { abaImagem, filtrarImagens, LinhaImagem, marcasDaFila, PreviaImagem, type FilaImagens } from "./_imagens";
import { AcessoDaFilaAlterado, useFilaDeImagens } from "./_fila-imagens";
import { CONFERIR_ENVIO, REVER_CONTA } from "@/lib/video-approval/confirmacao";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { copyToClipboard } from "@/lib/clipboard";
import { PRESERVAR_PARCIAL, REVER_RESPONSAVEL, REVISAR_ARQUIVO, requerConferenciaDoDrive, requerRevisaoIndividual } from "@/lib/video-approval/versao-do-drive";
import { bloqueioDaEdicao } from "@/lib/video-approval/edicao";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import {
  DEFAULT_COVER_TIMESTAMP_MS,
  DEFAULT_PUBLISH_SLOTS,
  chaveUnicaDestinoVideo,
  resolverPlacementDoAlvo,
  type SocialCommentRuleRecord,
  type SocialDriveSourcePublic,
  type SocialPublishJobRecord,
  type SocialVideoQueueRecord,
  type TrackingLinkSummary,
  type UpdateDriveConfigInput,
  type VideoApprovalStatus,
  type VideoPlacementType,
  type VideoTargetAccount,
  type VideoTikTokOptions,
} from "@/lib/video-approval/types";
import { confereAprovacao } from "@/lib/video-approval/recibo-da-grade";
import { agendamentoManualUtc, fusoDaGrade, horarioNaGrade } from "@/lib/video-approval/schedule";

interface SocialAccountOption {
  accountId: string;
  platform: string;
  username: string;
  displayName: string;
}

function deriveDrivePreviewUrl(webViewLink: string | null | undefined): string | null {
  if (!webViewLink) return null;
  const trimmed = webViewLink.trim();
  if (!trimmed.startsWith("https://")) return null;
  if (/\/preview(?:\?.*)?$/i.test(trimmed)) return trimmed;
  if (/\/view(?:\?.*)?$/i.test(trimmed)) {
    return trimmed.replace(/\/view(?:\?.*)?$/i, "/preview");
  }
  return trimmed;
}

function normalizeSocialAccounts(raw: unknown): SocialAccountOption[] {
  if (Array.isArray(raw)) return raw as SocialAccountOption[];
  if (raw && typeof raw === "object" && Array.isArray((raw as { accounts?: unknown }).accounts)) {
    return (raw as { accounts: SocialAccountOption[] }).accounts;
  }
  return [];
}

export const DRIVE_OAUTH_QUERY_KEYS = ["ok", "erro", "drive_ok", "drive_erro"] as const;

const DRIVE_OAUTH_ERROR_MESSAGES: Record<string, { pt: string; es: string }> = {
  google_nao_configurado: {
    pt: "OAuth do Google ainda não configurado nesta instalação. Solicite ao administrador o cadastro das credenciais do Google.",
    es: "OAuth de Google aún no está configurado en esta instalación. Solicita al administrador registrar las credenciales de Google.",
  },
  segredo_indisponivel: {
    pt: "Chave interna de segurança indisponível no servidor. Tente novamente ou avise quem administra a instalação.",
    es: "Clave interna de seguridad no disponible en el servidor. Inténtalo de nuevo o avisa al administrador.",
  },
  conexao_cancelada: {
    pt: "Você cancelou a conexão no Google. Nenhuma alteração foi feita — conecte novamente quando quiser.",
    es: "Cancelaste la conexión en Google. No se realizó ningún cambio — vuelve a conectar cuando quieras.",
  },
  retorno_nao_verificavel: {
    pt: "A autorização demorou demais ou já foi usada e expirou. Inicie a conexão com o Google Drive novamente.",
    es: "La autorización tardó demasiado o ya fue utilizada y expiró. Inicia la conexión con Google Drive nuevamente.",
  },
  retorno_incompleto: {
    pt: "O Google devolveu uma resposta incompleta sem o código de autorização. Tente conectar novamente.",
    es: "Google devolvió una respuesta incompleta sin el código de autorización. Intenta conectar nuevamente.",
  },
  troca_de_codigo_falhou: {
    pt: "O Google não confirmou a troca do código de autorização. Tente novamente ou verifique a URI de callback.",
    es: "Google no confirmó el intercambio del código de autorización. Inténtalo de nuevo o verifica la URI de callback.",
  },
  sem_token_de_renovacao: {
    pt: "O Google não enviou o token de renovação. Remova o acesso anterior na sua conta Google e conecte novamente.",
    es: "Google no envió el token de renovación. Revoca el acceso anterior en tu cuenta de Google y vuelve a conectar.",
  },
  cifra_indisponivel: {
    pt: "Chave de criptografia indisponível no servidor para salvar a conexão com segurança. Avise quem administra a instalação.",
    es: "Clave de cifrado no disponible en el servidor para guardar la conexión de forma segura. Avisa al administrador.",
  },
  nao_consegui_guardar: {
    pt: "O Google autorizou o acesso, mas não foi possível salvar a conexão no servidor. Tente novamente.",
    es: "Google autorizó el acceso, pero no fue posible guardar la conexión en el servidor. Inténtalo de nuevo.",
  },
};

export const DRIVE_OAUTH_KNOWN_ERROR_CODES = Object.keys(DRIVE_OAUTH_ERROR_MESSAGES);

export function resolveDriveOAuthParams(searchParams: Pick<URLSearchParams, "get">): {
  driveOk: boolean;
  driveErrorCode: string | null;
} {
  const driveOk =
    searchParams.get("ok") === "drive_conectado" || searchParams.get("drive_ok") === "1";
  const erroRaw = searchParams.get("erro") ?? searchParams.get("drive_erro");
  const driveErrorCode = erroRaw && erroRaw.trim().length > 0 ? erroRaw.trim() : null;
  return { driveOk, driveErrorCode };
}

export function formatDriveOAuthError(code: string, emEspanhol: boolean): string {
  const entry = DRIVE_OAUTH_ERROR_MESSAGES[code];
  if (entry) return emEspanhol ? entry.es : entry.pt;
  return emEspanhol
    ? "Ocurrió un error inesperado durante la autorización. Intenta conectar nuevamente."
    : "Ocorreu uma falha inesperada na autorização. Tente conectar novamente.";
}

export function buildUrlWithoutDriveOAuthParams(
  pathname: string,
  searchParams: { toString(): string },
): string {
  const next = new URLSearchParams(searchParams.toString());
  for (const key of DRIVE_OAUTH_QUERY_KEYS) {
    next.delete(key);
  }
  const qs = next.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

interface VideoMetricsSummary {
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  totalShares: number;
  totalSaves: number;
  totalLeads: number;
  byCharacter: Record<string, { views: number; likes: number; leads: number }>;
}

interface VideoListPayload {
  items: SocialVideoQueueRecord[];
  countsByStatus: Record<string, number>;
  countsByCharacter: Record<string, number>;
  metricsSummary?: VideoMetricsSummary;
  trackingLinks?: TrackingLinkSummary[];
  source: SocialDriveSourcePublic | null;
  socialAccounts: SocialAccountOption[];
}

// A primeira página inclui contadores, contas e configuração. A continuação
// acrescenta somente vídeos com recibos e a posição no mesmo recorte.
type PaginaDeVideos = Pick<VideoListPayload, "items"> & Partial<VideoListPayload> & {
  pagination?: { orgId: string; offset: number; total: number; nextOffset: number | null };
  filteredCountsByStatus?: Record<string, number>;
};

interface VideoConfigPayload {
  googleOAuthConfigured: boolean;
  callbackPath: string;
  source: SocialDriveSourcePublic | null;
  socialAccounts: SocialAccountOption[];
  userWhatsappE164?: string | null;
}

interface CommentRulesPayload {
  canRunNow?: boolean;
  rules: SocialCommentRuleRecord[];
  recentDispatches: Array<{
    id: string;
    platform: string;
    commenter_handle: string | null;
    comment_text: string | null;
    public_replied: boolean;
    dm_sent: boolean;
    created_at: string;
  }>;
  trackingLinks: TrackingLinkSummary[];
}

interface SyncResponsePayload {
  encontrados: number;
  inseridos: number;
  atualizados: number;
  personagens: string[];
}

type SupportedPlatform = VideoTargetAccount["platform"];

const SUPPORTED_PLATFORMS: ReadonlySet<string> = new Set<SupportedPlatform>([
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
  "linkedin",
  "threads",
  "twitter",
]);

const DEFAULT_TIKTOK_OPTIONS: VideoTikTokOptions = {
  privacyLevel: "PUBLIC_TO_EVERYONE",
  allowComment: true,
  allowDuet: true,
  allowStitch: true,
  videoMadeWithAi: false,
};

const TIMEZONE_OPTIONS: ReadonlyArray<{ value: string; label: string; shortLabel: string }> = [
  { value: "America/Sao_Paulo", label: "Brasília / São Paulo (America/Sao_Paulo)", shortLabel: "Brasília / São Paulo" },
  { value: "America/Fortaleza", label: "Nordeste (America/Fortaleza)", shortLabel: "Nordeste" },
  { value: "America/Recife", label: "Recife (America/Recife)", shortLabel: "Recife" },
  { value: "America/Belem", label: "Belém (America/Belem)", shortLabel: "Belém" },
  { value: "America/Manaus", label: "Manaus (America/Manaus)", shortLabel: "Manaus" },
  { value: "America/Cuiaba", label: "Cuiabá (America/Cuiaba)", shortLabel: "Cuiabá" },
  { value: "America/Rio_Branco", label: "Rio Branco (America/Rio_Branco)", shortLabel: "Rio Branco" },
  { value: "America/Argentina/Buenos_Aires", label: "Buenos Aires (America/Argentina/Buenos_Aires)", shortLabel: "Buenos Aires" },
  { value: "America/Bogota", label: "Bogotá (America/Bogota)", shortLabel: "Bogotá" },
  { value: "America/Mexico_City", label: "Cidade do México (America/Mexico_City)", shortLabel: "Cidade do México" },
  { value: "Europe/Lisbon", label: "Lisboa (Europe/Lisbon)", shortLabel: "Lisboa" },
  { value: "UTC", label: "UTC", shortLabel: "UTC" },
];

function formatTimezoneDisplayLabel(tz: string): string {
  const found = TIMEZONE_OPTIONS.find((opt) => opt.value === tz);
  return found ? found.shortLabel : tz;
}

const DAILY_LIMIT_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

const CHARACTER_BADGE_PALETTES = [
  "bg-emerald-500/12 text-emerald-700 border-emerald-500/25 dark:text-emerald-300",
  "bg-sky-500/12 text-sky-700 border-sky-500/25 dark:text-sky-300",
  "bg-violet-500/12 text-violet-700 border-violet-500/25 dark:text-violet-300",
  "bg-amber-500/12 text-amber-700 border-amber-500/25 dark:text-amber-300",
  "bg-rose-500/12 text-rose-700 border-rose-500/25 dark:text-rose-300",
  "bg-teal-500/12 text-teal-700 border-teal-500/25 dark:text-teal-300",
  "bg-indigo-500/12 text-indigo-700 border-indigo-500/25 dark:text-indigo-300",
  "bg-orange-500/12 text-orange-700 border-orange-500/25 dark:text-orange-300",
] as const;

const CHARACTER_DOT_PALETTES = [
  "bg-emerald-500",
  "bg-sky-500",
  "bg-violet-500",
  "bg-amber-500",
  "bg-rose-500",
  "bg-teal-500",
  "bg-indigo-500",
  "bg-orange-500",
] as const;

function hashCharacterIndex(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return hash % CHARACTER_BADGE_PALETTES.length;
}

function characterBadgeClass(name: string): string {
  return CHARACTER_BADGE_PALETTES[hashCharacterIndex(name)] ?? CHARACTER_BADGE_PALETTES[0];
}

function characterDotClass(name: string): string {
  return CHARACTER_DOT_PALETTES[hashCharacterIndex(name)] ?? CHARACTER_DOT_PALETTES[0];
}

function formatBytesMb(bytes: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "—";
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

function formatDateTime(iso: string | null, localeTag: string, timeZone: string): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "—";
  return new Intl.DateTimeFormat(localeTag, {
    timeZone,
    timeZoneName: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

function expandAccountPlacements(account: SocialAccountOption): VideoTargetAccount[] {
  const normalized = account.platform.toLowerCase();
  if (!SUPPORTED_PLATFORMS.has(normalized)) return [];
  const platform = normalized as SupportedPlatform;
  const baseLabel = account.displayName || account.username;

  if (platform === "instagram") {
    return [
      {
        platform: "instagram",
        accountId: account.accountId,
        label: baseLabel,
        contentType: "reel",
        instagramContentType: "reel",
        shareToFeed: true,
      },
      {
        platform: "instagram",
        accountId: account.accountId,
        label: baseLabel,
        contentType: "story",
        instagramContentType: "story",
      },
    ];
  }

  if (platform === "facebook") {
    return [
      {
        platform: "facebook",
        accountId: account.accountId,
        label: baseLabel,
        contentType: "reel",
        shareToFeed: true,
      },
      {
        platform: "facebook",
        accountId: account.accountId,
        label: baseLabel,
        contentType: "story",
      },
    ];
  }

  return [
    {
      platform,
      accountId: account.accountId,
      label: baseLabel,
      contentType: "video",
    },
  ];
}

function expandAllAccountsToDefaultTargets(
  accounts: readonly SocialAccountOption[],
): VideoTargetAccount[] {
  const expanded: VideoTargetAccount[] = [];
  const seen = new Set<string>();
  for (const acc of normalizeSocialAccounts(accounts)) {
    for (const item of expandAccountPlacements(acc)) {
      const key = chaveUnicaDestinoVideo(item);
      if (seen.has(key)) continue;
      seen.add(key);
      expanded.push(item);
    }
  }
  return expanded;
}

function placementBadgeLabel(
  platform: string,
  placementRaw: VideoPlacementType | string | undefined,
  emEspanhol: boolean,
): string {
  const p = platform.toLowerCase();
  const tipo = (
    placementRaw ||
    (p === "instagram" || p === "facebook" ? "reel" : "video")
  ).toLowerCase();

  if (p === "instagram") {
    if (tipo === "story") return emEspanhol ? "Instagram · Story (24h)" : "Instagram · Story / Status (24h)";
    if (tipo === "feed") return "Instagram · Feed";
    return emEspanhol ? "Instagram · Reels (Fijo en perfil)" : "Instagram · Reels (Fixo no perfil)";
  }
  if (p === "facebook") {
    if (tipo === "story") return emEspanhol ? "Facebook · Story (24h)" : "Facebook · Story / Status (24h)";
    if (tipo === "feed") return "Facebook · Feed";
    return emEspanhol ? "Facebook · Reels (Fijo)" : "Facebook · Reels (Fixo na página)";
  }
  if (p === "tiktok") {
    return emEspanhol ? "TikTok · Video fijo en perfil" : "TikTok · Vídeo fixo no perfil";
  }
  if (p === "youtube") return "YouTube Shorts";
  if (p === "linkedin") return "LinkedIn";
  if (p === "threads") return "Threads";
  if (p === "twitter") return "X";
  return platform;
}

function platformBadgeClass(platform: string, placementRaw?: string): string {
  const isStory = placementRaw?.toLowerCase() === "story";
  switch (platform.toLowerCase()) {
    case "instagram":
      return isStory
        ? "bg-fuchsia-500/12 text-fuchsia-700 border-fuchsia-500/25 dark:text-fuchsia-300"
        : "bg-pink-500/12 text-pink-700 border-pink-500/25 dark:text-pink-300";
    case "facebook":
      return isStory
        ? "bg-sky-500/12 text-sky-700 border-sky-500/25 dark:text-sky-300"
        : "bg-blue-500/12 text-blue-700 border-blue-500/25 dark:text-blue-300";
    case "tiktok":
      return "bg-surface-elevated text-text border-border-strong";
    default:
      return "bg-muted text-muted-foreground border-border";
  }
}

function resizePublishSlots(current: string[], targetCount: number): string[] {
  const safeCount = Math.max(1, Math.min(10, targetCount));
  const next = current.slice(0, safeCount);
  let fallbackIdx = 0;
  while (next.length < safeCount) {
    const candidate = DEFAULT_PUBLISH_SLOTS[fallbackIdx] ?? "12:00";
    fallbackIdx += 1;
    if (!next.includes(candidate) || fallbackIdx > DEFAULT_PUBLISH_SLOTS.length) {
      next.push(candidate);
    }
  }
  return next.sort();
}

function mergeTikTokOptions(
  videoOptions: Partial<VideoTikTokOptions> | undefined,
  defaultOptions: VideoTikTokOptions | undefined,
): VideoTikTokOptions {
  return {
    privacyLevel:
      videoOptions?.privacyLevel ??
      defaultOptions?.privacyLevel ??
      DEFAULT_TIKTOK_OPTIONS.privacyLevel,
    allowComment:
      videoOptions?.allowComment ??
      defaultOptions?.allowComment ??
      DEFAULT_TIKTOK_OPTIONS.allowComment,
    allowDuet:
      videoOptions?.allowDuet ?? defaultOptions?.allowDuet ?? DEFAULT_TIKTOK_OPTIONS.allowDuet,
    allowStitch:
      videoOptions?.allowStitch ??
      defaultOptions?.allowStitch ??
      DEFAULT_TIKTOK_OPTIONS.allowStitch,
    videoMadeWithAi:
      videoOptions?.videoMadeWithAi ??
      defaultOptions?.videoMadeWithAi ??
      DEFAULT_TIKTOK_OPTIONS.videoMadeWithAi,
  };
}

export function filterTargetsToConnectedAccounts(
  targets: readonly VideoTargetAccount[] | null | undefined,
  socialAccounts: readonly SocialAccountOption[],
): VideoTargetAccount[] {
  if (!Array.isArray(targets) || targets.length === 0) return [];
  const connectedByAccountId = new Map<string, Set<string>>();
  for (const acc of normalizeSocialAccounts(socialAccounts)) {
    const id = acc.accountId?.trim();
    if (!id) continue;
    const platform = acc.platform.trim().toLowerCase();
    let platforms = connectedByAccountId.get(id);
    if (!platforms) {
      platforms = new Set<string>();
      connectedByAccountId.set(id, platforms);
    }
    if (platform) platforms.add(platform);
  }
  if (connectedByAccountId.size === 0) return [];
  return targets.filter((target) => {
    const id = target.accountId?.trim();
    if (!id) return false;
    const platforms = connectedByAccountId.get(id);
    if (!platforms) return false;
    const targetPlatform = target.platform?.trim().toLowerCase();
    return !targetPlatform || platforms.size === 0 || platforms.has(targetPlatform);
  });
}

export function sanitizeCharacterTargetsForConnectedAccounts(
  characterTargets: Readonly<Record<string, VideoTargetAccount[]>> | null | undefined,
  socialAccounts: readonly SocialAccountOption[],
): Record<string, VideoTargetAccount[]> {
  if (!characterTargets) return {};
  const sanitized: Record<string, VideoTargetAccount[]> = {};
  for (const [character, list] of Object.entries(characterTargets)) {
    const valid = filterTargetsToConnectedAccounts(list, socialAccounts);
    if (valid.length > 0) {
      sanitized[character] = valid;
    }
  }
  return sanitized;
}

function resolveInitialTargets(
  video: SocialVideoQueueRecord,
  source: SocialDriveSourcePublic | null,
  socialAccounts: readonly SocialAccountOption[],
): VideoTargetAccount[] {
  const fromVideo = filterTargetsToConnectedAccounts(video.target_accounts, socialAccounts);
  if (fromVideo.length > 0) {
    return fromVideo;
  }
  const byCharacter = filterTargetsToConnectedAccounts(
    source?.characterTargets?.[video.character_name],
    socialAccounts,
  );
  if (byCharacter.length > 0) {
    return byCharacter;
  }
  const fromDefault = filterTargetsToConnectedAccounts(source?.defaultTargets, socialAccounts);
  if (fromDefault.length > 0) {
    return fromDefault;
  }
  return expandAllAccountsToDefaultTargets(socialAccounts);
}

function defaultManualDatetime(timezone: string): string {
  return horarioNaGrade(new Date(Date.now() + 60 * 60 * 1000), timezone).slice(0, 14) + "00";
}

class ConflitoNaEdicao extends Error {}

// A sessão é compartilhada entre abas. Esta fila faz fetch direto e deve recusar
// tanto uma escrita quanto uma consulta se outra aba tiver trocado de empresa.
async function apiRequest<T>(orgId: string, url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
      [HEADER_ORG_DA_ABA]: orgId,
    },
  });

  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    error?: { message?: string; code?: string };
  } | null;

  if ((url.startsWith("/api/v1/marketing/fila-imagens") || url.startsWith("/api/v1/videos?")) &&
      [401, 403, 409].includes(response.status)) {
    throw new AcessoDaFilaAlterado(payload?.error?.message);
  }
  if (response.status === 409 && payload?.error?.code === "state_conflict") {
    throw new ConflitoNaEdicao(payload.error.message);
  }
  if (!response.ok || payload?.data === undefined) {
    throw new Error(payload?.error?.message ?? `Erro HTTP ${response.status}`);
  }

  return payload.data;
}

function buildCopy(emEspanhol: boolean) {
  if (emEspanhol) {
    return {
      title: "Aprobación de Videos",
      empresaAtiva: "Empresa activa",
      trocarEmpresa: "Para ver otra cola, cambia de empresa en el menú superior.",
      filaDaEmpresa: "La cola y la carpeta de Drive corresponden a esta empresa.",
      personagens: "Personajes",
      subtitle:
        "Revisa videos del Google Drive con audio, ajusta subtítulos y aprueba en la parrilla automática o publica ahora.",
      kpiPending: "Esperando",
      kpiScheduled: "Programados",
      kpiPublished: "Publicados",
      kpiErrors: "Errores",
      syncDrive: "Sincronizar Drive",
      syncing: "Sincronizando...",
      configureDrive: "Configurar Drive y Parrilla (1–10/día)",
      connectSocial: "Conectar Instagram / TikTok",
      connectDrive: "Conectar Google Drive",
      reconnectDrive: "Reconectar Google Drive",
      driveConnectedBanner:
        "Google Drive conectado con éxito. Configura la carpeta raíz y sincroniza tus videos.",
      driveErrorPrefix: "No fue posible conectar Google Drive:",
      driveDisconnectedTitle: "Google Drive aún no está conectado",
      driveDisconnectedDesc:
        "Conecta tu cuenta de Google Drive para importar automáticamente carpetas de personajes, videos y archivos de subtítulos.",
      lastSyncErrorLabel: "Último aviso de sincronización:",
      configureFolderNow: "Configurar carpeta",
      dismiss: "Cerrar aviso",
      allCharacters: "Todos",
      searchPlaceholder: "Buscar por título o nombre de archivo...",
      clearSearch: "Limpiar búsqueda",
      tabPending: "Esperando aprobación",
      tabScheduled: "Programados / Aprobados",
      tabPublished: "Publicados",
      tabRejected: "Rechazados",
      tabFailed: "Con error",
      tabAll: "Todos",
      selectAllVisible: "Seleccionar todos visibles",
      deselectAll: "Desmarcar todos",
      selectedCount: (n: number) => `${n} seleccionados`,
      bulkApproveGrid: (n: number) => `Aprobar ${n} en la parrilla`,
      bulkApproving: "Aprobando lote...",
      clearSelection: "Limpiar",
      queueHeading: "Cola de revisión",
      queueSearch: "Buscar en la cola…",
      queueEmptyTitle: "Ningún video en esta vista",
      queueEmptyDesc:
        "Sincroniza tu carpeta del Google Drive o cambia los filtros de personaje y estado.",
      loadingQueue: "Cargando cola de videos...",
      selectVideoPromptTitle: "Selecciona un video en la fila",
      selectVideoPromptDesc:
        "Haz clic en cualquier elemento de la izquierda para reproducir con audio, editar subtítulos y aprobar.",
      openInDrive: "Abrir en Drive",
      prevVideo: "Video anterior",
      nextVideo: "Siguiente video",
      audioEnabledHint: "Reproducción 9:16 con audio activo",
      videoTitleLabel: "Título del video",
      captionsTitle: "Subtítulos por red",
      copyToTiktok: "Copiar a TikTok",
      copyToInstagram: "Copiar a Instagram",
      captionPlaceholderIg: "Subtítulo para Instagram Reels...",
      captionPlaceholderTt: "Subtítulo para TikTok...",
      saveDraft: "Guardar borrador",
      reviewOwner: "No se pudo confirmar el acceso de quien aprobó el video. Revisa los destinos y vuelve a aprobarlo para asumir el envío.",
      reviewAccount: "Comprueba la conexión y los destinos antes de volver a aprobar el vídeo.",
      resumePending: "Asumir y enviar los pendientes ahora",
      checkDrive: "Verificar archivo en Drive",
      checkDriveNote: "Guarda los cambios antes de verificar el archivo. La verificación quitará la aprobación y el horario anteriores, sin publicar.",
      checkDriveSuccess: "Archivo verificado. Revisa el video y apruébalo individualmente.",
      checkDriveError: "No se pudo confirmar la versión. Actualiza la cola y comprueba las entregas antes de continuar.",
      checkDrivePartial: "Hay entregas registradas. Conserva el archivo original y agrega la nueva versión como otro video.",
      checkDriveBatch: "Abre los videos sin versión confirmada o modificados en Drive y apruébalos individualmente.",
      videoChanged: "El video cambió. Actualiza la cola y revisa los destinos antes de continuar.",
      videoLocked: "Publicación en curso o pendiente de confirmación. Revisa los destinos antes de volver a intentarlo.",
      videoSent: "Video publicado. Los datos del envío se conservan en modo de consulta.",
      videoPartial: "Ya hay destinos publicados. El reintento solo procesa los pendientes.",
      savingDraft: "Guardando...",
      targetsTitle: "Destinos y formatos de este video",
      selectAllFormatsLabel: "Todos los formatos activados",
      selectAllFormatsHint: "Desmarca cualquier formato abajo para no publicarlo.",
      placementDescReelFixed: "Queda fijo en la cuadrícula del perfil y en Reels",
      placementDescStory24h: "Publica en el estado / Story por 24 horas",
      placementDescTiktokVideo: "Queda fijo en el perfil y feed For You (API oficial)",
      tiktokStoryApiNote:
        "Nota TikTok: la integración oficial publica directo como video fijo en el perfil (TikTok no ofrece publicación externa en Story 24h, evitando errores).",
      connectFacebookHint: "Conecta una Página de Facebook para habilitar también Facebook Reels + Story 24h.",
      framingGuideToggleShow: "Ver guía de encuadre 9:16",
      framingGuideToggleHide: "Ocultar guía 9:16",
      framingStoryTopLabel: "Zona barra Story (12%)",
      framingGridCenterLabel: "Área segura perfil 3:4",
      framingBottomUiLabel: "Zona botones Reels / TikTok / Story (20%)",
      framingVerifiedBadge: "1080×1920 (9:16) · Encuadre universal validado",
      noSocialConnected:
        "Ninguna cuenta de Instagram o TikTok conectada todavía. Conéctalas para publicar.",
      tiktokOptionsTitle: "Opciones de TikTok para este video",
      privacyLabel: "Privacidad",
      privacyPublic: "Público (todos)",
      privacyMutual: "Amigos en común",
      privacyFollower: "Seguidores",
      privacySelf: "Solo yo (privado)",
      allowComments: "Permitir comentarios",
      allowDuet: "Permitir dúo",
      allowStitch: "Permitir stitch",
      aiGenerated: "Contenido generado por IA",
      decisionTitle: "Decisión editorial",
      approveGrid: "Aprobar en la parrilla",
      approving: "Procesando...",
      publishNow: "Publicar ahora",
      scheduleManual: "Programar fecha",
      confirmManualSchedule: "Confirmar programación",
      reject: "Rechazar",
      rejectReasonLabel: "Motivo del rechazo (opcional)",
      rejectReasonPlaceholder: "Ej.: audio bajo, corte incorrecto, ajustar gancho...",
      confirmReject: "Confirmar rechazo",
      cancel: "Cancelar",
      rejectedReasonPrefix: "Motivo registrado:",
      lastErrorPrefix: "Último error:",
      retryPublish: "Intentar de nuevo",
      accountRefused: "Se detuvo este intento antes del envío.",
      batchUnavailable: "Para aprobar en grupo, selecciona solo vídeos pendientes, rechazados o con un error confirmado.",
      jobsSectionTitle: "Estado de publicación por red",
      openPermalink: "Ver publicación",
      noTargetsWarning: "Selecciona al menos una cuenta destino (Instagram o TikTok).",
      configDialogTitle: "Drive, Parrilla Automática y Personajes",
      configDialogDesc:
        "Configura la carpeta de origen del Google Drive, el ritmo diario de publicación y las cuentas por personaje.",
      sectionDriveTitle: "Conexión con Google Drive",
      statusConnected: "Conectado",
      statusDisconnected: "Desconectado",
      statusTokenExpired: "Token expirado",
      statusError: "Con error",
      oauthMissingTitle: "OAuth de Google no configurado en esta instalación",
      oauthMissingDesc:
        "El administrador debe registrar las credenciales de Google OAuth usando la siguiente ruta de retorno:",
      copyPath: "Copiar ruta",
      copiedPath: "Ruta de retorno copiada.",
      rootFolderLabel: "Carpeta del Google Drive (Enlace o ID)",
      rootFolderPlaceholder: "Pega el enlace de la carpeta del Drive o el ID de la carpeta",
      currentFolderLabel: "Carpeta actual:",
      sectionGridTitle: "Parrilla automática (1 a 10 videos/día)",
      dailyLimitLabel: "Videos por día",
      slotsLabel: "Horarios diarios (HH:MM)",
      timezoneLabel: "Zona horaria",
      interleaveLabel: "Intercalar personajes automáticamente en la parrilla",
      interleaveDesc:
        "Distribuye los personajes detectados en rotación equilibrada para no repetir el mismo seguidamente.",
      sectionTargetsTitle: "Cuentas de destino (Instagram Reels + TikTok)",
      defaultTargetsLabel: "Cuentas predeterminadas",
      defaultTargetsDesc:
        "Se aplican a todos los personajes que no tengan cuentas propias configuradas.",
      perCharacterTargetsLabel: "Mapeo opcional por personaje",
      perCharacterTargetsDesc:
        "Define cuentas exclusivas por subcarpeta de personaje o hereda las predeterminadas.",
      noCharactersYet:
        "Sincroniza el Google Drive al menos una vez para listar los personajes detectados en las subcarpetas.",
      inheritDefault: "Heredando cuentas predeterminadas",
      customAccounts: "Usar cuentas propias",
      sectionTiktokTitle: "Opciones predeterminadas de TikTok",
      saveConfig: "Guardar configuración",
      savingConfig: "Guardando...",
      close: "Cerrar",
      scheduledForLabel: "Programado:",
      publishedAtLabel: "Publicado:",
      statusLabels: {
        pending_approval: "Esperando",
        approved: "Aprobado",
        scheduled: "Programado",
        publishing: "Publicando",
        published: "Publicado",
        rejected: "Rechazado",
        failed: "Error",
      } as Record<VideoApprovalStatus, string>,
      jobStatusLabels: {
        queued: "En cola",
        submitting: "Enviando",
        submitted: "Enviado",
        published: "Publicado",
        failed: "Falló",
      } as Record<SocialPublishJobRecord["status"], string>,
      toastSyncSuccess: (r: SyncResponsePayload) =>
        `Sincronización completa: ${r.encontrados} encontrados, ${r.inseridos} nuevos, ${r.atualizados} actualizados.`,
      toastDraftSaved: "Borrador guardado.",
      toastApprovedGrid: "Video aprobado y agendado en la parrilla automática.",
      toastApprovedImmediate: "Publicación inmediata iniciada.",
      toastApprovedManual: "Video programado para el horario elegido.",
      toastRejected: "Video marcado como rechazado.",
      toastBulkApproved: (n: number) => `${n} video(s) aprobados en la parrilla.`,
      toastConfigSaved: "Configuración guardada con éxito.",
      toastCopiedCaption: "Subtítulo copiado.",
      toastNeedDriveFolder: "Conecta Google Drive y define la carpeta antes de sincronizar.",
      perDaySuffix: "/día",
      moreVideos: "Cargar más videos",
      moreVideosFailed: "No se pudo cargar la siguiente página de videos. Inténtalo de nuevo o actualiza la cola.",
      videoBatchLimit: "Selecciona hasta 200 videos por aprobación.",
      errLoadQueue: "No fue posible cargar la cola de videos.",
      errSaveDraft: "No fue posible guardar el borrador.",
      errApprove: "No fue posible aprobar el video.",
      errReject: "No fue posible rechazar el video.",
      errSaveConfig: "No fue posible guardar la configuración.",
      errSync: "No fue posible sincronizar Google Drive.",
      errBulkApprove: "No fue posible aprobar el lote de videos.",
      errInvalidSlots: "Indica al menos un horario válido en formato HH:MM.",
      errInvalidDatetime: "Elige una hora válida que no se repita en la zona horaria de la programación.",
      coverSectionLabel: "Portada fija del perfil (Reels / TikTok)",
      coverPresetHook: "1,8s · Gancho",
      coverPresetAct2: "4,5s · Acto 2",
      coverPresetAct3: "9,0s · Acto 3",
      coverUseCurrentFrame: "Usar cuadro actual del reproductor",
      coverCurrentBadge: (sec: string) => `Portada: ${sec}s`,
      trackingLinkLabel: "Enlace rastreable de atribución (WhatsApp / Direct)",
      trackingLinkNone: "Automático por personaje",
      copyTrackingLink: "Copiar enlace",
      toastTrackingCopied: "Enlace rastreable copiado.",
      syncMetricsButton: "Sincronizar métricas",
      syncingMetrics: "Actualizando...",
      toastMetricsSynced: (n: number) => `Métricas actualizadas (${n} videos).`,
      metricsViewsLabel: "Vistas",
      metricsLikesLabel: "Me gusta",
      metricsCommentsLabel: "Comentarios",
      metricsLeadsLabel: "Leads en embudo",
      commentRulesButton: "Comentó → Direct",
      commentDialogTitle: "Automatización Comentó en Reels → Direct + Enlace Rastreable",
      commentDialogDesc:
        "Cuando alguien comenta una palabra clave en tus Reels de Instagram o Facebook, el sistema responde públicamente y envía tu enlace rastreable por mensaje directo.",
      runCommentsNow: "Ejecutar barrido ahora",
      runningComments: "Verificando comentarios...",
      commentsUnconfirmed: "No se pudo confirmar la revisión completa. Comprueba el historial antes de repetirla.",
      commentsPaused: "La automatización de comentarios requiere que la cola de videos esté activa.",
      bulkPartial: (ok: number, total: number) => `Se confirmaron ${ok} de ${total} videos. Revisa la cola antes de volver a intentarlo.`,
      unconfirmed: "No se pudo confirmar la aprobación. Revisa la cola antes de volver a intentarlo.",
      toastCommentsRan: (dms: number) =>
        `Barrido finalizado: ${dms} mensaje(s) directo(s) enviado(s).`,
      ruleTriggersSuffix: "disparos",
      ruleKeywordsPrefix: "Palabras:",
      ruleActiveBadge: "Activa",
      rulePausedBadge: "Pausada",
      noCommentRules: "Ninguna regla configurada todavía.",
      sectionWhatsappFastTitle: "Aprobación en 10s por WhatsApp y Alerta de Parrilla Baja",
      whatsappFastDesc:
        "Vincula tu WhatsApp personal para recibir avisos cuando queden pocos videos agendados y aprobar lotes enviando 'Maestro aprobar 10 videos'.",
      whatsappFastInputLabel: "Tu WhatsApp (E.164)",
      whatsappFastPlaceholder: "+5511999999999",
      lowQueueThresholdLabel: "Avisarme cuando queden menos de (videos agendados)",
      defaultCoverMsLabel: "Instante predeterminado de portada (ms)",
      autoAppendTrackingLabel: "Adjuntar enlace rastreable automáticamente en TikTok y Facebook",
    };
  }

  return {
    title: "Aprovação de Vídeos",
    empresaAtiva: "Empresa ativa",
    trocarEmpresa: "Para ver outra fila, troque de empresa no menu superior.",
    filaDaEmpresa: "A fila e a pasta do Drive pertencem a esta empresa.",
    personagens: "Personagens",
    subtitle:
      "Revise vídeos do Google Drive com áudio, ajuste legendas e aprove na grade automática ou publique na hora.",
    kpiPending: "Aguardando",
    kpiScheduled: "Agendados",
    kpiPublished: "Publicados",
    kpiErrors: "Erros",
    syncDrive: "Sincronizar Drive",
    syncing: "Sincronizando...",
    configureDrive: "Configurar Drive & Grade (1–10/dia)",
    connectSocial: "Conectar Instagram / TikTok",
    connectDrive: "Conectar Google Drive",
    reconnectDrive: "Reconectar Google Drive",
    driveConnectedBanner:
      "Google Drive conectado com sucesso! Agora selecione a pasta raiz e sincronize seus vídeos.",
    driveErrorPrefix: "Não foi possível conectar o Google Drive:",
    driveDisconnectedTitle: "Google Drive ainda não está conectado",
    driveDisconnectedDesc:
      "Conecte sua conta do Google Drive para importar automaticamente as subpastas de personagens, vídeos MP4 e arquivos de legenda.",
    lastSyncErrorLabel: "Último aviso de sincronização:",
    configureFolderNow: "Configurar pasta",
    dismiss: "Dispensar",
    allCharacters: "Todos",
    searchPlaceholder: "Buscar por título ou nome do arquivo...",
    clearSearch: "Limpar busca",
    tabPending: "Aguardando aprovação",
    tabScheduled: "Agendados / Aprovados",
    tabPublished: "Publicados",
    tabRejected: "Reprovados",
    tabFailed: "Com erro",
    tabAll: "Todos",
    selectAllVisible: "Selecionar todos visíveis",
    deselectAll: "Desmarcar todos",
    selectedCount: (n: number) => `${n} selecionado${n === 1 ? "" : "s"}`,
    bulkApproveGrid: (n: number) => `Aprovar ${n} selecionado${n === 1 ? "" : "s"} na grade`,
    bulkApproving: "Aprovando lote...",
    clearSelection: "Limpar",
    queueHeading: "Fila de revisão",
    queueSearch: "Buscar na fila…",
    queueEmptyTitle: "Nenhum vídeo nesta visão",
    queueEmptyDesc:
      "Sincronize sua pasta do Google Drive ou altere os filtros de personagem e status.",
    loadingQueue: "Carregando fila de vídeos...",
    selectVideoPromptTitle: "Selecione um vídeo na fila",
    selectVideoPromptDesc:
      "Clique em qualquer vídeo à esquerda para assistir com som, revisar legendas e aprovar.",
    openInDrive: "Abrir no Drive",
    prevVideo: "Vídeo anterior",
    nextVideo: "Próximo vídeo",
    audioEnabledHint: "Player 9:16 com áudio ativo",
    videoTitleLabel: "Título do vídeo",
    captionsTitle: "Legendas por rede",
    copyToTiktok: "Copiar para TikTok",
    copyToInstagram: "Copiar para Instagram",
    captionPlaceholderIg: "Legenda para Instagram Reels...",
    captionPlaceholderTt: "Legenda para TikTok...",
    saveDraft: "Salvar rascunho",
    reviewOwner: REVER_RESPONSAVEL,
    reviewAccount: REVER_CONTA,
    resumePending: "Assumir e enviar pendentes agora",
    checkDrive: "Conferir arquivo no Drive",
    checkDriveNote: "Salve as edições antes de conferir o arquivo. A conferência retira a aprovação e o horário anteriores, sem publicar.",
    checkDriveSuccess: "Arquivo conferido. Revise o vídeo e aprove individualmente.",
    checkDriveError: "Não foi possível confirmar a versão. Atualize a fila e confira os envios antes de continuar.",
    checkDrivePartial: "Há entregas registradas. Preserve o arquivo original e adicione a nova versão como outro vídeo.",
    checkDriveBatch: "Abra os vídeos sem versão confirmada ou alterados no Drive e aprove individualmente.",
    videoChanged: "O vídeo mudou. Atualize a fila e confira os destinos antes de continuar.",
    videoLocked: "Publicação em andamento ou sem confirmação. Confira os destinos antes de tentar novamente.",
    videoSent: "Vídeo publicado. Os dados do envio ficam disponíveis para consulta.",
    videoPartial: "Já há destinos publicados. A nova tentativa processa somente os pendentes.",
    savingDraft: "Salvando...",
    targetsTitle: "Destinos e formatos deste vídeo",
    selectAllFormatsLabel: "Todos os formatos ativados",
    selectAllFormatsHint: "Desmarque qualquer formato abaixo para não publicar nele.",
    placementDescReelFixed: "Fica fixo na grade do perfil e na aba Reels",
    placementDescStory24h: "Vai para o Status / Story de 24 horas",
    placementDescTiktokVideo: "Fica fixo no perfil e no For You (integração oficial)",
    tiktokStoryApiNote:
      "Nota TikTok: a plataforma publica direto como vídeo fixo no perfil/For You (o TikTok não possui publicação externa em Story 24h, evitando falhas).",
    connectFacebookHint: "Conecte uma Página do Facebook para liberar também Facebook Reels Fixo + Story 24h.",
    framingGuideToggleShow: "Ver guia de enquadramento 9:16",
    framingGuideToggleHide: "Ocultar guia 9:16",
    framingStoryTopLabel: "Topo Story / Status (12%)",
    framingGridCenterLabel: "Grade fixa do perfil 3:4",
    framingBottomUiLabel: "Botões e legenda Reels / TikTok / Story (20%)",
    framingVerifiedBadge: "1080×1920 (9:16) · Enquadramento universal validado",
    noSocialConnected:
      "Nenhuma conta do Instagram ou TikTok conectada ainda. Conecte suas redes para publicar.",
    tiktokOptionsTitle: "Opções do TikTok para este vídeo",
    privacyLabel: "Privacidade",
    privacyPublic: "Público (todos)",
    privacyMutual: "Amigos em comum",
    privacyFollower: "Seguidores",
    privacySelf: "Somente eu (privado)",
    allowComments: "Permitir comentários",
    allowDuet: "Permitir dueto",
    allowStitch: "Permitir stitch",
    aiGenerated: "Conteúdo gerado por IA",
    decisionTitle: "Decisão editorial",
    approveGrid: "Aprovar na grade",
    approving: "Processando...",
    publishNow: "Publicar agora",
    scheduleManual: "Agendar data",
    confirmManualSchedule: "Confirmar agendamento",
    reject: "Reprovar",
    rejectReasonLabel: "Motivo da reprovação (opcional)",
    rejectReasonPlaceholder: "Ex.: áudio baixo, corte fora do ritmo, ajustar gancho inicial...",
    confirmReject: "Confirmar reprovação",
    cancel: "Cancelar",
    rejectedReasonPrefix: "Motivo registrado:",
    lastErrorPrefix: "Último erro:",
    retryPublish: "Tentar novamente",
    accountRefused: "Esta tentativa parou antes do envio.",
    batchUnavailable: "Para aprovar em lote, selecione apenas vídeos pendentes, reprovados ou com falha confirmada.",
    jobsSectionTitle: "Status de publicação por rede",
    openPermalink: "Ver publicação",
    noTargetsWarning: "Selecione ao menos uma conta de destino (Instagram ou TikTok).",
    configDialogTitle: "Drive, Grade Automática & Personagens",
    configDialogDesc:
      "Configure a pasta raiz do Google Drive, o limite de 1 a 10 vídeos por dia e os destinos de publicação por personagem.",
    sectionDriveTitle: "Conexão com Google Drive",
    statusConnected: "Conectado",
    statusDisconnected: "Desconectado",
    statusTokenExpired: "Token expirado",
    statusError: "Com erro",
    oauthMissingTitle: "OAuth do Google ainda não configurado nesta instalação",
    oauthMissingDesc:
      "O administrador precisa configurar as credenciais OAuth do Google com o seguinte caminho de callback:",
    copyPath: "Copiar caminho",
    copiedPath: "Caminho de callback copiado.",
    rootFolderLabel: "Pasta do Google Drive (Link ou ID)",
    rootFolderPlaceholder: "Cole o link da pasta do Drive ou o ID da pasta",
    currentFolderLabel: "Pasta vinculada:",
    sectionGridTitle: "Grade automática (1 a 10 vídeos/dia)",
    dailyLimitLabel: "Vídeos por dia",
    slotsLabel: "Horários diários (HH:MM)",
    timezoneLabel: "Fuso horário",
    interleaveLabel: "Intercalar personagens automaticamente na grade",
    interleaveDesc:
      "Distribui os personagens detectados em rodízio equilibrado para variar quem entra em cada horário.",
    sectionTargetsTitle: "Contas de destino (Instagram Reels + TikTok)",
    defaultTargetsLabel: "Contas padrão",
    defaultTargetsDesc:
      "Aplicadas a todos os personagens que não tiverem contas próprias configuradas.",
    perCharacterTargetsLabel: "Mapeamento opcional por personagem",
    perCharacterTargetsDesc:
      "Escolha contas exclusivas por subpasta de personagem ou mantenha herdando as contas padrão.",
    noCharactersYet:
      "Sincronize o Google Drive ao menos uma vez para listar os personagens detectados nas subpastas.",
    inheritDefault: "Herdando contas padrão",
    customAccounts: "Usar contas próprias",
    sectionTiktokTitle: "Opções padrão do TikTok",
    saveConfig: "Salvar configurações",
    savingConfig: "Salvando...",
    close: "Fechar",
    scheduledForLabel: "Agendado:",
    publishedAtLabel: "Publicado:",
    statusLabels: {
      pending_approval: "Aguardando",
      approved: "Aprovado",
      scheduled: "Agendado",
      publishing: "Publicando",
      published: "Publicado",
      rejected: "Reprovado",
      failed: "Erro",
    } as Record<VideoApprovalStatus, string>,
    jobStatusLabels: {
      queued: "Na fila",
      submitting: "Enviando",
      submitted: "Submetido",
      published: "Publicado",
      failed: "Falhou",
    } as Record<SocialPublishJobRecord["status"], string>,
    toastSyncSuccess: (r: SyncResponsePayload) =>
      `Sincronização concluída: ${r.encontrados} encontrados, ${r.inseridos} novos, ${r.atualizados} atualizados.`,
    toastDraftSaved: "Rascunho salvo com sucesso.",
    toastApprovedGrid: "Vídeo aprovado e encaixado na grade automática!",
    toastApprovedImmediate: "Publicação imediata disparada!",
    toastApprovedManual: "Vídeo agendado para o horário escolhido!",
    toastRejected: "Vídeo marcado como reprovado.",
    toastBulkApproved: (n: number) => `${n} vídeo(s) aprovados na grade automática!`,
    toastConfigSaved: "Configurações salvas com sucesso.",
    toastCopiedCaption: "Legenda copiada.",
    toastNeedDriveFolder: "Conecte o Google Drive e informe a pasta antes de sincronizar.",
    perDaySuffix: "/dia",
    moreVideos: "Carregar mais vídeos",
    moreVideosFailed: "Não foi possível carregar a próxima página de vídeos. Tente de novo ou atualize a fila.",
    videoBatchLimit: "Selecione até 200 vídeos por aprovação.",
    errLoadQueue: "Não foi possível carregar a fila de vídeos.",
    errSaveDraft: "Não foi possível salvar o rascunho.",
    errApprove: "Não foi possível aprovar o vídeo.",
    errReject: "Não foi possível reprovar o vídeo.",
    errSaveConfig: "Não foi possível salvar as configurações.",
    errSync: "Não foi possível sincronizar o Google Drive.",
    errBulkApprove: "Não foi possível aprovar os vídeos em lote.",
    errInvalidSlots: "Informe ao menos um horário válido no formato HH:MM.",
    errInvalidDatetime: "Escolha um horário válido que não se repita no fuso da grade.",
    coverSectionLabel: "Capa fixa da grade do perfil (Reels / TikTok)",
    coverPresetHook: "1,8s · Gancho",
    coverPresetAct2: "4,5s · Ato 2",
    coverPresetAct3: "9,0s · Ato 3",
    coverUseCurrentFrame: "Usar frame atual do player",
    coverCurrentBadge: (sec: string) => `Capa: ${sec}s`,
    trackingLinkLabel: "Link rastreável de atribuição (WhatsApp / Direct)",
    trackingLinkNone: "Automático por personagem",
    copyTrackingLink: "Copiar link",
    toastTrackingCopied: "Link rastreável copiado!",
    syncMetricsButton: "Sincronizar métricas",
    syncingMetrics: "Atualizando...",
    toastMetricsSynced: (n: number) => `Métricas sincronizadas (${n} vídeos atualizados).`,
    metricsViewsLabel: "Views",
    metricsLikesLabel: "Curtidas",
    metricsCommentsLabel: "Comentários",
    metricsLeadsLabel: "Leads no funil",
    commentRulesButton: "Comentou → Direct",
    commentDialogTitle: "Automação Comentou no Reels → Direct + Link Rastreável",
    commentDialogDesc:
      "Quando alguém comenta uma palavra-chave nos seus Reels do Instagram ou Facebook, o sistema responde ao comentário e envia o link rastreável único no Direct automaticamente.",
    runCommentsNow: "Executar varredura agora",
    runningComments: "Verificando comentários...",
    commentsUnconfirmed: "A verificação não foi confirmada por completo. Confira o histórico antes de repetir.",
    commentsPaused: "A automação de comentários exige que a fila de vídeos esteja ativa.",
    bulkPartial: (ok: number, total: number) => `Aprovação confirmada para ${ok} de ${total} vídeos. Confira a fila antes de tentar novamente.`,
    unconfirmed: "A aprovação não foi confirmada. Confira a fila antes de tentar novamente.",
    toastCommentsRan: (dms: number) =>
      `Varredura concluída: ${dms} mensagem(ns) enviada(s) no Direct.`,
    ruleTriggersSuffix: "disparos",
    ruleKeywordsPrefix: "Palavras:",
    ruleActiveBadge: "Ativa",
    rulePausedBadge: "Pausada",
    noCommentRules: "Nenhuma regra cadastrada ainda.",
    sectionWhatsappFastTitle: "Aprovação em 10s pelo WhatsApp & Alerta de Grade Baixa",
    whatsappFastDesc:
      "Vincule seu WhatsApp pessoal para ser avisado quando a grade estiver acabando e aprovar lotes na hora enviando 'Maestro aprovar 10 vídeos'.",
    whatsappFastInputLabel: "Seu WhatsApp pessoal (E.164)",
    whatsappFastPlaceholder: "+5511999999999",
    lowQueueThresholdLabel: "Avisar quando restarem menos de (vídeos agendados)",
    defaultCoverMsLabel: "Tempo padrão da capa de cinema (ms)",
    autoAppendTrackingLabel: "Anexar link rastreável automaticamente no TikTok e Facebook",
  };
}

type CopyDict = ReturnType<typeof buildCopy>;

const reviewTabStyle =
  "gap-1.5 rounded-none border-b-2 border-transparent px-2 py-2 data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none";
const statusCountStyle = "rounded-md bg-muted px-1.5 text-xs text-muted-foreground tabular-nums";

function videoStatusBadgeClass(status: VideoApprovalStatus): string {
  switch (status) {
    case "pending_approval":
      return "border-warning/40 bg-warning-bg text-warning-fg";
    case "approved":
    case "scheduled":
      return "border-info/40 bg-info-bg text-info-fg";
    case "publishing":
      return "border-info/40 bg-info-bg text-info-fg";
    case "published":
      return "border-success/40 bg-success-bg text-success-fg";
    case "rejected":
      return "bg-muted text-muted-foreground border-border";
    case "failed":
      return "bg-destructive/12 text-destructive border-destructive/25";
  }
}

function jobStatusBadgeClass(status: SocialPublishJobRecord["status"]): string {
  switch (status) {
    case "published":
      return "border-success/40 bg-success-bg text-success-fg";
    case "failed":
      return "bg-destructive/12 text-destructive border-destructive/25";
    case "submitting":
    case "submitted":
      return "border-info/40 bg-info-bg text-info-fg";
    case "queued":
      return "border-info/40 bg-info-bg text-info-fg";
  }
}

function togglePlacementInList(
  list: VideoTargetAccount[],
  candidate: VideoTargetAccount,
): VideoTargetAccount[] {
  const targetKey = chaveUnicaDestinoVideo(candidate);
  const exists = list.some((t) => chaveUnicaDestinoVideo(t) === targetKey);
  if (exists) {
    return list.filter((t) => chaveUnicaDestinoVideo(t) !== targetKey);
  }
  return [...list, candidate];
}

interface AccountSelectorGridProps {
  accounts: SocialAccountOption[];
  selected: VideoTargetAccount[];
  onChangeSelected: (next: VideoTargetAccount[]) => void;
  copy: CopyDict;
  emEspanhol: boolean;
  compact?: boolean;
}

function AccountSelectorGrid({
  accounts,
  selected,
  onChangeSelected,
  copy,
  emEspanhol,
  compact = false,
}: AccountSelectorGridProps) {
  const safeAccounts = normalizeSocialAccounts(accounts);
  const allOptions = useMemo(
    () => expandAllAccountsToDefaultTargets(safeAccounts),
    [safeAccounts],
  );
  const hasFacebookConnected = useMemo(
    () => safeAccounts.some((acc) => acc.platform.toLowerCase() === "facebook"),
    [safeAccounts],
  );
  const hasTiktokConnected = useMemo(
    () => safeAccounts.some((acc) => acc.platform.toLowerCase() === "tiktok"),
    [safeAccounts],
  );

  if (safeAccounts.length === 0 || allOptions.length === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed bg-muted/20 p-3 text-xs text-muted-foreground">
        <span>{copy.noSocialConnected}</span>
        <Button asChild size="sm" variant="outline">
          <Link href="/app/connections?aba=sociais">
            <Link2 className="size-3.5" />
            {copy.connectSocial}
          </Link>
        </Button>
      </div>
    );
  }

  const selectedKeys = new Set(selected.map((item) => chaveUnicaDestinoVideo(item)));
  const activeCount = allOptions.filter((opt) =>
    selectedKeys.has(chaveUnicaDestinoVideo(opt)),
  ).length;
  const allChecked = activeCount === allOptions.length && allOptions.length > 0;

  function handleToggleAll() {
    if (allChecked) {
      onChangeSelected([]);
    } else {
      onChangeSelected([...allOptions]);
    }
  }

  function placementSubtitle(item: VideoTargetAccount): string {
    const tipo = resolverPlacementDoAlvo(item);
    if (tipo === "story") return copy.placementDescStory24h;
    if (item.platform === "tiktok") return copy.placementDescTiktokVideo;
    return copy.placementDescReelFixed;
  }

  return (
    <div className="space-y-2.5">
      <button
        type="button"
        aria-pressed={allChecked}
        onClick={handleToggleAll}
        className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color] duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
          allChecked
            ? "border-success/45 bg-success-bg text-foreground"
            : "border-border bg-surface-elevated/45 hover:border-border-strong"
        }`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-foreground tabular-nums">
              {copy.selectAllFormatsLabel} ({activeCount}/{allOptions.length})
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{copy.selectAllFormatsHint}</p>
        </div>
        <span
          className={`flex size-5 shrink-0 items-center justify-center rounded-sm border transition-colors ${
            allChecked
              ? "border-success bg-success text-white"
              : activeCount > 0
                ? "border-primary bg-primary/20 text-primary"
                : "border-border-strong bg-surface"
          }`}
          aria-hidden="true"
        >
          {allChecked ? <CheckCheck className="size-3.5" aria-hidden="true" /> : activeCount > 0 ? <Check className="size-3" aria-hidden="true" /> : null}
        </span>
      </button>

      <div className={`grid gap-2 ${compact ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 sm:grid-cols-2"}`}>
        {allOptions.map((option) => {
          const optKey = chaveUnicaDestinoVideo(option);
          const checked = selectedKeys.has(optKey);
          const placement = resolverPlacementDoAlvo(option);
          return (
            <button
              key={optKey}
              type="button"
              aria-pressed={checked}
              onClick={() => onChangeSelected(togglePlacementInList(selected, option))}
              className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color,transform] duration-150 ease-out active:scale-[0.99] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                checked
                  ? "border-primary bg-accent-soft/35 text-foreground shadow-xs"
                  : "border-border bg-surface opacity-80 hover:border-border-strong hover:bg-surface-elevated/50 hover:opacity-100"
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <Badge
                    variant="outline"
                    className={`px-1.5 py-0 text-[11px] ${platformBadgeClass(option.platform, placement)}`}
                  >
                    {placementBadgeLabel(option.platform, placement, emEspanhol)}
                  </Badge>
                </div>
                <p className="mt-1 truncate text-xs font-medium text-foreground">
                  {option.label || option.accountId}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {placementSubtitle(option)}
                </p>
              </div>
              <span
                className={`flex size-5 shrink-0 items-center justify-center rounded-sm border transition-colors ${
                  checked
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border-strong bg-surface"
                }`}
                aria-hidden="true"
              >
                {checked ? <Check className="size-3.5" aria-hidden="true" /> : null}
              </span>
            </button>
          );
        })}
      </div>

      {hasTiktokConnected ? (
        <p className="text-xs leading-snug text-muted-foreground">
          {copy.tiktokStoryApiNote}
        </p>
      ) : null}

      {!hasFacebookConnected ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-surface-elevated/35 px-3 py-2 text-xs text-muted-foreground">
          <span>{copy.connectFacebookHint}</span>
          <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-xs">
            <Link href="/app/connections?aba=sociais">
              <Link2 className="size-3.5" aria-hidden="true" />
              {copy.connectSocial}
            </Link>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

interface ReviewStationProps {
  orgId: string;
  video: SocialVideoQueueRecord;
  source: SocialDriveSourcePublic | null;
  socialAccounts: SocialAccountOption[];
  trackingLinks: TrackingLinkSummary[];
  characterColor?: string;
  copy: CopyDict;
  emEspanhol: boolean;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onAfterDecision: (videoId: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}

function ReviewStation({
  orgId,
  video,
  source,
  socialAccounts,
  trackingLinks,
  characterColor,
  copy,
  emEspanhol,
  canPrev,
  canNext,
  onPrev,
  onNext,
  onAfterDecision,
  onRefresh,
}: ReviewStationProps) {
  const tagIdioma = useTagDeIdioma();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [title, setTitle] = useState(video.title);
  const [captionInstagram, setCaptionInstagram] = useState(video.caption_instagram);
  const [captionTiktok, setCaptionTiktok] = useState(video.caption_tiktok);
  const [coverTimestampMs, setCoverTimestampMs] = useState<number>(
    typeof video.cover_timestamp_ms === "number"
      ? video.cover_timestamp_ms
      : (source?.defaultCoverTimestampMs ?? DEFAULT_COVER_TIMESTAMP_MS),
  );
  const [trackingLinkId, setTrackingLinkId] = useState<string>(video.tracking_link_id ?? "");
  const [targetAccounts, setTargetAccounts] = useState<VideoTargetAccount[]>(() =>
    resolveInitialTargets(video, source, socialAccounts),
  );
  const [showFramingGuide, setShowFramingGuide] = useState(false);
  const [tiktokOptions, setTiktokOptions] = useState<VideoTikTokOptions>(() =>
    mergeTikTokOptions(video.tiktok_options, source?.defaultTiktokOptions),
  );
  const [captionTab, setCaptionTab] = useState<"instagram" | "tiktok">("instagram");
  const [savingDraft, setSavingDraft] = useState(false);
  const [submittingAction, setSubmittingAction] = useState<
    null | "auto_grid" | "immediate" | "manual_schedule" | "reject" | "review_drive"
  >(null);
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReason, setRejectReason] = useState(video.rejected_reason ?? "");
  const [showManualSchedule, setShowManualSchedule] = useState(false);
  const fuso = fusoDaGrade(source?.timezone);
  const [manualDatetime, setManualDatetime] = useState(() => defaultManualDatetime(fuso));
  const [useDriveEmbed, setUseDriveEmbed] = useState(() => source?.status !== "connected");

  const hasTiktokTarget = useMemo(
    () => targetAccounts.some((target) => target.platform === "tiktok"),
    [targetAccounts],
  );

  const bloqueio = bloqueioDaEdicao(video, video.jobs ?? []);
  const operando = savingDraft || submittingAction !== null;
  const busy = operando || bloqueio !== null;
  const precisaConferir = requerConferenciaDoDrive(video);
  const preservarParcial = video.last_error === PRESERVAR_PARCIAL || (bloqueio === "parcial" && precisaConferir);
  const reverResponsavel = video.last_error === REVER_RESPONSAVEL;
  const reverConta = video.last_error === REVER_CONTA;
  const podeRetomar = bloqueio === "parcial" && video.status === "failed" && !precisaConferir;
  const aviso = bloqueio === "publicado" ? copy.videoSent :
    podeRetomar ? copy.videoPartial : copy.videoLocked;

  function selectCoverPreset(ms: number) {
    const safeMs = Math.max(0, Math.min(60_000, Math.round(ms)));
    setCoverTimestampMs(safeMs);
    if (videoRef.current && Number.isFinite(videoRef.current.duration || 0)) {
      try {
        videoRef.current.currentTime = safeMs / 1000;
      } catch {
        // player ainda carregando metadados
      }
    }
  }

  function handleCaptureCurrentFrame() {
    const currentSec = videoRef.current?.currentTime;
    if (typeof currentSec === "number" && Number.isFinite(currentSec) && currentSec >= 0) {
      setCoverTimestampMs(Math.min(60_000, Math.round(currentSec * 1000)));
    }
  }

  async function handleCopyTrackingUrl() {
    if (!trackingLinkId) return;
    const origin = window.location.origin;
    const url = `${origin}/api/v1/rastreio/${encodeURIComponent(trackingLinkId)}?utm_content=${encodeURIComponent(video.id)}`;
    try {
      if (!(await copyToClipboard(url))) throw new Error("copy_failed");
      toast.success(copy.toastTrackingCopied);
    } catch {
      toast.info(url);
    }
  }

  async function handleSaveDraft() {
    setSavingDraft(true);
    try {
      const salvo = await apiRequest<{ item?: SocialVideoQueueRecord }>(orgId, `/api/v1/videos/${video.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedUpdatedAt: video.updated_at,
          title: title.trim() || video.title,
          captionInstagram,
          captionTiktok,
          targetAccounts,
          tiktokOptions,
          coverTimestampMs,
          trackingLinkId: trackingLinkId || null,
        }),
      });
      if (salvo.item?.id !== video.id || salvo.item.organization_id !== orgId) throw new ConflitoNaEdicao();
      toast.success(copy.toastDraftSaved);
      await onRefresh();
    } catch (error) {
      toast.error(error instanceof ConflitoNaEdicao ? copy.videoChanged : error instanceof Error ? error.message : copy.errSaveDraft);
    } finally {
      setSavingDraft(false);
    }
  }

  async function conferirArquivo() {
    if (busy || !precisaConferir || preservarParcial) return;
    setSubmittingAction("review_drive");
    try {
      const recibo = await apiRequest<{
        reviewed: boolean; id: string; organizationId: string; status: string; updatedAt: string;
      }>(orgId, "/api/v1/videos/" + video.id + "/approve", {
        method: "POST",
        body: JSON.stringify({ mode: "review_drive", expectedUpdatedAt: video.updated_at }),
      });
      if (recibo?.reviewed !== true || recibo.id !== video.id || recibo.organizationId !== orgId ||
          recibo.status !== "pending_approval" || !recibo.updatedAt || recibo.updatedAt === video.updated_at) {
        throw new ConflitoNaEdicao();
      }
      await onRefresh();
      toast.success(copy.checkDriveSuccess);
    } catch (erro) {
      toast.error(erro instanceof ConflitoNaEdicao && erro.message === PRESERVAR_PARCIAL
        ? copy.checkDrivePartial : copy.checkDriveError);
    } finally {
      setSubmittingAction(null);
    }
  }

  async function handleApprove(mode: "auto_grid" | "immediate" | "manual_schedule") {
    if (operando || precisaConferir || (bloqueio !== null && !(podeRetomar && mode === "immediate"))) return;
    if (targetAccounts.length === 0) {
      toast.error(copy.noTargetsWarning);
      return;
    }

    let scheduledIso: string | undefined;
    if (mode === "manual_schedule") {
      const parsed = agendamentoManualUtc(manualDatetime, fuso);
      if (!parsed) {
        toast.error(copy.errInvalidDatetime);
        return;
      }
      scheduledIso = parsed;
    }

    setSubmittingAction(mode);
    try {
      const approveResp = await apiRequest<{
        publishResult?: { ok: boolean; status: string; videoId: string; error?: string };
        item?: SocialVideoQueueRecord;
        scheduledFor?: string;
      }>(orgId, `/api/v1/videos/${video.id}/approve`, {
        method: "POST",
        body: JSON.stringify({
          mode,
          expectedUpdatedAt: video.updated_at,
          ...(title.trim() && title.trim() !== video.title ? { title: title.trim() } : {}),
          ...(scheduledIso ? { scheduledFor: scheduledIso } : {}),
          captionInstagram,
          captionTiktok,
          targetAccounts,
          tiktokOptions,
          coverTimestampMs,
          trackingLinkId: trackingLinkId || null,
        }),
      });

      if (mode === "immediate") {
        const result = approveResp?.publishResult;
        if (!result?.ok || result.videoId !== video.id ||
            (result.status !== "published" && result.status !== "publishing")) {
          const aviso = result?.videoId === video.id ? result.error : undefined;
          toast.error(aviso === REVER_RESPONSAVEL ? copy.reviewOwner : aviso === REVER_CONTA ? copy.reviewAccount : aviso || copy.unconfirmed);
          await onRefresh();
          return;
        }
        toast.success(copy.toastApprovedImmediate);
      } else {
        const horario = scheduledIso ?? approveResp?.scheduledFor;
        if (!horario || !confereAprovacao(approveResp?.item, orgId, video.id, mode, horario)) {
          toast.error(copy.unconfirmed);
          await onRefresh();
          return;
        }
        toast.success(mode === "auto_grid" ? copy.toastApprovedGrid : copy.toastApprovedManual);
      }

      setShowManualSchedule(false);
      await onAfterDecision(video.id);
    } catch (error) {
      toast.error(error instanceof ConflitoNaEdicao ? copy.videoChanged : error instanceof Error ? error.message : copy.errApprove);
      await onRefresh();
    } finally {
      setSubmittingAction(null);
    }
  }

  async function handleReject() {
    setSubmittingAction("reject");
    try {
      const resposta = await apiRequest<{ item?: SocialVideoQueueRecord }>(orgId, `/api/v1/videos/${video.id}/reject`, {
        method: "POST",
        body: JSON.stringify({ reason: rejectReason.trim(), expectedUpdatedAt: video.updated_at }),
      });
      if (resposta.item?.id !== video.id || resposta.item.organization_id !== orgId ||
          resposta.item.status !== "rejected") throw new ConflitoNaEdicao();
      toast.success(copy.toastRejected);
      setShowRejectBox(false);
      await onAfterDecision(video.id);
    } catch (error) {
      toast.error(error instanceof ConflitoNaEdicao ? copy.videoChanged : error instanceof Error ? error.message : copy.errReject);
    } finally {
      setSubmittingAction(null);
    }
  }

  const jobs = video.jobs ?? [];
  const showJobsPanel =
    jobs.length > 0 ||
    video.status === "published" ||
    video.status === "publishing" ||
    video.status === "failed";

  return (
    <Card className="@container/revisao flex flex-col gap-4 rounded-xl border border-border bg-surface p-4 shadow-xs sm:px-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/80 pb-3.5">
        <div className="min-w-0 flex-[1_1_14rem] space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className={characterBadgeClass(video.character_name)}>
              <span
                aria-hidden="true"
                className={`mr-1.5 inline-block size-2 rounded-full ${characterColor ? "" : characterDotClass(video.character_name)}`}
                style={characterColor ? { backgroundColor: characterColor } : undefined}
              />
              {video.character_name}
            </Badge>
            <Badge variant="outline" className={videoStatusBadgeClass(video.status)}>
              {copy.statusLabels[video.status]}
            </Badge>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatBytesMb(video.size_bytes)}
            </span>
            <span className="min-w-0 truncate text-xs text-muted-foreground" title={video.drive_file_name}>
              {video.drive_file_name}
            </span>
            {video.scheduled_for ? (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                <CalendarClock className="size-3.5" aria-hidden="true" />
                {copy.scheduledForLabel} {formatDateTime(video.scheduled_for, tagIdioma, fuso)}
              </span>
            ) : null}
            {video.published_at ? (
              <span className="inline-flex items-center gap-1 text-xs text-success-fg tabular-nums">
                <CheckCircle2 className="size-3.5" aria-hidden="true" />
                {copy.publishedAtLabel} {formatDateTime(video.published_at, tagIdioma, fuso)}
              </span>
            ) : null}
          </div>
          <h2 className="wrap-anywhere text-lg font-semibold leading-snug tracking-tight text-foreground">{video.title}</h2>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {video.drive_web_view_link ? (
            <Button asChild size="sm" variant="outline">
              <a href={video.drive_web_view_link} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="size-3.5" aria-hidden="true" />
                {copy.openInDrive}
              </a>
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon"
            variant="outline"
            disabled={!canPrev}
            onClick={onPrev}
            aria-label={copy.prevVideo}
            title={copy.prevVideo}
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="outline"
            disabled={!canNext}
            onClick={onNext}
            aria-label={copy.nextVideo}
            title={copy.nextVideo}
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 @min-[36rem]/revisao:grid-cols-[252px_minmax(0,1fr)] @min-[52rem]/revisao:grid-cols-[300px_minmax(0,1fr)]">
        <div className="flex flex-col items-center gap-3">
          <div className="relative aspect-[9/16] w-full max-w-[300px] overflow-hidden rounded-2xl border border-border-strong bg-neutral-950 shadow-md">
            {useDriveEmbed && deriveDrivePreviewUrl(video.drive_web_view_link) ? (
              <iframe
                key={`embed-${video.id}`}
                src={deriveDrivePreviewUrl(video.drive_web_view_link)!}
                title={video.title}
                allow="autoplay; encrypted-media; fullscreen"
                allowFullScreen
                className="h-full w-full border-0"
              />
            ) : (
              <video
                ref={videoRef}
                key={video.id}
                src={`/api/v1/videos/${video.id}/stream`}
                controls
                playsInline
                preload="metadata"
                onError={() => {
                  if (deriveDrivePreviewUrl(video.drive_web_view_link)) {
                    setUseDriveEmbed(true);
                  }
                }}
                className="h-full w-full object-contain"
              />
            )}
            {showFramingGuide ? (
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between">
                <div className="h-[12%] w-full border-b border-dashed border-amber-400/85 bg-amber-950/55 px-2.5 pt-1.5 text-[11px] font-semibold text-amber-100">
                  {copy.framingStoryTopLabel}
                </div>
                <div className="mx-[8%] my-auto flex h-[64%] items-start justify-end rounded-lg border border-dashed border-emerald-400/85 p-1.5">
                  <span className="rounded-sm bg-emerald-950/85 px-2 py-0.5 text-[11px] font-semibold text-emerald-200">
                    {copy.framingGridCenterLabel}
                  </span>
                </div>
                <div className="flex h-[20%] w-full items-end border-t border-dashed border-sky-400/85 bg-sky-950/55 px-2.5 pb-2 text-[11px] font-semibold text-sky-100">
                  {copy.framingBottomUiLabel}
                </div>
              </div>
            ) : null}
          </div>
          <div className="flex w-full max-w-[300px] items-center justify-between text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Volume2 className="size-3.5 text-success-fg" aria-hidden="true" />
              {copy.audioEnabledHint}
            </span>
            <span className="tabular-nums">{formatBytesMb(video.size_bytes)}</span>
          </div>
          <div className="flex w-full max-w-[300px] flex-col items-center gap-2">
            <div className="flex w-full items-center justify-center gap-1.5 rounded-md bg-success-bg px-2.5 py-1 text-xs font-medium text-success-fg">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{copy.framingVerifiedBadge}</span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={showFramingGuide}
              className="h-7 w-full text-xs"
              onClick={() => setShowFramingGuide((prev) => !prev)}
            >
              {showFramingGuide ? copy.framingGuideToggleHide : copy.framingGuideToggleShow}
            </Button>

            <div className="w-full space-y-2 rounded-lg bg-surface-elevated/60 p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">{copy.coverSectionLabel}</span>
                <span className="font-medium text-muted-foreground tabular-nums">
                  {copy.coverCurrentBadge((coverTimestampMs / 1000).toFixed(1))}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { ms: 1800, label: copy.coverPresetHook },
                  { ms: 4500, label: copy.coverPresetAct2 },
                  { ms: 9000, label: copy.coverPresetAct3 },
                ].map((preset) => {
                  const active = Math.abs(coverTimestampMs - preset.ms) < 120;
                  return (
                    <button
                      key={preset.ms}
                      type="button"
                      aria-pressed={active}
                      disabled={busy}
                      onClick={() => selectCoverPreset(preset.ms)}
                      className={`rounded-md border px-1.5 py-1.5 text-[11px] font-medium transition-[border-color,background-color,color] duration-150 ease-out focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                        active
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-surface text-muted-foreground hover:border-border-strong hover:text-foreground"
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              {!useDriveEmbed ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 w-full text-xs"
                  disabled={busy}
                  onClick={handleCaptureCurrentFrame}
                >
                  <Sparkles className="size-3.5" aria-hidden="true" />
                  {copy.coverUseCurrentFrame}
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          {bloqueio && <p role="status" className="rounded-md border border-border bg-surface-elevated px-3 py-2 text-sm">{aviso}</p>}
          {precisaConferir && !bloqueio && !preservarParcial && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-elevated p-3">
              <p className="min-w-[12rem] flex-1 text-sm">{copy.checkDriveNote}</p>
              <Button type="button" disabled={operando} onClick={() => void conferirArquivo()}>
                {copy.checkDrive}
              </Button>
            </div>
          )}
          {preservarParcial && <p role="status" className="text-sm">{copy.checkDrivePartial}</p>}
          {!precisaConferir && video.last_error === REVISAR_ARQUIVO &&
            <p role="status" className="text-sm">{copy.checkDriveSuccess}</p>}
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
          <div className="space-y-1.5">
            <Label className="font-semibold" htmlFor={`video-title-${video.id}`}>{copy.videoTitleLabel}</Label>
            <Input
              id={`video-title-${video.id}`}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={200}
              disabled={busy}
            />
          </div>

          <div className="space-y-2 border-t border-border/70 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label className="font-semibold">{copy.captionsTitle}</Label>
              <div className="flex flex-wrap items-center gap-2">
                {captionTab === "instagram" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      setCaptionTiktok(captionInstagram);
                      toast.success(copy.toastCopiedCaption);
                    }}
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                    {copy.copyToTiktok}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      setCaptionInstagram(captionTiktok);
                      toast.success(copy.toastCopiedCaption);
                    }}
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                    {copy.copyToInstagram}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleSaveDraft()}
                >
                  {savingDraft ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Save className="size-3.5" aria-hidden="true" />
                  )}
                  {savingDraft ? copy.savingDraft : copy.saveDraft}
                </Button>
              </div>
            </div>

            <Tabs
              value={captionTab}
              onValueChange={(value) => {
                if (value === "instagram" || value === "tiktok") setCaptionTab(value);
              }}
            >
              <TabsList className="h-auto w-full justify-start gap-3 rounded-none border-0 border-b border-border bg-transparent p-0">
                <TabsTrigger value="instagram" className={reviewTabStyle}>Instagram Reels</TabsTrigger>
                <TabsTrigger value="tiktok" className={reviewTabStyle}>TikTok</TabsTrigger>
              </TabsList>
              <TabsContent value="instagram" className="mt-2 space-y-1">
                <Textarea
                  id={`caption-ig-${video.id}`}
                  aria-label={`${copy.captionsTitle} — Instagram Reels`}
                  rows={5}
                  maxLength={2200}
                  value={captionInstagram}
                  onChange={(event) => setCaptionInstagram(event.target.value)}
                  placeholder={copy.captionPlaceholderIg}
                  disabled={busy}
                  className="min-h-40 resize-y font-normal leading-relaxed"
                />
                <p className="text-right text-xs text-muted-foreground tabular-nums">
                  {captionInstagram.length} / 2200
                </p>
              </TabsContent>
              <TabsContent value="tiktok" className="mt-2 space-y-1">
                <Textarea
                  id={`caption-tt-${video.id}`}
                  aria-label={`${copy.captionsTitle} — TikTok`}
                  rows={5}
                  maxLength={2200}
                  value={captionTiktok}
                  onChange={(event) => setCaptionTiktok(event.target.value)}
                  placeholder={copy.captionPlaceholderTt}
                  disabled={busy}
                  className="min-h-40 resize-y font-normal leading-relaxed"
                />
                <p className="text-right text-xs text-muted-foreground tabular-nums">
                  {captionTiktok.length} / 2200
                </p>
              </TabsContent>
            </Tabs>
          </div>

          {trackingLinks.length > 0 ? (
            <div className="space-y-2 border-t border-border/70 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-sm font-semibold">{copy.trackingLinkLabel}</Label>
                {trackingLinkId ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => void handleCopyTrackingUrl()}
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                    {copy.copyTrackingLink}
                  </Button>
                ) : null}
              </div>
              <Select
                value={trackingLinkId || "__auto__"}
                onValueChange={(v) => setTrackingLinkId(v === "__auto__" ? "" : v)}
              >
                <SelectTrigger className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__auto__">{copy.trackingLinkNone}</SelectItem>
                  {trackingLinks.map((lk) => (
                    <SelectItem key={lk.id} value={lk.id}>
                      {lk.name} ({lk.whatsapp_e164})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}

          <div className="space-y-2 border-t border-border/70 pt-4">
            <Label className="font-semibold">{copy.targetsTitle}</Label>
            <AccountSelectorGrid
              accounts={socialAccounts}
              selected={targetAccounts}
              onChangeSelected={setTargetAccounts}
              copy={copy}
              emEspanhol={emEspanhol}
              compact
            />
          </div>

          {hasTiktokTarget ? (
            <div className="space-y-3 border-t border-border/70 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  {copy.tiktokOptionsTitle}
                </span>
                <div className="w-full sm:w-52">
                  <Select
                    value={tiktokOptions.privacyLevel}
                    onValueChange={(value) =>
                      setTiktokOptions((prev) => ({
                        ...prev,
                        privacyLevel: value as VideoTikTokOptions["privacyLevel"],
                      }))
                    }
                  >
                    <SelectTrigger className="h-8 text-xs" aria-label={copy.privacyLabel}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="PUBLIC_TO_EVERYONE">{copy.privacyPublic}</SelectItem>
                      <SelectItem value="MUTUAL_FOLLOW_FRIENDS">{copy.privacyMutual}</SelectItem>
                      <SelectItem value="FOLLOWER_OF_CREATOR">{copy.privacyFollower}</SelectItem>
                      <SelectItem value="SELF_ONLY">{copy.privacySelf}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <label
                  htmlFor={`tt-allow-comments-${video.id}`}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-md bg-surface-elevated/60 px-2.5 py-2 text-xs"
                >
                  <span>{copy.allowComments}</span>
                  <Switch
                    id={`tt-allow-comments-${video.id}`}
                    aria-label={copy.allowComments}
                    checked={tiktokOptions.allowComment}
                    onCheckedChange={(checked) =>
                      setTiktokOptions((prev) => ({ ...prev, allowComment: checked }))
                    }
                  />
                </label>
                <label
                  htmlFor={`tt-allow-duet-${video.id}`}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-md bg-surface-elevated/60 px-2.5 py-2 text-xs"
                >
                  <span>{copy.allowDuet}</span>
                  <Switch
                    id={`tt-allow-duet-${video.id}`}
                    aria-label={copy.allowDuet}
                    checked={tiktokOptions.allowDuet}
                    onCheckedChange={(checked) =>
                      setTiktokOptions((prev) => ({ ...prev, allowDuet: checked }))
                    }
                  />
                </label>
                <label
                  htmlFor={`tt-allow-stitch-${video.id}`}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-md bg-surface-elevated/60 px-2.5 py-2 text-xs"
                >
                  <span>{copy.allowStitch}</span>
                  <Switch
                    id={`tt-allow-stitch-${video.id}`}
                    aria-label={copy.allowStitch}
                    checked={tiktokOptions.allowStitch}
                    onCheckedChange={(checked) =>
                      setTiktokOptions((prev) => ({ ...prev, allowStitch: checked }))
                    }
                  />
                </label>
                <label
                  htmlFor={`tt-ai-generated-${video.id}`}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-md bg-surface-elevated/60 px-2.5 py-2 text-xs"
                >
                  <span>{copy.aiGenerated}</span>
                  <Switch
                    id={`tt-ai-generated-${video.id}`}
                    aria-label={copy.aiGenerated}
                    checked={tiktokOptions.videoMadeWithAi}
                    onCheckedChange={(checked) =>
                      setTiktokOptions((prev) => ({ ...prev, videoMadeWithAi: checked }))
                    }
                  />
                </label>
              </div>
            </div>
          ) : null}
          </fieldset>

          <div className="space-y-3 rounded-lg bg-surface-elevated/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-semibold text-foreground">
                {copy.decisionTitle}
              </span>
              {source ? (
                <span
                  className="text-xs text-muted-foreground tabular-nums"
                  title={source.timezone}
                >
                  {source.dailyLimit}
                  {copy.perDaySuffix} · {formatTimezoneDisplayLabel(source.timezone)}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                disabled={busy || precisaConferir}
                onClick={() => void handleApprove("auto_grid")}
              >
                {submittingAction === "auto_grid" ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CalendarClock className="size-4" aria-hidden="true" />
                )}
                {submittingAction === "auto_grid" ? copy.approving : copy.approveGrid}
              </Button>

              <Button
                type="button"
                variant="secondary"
                disabled={busy || precisaConferir}
                onClick={() => void handleApprove("immediate")}
                className="font-medium"
              >
                {submittingAction === "immediate" ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="size-4" aria-hidden="true" />
                )}
                {submittingAction === "immediate" ? copy.approving : copy.publishNow}
              </Button>

              <Button
                type="button"
                variant="outline"
                disabled={busy || precisaConferir}
                aria-expanded={showManualSchedule}
                onClick={() => {
                  setShowManualSchedule((prev) => !prev);
                  setShowRejectBox(false);
                }}
              >
                <Clock className="size-4" aria-hidden="true" />
                {copy.scheduleManual}
              </Button>

              <Button
                type="button"
                variant="outline"
                disabled={busy}
                aria-expanded={showRejectBox}
                onClick={() => {
                  setShowRejectBox((prev) => !prev);
                  setShowManualSchedule(false);
                }}
                className="border-error/40 text-error-fg hover:border-error hover:bg-error-bg hover:text-error-fg"
              >
                <XCircle className="size-4" aria-hidden="true" />
                {copy.reject}
              </Button>
            </div>

            {showManualSchedule ? (
              <div className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-surface p-3">
                <div className="min-w-[200px] flex-1 space-y-1">
                  <Label htmlFor={`manual-date-${video.id}`} className="text-xs">
                    {copy.scheduleManual} · {formatTimezoneDisplayLabel(fuso)}
                  </Label>
                  <Input
                    id={`manual-date-${video.id}`}
                    type="datetime-local"
                    value={manualDatetime}
                    onChange={(event) => setManualDatetime(event.target.value)}
                    disabled={busy}
                    className="tabular-nums"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || precisaConferir}
                  onClick={() => void handleApprove("manual_schedule")}
                >
                  {submittingAction === "manual_schedule" ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Check className="size-3.5" aria-hidden="true" />
                  )}
                  {copy.confirmManualSchedule}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setShowManualSchedule(false)}
                >
                  {copy.cancel}
                </Button>
              </div>
            ) : null}

            {showRejectBox ? (
              <div className="space-y-2 rounded-lg border border-error/35 bg-surface p-3">
                <Label htmlFor={`reject-reason-${video.id}`} className="text-xs text-error-fg">
                  {copy.rejectReasonLabel}
                </Label>
                <Textarea
                  id={`reject-reason-${video.id}`}
                  rows={2}
                  maxLength={500}
                  value={rejectReason}
                  onChange={(event) => setRejectReason(event.target.value)}
                  placeholder={copy.rejectReasonPlaceholder}
                  disabled={busy}
                />
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setShowRejectBox(false)}
                  >
                    {copy.cancel}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => void handleReject()}
                  >
                    {submittingAction === "reject" ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <XCircle className="size-3.5" aria-hidden="true" />
                    )}
                    {copy.confirmReject}
                  </Button>
                </div>
              </div>
            ) : null}

            {video.rejected_reason ? (
              <p className="rounded-md bg-surface px-3 py-2 text-xs text-muted-foreground">
                <strong className="font-medium text-foreground">{copy.rejectedReasonPrefix}</strong>{" "}
                {video.rejected_reason}
              </p>
            ) : null}

            {video.last_error && video.last_error !== REVISAR_ARQUIVO && video.last_error !== PRESERVAR_PARCIAL ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-error/35 bg-error-bg px-3 py-2 text-xs text-error-fg"
              >
                <span className="min-w-0 flex-1">
                  <strong className="font-semibold">{copy.lastErrorPrefix}</strong>{" "}
                  {bloqueio === "conferir" && (reverResponsavel || reverConta || video.last_error === CONFERIR_ENVIO)
                    ? copy.videoLocked : reverResponsavel ? copy.reviewOwner : reverConta ? copy.reviewAccount : video.last_error}
                </span>
              </div>
            ) : null}
          </div>

          {showJobsPanel ? (
            <div className="space-y-3 border-t border-border/70 pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  {copy.jobsSectionTitle}
                </h3>
                {video.status === "failed" && !precisaConferir && (bloqueio === null || podeRetomar) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={operando}
                    onClick={() => void handleApprove("immediate")}
                  >
                    <RotateCcw className="size-3.5" aria-hidden="true" />
                    {reverResponsavel || reverConta ? copy.resumePending : copy.retryPublish}
                  </Button>
                ) : null}
              </div>

              {jobs.length > 0 ? (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {jobs.map((job) => (
                    <div
                      key={job.id}
                      className="flex flex-col justify-between gap-2 rounded-lg bg-surface-elevated/55 p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <Badge
                            variant="outline"
                            className={`text-[11px] ${platformBadgeClass(job.platform, job.content_type)}`}
                          >
                            {placementBadgeLabel(job.platform, job.content_type, emEspanhol)}
                          </Badge>
                          <p className="mt-1 truncate text-xs font-medium text-foreground">
                            {job.account_label || job.account_id}
                          </p>
                        </div>
                        <Badge variant="outline" className={jobStatusBadgeClass(job.status)}>
                          {copy.jobStatusLabels[job.status]}
                        </Badge>
                      </div>

                      {job.error_message ? (
                        <p className="text-xs text-error-fg">
                          {job.error_message === REVER_CONTA ? copy.accountRefused :
                            job.error_message === CONFERIR_ENVIO ? copy.videoLocked : job.error_message}
                        </p>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-muted-foreground tabular-nums">
                        <span>
                          {job.published_at
                            ? formatDateTime(job.published_at, tagIdioma, fuso)
                            : job.submitted_at
                              ? formatDateTime(job.submitted_at, tagIdioma, fuso)
                              : "—"}
                        </span>
                        {job.permalink ? (
                          <Button asChild size="sm" variant="link" className="h-auto p-0 text-xs">
                            <a href={job.permalink} target="_blank" rel="noopener noreferrer">
                              {copy.openPermalink}
                              <ExternalLink className="ml-1 size-3" aria-hidden="true" />
                            </a>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

interface DriveConfigDialogBodyProps {
  orgId: string;
  config: VideoConfigPayload;
  detectedCharacters: string[];
  characterColorMap?: Map<string, string>;
  copy: CopyDict;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

function DriveConfigDialogBody({
  orgId,
  config,
  detectedCharacters,
  characterColorMap,
  copy,
  onClose,
  onSaved,
}: DriveConfigDialogBodyProps) {
  const source = config.source;
  const [rootFolderInput, setRootFolderInput] = useState(source?.rootFolderId ?? "");
  const [dailyLimit, setDailyLimit] = useState(source?.dailyLimit ?? 4);
  const [publishSlots, setPublishSlots] = useState<string[]>(() =>
    resizePublishSlots(
      source?.publishSlots && source.publishSlots.length > 0
        ? source.publishSlots
        : [...DEFAULT_PUBLISH_SLOTS],
      source?.dailyLimit ?? 4,
    ),
  );
  const [timezone, setTimezone] = useState(source?.timezone || "America/Sao_Paulo");
  const [interleaveCharacters, setInterleaveCharacters] = useState(
    source?.interleaveCharacters ?? true,
  );
  const [defaultTargets, setDefaultTargets] = useState<VideoTargetAccount[]>(() =>
    source?.defaultTargets && source.defaultTargets.length > 0
      ? filterTargetsToConnectedAccounts(source.defaultTargets, config.socialAccounts)
      : expandAllAccountsToDefaultTargets(config.socialAccounts),
  );
  const [characterTargets, setCharacterTargets] = useState<Record<string, VideoTargetAccount[]>>(
    () => sanitizeCharacterTargetsForConnectedAccounts(source?.characterTargets, config.socialAccounts),
  );
  const [defaultTiktokOptions, setDefaultTiktokOptions] = useState<VideoTikTokOptions>(() =>
    mergeTikTokOptions(source?.defaultTiktokOptions, DEFAULT_TIKTOK_OPTIONS),
  );
  const [userWhatsappE164, setUserWhatsappE164] = useState(config.userWhatsappE164 ?? "");
  const [lowQueueAlertThreshold, setLowQueueAlertThreshold] = useState(
    source?.lowQueueAlertThreshold ?? 4,
  );
  const [defaultCoverTimestampMs, setDefaultCoverTimestampMs] = useState(
    source?.defaultCoverTimestampMs ?? DEFAULT_COVER_TIMESTAMP_MS,
  );
  const [autoAppendTrackingLink, setAutoAppendTrackingLink] = useState(
    source?.autoAppendTrackingLink ?? true,
  );
  const [saving, setSaving] = useState(false);

  const allCharacters = useMemo(() => {
    const names = new Set<string>([
      ...detectedCharacters,
      ...Object.keys(characterTargets),
    ]);
    return [...names].sort((a, b) => a.localeCompare(b));
  }, [characterTargets, detectedCharacters]);

  function handleDailyLimitChange(nextLimit: number) {
    setDailyLimit(nextLimit);
    setPublishSlots((prev) => resizePublishSlots(prev, nextLimit));
  }

  function handleSlotChange(index: number, value: string) {
    setPublishSlots((prev) => prev.map((slot, idx) => (idx === index ? value : slot)));
  }

  function toggleCustomCharacterTargets(character: string, enabled: boolean) {
    setCharacterTargets((prev) => {
      const next = { ...prev };
      if (enabled) {
        next[character] = [...defaultTargets];
      } else {
        delete next[character];
      }
      return next;
    });
  }

  function setCharacterAccountTargets(character: string, nextTargets: VideoTargetAccount[]) {
    setCharacterTargets((prev) => ({
      ...prev,
      [character]: nextTargets,
    }));
  }

  async function handleCopyCallbackPath() {
    try {
      if (!(await copyToClipboard(config.callbackPath))) throw new Error("copy_failed");
      toast.success(copy.copiedPath);
    } catch {
      toast.error(config.callbackPath);
    }
  }

  async function handleSave() {
    const normalizedSlots = publishSlots
      .map((slot) => slot.trim())
      .filter((slot) => /^([01]\d|2[0-3]):[0-5]\d$/.test(slot));

    if (normalizedSlots.length === 0) {
      toast.error(copy.errInvalidSlots);
      return;
    }

    const sanitizedDefaultTargets = filterTargetsToConnectedAccounts(
      defaultTargets,
      config.socialAccounts,
    );
    const sanitizedCharacterTargets = sanitizeCharacterTargetsForConnectedAccounts(
      characterTargets,
      config.socialAccounts,
    );

    const payload: UpdateDriveConfigInput = {
      ...(rootFolderInput.trim() ? { rootFolderInput: rootFolderInput.trim() } : {}),
      dailyLimit,
      timezone,
      publishSlots: normalizedSlots.slice(0, dailyLimit),
      interleaveCharacters,
      defaultTargets: sanitizedDefaultTargets,
      characterTargets: sanitizedCharacterTargets,
      defaultTiktokOptions,
      defaultCoverTimestampMs: Math.max(0, Math.min(60_000, Math.round(defaultCoverTimestampMs))),
      autoAppendTrackingLink,
      lowQueueAlertThreshold: Math.max(0, Math.min(50, Math.round(lowQueueAlertThreshold))),
      userWhatsappE164: userWhatsappE164.trim() || null,
    };

    setSaving(true);
    try {
      await apiRequest(orgId, "/api/v1/videos/config", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      toast.success(copy.toastConfigSaved);
      await onSaved();
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy.errSaveConfig);
    } finally {
      setSaving(false);
    }
  }

  const driveConnected = source?.status === "connected";
  const driveStatusLabel =
    source?.status === "connected"
      ? copy.statusConnected
      : source?.status === "token_expired"
        ? copy.statusTokenExpired
        : source?.status === "error"
          ? copy.statusError
          : copy.statusDisconnected;

  return (
    <>
      <div className="max-h-[72vh] space-y-6 overflow-y-auto pr-1">
        <section className="space-y-3 rounded-xl border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <HardDrive className="size-4 text-primary" />
              <h3 className="text-sm font-semibold">{copy.sectionDriveTitle}</h3>
            </div>
            <Badge
              variant="outline"
              className={
                driveConnected
                  ? "border-success/40 bg-success-bg text-success-fg"
                  : "border-warning/40 bg-warning-bg text-warning-fg"
              }
            >
              {driveStatusLabel}
            </Badge>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 p-3">
            <div className="min-w-0 text-xs">
              {source?.accountEmail ? (
                <p className="truncate font-medium text-foreground">{source.accountEmail}</p>
              ) : driveConnected ? (
                <p className="truncate font-medium text-foreground">{copy.statusConnected}</p>
              ) : (
                <p className="text-muted-foreground">{copy.driveDisconnectedTitle}</p>
              )}
              {source?.rootFolderName || source?.rootFolderId ? (
                <p className="mt-0.5 truncate text-muted-foreground">
                  {copy.currentFolderLabel}{" "}
                  <span className="font-medium text-foreground">
                    {source.rootFolderName || source.rootFolderId}
                  </span>
                </p>
              ) : null}
            </div>
            {config.googleOAuthConfigured ? (
              <Button
                type="button"
                size="sm"
                variant={driveConnected ? "outline" : "primary"}
                onClick={() => window.location.assign("/api/v1/videos/drive/connect")}
              >
                <HardDrive className="size-3.5" />
                {driveConnected ? copy.reconnectDrive : copy.connectDrive}
              </Button>
            ) : (
              <Button type="button" size="sm" variant="outline" disabled>
                <HardDrive className="size-3.5" />
                {copy.connectDrive}
              </Button>
            )}
          </div>

          {!config.googleOAuthConfigured && !driveConnected ? (
            <div className="space-y-2 rounded-lg border border-warning/40 bg-warning-bg p-3 text-xs">
              <p className="font-semibold text-warning-fg">
                {copy.oauthMissingTitle}
              </p>
              <p className="text-muted-foreground">{copy.oauthMissingDesc}</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded-sm bg-surface px-2 py-1 font-mono text-[11px]">
                  {config.callbackPath}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleCopyCallbackPath()}
                >
                  <Copy className="size-3.5" />
                  {copy.copyPath}
                </Button>
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="drive-root-folder">{copy.rootFolderLabel}</Label>
            <Input
              id="drive-root-folder"
              value={rootFolderInput}
              onChange={(event) => setRootFolderInput(event.target.value)}
              placeholder={copy.rootFolderPlaceholder}
              disabled={saving}
            />
          </div>
        </section>

        <section className="space-y-4 rounded-xl border p-4">
          <div className="flex items-center gap-2">
            <CalendarClock className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">{copy.sectionGridTitle}</h3>
          </div>

          <div className="space-y-2">
            <Label>{copy.dailyLimitLabel}</Label>
            <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
              {DAILY_LIMIT_CHOICES.map((num) => {
                const active = dailyLimit === num;
                return (
                  <button
                    key={num}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleDailyLimitChange(num)}
                    className={`flex h-9 items-center justify-center rounded-md border text-sm font-semibold tabular-nums transition-[border-color,background-color,color,transform] duration-150 ease-out active:scale-[0.97] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${active
                        ? "border-primary bg-primary text-primary-foreground shadow-xs"
                        : "border-border bg-surface text-foreground hover:border-border-strong hover:bg-surface-elevated"
                      }`}
                  >
                    {num}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <Label>{copy.slotsLabel}</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {publishSlots.map((slot, index) => (
                <div key={index} className="space-y-1">
                  <label
                    htmlFor={`publish-slot-${index}`}
                    className="block text-xs text-muted-foreground tabular-nums"
                  >
                    #{index + 1}
                  </label>
                  <Input
                    id={`publish-slot-${index}`}
                    aria-label={`${copy.slotsLabel} #${index + 1}`}
                    type="time"
                    value={slot}
                    onChange={(event) => handleSlotChange(index, event.target.value)}
                    disabled={saving}
                    className="tabular-nums"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="grid-timezone">{copy.timezoneLabel}</Label>
              <Select value={timezone} onValueChange={setTimezone}>
                <SelectTrigger
                  id="grid-timezone"
                  aria-label={copy.timezoneLabel}
                  className="w-full gap-2 pr-8 [&>span]:min-w-0 [&>span]:truncate"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TIMEZONE_OPTIONS.map((tz) => (
                    <SelectItem key={tz.value} value={tz.value}>
                      {tz.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-start justify-between gap-3 rounded-lg border bg-muted/20 p-3">
              <div className="space-y-0.5">
                <Label htmlFor="grid-interleave" className="text-xs font-medium">
                  {copy.interleaveLabel}
                </Label>
                <p className="text-[11px] leading-snug text-muted-foreground">
                  {copy.interleaveDesc}
                </p>
              </div>
              <Switch
                id="grid-interleave"
                aria-label={copy.interleaveLabel}
                checked={interleaveCharacters}
                onCheckedChange={setInterleaveCharacters}
              />
            </div>
          </div>
        </section>

        <section className="space-y-4 rounded-xl border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Send className="size-4 text-primary" />
              <h3 className="text-sm font-semibold">{copy.sectionTargetsTitle}</h3>
            </div>
            <Button asChild size="sm" variant="ghost">
              <Link href="/app/connections?aba=sociais">
                <Link2 className="size-3.5" />
                {copy.connectSocial}
              </Link>
            </Button>
          </div>

          <div className="space-y-2">
            <div>
              <Label className="text-xs font-semibold">{copy.defaultTargetsLabel}</Label>
              <p className="text-xs text-muted-foreground">{copy.defaultTargetsDesc}</p>
            </div>
            <AccountSelectorGrid
              accounts={config.socialAccounts}
              selected={defaultTargets}
              onChangeSelected={setDefaultTargets}
              copy={copy}
              emEspanhol={false}
            />
          </div>

          <Separator />

          <div className="space-y-3">
            <div>
              <Label className="text-xs font-semibold">{copy.perCharacterTargetsLabel}</Label>
              <p className="text-xs text-muted-foreground">{copy.perCharacterTargetsDesc}</p>
            </div>

            {allCharacters.length === 0 ? (
              <p className="rounded-lg border border-dashed bg-muted/20 p-3 text-xs text-muted-foreground">
                {copy.noCharactersYet}
              </p>
            ) : (
              <div className="space-y-3">
                {allCharacters.map((character) => {
                  const hasCustom = Object.prototype.hasOwnProperty.call(
                    characterTargets,
                    character,
                  );
                  const currentList = characterTargets[character] ?? [];
                  return (
                    <div key={character} className="space-y-2.5 rounded-lg border bg-muted/15 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <Badge variant="outline" className={characterBadgeClass(character)}>
                          <span
                            aria-hidden="true"
                            className={`mr-1.5 inline-block size-2 rounded-full ${characterColorMap?.get(character) ? "" : characterDotClass(character)}`}
                            style={
                              characterColorMap?.get(character)
                                ? { backgroundColor: characterColorMap.get(character) }
                                : undefined
                            }
                          />
                          {character}
                        </Badge>
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                          <span>{hasCustom ? copy.customAccounts : copy.inheritDefault}</span>
                          <Switch
                            aria-label={`${character}: ${hasCustom ? copy.customAccounts : copy.inheritDefault}`}
                            checked={hasCustom}
                            onCheckedChange={(checked) =>
                              toggleCustomCharacterTargets(character, checked)
                            }
                          />
                        </label>
                      </div>

                      {hasCustom ? (
                        <AccountSelectorGrid
                          accounts={config.socialAccounts}
                          selected={currentList}
                          onChangeSelected={(next) => setCharacterAccountTargets(character, next)}
                          copy={copy}
                          emEspanhol={false}
                          compact
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        <section className="space-y-3 rounded-xl border p-4">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">{copy.sectionTiktokTitle}</h3>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="default-tt-privacy">{copy.privacyLabel}</Label>
            <Select
              value={defaultTiktokOptions.privacyLevel}
              onValueChange={(value) =>
                setDefaultTiktokOptions((prev) => ({
                  ...prev,
                  privacyLevel: value as VideoTikTokOptions["privacyLevel"],
                }))
              }
            >
              <SelectTrigger id="default-tt-privacy" aria-label={copy.privacyLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="PUBLIC_TO_EVERYONE">{copy.privacyPublic}</SelectItem>
                <SelectItem value="MUTUAL_FOLLOW_FRIENDS">{copy.privacyMutual}</SelectItem>
                <SelectItem value="FOLLOWER_OF_CREATOR">{copy.privacyFollower}</SelectItem>
                <SelectItem value="SELF_ONLY">{copy.privacySelf}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label
              htmlFor="default-tt-allow-comments"
              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border bg-muted/15 px-3 py-2 text-xs"
            >
              <span>{copy.allowComments}</span>
              <Switch
                id="default-tt-allow-comments"
                aria-label={copy.allowComments}
                checked={defaultTiktokOptions.allowComment}
                onCheckedChange={(checked) =>
                  setDefaultTiktokOptions((prev) => ({ ...prev, allowComment: checked }))
                }
              />
            </label>
            <label
              htmlFor="default-tt-allow-duet"
              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border bg-muted/15 px-3 py-2 text-xs"
            >
              <span>{copy.allowDuet}</span>
              <Switch
                id="default-tt-allow-duet"
                aria-label={copy.allowDuet}
                checked={defaultTiktokOptions.allowDuet}
                onCheckedChange={(checked) =>
                  setDefaultTiktokOptions((prev) => ({ ...prev, allowDuet: checked }))
                }
              />
            </label>
            <label
              htmlFor="default-tt-allow-stitch"
              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border bg-muted/15 px-3 py-2 text-xs"
            >
              <span>{copy.allowStitch}</span>
              <Switch
                id="default-tt-allow-stitch"
                aria-label={copy.allowStitch}
                checked={defaultTiktokOptions.allowStitch}
                onCheckedChange={(checked) =>
                  setDefaultTiktokOptions((prev) => ({ ...prev, allowStitch: checked }))
                }
              />
            </label>
            <label
              htmlFor="default-tt-ai-generated"
              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border bg-muted/15 px-3 py-2 text-xs"
            >
              <span>{copy.aiGenerated}</span>
              <Switch
                id="default-tt-ai-generated"
                aria-label={copy.aiGenerated}
                checked={defaultTiktokOptions.videoMadeWithAi}
                onCheckedChange={(checked) =>
                  setDefaultTiktokOptions((prev) => ({ ...prev, videoMadeWithAi: checked }))
                }
              />
            </label>
          </div>
        </section>

        <section className="space-y-3 rounded-xl border p-4">
          <div className="flex items-center gap-2">
            <Send className="size-4 text-primary" />
            <h3 className="text-sm font-semibold">{copy.sectionWhatsappFastTitle}</h3>
          </div>
          <p className="text-xs text-muted-foreground">{copy.whatsappFastDesc}</p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="user-wa-e164">{copy.whatsappFastInputLabel}</Label>
              <Input
                id="user-wa-e164"
                value={userWhatsappE164}
                onChange={(e) => setUserWhatsappE164(e.target.value)}
                placeholder={copy.whatsappFastPlaceholder}
                disabled={saving}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="low-queue-threshold">{copy.lowQueueThresholdLabel}</Label>
              <Input
                id="low-queue-threshold"
                type="number"
                min={0}
                max={50}
                value={lowQueueAlertThreshold}
                onChange={(e) => setLowQueueAlertThreshold(Number(e.target.value || "0"))}
                disabled={saving}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="default-cover-ms">{copy.defaultCoverMsLabel}</Label>
              <Input
                id="default-cover-ms"
                type="number"
                min={0}
                max={60000}
                step={100}
                value={defaultCoverTimestampMs}
                onChange={(e) => setDefaultCoverTimestampMs(Number(e.target.value || "1800"))}
                disabled={saving}
              />
            </div>
            <label
              htmlFor="auto-append-tracking-link"
              className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border bg-muted/15 px-3 py-2 text-xs"
            >
              <span>{copy.autoAppendTrackingLabel}</span>
              <Switch
                id="auto-append-tracking-link"
                aria-label={copy.autoAppendTrackingLabel}
                checked={autoAppendTrackingLink}
                onCheckedChange={setAutoAppendTrackingLink}
              />
            </label>
          </div>
        </section>
      </div>

      <DialogFooter className="border-t pt-3">
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
          {copy.close}
        </Button>
        <Button type="button" onClick={() => void handleSave()} disabled={saving}>
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
          {saving ? copy.savingConfig : copy.saveConfig}
        </Button>
      </DialogFooter>
    </>
  );
}

function podeMarcarVideo(video: SocialVideoQueueRecord) {
  return Boolean(video.updated_at) && video.last_error !== REVER_CONTA &&
    video.last_error !== REVER_RESPONSAVEL &&
    bloqueioDaEdicao(video, video.jobs ?? []) === null;
}

interface EscopoDaFila {
  userId: string;
  orgId: string;
  orgName: string;
  podeAlternar: boolean;
  podeVerImagens?: boolean;
}

export function AprovacaoVideosClient(props: EscopoDaFila) {
  // Limpa seleção, rascunhos locais e diálogos apenas quando muda a identidade.
  return <FilaDeVideos key={[props.userId, props.orgId, Boolean(props.podeVerImagens)].join(":")} {...props} />;
}

function FilaDeVideos({ userId, orgId, orgName, podeAlternar, podeVerImagens = false }: EscopoDaFila) {
  const emEspanhol = useIdioma() === "es";
  const tagIdioma = useTagDeIdioma();
  const t = useT();
  const copy = useMemo(() => buildCopy(emEspanhol), [emEspanhol]);
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();

  const [inicial] = useState(() => lerFiltros(searchParams, podeVerImagens, orgId));
  const [tipo, setTipo] = useState<TipoMidia>(inicial.tipo);
  const [marcaDaFila, setMarcaDaFila] = useState(inicial.marca);
  const [imagemId, setImagemId] = useState<string | null>(inicial.foto);
  const [statusTab, setAba] = useState<StatusTab>(inicial.aba);
  function setStatusTab(aba: StatusTab, midia = tipo) {
    lembrarFiltros(orgId, { tipo: midia, aba, marca: midia === "images" ? marcaDaFila : "all", foto: null });
    setAba(aba);
    setMarcacoes(new Map());
    setSelectedVideoId(null);
    setImagemId(null);
  }
  const [characterFilter, setCharacterFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [marcacoes, setMarcacoes] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [configOpen, setConfigOpen] = useState(false);
  const [configOpenCount, setConfigOpenCount] = useState(0);
  const [commentDialogOpen, setCommentDialogOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncingMetrics, setSyncingMetrics] = useState(false);
  const [runningComments, setRunningComments] = useState(false);
  const [bulkApproving, setBulkApproving] = useState(false);
  const [dismissedOAuthBanner, setDismissedOAuthBanner] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(true);

  const { driveOk, driveErrorCode } = resolveDriveOAuthParams(searchParams);
  const driveErrorMessage = driveErrorCode
    ? formatDriveOAuthError(driveErrorCode, emEspanhol)
    : null;

  const filaDeFotos = useFilaDeImagens(userId, orgId, podeVerImagens, apiRequest<FilaImagens>);
  const { consulta: fotosQuery, acervo } = filaDeFotos;
  const marcas = useMemo(() => marcasDaFila(acervo), [acervo]);
  const filtroDeMarca = tipo === "images" ? marcaDaFila : "all";
  const novaPostagem = new URLSearchParams({
    modo: "nova", fonte: "biblioteca", organization_id: orgId,
  });
  if (filtroDeMarca !== "all" && filtroDeMarca !== "none") {
    novaPostagem.set("marca_inicial", filtroDeMarca);
  }
  const marcaAusente = filtroDeMarca !== "all" && (filtroDeMarca === "none"
    ? !marcas.semMarca : !marcas.opcoes.some(([id]) => id === filtroDeMarca));
  const todasFotos = useMemo(() => marcaAusente ? [] : filtrarImagens(acervo, searchQuery, filtroDeMarca),
    [acervo, searchQuery, filtroDeMarca, marcaAusente]);
  const fotos = useMemo(() => tipo === "videos" || characterFilter !== "all" ? [] : todasFotos,
    [tipo, characterFilter, todasFotos]);
  const abaSoDeFotos = statusTab === "draft" || statusTab === "cancelled";
  const mostrarVideos = tipo !== "images" && !abaSoDeFotos;
  const fotosVisiveis = fotos.filter((foto) => statusTab === "all" || abaImagem(foto) === statusTab);
  function mudarMidia(valor: TipoMidia) {
    setTipo(valor);
    if (valor !== "images") setMarcaDaFila("all");
    setCharacterFilter("all");
    const semFotoNaAba = fotosQuery.isSuccess && !filaDeFotos.incompleta &&
      statusTab !== "all" && !todasFotos.some(foto => abaImagem(foto) === statusTab);
    setStatusTab((valor === "images" && semFotoNaAba) || (valor === "videos" && abaSoDeFotos) ? "all" : statusTab, valor);
  }
  const listQuery = useInfiniteQuery({
    enabled: tipo !== "images",
    retry: false,
    queryKey: ["video-approval-list", userId, orgId, statusTab, characterFilter, searchQuery.trim()],
    initialPageParam: 0,
    getNextPageParam: (pagina: PaginaDeVideos) => pagina.pagination?.nextOffset ?? undefined,
    queryFn: async ({ signal, pageParam }) => {
      const params = new URLSearchParams();
      if (statusTab === "scheduled_approved") params.set("status", "scheduled");
      else if (statusTab === "other") params.set("status", "approved,publishing");
      else if (statusTab !== "all" && statusTab !== "draft" && statusTab !== "cancelled") {
        params.set("status", statusTab);
      }
      if (characterFilter !== "all") params.set("character", characterFilter);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      params.set("limit", "100");
      params.set("offset", String(pageParam));
      if (pageParam > 0) params.set("continuacao", "1");
      let pagina: PaginaDeVideos;
      try {
        pagina = await apiRequest<PaginaDeVideos>(orgId, "/api/v1/videos?" + params.toString(), { signal });
        if ((pagina?.pagination && pagina.pagination.orgId !== orgId) ||
            (Array.isArray(pagina?.items) && pagina.items.some((v) => v?.organization_id !== orgId))) {
          throw new AcessoDaFilaAlterado(copy.errLoadQueue);
        }
      } catch (erro) {
        if (!signal.aborted && erro instanceof AcessoDaFilaAlterado) {
          // Uma consulta posterior com acesso restabelecido exige nova seleção.
          // As falhas transitórias mantêm a versão escolhida e o editor aberto.
          setMarcacoes(new Map());
          setSelectedVideoId(null);
        }
        throw erro;
      }
      const posicao = pagina?.pagination;
      if (!Array.isArray(pagina?.items) || pagina.items.some((v) => !v?.id) ||
          (pageParam > 0 && !posicao)) throw new Error(copy.errLoadQueue);
      if (posicao) {
        const fim = pageParam + pagina.items.length;
        if (posicao.offset !== pageParam ||
            !Number.isSafeInteger(posicao.total) || fim > posicao.total ||
            (fim < posicao.total && !pagina.items.length) ||
            posicao.nextOffset !== (fim < posicao.total ? fim : null)) {
          throw new Error(copy.errLoadQueue);
        }
      }
      return pagina;
    },
  });
  const semAcessoAosVideos = listQuery.error instanceof AcessoDaFilaAlterado;
  const primeiraPagina = semAcessoAosVideos ? undefined : listQuery.data?.pages[0];
  const falhaNaLista = listQuery.isError && (semAcessoAosVideos || !listQuery.isFetchNextPageError);
  const videosDaLista = useMemo(() => {
    if (semAcessoAosVideos) return [];
    const itens = new Map<string, SocialVideoQueueRecord>();
    for (const pagina of listQuery.data?.pages ?? []) {
      for (const item of pagina.items) {
        // Se a fila mudar entre páginas, não duplicar a seleção nem trocar a
        // versão em revisão por baixo de uma edição em andamento.
        if (!itens.has(item.id)) itens.set(item.id, item);
      }
    }
    return Array.from(itens.values());
  }, [listQuery.data, semAcessoAosVideos]);

  const paginasMudaram = listQuery.data && (
    listQuery.data.pages.some((pagina) => pagina.pagination?.total !== primeiraPagina?.pagination?.total) ||
    videosDaLista.length !== listQuery.data.pages.reduce((n, pagina) => n + pagina.items.length, 0)
  );

  const configQuery = useQuery({
    queryKey: ["video-approval-config", userId, orgId],
    queryFn: ({ signal }) => apiRequest<VideoConfigPayload>(orgId, "/api/v1/videos/config", { signal }),
  });

  const commentRulesQuery = useQuery({
    queryKey: ["video-comment-rules", userId, orgId],
    queryFn: ({ signal }) => apiRequest<CommentRulesPayload>(orgId, "/api/v1/videos/comment-rules", { signal }),
    enabled: commentDialogOpen,
  });

  const trackingLinks = useMemo(
    () => primeiraPagina?.trackingLinks ?? [],
    [primeiraPagina?.trackingLinks],
  );
  const metricsSummary = primeiraPagina?.metricsSummary ?? null;

  const source = primeiraPagina?.source ?? configQuery.data?.source ?? null;
  const socialAccounts = useMemo(
    () =>
      normalizeSocialAccounts(
        primeiraPagina?.socialAccounts ?? configQuery.data?.socialAccounts,
      ),
    [configQuery.data?.socialAccounts, primeiraPagina?.socialAccounts],
  );
  const countsByStatus: Record<string, number> = tipo === "images" ? {} :
    primeiraPagina?.filteredCountsByStatus ?? primeiraPagina?.countsByStatus ?? {};
  const countsByCharacter = useMemo(
    () => primeiraPagina?.countsByCharacter ?? {},
    [primeiraPagina?.countsByCharacter],
  );

  const visibleItems = useMemo(() => {
    if (!mostrarVideos) return [];
    const raw = videosDaLista;
    if (statusTab === "scheduled_approved") return raw.filter((item) => item.status === "scheduled");
    if (statusTab === "other") return raw.filter((item) => item.status === "approved" || item.status === "publishing");
    return raw;
  }, [videosDaLista, mostrarVideos, statusTab]);

  const imagemAtiva = fotosVisiveis.find((foto) => foto.id === imagemId) ??
    (visibleItems.length === 0 ? fotosVisiveis[0] : undefined);

  const indiceDoVideo = selectedVideoId
    ? visibleItems.findIndex((item) => item.id === selectedVideoId)
    : -1;
  const activeIndex = imagemAtiva || !visibleItems.length ? -1 : Math.max(0, indiceDoVideo);
  const activeVideo = activeIndex < 0 ? null : visibleItems[activeIndex] ?? null;

  const characterNames = useMemo(
    () => Object.keys(countsByCharacter).sort((a, b) => a.localeCompare(b)),
    [countsByCharacter],
  );

  const marcaveis = useMemo(() => visibleItems.filter(podeMarcarVideo), [visibleItems]);
  const selecionados = useMemo(() => marcaveis.filter((v) =>
    marcacoes.get(v.id) === v.updated_at), [marcacoes, marcaveis]);
  const visibleCheckedIds = selecionados.map((v) => v.id);
  const loteInvalido = selecionados.some((v) => !["pending_approval", "rejected", "failed"].includes(v.status));
  const allVisibleChecked = marcaveis.length > 0 && selecionados.length === marcaveis.length;

  const imagensNaAba = (aba: StatusTab) => fotos.filter((item) => abaImagem(item) === aba).length;
  const pendingCount = (countsByStatus.pending_approval ?? 0) + imagensNaAba("pending_approval");
  const scheduledCount = (countsByStatus.scheduled ?? 0) + imagensNaAba("scheduled_approved");
  const publishedCount = (countsByStatus.published ?? 0) + imagensNaAba("published");
  const rejectedCount = (countsByStatus.rejected ?? 0) + imagensNaAba("rejected");
  const failedCount = (countsByStatus.failed ?? 0) + imagensNaAba("failed");
  const draftCount = imagensNaAba("draft");
  const cancelledCount = imagensNaAba("cancelled");
  const otherCount = (countsByStatus.approved ?? 0) + (countsByStatus.publishing ?? 0) + imagensNaAba("other");
  const totalCount = pendingCount + scheduledCount + publishedCount + rejectedCount + failedCount + draftCount + cancelledCount + otherCount;
  const hasQueueData = tipo === "videos" && totalCount > 0;
  const imagensAtivas = podeVerImagens && tipo !== "videos";
  const textoBusca = imagensAtivas
    ? t("Buscar por título, arquivo ou marca")
    : copy.searchPlaceholder;
  const imagensFalharam = imagensAtivas && filaDeFotos.falhou;
  function atualizarFila() {
    if (mostrarVideos) void listQuery.refetch();
    if (imagensAtivas) void fotosQuery.refetch();
  }

  const characterChartData = useMemo(
    () =>
      Object.entries(countsByCharacter)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([name, count], idx) => ({
          name,
          count,
          color: corDaSerie(idx),
        })),
    [countsByCharacter],
  );

  const characterColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of characterChartData) {
      map.set(entry.name, entry.color);
    }
    return map;
  }, [characterChartData]);

  const statusDistribution = useMemo(
    () => [
      {
        key: "pending_approval",
        name: t("Pendentes"),
        value: pendingCount,
        color: CHART_COLORS.warning,
        tab: "pending_approval" as StatusTab,
      },
      {
        key: "scheduled_approved",
        name: copy.kpiScheduled,
        value: scheduledCount,
        color: CHART_COLORS.info,
        tab: "scheduled_approved" as StatusTab,
      },
      {
        key: "other",
        name: t("Aprovados e em publicação"),
        value: otherCount,
        color: CHART_COLORS.textMuted,
        tab: "other" as StatusTab,
      },
      {
        key: "published",
        name: t("Publicados"),
        value: publishedCount,
        color: CHART_COLORS.success,
        tab: "published" as StatusTab,
      },
      {
        key: "rejected",
        name: t("Reprovados"),
        value: rejectedCount,
        color: CHART_COLORS.textMuted,
        tab: "rejected" as StatusTab,
      },
      {
        key: "failed",
        name: t("Com falha"),
        value: failedCount,
        color: CHART_COLORS.error,
        tab: "failed" as StatusTab,
      },
    ],
    [copy.kpiScheduled, failedCount, otherCount, pendingCount, publishedCount, rejectedCount, scheduledCount, t],
  );

  const activePieSlices = useMemo(
    () => statusDistribution.filter((entry) => entry.value > 0),
    [statusDistribution],
  );

  const invalidateAll = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["video-approval-list", userId, orgId] }),
      queryClient.invalidateQueries({ queryKey: ["video-approval-config", userId, orgId] }),
    ]);
  }, [queryClient, userId, orgId]);

  function openConfigDialog() {
    setConfigOpenCount((count) => count + 1);
    setConfigOpen(true);
    void configQuery.refetch();
  }

  async function handleSyncDrive() {
    if (!source || source.status !== "connected" || !source.rootFolderId) {
      toast.info(copy.toastNeedDriveFolder);
      openConfigDialog();
      return;
    }

    setSyncing(true);
    try {
      const result = await apiRequest<SyncResponsePayload>(orgId, "/api/v1/videos/sync", {
        method: "POST",
      });
      toast.success(copy.toastSyncSuccess(result));
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy.errSync);
    } finally {
      setSyncing(false);
    }
  }

  async function handleSyncMetrics() {
    setSyncingMetrics(true);
    try {
      const res = await apiRequest<{ videosAtualizados: number }>(orgId, "/api/v1/videos/metrics-sync", {
        method: "POST",
      });
      toast.success(copy.toastMetricsSynced(res.videosAtualizados));
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy.errLoadQueue);
    } finally {
      setSyncingMetrics(false);
    }
  }

  async function handleRunCommentsNow() {
    if (!commentRulesQuery.data?.canRunNow || commentRulesQuery.isError || runningComments) return;
    setRunningComments(true);
    try {
      const res = await apiRequest<{ summary: { dmsEnviadas: number; erros: number } }>(
        orgId,
        "/api/v1/videos/comment-rules",
        {
          method: "POST",
          body: JSON.stringify({ action: "run_now" }),
        },
      );
      if (!Number.isSafeInteger(res?.summary?.dmsEnviadas) ||
          res.summary.dmsEnviadas < 0 || res.summary.erros !== 0) {
        throw new Error(copy.commentsUnconfirmed);
      }
      toast.success(copy.toastCommentsRan(res.summary.dmsEnviadas));
      await commentRulesQuery.refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy.errSaveConfig);
    } finally {
      setRunningComments(false);
    }
  }

  async function handleToggleCommentRule(rule: SocialCommentRuleRecord, nextActive: boolean) {
    try {
      await apiRequest(orgId, "/api/v1/videos/comment-rules", {
        method: "POST",
        body: JSON.stringify({
          id: rule.id,
          name: rule.name,
          keywords: rule.keywords,
          matchMode: rule.match_mode,
          characterFilter: rule.character_filter,
          publicReplyTemplate: rule.public_reply_template,
          dmReplyTemplate: rule.dm_reply_template,
          trackingLinkId: rule.tracking_link_id,
          isActive: nextActive,
        }),
      });
      await commentRulesQuery.refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy.errSaveConfig);
    }
  }

  function toggleChecked(item: SocialVideoQueueRecord) {
    if (!podeMarcarVideo(item)) return;
    setMarcacoes((prev) => {
      const next = new Map(prev);
      if (next.get(item.id) === item.updated_at) next.delete(item.id);
      else next.set(item.id, item.updated_at);
      return next;
    });
  }

  function handleToggleSelectAllVisible() {
    setMarcacoes(allVisibleChecked ? new Map() : new Map(marcaveis.map((v) => [v.id, v.updated_at] as const)));
  }

  async function handleBulkApprove() {
    if (bulkApproving || loteInvalido || visibleCheckedIds.length === 0) return;
    if (visibleCheckedIds.length > 200) {
      toast.warning(copy.videoBatchLimit);
      return;
    }
    if (selecionados.some(requerRevisaoIndividual)) {
      toast.warning(copy.checkDriveBatch);
      return;
    }
    setBulkApproving(true);
    try {
      const recibo = await apiRequest<{
        organizationId: string;
        aprovados: number;
        agendamentos: Array<{ videoId: string; scheduledFor: string }>;
      }>(orgId, "/api/v1/videos/bulk-approve", {
        method: "POST",
        body: JSON.stringify({
          videoIds: visibleCheckedIds,
          expectedUpdates: Object.fromEntries(
            selecionados.map((item) => [item.id, item.updated_at]),
          ),
          mode: "auto_grid",
          interleaveCharacters: source?.interleaveCharacters ?? true,
        }),
      });
      const confirmados = new Set<string>();
      if (recibo?.organizationId !== orgId || !Array.isArray(recibo.agendamentos)) {
        throw new Error(copy.unconfirmed);
      }
      for (const item of recibo.agendamentos) {
        if (!visibleCheckedIds.includes(item?.videoId) || typeof item.scheduledFor !== "string" ||
            !Number.isFinite(Date.parse(item.scheduledFor)) || confirmados.has(item.videoId)) {
          throw new Error(copy.unconfirmed);
        }
        confirmados.add(item.videoId);
      }
      if (confirmados.size === 0 || confirmados.size !== recibo.aprovados) {
        throw new Error(copy.unconfirmed);
      }
      setMarcacoes((prev) => new Map([...prev].filter(([id]) => !confirmados.has(id))));
      if (confirmados.size === visibleCheckedIds.length) {
        toast.success(copy.toastBulkApproved(confirmados.size));
      } else {
        toast.warning(copy.bulkPartial(confirmados.size, visibleCheckedIds.length));
      }
      await invalidateAll();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : copy.errBulkApprove);
      await invalidateAll();
    } finally {
      setBulkApproving(false);
    }
  }

  async function handleAfterDecision(decidedId: string) {
    const remainingPending = visibleItems.filter(
      (item) => item.id !== decidedId && item.status === "pending_approval",
    );
    const nextCandidate =
      remainingPending[0] ?? visibleItems.find((item) => item.id !== decidedId) ?? null;

    setMarcacoes((prev) => {
      if (!prev.has(decidedId)) return prev;
      const next = new Map(prev);
      next.delete(decidedId);
      return next;
    });
    setSelectedVideoId(nextCandidate?.id ?? null);
    await invalidateAll();
  }

  function dismissOAuthParams() {
    setDismissedOAuthBanner(true);
    const hasAnyOAuthParam = DRIVE_OAUTH_QUERY_KEYS.some((key) => searchParams.has(key));
    if (driveOk || driveErrorCode || hasAnyOAuthParam) {
      router.replace(buildUrlWithoutDriveOAuthParams("/app/aprovacao-videos", searchParams), {
        scroll: false,
      });
    }
  }

  const mostrarMarca = tipo === "images" && (
    marcaDaFila !== "all" || marcas.opcoes.length + Number(marcas.semMarca) > 1
  );
  const buscaDaFila = (
    <div className={mostrarMarca ? "relative min-w-0 flex-1" : "relative w-full"}>
      <Search
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <Input
        type="search"
        name="busca-midia"
        autoComplete="off"
        value={searchQuery}
        onChange={(event) => setSearchQuery(event.target.value)}
        placeholder={tipo === "images" ? (mostrarMarca ? t("Buscar") : textoBusca) : copy.queueSearch}
        title={textoBusca}
        aria-label={textoBusca}
        className="h-9 pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
      />
      {searchQuery ? (
        <button
          type="button"
          onClick={() => setSearchQuery("")}
          aria-label={copy.clearSearch}
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-3.5 pb-16">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex w-full flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-[1_1_22rem] space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span>{copy.empresaAtiva}</span>
              <strong className="max-w-full break-words text-sm text-foreground">{orgName}</strong>
              <span>{podeAlternar ? copy.trocarEmpresa : copy.filaDaEmpresa}</span>
            </div>
            <h1 className="text-2xl font-semibold tracking-tight text-text [text-wrap:balance] sm:text-[26px]">
              {podeVerImagens ? t("Vídeos e imagens") : copy.title}
            </h1>
            <p className="max-w-[68ch] text-xs leading-relaxed text-muted-foreground">
              {podeVerImagens
                ? t("Revise as postagens, os destinos e os horários de publicação desta empresa.")
                : copy.subtitle}
            </p>
          </div>

          <div className={tipo === "images" ? "hidden" : "flex max-w-full flex-wrap items-center gap-2 xl:max-w-[56%] xl:justify-end"}>
            <Button type="button" size="sm" variant="outline" onClick={openConfigDialog}>
              <Settings2 className="size-4" aria-hidden="true" />
              {copy.configureDrive}
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setCommentDialogOpen(true)}
            >
              <Sparkles className="size-4" aria-hidden="true" />
              {copy.commentRulesButton}
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={syncingMetrics}
              onClick={() => void handleSyncMetrics()}
            >
              {syncingMetrics ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <BarChart3 className="size-4" aria-hidden="true" />
              )}
              {syncingMetrics ? copy.syncingMetrics : copy.syncMetricsButton}
            </Button>

            <Button asChild size="sm" variant="ghost">
              <Link href="/app/connections?aba=sociais">
                <Link2 className="size-4" aria-hidden="true" />
                {copy.connectSocial}
              </Link>
            </Button>

            <Button
              type="button"
              size="sm"
              onClick={() => void handleSyncDrive()}
              disabled={syncing}
            >
              {syncing ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <FolderSync className="size-4" aria-hidden="true" />
              )}
              {syncing ? copy.syncing : copy.syncDrive}
            </Button>
          </div>
        </div>

        {podeVerImagens && (
          <div className={tipo === "images" ? "flex w-full flex-wrap items-center justify-between gap-3" : "flex max-w-full flex-wrap items-center gap-3"}>
            <div role="group" aria-label={t("Tipo de mídia")}
              className="inline-flex gap-1 rounded-lg border bg-muted/40 p-1">
              {([
                ["all", t("Tudo")],
                ["videos", t("Vídeos")],
                ["images", t("Imagens")],
              ] as const).map(([id, texto]) => (
                <button key={id} type="button" aria-label={texto} aria-pressed={tipo === id}
                  onClick={() => mudarMidia(id)}
                  className="inline-flex items-center gap-2 rounded-md px-4 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground">
                  {texto}
                  {id === "images" && !imagensFalharam && fotosQuery.data && (
                    <span className="text-xs tabular-nums opacity-80">{todasFotos.length}</span>
                  )}
                </button>
              ))}
            </div>
            {mostrarMarca ? (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:min-w-[365px] lg:max-w-xl">
                <select
                  aria-label={t("Marca da postagem")}
                  value={marcaDaFila}
                  className="h-9 w-full truncate rounded-md border bg-background px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring sm:w-40 xl:w-44"
                  onChange={(e) => {
                    lembrarFiltros(orgId, { tipo, aba: statusTab, marca: e.target.value, foto: null });
                    setMarcaDaFila(e.target.value);
                    setImagemId(null);
                  }}
                >
                  <option value="all">{t("Todas as marcas")}</option>
                  {marcaAusente && <option value={marcaDaFila} disabled>{t("Indisponível")}</option>}
                  {marcas.opcoes.map(([id, nome], indice, lista) => (
                    <option key={id} value={id}>
                      {lista.some(([outro, titulo]) => outro !== id && titulo === nome)
                        ? `${nome} (${indice + 1})` : nome}
                    </option>
                  ))}
                  {marcas.semMarca && <option value="none">{t("Sem marca")}</option>}
                </select>
                {buscaDaFila}
              </div>
            ) : tipo === "images" ? buscaDaFila : null}
            <div className="flex items-center gap-1.5">
              <Button asChild variant="ghost" size="sm">
                <Link href="/app/marketing/calendario" prefetch={false}><CalendarClock className="size-4" />
                  {t("Calendário")}</Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href={"/app/marketing/postagens?" + novaPostagem.toString()} prefetch={false}>
                  {t("Nova postagem com imagem")}</Link>
              </Button>
            </div>
          </div>
        )}
        <div className="grid min-w-0 flex-[1_1_30rem] grid-cols-2 gap-2 sm:grid-cols-4">
          <button
            type="button"
            aria-pressed={statusTab === "pending_approval"}
            onClick={() => setStatusTab("pending_approval")}
            className={`group flex min-h-11 min-w-0 items-center justify-between gap-1 rounded-lg border px-2 py-1.5 text-left lg:min-h-9 transition-[border-color,box-shadow,background-color,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${statusTab === "pending_approval"
                ? "border-[color:var(--color-warning)]/55 bg-[color:var(--color-warning-bg)] shadow-sm"
                : "border-border bg-surface hover:border-border-strong hover:shadow-sm"
              }`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-x-1">
              <p className="wrap-anywhere text-xs font-medium text-text-muted">{copy.kpiPending}</p>
              <p className="text-xs font-semibold tabular-nums text-text">
                {pendingCount}
              </p>
            </div>
            <Clock className="size-4 shrink-0 text-[color:var(--color-warning-fg)]" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-pressed={statusTab === "scheduled_approved"}
            onClick={() => setStatusTab("scheduled_approved")}
            className={`group flex min-h-11 min-w-0 items-center justify-between gap-1 rounded-lg border px-2 py-1.5 text-left lg:min-h-9 transition-[border-color,box-shadow,background-color,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${statusTab === "scheduled_approved"
                ? "border-[color:var(--color-info)]/55 bg-[color:var(--color-info-bg)] shadow-sm"
                : "border-border bg-surface hover:border-border-strong hover:shadow-sm"
              }`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-x-1">
              <p className="wrap-anywhere text-xs font-medium text-text-muted">{copy.kpiScheduled}</p>
              <p className="text-xs font-semibold tabular-nums text-text">
                {scheduledCount}
              </p>
            </div>
            <CalendarClock className="size-4 shrink-0 text-[color:var(--color-info-fg)]" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-pressed={statusTab === "published"}
            onClick={() => setStatusTab("published")}
            className={`group flex min-h-11 min-w-0 items-center justify-between gap-1 rounded-lg border px-2 py-1.5 text-left lg:min-h-9 transition-[border-color,box-shadow,background-color,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${statusTab === "published"
                ? "border-[color:var(--color-success)]/55 bg-[color:var(--color-success-bg)] shadow-sm"
                : "border-border bg-surface hover:border-border-strong hover:shadow-sm"
              }`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-x-1">
              <p className="wrap-anywhere text-xs font-medium text-text-muted">{copy.kpiPublished}</p>
              <p className="text-xs font-semibold tabular-nums text-text">
                {publishedCount}
              </p>
            </div>
            <CheckCircle2 className="size-4 shrink-0 text-[color:var(--color-success-fg)]" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-pressed={statusTab === "failed"}
            onClick={() => setStatusTab("failed")}
            className={`group flex min-h-11 min-w-0 items-center justify-between gap-1 rounded-lg border px-2 py-1.5 text-left lg:min-h-9 transition-[border-color,box-shadow,background-color,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${statusTab === "failed"
                ? "border-[color:var(--color-error)]/55 bg-[color:var(--color-error-bg)] shadow-sm"
                : "border-border bg-surface hover:border-border-strong hover:shadow-sm"
              }`}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-x-1">
              <p className="wrap-anywhere text-xs font-medium text-text-muted">{copy.kpiErrors}</p>
              <p className="text-xs font-semibold tabular-nums text-text">
                {failedCount}
              </p>
            </div>
            <AlertCircle className="size-4 shrink-0 text-[color:var(--color-error-fg)]" aria-hidden="true" />
          </button>
        </div>
      </header>

      {hasQueueData ? (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-2.5 shadow-xs">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-text">
              <BarChart3 className="size-4 text-accent" aria-hidden="true" />
              <span>{t("Resumo visual da fila")}</span>
              <span className="rounded-full bg-surface-elevated px-2.5 py-0.5 text-xs font-medium tabular-nums text-text-muted">
                {totalCount.toLocaleString(emEspanhol ? "es-ES" : "pt-BR")} {t("vídeos na fila")}
              </span>
              {metricsSummary ? (
                <>
                  <span className="rounded-full bg-surface-elevated px-2.5 py-0.5 text-xs font-medium tabular-nums text-text-muted">
                    {metricsSummary.totalViews.toLocaleString(emEspanhol ? "es-ES" : "pt-BR")}{" "}
                    {copy.metricsViewsLabel}
                  </span>
                  <span className="rounded-full bg-surface-elevated px-2.5 py-0.5 text-xs font-medium tabular-nums text-text-muted">
                    {metricsSummary.totalLikes.toLocaleString(emEspanhol ? "es-ES" : "pt-BR")}{" "}
                    {copy.metricsLikesLabel}
                  </span>
                  <span className="rounded-full bg-success-bg px-2.5 py-0.5 text-xs font-semibold tabular-nums text-success-fg">
                    {metricsSummary.totalLeads.toLocaleString(emEspanhol ? "es-ES" : "pt-BR")}{" "}
                    {copy.metricsLeadsLabel}
                  </span>
                </>
              ) : null}
            </div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={showAnalytics}
              className="h-7 gap-1.5 px-2 text-xs text-text-muted hover:text-text"
              onClick={() => setShowAnalytics((prev) => !prev)}
            >
              {showAnalytics ? (
                <>
                  <ChevronUp className="size-3.5" aria-hidden="true" />
                  {t("Ocultar resumo visual")}
                </>
              ) : (
                <>
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                  {t("Mostrar resumo visual")}
                </>
              )}
            </Button>
          </div>

          {showAnalytics ? (
            <div className="grid gap-4 lg:grid-cols-2">
              <ChartCard
                title={t("Vídeos por personagem")}
                description={t("Clique em um personagem para filtrar a fila")}
                action={
                  characterFilter !== "all" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() => setCharacterFilter("all")}
                    >
                      {t("Limpar filtro")}
                    </Button>
                  ) : null
                }
                footer={
                  characterChartData.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {characterChartData.map((entry) => {
                        const isSelected = characterFilter === entry.name;
                        return (
                          <button
                            key={entry.name}
                            type="button"
                            onClick={() =>
                              setCharacterFilter((prev) =>
                                prev === entry.name ? "all" : entry.name,
                              )
                            }
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${isSelected
                                ? "border-accent bg-accent text-[color:var(--color-accent-fg)]"
                                : "border-border bg-surface-elevated/60 text-text hover:border-border-strong"
                              }`}
                          >
                            <span
                              aria-hidden
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{
                                backgroundColor: isSelected
                                  ? "var(--color-accent-fg)"
                                  : entry.color,
                              }}
                            />
                            <span className="truncate">{entry.name}</span>
                            <span className="tabular-nums opacity-80">{entry.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null
                }
              >
                {characterChartData.length === 0 ? (
                  <div className="flex h-44 items-center justify-center rounded-md border border-dashed border-border/80 bg-surface-elevated/30 px-4 text-center text-sm text-text-muted">
                    {t("Nenhum personagem sincronizado ainda.")}
                  </div>
                ) : (
                  <div className="h-44 w-full">
                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                      <BarChart
                        data={characterChartData}
                        margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
                      >
                        <CartesianGrid {...CHART_GRID_PROPS} />
                        <XAxis
                          dataKey="name"
                          tick={CHART_AXIS_TICK}
                          tickLine={false}
                          axisLine={false}
                          interval={0}
                        />
                        <YAxis
                          allowDecimals={false}
                          tick={CHART_AXIS_TICK}
                          tickLine={false}
                          axisLine={false}
                          width={36}
                        />
                        <Tooltip
                          cursor={CHART_CURSOR_BAR}
                          content={
                            <ChartTooltip
                              valueFormatter={(v) =>
                                v.toLocaleString(emEspanhol ? "es-ES" : "pt-BR")
                              }
                            />
                          }
                        />
                        <Bar
                          dataKey="count"
                          name={t("Vídeos")}
                          radius={[6, 6, 0, 0]}
                          maxBarSize={44}
                          cursor="pointer"
                          onClick={(barData) => {
                            const clicked = barData?.name;
                            if (typeof clicked === "string" && clicked.length > 0) {
                              setCharacterFilter((prev) =>
                                prev === clicked ? "all" : clicked,
                              );
                            }
                          }}
                        >
                          {characterChartData.map((entry) => (
                            <Cell
                              key={entry.name}
                              fill={entry.color}
                              fillOpacity={
                                characterFilter === "all" || characterFilter === entry.name
                                  ? 1
                                  : 0.35
                              }
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </ChartCard>

              <ChartCard
                title={t("Distribuição da fila")}
                description={t("Proporção de vídeos por etapa editorial")}
              >
                <div className="grid items-center gap-4 sm:grid-cols-[minmax(0,176px)_1fr]">
                  <div className="mx-auto h-44 w-full max-w-[180px]">
                    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                      <PieChart>
                        <Pie
                          data={activePieSlices}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius="58%"
                          outerRadius="84%"
                          paddingAngle={activePieSlices.length > 1 ? 2 : 0}
                          stroke={CHART_COLORS.surface}
                          strokeWidth={2}
                        >
                          {activePieSlices.map((entry) => (
                            <Cell key={entry.key} fill={entry.color} />
                          ))}
                        </Pie>
                        <Tooltip
                          content={
                            <ChartTooltip
                              valueFormatter={(v) =>
                                v.toLocaleString(emEspanhol ? "es-ES" : "pt-BR")
                              }
                            />
                          }
                        />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>

                  <ul className="flex flex-col gap-1.5">
                    {statusDistribution.map((entry) => {
                      const pct =
                        totalCount > 0 ? Math.round((entry.value / totalCount) * 100) : 0;
                      const isCurrentTab = statusTab === entry.tab;
                      return (
                        <li key={entry.key}>
                          <button
                            type="button"
                            onClick={() => {
                              setStatusTab(entry.tab);
                              setMarcacoes(new Map());
                            }}
                            className={`flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${isCurrentTab
                                ? "bg-surface-elevated font-semibold text-text"
                                : "text-text-muted hover:bg-surface-elevated/60 hover:text-text"
                              }`}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                aria-hidden
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: entry.color }}
                              />
                              <span className="truncate">{entry.name}</span>
                            </span>
                            <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                              <span className="font-semibold text-text">
                                {entry.value.toLocaleString(emEspanhol ? "es-ES" : "pt-BR")}
                              </span>
                              <span className="w-8 text-right text-[11px] text-text-muted">
                                {pct}%
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </ChartCard>
            </div>
          ) : null}
        </section>
      ) : null}

      {!dismissedOAuthBanner && driveOk ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/35 bg-success-bg px-4 py-3 text-sm"
        >
          <div className="flex items-center gap-2 text-success-fg">
            <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
            <span>{copy.driveConnectedBanner}</span>
          </div>
          <div className="flex items-center gap-2">
            {!source?.rootFolderId ? (
              <Button type="button" size="sm" variant="outline" onClick={openConfigDialog}>
                {copy.configureFolderNow}
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7"
              onClick={dismissOAuthParams}
              aria-label={copy.dismiss}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}

      {!dismissedOAuthBanner && driveErrorMessage ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-error/35 bg-error-bg px-4 py-3 text-sm text-error-fg"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
            <span>
              {copy.driveErrorPrefix} {driveErrorMessage}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => window.location.assign("/api/v1/videos/drive/connect")}
            >
              {copy.connectDrive}
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-7"
              onClick={dismissOAuthParams}
              aria-label={copy.dismiss}
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      ) : null}

      {mostrarVideos && !configQuery.isLoading && (!source || source.status !== "connected") ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-dashed border-primary/40 bg-accent-soft/20 p-4">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-primary">
              <HardDrive className="size-5" aria-hidden="true" />
            </div>
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold">{copy.driveDisconnectedTitle}</h2>
              <p className="max-w-[60ch] text-xs leading-relaxed text-muted-foreground">
                {copy.driveDisconnectedDesc}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {configQuery.data?.googleOAuthConfigured !== false ? (
              <Button
                type="button"
                size="sm"
                onClick={() => window.location.assign("/api/v1/videos/drive/connect")}
              >
                <HardDrive className="size-4" aria-hidden="true" />
                {copy.connectDrive}
              </Button>
            ) : (
              <Button type="button" size="sm" variant="outline" onClick={openConfigDialog}>
                <Settings2 className="size-4" aria-hidden="true" />
                {copy.configureDrive}
              </Button>
            )}
          </div>
        </Card>
      ) : null}

      {tipo !== "images" && source?.lastSyncError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning-bg px-4 py-2.5 text-xs text-warning-fg"
        >
          <span>
            <strong>{copy.lastSyncErrorLabel}</strong> {source.lastSyncError}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={openConfigDialog}>
            {copy.configureDrive}
          </Button>
        </div>
      ) : null}

      {imagensAtivas && (imagensFalharam || filaDeFotos.incompleta) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/40 bg-warning-bg px-4 py-3 text-sm text-warning-fg">
          <span role={imagensFalharam || fotosQuery.isFetchNextPageError ? "alert" : "status"}>
            {imagensFalharam
              ? t("As imagens não carregaram. Os totais estão incompletos.")
              : filaDeFotos.mudou
                ? t("A fila mudou. Atualize as imagens para conferir os totais.")
                : fotosQuery.isFetchNextPageError
                  ? t("Não foi possível carregar mais imagens. Os totais ainda são parciais.")
                  : t("Os filtros e totais consideram apenas as imagens carregadas.")}
          </span>
          <Button type="button" size="sm" variant="outline" disabled={fotosQuery.isFetching} onClick={filaDeFotos.continuar}>
            {fotosQuery.isFetchingNextPage && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {imagensFalharam ? t("Tentar novamente")
              : filaDeFotos.mudou ? t("Atualizar imagens") : t("Carregar mais imagens")}
          </Button>
        </div>
      )}
      <section className="flex flex-col gap-2">
        <div className={tipo === "images" ? "hidden" : "flex flex-wrap items-center justify-between gap-3"}>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={copy.personagens}>
            <span className="text-xs font-medium text-muted-foreground">{copy.personagens}</span>
            <button
              type="button"
              aria-pressed={characterFilter === "all"}
              onClick={() => setCharacterFilter("all")}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${characterFilter === "all"
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-surface-elevated/50 text-foreground hover:border-border-strong hover:bg-surface-elevated"
                }`}
            >
              <span>{copy.allCharacters}</span>
              <span
                className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${characterFilter === "all" ? "bg-surface/20" : "bg-surface"}`}
              >
                {Object.values(countsByCharacter).reduce((total, atual) => total + atual, 0)}
              </span>
            </button>

            {characterNames.map((name) => {
              const active = characterFilter === name;
              const count = countsByCharacter[name] ?? 0;
              const dotColor = characterColorMap.get(name) ?? corDaSerie(hashCharacterIndex(name));
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setCharacterFilter(name)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${active
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-surface-elevated/50 text-foreground hover:border-border-strong hover:bg-surface-elevated"
                    }`}
                >
                  <span
                    aria-hidden="true"
                    className={`size-2 rounded-full ${active ? "bg-primary-foreground" : ""}`}
                    style={active ? undefined : { backgroundColor: dotColor }}
                  />
                  <span>{name}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[11px] tabular-nums ${active ? "bg-surface/20" : "bg-surface"}`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <Tabs
          value={statusTab}
          onValueChange={(value) => {
            setStatusTab(value as StatusTab);
          }}
        >
          <TabsList className="h-auto w-full flex-wrap justify-start gap-x-1 rounded-none border-0 border-b border-border bg-transparent p-0">
            <TabsTrigger value="pending_approval" className={reviewTabStyle}>
              <span>{copy.tabPending}</span>
              <span className={statusCountStyle}>{pendingCount}</span>
            </TabsTrigger>
            <TabsTrigger value="scheduled_approved" className={reviewTabStyle}>
              <span>{copy.kpiScheduled}</span>
              <span className={statusCountStyle}>{scheduledCount}</span>
            </TabsTrigger>
            <TabsTrigger value="published" className={reviewTabStyle}>
              <span>{copy.tabPublished}</span>
              <span className={statusCountStyle}>{publishedCount}</span>
            </TabsTrigger>
            <TabsTrigger value="rejected" className={reviewTabStyle}>
              <span>{imagensAtivas ? t("Ajustes e reprovações") : copy.tabRejected}</span>
              <span className={statusCountStyle}>{rejectedCount}</span>
            </TabsTrigger>
            <TabsTrigger value="failed" className={reviewTabStyle}>
              <span>{copy.tabFailed}</span>
              <span className={statusCountStyle}>{failedCount}</span>
            </TabsTrigger>
            {imagensAtivas && (
              <TabsTrigger value="draft" className={reviewTabStyle}>
                <span>{t("Rascunhos")}</span>
                <span className={statusCountStyle}>{draftCount}</span>
              </TabsTrigger>
            )}
            {imagensAtivas && (cancelledCount > 0 || statusTab === "cancelled") && (
              <TabsTrigger value="cancelled" className={reviewTabStyle}>
                <span>{t("Canceladas")}</span>
                <span className={statusCountStyle}>{cancelledCount}</span>
              </TabsTrigger>
            )}
            {(otherCount > 0 || statusTab === "other") && (
              <TabsTrigger value="other" className={reviewTabStyle}>
                <span>{t("Outros estados")}</span>
                <span className={statusCountStyle}>{otherCount}</span>
              </TabsTrigger>
            )}
            <TabsTrigger value="all" className={reviewTabStyle}>
              <span>{copy.tabAll}</span>
              <span className={statusCountStyle}>{totalCount}</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </section>

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(285px,27.25%)_minmax(0,1fr)]">
        <Card className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-xs">
          <div className="space-y-2.5 px-3.5 pt-3.5">
            <h3 className="text-base font-semibold tracking-tight text-foreground">{copy.queueHeading}</h3>
            {tipo !== "images" && buscaDaFila}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 px-3 py-2">
            {imagensAtivas && !visibleItems.length ? (
              <span className="flex h-7 items-center gap-2 px-1 text-sm font-semibold">
                <Images className="size-4 text-primary" aria-hidden="true" />
                {t("Postagens")}
              </span>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={marcaveis.length === 0}
                onClick={handleToggleSelectAllVisible}
                className="h-7 px-2 text-xs"
              >
                <CheckCheck className="size-3.5" />
                {imagensAtivas
                  ? (allVisibleChecked ? t("Desmarcar vídeos") : t("Selecionar vídeos"))
                  : allVisibleChecked ? copy.deselectAll : copy.selectAllVisible}
              </Button>
            )}

            <div className="flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground tabular-nums">
                {visibleItems.length + fotosVisiveis.length}
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7"
                onClick={atualizarFila}
                disabled={listQuery.isFetching || fotosQuery.isFetching}
                aria-label={t("Atualizar fila")}
              >
                <RefreshCw className={`size-3.5 ${listQuery.isFetching || fotosQuery.isFetching ? "animate-spin" : ""}`} />
              </Button>
            </div>
          </div>

          {visibleCheckedIds.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-success/30 bg-success-bg px-3 py-2">
              <span className="text-xs font-semibold text-success-fg tabular-nums">
                {copy.selectedCount(visibleCheckedIds.length)}
              </span>
              {loteInvalido && <span className="w-full text-xs">{copy.batchUnavailable}</span>}
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  disabled={bulkApproving || loteInvalido}
                  onClick={() => void handleBulkApprove()}
                  className="h-7 px-2.5 text-xs"
                >
                  {bulkApproving ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <CalendarClock className="size-3.5" aria-hidden="true" />
                  )}
                  {bulkApproving
                    ? copy.bulkApproving
                    : copy.bulkApproveGrid(visibleCheckedIds.length)}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() => setMarcacoes(new Map())}
                >
                  {copy.clearSelection}
                </Button>
              </div>
            </div>
          ) : null}

          {mostrarVideos && falhaNaLista && fotosVisiveis.length > 0 && (
            <div className="p-3 text-xs text-destructive">{copy.errLoadQueue}</div>
          )}
          {((mostrarVideos && listQuery.isLoading) || (imagensAtivas && fotosQuery.isLoading)) &&
            !fotosVisiveis.length && !visibleItems.length ? (
            <div className="flex flex-col items-center justify-center gap-2 p-10 text-center text-sm text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
              <span>{copy.loadingQueue}</span>
            </div>
          ) : mostrarVideos && falhaNaLista && !fotosVisiveis.length ? (
            <div className="p-4 text-xs text-destructive" role="alert">
              {listQuery.error instanceof Error && listQuery.error.message ? listQuery.error.message : copy.errLoadQueue}
            </div>
          ) : imagensFalharam && visibleItems.length === 0 ? (
            <div className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
              <AlertCircle className="size-4" aria-hidden="true" />
              {t("Imagens indisponíveis")}
            </div>
          ) : visibleItems.length === 0 && fotosVisiveis.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
              <Film className="size-8 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">{imagensAtivas ? t("Nenhuma postagem nesta visão") : copy.queueEmptyTitle}</p>
              <p className="max-w-xs text-xs text-muted-foreground">{imagensAtivas
                ? filaDeFotos.incompleta ? t("Carregue mais imagens para continuar a busca.") : t("Altere os filtros ou confira os rascunhos.")
                : copy.queueEmptyDesc}</p>
            </div>
          ) : (
            <ScrollArea className="h-[clamp(225px,calc(100dvh-492px),680px)] lg:h-[clamp(370px,calc(100dvh-370px),720px)] [&_[data-radix-scroll-area-viewport]>div]:table-fixed [&_[data-radix-scroll-area-viewport]>div]:w-full">
              <div className="flex flex-col divide-y">
                {fotosVisiveis.map((foto) => (
                  <LinhaImagem key={"foto-" + foto.id} post={foto} es={emEspanhol}
                    ativa={imagemAtiva?.id === foto.id}
                    selecionar={() => {
                      lembrarFiltros(orgId, { tipo, aba: statusTab, marca: marcaDaFila, foto: foto.id });
                      setImagemId(foto.id);
                      setMarcacoes(new Map());
                    }}
                  />
                ))}
                {visibleItems.map((item) => {
                  const isActive = activeVideo?.id === item.id;
                  const podeMarcar = podeMarcarVideo(item);
                  const isChecked = podeMarcar && marcacoes.get(item.id) === item.updated_at;
                  const dateInfo =
                    item.published_at ?? item.scheduled_for ?? item.created_at;
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center gap-2.5 border-l-[3px] py-3 pr-3 pl-2.5 transition-colors ${isActive
                          ? "border-l-primary bg-primary/10"
                          : "border-l-transparent hover:bg-muted/40"
                        }`}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isChecked}
                        aria-label={item.title}
                        disabled={!podeMarcar}
                        onClick={() => toggleChecked(item)}
                        className={`mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-sm border transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${isChecked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border-strong bg-surface hover:border-primary"
                          }`}
                      >
                        {isChecked ? <Check className="size-3" aria-hidden="true" /> : null}
                      </button>

                      <button
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => {
                          if (imagemId) lembrarFiltros(orgId, { tipo, aba: statusTab, marca: marcaDaFila, foto: null });
                          setImagemId(null);
                          setSelectedVideoId(item.id);
                        }}
                        className="min-w-0 flex-1 space-y-1.5 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <Badge
                            variant="outline"
                            className={`px-1.5 py-0 text-[11px] ${characterBadgeClass(item.character_name)}`}
                          >
                            {item.character_name}
                          </Badge>
                          <Badge
                            variant="outline"
                            className={`px-1.5 py-0 text-[11px] ${videoStatusBadgeClass(item.status)}`}
                          >
                            {copy.statusLabels[item.status]}
                          </Badge>
                        </div>

                        <p className="line-clamp-2 wrap-anywhere text-sm font-semibold leading-snug text-foreground">
                          {item.title}
                        </p>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                          <span className="truncate">
                            {formatBytesMb(item.size_bytes)}
                            {(item.views_count ?? 0) > 0
                              ? ` · ${(item.views_count ?? 0).toLocaleString(emEspanhol ? "es-ES" : "pt-BR")} ${copy.metricsViewsLabel}`
                              : ""}
                            {(item.leads_count ?? 0) > 0
                              ? ` · ${item.leads_count} ${copy.metricsLeadsLabel}`
                              : ""}
                          </span>
                          <span className="tabular-nums">
                            {formatDateTime(dateInfo, tagIdioma, fusoDaGrade(source?.timezone))}
                          </span>
                        </div>
                      </button>
                    </div>
                  );
                })}
                {mostrarVideos && (paginasMudaram || listQuery.hasNextPage || listQuery.isFetchNextPageError) && (
                  <div className="space-y-2 p-3">
                    {(paginasMudaram || listQuery.isFetchNextPageError) && (
                      <p role="alert" className="text-xs text-destructive">{copy.moreVideosFailed}</p>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-full"
                      disabled={listQuery.isFetching || bulkApproving}
                      onClick={() => {
                        if (paginasMudaram) void listQuery.refetch();
                        else void listQuery.fetchNextPage({ cancelRefetch: false });
                      }}
                    >
                      {listQuery.isFetchingNextPage && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                      {paginasMudaram ? t("Atualizar fila") : copy.moreVideos}
                    </Button>
                  </div>
                )}
              </div>
            </ScrollArea>
          )}
        </Card>

        <div className="min-w-0">
          {imagemAtiva ? (
            <PreviaImagem key={imagemAtiva.id} post={imagemAtiva} empresa={orgName} orgId={orgId} es={emEspanhol} />
          ) : activeVideo ? (
            <ReviewStation
              orgId={orgId}
              key={`${activeVideo.id}:${activeVideo.updated_at}`}
              video={activeVideo}
              source={source}
              socialAccounts={socialAccounts}
              trackingLinks={trackingLinks}
              characterColor={
                characterColorMap.get(activeVideo.character_name) ??
                corDaSerie(hashCharacterIndex(activeVideo.character_name))
              }
              copy={copy}
              emEspanhol={emEspanhol}
              canPrev={activeIndex > 0}
              canNext={activeIndex >= 0 && activeIndex < visibleItems.length - 1}
              onPrev={() => {
                const prev = visibleItems[activeIndex - 1];
                if (prev) setSelectedVideoId(prev.id);
              }}
              onNext={() => {
                const next = visibleItems[activeIndex + 1];
                if (next) setSelectedVideoId(next.id);
              }}
              onAfterDecision={handleAfterDecision}
              onRefresh={invalidateAll}
            />
          ) : (
            <Card className="flex min-h-[460px] flex-col items-center justify-center gap-3 rounded-lg border border-border bg-surface p-8 text-center shadow-xs">
              <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Film className="size-6" />
              </div>
              <div className="space-y-1">
                <h2 className="text-base font-semibold">{imagensAtivas ? t("Selecione uma postagem") : copy.selectVideoPromptTitle}</h2>
                <p className="max-w-md text-sm text-muted-foreground">
                  {imagensAtivas ? t("A prévia e os destinos vão aparecer aqui.") : copy.selectVideoPromptDesc}
                </p>
              </div>
            </Card>
          )}
        </div>
      </div>

      <Dialog open={configOpen} onOpenChange={setConfigOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{copy.configDialogTitle}</DialogTitle>
            <DialogDescription>{copy.configDialogDesc}</DialogDescription>
          </DialogHeader>

          {configQuery.data ? (
            <DriveConfigDialogBody
              orgId={orgId}
              key={`cfg-${configOpenCount}-${configQuery.data.source?.id ?? "none"}-${configQuery.data.source?.rootFolderId ?? "empty"}`}
              config={configQuery.data}
              detectedCharacters={characterNames}
              characterColorMap={characterColorMap}
              copy={copy}
              onClose={() => setConfigOpen(false)}
              onSaved={invalidateAll}
            />
          ) : configQuery.isError ? (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center text-sm text-destructive">
              <AlertCircle className="size-5" />
              <p>{configQuery.error instanceof Error ? configQuery.error.message : copy.errLoadQueue}</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void configQuery.refetch()}>
                <RefreshCw className="size-3.5" />
                {copy.retryPublish}
              </Button>
            </div>
          ) : (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>{copy.loadingQueue}</span>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={commentDialogOpen} onOpenChange={setCommentDialogOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{copy.commentDialogTitle}</DialogTitle>
            <DialogDescription>{copy.commentDialogDesc}</DialogDescription>
          </DialogHeader>

          <div className="max-h-[65vh] space-y-3 overflow-y-auto pr-1">
            <div className="flex items-center justify-end">
              <Button
                type="button"
                size="sm"
                disabled={runningComments || !commentRulesQuery.data?.canRunNow || commentRulesQuery.isError}
                onClick={() => void handleRunCommentsNow()}
              >
                {runningComments ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
                {runningComments ? copy.runningComments : copy.runCommentsNow}
              </Button>
            </div>

            {commentRulesQuery.data?.canRunNow === false && (
              <p className="text-sm text-muted-foreground">{copy.commentsPaused}</p>
            )}
            {commentRulesQuery.isLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                <span>{copy.loadingQueue}</span>
              </div>
            ) : (commentRulesQuery.data?.rules ?? []).length === 0 ? (
              <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                {copy.noCommentRules}
              </p>
            ) : (
              (commentRulesQuery.data?.rules ?? []).map((rule) => (
                <div key={rule.id} className="space-y-2 rounded-xl border bg-muted/15 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">{rule.name}</span>
                      {rule.character_filter ? (
                        <Badge
                          variant="outline"
                          className={characterBadgeClass(rule.character_filter)}
                        >
                          {rule.character_filter}
                        </Badge>
                      ) : null}
                      <Badge variant={rule.is_active ? "default" : "secondary"}>
                        {rule.is_active ? copy.ruleActiveBadge : copy.rulePausedBadge}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {rule.triggers_count} {copy.ruleTriggersSuffix}
                      </span>
                      <Switch
                        aria-label={rule.name}
                        checked={rule.is_active}
                        onCheckedChange={(checked) => void handleToggleCommentRule(rule, checked)}
                      />
                    </div>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <strong>{copy.ruleKeywordsPrefix}</strong> {rule.keywords.join(", ")}
                  </p>
                  <p className="rounded-md bg-background px-2.5 py-1.5 text-xs text-foreground">
                    {rule.dm_reply_template}
                  </p>
                </div>
              ))
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCommentDialogOpen(false)}>
              {copy.close}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
