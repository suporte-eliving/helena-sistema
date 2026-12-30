import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  createMarketingApprovalLink,
  listMarketingApprovalLinks,
  revokeMarketingApprovalLink,
} from "@/lib/marketing/external-links";

const listLinksQuerySchema = z.object({
  post_id: z.string().uuid().optional(),
});

const createLinkBodySchema = z.object({
  post_id: z.string().uuid("Informe a postagem para emitir o link externo."),
  reviewer_label: z.string().trim().min(2).max(120).optional(),
  expires_in_hours: z.number().int().min(1).max(720).optional(),
});

const revokeLinkQuerySchema = z.object({
  id: z.string().uuid("Informe o identificador do link de aprovação."),
});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = listLinksQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", "Filtro de links inválido.", 422, { requestId });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_approval_links",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  try {
    const links = await listMarketingApprovalLinks(authz.org.orgId, parsed.data.post_id);
    return ok(links, { requestId });
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao listar links de aprovação.",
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

  const parsed = createLinkBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados inválidos para criação do link externo.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_approval_links",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  try {
    const result = await createMarketingApprovalLink({
      organizationId: authz.org.orgId,
      postId: parsed.data.post_id,
      actorUserId: authz.user.id,
      reviewerLabel: parsed.data.reviewer_label,
      expiresInHours: parsed.data.expires_in_hours,
      requestId,
    });

    return ok(result, { status: 201, requestId });
  } catch (err) {
    const typed = err as Error & { code?: string; status?: number };
    return fail(
      typed.code ?? "internal_error",
      typed.message || "Erro ao emitir link de aprovação.",
      typed.status ?? 500,
      { requestId },
    );
  }
}

export async function DELETE(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = revokeLinkQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", "Informe o identificador do link a revogar.", 422, {
      requestId,
    });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_approval_links",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  try {
    await revokeMarketingApprovalLink({
      organizationId: authz.org.orgId,
      linkId: parsed.data.id,
      actorUserId: authz.user.id,
      requestId,
    });
    return ok({ revoked: true, id: parsed.data.id }, { requestId });
  } catch (err) {
    const typed = err as Error & { code?: string; status?: number };
    return fail(
      typed.code ?? "internal_error",
      typed.message || "Não foi possível revogar o link.",
      typed.status ?? 500,
      { requestId },
    );
  }
}
