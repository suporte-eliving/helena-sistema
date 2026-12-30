import { createHash, randomUUID } from "node:crypto";
import { getDecryptedConnectionForAuthorizedTarget } from "@/lib/channels/marketing/store";
import { prepareSocialReply } from "@/lib/channels/marketing/replies";

import { getNetworkLabel, getProviderTitle } from "@/lib/channels/marketing/contracts";
import { createAdminClient } from "@/lib/supabase/admin";

export type InteractionResolutionStatus = "unresolved" | "in_progress" | "resolved" | "archived";
export type SocialInteractionKind = "comment" | "mention" | "dm" | "review";

export interface InternalInteractionNote {
  id: string;
  author_user_id: string;
  body: string;
  created_at: string;
}

export type ReplyWindowEvaluation =
  | { allowed: true; expiresAt: string | null }
  | {
      allowed: false;
      code: "marketing_janela_resposta_expirada";
      message: string;
      expiresAt: string;
    };

/**
 * Valida se a janela oficial de resposta da rede social (`reply_window_expires_at`) ainda está aberta.
 */
export function evaluateInteractionReplyWindow(
  replyWindowExpiresAt: string | null | undefined,
  now = new Date(),
): ReplyWindowEvaluation {
  if (!replyWindowExpiresAt) {
    return { allowed: true, expiresAt: null };
  }

  const expMs = Date.parse(replyWindowExpiresAt);
  if (Number.isFinite(expMs) && expMs <= now.getTime()) {
    return {
      allowed: false,
      code: "marketing_janela_resposta_expirada",
      expiresAt: replyWindowExpiresAt,
      message:
        "A janela oficial de resposta desta rede social expirou. Abra a publicação ou caixa nativa da rede para interagir diretamente, ou vincule o perfil a um contato do CRM para atendimento ativo por canal permitido.",
    };
  }

  return { allowed: true, expiresAt: replyWindowExpiresAt };
}

function sanitizeSearch(term: string): string {
  return term.replace(/[%_,()\\]/g, " ").trim().slice(0, 80);
}

export async function listMarketingInteractionsPaginated(params: {
  organizationId: string;
  page?: number;
  pageSize?: number;
  resolutionStatus?: InteractionResolutionStatus;
  network?: string;
  interactionKind?: SocialInteractionKind;
  postId?: string;
  assigneeUserId?: string;
  search?: string;
}) {
  const admin = createAdminClient();
  const page = Math.max(params.page ?? 1, 1);
  const pageSize = Math.min(Math.max(params.pageSize ?? 25, 1), 100);
  const fromIdx = (page - 1) * pageSize;
  const toIdx = fromIdx + pageSize - 1;

  let query = admin
    .from("marketing_social_interactions")
    .select(
      "id, organization_id, destination_grant_id, delivery_id, post_id, contact_id, conversation_id, provider, network, interaction_kind, external_interaction_id, author_name, author_handle, author_external_id, body, rating, resolution_status, assignee_user_id, tags, internal_notes, reply_window_expires_at, last_replied_at, last_reply_text, occurred_at, created_at, updated_at",
      { count: "exact" },
    )
    .eq("organization_id", params.organizationId);

  if (params.resolutionStatus) query = query.eq("resolution_status", params.resolutionStatus);
  if (params.network) query = query.eq("network", params.network);
  if (params.interactionKind) query = query.eq("interaction_kind", params.interactionKind);
  if (params.postId) query = query.eq("post_id", params.postId);
  if (params.assigneeUserId) query = query.eq("assignee_user_id", params.assigneeUserId);

  if (params.search) {
    const safe = sanitizeSearch(params.search);
    if (safe.length > 0) {
      query = query.or(`author_name.ilike.%${safe}%,author_handle.ilike.%${safe}%,body.ilike.%${safe}%`);
    }
  }

  const { data: rows, count, error } = await query
    .order("occurred_at", { ascending: false })
    .range(fromIdx, toIdx);

  if (error) {
    throw new Error("Não foi possível consultar as interações sociais.");
  }

  const items = rows ?? [];
  const contactIds = [
    ...new Set(
      items
        .map((r) => r.contact_id as string | null)
        .filter((id): id is string => Boolean(id)),
    ),
  ];

  const contactsMap = new Map<string, { id: string; name: string | null; phone: string | null; email: string | null }>();
  if (contactIds.length > 0) {
    const { data: contactsRows } = await admin
      .from("contacts")
      .select("id, organization_id, name, phone, email")
      .eq("organization_id", params.organizationId)
      .in("id", contactIds);

    for (const c of contactsRows ?? []) {
      contactsMap.set(c.id as string, {
        id: c.id as string,
        name: (c.name as string | null) ?? null,
        phone: (c.phone as string | null) ?? null,
        email: (c.email as string | null) ?? null,
      });
    }
  }

  const now = new Date();
  const total = count ?? 0;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);

  return {
    items: items.map((row) => {
      const windowEval = evaluateInteractionReplyWindow(
        row.reply_window_expires_at as string | null,
        now,
      );
      return {
        ...row,
        network_label: getNetworkLabel(row.network as string),
        provider_title: getProviderTitle(row.provider as string),
        linked_contact: row.contact_id ? (contactsMap.get(row.contact_id as string) ?? null) : null,
        reply_window_open: windowEval.allowed,
        reply_window_warning: windowEval.allowed ? null : windowEval.message,
      };
    }),
    pagination: {
      page,
      pageSize,
      total,
      totalPages,
      hasMore: page < totalPages,
    },
  };
}

