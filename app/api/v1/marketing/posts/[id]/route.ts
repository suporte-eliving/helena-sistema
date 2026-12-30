import { impedimentoDaMarca } from "@/lib/channels/marketing/aprovacao-da-marca";
import { env } from "@/lib/env";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { requireRole } from "@/lib/auth/require-role";
import {
  isValidIanaTimeZone,
  localDateTimeToUtcIso,
  marketingPostBaseSchema,
  utcIsoToLocalDateTime,
} from "@/lib/channels/marketing/contracts";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

import { MarketingServiceError, validateAndEnrichAuthorizedTargets } from "@/lib/channels/marketing/service";
import { draftSchema, validateDeliveryFormat } from "@/lib/channels/marketing/workflow-model";
import { validarFotosInstagram } from "@/lib/channels/marketing/validar-fotos-instagram";
import { assertOrganizationStoragePath, validateExternalMediaUrl } from "@/lib/channels/marketing/media-inspector";
import { validateDriveMediaReferences } from "@/lib/marketing/drive-mode";
import { executarAgendamentoCondicional, localDaReserva } from "@/lib/channels/marketing/agendamento-condicional";
import { confirmaAgendamento, confirmaCancelamento, reservaConferida, type ReservaEditorial } from "@/lib/marketing/status-editorial";

const idParamsSchema = z.object({
  id: z.string().uuid("Identificador de postagem inválido.").toLowerCase(),
});

const postCommandSchema = z.discriminatedUnion("command", [
  z.object({
    command: z.literal("save"),
    revision: z.number().int().min(1),
    payload: marketingPostBaseSchema.partial().refine(
      (p) => Object.keys(p).length > 0,
      "Informe ao menos um campo para atualizar.",
    ),
  }),
  z.object({
    command: z.literal("review"),
    revision: z.number().int().min(1),
  }),
  z.object({
    command: z.literal("request_changes"),
    revision: z.number().int().min(1),
    note: z.string().trim().min(3, "Informe o motivo dos ajustes solicitados.").max(2000),
  }),
  z.object({
    command: z.literal("approve"),
    revision: z.number().int().min(1),
    note: z.string().trim().max(2000).optional(),
  }),
  z.object({
    command: z.literal("schedule"),
    revision: z.number().int().min(1),
    scheduled_for: z.string().datetime().optional(),
    scheduled_local_at: z.string().max(40).optional(),
    scheduled_timezone: z.string().min(3).max(80).default("America/Sao_Paulo"),
  }),
  z.object({
    command: z.literal("reschedule"),
    expected_scheduled_for: z.string().datetime({ offset: true }).optional(),
    expected_updated_at: z.string().datetime({ offset: true }).optional(),
    revision: z.number().int().min(1),
    scheduled_for: z.string().datetime().optional(),
    scheduled_local_at: z.string().max(40).optional(),
    scheduled_timezone: z.string().min(3).max(80).default("America/Sao_Paulo"),
  }),
  z.object({
    command: z.literal("cancel"),
    confirm_cancel: z.literal(true).optional(),
    expected_scheduled_for: z.string().datetime({ offset: true }).optional(),
    expected_updated_at: z.string().datetime({ offset: true }).optional(),
    revision: z.number().int().min(1),
  }),
  z.object({
    command: z.literal("retry"),
    revision: z.number().int().min(1),
  }),
  z.object({
    command: z.literal("comment"),
    revision: z.number().int().min(1),
    body: z.string().trim().min(1, "Escreva um comentário.").max(2000),
  }),
]);

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: RouteContext) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const paramsParsed = idParamsSchema.safeParse(await ctx.params);
  if (!paramsParsed.success) {
    return fail("validation_failed", "Identificador inválido.", 422, { requestId });
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "marketing_posts",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const orgId = authz.org.orgId;
  const postId = paramsParsed.data.id;
  const admin = createAdminClient();

  const [postRes, versionsRes, deliveriesRes, commentsRes, linksRes] = await Promise.all([
    admin
      .from("marketing_posts")
      .select("*")
      .eq("organization_id", orgId)
      .eq("id", postId)
      .maybeSingle(),
    admin
      .from("marketing_versions")
      .select("post_id, organization_id, revision, payload, created_by, created_at")
      .eq("organization_id", orgId)
      .eq("post_id", postId)
      .order("revision", { ascending: false })
      .limit(25),
    admin
      .from("marketing_deliveries")
      .select("*")
      .eq("organization_id", orgId)
      .eq("post_id", postId)
      .order("created_at", { ascending: false }),
    admin
      .from("marketing_post_comments")
      .select("*")
      .eq("organization_id", orgId)
      .eq("post_id", postId)
      .order("created_at", { ascending: true }),
    admin
      .from("marketing_approval_links")
      .select(
        "id, organization_id, post_id, revision, reviewer_label, expires_at, revoked_at, decided_at, decision, decision_note, created_at",
      )
      .eq("organization_id", orgId)
      .eq("post_id", postId)
      .order("created_at", { ascending: false }),
  ]);

  if (postRes.error || !postRes.data) {
    return fail("marketing_post_nao_encontrado", "Postagem não encontrada nesta empresa.", 404, {
      requestId,
    });
  }

  return ok(
    {
      post: postRes.data,
      versions: versionsRes.data ?? [],
      deliveries: deliveriesRes.data ?? [],
      comments: commentsRes.data ?? [],
      approvalLinks: linksRes.data ?? [],
    },
    { requestId },
  );
}

