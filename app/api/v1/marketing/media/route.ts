import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { assertOrganizationStoragePath, validateExternalMediaUrl } from "@/lib/channels/marketing/media-inspector";
import { isSafePublicHttpsMediaUrl, medidasDaImagemExterna } from "@/lib/channels/marketing/contracts";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { origemDaMidia, previaDaMidia } from "@/lib/marketing/previa-da-midia";
import { createAdminClient } from "@/lib/supabase/admin";
import { isMarketingDriveMode, DRIVE_ONLY_MESSAGE } from "@/lib/marketing/drive-mode";

const ALLOWED_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "application/pdf",
]);

const listMediaQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(24),
  media_type: z.enum(["image", "video", "document"]).optional(),
  source_kind: z.enum(["upload", "estudio_export", "external_https", "derived_variant"]).optional(),
  brand_id: z.string().uuid().optional(),
  tag: z.string().trim().min(1).max(60).optional(),
  search: z.string().trim().max(100).optional(),
});

const createMediaAssetSchema = z
  .object({
    brand_id: z.string().uuid().nullable().optional(),
    source_kind: z
      .enum(["upload", "estudio_export", "external_https", "derived_variant"])
      .default("upload"),
    parent_asset_id: z.string().uuid().nullable().optional(),
    estudio_project_id: z.string().max(200).nullable().optional(),
    estudio_export_ref: z.string().max(300).nullable().optional(),
    title: z.string().trim().min(1, "Informe o título do arquivo.").max(180),
    alt_text: z.string().max(1000).default(""),
    media_type: z.enum(["image", "video", "document"]),
    mime_type: z.string().trim().min(3).max(120),
    size_bytes: z.number().int().min(0).max(524_288_000).default(0),
    width: z.number().int().positive().nullable().optional(),
    height: z.number().int().positive().nullable().optional(),
    aspect_ratio: z.string().max(30).nullable().optional(),
    duration_seconds: z.number().nonnegative().max(14_400).nullable().optional(),
    sha256_hash: z.string().max(128).nullable().optional(),
    storage_path: z.string().max(500).nullable().optional(),
    external_url: z
      .string()
      .max(3000)
      .refine(isSafePublicHttpsMediaUrl, "Informe uma URL HTTPS pública e segura.")
      .nullable()
      .optional(),
    thumbnail_storage_path: z.string().max(500).nullable().optional(),
    thumbnail_url: z
      .string()
      .max(3000)
      .refine(isSafePublicHttpsMediaUrl, "Miniatura precisa usar HTTPS público.")
      .nullable()
      .optional(),
    target_network_variant: z.string().max(80).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(25).default([]),
  })
  .refine(
    (v) => Boolean(v.storage_path) || Boolean(v.external_url) || Boolean(v.estudio_export_ref),
    "Informe o caminho enviado ao armazenamento, referência do Estúdio ou URL HTTPS segura.",
  )
  .refine(
    (v) => v.media_type !== "image" || !v.external_url || medidasDaImagemExterna(v.width, v.height) !== false,
    "Informe a largura e a altura em pixels, com números inteiros de 1 a 32768, ou deixe os dois campos em branco.",
  );

// As colunas privadas de revisão e dados livres do provedor ficam no fluxo do Drive.
const camposDaBiblioteca = [
  "id", "organization_id", "brand_id", "source_kind", "parent_asset_id", "estudio_project_id",
  "estudio_export_ref", "title", "alt_text", "media_type", "mime_type", "size_bytes", "width",
  "height", "duration_seconds", "aspect_ratio", "sha256_hash", "target_network_variant", "tags",
  "archived_at", "created_by", "created_at", "updated_at",
] as const;

