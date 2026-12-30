import { z } from "zod";

export const MARKETING_PROVIDERS = ["zernio", "maton"] as const;
export type MarketingProviderId = (typeof MARKETING_PROVIDERS)[number];

export interface MarketingProviderDescriptor {
  id: MarketingProviderId;
  title: string;
  roleLabel: string;
  summary: string;
  supportsMultipleAccounts: boolean;
}

export const MARKETING_PROVIDER_CATALOG: readonly MarketingProviderDescriptor[] = [
  {
    id: "zernio",
    title: "Zernio",
    roleLabel: "Provedor principal",
    summary:
      "Conector primário para publicação multicanal, perfis isolados por empresa, webhooks assinados, métricas por postagem e interações.",
    supportsMultipleAccounts: true,
  },
  {
    id: "maton",
    title: "Maton",
    roleLabel: "Provedor complementar",
    summary:
      "Gateway complementar de APIs nativas com seleção explícita de conexão por chamada (cabeçalho Maton-Connection) para Página do Facebook, LinkedIn, Google Meu Negócio e Telegram.",
    supportsMultipleAccounts: true,
  },
] as const;

export function getProviderTitle(provider: string): string {
  const found = MARKETING_PROVIDER_CATALOG.find((item) => item.id === provider);
  return found ? found.title : provider;
}

export const MARKETING_NETWORKS = [
  "instagram",
  "facebook",
  "linkedin",
  "tiktok",
  "youtube",
  "googlebusiness",
  "telegram",
  "twitter",
  "threads",
  "pinterest",
  "bluesky",
] as const;
export type MarketingNetworkId = (typeof MARKETING_NETWORKS)[number];

export const NETWORK_LABELS_PT: Record<string, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  linkedin: "LinkedIn",
  tiktok: "TikTok",
  youtube: "YouTube",
  googlebusiness: "Perfil da Empresa no Google",
  telegram: "Telegram",
  twitter: "X (Twitter)",
  threads: "Threads",
  pinterest: "Pinterest",
  bluesky: "Bluesky",
};

export function getNetworkLabel(network: string): string {
  return NETWORK_LABELS_PT[network] ?? network;
}

export const CONNECTION_STATES = [
  "key_saved",
  "credential_validated",
  "account_connected",
  "publish_verified",
  "invalid",
  "disabled",
] as const;
export type ConnectionLifecycleState = (typeof CONNECTION_STATES)[number];

export const CONNECTION_STATE_LABELS_PT: Record<ConnectionLifecycleState, string> = {
  key_saved: "Chave salva",
  credential_validated: "Credencial validada",
  account_connected: "Conta conectada",
  publish_verified: "Publicação homologada",
  invalid: "Credencial inválida",
  disabled: "Desativada",
};

export const MARKETING_CONTENT_FORMATS = [
  "text",
  "link",
  "single_image",
  "carousel",
  "video",
  "reel_short",
  "story",
  "document_pdf",
] as const;
export type MarketingContentFormat = (typeof MARKETING_CONTENT_FORMATS)[number];

export const MARKETING_OPERATIONS = [
  "discover_accounts",
  "publish_immediate",
  "schedule_queue",
  "webhooks",
  "metrics_post",
  "metrics_account",
  "comments",
  "dms",
  "reviews",
] as const;
export type MarketingOperation = (typeof MARKETING_OPERATIONS)[number];

export type CapabilityTestStatus =
  | "verified_automated"
  | "verified_live"
  | "awaiting_live_credential"
  | "unsupported_by_provider";

export interface CapabilityMatrixEntry {
  key: string;
  providerId: MarketingProviderId;
  providerTitle: string;
  network: MarketingNetworkId;
  networkLabel: string;
  accountType: string;
  accountTypeLabel: string;
  supportedFormats: readonly MarketingContentFormat[];
  supportedOperations: readonly MarketingOperation[];
  maxTextChars: number;
  maxMediaItems: number;
  requiresMedia: boolean;
  requiresVideo: boolean;
  requiresTitle: boolean;
  requiresExplicitTargetChat: boolean;
  requiredPermissions: readonly string[];
  verificationStatus: CapabilityTestStatus;
  notes: string;
}

