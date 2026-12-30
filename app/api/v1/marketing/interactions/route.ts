import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { MARKETING_NETWORKS } from "@/lib/channels/marketing/contracts";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  deleteMarketingSavedReply,
  listMarketingInteractionsPaginated,
  listMarketingSavedReplies,
  replyToMarketingInteraction,
  saveMarketingSavedReply,
  updateMarketingInteraction,
} from "@/lib/marketing/interactions";

const listInteractionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(25),
  resolution_status: z.enum(["unresolved", "in_progress", "resolved", "archived"]).optional(),
  network: z.enum(MARKETING_NETWORKS).optional(),
  interaction_kind: z.enum(["comment", "mention", "dm", "review"]).optional(),
  post_id: z.string().uuid().optional(),
  assignee_user_id: z.string().uuid().optional(),
  search: z.string().trim().max(100).optional(),
  include_saved_replies: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

const postInteractionBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("reply"),
    interaction_id: z.string().uuid(),
    reply_text: z.string().trim().min(1, "Digite a resposta.").max(4000),
    mark_resolved: z.boolean().default(true),
  }),
  z.object({
    action: z.literal("save_reply"),
    id: z.string().uuid().optional(),
    title: z.string().trim().min(2, "Informe o título da resposta rápida.").max(120),
    body: z.string().trim().min(1, "Informe o conteúdo da resposta rápida.").max(4000),
    networks: z.array(z.enum(MARKETING_NETWORKS)).max(15).default([]),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  }),
]);

const patchInteractionBodySchema = z.object({
  interaction_id: z.string().uuid("Informe a interação a atualizar."),
  resolution_status: z.enum(["unresolved", "in_progress", "resolved", "archived"]).optional(),
  assignee_user_id: z.string().uuid().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  internal_note: z.string().trim().min(1).max(2000).optional(),
  contact_id: z.string().uuid().nullable().optional(),
  conversation_id: z.string().uuid().nullable().optional(),
});

const deleteSavedReplyQuerySchema = z.object({
  saved_reply_id: z.string().uuid("Informe o identificador da resposta salva."),
});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = listInteractionsQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );

  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Filtros de interações inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_interactions",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  try {
    const shouldLoadReplies = parsed.data.include_saved_replies ?? parsed.data.page === 1;
    const [result, savedReplies] = await Promise.all([
      listMarketingInteractionsPaginated({
        organizationId: authz.org.orgId,
        page: parsed.data.page,
        pageSize: parsed.data.page_size,
        resolutionStatus: parsed.data.resolution_status,
        network: parsed.data.network,
        interactionKind: parsed.data.interaction_kind,
        postId: parsed.data.post_id,
        assigneeUserId: parsed.data.assignee_user_id,
        search: parsed.data.search,
      }),
      shouldLoadReplies ? listMarketingSavedReplies(authz.org.orgId) : Promise.resolve(undefined),
    ]);

    return ok(
      {
        interactions: result.items,
        ...(savedReplies !== undefined ? { savedReplies } : {}),
      },
      {
        requestId,
        meta: {
          total: result.pagination.total,
          has_more: result.pagination.hasMore,
          page: result.pagination.page,
          page_size: result.pagination.pageSize,
          total_pages: result.pagination.totalPages,
        },
      },
    );
  } catch (err) {
    return fail(
      "internal_error",
      err instanceof Error ? err.message : "Erro ao carregar interações sociais.",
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

  const parsed = postInteractionBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados inválidos para interação social.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const minRole = parsed.data.action === "save_reply" ? "manager" : "agent";
  const authz = await requireRole(minRole, {
    requestId,
    resource: "marketing_interactions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;

  try {
    if (parsed.data.action === "reply") {
      const updated = await replyToMarketingInteraction({
        organizationId: orgId,
        interactionId: parsed.data.interaction_id,
        actorUserId: authz.user.id,
        actorRole: authz.org.role,
        replyText: parsed.data.reply_text,
        markResolved: parsed.data.mark_resolved,
      });

      void audit({
        action: "marketing.interaction_replied",
        actorUserId: authz.user.id,
        organizationId: orgId,
        resourceType: "marketing_social_interaction",
        resourceId: parsed.data.interaction_id,
        requestId,
      });

      return ok(updated, { requestId });
    }

    const saved = await saveMarketingSavedReply({
      organizationId: orgId,
      actorUserId: authz.user.id,
      id: parsed.data.id,
      title: parsed.data.title,
      body: parsed.data.body,
      networks: parsed.data.networks,
      tags: parsed.data.tags,
    });

    void audit({
      action: "marketing.saved_reply_updated",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_saved_reply",
      resourceId: saved.id as string,
      requestId,
    });

    return ok(saved, { status: parsed.data.id ? 200 : 201, requestId });
  } catch (err) {
    const typed = err as Error & { code?: string; status?: number; details?: unknown };
    return fail(
      typed.code ?? "internal_error",
      typed.message || "Não foi possível processar a ação na interação social.",
      typed.status ?? 500,
      { requestId, details: typed.details },
    );
  }
}

export async function PATCH(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = patchInteractionBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados de atualização inválidos.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_interactions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;

  try {
    const updated = await updateMarketingInteraction({
      organizationId: orgId,
      interactionId: parsed.data.interaction_id,
      actorUserId: authz.user.id,
      resolutionStatus: parsed.data.resolution_status,
      assigneeUserId: parsed.data.assignee_user_id,
      tags: parsed.data.tags,
      internalNoteBody: parsed.data.internal_note,
      contactId: parsed.data.contact_id,
      conversationId: parsed.data.conversation_id,
    });

    void audit({
      action: "marketing.interaction_updated",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_social_interaction",
      resourceId: parsed.data.interaction_id,
      requestId,
      metadata: {
        resolution_status: parsed.data.resolution_status ?? null,
        linked_contact: parsed.data.contact_id !== undefined,
      },
    });

    return ok(updated, { requestId });
  } catch (err) {
    const typed = err as Error & { code?: string; status?: number };
    return fail(
      typed.code ?? "internal_error",
      typed.message || "Erro ao atualizar a interação social.",
      typed.status ?? 500,
      { requestId },
    );
  }
}

export async function DELETE(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const parsed = deleteSavedReplyQuerySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams.entries()),
  );
  if (!parsed.success) {
    return fail("validation_failed", "Identificador de resposta rápida inválido.", 422, {
      requestId,
    });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_interactions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;

  try {
    await deleteMarketingSavedReply({
      organizationId: orgId,
      replyId: parsed.data.saved_reply_id,
    });

    void audit({
      action: "marketing.saved_reply_updated",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_saved_reply",
      resourceId: parsed.data.saved_reply_id,
      requestId,
      metadata: { deleted: true },
    });

    return ok({ deleted: true, id: parsed.data.saved_reply_id }, { requestId });
  } catch (err) {
    const typed = err as Error & { code?: string; status?: number };
    return fail(
      typed.code ?? "internal_error",
      typed.message || "Erro ao remover resposta rápida.",
      typed.status ?? 500,
      { requestId },
    );
  }
}