const AUDIT_BY_COMMAND: Record<string, AuditAction> = {
  save: "marketing.post_saved",
  review: "marketing.post_submitted_for_review",
  request_changes: "marketing.post_changes_requested",
  approve: "marketing.post_approved",
  schedule: "marketing.post_scheduled",
  reschedule: "marketing.post_rescheduled",
  cancel: "marketing.post_cancelled",
  retry: "marketing.post_retried",
};

export async function PATCH(req: NextRequest, ctx: RouteContext) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const paramsParsed = idParamsSchema.safeParse(await ctx.params);
  if (!paramsParsed.success) {
    return fail("validation_failed", "Identificador inválido.", 422, { requestId });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = postCommandSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Comando inválido para a postagem.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  // Comandos de decisão/programação exigem papel manager+; rascunho/revisão/comentário aceitam agent+
  const needsManager = ["request_changes", "approve", "schedule", "reschedule", "cancel", "retry"].includes(
    parsed.data.command,
  );

  const authz = await requireRole(needsManager ? "manager" : "agent", {
    requestId,
    resource: "marketing_posts",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const postId = paramsParsed.data.id;
  const admin = createAdminClient();

  if (["schedule", "reschedule", "retry"].includes(parsed.data.command) && env.MARKETING_PUBLICATION_FLOW !== "editorial") {
    return fail("state_conflict", "A fila editorial está pausada. A postagem não foi agendada. Confira o fluxo de publicação com o administrador.", 409, { requestId });
  }

  if (parsed.data.command === "comment") {
    const { data: postCheck } = await admin
      .from("marketing_posts")
      .select("id, organization_id, revision")
      .eq("organization_id", orgId)
      .eq("id", postId)
      .maybeSingle();

    if (!postCheck) {
      return fail("marketing_post_nao_encontrado", "Postagem não encontrada.", 404, { requestId });
    }

    const commentRow = {
      organization_id: orgId,
      post_id: postId,
      revision: parsed.data.revision,
      kind: "comment" as const,
      author_user_id: authz.user.id,
      body: parsed.data.body,
    };

    const { data: comment, error: commentErr } = await admin
      .from("marketing_post_comments")
      .insert(commentRow)
      .select("*")
      .single();

    if (commentErr || !comment) {
      return fail("internal_error", "Não foi possível salvar o comentário.", 500, { requestId });
    }

    return ok(comment, { status: 201, requestId });
  }

  let reserva: ReservaEditorial | null = null;
  let rpcPayload: Record<string, unknown> = {};
  let instanteAgendado: number | undefined;

  if (parsed.data.command === "save") {
    if (
      parsed.data.payload.scheduled_timezone &&
      !isValidIanaTimeZone(parsed.data.payload.scheduled_timezone)
    ) {
      return fail("validation_failed", "Fuso horário IANA inválido.", 422, { requestId });
    }
    for (const m of parsed.data.payload.media_items ?? []) {
      if (m.storage_path && !m.storage_path.startsWith(`${orgId}/`)) {
        return fail(
          "marketing_midia_invalida",
          "O caminho de armazenamento da mídia não pertence à empresa ativa.",
          422,
          { requestId },
        );
      }
    }
    // No Zod 4, partial() também aplica defaults de campos opcionais.
    // Uma edição só de título nunca pode apagar o conteúdo e os destinos anteriores.
    const fornecido = (rawBody as { payload: Record<string, unknown> }).payload;
    rpcPayload = Object.fromEntries(
      Object.entries(parsed.data.payload).filter(([campo]) => Object.hasOwn(fornecido, campo)),
    );
    if (Object.keys(rpcPayload).length === 0) {
      return fail("validation_failed", "Informe ao menos um campo para atualizar.", 422, { requestId });
    }
  } else if (parsed.data.command === "request_changes" || parsed.data.command === "approve") {
    rpcPayload = { note: parsed.data.note ?? null };
  } else if (parsed.data.command === "schedule" || parsed.data.command === "reschedule") {
    const tz = parsed.data.scheduled_timezone;
    if (!isValidIanaTimeZone(tz)) {
      return fail("validation_failed", "Fuso horário IANA inválido.", 422, { requestId });
    }
    const local = parsed.data.scheduled_local_at?.trim();
    let resolvedUtc = parsed.data.scheduled_for;
    if (local) {
      try {
        const utcLocal = localDateTimeToUtcIso(local, tz);
        resolvedUtc ??= utcLocal;
        // Conferir a volta no fuso também recusa dias inexistentes e lacunas do horário
        // de verão. Na hora repetida, o UTC explícito pode indicar qualquer das ocorrências.
        const iso = new Date(resolvedUtc).toISOString();
        const localComSegundos = local.length === 16 ? `${local}:00` : local;
        if (`${utcIsoToLocalDateTime(iso, tz)}${iso.slice(16, 19)}` !== localComSegundos ||
            !iso.endsWith(".000Z")) {
          return fail("validation_failed", "Confira a data e o horário local, o fuso e o horário UTC informado.", 422, { requestId });
        }
      } catch (err) {
        return fail(
          "validation_failed",
          err instanceof Error ? err.message : "Data/hora local inválida.",
          422,
          { requestId },
        );
      }
    }
    // Publicar agora é uma operação explícita do compositor.
    if (!resolvedUtc) {
      return fail("validation_failed", "Informe uma data e um horário para agendar.", 422, { requestId });
    }
    instanteAgendado = Date.parse(resolvedUtc);
    if (!Number.isFinite(instanteAgendado) || instanteAgendado <= Date.now()) {
      return fail("validation_failed", "Selecione um horário futuro para agendar.", 422, { requestId });
    }
    if (parsed.data.command === "reschedule" && instanteAgendado % 1000 !== 0) {
      return fail("validation_failed", "Confira a data e o horário local, o fuso e o horário UTC informado.", 422, { requestId });
    }
    rpcPayload = {
      scheduled_for: resolvedUtc,
      scheduled_timezone: tz,
      scheduled_local_at: local || (parsed.data.command === "reschedule" ? localDaReserva(resolvedUtc, tz) : null),
    };
  }

  if (["save", "approve", "schedule", "reschedule", "retry", "cancel"].includes(parsed.data.command)) {
    const { data: stored, error: storedError } = await admin.from("marketing_posts")
      .select("*").eq("organization_id", orgId).eq("id", postId).maybeSingle();
    if (storedError || !stored) return fail("marketing_post_nao_encontrado", "Postagem não encontrada.", 404, { requestId });
    if (stored.revision !== parsed.data.revision) {
      return fail("marketing_revisao_desatualizada",
        "A postagem mudou. Atualize a página e confira a revisão antes de continuar.", 409, { requestId });
    }
    if (parsed.data.command === "reschedule" || parsed.data.command === "cancel") {
      // Clientes anteriores indicam o comando explícito e a revisão. Mesmo
      // nesses casos, a RPC deve conferir a versão lida antes das validações.
      const anterior = parsed.data.expected_scheduled_for;
      const atualizado = parsed.data.expected_updated_at;
      reserva = reservaConferida(stored, orgId, postId, parsed.data.revision,
        anterior === undefined && atualizado === undefined ? null : {
          expectedScheduledFor: anterior, expectedUpdatedAt: atualizado,
        });
      if (!reserva) return fail("marketing_revisao_desatualizada",
        "A postagem mudou. Atualize a página e confira a revisão antes de continuar.", 409, { requestId });
    }
    if (parsed.data.command !== "cancel") {
      if (parsed.data.command === "save" && stored.approval_required !== false && rpcPayload.approval_required === false) {
        return fail("marketing_aprovacao_obrigatoria",
          "Esta postagem exige aprovação. Mantenha a revisão obrigatória.", 422, { requestId });
      }
      const candidate = draftSchema.safeParse({ ...stored, ...(parsed.data.command === "save" ? rpcPayload : {}) });
      if (!candidate.success) return fail("validation_failed", "Conteúdo da postagem inválido.", 422, { requestId });
      const autor = { userId: authz.user.id, role: authz.org.role };
      if (parsed.data.command === "save" && stored.brand_id && stored.brand_id !== candidate.data.brand_id) {
        const anterior = await impedimentoDaMarca(admin, orgId, stored.brand_id, "trocar", autor);
        if (anterior) return fail("forbidden_role", anterior, 403, { requestId });
      }
      if (parsed.data.command !== "save" || candidate.data.approval_required === false) {
        const acao = parsed.data.command === "save" ? "dispensar" : parsed.data.command === "approve" ? "aprovar" : "programar";
        const motivo = await impedimentoDaMarca(admin, orgId, candidate.data.brand_id, acao,
          acao === "programar" ? { userId: stored.approved_by } : autor);
        if (motivo) return fail("forbidden_role", motivo, 403, { requestId });
      }
      try {
        const targets = await validateAndEnrichAuthorizedTargets(admin, {
          organizationId: orgId, actorUserId: authz.user.id, actorRole: authz.org.role, requestId,
        }, candidate.data.targets, candidate.data.brand_id);
        const validated = draftSchema.safeParse({ ...candidate.data, targets });
        if (!validated.success) return fail("validation_failed", validated.error.issues[0]?.message ?? "Destinos inválidos.", 422, { requestId });
        validateDeliveryFormat(validated.data);
        if (["approve", "schedule", "reschedule"].includes(parsed.data.command)) {
          await validarFotosInstagram(admin, orgId, validated.data);
        }
        const allMedia = [...candidate.data.media_items,
          ...Object.values(candidate.data.target_overrides ?? {}).flatMap((v) => v.media_items ?? [])];
        await validateDriveMediaReferences(admin, orgId, allMedia, candidate.data.brand_id);
        for (const media of allMedia) {
          if (media.storage_path) assertOrganizationStoragePath(orgId, media.storage_path);
          if (media.cover_storage_path) assertOrganizationStoragePath(orgId, media.cover_storage_path);
          if (media.url) await validateExternalMediaUrl(media.url);
          if (media.cover_url) await validateExternalMediaUrl(media.cover_url);
        }
        for (const override of Object.values(candidate.data.target_overrides ?? {})) {
          if (override.link_url) await validateExternalMediaUrl(override.link_url);
        }
        if (parsed.data.command === "save") {
          if (Object.hasOwn(rpcPayload, "targets")) rpcPayload = { ...rpcPayload, targets };
        } else if (targets.some((t, i) => t.canonical_identity_key !== candidate.data.targets[i]?.canonical_identity_key)) {
          return fail("validation_failed", "Salve novamente a postagem para atualizar a identidade dos destinos antes de publicar.", 422, { requestId });
        }
      } catch (err) {
        return fail(err instanceof MarketingServiceError ? err.code : "validation_failed",
          err instanceof Error ? err.message : "Destinos ou mídias inválidos.",
          err instanceof MarketingServiceError ? err.httpStatus : 422, { requestId });
      }
    }
  }

  // A conferência da mídia e das permissões pode demorar.
  if (instanteAgendado !== undefined && instanteAgendado <= Date.now()) {
    return fail("validation_failed", "Selecione um horário futuro para agendar.", 422, { requestId });
  }
  const pedido = {
    p_org: orgId,
    p_actor: authz.user.id,
    p_id: postId,
    p_command: parsed.data.command,
    p_revision: parsed.data.revision,
    p_payload: rpcPayload,
  };
  const condicional = parsed.data.command === "cancel" || parsed.data.command === "reschedule";
  const { data: updated, error: rpcErr } = condicional
    ? await executarAgendamentoCondicional(admin, pedido, reserva)
    : await admin.rpc("fn_marketing_command", pedido);

  if (rpcErr) {
    if (condicional && rpcErr.code === "42501") {
      return fail("forbidden_role", "Sem permissão para alterar o fluxo editorial.", 403, { requestId });
    }
    if (condicional && rpcErr.code === "55P03") {
      return fail("state_conflict", "A postagem mudou. Atualize a página e confira a revisão antes de continuar.", 409, { requestId });
    }
    if (condicional && (rpcErr.code === "PGRST202" || rpcErr.code === "42883")) {
      return fail("state_conflict", "Não foi possível concluir a transição do fluxo editorial.", 409, { requestId });
    }
    if (condicional && rpcErr.code === "22023") {
      return fail("validation_failed", "Comando editorial inválido.", 422, { requestId });
    }
    const msg = rpcErr.message || "Operação recusada.";
    if (/não encontrada/i.test(msg)) {
      return fail("marketing_post_nao_encontrado", msg, 404, { requestId });
    }
    if (/mudou em outra sessão|revisão atual/i.test(msg)) {
      return fail("marketing_revisao_desatualizada", msg, 409, { requestId });
    }
    if (/Aprove a versão atual/i.test(msg)) {
      return fail("marketing_aprovacao_obrigatoria", msg, 422, { requestId });
    }
    if (/mesma conta social/i.test(msg)) {
      return fail("marketing_destino_duplicado", msg, 409, { requestId });
    }
    return fail("state_conflict", msg, 409, { requestId });
  }

  if (
    parsed.data.command === "cancel" &&
    !confirmaCancelamento(updated, orgId, postId, parsed.data.revision, reserva?.expectedScheduledFor)
  ) {
    return fail(
      "state_conflict",
      "Não foi possível confirmar o cancelamento. Verifique o recibo antes de repetir a ação.",
      409,
      { requestId },
    );
  }

  if ((parsed.data.command === "schedule" || parsed.data.command === "reschedule") &&
      !confirmaAgendamento(updated, orgId, postId, parsed.data.revision, rpcPayload.scheduled_for)) {
    return fail("state_conflict", "Não foi possível confirmar o horário. Confira a fila antes de tentar novamente.", 409, { requestId });
  }

  const auditCode = AUDIT_BY_COMMAND[parsed.data.command];
  if (auditCode) {
    void audit({
      action: auditCode,
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "marketing_post",
      resourceId: postId,
      requestId,
      metadata: {
        command: parsed.data.command,
        revision: parsed.data.revision,
      },
    });
  }

  return ok(updated, { requestId });
}

export async function DELETE(req: NextRequest, ctx: RouteContext) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const paramsParsed = idParamsSchema.safeParse(await ctx.params);
  if (!paramsParsed.success) {
    return fail("validation_failed", "Identificador inválido.", 422, { requestId });
  }

  const authz = await requireRole("manager", {
    requestId,
    resource: "marketing_posts",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const supportErr = await requireSupportWrite(authz.org.orgId);
  if (supportErr) return supportErr;

  const orgId = authz.org.orgId;
  const postId = paramsParsed.data.id;
  const admin = createAdminClient();

  const { data: existing, error: readError } = await admin
    .from("marketing_posts")
    .select("id, organization_id, status, revision, updated_at")
    .eq("organization_id", orgId)
    .eq("id", postId)
    .maybeSingle();

  if (readError) {
    return fail("internal_error", "Não foi possível consultar a postagem.", 500, { requestId });
  }
  if (!existing) {
    return fail("marketing_post_nao_encontrado", "Postagem não encontrada.", 404, { requestId });
  }

  if (!["draft", "changes_requested", "cancelled"].includes(existing.status as string)) {
    return fail(
      "state_conflict",
      "Apenas rascunhos ou postagens canceladas sem envio em curso podem ser removidas.",
      409,
      { requestId },
    );
  }

  // Uma aprovação ou edição entre a consulta e a exclusão deve preservar a nova versão.
  const { data: removed, error: delErr } = await admin
    .from("marketing_posts")
    .delete()
    .eq("organization_id", orgId)
    .eq("id", postId)
    .eq("revision", existing.revision)
    .eq("status", existing.status)
    .eq("updated_at", existing.updated_at)
    .select("id")
    .maybeSingle();

  if (delErr) {
    return fail("internal_error", "Não foi possível remover o rascunho.", 500, { requestId });
  }

  if (removed?.id !== existing.id) {
    return fail(
      "state_conflict",
      "A postagem foi alterada ou removida. Atualize a fila antes de continuar.",
      409,
      { requestId },
    );
  }

  void audit({
    action: "marketing.post_cancelled",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "marketing_post",
    resourceId: postId,
    requestId,
    metadata: { deleted_draft: true },
  });

  return ok({ deleted: true, id: postId }, { requestId });
}
