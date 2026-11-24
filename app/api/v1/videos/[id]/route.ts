import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { SocialError } from "@/lib/channels/social/client";
import { validarContasPublicacaoDaOrg } from "@/lib/channels/social/publicacao";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  updateVideoItemSchema,
  type SocialPublishJobRecord,
  type SocialVideoQueueRecord,
} from "@/lib/video-approval/types";

export const dynamic = "force-dynamic";

const uuidSchema = z.string().uuid();

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(req: NextRequest, context: RouteContext) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_video_queue",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const { id } = await context.params;
  if (!uuidSchema.safeParse(id).success) {
    return fail("validation_failed", "Identificador de vídeo inválido.", 400, { requestId });
  }

  const admin = createAdminClient();
  const [{ data: video, error: videoError }, { data: jobs, error: jobsError }] = await Promise.all([
    admin
      .from("social_video_queue")
      .select("*")
      .eq("id", id)
      .eq("organization_id", authz.org.orgId)
      .maybeSingle(),
    admin
      .from("social_publish_jobs")
      .select(
        "id, video_id, platform, account_id, account_label, status, external_post_id, permalink, error_message, attempts, submitted_at, published_at",
      )
      .eq("organization_id", authz.org.orgId)
      .eq("video_id", id)
      .order("created_at", { ascending: true }),
  ]);

  if (videoError || jobsError) {
    logger.error("video_approval.item.get: erro ao buscar video", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: videoError?.message ?? jobsError?.message,
    });
    return fail("internal_error", "Não foi possível carregar os detalhes do vídeo.", 500, {
      requestId,
    });
  }

  if (!video) {
    return fail("not_found", "Vídeo não encontrado nesta organização.", 404, { requestId });
  }

  const item: SocialVideoQueueRecord = {
    ...(video as SocialVideoQueueRecord),
    jobs: (jobs ?? []) as SocialPublishJobRecord[],
  };

  return ok({ item }, { requestId });
}

export async function PATCH(req: NextRequest, context: RouteContext) {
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

  const body = await req.json().catch(() => null);
  const parsed = updateVideoItemSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Dados inválidos para atualizar o vídeo.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const data = parsed.data;
  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (data.title !== undefined) updates.title = data.title;
  if (data.characterName !== undefined) updates.character_name = data.characterName;
  if (data.captionInstagram !== undefined) updates.caption_instagram = data.captionInstagram;
  if (data.captionTiktok !== undefined) updates.caption_tiktok = data.captionTiktok;
  if (data.targetAccounts !== undefined) updates.target_accounts = data.targetAccounts;
  if (data.tiktokOptions !== undefined) updates.tiktok_options = data.tiktokOptions;
  if (data.scheduledFor !== undefined) updates.scheduled_for = data.scheduledFor;
  if (data.coverTimestampMs !== undefined) updates.cover_timestamp_ms = data.coverTimestampMs;
  if (data.trackingLinkId !== undefined) updates.tracking_link_id = data.trackingLinkId;

  const admin = createAdminClient();
  if (data.targetAccounts && data.targetAccounts.length > 0) {
    try {
      await validarContasPublicacaoDaOrg(admin, authz.org.orgId, data.targetAccounts);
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
      logger.error("video_approval.item.patch: erro ao validar contas sociais", {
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
  }

  if (data.trackingLinkId !== undefined && data.trackingLinkId !== null) {
    const { data: linkValido, error: linkError } = await admin
      .from("ad_tracking_links")
      .select("id")
      .eq("organization_id", authz.org.orgId)
      .eq("id", data.trackingLinkId)
      .maybeSingle();

    if (linkError) {
      logger.error("video_approval.item.patch: erro ao validar link rastreavel", {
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

  const { data: updated, error } = await admin
    .from("social_video_queue")
    .update(updates)
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .select("*")
    .maybeSingle();

  if (error) {
    logger.error("video_approval.item.patch: erro ao atualizar video", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: error.message,
    });
    return fail("internal_error", "Não foi possível atualizar o vídeo.", 500, { requestId });
  }

  if (!updated) {
    return fail("not_found", "Vídeo não encontrado nesta organização.", 404, { requestId });
  }

  return ok({ item: updated as SocialVideoQueueRecord }, { requestId });
}

export async function DELETE(req: NextRequest, context: RouteContext) {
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

  const admin = createAdminClient();
  const { data: deleted, error } = await admin
    .from("social_video_queue")
    .delete()
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .select("id")
    .maybeSingle();

  if (error) {
    logger.error("video_approval.item.delete: erro ao remover video", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: error.message,
    });
    return fail("internal_error", "Não foi possível remover o vídeo da fila.", 500, { requestId });
  }

  if (!deleted) {
    return fail("not_found", "Vídeo não encontrado nesta organização.", 404, { requestId });
  }

  return ok({ deleted: true, id }, { requestId });
}
