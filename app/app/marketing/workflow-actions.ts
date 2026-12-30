"use server";
import { impedimentoDaMarca } from "@/lib/channels/marketing/aprovacao-da-marca";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requireRole } from "@/lib/auth/require-role";
import {
  isValidIanaTimeZone,
  localDateTimeToUtcIso,
  marketingPostPayloadSchema,
} from "@/lib/channels/marketing/contracts";
import {
  approveMarketingPost,
  cancelMarketingPost,
  cancelarESalvarRascunho,
  createMarketingPost,
  duplicateMarketingPost,
  requestChangesOnMarketingPost,
  rescheduleMarketingPost,
  retryMarketingPost,
  saveMarketingPost,
  scheduleMarketingPost,
  submitMarketingPostForReview,
  type MarketingActorContext,
} from "@/lib/channels/marketing/service";
import { env } from "@/lib/env";
import { supportWriteError } from "@/lib/impersonate/support";
import { horarioEditorial } from "@/lib/marketing/horario-editorial";
import { agendamentoDoCalendario } from "@/lib/marketing/agendamento-editorial";
import { confirmaAgendamento, confirmaCancelamento, reservaConferida, temInstante } from "@/lib/marketing/status-editorial";
import {
  createMarketingApprovalLink,
  revokeMarketingApprovalLink,
} from "@/lib/marketing/external-links";
import { createAdminClient } from "@/lib/supabase/admin";

type ActionResult<T = Record<string, unknown>> =
  | { ok: true; data: T }
  | { ok: false; error: string };

function asUntyped(db: ReturnType<typeof createAdminClient>) {
  return db as unknown as {
    from: (table: string) => ReturnType<ReturnType<typeof createAdminClient>["from"]>;
  };
}

const revisaoDesatualizada = "A postagem mudou. Atualize a página e confira a revisão antes de continuar.";
const cancelamentoIncerto = "Não foi possível confirmar o cancelamento. Verifique o recibo antes de repetir a ação.";

const canceleAntes = "Para editar o conteúdo, cancele o agendamento primeiro.";
const agendamentoIncerto = "Não foi possível confirmar o horário. Confira a fila antes de tentar novamente.";

const saveDraftInputSchema = z.object({
  postId: z.string().uuid().optional(),
  expectedRevision: z.number().int().positive().optional(),
  organizationId: z.string().uuid(),
  payload: marketingPostPayloadSchema,
  cancelarESalvar: z.object({
    confirmCancel: z.literal(true),
    expectedScheduledFor: z.string().datetime({ offset: true }),
    expectedUpdatedAt: z.string().datetime({ offset: true }),
    preservar: z.array(z.enum(["due_at","tags","media_items","targets","target_overrides"])).max(5),
  }).strict().optional(),
});