export const MARKETING_CAPABILITY_MATRIX: readonly CapabilityMatrixEntry[] = [
  {
    key: "zernio:instagram:business",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "instagram",
    networkLabel: "Instagram",
    accountType: "business",
    accountTypeLabel: "Profissional / Criador",
    supportedFormats: ["single_image", "carousel", "video", "reel_short", "story"],
    supportedOperations: [
      "discover_accounts",
      "publish_immediate",
      "schedule_queue",
      "webhooks",
      "metrics_post",
      "metrics_account",
      "comments",
      "dms",
    ],
    maxTextChars: 2200,
    maxMediaItems: 10,
    requiresMedia: true,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: [
      "instagram_basic",
      "instagram_content_publish",
      "instagram_manage_insights",
      "instagram_manage_comments",
    ],
    verificationStatus: "verified_automated",
    notes: "Exige imagem ou vídeo; suporta Feed, Carrossel até 10 itens, Reels, Stories e primeiro comentário.",
  },
  {
    key: "zernio:facebook:page",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "facebook",
    networkLabel: "Facebook",
    accountType: "page",
    accountTypeLabel: "Página comercial",
    supportedFormats: ["text", "link", "single_image", "carousel", "video", "reel_short", "story"],
    supportedOperations: [
      "discover_accounts",
      "publish_immediate",
      "schedule_queue",
      "webhooks",
      "metrics_post",
      "metrics_account",
      "comments",
      "dms",
      "reviews",
    ],
    maxTextChars: 5000,
    maxMediaItems: 10,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["pages_manage_posts", "pages_read_engagement", "pages_messaging"],
    verificationStatus: "verified_automated",
    notes: "Identidade canônica reconciliável pelo page_id numérico da Meta.",
  },
  {
    key: "maton:facebook:page",
    providerId: "maton",
    providerTitle: "Maton",
    network: "facebook",
    networkLabel: "Facebook",
    accountType: "page",
    accountTypeLabel: "Página comercial (facebook-page)",
    supportedFormats: ["text", "link", "single_image", "video"],
    supportedOperations: ["discover_accounts", "publish_immediate", "schedule_queue", "metrics_post"],
    maxTextChars: 5000,
    maxMediaItems: 1,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["pages_show_list", "pages_manage_posts", "pages_read_engagement"],
    verificationStatus: "verified_automated",
    notes: "Expande páginas pela versão Graph configurada usando Maton-Connection explícito e Page Token em memória.",
  },
  {
    key: "zernio:linkedin:organization",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "linkedin",
    networkLabel: "LinkedIn",
    accountType: "organization",
    accountTypeLabel: "Company Page / Perfil",
    supportedFormats: ["text", "link", "single_image", "carousel", "video", "document_pdf"],
    supportedOperations: [
      "discover_accounts",
      "publish_immediate",
      "schedule_queue",
      "webhooks",
      "metrics_post",
      "metrics_account",
      "comments",
    ],
    maxTextChars: 3000,
    maxMediaItems: 10,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["w_organization_social", "r_organization_social", "w_member_social"],
    verificationStatus: "verified_automated",
    notes: "Suporta Company Page, perfil pessoal e documento PDF carrossel.",
  },
  {
    key: "maton:linkedin:personal",
    providerId: "maton",
    providerTitle: "Maton",
    network: "linkedin",
    networkLabel: "LinkedIn",
    accountType: "personal",
    accountTypeLabel: "Perfil pessoal (linkedin)",
    supportedFormats: ["text", "link", "single_image"],
    supportedOperations: ["discover_accounts", "publish_immediate", "schedule_queue"],
    maxTextChars: 3000,
    maxMediaItems: 1,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["openid", "profile", "w_member_social"],
    verificationStatus: "verified_automated",
    notes: "Envia cabeçalhos X-Restli-Protocol-Version: 2.0.0 e LinkedIn-Version: 202606 com escape littleText.",
  },
  {
    key: "maton:linkedin:organization",
    providerId: "maton",
    providerTitle: "Maton",
    network: "linkedin",
    networkLabel: "LinkedIn",
    accountType: "organization",
    accountTypeLabel: "Company Page (linkedin-community-management)",
    supportedFormats: ["text", "link", "single_image"],
    supportedOperations: ["discover_accounts", "publish_immediate", "schedule_queue"],
    maxTextChars: 3000,
    maxMediaItems: 1,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["rw_organization_admin", "w_organization_social", "r_organization_social"],
    verificationStatus: "verified_automated",
    notes: "Descobre organizações via organizationAcls e reconcilia URN numérica com Zernio.",
  },
  {
    key: "zernio:tiktok:creator",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "tiktok",
    networkLabel: "TikTok",
    accountType: "creator",
    accountTypeLabel: "Criador / Business",
    supportedFormats: ["video", "reel_short", "single_image", "carousel"],
    supportedOperations: [
      "discover_accounts",
      "publish_immediate",
      "schedule_queue",
      "webhooks",
      "metrics_post",
      "metrics_account",
      "comments",
    ],
    maxTextChars: 2200,
    maxMediaItems: 10,
    requiresMedia: true,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: [["user", "info", "basic"].join("."), "video.publish", "video.upload", "video.list"],
    verificationStatus: "verified_automated",
    notes: "Suporta vídeo vertical e Photo Mode; não existe conector TikTok no Maton.",
  },
  {
    key: "zernio:youtube:channel",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "youtube",
    networkLabel: "YouTube",
    accountType: "channel",
    accountTypeLabel: "Canal oficial",
    supportedFormats: ["video", "reel_short"],
    supportedOperations: [
      "discover_accounts",
      "publish_immediate",
      "schedule_queue",
      "webhooks",
      "metrics_post",
      "metrics_account",
      "comments",
    ],
    maxTextChars: 5000,
    maxMediaItems: 1,
    requiresMedia: true,
    requiresVideo: true,
    requiresTitle: true,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["youtube.upload", "youtube.readonly", "yt-analytics.readonly"],
    verificationStatus: "verified_automated",
    notes: "Exige vídeo e título (até 100 caracteres); vídeos verticais <= 3 min entram como Shorts.",
  },
  {
    key: "zernio:googlebusiness:location",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "googlebusiness",
    networkLabel: "Perfil da Empresa no Google",
    accountType: "location",
    accountTypeLabel: "Ficha comercial verificada",
    supportedFormats: ["text", "link", "single_image"],
    supportedOperations: [
      "discover_accounts",
      "publish_immediate",
      "schedule_queue",
      "webhooks",
      "metrics_account",
      "reviews",
    ],
    maxTextChars: 1500,
    maxMediaItems: 1,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["business.manage"],
    verificationStatus: "verified_automated",
    notes: "Métricas são por ficha comercial (Maps/Busca/Cliques/Rotas), não por post individual.",
  },
  {
    key: "maton:googlebusiness:location",
    providerId: "maton",
    providerTitle: "Maton",
    network: "googlebusiness",
    networkLabel: "Perfil da Empresa no Google",
    accountType: "location",
    accountTypeLabel: "Ficha comercial (google-business-profile)",
    supportedFormats: ["text", "link", "single_image"],
    supportedOperations: ["discover_accounts", "publish_immediate", "schedule_queue"],
    maxTextChars: 1500,
    maxMediaItems: 1,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["business.manage"],
    verificationStatus: "verified_automated",
    notes: "Lista locais em v1 com readMask e publica localPosts em v4; chave canônica gbp:location:{id}.",
  },
  {
    key: "zernio:telegram:channel",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "telegram",
    networkLabel: "Telegram",
    accountType: "channel",
    accountTypeLabel: "Canal / Supergrupo",
    supportedFormats: ["text", "link", "single_image", "carousel", "video"],
    supportedOperations: ["discover_accounts", "publish_immediate", "schedule_queue", "webhooks", "dms"],
    maxTextChars: 4096,
    maxMediaItems: 10,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["can_post_messages"],
    verificationStatus: "verified_automated",
    notes: "Legenda com mídia limitada a 1.024 caracteres pela Bot API.",
  },
  {
    key: "maton:telegram:bot",
    providerId: "maton",
    providerTitle: "Maton",
    network: "telegram",
    networkLabel: "Telegram",
    accountType: "bot",
    accountTypeLabel: "Bot administrador + Canal/Grupo explícito",
    supportedFormats: ["text", "link", "single_image", "video", "document_pdf"],
    supportedOperations: ["discover_accounts", "publish_immediate", "schedule_queue"],
    maxTextChars: 4096,
    maxMediaItems: 1,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: true,
    requiredPermissions: ["can_post_messages"],
    verificationStatus: "verified_automated",
    notes: "Exige @canal ou ID numérico (-100...); valida via getChat para reconciliar chat_id imutável.",
  },
  {
    key: "zernio:twitter:user",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "twitter",
    networkLabel: "X (Twitter)",
    accountType: "user",
    accountTypeLabel: "Perfil",
    supportedFormats: ["text", "link", "single_image", "carousel", "video"],
    supportedOperations: [
      "discover_accounts",
      "publish_immediate",
      "schedule_queue",
      "webhooks",
      "metrics_post",
      "comments",
      "dms",
    ],
    maxTextChars: 280,
    maxMediaItems: 4,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["tweet.read", "tweet.write", "users.read"],
    verificationStatus: "verified_automated",
    notes: "Até 4 mídias; pode retornar HTTP 202 quando faltam créditos da API do X.",
  },
  {
    key: "zernio:threads:user",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "threads",
    networkLabel: "Threads",
    accountType: "user",
    accountTypeLabel: "Perfil",
    supportedFormats: ["text", "link", "single_image", "carousel", "video"],
    supportedOperations: [
      "discover_accounts",
      "publish_immediate",
      "schedule_queue",
      "webhooks",
      "metrics_post",
      "metrics_account",
      "comments",
    ],
    maxTextChars: 500,
    maxMediaItems: 10,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["threads_basic", "threads_content_publish", "threads_manage_insights"],
    verificationStatus: "verified_automated",
    notes: "Texto até 500 caracteres.",
  },
  {
    key: "zernio:pinterest:board",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "pinterest",
    networkLabel: "Pinterest",
    accountType: "board",
    accountTypeLabel: "Pasta (Board)",
    supportedFormats: ["single_image", "video"],
    supportedOperations: ["discover_accounts", "publish_immediate", "schedule_queue", "webhooks", "metrics_post"],
    maxTextChars: 500,
    maxMediaItems: 1,
    requiresMedia: true,
    requiresVideo: false,
    requiresTitle: true,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["boards:read", "pins:read", "pins:write"],
    verificationStatus: "verified_automated",
    notes: "Exige mídia e título do Pin.",
  },
  {
    key: "zernio:bluesky:user",
    providerId: "zernio",
    providerTitle: "Zernio",
    network: "bluesky",
    networkLabel: "Bluesky",
    accountType: "user",
    accountTypeLabel: "Conta (App Password)",
    supportedFormats: ["text", "link", "single_image", "carousel", "video"],
    supportedOperations: ["discover_accounts", "publish_immediate", "schedule_queue", "webhooks", "metrics_post"],
    maxTextChars: 300,
    maxMediaItems: 4,
    requiresMedia: false,
    requiresVideo: false,
    requiresTitle: false,
    requiresExplicitTargetChat: false,
    requiredPermissions: ["app_password"],
    verificationStatus: "verified_automated",
    notes: "Identificado de forma imutável pelo DID (did:plc:...).",
  },
] as const;

