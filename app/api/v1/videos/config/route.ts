import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { origemLocalDosCabecalhos } from "@/lib/agenda/google/config";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { invalidarUsuario } from "@/lib/auth/cache-curto";
import { requireRole } from "@/lib/auth/require-role";
import { SocialError } from "@/lib/channels/social/client";
import {
  listarContasPublicacaoCrm,
  validarContasPublicacaoDaOrg,
  type EstadoContasPublicacaoCrm,
} from "@/lib/channels/social/publicacao";
import { mascara } from "@/lib/escalacao/aviso-ao-suporte";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  CAMINHO_CALLBACK_DRIVE,
  configuracaoOAuthDrive,
  temDriveConectadoViaMaton,
} from "@/lib/video-approval/google-drive";
import { extrairFolderIdDoDrive } from "@/lib/video-approval/schedule";
import {
  DEFAULT_COVER_TIMESTAMP_MS,
  DEFAULT_PUBLISH_SLOTS,
  tiktokOptionsSchema,
  updateDriveConfigSchema,
  type SocialDriveSourcePublic,
  type VideoTargetAccount,
} from "@/lib/video-approval/types";

export const dynamic = "force-dynamic";

const SOURCE_PUBLIC_COLUMNS =
  "id, status, account_email, root_folder_id, root_folder_name, daily_limit, timezone, publish_slots, interleave_characters, default_targets, character_targets, default_tiktok_options, default_cover_timestamp_ms, auto_append_tracking_link, low_queue_alert_threshold, last_sync_at, last_sync_error";

function mapSourcePublic(row: Record<string, unknown> | null): SocialDriveSourcePublic | null {
  if (!row) return null;
  const parsedTiktok = tiktokOptionsSchema.safeParse(row.default_tiktok_options ?? {});
  return {
    id: String(row.id),
    status: (row.status as SocialDriveSourcePublic["status"]) ?? "disconnected",
    accountEmail: typeof row.account_email === "string" ? row.account_email : null,
    rootFolderId: typeof row.root_folder_id === "string" ? row.root_folder_id : null,
    rootFolderName: typeof row.root_folder_name === "string" ? row.root_folder_name : null,
    dailyLimit: typeof row.daily_limit === "number" ? row.daily_limit : 4,
    timezone:
      typeof row.timezone === "string" && row.timezone.trim().length > 0
        ? row.timezone
        : "America/Sao_Paulo",
    publishSlots:
      Array.isArray(row.publish_slots) && row.publish_slots.length > 0
        ? row.publish_slots.filter((s): s is string => typeof s === "string")
        : [...DEFAULT_PUBLISH_SLOTS],
    interleaveCharacters:
      typeof row.interleave_characters === "boolean" ? row.interleave_characters : true,
    defaultTargets: Array.isArray(row.default_targets)
      ? (row.default_targets as VideoTargetAccount[])
      : [],
    characterTargets:
      row.character_targets &&
        typeof row.character_targets === "object" &&
        !Array.isArray(row.character_targets)
        ? (row.character_targets as Record<string, VideoTargetAccount[]>)
        : {},
    defaultTiktokOptions: parsedTiktok.success
      ? parsedTiktok.data
      : tiktokOptionsSchema.parse({}),
    defaultCoverTimestampMs:
      typeof row.default_cover_timestamp_ms === "number"
        ? row.default_cover_timestamp_ms
        : DEFAULT_COVER_TIMESTAMP_MS,
    autoAppendTrackingLink:
      typeof row.auto_append_tracking_link === "boolean" ? row.auto_append_tracking_link : true,
    lowQueueAlertThreshold:
      typeof row.low_queue_alert_threshold === "number" ? row.low_queue_alert_threshold : 4,
    lastSyncAt: typeof row.last_sync_at === "string" ? row.last_sync_at : null,
    lastSyncError: typeof row.last_sync_error === "string" ? row.last_sync_error : null,
  };
}