export async function saveMarketingPostDraftAction(
  rawInput: unknown,
): Promise<ActionResult<{ postId: string; revision: number; status: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para salvar postagens." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsed = saveDraftInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Revise os dados da postagem." };
  }

  const db = createAdminClient();
  const udb = asUntyped(db);
  const orgId = authz.org.orgId;
  const { postId, payload, cancelarESalvar } = parsed.data;
  if (cancelarESalvar && (!postId || !parsed.data.expectedRevision)) {
    return { ok: false, error: revisaoDesatualizada };
  }
  if (parsed.data.organizationId !== orgId) {
    return { ok: false, error: "A empresa ativa mudou. Reabra o editor na empresa correta." };
  }

  if (payload.scheduled_local_at && payload.scheduled_local_at.trim()) {
    try {
      localDateTimeToUtcIso(payload.scheduled_local_at, payload.scheduled_timezone);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Data ou fuso horário inválido.",
      };
    }
  }

  const actorCtx: MarketingActorContext = {
    organizationId: orgId,
    actorUserId: authz.user.id,
    actorRole: authz.org.role,
    db,
  };

  try {
    if (!postId) {
      const created = await createMarketingPost(actorCtx, payload);
      const createdId = String(created.id ?? "");
      const createdRev = Number(created.revision ?? 1);
      if (!createdId || !Number.isSafeInteger(created.revision) || createdRev < 1) {
        return { ok: false, error: "Gravação não confirmada. Confira as postagens antes de tentar novamente." };
      }
      const createdStatus = String(created.status ?? "draft");

      revalidatePath("/app/marketing", "layout");
      return {
        ok: true,
        data: { postId: createdId, revision: createdRev, status: createdStatus },
      };
    }

    const { data: existingRow, error: readError } = await udb
      .from("marketing_posts")
      .select(cancelarESalvar
        ? "organization_id,id,revision,approved_revision,status,scheduled_for,updated_at,approval_required,brand_id,due_at,tags,media_items,targets,target_overrides"
        : "id, revision, status, approval_required, brand_id")
      .eq("id", postId)
      .eq("organization_id", orgId)
      .maybeSingle();

    const existing = existingRow as Record<string, unknown> | null;
    if (readError) return { ok: false, error: "Não foi possível conferir a revisão da postagem." };
    if (!existing) {
      return { ok: false, error: "Postagem não encontrada nesta empresa." };
    }
    if (!parsed.data.expectedRevision || existing.revision !== parsed.data.expectedRevision) {
      return { ok: false, error: revisaoDesatualizada };
    }
    // Um formulário aberto antes de a peça ser agendada também deve parar
    // aqui. Cancelar e salvar separadamente poderia perder a reserva.
    if (existing.status === "scheduled" && !cancelarESalvar) return { ok: false, error: canceleAntes };
    const reserva = cancelarESalvar && reservaConferida(existing, orgId, postId, parsed.data.expectedRevision, cancelarESalvar);
    if (cancelarESalvar && (!reserva || existing.approved_revision !== parsed.data.expectedRevision)) {
      return { ok: false, error: revisaoDesatualizada };
    }
    if (existing.approval_required !== false && !payload.approval_required) {
      return { ok: false, error: "Esta postagem exige aprovação. Mantenha a revisão obrigatória." };
    }
    if (existing.brand_id && existing.brand_id !== payload.brand_id) {
      const motivo = await impedimentoDaMarca(db, orgId, existing.brand_id, "trocar", {
        userId: authz.user.id, role: authz.org.role,
      });
      if (motivo) return { ok: false, error: motivo };
    }
    if (!payload.approval_required) {
      const motivo = await impedimentoDaMarca(db, orgId, payload.brand_id, "dispensar");
      if (motivo) return { ok: false, error: motivo };
    }

    const currentStatus = String(existing.status ?? "draft");
    if (["processing", "published", "partial", "failed", "unknown"].includes(currentStatus)) {
      return {
        ok: false,
        error:
          "Postagens em envio ou já processadas não podem ser sobrescritas. Use Duplicar como novo rascunho.",
      };
    }

    const currentRevision = parsed.data.expectedRevision;

    if (cancelarESalvar && reserva) {
      const draft: Record<string, unknown> = { ...payload, scheduled_local_at: null };
      // A tela mascara referências privadas e edita só a data do prazo. Campos
      // inalterados vêm da mesma revisão no banco, nunca de uma prévia assinada.
      for (const campo of cancelarESalvar.preservar) {
        if (!Object.hasOwn(existing, campo)) return { ok: false, error: revisaoDesatualizada };
        draft[campo] = existing[campo];
      }
      const gravado = await cancelarESalvarRascunho(actorCtx, {
        id: postId, revision: currentRevision, reserva, confirmCancel: cancelarESalvar.confirmCancel, payload: draft,
      });
      if (gravado?.id !== postId || gravado.organization_id !== orgId || gravado.status !== "draft" ||
          gravado.revision !== currentRevision + 1 || gravado.scheduled_for !== null ||
          gravado.approved_revision !== null) {
        return { ok: false, error: "Gravação não confirmada. Confira as postagens antes de tentar novamente." };
      }
      revalidatePath("/app/marketing", "layout");
      return { ok: true, data: { postId, revision: currentRevision + 1, status: "draft" } };
    }

    const saved = await saveMarketingPost(actorCtx, {
      id: postId,
      revision: currentRevision,
      payload,
    });

    if (saved?.id !== postId || typeof saved.revision !== "number" ||
        !Number.isSafeInteger(saved.revision) || saved.revision <= currentRevision ||
        (currentStatus === "cancelled" && (saved.organization_id !== orgId ||
          saved.status !== "draft" || saved.revision !== currentRevision + 1))) {
      return { ok: false, error: "Gravação não confirmada. Confira as postagens antes de tentar novamente." };
    }
    revalidatePath("/app/marketing", "layout");
    return {
      ok: true,
      data: {
        postId,
        revision: saved.revision,
        status: String(saved.status ?? "draft"),
      },
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Não foi possível salvar a revisão da postagem.",
    };
  }
}