const archiveMediaQuerySchema = z.object({
  id: z.string().uuid("Identificador do ativo de mídia inválido."),
});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = listMediaQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Filtros da biblioteca de mídias inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_media",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();
  const page = parsed.data.page;
  const pageSize = parsed.data.page_size;
  const fromIdx = (page - 1) * pageSize;
  const toIdx = fromIdx + pageSize - 1;

  let query = admin
    .from("marketing_media_assets")
    .select(
      [...camposDaBiblioteca, "storage_bucket", "storage_path", "thumbnail_storage_path", "external_url", "thumbnail_url"].join(","),
      { count: "exact" },
    )
    .eq("organization_id", orgId)
    .neq("source_kind", "google_drive")
    .is("archived_at", null);

  if (parsed.data.media_type) query = query.eq("media_type", parsed.data.media_type);
  if (parsed.data.source_kind) query = query.eq("source_kind", parsed.data.source_kind);
  if (parsed.data.brand_id) query = query.eq("brand_id", parsed.data.brand_id);
  if (parsed.data.tag) query = query.contains("tags", [parsed.data.tag]);
  if (parsed.data.search) {
    const safe = parsed.data.search.replace(/[%_,()\\]/g, " ").trim();
    if (safe) {
      query = query.or(`title.ilike.%${safe}%,alt_text.ilike.%${safe}%`);
    }
  }

  const { data: rows, count, error } = await query
    .order("created_at", { ascending: false })
    .range(fromIdx, toIdx);

  if (error) {
    return fail("internal_error", "Não foi possível consultar a biblioteca de mídias.", 500, {
      requestId,
    });
  }

  const assets = (rows ?? []) as unknown as Array<Record<string, unknown>>;
  const items = await Promise.all(
    assets
      .filter((row) => row.organization_id === orgId && row.source_kind !== "google_drive" && !row.archived_at)
      .map(async (row) => {
        const origin = origemDaMidia(orgId, row);
        return {
          ...Object.fromEntries(camposDaBiblioteca.map((field) => [field, row[field]])),
          ...origin,
          preview_url: await previaDaMidia(admin, orgId, origin),
        };
      }),
  );

  const total = count ?? 0;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);

  return ok(items, {
    requestId,
    headers: { "cache-control": "private, no-store" },
    meta: {
      total,
      has_more: page < totalPages,
      page,
      page_size: pageSize,
      total_pages: totalPages,
    },
  });
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = createMediaAssetSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "marketing_midia_invalida",
      parsed.error.issues[0]?.message ?? "Dados da mídia inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  if (!ALLOWED_MIMES.has(parsed.data.mime_type.toLowerCase())) {
    return fail(
      "marketing_midia_invalida",
      `Tipo de arquivo (${parsed.data.mime_type}) não permitido para publicação social.`,
      422,
      { requestId },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_media",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  try {
    if (parsed.data.storage_path) assertOrganizationStoragePath(orgId, parsed.data.storage_path);
    if (parsed.data.thumbnail_storage_path) assertOrganizationStoragePath(orgId, parsed.data.thumbnail_storage_path);
    for (const url of [parsed.data.external_url, parsed.data.thumbnail_url]) {
      if (url) await validateExternalMediaUrl(url);
    }
  } catch (err) {
    return fail("marketing_midia_invalida", err instanceof Error ? err.message : "Mídia inválida.", 422, { requestId });
  }

  const admin = createAdminClient();
  if (await isMarketingDriveMode(admin, orgId)) return fail("conflict", DRIVE_ONLY_MESSAGE, 409, { requestId });
  const insertRow = {
    organization_id: orgId,
    brand_id: parsed.data.brand_id ?? null,
    source_kind: parsed.data.source_kind,
    parent_asset_id: parsed.data.parent_asset_id ?? null,
    estudio_project_id: parsed.data.estudio_project_id ?? null,
    estudio_export_ref: parsed.data.estudio_export_ref ?? null,
    title: parsed.data.title,
    alt_text: parsed.data.alt_text,
    media_type: parsed.data.media_type,
    mime_type: parsed.data.mime_type.toLowerCase(),
    size_bytes: parsed.data.size_bytes,
    width: parsed.data.width ?? null,
    height: parsed.data.height ?? null,
    aspect_ratio: parsed.data.aspect_ratio ?? null,
    duration_seconds: parsed.data.duration_seconds ?? null,
    sha256_hash: parsed.data.sha256_hash ?? null,
    storage_bucket: "whatsapp-media",
    storage_path: parsed.data.storage_path ?? null,
    external_url: parsed.data.external_url ?? null,
    thumbnail_storage_path: parsed.data.thumbnail_storage_path ?? null,
    thumbnail_url: parsed.data.thumbnail_url ?? null,
    target_network_variant: parsed.data.target_network_variant ?? null,
    tags: parsed.data.tags,
    created_by: authz.user.id,
  };

  const { data: created, error } = await admin
    .from("marketing_media_assets")
    .insert(insertRow)
    .select("*")
    .single();

  if (error || !created) {
    return fail("internal_error", "Não foi possível catalogar o ativo na biblioteca.", 500, {
      requestId,
    });
  }

  void audit({
    action: "marketing.media_asset_saved",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_media_asset",
    resourceId: created.id as string,
    requestId,
    metadata: {
      source_kind: parsed.data.source_kind,
      media_type: parsed.data.media_type,
      size_bytes: parsed.data.size_bytes,
    },
  });

  return ok(created, { status: 201, requestId });
}

export async function DELETE(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = archiveMediaQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", "Identificador do ativo inválido.", 422, { requestId });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_media",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();

  const { data: archived, error } = await admin
    .from("marketing_media_assets")
    .update({ archived_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", parsed.data.id)
    .is("archived_at", null)
    .select("id")
    .maybeSingle();

  if (error || !archived) {
    return fail("not_found", "Arquivo de mídia não encontrado.", 404, { requestId });
  }

  void audit({
    action: "marketing.media_asset_deleted",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_media_asset",
    resourceId: parsed.data.id,
    requestId,
  });

  return ok({ archived: true, id: parsed.data.id }, { requestId });
}
