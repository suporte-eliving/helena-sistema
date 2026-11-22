import { randomUUID } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { streamArquivoDrive } from "@/lib/video-approval/google-drive";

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
  const { data: video, error } = await admin
    .from("social_video_queue")
    .select("id, drive_file_id")
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();

  if (error) {
    logger.error("video_approval.stream: erro ao consultar video", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: error.message,
    });
    return fail("internal_error", "Não foi possível carregar o vídeo.", 500, { requestId });
  }

  if (!video || typeof video.drive_file_id !== "string" || !video.drive_file_id) {
    return fail("not_found", "Vídeo não encontrado nesta organização.", 404, { requestId });
  }

  try {
    const upstream = await streamArquivoDrive(
      admin,
      authz.org.orgId,
      video.drive_file_id,
      req.headers.get("range"),
    );

    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("content-type") || "video/mp4");
    const contentLength = upstream.headers.get("content-length");
    if (contentLength) headers.set("Content-Length", contentLength);
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) headers.set("Content-Range", contentRange);
    headers.set("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
    headers.set("Cache-Control", "private, max-age=300");
    headers.set("X-Request-Id", requestId);

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers,
    });
  } catch (err) {
    const message =
      err instanceof Error && err.message.trim().length > 0
        ? err.message
        : "Não foi possível reproduzir o vídeo do Google Drive.";
    logger.warn("video_approval.stream: falha ao abrir stream do Drive", {
      requestId,
      organizationId: authz.org.orgId,
      videoId: id,
      error: message,
    });
    return fail("upstream_unavailable", message, 502, { requestId });
  }
}
