import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { isMarketingDriveMode, DRIVE_ONLY_MESSAGE } from "@/lib/marketing/drive-mode";

const ALLOWED_UPLOAD_MIMES: Record<string, { ext: string; maxBytes: number; mediaType: "image" | "video" | "document" }> = {
  "image/jpeg": { ext: "jpg", maxBytes: 15 * 1024 * 1024, mediaType: "image" },
  "image/png": { ext: "png", maxBytes: 15 * 1024 * 1024, mediaType: "image" },
  "image/webp": { ext: "webp", maxBytes: 15 * 1024 * 1024, mediaType: "image" },
  "image/gif": { ext: "gif", maxBytes: 15 * 1024 * 1024, mediaType: "image" },
  "video/mp4": { ext: "mp4", maxBytes: 250 * 1024 * 1024, mediaType: "video" },
  "video/quicktime": { ext: "mov", maxBytes: 250 * 1024 * 1024, mediaType: "video" },
  "video/webm": { ext: "webm", maxBytes: 250 * 1024 * 1024, mediaType: "video" },
  "application/pdf": { ext: "pdf", maxBytes: 50 * 1024 * 1024, mediaType: "document" },
};

const uploadUrlRequestSchema = z.object({
  filename: z.string().trim().min(1).max(160),
  mime_type: z.string().trim().min(3).max(120),
  size_bytes: z.number().int().positive(),
});

function sanitizeFileSlug(filename: string): string {
  const withoutExt = filename.replace(/\.[^.]+$/, "");
  const slug = withoutExt
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return slug || "midia";
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = uploadUrlRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "marketing_midia_invalida",
      parsed.error.issues[0]?.message ?? "Parâmetros de envio inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const mimeKey = parsed.data.mime_type.toLowerCase();
  const spec = ALLOWED_UPLOAD_MIMES[mimeKey];
  if (!spec) {
    return fail(
      "marketing_midia_invalida",
      "Formato de mídia não suportado. Envie JPG, PNG, WebP, GIF, MP4, MOV, WebM ou PDF.",
      422,
      { requestId },
    );
  }

  if (parsed.data.size_bytes > spec.maxBytes) {
    const limitMb = Math.round(spec.maxBytes / (1024 * 1024));
    return fail(
      "marketing_midia_invalida",
      `O arquivo excede o tamanho máximo permitido de ${limitMb} MB para ${spec.mediaType}.`,
      422,
      { requestId },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_media_upload",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const now = new Date();
  const yearMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const slug = sanitizeFileSlug(parsed.data.filename);
  const storagePath = `${orgId}/marketing/${yearMonth}/${randomUUID()}-${slug}.${spec.ext}`;

  const admin = createAdminClient();
  if (await isMarketingDriveMode(admin, orgId)) return fail("conflict", DRIVE_ONLY_MESSAGE, 409, { requestId });
  const { data, error } = await admin.storage
    .from("whatsapp-media")
    .createSignedUploadUrl(storagePath);

  if (error || !data) {
    return fail(
      "upstream_unavailable",
      "Não foi possível gerar a URL segura de envio para o armazenamento privado.",
      503,
      { requestId },
    );
  }

  return ok(
    {
      bucket: "whatsapp-media",
      storage_path: storagePath,
      signed_url: data.signedUrl,
      token: data.token,
      media_type: spec.mediaType,
      mime_type: mimeKey,
    },
    { status: 201, requestId },
  );
}
