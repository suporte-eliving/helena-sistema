import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  MARKETING_NETWORKS,
  marketingPostPayloadSchema,
} from "@/lib/channels/marketing/contracts";
import { createMarketingPost, duplicateMarketingPost, MarketingServiceError } from "@/lib/channels/marketing/service";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { listMarketingPostsPaginated } from "@/lib/marketing/queries";
import { createAdminClient } from "@/lib/supabase/admin";

const listPostsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum([
      "draft",
      "review",
      "changes_requested",
      "approved",
      "scheduled",
      "processing",
      "published",
      "partial",
      "failed",
      "cancelled",
      "unknown",
    ])
    .optional(),
  entry_kind: z.enum(["post", "idea", "demand"]).optional(),
  brand_id: z.string().uuid().optional(),
  campaign_id: z.string().uuid().optional(),
  network: z.enum(MARKETING_NETWORKS).optional(),
  search: z.string().max(120).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

const createOrDuplicateSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create").default("create"),
    payload: marketingPostPayloadSchema,
  }),
  z.object({
    action: z.literal("duplicate"),
    source_post_id: z.string().uuid(),
    title: z.string().trim().min(1).max(180).optional(),
  }),
]);

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const rawQuery = Object.fromEntries(req.nextUrl.searchParams.entries());
  const parsed = listPostsQuerySchema.safeParse(rawQuery);

  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Filtros de postagens inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_posts",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  try {
    const result = await listMarketingPostsPaginated({
      organizationId: authz.org.orgId,
      page: parsed.data.page,
      pageSize: parsed.data.page_size,
      status: parsed.data.status,
      entryKind: parsed.data.entry_kind,
      brandId: parsed.data.brand_id,
      campaignId: parsed.data.campaign_id,
      network: parsed.data.network,
      search: parsed.data.search,
      fromIso: parsed.data.from,
      toIso: parsed.data.to,
    });

    return ok(result.items, {
      requestId,
      meta: {
        total: result.pagination.total,
        has_more: result.pagination.hasMore,
        page: result.pagination.page,
        page_size: result.pagination.pageSize,
        total_pages: result.pagination.totalPages,
      },
    });
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao listar postagens de Marketing.",
      500,
      { requestId },
    );
  }
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  // Aceita tanto `{ action: "create", payload: ... }`, `{ action: "duplicate", ... }` quanto payload direto
  const normalizedBody =
    rawBody && typeof rawBody === "object" && "action" in (rawBody as Record<string, unknown>)
      ? rawBody
      : { action: "create", payload: rawBody };

  const parsed = createOrDuplicateSchema.safeParse(normalizedBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados da postagem inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const dispensa = parsed.data.action === "create" && !parsed.data.payload.approval_required;
  const authz = await requireRole(dispensa ? "manager" : "agent", {
    requestId,
    resource: "marketing_posts",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const admin = createAdminClient();

  const actor = {
    organizationId: orgId,
    actorUserId: authz.user.id,
    actorRole: authz.org.role,
    requestId,
    db: admin,
  };
  try {
    const post = parsed.data.action === "duplicate"
      ? await duplicateMarketingPost(actor, {
          sourcePostId: parsed.data.source_post_id,
          ...(parsed.data.title ? { newTitle: parsed.data.title } : {}),
        })
      : await createMarketingPost(actor, parsed.data.payload);
    return ok(post, { status: 201, requestId });
  } catch (err) {
    return fail(
      err instanceof MarketingServiceError ? err.code : "internal_error",
      err instanceof MarketingServiceError ? err.message : "Não foi possível salvar a postagem.",
      err instanceof MarketingServiceError ? err.httpStatus : 500,
      { requestId },
    );
  }
}
