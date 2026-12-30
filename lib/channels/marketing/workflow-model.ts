import { z } from "zod";

import { impedimentoDaPagina } from "./facebook-formatos";
import { impedimentoDeVideosInstagram } from "./instagram-imagens";

import {
  findCapabilityEntry,
  isSafePublicHttpsMediaUrl,
  isValidIanaTimeZone,
  localDateTimeToUtcIso,
  MARKETING_CAPABILITY_MATRIX,
  MARKETING_PROVIDERS,
  prazoEditorialSchema,
  targetOverrideSchema,
  utcIsoToLocalDateTime,
  type CapabilityMatrixEntry,
  type MarketingMediaReference,
  type PostTargetOverride,
} from "./contracts";

export function publicMediaUrl(value: string): boolean {
  return isSafePublicHttpsMediaUrl(value);
}

export const mediaItemSchema = z
  .object({
    asset_id: z.string().uuid().optional(),
    drive_version: z.string().min(1).max(200).optional(),
    type: z.enum(["image", "video", "document"]),
    url: z.string().max(3000).refine(publicMediaUrl, "Informe uma URL HTTPS pública.").optional(),
    storage_path: z.string().max(500).optional(),
    estudio_export_ref: z.string().max(300).optional(),
    alt_text: z.string().max(1000).optional(),
    cover_url: z
      .string()
      .max(3000)
      .refine(publicMediaUrl, "A capa precisa ser uma URL HTTPS pública.")
      .optional(),
    cover_storage_path: z.string().max(500).optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    duration_seconds: z.number().nonnegative().optional(),
    mime_type: z.string().max(120).optional(),
    order: z.number().int().min(0).max(50).optional(),
  })
  .refine(
    (m) =>
      Boolean(m.url) ||
      Boolean(m.storage_path) ||
      Boolean(m.asset_id) ||
      Boolean(m.estudio_export_ref),
    "Escolha arquivo, ativo da biblioteca/Estúdio ou URL para a mídia.",
  );

