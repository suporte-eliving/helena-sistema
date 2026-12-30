import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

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
import { confereAprovacao } from "@/lib/video-approval/recibo-da-grade";
import { ABRIR_REVISAO, requerRevisaoIndividual } from "@/lib/video-approval/versao-do-drive";
import { motivoDaPausaDeVideos } from "@/lib/video-approval/fila-de-videos";
import {
  calcularProximosHorariosDaGrade,
  intercalarPorPersonagem,
  resolverContasDestino,
} from "@/lib/video-approval/schedule";
import {
  DEFAULT_PUBLISH_SLOTS,
  bulkApproveVideosSchema,
  type SocialVideoQueueRecord,
  type VideoTargetAccount,
} from "@/lib/video-approval/types";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_video_queue",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const rawBody = await req.json().catch(() => null);
  const parsed = bulkApproveVideosSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", "Dados inválidos para aprovação em lote.", 422, {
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
  const now = new Date();
  const nowIso = now.toISOString();
  // Janela de 26h garante inclusão do início do dia local em qualquer fuso horário (incluindo DST);
  // `calcularProximosHorariosDaGrade` agrupa estritamente pela data local do fuso da organização.
  const inicioJanelaDiaIso = new Date(now.getTime() - 26 * 60 * 60_000).toISOString();

  const [videosResult, sourceResult, scheduledResult] = await Promise.all([
    admin
      .from("social_video_queue")
      .select("*")
      .eq("organization_id", authz.org.orgId)
      .in("id", input.videoIds)
      .in("status", ["pending_approval", "failed", "rejected"])
      .order("created_at", { ascending: true }),
    admin
      .from("social_drive_sources")
      .select(
        "daily_limit, timezone, publish_slots, interleave_characters, default_targets, character_targets",
      )
      .eq("organization_id", authz.org.orgId)
      .maybeSingle(),
    admin
      .from("social_video_queue")
      .select("id, status, scheduled_for, published_at")
      .eq("organization_id", authz.org.orgId)
      .in("status", ["scheduled", "approved", "publishing", "published"])
      .or(`scheduled_for.gte.${inicioJanelaDiaIso},published_at.gte.${inicioJanelaDiaIso}`),
  ]);

  if (videosResult.error || sourceResult.error || scheduledResult.error) {
    logger.error("video_approval.bulk_approve: erro ao carregar fila para lote", {
      requestId,
      organizationId: authz.org.orgId,
      error:
        videosResult.error?.message ??
        sourceResult.error?.message ??
        scheduledResult.error?.message,
    });
    return fail("internal_error", "Não foi possível carregar os vídeos selecionados.", 500, {
      requestId,
    });
  }

  const encontrados = (videosResult.data ?? []) as SocialVideoQueueRecord[];
  if (encontrados.length === 0) {
    return fail(
      "validation_failed",
      "Nenhum vídeo pendente, reprovado ou com falha foi encontrado entre os selecionados.",
      422,
      { requestId },
    );
  }

  const atuais = encontrados.filter((video) =>
    !input.expectedUpdates || input.expectedUpdates[video.id] === video.updated_at,
  );
  const aConferir = await videosAConferir(admin, authz.org.orgId, atuais);
  if (!aConferir) {
    return fail("internal_error", "Não foi possível conferir os envios anteriores.", 500, { requestId });
  }
  const eligibleVideos = atuais.filter((video) => !aConferir.has(video.id));
  if (eligibleVideos.length === 0) {
    return fail("state_conflict", aConferir.size ? CONFERIR_ENVIO :
      "O vídeo mudou. Atualize a fila e confira a aprovação.", 409, { requestId });
  }

  if (eligibleVideos.some(requerRevisaoIndividual)) {
    return fail("state_conflict", ABRIR_REVISAO, 409, { requestId });
  }

  const sourceRow = sourceResult.data;
  const defaultTargets = Array.isArray(sourceRow?.default_targets)
    ? (sourceRow.default_targets as VideoTargetAccount[])
    : [];
  const characterTargets =
    sourceRow?.character_targets &&
    typeof sourceRow.character_targets === "object" &&
    !Array.isArray(sourceRow.character_targets)
      ? (sourceRow.character_targets as Record<string, VideoTargetAccount[]>)
      : {};

  const shouldInterleave =
    input.interleaveCharacters ??
    (typeof sourceRow?.interleave_characters === "boolean"
      ? sourceRow.interleave_characters
      : true);

  const orderedVideos = shouldInterleave
    ? intercalarPorPersonagem(eligibleVideos)
    : [...eligibleVideos];

  const resolvedTargetsById = new Map<string, VideoTargetAccount[]>();
  const missingTargetCharacters = new Set<string>();

  for (const video of orderedVideos) {
    const candidateTargets =
      input.targetAccounts && input.targetAccounts.length > 0
        ? input.targetAccounts
        : Array.isArray(video.target_accounts)
          ? video.target_accounts
          : [];
    const resolved = resolverContasDestino(
      {
        character_name: video.character_name,
        target_accounts: candidateTargets,
      },
      { defaultTargets, characterTargets },
    );
    if (resolved.length === 0) {
      missingTargetCharacters.add(video.character_name || "Geral");
    } else {
      resolvedTargetsById.set(video.id, resolved);
    }
  }

  if (missingTargetCharacters.size > 0) {
    const lista = [...missingTargetCharacters].join(", ");
    return fail(
      "validation_failed",
      `Configure ao menos uma conta social de destino (padrão ou por personagem) para: ${lista}.`,
      422,
      { requestId },
    );
  }

  const todosAlvosResolvidos = [...resolvedTargetsById.values()].flat();
  if (todosAlvosResolvidos.length > 0) {
    try {
      await validarContasPublicacaoDaOrg(admin, authz.org.orgId, todosAlvosResolvidos);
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
      logger.error("video_approval.bulk_approve: erro ao validar contas sociais", {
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

  const selectedIdsSet = new Set(orderedVideos.map((v) => v.id));
  const jaAgendadosIso = (scheduledResult.data ?? [])
    .filter((row) => !selectedIdsSet.has(String(row.id)))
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

  const slots =
    input.mode === "immediate"
      ? orderedVideos.map(() => nowIso)
      : calcularProximosHorariosDaGrade({
          quantidade: orderedVideos.length,
          dailyLimit,
          publishSlots,
          timezone,
          jaAgendadosIso,
          agora: now,
        });

  if (slots.length < orderedVideos.length) {
    return fail(
      "unprocessable_entity",
      "Não foi possível calcular horários suficientes na grade automática.",
      422,
      { requestId },
    );
  }

  const agendamentos: Array<{
    videoId: string;
    title: string;
    characterName: string;
    scheduledFor: string;
    targetsCount: number;
  }> = [];

  let erroDeGravacao = false;
  for (let i = 0; i < orderedVideos.length; i += 1) {
    const video = orderedVideos[i]!;
    const slotIso = slots[i]!;
    const targets = resolvedTargetsById.get(video.id)!;

    const updatePayload: Record<string, unknown> = {
      status: input.mode === "immediate" ? "approved" : "scheduled",
      publish_mode: input.mode,
      target_accounts: targets,
      scheduled_for: slotIso,
      approved_by: authz.user.id,
      approved_at: nowIso,
      rejected_reason: null,
      last_error: null,
      retry_count: 0,
      next_retry_at: null,
      updated_at: nowIso,
    };
    if (input.coverTimestampMs !== undefined) {
      updatePayload.cover_timestamp_ms = input.coverTimestampMs;
    }

    const { data: gravado, error: updateError } = await admin
      .from("social_video_queue")
      .update(updatePayload)
      .eq("id", video.id)
      .eq("organization_id", authz.org.orgId)
      .eq("status", video.status)
      .eq("updated_at", video.updated_at)
      .select("id, organization_id, status, publish_mode, scheduled_for")
      .maybeSingle();

    if (updateError) {
      erroDeGravacao = true;
      logger.error("video_approval.bulk_approve: falha ao atualizar video do lote", {
        requestId,
        organizationId: authz.org.orgId,
        videoId: video.id,
        error: updateError.message,
      });
      continue;
    }

    if (!confereAprovacao(gravado, authz.org.orgId, video.id, input.mode, slotIso)) continue;
    agendamentos.push({
      videoId: video.id,
      title: video.title,
      characterName: video.character_name,
      scheduledFor: slotIso,
      targetsCount: targets.length,
    });
  }

  const solicitados = new Set(input.videoIds).size;
  if (agendamentos.length === 0) {
    return erroDeGravacao
      ? fail("internal_error", "A aprovação não foi confirmada. Confira a fila antes de tentar novamente.", 500, { requestId })
      : fail("state_conflict", "O vídeo mudou. Atualize a fila e confira a aprovação.", 409, { requestId });
  }
  await audit({
    action: "video_approval.approved",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "social_video_queue",
    requestId,
    metadata: {
      bulk: true,
      mode: input.mode,
      aprovados: agendamentos.length,
      interleaved: shouldInterleave,
    },
  });

  return ok(
    {
      aprovados: agendamentos.length,
      agendamentos,
      organizationId: authz.org.orgId,
      solicitados,
      parcial: agendamentos.length !== solicitados,
    },
    { requestId },
  );
}