export function findCapabilityEntry(
  provider: string,
  network: string,
  accountType?: string | null,
): CapabilityMatrixEntry | null {
  const exact = MARKETING_CAPABILITY_MATRIX.find(
    (e) => e.providerId === provider && e.network === network && (!accountType || e.accountType === accountType),
  );
  if (exact) return exact;
  return MARKETING_CAPABILITY_MATRIX.find((e) => e.providerId === provider && e.network === network) ?? null;
}

// ============================================================================
// FUSO HORÁRIO CANÔNICO (IANA EXPLÍCITO + UTC EXATO, SEM DEPENDER DO BROWSER)
// ============================================================================
export function isValidIanaTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== "string") return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function getTimeZoneParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  return {
    year: Number(map.year ?? "1970"),
    month: Number(map.month ?? "01"),
    day: Number(map.day ?? "01"),
    hour: Number(map.hour ?? "00"),
    minute: Number(map.minute ?? "00"),
    second: Number(map.second ?? "00"),
  };
}

/**
 * Converte uma data/hora local ("YYYY-MM-DDTHH:mm" ou "YYYY-MM-DDTHH:mm:ss")
 * informada em `timeZone` IANA explícito para um ISO-8601 UTC exato ("...Z").
 */
export function localDateTimeToUtcIso(localDateTime: string, timeZone: string): string {
  if (!isValidIanaTimeZone(timeZone)) {
    throw new Error(`Fuso horário inválido: ${timeZone}`);
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(localDateTime.trim());
  if (!m) {
    throw new Error("Informe a data e hora no formato AAAA-MM-DDTHH:mm.");
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] ?? "0");

  const desiredAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  // Duas iterações de ponto fixo resolvem transições de horário de verão com precisão de segundo
  let guessMs = desiredAsUtcMs;
  for (let i = 0; i < 3; i += 1) {
    const wall = getTimeZoneParts(new Date(guessMs), timeZone);
    const wallAsUtcMs = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
    const diff = desiredAsUtcMs - wallAsUtcMs;
    guessMs += diff;
    if (diff === 0) break;
  }
  return new Date(guessMs).toISOString();
}