export async function updateMarketingInteraction(params: {
  organizationId: string;
  interactionId: string;
  actorUserId: string;
  resolutionStatus?: InteractionResolutionStatus;
  assigneeUserId?: string | null;
  tags?: string[];
  internalNoteBody?: string;
  contactId?: string | null;
  conversationId?: string | null;
}) {
  const admin = createAdminClient();
  const { data: existing, error: loadError } = await admin
    .from("marketing_social_interactions")
    .select("id, organization_id, internal_notes")
    .eq("organization_id", params.organizationId)
    .eq("id", params.interactionId)
    .maybeSingle();

  if (loadError || !existing) {
    throw Object.assign(new Error("Interação social não encontrada nesta empresa."), {
      code: "not_found",
      status: 404,
    });
  }

  if (params.contactId) {
    const { data: contactRow } = await admin
      .from("contacts")
      .select("id, organization_id")
      .eq("organization_id", params.organizationId)
      .eq("id", params.contactId)
      .maybeSingle();
    if (!contactRow) {
      throw Object.assign(new Error("Contato informado não pertence a esta empresa."), {
        code: "validation_failed",
        status: 422,
      });
    }
  }

  if (params.conversationId) {
    const { data: convRow } = await admin
      .from("conversations")
      .select("id, organization_id")
      .eq("organization_id", params.organizationId)
      .eq("id", params.conversationId)
      .maybeSingle();
    if (!convRow) {
      throw Object.assign(new Error("Conversa informada não pertence a esta empresa."), {
        code: "validation_failed",
        status: 422,
      });
    }
  }

  const patch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (params.resolutionStatus !== undefined) patch.resolution_status = params.resolutionStatus;
  if (params.assigneeUserId !== undefined) patch.assignee_user_id = params.assigneeUserId;
  if (params.tags !== undefined) patch.tags = params.tags;
  if (params.contactId !== undefined) patch.contact_id = params.contactId;
  if (params.conversationId !== undefined) patch.conversation_id = params.conversationId;

  if (params.internalNoteBody && params.internalNoteBody.trim()) {
    const prevNotes = Array.isArray(existing.internal_notes)
      ? (existing.internal_notes as InternalInteractionNote[])
      : [];
    const nextNote: InternalInteractionNote = {
      id: randomUUID(),
      author_user_id: params.actorUserId,
      body: params.internalNoteBody.trim(),
      created_at: new Date().toISOString(),
    };
    patch.internal_notes = [...prevNotes, nextNote];
  }

  const { data: updated, error: updateError } = await admin
    .from("marketing_social_interactions")
    .update(patch)
    .eq("organization_id", params.organizationId)
    .eq("id", params.interactionId)
    .select("*")
    .single();

  if (updateError || !updated) {
    throw new Error("Não foi possível atualizar a interação social.");
  }

  return updated;
}