export async function duplicateMarketingPostAction(rawInput: {
  sourcePostId: string;
}): Promise<ActionResult<{ newPostId: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para duplicar postagens." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsedId = z.string().uuid().safeParse(rawInput?.sourcePostId);
  if (!parsedId.success) return { ok: false, error: "Postagem de origem inválida." };

  const db = createAdminClient();
  const actorCtx: MarketingActorContext = {
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    actorRole: authz.org.role,
    db,
  };

  try {
    const duplicated = await duplicateMarketingPost(actorCtx, {
      sourcePostId: parsedId.data,
    });

    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { newPostId: String(duplicated.id) } };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Não foi possível duplicar a postagem.",
    };
  }
}

const transitionInputSchema = z.object({
  postId: z.string().uuid(),
  expectedRevision: z.number().int().positive(),
  operation: z.enum([
    "review",
    "approve",
    "request_changes",
    "schedule",
    "publish_now",
    "reschedule",
    "cancel",
    "retry",
  ]),
  reason: z.string().trim().max(1500).optional(),
  expectedScheduledFor: z.string().datetime({ offset: true }).optional(),
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  confirmCancel: z.boolean().optional(),
  localDateTime: z.string().trim().max(40).optional(),
  timeZone: z.string().trim().max(80).optional(),
});