const EMPTY_SOCIAL_ACCOUNTS: EstadoContasPublicacaoCrm = {
  configured: false,
  profileId: null,
  networks: [],
  accounts: [],
};

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_drive_sources",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const [oauthApp, sourceResult, socialAccounts, matonDriveConnected, memberResult] =
    await Promise.all([
      configuracaoOAuthDrive(origemLocalDosCabecalhos(req.headers) ?? undefined),
      admin
        .from("social_drive_sources")
        .select(SOURCE_PUBLIC_COLUMNS)
        .eq("organization_id", authz.org.orgId)
        .maybeSingle(),
      listarContasPublicacaoCrm(admin, authz.org.orgId).catch((err: unknown) => {
        logger.warn("video_approval.config: falha ao listar contas sociais", {
          requestId,
          organizationId: authz.org.orgId,
          error: err instanceof Error ? err.message : String(err),
        });
        return EMPTY_SOCIAL_ACCOUNTS;
      }),
      temDriveConectadoViaMaton(admin, authz.org.orgId),
      admin
        .from("user_organizations")
        .select("whatsapp_e164")
        .eq("organization_id", authz.org.orgId)
        .eq("user_id", authz.user.id)
        .is("revoked_at", null)
        .maybeSingle(),
    ]);

  if (sourceResult.error) {
    logger.error("video_approval.config: erro ao ler configuracao", {
      requestId,
      organizationId: authz.org.orgId,
      error: sourceResult.error.message,
    });
    return fail("internal_error", "Não foi possível carregar a configuração de vídeos.", 500, {
      requestId,
    });
  }

  const mappedSource = mapSourcePublic(sourceResult.data as Record<string, unknown> | null);
  const effectiveSource =
    mappedSource && mappedSource.status === "disconnected" && matonDriveConnected
      ? { ...mappedSource, status: "connected" as const }
      : mappedSource;

  const userWhatsappE164 =
    typeof (memberResult.data as { whatsapp_e164?: unknown } | null)?.whatsapp_e164 === "string"
      ? (memberResult.data as { whatsapp_e164: string }).whatsapp_e164
      : null;

  return ok(
    {
      googleOAuthConfigured: Boolean(oauthApp) || matonDriveConnected,
      callbackPath: CAMINHO_CALLBACK_DRIVE,
      source: effectiveSource,
      socialAccounts: socialAccounts.accounts,
      userWhatsappE164,
    },
    { requestId },
  );
}