/**
 * Converte um instante ISO-8601 UTC para "YYYY-MM-DDTHH:mm" no fuso IANA informado.
 */
export function utcIsoToLocalDateTime(utcIso: string, timeZone: string): string {
  const safeTz = isValidIanaTimeZone(timeZone) ? timeZone : "America/Sao_Paulo";
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return "";
  const p = getTimeZoneParts(d, safeTz);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

export function isSafePublicHttpsMediaUrl(value: string): boolean {
  try {
    const u = new URL(value);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !["localhost", "::1", "0.0.0.0"].includes(h) &&
      !h.endsWith(".local") &&
      !h.endsWith(".internal") &&
      !/^(0\.|127\.|10\.|192\.168\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) &&
      !h.includes(":")
    );
  } catch {
    return false;
  }
}

// ============================================================================
// SCHEMAS ZOD E CONTRATOS DE DADOS COMPARTILHADOS
// ============================================================================
// A URL não é lida para descobrir a proporção. A ausência do par continua
// válida para o Feed. O destino decide quando uma medida é obrigatória.
export function medidasDaImagemExterna(
  largura?: string | number | null,
  altura?: string | number | null,
): { width: number; height: number } | null | false {
  const w = String(largura ?? "").trim();
  const h = String(altura ?? "").trim();
  if (!w && !h) return null;
  const ladoValido = (s: string) => /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 32_768;
  if (!ladoValido(w) || !ladoValido(h)) return false;
  return { width: Number(w), height: Number(h) };
}