export async function replyToMarketingInteraction(params: {
  organizationId: string;
  interactionId: string;
  actorUserId: string;
  replyText: string;
  markResolved?: boolean;
  now?: Date;
  actorRole?: string;
}) {
  const db = createAdminClient();
  const error = (message: string, status = 409) => Object.assign(new Error(message), { status, code: "marketing_reply_failed" });
  const { data: row, error: readError } = await db.from("marketing_social_interactions")
    .select("*").eq("organization_id", params.organizationId).eq("id", params.interactionId).maybeSingle();
  if (readError || !row) throw error("Interação não encontrada nesta empresa.", 404);
  const interaction = row as unknown as Record<string, unknown>;
  const text = params.replyText.trim();
  if (!text || text.length > 2200) throw error("Informe uma resposta de até 2200 caracteres.", 422);
  const window = evaluateInteractionReplyWindow(interaction.reply_window_expires_at as string | null, params.now);
  if (!window.allowed) throw error(window.message, 422);
  const { data: grant } = await db.from("marketing_destination_grants").select("connection_id, destination_uuid")
    .eq("id", String(interaction.destination_grant_id)).eq("organization_id", params.organizationId).maybeSingle();
  if (!grant) throw error("Destino sem autorização ativa nesta empresa.", 403);
  const { data: destination } = await db.from("marketing_remote_destinations").select("remote_destination_id")
    .eq("id", grant.destination_uuid).eq("connection_id", grant.connection_id).maybeSingle();
  if (!destination) throw error("Destino não encontrado.", 404);
  const authorized = await getDecryptedConnectionForAuthorizedTarget(params.organizationId, grant.connection_id,
    destination.remote_destination_id, { userId: params.actorUserId, userRole: params.actorRole ?? "agent", db });
  if (authorized.provider !== interaction.provider) throw error("Conector divergente da interação.", 403);
  const context = (interaction.reply_context ?? {}) as Record<string, unknown>;
  if (!context.postId && typeof interaction.delivery_id === "string") {
    const { data: delivery } = await db.from("marketing_deliveries").select("remote_id")
      .eq("id", interaction.delivery_id).eq("organization_id", params.organizationId)
      .eq("destination_id", destination.remote_destination_id).maybeSingle();
    context.postId = delivery?.remote_id;
  }
  const send = prepareSocialReply({ provider: authorized.provider, network: interaction.network, apiKey: authorized.apiKey,
    accountId: destination.remote_destination_id, kind: interaction.interaction_kind,
    context, externalId: interaction.external_interaction_id, text });
  const key = createHash("sha256").update(`${params.organizationId}:${params.interactionId}:${text}`).digest("hex");
  if (interaction.reply_dispatch_status === "sent" && interaction.reply_dispatch_key === key) return row;
  if (["sending", "unknown"].includes(String(interaction.reply_dispatch_status))) throw error("Envio em andamento ou sem confirmação. Confira a rede antes de repetir.");
  let claim = db.from("marketing_social_interactions").update({ reply_dispatch_key: key, reply_dispatch_status: "sending" } as never)
    .eq("id", params.interactionId).eq("organization_id", params.organizationId);
  claim = interaction.reply_dispatch_key ? claim.eq("reply_dispatch_key", String(interaction.reply_dispatch_key)).eq("reply_dispatch_status", String(interaction.reply_dispatch_status)) : claim.is("reply_dispatch_key", null);
  const { data: claimed, error: claimError } = await claim.select("id").maybeSingle();
  if (claimError || !claimed) throw error("Outra operação está processando esta resposta.");
  let response: Response;
  try {
    response = await send(key);
  } catch {
    await db.from("marketing_social_interactions").update({ reply_dispatch_status: "unknown" } as never).eq("id", params.interactionId).eq("organization_id", params.organizationId).eq("reply_dispatch_key", key);
    throw error("A rede não confirmou a resposta. Confira a caixa nativa antes de repetir.", 502);
  }
  const result = await response.json().catch(() => null) as Record<string, unknown> | null;
  const receipt = result?.data as Record<string, unknown> | undefined;
  const reply = result?.reply as Record<string, unknown> | undefined;
  const remoteId = receipt?.commentId ?? receipt?.messageId ?? receipt?.id ?? reply?.id ?? (result?.message as Record<string, unknown> | undefined)?.id;
  if (!response.ok || !remoteId) {
    await db.from("marketing_social_interactions").update({ reply_dispatch_status: response.status >= 400 && response.status < 500 ? "failed" : "unknown" } as never).eq("id", params.interactionId).eq("organization_id", params.organizationId).eq("reply_dispatch_key", key);
    throw error("Resposta não confirmada pelo provedor. Confira permissões e a caixa nativa.", 502);
  }
  const now = (params.now ?? new Date()).toISOString();
  const { data: updated, error: saveError } = await db.from("marketing_social_interactions").update({
    reply_dispatch_status: "sent", reply_receipt: { id: remoteId, provider: authorized.provider, confirmed_at: now },
    last_replied_at: now, last_reply_text: text, resolution_status: params.markResolved === false ? "in_progress" : "resolved", updated_at: now,
  } as never).eq("id", params.interactionId).eq("organization_id", params.organizationId).eq("reply_dispatch_key", key).select("*").single();
  if (saveError) throw error("Resposta enviada, mas o recibo local não foi salvo. Confira a rede antes de repetir.", 502);
  return updated;
}

