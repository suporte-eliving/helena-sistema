import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { publicarVideoDaFila } from "@/lib/video-approval/publisher";
import {
  calcularProximosHorariosDaGrade,
  resolverContasDestino,
} from "@/lib/video-approval/schedule";
import {
  DEFAULT_PUBLISH_SLOTS,
  approveVideoSchema,
  type SocialPublishJobRecord,
  type SocialVideoQueueRecord,
  type VideoTargetAccount,
} from "@/lib/video-approval/types";

export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function POST(req: NextRequest, context: RouteContext) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_video_queue",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return fail("validation_failed", "Identificador de vídeo inválido.", 400, { requestId });
  }

  const rawBody = await req.json().catch(() => ({}));
  const parsed = approveVideoSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    return fail("validation_failed", "Dados de aprovação inválidos.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const input = parsed.data;
  const admin = createAdminClient();

  const [{ data: videoRow, error: videoError }, { data: sourceRow, error: sourceError }] =
    await Promise.all([
      admin
        .from("social_video_queue")
        .select("*")
        .eq("id", id)
        .eq("organization_id", authz.org.orgId)
        .maybeSingle(),
      admin
        .from("social_drive_sources")
        .select(
          "daily_limit, timezone, publish_slots, default_targets, character_targets",
        )
        .eq("organization_id", authz.org.orgId)
        .maybeSingle(),
    ]);

  if (videoError || sourceError) {
    logger.error("video_approval.approve: erro ao ler dados da aprovacao", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: videoError?.message ?? sourceError?.message,
    });
    return fail("internal_error", "Não foi possível carregar os dados para aprovação.", 500, {
      requestId,
    });
  }

  if (!videoRow) {
    return fail("not_found", "Vídeo não encontrado nesta organização.", 404, { requestId });
  }

  const video = videoRow as SocialVideoQueueRecord;
  if (video.status === "publishing") {
    return fail(
      "state_conflict",
      "Este vídeo já está em publicação no momento. Aguarde a conclusão.",
      409,
      { requestId },
    );
  }
  const defaultTargets = Array.isArray(sourceRow?.default_targets)
    ? (sourceRow.default_targets as VideoTargetAccount[])
    : [];
  const characterTargets =
    sourceRow?.character_targets &&
    typeof sourceRow.character_targets === "object" &&
    !Array.isArray(sourceRow.character_targets)
      ? (sourceRow.character_targets as Record<string, VideoTargetAccount[]>)
      : {};

  const candidateTargets =
    input.targetAccounts !== undefined
      ? input.targetAccounts
      : Array.isArray(video.target_accounts)
        ? video.target_accounts
        : [];

  const resolvedTargets = resolverContasDestino(
    {
      character_name: video.character_name,
      target_accounts: candidateTargets,
    },
    { defaultTargets, characterTargets },
  );

  if (resolvedTargets.length === 0) {
    return fail(
      "validation_failed",
      "Selecione ao menos uma conta social de destino (padrão, por personagem ou neste vídeo) antes de aprovar.",
      422,
      { requestId },
    );
  }

  const now = new Date();
  const nowIso = now.toISOString();

  const baseUpdates: Record<string, unknown> = {
    publish_mode: input.mode,
    target_accounts: resolvedTargets,
    approved_by: authz.user.id,
    approved_at: nowIso,
    rejected_reason: null,
    last_error: null,
    retry_count: 0,
    next_retry_at: null,
    updated_at: nowIso,
  };

  if (input.captionInstagram !== undefined) {
    baseUpdates.caption_instagram = input.captionInstagram;
  }
  if (input.captionTiktok !== undefined) {
    baseUpdates.caption_tiktok = input.captionTiktok;
  }
  if (input.tiktokOptions !== undefined) {
    baseUpdates.tiktok_options = input.tiktokOptions;
  }
  if (input.coverTimestampMs !== undefined) {
    baseUpdates.cover_timestamp_ms = input.coverTimestampMs;
  }
  if (input.trackingLinkId !== undefined) {
    baseUpdates.tracking_link_id = input.trackingLinkId;
  }

  if (input.mode === "manual_schedule") {
    if (!input.scheduledFor) {
      return fail(
        "validation_failed",
        "Informe a data e horário (scheduledFor) para o agendamento manual.",
        422,
        { requestId },
      );
    }

    const { data: updated, error: updateError } = await admin
      .from("social_video_queue")
      .update({
        ...baseUpdates,
        status: "scheduled",
        scheduled_for: input.scheduledFor,
      })
      .eq("id", id)
      .eq("organization_id", authz.org.orgId)
      .select("*")
      .single();

    if (updateError || !updated) {
      logger.error("video_approval.approve: erro ao agendar manualmente", {
        requestId,
        organizationId: authz.org.orgId,
        videoId: id,
        error: updateError?.message,
      });
      return fail("internal_error", "Não foi possível agendar o vídeo.", 500, { requestId });
    }

    await audit({
      action: "video_approval.approved",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "social_video_queue",
      resourceId: id,
      requestId,
      metadata: {
        mode: "manual_schedule",
        scheduled_for: input.scheduledFor,
        targets_count: resolvedTargets.length,
        character_name: video.character_name,
      },
    });

    return ok({ item: updated as SocialVideoQueueRecord, scheduledFor: input.scheduledFor }, { requestId });
  }

  if (input.mode === "auto_grid") {
    const dailyLimit =
      typeof sourceRow?.daily_limit === "number" ? sourceRow.daily_limit : 4;
    const timezone =
      typeof sourceRow?.timezone === "string" && sourceRow.timezone.trim().length > 0
        ? sourceRow.timezone
        : "America/Sao_Paulo";
    const publishSlots =
      Array.isArray(sourceRow?.publish_slots) && sourceRow.publish_slots.length > 0
        ? sourceRow.publish_slots.filter((s): s is string => typeof s === "string")
        : [...DEFAULT_PUBLISH_SLOTS];

    const { data: scheduledRows, error: schedError } = await admin
      .from("social_video_queue")
      .select("scheduled_for")
      .eq("organization_id", authz.org.orgId)
      .in("status", ["scheduled", "approved", "publishing"])
      .not("scheduled_for", "is", null)
      .gte("scheduled_for", nowIso)
      .neq("id", id);

    if (schedError) {
      logger.error("video_approval.approve: erro ao ler grade existente", {
        requestId,
        organizationId: authz.org.orgId,
        error: schedError.message,
      });
      return fail("internal_error", "Não foi possível calcular o próximo horário da grade.", 500, {
        requestId,
      });
    }

    const jaAgendadosIso = (scheduledRows ?? [])
      .map((r) => (typeof r.scheduled_for === "string" ? r.scheduled_for : null))
      .filter((s): s is string => Boolean(s));

    const slots = calcularProximosHorariosDaGrade({
      quantidade: 1,
      dailyLimit,
      publishSlots,
      timezone,
      jaAgendadosIso,
      agora: now,
    });

    const nextSlot = slots[0];
    if (!nextSlot) {
      return fail(
        "unprocessable_entity",
        "Não foi possível encontrar um horário disponível na grade automática.",
        422,
        { requestId },
      );
    }

    const { data: updated, error: updateError } = await admin
      .from("social_video_queue")
      .update({
        ...baseUpdates,
        status: "scheduled",
        scheduled_for: nextSlot,
      })
      .eq("id", id)
      .eq("organization_id", authz.org.orgId)
      .select("*")
      .single();

    if (updateError || !updated) {
      logger.error("video_approval.approve: erro ao salvar agendamento na grade", {
        requestId,
        organizationId: authz.org.orgId,
        videoId: id,
        error: updateError?.message,
      });
      return fail("internal_error", "Não foi possível agendar o vídeo na grade.", 500, {
        requestId,
      });
    }

    await audit({
      action: "video_approval.approved",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "social_video_queue",
      resourceId: id,
      requestId,
      metadata: {
        mode: "auto_grid",
        scheduled_for: nextSlot,
        targets_count: resolvedTargets.length,
        character_name: video.character_name,
      },
    });

    return ok({ item: updated as SocialVideoQueueRecord, scheduledFor: nextSlot }, { requestId });
  }

  // mode === "immediate"
  const { error: approveImmediateError } = await admin
    .from("social_video_queue")
    .update({
      ...baseUpdates,
      status: "approved",
      publish_mode: "immediate",
      scheduled_for: nowIso,
    })
    .eq("id", id)
    .eq("organization_id", authz.org.orgId);

  if (approveImmediateError) {
    logger.error("video_approval.approve: erro ao aprovar publicacao imediata", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: approveImmediateError.message,
    });
    return fail("internal_error", "Não foi possível aprovar o vídeo para publicação imediata.", 500, {
      requestId,
    });
  }

  await audit({
    action: "video_approval.approved",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "social_video_queue",
    resourceId: id,
    requestId,
    metadata: {
      mode: "immediate",
      scheduled_for: nowIso,
      targets_count: resolvedTargets.length,
      character_name: video.character_name,
    },
  });

  const publishResult = await publicarVideoDaFila(admin, authz.org.orgId, id);

  if (publishResult.ok) {
    await audit({
      action: "video_approval.published",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "social_video_queue",
      resourceId: id,
      requestId,
      metadata: {
        mode: "immediate",
        status: publishResult.status,
        targets_count: resolvedTargets.length,
      },
    });
  }

  const [{ data: refreshedVideo }, { data: jobsData }] = await Promise.all([
    admin
      .from("social_video_queue")
      .select("*")
      .eq("id", id)
      .eq("organization_id", authz.org.orgId)
      .maybeSingle(),
    admin
      .from("social_publish_jobs")
      .select(
        "id, video_id, platform, account_id, account_label, content_type, status, external_post_id, permalink, error_message, attempts, submitted_at, published_at",
      )
      .eq("organization_id", authz.org.orgId)
      .eq("video_id", id)
      .order("created_at", { ascending: true }),
  ]);

  const item: SocialVideoQueueRecord = {
    ...((refreshedVideo ?? video) as SocialVideoQueueRecord),
    jobs: (jobsData ?? []) as SocialPublishJobRecord[],
  };

  return ok({ item, publishResult }, { requestId });
}