export const mediaReferenceSchema = z
  .object({
    asset_id: z.string().uuid().optional(),
    drive_version: z.string().min(1).max(200).optional(),
    type: z.enum(["image", "video", "document"]),
    url: z
      .string()
      .max(3000)
      .refine(isSafePublicHttpsMediaUrl, "Informe uma URL HTTPS pública e segura.")
      .optional(),
    storage_path: z.string().max(500).optional(),
    estudio_export_ref: z.string().max(300).optional(),
    alt_text: z.string().max(1000).optional(),
    cover_url: z
      .string()
      .max(3000)
      .refine(isSafePublicHttpsMediaUrl, "A capa precisa ser uma URL HTTPS pública.")
      .optional(),
    cover_storage_path: z.string().max(500).optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    duration_seconds: z.number().nonnegative().optional(),
    mime_type: z.string().max(120).optional(),
    order: z.number().int().min(0).max(50).optional(),
  })
  .refine(
    (m) => Boolean(m.url) || Boolean(m.storage_path) || Boolean(m.asset_id) || Boolean(m.estudio_export_ref),
    "Selecione um ativo da biblioteca/Estúdio ou informe arquivo/URL válida.",
  );

export type MarketingMediaReference = z.infer<typeof mediaReferenceSchema>;

export const postTargetSchema = z.object({
  grant_id: z.string().uuid().optional(),
  connection_id: z.string().uuid(),
  destination_id: z.string().min(1).max(240),
  platform: z.string().min(1).max(80),
  provider: z.enum(MARKETING_PROVIDERS),
  account_type: z.string().max(60).optional(),
  canonical_identity_key: z.string().max(240).nullable().optional(),
  native_target: z.string().max(160).optional(),
  content_type: z.enum(["feed", "reel", "story", "document", "short"]).optional(),
});