export async function transitionMarketingPostWorkflowAction(
  rawInput: unknown,
): Promise<ActionResult<{ status: string; scheduledFor?: string; updatedAt?: string; conflictWarning?: string | null }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para alterar o fluxo editorial." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsed = transitionInputSchema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: "Comando editorial inválido." };

  const d = parsed.data;
  // Com dispensa de revisão, a aprovação seria gravada antes da verificação no agendamento.
  if ((d.operation === "schedule" || d.operation === "publish_now") && env.MARKETING_PUBLICATION_FLOW !== "editorial") {
    return {
      ok: false,
      error: "A fila editorial está pausada. A postagem não foi agendada. Confira o fluxo de publicação com o administrador.",
    };
  }

  const db = createAdminClient();
  const udb = asUntyped(db);
  const orgId = authz.org.orgId;

  const { data: postRow, error: readError } = await udb
    .from("marketing_posts")
    .select(
      "id, organization_id, revision, approved_revision, approval_required, status, entry_kind, targets, scheduled_for, scheduled_timezone, updated_at",
    )
    .eq("id", d.postId)
    .eq("organization_id", orgId)
    .maybeSingle();

  const post = postRow as Record<string, unknown> | null;
  if (readError) return { ok: false, error: "Não foi possível conferir a revisão da postagem." };
  if (!post) return { ok: false, error: "Postagem não encontrada nesta empresa." };

  if (post.revision !== d.expectedRevision) return { ok: false, error: revisaoDesatualizada };
  const revision = d.expectedRevision;
  const approvedRevision =
    typeof post.approved_revision === "number" ? post.approved_revision : null;
  const approvalRequired = post.approval_required !== false;
  const currentStatus = String(post.status ?? "draft");
  const reserva = reservaConferida(post, orgId, d.postId, revision, {
    expectedScheduledFor: d.expectedScheduledFor, expectedUpdatedAt: d.expectedUpdatedAt,
  });
  if (d.operation === "cancel" || d.operation === "reschedule") {
    if (!reserva || (d.operation === "cancel" && !d.confirmCancel)) {
      return { ok: false, error: revisaoDesatualizada };
    }
  } else if (currentStatus === "scheduled") {
    // Ações de outra aba não podem converter a programação existente em publicação imediata.
    return { ok: false, error: revisaoDesatualizada };
  }
  const targets = Array.isArray(post.targets)
    ? (post.targets as Array<Record<string, unknown>>)
    : [];

  const actorCtx: MarketingActorContext = {
    organizationId: orgId,
    actorUserId: authz.user.id,
    actorRole: authz.org.role,
    db,
  };

  try {
    if (d.operation === "review") {
      const updated = await submitMarketingPostForReview(actorCtx, {
        id: d.postId,
        revision,
      });
      revalidatePath("/app/marketing", "layout");
      return { ok: true, data: { status: String(updated.status ?? "review") } };
    }

    if (d.operation === "request_changes") {
      const note = d.reason?.trim() || "Ajustes solicitados na revisão.";
      const updated = await requestChangesOnMarketingPost(actorCtx, {
        id: d.postId,
        revision,
        note,
      });
      revalidatePath("/app/marketing", "layout");
      return { ok: true, data: { status: String(updated.status ?? "changes_requested") } };
    }

    if (d.operation === "approve") {
      const updated = await approveMarketingPost(actorCtx, {
        id: d.postId,
        revision,
        note: d.reason,
      });
      revalidatePath("/app/marketing", "layout");
      return { ok: true, data: { status: String(updated.status ?? "approved") } };
    }

    if (d.operation === "cancel") {
      if (!reserva) return { ok: false, error: revisaoDesatualizada };
      const updated = await cancelMarketingPost(actorCtx, {
        id: d.postId, revision, reserva,
      });
      if (!confirmaCancelamento(updated, orgId, d.postId, revision, reserva.expectedScheduledFor)) {
        return { ok: false, error: cancelamentoIncerto };
      }
      revalidatePath("/app/marketing", "layout");
      return { ok: true, data: { status: "cancelled" } };
    }

    if (d.operation === "retry") {
      const updated = await retryMarketingPost(actorCtx, {
        id: d.postId,
        revision,
      });
      // O processamento global pertence ao agendador. Este clique só registra a revisão escolhida.
      const finalStatus = String(updated.status ?? "scheduled");
      revalidatePath("/app/marketing", "layout");
      return { ok: true, data: { status: finalStatus } };
    }

    // schedule | publish_now | reschedule
    if (targets.length === 0) {
      return {
        ok: false,
        error: "Selecione pelo menos uma conta de destino antes de agendar ou publicar.",
      };
    }

    if (approvalRequired && (approvedRevision !== revision ||
        (currentStatus !== "approved" && currentStatus !== "scheduled"))) {
      return {
        ok: false,
        error: "Aprove esta revisão antes de agendar ou publicar.",
      };
    }

    const tz =
      d.timeZone && isValidIanaTimeZone(d.timeZone)
        ? d.timeZone
        : typeof post.scheduled_timezone === "string" &&
            isValidIanaTimeZone(post.scheduled_timezone)
          ? post.scheduled_timezone
          : "America/Sao_Paulo";

    let targetUtcIso = new Date().toISOString();
    let rawLocal = "";

    if (d.operation !== "publish_now") {
      const horario = horarioEditorial(d.localDateTime, d.timeZone ?? tz);
      if (!horario.ok) return { ok: false, error: horario.error };
      targetUtcIso = horario.utc;
      rawLocal = horario.local;
    }

    // Verifica conflito de horário próximo (±15 min) na mesma empresa usando scheduled_for real
    let conflictWarning: string | null = null;
    const targetMs = new Date(targetUtcIso).getTime();
    const minIso = new Date(targetMs - 15 * 60_000).toISOString();
    const maxIso = new Date(targetMs + 15 * 60_000).toISOString();
    const { data: nearbyRows } = await udb
      .from("marketing_posts")
      .select("id, title")
      .eq("organization_id", orgId)
      .eq("status", "scheduled")
      .neq("id", d.postId)
      .gte("scheduled_for", minIso)
      .lte("scheduled_for", maxIso);

    const nearby = (nearbyRows as Array<{ id: string; title: string }> | null) ?? [];
    if (nearby.length > 0) {
      conflictWarning = `Atenção: há outra publicação agendada em janela de 15 minutos ("${nearby[0]?.title ?? ""}").`;
    }

    if (d.operation === "reschedule") {
      // A revisão não muda ao reagendar. Confira o horário mostrado e
      // a fila inteira da revisão, inclusive os outros destinos.
      if (!reserva || approvedRevision !== revision) {
        return { ok: false, error: revisaoDesatualizada };
      }
      const { data: entregas, count, error } = await udb.from("marketing_deliveries")
        .select("id,organization_id,post_id,revision,connection_id,destination_id,platform,provider,status,scheduled_for", { count: "exact" })
        .eq("organization_id", orgId).eq("post_id", d.postId).eq("revision", revision);
      if (error || !Array.isArray(entregas) || count !== entregas.length || count !== targets.length ||
          new Set(targets.map((alvo) => JSON.stringify([alvo.connection_id, alvo.destination_id]))).size !== count ||
          agendamentoDoCalendario(post, entregas as Record<string, unknown>[]).requiresReconciliation) {
        return { ok: false, error: agendamentoIncerto };
      }
      if (Date.parse(targetUtcIso) <= Date.now()) {
        return { ok: false, error: "Escolha um horário no futuro." };
      }
      const rescheduled = await rescheduleMarketingPost(actorCtx, {
        id: d.postId, revision, reserva,
        scheduledLocalAt: rawLocal,
        scheduledTimezone: tz,
      });
      if (!confirmaAgendamento(rescheduled, orgId, d.postId, revision, targetUtcIso) || !temInstante(rescheduled.updated_at)) {
        return { ok: false, error: agendamentoIncerto };
      }
      revalidatePath("/app/marketing", "layout");
      return { ok: true, data: { status: "scheduled", scheduledFor: targetUtcIso, updatedAt: rescheduled.updated_at, conflictWarning } };
    }

    // Quando a política dispensa revisão, o comando de agenda ainda exige o estado aprovado.
    if (!approvalRequired && ["draft", "review", "changes_requested"].includes(currentStatus)) {
      const approved = await approveMarketingPost(actorCtx, {
        id: d.postId,
        revision,
        note: "Aprovação registrada no agendamento.",
        automatic: true,
      });
      if (approved.id !== d.postId || approved.revision !== revision || approved.status !== "approved") {
        return { ok: false, error: revisaoDesatualizada };
      }
    }

    const scheduled = await scheduleMarketingPost(actorCtx, {
      id: d.postId,
      revision,
      publishNow: d.operation === "publish_now",
      scheduledLocalAt: d.operation === "publish_now" ? undefined : rawLocal,
      scheduledTimezone: tz,
    });

    // O processamento global pertence ao agendador. Este clique só registra a revisão escolhida.
    if (d.operation === "schedule") {
      if (!confirmaAgendamento(scheduled, orgId, d.postId, revision, targetUtcIso) || !temInstante(scheduled.updated_at)) {
        return { ok: false, error: agendamentoIncerto };
      }
      revalidatePath("/app/marketing", "layout");
      return { ok: true, data: { status: "scheduled", scheduledFor: targetUtcIso, updatedAt: scheduled.updated_at, conflictWarning } };
    }
    const finalStatus = String(scheduled.status ?? "scheduled");
    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { status: finalStatus, conflictWarning } };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Não foi possível concluir a transição do fluxo editorial.",
    };
  }
}