export async function PUT(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_drive_sources",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const body = await req.json().catch(() => null);
  const parsed = updateDriveConfigSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Configuração de aprovação de vídeos inválida.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const data = parsed.data;
  const payload: Record<string, unknown> = {
    organization_id: authz.org.orgId,
    updated_at: new Date().toISOString(),
  };

  if (data.rootFolderInput !== undefined) {
    const trimmed = data.rootFolderInput.trim();
    if (!trimmed) {
      payload.root_folder_id = null;
    } else {
      const folderId = extrairFolderIdDoDrive(trimmed);
      if (!folderId) {
        return fail(
          "validation_failed",
          "Link ou ID de pasta do Google Drive inválido. Cole a URL da pasta ou o ID.",
          422,
          { requestId },
        );
      }
      payload.root_folder_id = folderId;
    }
  }

  if (data.rootFolderName !== undefined) {
    payload.root_folder_name = data.rootFolderName.trim() || null;
  }
  if (data.dailyLimit !== undefined) {
    payload.daily_limit = data.dailyLimit;
  }
  if (data.timezone !== undefined) {
    payload.timezone = data.timezone;
  }
  if (data.publishSlots !== undefined) {
    payload.publish_slots = data.publishSlots;
  }
  if (data.interleaveCharacters !== undefined) {
    payload.interleave_characters = data.interleaveCharacters;
  }
  if (data.defaultTargets !== undefined) {
    payload.default_targets = data.defaultTargets;
  }
  if (data.characterTargets !== undefined) {
    payload.character_targets = data.characterTargets;
  }
  if (data.defaultTiktokOptions !== undefined) {
    payload.default_tiktok_options = data.defaultTiktokOptions;
  }
  if (data.defaultCoverTimestampMs !== undefined) {
    payload.default_cover_timestamp_ms = data.defaultCoverTimestampMs;
  }
  if (data.autoAppendTrackingLink !== undefined) {
    payload.auto_append_tracking_link = data.autoAppendTrackingLink;
  }
  if (data.lowQueueAlertThreshold !== undefined) {
    payload.low_queue_alert_threshold = data.lowQueueAlertThreshold;
  }

  const admin = createAdminClient();

  const alvosParaValidar: VideoTargetAccount[] = [
    ...(data.defaultTargets ?? []),
    ...Object.values(data.characterTargets ?? {}).flat(),
  ];
  if (alvosParaValidar.length > 0) {
    try {
      await validarContasPublicacaoDaOrg(admin, authz.org.orgId, alvosParaValidar);
    } catch (erro) {
      if (erro instanceof SocialError) {
        if (erro.status === 403) {
          return fail("forbidden_tenant", erro.message, 403, { requestId });
        }
        if (erro.status === 422 || erro.status === 400) {
          return fail("validation_failed", erro.message, 422, { requestId });
        }
        if (erro.status === 429) {
          return fail("rate_limited", erro.message, 429, { requestId });
        }
        return fail("upstream_unavailable", erro.message, 502, { requestId });
      }
      logger.error("video_approval.config: erro ao validar contas sociais", {
        requestId,
        organizationId: authz.org.orgId,
        error: erro instanceof Error ? erro.message : String(erro),
      });
      return fail(
        "upstream_unavailable",
        "Não foi possível validar as contas sociais desta organização.",
        502,
        { requestId },
      );
    }
  }

  if (data.userWhatsappE164 !== undefined) {
    const rawTel = (data.userWhatsappE164 ?? "").trim();
    let normalizedE164: string | null = null;
    if (rawTel.length > 0) {
      const digits = rawTel.replace(/\D/g, "");
      const withCountry =
        digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
      const candidate = `+${withCountry}`;
      if (!/^\+[1-9][0-9]{7,14}$/.test(candidate)) {
        return fail(
          "validation_failed",
          "Número de WhatsApp inválido. Informe DDD + número (ex.: +5511999999999).",
          422,
          { requestId },
        );
      }

      const { data: ownChannels } = await admin
        .from("channel_sessions")
        .select("phone_number")
        .eq("organization_id", authz.org.orgId)
        .is("archived_at", null);

      const conflitoProprioCanal = ((ownChannels ?? []) as Array<{ phone_number: string | null }>).some(
        (ch) => {
          const chDigits = (ch.phone_number ?? "").replace(/\D/g, "");
          return chDigits.length >= 8 && chDigits === withCountry;
        },
      );
      if (conflitoProprioCanal) {
        return fail(
          "validation_failed",
          "Informe o seu WhatsApp pessoal da equipe (diferente do número conectado no atendimento da empresa).",
          422,
          { requestId },
        );
      }

      normalizedE164 = candidate;
    }

    // Sem resposta, a alteração do número pode ter sido gravada mesmo assim.
    let gravacao;
    invalidarUsuario(authz.user.id);
    try {
      gravacao = await admin
        .from("user_organizations")
        .update({ whatsapp_e164: normalizedE164 })
        .eq("organization_id", authz.org.orgId)
        .eq("user_id", authz.user.id)
        .is("revoked_at", null)
        .select("user_id")
        .maybeSingle();
    } finally {
      invalidarUsuario(authz.user.id);
      limparCacheDoNumeroInterno();
    }
    const { data: membro, error: memberErr } = gravacao;

    if (memberErr || membro?.user_id !== authz.user.id) {
      return fail(
        "internal_error",
        "Não foi possível atualizar seu WhatsApp de aprovação rápida.",
        500,
        { requestId },
      );
    }

    await audit({
      action: "team.whatsapp_updated",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "user_organizations",
      resourceId: authz.user.id,
      requestId,
      metadata: {
        has_whatsapp: Boolean(normalizedE164),
        masked_phone: normalizedE164 ? mascara(normalizedE164) : null,
      },
    });
  }
  const [existingRes, matonDriveConnected] = await Promise.all([
    admin
      .from("social_drive_sources")
      .select("status")
      .eq("organization_id", authz.org.orgId)
      .maybeSingle(),
    temDriveConectadoViaMaton(admin, authz.org.orgId),
  ]);
  const statusAtual = (existingRes.data as { status?: string } | null)?.status;
  if ((!statusAtual || statusAtual === "disconnected") && matonDriveConnected) {
    payload.status = "connected";
  }

  const { data: saved, error } = await admin
    .from("social_drive_sources")
    .upsert(payload, { onConflict: "organization_id" })
    .select(SOURCE_PUBLIC_COLUMNS)
    .single();

  if (error || !saved) {
    logger.error("video_approval.config: erro ao salvar configuracao", {
      requestId,
      organizationId: authz.org.orgId,
      error: error?.message ?? "sem_registro",
    });
    return fail("internal_error", "Não foi possível salvar a configuração.", 500, { requestId });
  }

  const savedRow = saved as Record<string, unknown>;
  const savedSourceId = String(savedRow.id);
  await audit({
    action: "video_approval.config_updated",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "social_drive_sources",
    resourceId: savedSourceId,
    requestId,
    metadata: {
      updated_fields: Object.keys(data),
      daily_limit: savedRow.daily_limit,
      has_root_folder: Boolean(savedRow.root_folder_id),
    },
  });

  return ok({ source: mapSourcePublic(savedRow) }, { requestId });
}