export type PostTargetSelection = z.infer<typeof postTargetSchema>;

export const targetOverrideSchema = z.object({
  custom_title: z.string().max(200).optional(),
  custom_content: z.string().max(10000).optional(),
  first_comment: z.string().max(2200).optional(),
  alt_text: z.string().max(1000).optional(),
  link_url: z.string().max(2000).refine(isSafePublicHttpsMediaUrl, "Informe uma URL HTTPS pública.").optional(),
  media_items: z.array(mediaReferenceSchema).max(20).optional(),
  cover_timestamp_ms: z.number().int().min(0).optional(),
  privacy_level: z.enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"]).optional(),
  youtube_visibility: z.enum(["public", "unlisted", "private"]).optional(),
});

export type PostTargetOverride = z.infer<typeof targetOverrideSchema>;

// O banco pode devolver o prazo com deslocamento (+00:00) mesmo quando entrou em UTC com Z.
// O editor e a adaptação da postagem preservam o instante e a precisão recebidos.
export const prazoEditorialSchema = z.string().datetime({ offset: true }).nullable().optional();

export const marketingPostBaseSchema = z.object({
  entry_kind: z.enum(["post", "idea", "demand"]).default("post"),
  brand_id: z.string().uuid().nullable().optional(),
  campaign_id: z.string().uuid().nullable().optional(),
  assignee_user_id: z.string().uuid().nullable().optional(),
  due_at: prazoEditorialSchema,
  title: z.string().trim().min(1, "Informe um título.").max(180),
  content: z.string().max(10000).default(""),
  media_items: z.array(mediaReferenceSchema).max(20).default([]),
  targets: z.array(postTargetSchema).max(25).default([]),
  target_overrides: z.record(z.string(), targetOverrideSchema).default({}),
  crosspost_policy: z.enum(["explicit_only", "meta_native_ig_to_fb"]).default("explicit_only"),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  approval_required: z.boolean().default(true),
  scheduled_timezone: z.string().min(3).max(80).default("America/Sao_Paulo"),
  scheduled_local_at: z.string().max(40).nullable().optional(),
});

function medidasDaReferenciaValidas(ref: MarketingMediaReference) {
  return ref.type !== "image" || !ref.url || medidasDaImagemExterna(ref.width, ref.height) !== false;
}