export async function addMarketingPostCommentAction(rawInput: {
  postId: string;
  expectedRevision: number;
  body: string;
}): Promise<ActionResult<{ commentId: string }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para comentar." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const schema = z.object({
    postId: z.string().uuid(),
    expectedRevision: z.number().int().positive(),
    body: z.string().trim().min(1, "Escreva um comentário.").max(2000),
  });
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Comentário inválido." };
  }

  const db = createAdminClient();
  const udb = asUntyped(db);
  const orgId = authz.org.orgId;

  const { data: postRow, error: readError } = await udb
    .from("marketing_posts")
    .select("id, revision")
    .eq("id", parsed.data.postId)
    .eq("organization_id", orgId)
    .maybeSingle();

  if (!postRow) return { ok: false, error: "Postagem não encontrada." };
  if (readError || (postRow as { revision?: number }).revision !== parsed.data.expectedRevision) {
    return { ok: false, error: revisaoDesatualizada };
  }

  const commentId = randomUUID();
  const { error } = await udb.from("marketing_post_comments").insert({
    id: commentId,
    organization_id: orgId,
    post_id: parsed.data.postId,
    revision: parsed.data.expectedRevision,
    kind: "comment",
    author_user_id: authz.user.id,
    body: parsed.data.body,
  });

  if (error) return { ok: false, error: "Não foi possível registrar o comentário." };

  revalidatePath("/app/marketing", "layout");
  return { ok: true, data: { commentId } };
}