export async function listMarketingSavedReplies(organizationId: string) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("marketing_saved_replies")
    .select("id, organization_id, title, body, networks, tags, created_by, created_at, updated_at")
    .eq("organization_id", organizationId)
    .order("title", { ascending: true });

  if (error) {
    throw new Error("Não foi possível carregar as respostas rápidas salvas.");
  }
  return data ?? [];
}

export async function saveMarketingSavedReply(params: {
  organizationId: string;
  actorUserId: string;
  id?: string;
  title: string;
  body: string;
  networks?: string[];
  tags?: string[];
}) {
  const admin = createAdminClient();
  const nowIso = new Date().toISOString();

  if (params.id) {
    const { data, error } = await admin
      .from("marketing_saved_replies")
      .update({
        title: params.title.trim(),
        body: params.body.trim(),
        networks: params.networks ?? [],
        tags: params.tags ?? [],
        updated_at: nowIso,
      })
      .eq("organization_id", params.organizationId)
      .eq("id", params.id)
      .select("id, organization_id, title, body, networks, tags, created_by, created_at, updated_at")
      .maybeSingle();

    if (error || !data) {
      throw Object.assign(new Error("Resposta salva não encontrada."), {
        code: "not_found",
        status: 404,
      });
    }
    return data;
  }

  const insertPayload = {
    organization_id: params.organizationId,
    title: params.title.trim(),
    body: params.body.trim(),
    networks: params.networks ?? [],
    tags: params.tags ?? [],
    created_by: params.actorUserId,
  };

  const { data, error } = await admin
    .from("marketing_saved_replies")
    .insert(insertPayload)
    .select("id, organization_id, title, body, networks, tags, created_by, created_at, updated_at")
    .single();

  if (error || !data) {
    throw new Error("Não foi possível salvar a resposta rápida.");
  }
  return data;
}

export async function deleteMarketingSavedReply(params: {
  organizationId: string;
  replyId: string;
}) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("marketing_saved_replies")
    .delete()
    .eq("organization_id", params.organizationId)
    .eq("id", params.replyId)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    throw Object.assign(new Error("Resposta rápida não encontrada."), {
      code: "not_found",
      status: 404,
    });
  }
}