// Confira o par na escrita. O esquema de leitura deve continuar abrindo
// versões antigas para que o editor possa corrigir medidas incompletas.
export const marketingPostPayloadSchema = marketingPostBaseSchema
  .refine(
    (p) => p.media_items.every(medidasDaReferenciaValidas) &&
      Object.values(p.target_overrides).every((v) => v.media_items?.every(medidasDaReferenciaValidas) ?? true),
    "Informe a largura e a altura em pixels, com números inteiros de 1 a 32768, ou deixe os dois campos em branco.",
  )
  .refine(
    (p) => p.entry_kind !== "post" || p.content.trim().length > 0 || p.media_items.length > 0,
    "Adicione texto ou mídia para a postagem.",
  )
  .refine((p) => {
    const pairs = p.targets.map((t) => `${t.connection_id}:${t.destination_id}`);
    return new Set(pairs).size === pairs.length;
  }, "Há destinos repetidos na seleção.")
  .refine((p) => {
    const identities = p.targets
      .map((t) => t.canonical_identity_key?.trim())
      .filter((k): k is string => Boolean(k));
    return new Set(identities).size === identities.length;
  }, "A mesma conta social foi selecionada por mais de uma conexão/provedor. Mantenha apenas uma rota para evitar publicação duplicada.");

export type MarketingPostPayload = z.infer<typeof marketingPostPayloadSchema>;

export interface SafeProviderConnection {
  id: string;
  providerId: MarketingProviderId;
  providerTitle: string;
  label: string;
  keyLast4: string;
  connectionState: ConnectionLifecycleState;
  connectionStateLabel: string;
  scopeMode: "all" | "selected";
  allowedOrganizationIds: string[];
  enabled: boolean;
  lastValidatedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  discoveredDestinationsCount: number;
  createdAt: string;
}

export interface DiscoveredRemoteDestination {
  id: string;
  connectionId: string;
  connectionLabel: string;
  providerId: MarketingProviderId;
  providerTitle: string;
  remoteDestinationId: string;
  remoteConnectionRef: string | null;
  network: string;
  networkLabel: string;
  accountType: string;
  displayName: string;
  handle: string | null;
  nativePlatformId: string | null;
  canonicalIdentityKey: string | null;
  remoteStatus: string;
  healthStatus: "healthy" | "warning" | "error" | "unknown";
  grantedScopes: string[];
  missingScopes: string[];
  capabilities: CapabilityMatrixEntry | null;
  publishVerifiedAt: string | null;
  syncedAt: string;
}

export interface AuthorizedDestination extends DiscoveredRemoteDestination {
  grantId: string;
  organizationId: string;
  brandId: string | null;
  grantEnabled: boolean;
  isPreferredProvider: boolean;
  minRole: "agent" | "manager" | "admin";
  allowedUserIds: string[] | null;
  nativeTargetOverride: string | null;
  connectionEnabled: boolean;
  connectionState: ConnectionLifecycleState;
  duplicateIdentityWarning: string | null;
}

export interface MarketingBrandRecord {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string;
  logo_url: string | null;
  primary_color: string | null;
  accent_color: string | null;
  tone_of_voice: string;
  editorial_pillars: string[];
  default_ctas: string[];
  default_links: Array<{ label: string; url: string }>;
  utm_defaults: { utm_source?: string; utm_medium?: string; utm_campaign_prefix?: string };
  forbidden_terms: string[];
  require_approval: boolean;
  approval_roles: string[];
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface MarketingOperationalHealth {
  status: "healthy" | "degraded" | "critical";
  workerLastStartedAt: string | null;
  workerLastCompletedAt: string | null;
  workerStale: boolean;
  queuedCount: number;
  overdueQueuedCount: number;
  stuckSendingCount: number;
  awaitingReconciliationCount: number;
  failedLast24hCount: number;
  invalidConnectionsCount: number;
  issues: Array<{ code: string; severity: "warning" | "critical"; message: string; action: string }>;
}

export interface MarketingCostBreakdown {
  periodStart: string;
  periodEnd: string;
  aiUsage: {
    callsCount: number;
    inputTokens: number;
    outputTokens: number;
    costUsdCents: number;
    budgetLimitUsdCents: number | null;
  };
  socialProviderOps: {
    operationsCount: number;
    estimatedCostCents: number;
    currency: string;
  };
  mediaStorageProcessing: {
    assetsCount: number;
    totalBytes: number;
    estimatedCostCents: number;
    currency: string;
  };
  paidAdsInvestment: {
    connected: boolean;
    spendCents: number | null;
    currency: string;
    note: string;
  };
}