export async function createExternalApprovalLinkAction(rawInput: {
  postId: string;
  expectedRevision: number;
  reviewerLabel?: string;
  expiresInDays?: number;
}): Promise<
  ActionResult<{
    linkId: string;
    token: string;
    tokenHint: string;
    expiresAt: string;
    revision: number;
  }>
> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão para gerar link de aprovação." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const schema = z.object({
    postId: z.string().uuid(),
    expectedRevision: z.number().int().positive(),
    reviewerLabel: z.string().trim().max(120).optional(),
    expiresInDays: z.number().int().min(1).max(30).default(7),
  });
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) return { ok: false, error: "Parâmetros inválidos para o link externo." };

  try {
    const created = await createMarketingApprovalLink({
      organizationId: authz.org.orgId,
      postId: parsed.data.postId,
      expectedRevision: parsed.data.expectedRevision,
      actorUserId: authz.user.id,
      reviewerLabel: parsed.data.reviewerLabel,
      expiresInHours: parsed.data.expiresInDays * 24,
    });

    const tokenHint = `${created.token.slice(0, 4)}…${created.token.slice(-4)}`;
    revalidatePath("/app/marketing", "layout");
    return {
      ok: true,
      data: {
        linkId: created.link.id,
        token: created.token,
        tokenHint,
        expiresAt: created.link.expires_at,
        revision: created.link.revision,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Não foi possível gerar o link externo de aprovação.",
    };
  }
}

export async function revokeExternalApprovalLinkAction(rawInput: {
  linkId: string;
}): Promise<ActionResult<{ revoked: true }>> {
  const authz = await requireRole("manager");
  if (!authz.ok) return { ok: false, error: "Sem permissão." };
  const supportErr = supportWriteError(authz.user.support, authz.org.orgId);
  if (supportErr) return { ok: false, error: supportErr };

  const parsedId = z.string().uuid().safeParse(rawInput?.linkId);
  if (!parsedId.success) return { ok: false, error: "Link inválido." };

  try {
    await revokeMarketingApprovalLink({
      organizationId: authz.org.orgId,
      linkId: parsedId.data,
      actorUserId: authz.user.id,
    });

    revalidatePath("/app/marketing", "layout");
    return { ok: true, data: { revoked: true } };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : "Não foi possível revogar o link de aprovação.",
    };
  }
}