export const targetSchema = z.object({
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

export type WorkflowTarget = z.infer<typeof targetSchema>;

export const draftSchema = z
  .object({
    entry_kind: z.enum(["post", "idea", "demand"]).optional(),
    brand_id: z.string().uuid().nullable().optional(),
    campaign_id: z.string().uuid().nullable().optional(),
    assignee_user_id: z.string().uuid().nullable().optional(),
    due_at: prazoEditorialSchema,
    title: z.string().trim().min(1).max(180),
    content: z.string().max(10000),
    media_items: z.array(mediaItemSchema).max(20),
    targets: z.array(targetSchema).max(25),
    target_overrides: z.record(z.string(), targetOverrideSchema).optional(),
    crosspost_policy: z.enum(["explicit_only", "meta_native_ig_to_fb"]).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    approval_required: z.boolean().optional(),
    scheduled_timezone: z.string().min(3).max(80).optional(),
    scheduled_local_at: z.string().max(40).nullable().optional(),
  })
  .refine(
    (p) =>
      (p.entry_kind && p.entry_kind !== "post") ||
      p.content.trim().length > 0 ||
      p.media_items.length > 0,
    "Adicione texto ou mídia.",
  )
  .refine(
    (p) =>
      new Set(p.targets.map((t) => `${t.connection_id}:${t.destination_id}`)).size ===
      p.targets.length,
    "Há destinos repetidos.",
  )
  .refine((p) => {
    const identities = p.targets
      .map((t) => t.canonical_identity_key?.trim())
      .filter((k): k is string => Boolean(k));
    return new Set(identities).size === identities.length;
  }, "A mesma conta social foi selecionada por mais de uma rota/provedor.");

export type MarketingDraft = z.infer<typeof draftSchema>;

export interface WorkflowPost extends MarketingDraft {
  id: string;
  organization_id: string;
  revision: number;
  approved_revision: number | null;
  status: string;
  scheduled_for: string | null;
  created_at: string;
  updated_at: string;
}

export interface Delivery {
  created_at: string;
  id: string;
  organization_id: string;
  post_id: string;
  revision: number;
  connection_id: string;
  destination_id: string;
  platform: string;
  provider: string;
  status: string;
  remote_id: string | null;
  permalink: string | null;
  error: string | null;
  metrics: Record<string, number | null> | null;
  metrics_at: string | null;
  started_at?: string | null;
  next_attempt_at?: string | null;
  scheduled_for?: string | null;
  submitted_at?: string | null;
  confirmed_at?: string | null;
  last_checked_at?: string | null;
  canonical_identity_key?: string | null;
  logical_dispatch_key?: string | null;
  attempt_count?: number;
  poll_count?: number;
  error_code?: string | null;
  provider_payload?: Record<string, unknown> | null;
  scheduled_by?: string | null;
  claimed_from_status?: string | null;
  updated_at?: string;
}

export interface EffectiveTargetPayload {
  title: string;
  content: string;
  mediaItems: MarketingMediaReference[];
  firstComment: string | null;
  altText: string | null;
  linkUrl: string | null;
  coverTimestampMs: number | null;
  privacyLevel: PostTargetOverride["privacy_level"] | null;
  youtubeVisibility: PostTargetOverride["youtube_visibility"] | null;
  contentType: WorkflowTarget["content_type"] | null;
  capability: CapabilityMatrixEntry | null;
}

export function resolveTargetOverride(
  draft: Pick<MarketingDraft, "target_overrides">,
  target: Pick<WorkflowTarget, "connection_id" | "destination_id" | "platform">,
): PostTargetOverride | undefined {
  const map = draft.target_overrides;
  if (!map) return undefined;
  return (
    map[`${target.connection_id}:${target.destination_id}`] ??
    map[target.destination_id] ??
    map[target.platform]
  );
}

export function resolveEffectiveTargetPayload(
  draft: MarketingDraft,
  target: WorkflowTarget,
): EffectiveTargetPayload {
  const ov = resolveTargetOverride(draft, target);
  const title = ov?.custom_title?.trim() ? ov.custom_title.trim() : draft.title;
  const content = ov?.custom_content !== undefined ? ov.custom_content : draft.content;
  const mediaItems = (
    ov?.media_items && ov.media_items.length > 0 ? ov.media_items : draft.media_items
  ) as MarketingMediaReference[];

  return {
    title,
    content,
    mediaItems,
    firstComment: ov?.first_comment?.trim() ? ov.first_comment.trim() : null,
    altText: ov?.alt_text?.trim() ? ov.alt_text.trim() : null,
    linkUrl: ov?.link_url?.trim() ? ov.link_url.trim() : null,
    coverTimestampMs: ov?.cover_timestamp_ms ?? null,
    privacyLevel: ov?.privacy_level ?? null,
    youtubeVisibility: ov?.youtube_visibility ?? null,
    contentType: target.content_type ?? null,
    capability: findCapabilityEntry(target.provider, target.platform, target.account_type),
  };
}

export interface CrosspostValidationResult {
  allowed: boolean;
  warning: string | null;
  blockingReason: string | null;
}

export function inspectCrosspostPolicy(
  targets: readonly Pick<WorkflowTarget, "platform" | "provider">[],
  crosspostPolicy: "explicit_only" | "meta_native_ig_to_fb" = "explicit_only",
): CrosspostValidationResult {
  const hasInstagram = targets.some((t) => t.platform === "instagram");
  const hasFacebook = targets.some((t) => t.platform === "facebook");

  if (crosspostPolicy === "meta_native_ig_to_fb") {
    if (hasInstagram && hasFacebook) {
      return {
        allowed: false,
        warning: null,
        blockingReason:
          "A política de crosspost nativo da Meta (Instagram → Facebook) está ativa e uma Página do Facebook também foi marcada como destino explícito. Escolha apenas um dos caminhos para evitar publicação duplicada no Facebook.",
      };
    }
    if (!hasInstagram) {
      return {
        allowed: false,
        warning: null,
        blockingReason:
          "A política de crosspost nativo da Meta exige uma conta do Instagram selecionada no envio.",
      };
    }
    return {
      allowed: true,
      warning:
        "O compartilhamento automático do Instagram para o Facebook está marcado como ativo na Meta; não adicione a Página do Facebook separadamente.",
      blockingReason: null,
    };
  }

  if (hasInstagram && hasFacebook) {
    return {
      allowed: true,
      warning:
        "Instagram e Facebook serão publicados explicitamente pela fila. Certifique-se de que o compartilhamento automático nativo do Instagram para o Facebook esteja desativado no aplicativo da Meta.",
      blockingReason: null,
    };
  }

  return { allowed: true, warning: null, blockingReason: null };
}

export function resolveScheduledTimeToUtc(input: {
  scheduledFor?: string | null;
  scheduledLocalAt?: string | null;
  timezone?: string | null;
}): {
  scheduledForUtc: string;
  scheduledTimezone: string;
  scheduledLocalAt: string;
} {
  const tz = input.timezone?.trim() || "America/Sao_Paulo";
  if (!isValidIanaTimeZone(tz)) {
    throw new Error(`Fuso horário IANA inválido: ${tz}`);
  }

  if (input.scheduledLocalAt && input.scheduledLocalAt.trim()) {
    const cleanLocal = input.scheduledLocalAt.trim();
    const utcIso = localDateTimeToUtcIso(cleanLocal, tz);
    return {
      scheduledForUtc: utcIso,
      scheduledTimezone: tz,
      scheduledLocalAt: utcIsoToLocalDateTime(utcIso, tz),
    };
  }

  if (input.scheduledFor && input.scheduledFor.trim()) {
    const raw = input.scheduledFor.trim();
    // Se vier sem offset/Z ("YYYY-MM-DDTHH:mm"), interpreta no fuso explícito informado
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(raw)) {
      const utcIso = localDateTimeToUtcIso(raw, tz);
      return {
        scheduledForUtc: utcIso,
        scheduledTimezone: tz,
        scheduledLocalAt: utcIsoToLocalDateTime(utcIso, tz),
      };
    }
    const parsedMs = Date.parse(raw);
    if (Number.isNaN(parsedMs)) {
      throw new Error("Data e hora de agendamento inválidas.");
    }
    const utcIso = new Date(parsedMs).toISOString();
    return {
      scheduledForUtc: utcIso,
      scheduledTimezone: tz,
      scheduledLocalAt: utcIsoToLocalDateTime(utcIso, tz),
    };
  }

  const nowIso = new Date().toISOString();
  return {
    scheduledForUtc: nowIso,
    scheduledTimezone: tz,
    scheduledLocalAt: utcIsoToLocalDateTime(nowIso, tz),
  };
}

export function validateDeliveryFormat(p: MarketingDraft): void {
  const crosspost = inspectCrosspostPolicy(p.targets, p.crosspost_policy ?? "explicit_only");
  if (!crosspost.allowed && crosspost.blockingReason) {
    throw new Error(crosspost.blockingReason);
  }

  const seenIdentities = new Set<string>();
  for (const t of p.targets) {
    const key = t.canonical_identity_key?.trim();
    if (key) {
      if (seenIdentities.has(key)) {
        throw new Error(
          `A mesma conta social (${key}) foi selecionada mais de uma vez neste envio. Mantenha apenas uma conexão para evitar publicação duplicada.`,
        );
      }
      seenIdentities.add(key);
    }
  }

  for (const t of p.targets) {
    const effective = resolveEffectiveTargetPayload(p, t);
    const cap =
      effective.capability ??
      MARKETING_CAPABILITY_MATRIX.find(
        (entry) => entry.providerId === t.provider && entry.network === t.platform,
      ) ??
      null;

    if (!cap) {
      if (t.provider === "maton") {
        throw new Error(
          `Maton não possui adaptador homologado para ${t.platform}. Use Zernio para esta rede ou formato.`,
        );
      }
      throw new Error(`Combinação de provedor e rede não suportada (${t.provider}/${t.platform}).`);
    }

    if (t.platform === "instagram" && t.provider === "zernio") {
      const motivo = impedimentoDeVideosInstagram(effective);
      if (motivo) throw new Error(motivo);
    }

    if (t.platform === "facebook" && t.provider === "zernio") {
      const motivo = impedimentoDaPagina(t, effective);
      if (motivo) throw new Error(motivo);
    }

    if (t.provider === "maton") {
      if (t.platform === "telegram") {
        const subTarget =
          t.native_target?.trim() ||
          (t.destination_id.startsWith("maton:telegram:")
            ? t.destination_id.split(":").slice(3).join(":")
            : "");
        if (!subTarget || !/^(@[A-Za-z0-9_]{4,}|-?\d+)$/.test(subTarget)) {
          throw new Error(
            "Maton no Telegram exige informar explicitamente o @canal ou chat_id numérico de destino.",
          );
        }
        const maxTelegramLen = effective.mediaItems.length > 0 ? 1024 : 4096;
        if (effective.mediaItems.length > 1 || effective.content.length > maxTelegramLen) {
          throw new Error(
            `Maton no Telegram suporta até 1 mídia e ${maxTelegramLen} caracteres por publicação.`,
          );
        }
      } else if (t.platform === "linkedin") {
        const hasOnlyOptionalSingleImage =
          effective.mediaItems.length === 0 ||
          (effective.mediaItems.length === 1 && effective.mediaItems[0]?.type === "image");
        if (!hasOnlyOptionalSingleImage) {
          throw new Error(
            "Maton no LinkedIn suporta texto, link ou imagem única. Use Zernio para carrossel, vídeo ou PDF.",
          );
        }
      } else if (t.platform === "facebook") {
        const validFbMedia =
          effective.mediaItems.length === 0 ||
          (effective.mediaItems.length === 1 &&
            (effective.mediaItems[0]?.type === "image" ||
              effective.mediaItems[0]?.type === "video"));
        if ((effective.contentType ?? "feed") !== "feed" || !validFbMedia) {
          throw new Error(
            "Maton no Facebook suporta texto, link, imagem única ou vídeo único. Use Zernio para carrossel, Reels ou Stories.",
          );
        }
      } else if (t.platform === "googlebusiness") {
        const validGbpMedia =
          effective.mediaItems.length === 0 ||
          (effective.mediaItems.length === 1 && effective.mediaItems[0]?.type === "image");
        if (!validGbpMedia) {
          throw new Error(
            "Maton no Perfil da Empresa no Google suporta texto, link ou foto única.",
          );
        }
      }
    }

    if (!effective.content.trim() && effective.mediaItems.length === 0 && !effective.linkUrl) {
      throw new Error(`${t.platform}: informe texto ou mídia para este destino.`);
    }

    if (cap.requiresMedia && effective.mediaItems.length === 0) {
      throw new Error(`${t.platform}: adicione uma mídia.`);
    }

    if (cap.requiresVideo && !effective.mediaItems.some((m) => m.type === "video")) {
      throw new Error(`${t.platform}: adicione um vídeo.`);
    }

    if (cap.requiresTitle && !effective.title.trim()) {
      throw new Error(`${t.platform}: informe um título para a publicação.`);
    }

    if (cap.maxMediaItems > 0 && effective.mediaItems.length > cap.maxMediaItems) {
      throw new Error(
        `${t.platform}: limite máximo de ${cap.maxMediaItems} arquivo(s) de mídia excedido.`,
      );
    }

    if (effective.content.length > cap.maxTextChars) {
      throw new Error(
        `${t.platform}: texto excede o limite de ${cap.maxTextChars} caracteres permitido pela rede.`,
      );
    }
  }
}

export function aggregateDeliveryStatus(states: string[]): string {
  if (states.length === 0) return "failed";
  if (
    states.some((s) =>
      ["queued", "preparing", "sending", "submitted", "awaiting_reconciliation"].includes(s),
    )
  ) {
    return "processing";
  }
  if (states.every((s) => s === "cancelled")) return "cancelled";

  const active = states.filter((s) => s !== "cancelled");
  if (active.some((s) => s === "unknown")) return "unknown";
  if (active.every((s) => s === "published")) return "published";
  if (active.some((s) => s === "published")) return "partial";
  return "failed";
}
