import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { SocialError } from "@/lib/channels/social/client";
import { validarContasPublicacaoDaOrg } from "@/lib/channels/social/publicacao";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { CONFERIR_ENVIO } from "@/lib/video-approval/confirmacao";
import { videosAConferir } from "@/lib/video-approval/conferir-reenvio";
import { baixarArquivoDriveParaTemporario, podeRevisarNovaVersao } from "@/lib/video-approval/google-drive";
import { ABRIR_REVISAO, PRESERVAR_PARCIAL, REVISAR_ARQUIVO, requerConferenciaDoDrive, requerRevisaoIndividual, versaoDoDrive } from "@/lib/video-approval/versao-do-drive";
import { confereAprovacao } from "@/lib/video-approval/recibo-da-grade";
import { motivoDaPausaDeVideos } from "@/lib/video-approval/fila-de-videos";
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
const conferirDriveSchema = z.object({
  mode: z.literal("review_drive"),
  expectedUpdatedAt: z.string().datetime({ offset: true }),
}).strict();

function inicioDoDiaNoFusoIso(agora: Date, timezone: string): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const extrair = (d: Date) => {
      const m = new Map<string, string>();
      for (const p of formatter.formatToParts(d)) {
        if (p.type !== "literal") m.set(p.type, p.value);
      }
      const rawH = Number(m.get("hour") ?? "0");
      return {
        year: Number(m.get("year") ?? "1970"),
        month: Number(m.get("month") ?? "1"),
        day: Number(m.get("day") ?? "1"),
        hour: rawH === 24 ? 0 : rawH,
        minute: Number(m.get("minute") ?? "0"),
        second: Number(m.get("second") ?? "0"),
      };
    };
    const hoje = extrair(agora);
    const guessUtcMs = Date.UTC(hoje.year, hoje.month - 1, hoje.day, 0, 0, 0, 0);
    const p1 = extrair(new Date(guessUtcMs));
    const offset1Ms =
      Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second, 0) - guessUtcMs;
    const adj1Ms = guessUtcMs - offset1Ms;
    const p2 = extrair(new Date(adj1Ms));
    const offset2Ms =
      Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second, 0) - adj1Ms;
    return new Date(guessUtcMs - offset2Ms).toISOString();
  } catch {
    return new Date(agora.getTime() - 26 * 60 * 60_000).toISOString();
  }
}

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

  const rawBody = await req.json().catch(() => null);

  // A conferência é uma ação distinta. Nunca delegar para uma aprovação
  // padrão se o corpo estiver incompleto, nem disparar por uma nova tentativa.
  if (rawBody?.mode === "review_drive") {
    const leitura = conferirDriveSchema.safeParse(rawBody);
    if (!leitura.success) {
      return fail("validation_failed", "Informe a versão do vídeo a conferir.", 422, { requestId });
    }
    const orgId = authz.org.orgId;
    const admin = createAdminClient();
    const { data, error } = await admin.from("social_video_queue")
      .select("id, organization_id, drive_file_id, drive_md5, status, last_error, published_at, updated_at")
      .eq("id", id).eq("organization_id", orgId).maybeSingle();
    if (error) return fail("internal_error", "Não foi possível consultar o vídeo.", 500, { requestId });
    if (!data || data.id !== id || data.organization_id !== orgId) {
      return fail("not_found", "Vídeo não encontrado nesta organização.", 404, { requestId });
    }
    if (!data.drive_file_id || data.updated_at !== leitura.data.expectedUpdatedAt ||
        !["pending_approval", "approved", "scheduled", "failed", "rejected"].includes(data.status) ||
        !requerConferenciaDoDrive(data)) {
      return fail("state_conflict", "O vídeo mudou. Atualize a fila antes de continuar.", 409, { requestId });
    }
    if (!await podeRevisarNovaVersao(admin, orgId, data)) {
      return fail("state_conflict", PRESERVAR_PARCIAL, 409, { requestId });
    }

    let md5: string | null;
    let tamanho: number;
    try {
      const arquivo = await baixarArquivoDriveParaTemporario(admin, orgId, data.drive_file_id);
      try {
        md5 = versaoDoDrive(arquivo.md5);
        tamanho = arquivo.sizeBytes;
      } finally {
        await arquivo.cleanup();
      }
    } catch {
      return fail("upstream_unavailable", "Não foi possível conferir o vídeo no Drive.", 502, { requestId });
    }
    if (!md5 || !Number.isSafeInteger(tamanho) || tamanho <= 0) {
      return fail("upstream_unavailable", "Não foi possível conferir o vídeo no Drive.", 502, { requestId });
    }

    const { data: salvo, error: erro } = await admin.from("social_video_queue")
      .update({
        status: "pending_approval", drive_md5: md5, size_bytes: tamanho, last_error: REVISAR_ARQUIVO,
        approved_by: null, approved_at: null, scheduled_for: null, rejected_reason: null,
        retry_count: 0, next_retry_at: null, updated_at: new Date().toISOString(),
      })
      .eq("id", id).eq("organization_id", orgId).eq("drive_file_id", data.drive_file_id)
      .eq("status", data.status).eq("updated_at", data.updated_at)
      .select("id, organization_id, drive_md5, status, updated_at").maybeSingle();
    if (erro) return fail("internal_error", "Não foi possível confirmar a alteração. Atualize a fila.", 500, { requestId });
    if (!salvo || salvo.id !== id || salvo.organization_id !== orgId || salvo.status !== "pending_approval" ||
        salvo.drive_md5 !== md5 || !salvo.updated_at || salvo.updated_at === data.updated_at) {
      return fail("state_conflict", "O vídeo mudou. Atualize a fila antes de continuar.", 409, { requestId });
    }
    await audit({
      action: "video_approval.drive_synced", actorUserId: authz.user.id, organizationId: orgId,
      resourceType: "social_video_queue", resourceId: id, requestId, metadata: { mode: "review_drive" },
    });
    return ok({ reviewed: true, id, organizationId: orgId, status: salvo.status, updatedAt: salvo.updated_at }, { requestId });
  }
  const parsed = approveVideoSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", "Dados de aprovação inválidos.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const input = parsed.data;
  // Os três modos de aprovação entram na fila. Não acumular autorizações
  // durante a pausa para que não disparem quando ela terminar.
  const pausa = motivoDaPausaDeVideos();
  if (pausa) return fail("state_conflict", pausa, 409, { requestId });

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
  if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== video.updated_at) {
    return fail("state_conflict", "O vídeo mudou. Atualize a fila e confira a aprovação.", 409, { requestId });
  }
  if (video.status === "published") {
    return fail("state_conflict", "Este vídeo já foi publicado.", 409, { requestId });
  }
  if (video.status === "publishing") {
    return fail(
      "state_conflict",
      "Este vídeo já está em publicação no momento. Aguarde a conclusão.",
      409,
      { requestId },
    );
  }
  const aConferir = await videosAConferir(admin, authz.org.orgId, [video]);
  if (!aConferir) {
    return fail("internal_error", "Não foi possível conferir os envios anteriores.", 500, { requestId });
  }
  if (aConferir.has(id)) return fail("state_conflict", CONFERIR_ENVIO, 409, { requestId });

  if (requerConferenciaDoDrive(video) || (requerRevisaoIndividual(video) && !input.expectedUpdatedAt)) {
    return fail("state_conflict", ABRIR_REVISAO, 409, { requestId });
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

  try {
    await validarContasPublicacaoDaOrg(admin, authz.org.orgId, resolvedTargets);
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
    logger.error("video_approval.approve: erro ao validar contas sociais", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: erro instanceof Error ? erro.message : String(erro),
    });
    return fail(
      "upstream_unavailable",
      "Não foi possível validar as contas sociais desta organização.",
      502,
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

  if (input.title !== undefined) baseUpdates.title = input.title;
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
    if (input.trackingLinkId !== null) {
      const { data: linkValido, error: linkError } = await admin
        .from("ad_tracking_links")
        .select("id")
        .eq("organization_id", authz.org.orgId)
        .eq("id", input.trackingLinkId)
        .maybeSingle();

      if (linkError) {
        logger.error("video_approval.approve: erro ao validar link rastreavel", {
          requestId,
          organizationId: authz.org.orgId,
          videoId: id,
          error: linkError.message,
        });
        return fail("internal_error", "Não foi possível validar o link rastreável.", 500, {
          requestId,
        });
      }

      if (!linkValido) {
        return fail("not_found", "Link rastreável não encontrado nesta organização.", 404, {
          requestId,
        });
      }
    }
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
      .eq("status", video.status)
      .eq("updated_at", video.updated_at)
      .select("*")
      .maybeSingle();

    if (updateError) {
      logger.error("video_approval.approve: erro ao agendar manualmente", {
        requestId,
        organizationId: authz.org.orgId,
        videoId: id,
        error: updateError?.message,
      });
      return fail("internal_error", "Não foi possível agendar o vídeo.", 500, { requestId });
    }

    if (!confereAprovacao(updated, authz.org.orgId, id, input.mode, input.scheduledFor)) {
      return fail("state_conflict", "O vídeo mudou. Atualize a fila e confira a aprovação.", 409, { requestId });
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

    const inicioHojeIso = inicioDoDiaNoFusoIso(now, timezone);

    const { data: scheduledRows, error: schedError } = await admin
      .from("social_video_queue")
      .select("status, scheduled_for, published_at")
      .eq("organization_id", authz.org.orgId)
      .in("status", ["scheduled", "approved", "publishing", "published"])
      .or(`scheduled_for.gte.${inicioHojeIso},published_at.gte.${inicioHojeIso}`)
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
      .map((r) => {
        const row = r as {
          status?: string | null;
          scheduled_for?: string | null;
          published_at?: string | null;
        };
        const ref =
          row.status === "published"
            ? (row.published_at ?? row.scheduled_for ?? null)
            : (row.scheduled_for ?? null);
        return typeof ref === "string" && ref.trim().length > 0 ? ref : null;
      })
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
      .eq("status", video.status)
      .eq("updated_at", video.updated_at)
      .select("*")
      .maybeSingle();

    if (updateError) {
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

    if (!confereAprovacao(updated, authz.org.orgId, id, input.mode, nextSlot)) {
      return fail("state_conflict", "O vídeo mudou. Atualize a fila e confira a aprovação.", 409, { requestId });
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
  const { data: aprovado, error: approveImmediateError } = await admin
    .from("social_video_queue")
    .update({
      ...baseUpdates,
      status: "approved",
      publish_mode: "immediate",
      scheduled_for: nowIso,
    })
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .eq("status", video.status)
    .eq("updated_at", video.updated_at)
    .select("id")
    .maybeSingle();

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

  if (aprovado?.id !== id) {
    return fail("state_conflict", "O vídeo mudou. Atualize a fila e confira a aprovação.", 409, { requestId });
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

  if (publishResult.ok && publishResult.videoId === id && publishResult.status === "published") {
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
