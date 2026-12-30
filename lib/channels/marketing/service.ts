import { isDeepStrictEqual } from "node:util";
import { impedimentoDaMarca } from "@/lib/channels/marketing/aprovacao-da-marca";
import { env } from "@/lib/env";
import { estudioMarketingAssetIdentity, bucketDaExportacao, type BucketDoEstudio } from "@/lib/channels/marketing/arquivo-do-estudio";
import { randomUUID } from "node:crypto";
import { validateDriveMediaReferences } from "@/lib/marketing/drive-mode";
import { executarAgendamentoCondicional, localDaReserva } from "./agendamento-condicional";
import { confirmaAgendamento, confirmaCancelamento, temInstante, type ReservaEditorial } from "@/lib/marketing/status-editorial";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { ApiErrorCode } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import type { AuditAction } from "@/lib/audit/actions";
import { assertOrgOperante, OrgNaoOperanteError } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isValidIanaTimeZone,
  marketingPostPayloadSchema,
  type MarketingPostPayload,
  type PostTargetOverride,
  type PostTargetSelection,
} from "./contracts";
import {
  assertOrganizationStoragePath,
  MediaInspectionError,
  validateExternalMediaUrl,
} from "./media-inspector";
import { listAuthorizedDestinationsForOrg } from "./store";
import type { FotoMedida } from "@/lib/marketing/foto-da-biblioteca";
import { formatoDeFotosDoDestino } from "./instagram-imagens";
import { validarFotosInstagram } from "./validar-fotos-instagram";
import type { Role } from "@/lib/auth/types";
import {
  aggregateDeliveryStatus,
  draftSchema,
  resolveEffectiveTargetPayload,
  resolveScheduledTimeToUtc,
  validateDeliveryFormat,
} from "./workflow-model";

export class MarketingServiceError extends Error {
  constructor(
    public readonly code: ApiErrorCode,
    message: string,
    public readonly httpStatus = 422,
  ) {
    super(message);
    this.name = "MarketingServiceError";
  }
}

export interface MarketingActorContext {
  organizationId: string;
  actorUserId: string | null;
  actorRole?: string;
  requestId?: string;
  db?: SupabaseClient;
}

const ROLE_WEIGHT: Record<string, number> = {
  agent: 1,
  manager: 2,
  admin: 3,
};

function hasRequiredRole(actorRole: string | undefined, minRole: string): boolean {
  if (!actorRole || !Object.hasOwn(ROLE_WEIGHT, actorRole) || !Object.hasOwn(ROLE_WEIGHT, minRole)) return false;
  return (ROLE_WEIGHT[actorRole] ?? 0) >= (ROLE_WEIGHT[minRole] ?? Number.POSITIVE_INFINITY);
}

async function validateMediaReferencesForOrganization(
  organizationId: string,
  items: MarketingPostPayload["media_items"],
): Promise<void> {
  for (const m of items) {
    if (m.storage_path) {
      assertOrganizationStoragePath(organizationId, m.storage_path);
    }
    if (m.cover_storage_path) {
      assertOrganizationStoragePath(organizationId, m.cover_storage_path);
    }
    if (m.url) {
      await validateExternalMediaUrl(m.url);
    }
    if (m.cover_url) {
      await validateExternalMediaUrl(m.cover_url);
    }
  }
}

/**
 * Valida e enriquece os destinos selecionados com `canonical_identity_key` confiável do servidor,
 * impedindo que o cliente forje ou omita a identidade social para contornar a deduplicação!
 */
export async function validateAndEnrichAuthorizedTargets(
  db: SupabaseClient,
  ctx: MarketingActorContext,
  targets: PostTargetSelection[],
  brandId?: string | null,
): Promise<PostTargetSelection[]> {
  if (targets.length === 0) return [];

  const enriched: PostTargetSelection[] = [];

  for (const target of targets) {
    const { data: rawGrant, error: erroDeAcesso } = await db
      .from("marketing_destination_grants" as never)
      .select(
        "id,connection_id,destination_uuid,remote_destination_id,brand_id,enabled,min_role,allowed_user_ids,native_target_override",
      )
      .eq("organization_id", ctx.organizationId)
      .eq("connection_id", target.connection_id)
      .eq("remote_destination_id", target.destination_id)
      .maybeSingle();

    const grant = rawGrant as
      | {
          id: string;
          connection_id: string;
          destination_uuid: string;
          remote_destination_id: string;
          brand_id: string | null;
          enabled: boolean;
          min_role: string;
          allowed_user_ids: string[] | null;
          native_target_override: string | null;
        }
      | null;

    if (!erroDeAcesso && grant) {
      if (!grant.enabled || !ctx.actorUserId) {
        throw new MarketingServiceError(
          "marketing_destino_nao_autorizado",
          "Um dos destinos selecionados está desativado para esta empresa.",
          403,
        );
      }

      if (grant.brand_id && grant.brand_id !== brandId) {
        throw new MarketingServiceError(
          "marketing_destino_nao_autorizado",
          "A marca da postagem não corresponde à marca autorizada para esta conta.",
          403,
        );
      }

      if (!hasRequiredRole(ctx.actorRole, grant.min_role)) {
        throw new MarketingServiceError(
          "marketing_destino_nao_autorizado",
          "Seu papel atual não tem permissão para publicar neste destino social.",
          403,
        );
      }

      if (
        Array.isArray(grant.allowed_user_ids) &&
        grant.allowed_user_ids.length > 0 &&
        !grant.allowed_user_ids.includes(ctx.actorUserId)
      ) {
        throw new MarketingServiceError(
          "marketing_destino_nao_autorizado",
          "Seu usuário não está na lista de operadores autorizados para este destino social.",
          403,
        );
      }

      const [{ data: rawConn, error: erroDeConexao }, { data: rawDest, error: erroDeDestino }] = await Promise.all([
        db
          .from("marketing_provider_connections" as never)
          .select("id,provider,connection_state,scope_mode,allowed_organization_ids,enabled")
          .eq("id", target.connection_id)
          .maybeSingle(),
        db
          .from("marketing_remote_destinations" as never)
          .select("id,provider,network,account_type,canonical_identity_key,remote_status")
          .eq("id", grant.destination_uuid)
          .eq("connection_id", target.connection_id)
          .eq("remote_destination_id", target.destination_id)
          .maybeSingle(),
      ]);

      const conn = rawConn as
        | {
            id: string;
            provider: string;
            connection_state: string;
            scope_mode: string;
            allowed_organization_ids: string[] | null;
            enabled: boolean;
          }
        | null;
      const dest = rawDest as
        | {
            id: string;
            provider: string;
            network: string;
            account_type: string;
            canonical_identity_key: string | null;
            remote_status: string;
          }
        | null;

      if (
        erroDeConexao ||
        !conn ||
        conn.provider !== target.provider ||
        !conn.enabled ||
        conn.connection_state === "disabled" ||
        (conn.scope_mode !== "all" &&
          !(conn.allowed_organization_ids ?? []).includes(ctx.organizationId))
      ) {
        throw new MarketingServiceError(
          "marketing_destino_nao_autorizado",
          "A conexão social vinculada a este destino não está habilitada para a empresa.",
          403,
        );
      }

      if (conn.connection_state === "invalid") {
        throw new MarketingServiceError(
          "marketing_conexao_invalida",
          "A conexão social deste destino está com credencial inválida. Revalide antes de agendar.",
          422,
        );
      }

      if (erroDeDestino || !dest) {
        throw new MarketingServiceError("marketing_destino_nao_autorizado",
          "Não foi possível confirmar o vínculo do destino com esta empresa.", 403);
      }

      if (
        dest.remote_status !== "ACTIVE" ||
        dest.provider !== target.provider ||
        dest.network !== target.platform
      ) {
        throw new MarketingServiceError(
          "marketing_destino_nao_autorizado",
          "O destino social está inativo ou desconectado no provedor.",
          422,
        );
      }

      enriched.push({
        ...target,
        grant_id: grant.id,
        account_type: dest.account_type || target.account_type,
        canonical_identity_key: dest.canonical_identity_key ?? null,
        native_target: grant.native_target_override ?? undefined,
      });
      continue;
    }

    // A migração das conexões é explícita. Não transforme uma consulta sem
    // concessão em autorização de envio por uma configuração anterior.
    throw new MarketingServiceError(
      "marketing_destino_nao_autorizado",
      "Não foi possível confirmar a permissão para este destino nesta empresa.",
      403,
    );
  }

  // Confere deduplicação de identidade canônica após enriquecimento pelo servidor
  const seenIdentities = new Set<string>();
  for (const t of enriched) {
    const key = t.canonical_identity_key?.trim();
    if (key) {
      if (seenIdentities.has(key)) {
        throw new MarketingServiceError(
          "marketing_destino_duplicado",
          `A mesma conta social (${key}) foi selecionada por mais de uma conexão neste envio.`,
          409,
        );
      }
      seenIdentities.add(key);
    }
  }

  return enriched;
}

function mapPgCommandError(err: { message?: string; code?: string }): MarketingServiceError {
  const msg = err.message ?? "Operação recusada pelo fluxo editorial.";
  if (msg.includes("não encontrada")) {
    return new MarketingServiceError("marketing_post_nao_encontrado", msg, 404);
  }
  if (msg.includes("mudou em outra sessão")) {
    return new MarketingServiceError("marketing_revisao_desatualizada", msg, 409);
  }
  if (msg.includes("Aprove a versão atual")) {
    return new MarketingServiceError("marketing_aprovacao_obrigatoria", msg, 422);
  }
  if (msg.includes("mesma conta social") || err.code === "23505") {
    return new MarketingServiceError(
      "marketing_destino_duplicado",
      "A mesma conta social já possui uma entrega ativa para esta revisão.",
      409,
    );
  }
  if (msg.includes("Empresa indisponível")) {
    return new MarketingServiceError("org_suspended", msg, 403);
  }
  return new MarketingServiceError("state_conflict", msg, 409);
}

async function executeMarketingCommandRpc(
  ctx: MarketingActorContext,
  params: {
    id: string;
    command:
      | "create"
      | "save"
      | "duplicate"
      | "review"
      | "request_changes"
      | "approve"
      | "schedule"
      | "reschedule"
      | "cancel"
      | "cancel_and_save"
      | "retry";
    revision: number;
    payload?: Record<string, unknown>;
    reserva?: ReservaEditorial;
    auditAction: AuditAction;
    auditMetadata?: Record<string, unknown>;
  },
): Promise<Record<string, unknown>> {
  const db = ctx.db ?? createAdminClient();
  try {
    await assertOrgOperante(db, ctx.organizationId);
  } catch (err) {
    if (err instanceof OrgNaoOperanteError) {
      throw new MarketingServiceError("org_suspended", err.message, 403);
    }
    throw err;
  }

  const pedido = {
    p_org: ctx.organizationId,
    p_actor: ctx.actorUserId,
    p_id: params.id,
    p_command: params.command,
    p_revision: params.revision,
    p_payload: params.payload ?? {},
  };
  const condicional = ["cancel", "cancel_and_save", "reschedule"].includes(params.command);
  const { data, error } = condicional
    ? await executarAgendamentoCondicional(db, pedido, params.reserva)
    : await db.rpc("fn_marketing_command", pedido);

  if (error) {
    if (condicional && error.code === "42501") {
      throw new MarketingServiceError("forbidden_role", "Sem permissão para alterar o fluxo editorial.", 403);
    }
    if (condicional && error.code === "55P03") {
      throw new MarketingServiceError("state_conflict", "A postagem mudou. Atualize a página e confira a revisão antes de continuar.", 409);
    }
    if (condicional && (error.code === "PGRST202" || error.code === "42883")) {
      throw new MarketingServiceError("state_conflict", "Não foi possível concluir a transição do fluxo editorial.", 409);
    }
    if (condicional && error.code === "22023") {
      throw new MarketingServiceError("validation_failed", "Comando editorial inválido.", 422);
    }
    throw mapPgCommandError(error);
  }

  if (params.command === "cancel" &&
      !confirmaCancelamento(data, ctx.organizationId, params.id, params.revision, params.reserva?.expectedScheduledFor)) {
    throw new MarketingServiceError(
      "state_conflict",
      "Não foi possível confirmar o cancelamento. Verifique o recibo antes de repetir a ação.",
      409,
    );
  }

  if ((params.command === "schedule" || params.command === "reschedule") &&
      !confirmaAgendamento(data, ctx.organizationId, params.id, params.revision, params.payload?.scheduled_for)) {
    throw new MarketingServiceError(
      "state_conflict",
      "Não foi possível confirmar o horário. Confira a fila antes de tentar novamente.",
      409,
    );
  }

  const postRecord = (data ?? {}) as Record<string, unknown>;
  const resolvedId = typeof postRecord.id === "string" ? postRecord.id : params.id;
  if (params.command === "cancel_and_save") {
    const draft = params.payload?.draft as MarketingPostPayload | undefined;
    if (!draft || !postRecord || postRecord.id !== params.id ||
        postRecord.organization_id !== ctx.organizationId || postRecord.revision !== params.revision + 1 ||
        postRecord.status !== "draft" || postRecord.approved_revision !== null ||
        postRecord.approved_at !== null || postRecord.approved_by !== null ||
        postRecord.scheduled_for !== null || postRecord.scheduled_local_at !== null ||
        !temInstante(postRecord.updated_at) || !conteudoGravadoConfere(postRecord, draft)) {
      throw new MarketingServiceError(
        "state_conflict", "Gravação não confirmada. Confira as postagens antes de tentar novamente.", 409,
      );
    }
    // A transação já foi confirmada. Sem legenda, endereços ou nomes de arquivos na auditoria.
    await audit({
      action: "marketing.post_cancelled",
      organizationId: ctx.organizationId,
      ...(ctx.actorUserId ? { actorUserId: ctx.actorUserId } : {}),
      resourceType: "marketing_post", resourceId: params.id,
      ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
      metadata: { command: params.command, revision: params.revision, status: "cancelled" },
    });
  }

  await audit({
    action: params.auditAction,
    organizationId: ctx.organizationId,
    ...(ctx.actorUserId ? { actorUserId: ctx.actorUserId } : {}),
    resourceType: "marketing_post",
    resourceId: resolvedId,
    ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
    metadata: {
      command: params.command,
      revision: postRecord.revision ?? params.revision,
      status: postRecord.status ?? null,
      ...params.auditMetadata,
    },
  });

  return postRecord;
}

async function prepareValidatedPayloadForWrite(
  db: SupabaseClient,
  ctx: MarketingActorContext,
  rawInput: unknown,
  requirePublishableFormat = false,
): Promise<MarketingPostPayload> {
  const parsed = marketingPostPayloadSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new MarketingServiceError(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados da postagem inválidos.",
      422,
    );
  }

  const payload = parsed.data;
  if (!payload.approval_required) {
    const motivo = await impedimentoDaMarca(db, ctx.organizationId, payload.brand_id, "dispensar");
    if (motivo) throw new MarketingServiceError("forbidden_role", motivo, 403);
  }
  try {
    await validateDriveMediaReferences(db, ctx.organizationId, [
      ...payload.media_items,
      ...Object.values(payload.target_overrides).flatMap((override) => override.media_items ?? []),
    ], payload.brand_id);
  } catch (error) {
    throw new MarketingServiceError("marketing_midia_invalida", error instanceof Error ? error.message : "Mídia indisponível.", 422);
  }
  if (!isValidIanaTimeZone(payload.scheduled_timezone)) {
    throw new MarketingServiceError("validation_failed", "Fuso horário IANA inválido.", 422);
  }
  try {
    await validateMediaReferencesForOrganization(ctx.organizationId, payload.media_items);
    for (const ov of Object.values(payload.target_overrides)) {
      if (ov.media_items) {
        await validateMediaReferencesForOrganization(ctx.organizationId, ov.media_items);
      }
      if (ov.link_url) {
        await validateExternalMediaUrl(ov.link_url);
      }
    }
  } catch (err) {
    if (err instanceof MediaInspectionError) {
      throw new MarketingServiceError("marketing_midia_invalida", err.message, 422);
    }
    throw err;
  }

  const enrichedTargets = await validateAndEnrichAuthorizedTargets(db, ctx, payload.targets, payload.brand_id);
  const enrichedPayload: MarketingPostPayload = {
    ...payload,
    targets: enrichedTargets,
  };

  if (
    enrichedPayload.entry_kind === "post" &&
    (requirePublishableFormat || enrichedTargets.length > 0)
  ) {
    try {
      validateDeliveryFormat(enrichedPayload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Formato incompatível com a rede selecionada.";
      const isDuplicate = msg.toLowerCase().includes("duplicada");
      throw new MarketingServiceError(
        isDuplicate ? "marketing_destino_duplicado" : "marketing_formato_incompativel",
        msg,
        isDuplicate ? 409 : 422,
      );
    }
  }

  return enrichedPayload;
}

export async function createMarketingPost(
  ctx: MarketingActorContext,
  input: unknown,
  postId = randomUUID(),
): Promise<Record<string, unknown>> {
  const db = ctx.db ?? createAdminClient();
  const payload = await prepareValidatedPayloadForWrite(db, ctx, input, false);
  return executeMarketingCommandRpc({ ...ctx, db }, {
    id: postId,
    command: "create",
    revision: 0,
    payload,
    auditAction: "marketing.post_created",
    auditMetadata: {
      entry_kind: payload.entry_kind,
      targets_count: payload.targets.length,
    },
  });
}

export async function saveMarketingPost(
  ctx: MarketingActorContext,
  params: { id: string; revision: number; payload: unknown },
): Promise<Record<string, unknown>> {
  const db = ctx.db ?? createAdminClient();
  const payload = await prepareValidatedPayloadForWrite(db, ctx, params.payload, false);
  return executeMarketingCommandRpc({ ...ctx, db }, {
    id: params.id,
    command: "save",
    revision: params.revision,
    payload,
    auditAction: "marketing.post_saved",
    auditMetadata: {
      entry_kind: payload.entry_kind,
      targets_count: payload.targets.length,
    },
  });
}

/** JSONB não preserva ordem das chaves. A ordem dos slides e as versões de
 * mídia, inclusive nas variações por conta, precisam permanecer idênticas. */
function conteudoGravadoConfere(linha: Record<string, unknown>, payload: MarketingPostPayload) {
  const gravado = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
  for (const [chave, valor] of Object.entries(gravado)) {
    if (chave === "due_at" && typeof valor === "string") {
      if (!temInstante(linha.due_at) || Date.parse(linha.due_at) !== Date.parse(valor) ||
          micros(linha.due_at) !== micros(valor)) return false;
    } else if (!isDeepStrictEqual(linha[chave], valor)) return false;
  }
  return true;
}

function micros(iso: string) {
  return (/\.(\d{1,6})/.exec(iso)?.[1] ?? "").padEnd(6, "0").slice(3);
}

/** Somente o diálogo de cancelamento com salvamento pode pedir esta composição. */
export async function cancelarESalvarRascunho(
  ctx: MarketingActorContext,
  params: { id: string; revision: number; reserva: ReservaEditorial; confirmCancel: true; payload: unknown },
): Promise<Record<string, unknown>> {
  if (params.confirmCancel !== true) {
    throw new MarketingServiceError("validation_failed", "Comando editorial inválido.", 422);
  }
  const db = ctx.db ?? createAdminClient();
  // Mesmas validações do salvamento. Não obriga postagem publicável em um rascunho.
  const payload = await prepareValidatedPayloadForWrite(db, ctx, params.payload, false);
  return executeMarketingCommandRpc({ ...ctx, db }, {
    id: params.id, command: "cancel_and_save", revision: params.revision, reserva: params.reserva,
    payload: { confirm_cancel: true, draft: { ...payload, scheduled_local_at: null } },
    auditAction: "marketing.post_saved",
    auditMetadata: { entry_kind: payload.entry_kind, targets_count: payload.targets.length },
  });
}

export async function duplicateMarketingPost(
  ctx: MarketingActorContext,
  params: { sourcePostId: string; newTitle?: string; newPostId?: string },
): Promise<Record<string, unknown>> {
  return executeMarketingCommandRpc(ctx, {
    id: params.newPostId ?? randomUUID(),
    command: "duplicate",
    revision: 0,
    payload: {
      source_post_id: params.sourcePostId,
      ...(params.newTitle ? { title: params.newTitle } : {}),
    },
    auditAction: "marketing.post_duplicated",
    auditMetadata: {
      source_post_id: params.sourcePostId,
    },
  });
}

export async function submitMarketingPostForReview(
  ctx: MarketingActorContext,
  params: { id: string; revision: number },
): Promise<Record<string, unknown>> {
  return executeMarketingCommandRpc(ctx, {
    id: params.id,
    command: "review",
    revision: params.revision,
    auditAction: "marketing.post_submitted_for_review",
  });
}

export async function requestChangesOnMarketingPost(
  ctx: MarketingActorContext,
  params: {
    id: string;
    revision: number;
    note: string;
    external?: boolean;
    externalAuthorName?: string;
  },
): Promise<Record<string, unknown>> {
  return executeMarketingCommandRpc(ctx, {
    id: params.id,
    command: "request_changes",
    revision: params.revision,
    payload: {
      note: params.note.trim(),
      external: Boolean(params.external),
      ...(params.externalAuthorName ? { external_author_name: params.externalAuthorName } : {}),
    },
    auditAction: "marketing.post_changes_requested",
    auditMetadata: {
      external: Boolean(params.external),
    },
  });
}

async function validateStoredPostBeforePublishTransition(
  db: SupabaseClient,
  ctx: MarketingActorContext,
  postId: string,
  acao: "aprovar" | "externa" | "dispensar" | "programar" = "programar",
  entrega: "nova" | "retomar" = "nova",
): Promise<void> {
  const { data, error } = await db
    .from("marketing_posts")
    .select("*")
    .eq("organization_id", ctx.organizationId)
    .eq("id", postId)
    .maybeSingle();

  if (error || !data) {
    throw new MarketingServiceError(
      "marketing_post_nao_encontrado",
      "Postagem não encontrada nesta empresa.",
      404,
    );
  }

  const motivo = await impedimentoDaMarca(db, ctx.organizationId, data.brand_id, acao, {
    userId: acao === "programar" ? data.approved_by : ctx.actorUserId,
    role: ctx.actorRole,
  });
  if (motivo) throw new MarketingServiceError("forbidden_role", motivo, 403);
  const parsed = draftSchema.safeParse(data);
  if (!parsed.success) {
    throw new MarketingServiceError(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Conteúdo da postagem inválido.",
      422,
    );
  }

  const enrichedTargets = await validateAndEnrichAuthorizedTargets(
    db,
    ctx,
    parsed.data.targets as PostTargetSelection[],
    parsed.data.brand_id,
  );

  try {
    const postagem = { ...parsed.data, targets: enrichedTargets };
    validateDeliveryFormat(postagem);
    // O Drive já lê as fotos. Reaproveite só esse pedido e apenas para o mesmo ativo e hash.
    const medidas = entrega === "nova" && postagem.targets.some((t) =>
      t.content_type === "story" && formatoDeFotosDoDestino(t) &&
      resolveEffectiveTargetPayload(postagem, t).mediaItems.some((m) => m.type === "image"))
      ? new Map<string, FotoMedida>() : undefined;
    if (entrega === "nova" && !medidas) await validarFotosInstagram(db, ctx.organizationId, postagem);
    await validateDriveMediaReferences(db, ctx.organizationId, [
      ...parsed.data.media_items,
      ...Object.values(parsed.data.target_overrides ?? {}).flatMap((override) => override.media_items ?? []),
    ], parsed.data.brand_id, medidas);
    if (medidas) await validarFotosInstagram(db, ctx.organizationId, postagem, medidas);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Formato incompatível com os destinos.";
    throw new MarketingServiceError("marketing_formato_incompativel", msg, 422);
  }
}

export async function approveMarketingPost(
  ctx: MarketingActorContext,
  params: {
    id: string;
    revision: number;
    note?: string;
    external?: boolean;
    automatic?: boolean;
    externalAuthorName?: string;
  },
): Promise<Record<string, unknown>> {
  const db = ctx.db ?? createAdminClient();
  await validateStoredPostBeforePublishTransition(
    db, ctx, params.id, params.external ? "externa" : params.automatic ? "dispensar" : "aprovar",
  );

  return executeMarketingCommandRpc({ ...ctx, db }, {
    id: params.id,
    command: "approve",
    revision: params.revision,
    payload: {
      ...(params.note ? { note: params.note.trim() } : {}),
      external: Boolean(params.external),
      ...(params.externalAuthorName ? { external_author_name: params.externalAuthorName } : {}),
    },
    auditAction: "marketing.post_approved",
    auditMetadata: {
      external: Boolean(params.external),
    },
  });
}

function exigirFilaEditorialAtiva() {
  if (env.MARKETING_PUBLICATION_FLOW !== "editorial") {
    throw new MarketingServiceError("state_conflict", "A fila editorial está pausada. A postagem não foi agendada. Confira o fluxo de publicação com o administrador.", 409);
  }
}

export async function scheduleMarketingPost(
  ctx: MarketingActorContext,
  params: {
    id: string;
    revision: number;
    publishNow?: boolean;
    scheduledFor?: string | null;
    scheduledLocalAt?: string | null;
    scheduledTimezone?: string | null;
  },
): Promise<Record<string, unknown>> {
  exigirFilaEditorialAtiva();
  const db = ctx.db ?? createAdminClient();
  await validateStoredPostBeforePublishTransition(db, ctx, params.id);

  let resolvedSchedule: {
    scheduledForUtc: string;
    scheduledTimezone: string;
    scheduledLocalAt: string;
  };
  try {
    resolvedSchedule = params.publishNow
      ? resolveScheduledTimeToUtc({
          scheduledFor: new Date().toISOString(),
          timezone: params.scheduledTimezone,
        })
      : resolveScheduledTimeToUtc({
          scheduledFor: params.scheduledFor,
          scheduledLocalAt: params.scheduledLocalAt,
          timezone: params.scheduledTimezone,
        });
  } catch (err) {
    throw new MarketingServiceError(
      "validation_failed",
      err instanceof Error ? err.message : "Horário de agendamento inválido.",
      422,
    );
  }

  if (
    !params.publishNow &&
    Date.parse(resolvedSchedule.scheduledForUtc) < Date.now() - 60_000
  ) {
    throw new MarketingServiceError(
      "validation_failed",
      "O horário informado para agendamento já passou.",
      422,
    );
  }

  return executeMarketingCommandRpc({ ...ctx, db }, {
    id: params.id,
    command: "schedule",
    revision: params.revision,
    payload: {
      scheduled_for: resolvedSchedule.scheduledForUtc,
      scheduled_timezone: resolvedSchedule.scheduledTimezone,
      scheduled_local_at: resolvedSchedule.scheduledLocalAt,
    },
    auditAction: "marketing.post_scheduled",
    auditMetadata: {
      publish_now: Boolean(params.publishNow),
      scheduled_for: resolvedSchedule.scheduledForUtc,
      scheduled_timezone: resolvedSchedule.scheduledTimezone,
    },
  });
}

export async function rescheduleMarketingPost(
  ctx: MarketingActorContext,
  params: {
    id: string;
    revision: number;
    reserva: ReservaEditorial;
    scheduledFor?: string | null;
    scheduledLocalAt?: string | null;
    scheduledTimezone?: string | null;
  },
): Promise<Record<string, unknown>> {
  exigirFilaEditorialAtiva();
  await validateStoredPostBeforePublishTransition(ctx.db ?? createAdminClient(), ctx, params.id);
  let resolvedSchedule: {
    scheduledForUtc: string;
    scheduledTimezone: string;
    scheduledLocalAt: string;
  };
  try {
    resolvedSchedule = resolveScheduledTimeToUtc({
      scheduledFor: params.scheduledFor,
      scheduledLocalAt: params.scheduledLocalAt,
      timezone: params.scheduledTimezone,
    });
  } catch (err) {
    throw new MarketingServiceError(
      "validation_failed",
      err instanceof Error ? err.message : "Novo horário de agendamento inválido.",
      422,
    );
  }

  if (Date.parse(resolvedSchedule.scheduledForUtc) <= Date.now()) {
    throw new MarketingServiceError(
      "validation_failed",
      "O novo horário informado para reagendamento já passou.",
      422,
    );
  }

  return executeMarketingCommandRpc(ctx, {
    id: params.id,
    command: "reschedule",
    reserva: params.reserva,
    revision: params.revision,
    payload: {
      scheduled_for: resolvedSchedule.scheduledForUtc,
      scheduled_timezone: resolvedSchedule.scheduledTimezone,
      scheduled_local_at: localDaReserva(resolvedSchedule.scheduledForUtc, resolvedSchedule.scheduledTimezone),
    },
    auditAction: "marketing.post_rescheduled",
    auditMetadata: {
      scheduled_for: resolvedSchedule.scheduledForUtc,
      scheduled_timezone: resolvedSchedule.scheduledTimezone,
    },
  });
}

export async function cancelMarketingPost(
  ctx: MarketingActorContext,
  params: { id: string; revision: number; reserva: ReservaEditorial },
): Promise<Record<string, unknown>> {
  return executeMarketingCommandRpc(ctx, {
    id: params.id,
    command: "cancel",
    reserva: params.reserva,
    revision: params.revision,
    auditAction: "marketing.post_cancelled",
  });
}

export async function retryMarketingPost(
  ctx: MarketingActorContext,
  params: { id: string; revision: number },
): Promise<Record<string, unknown>> {
  exigirFilaEditorialAtiva();
  const db = ctx.db ?? createAdminClient();
  // A retomada também concilia entregas que podem já ter ocorrido.
  await validateStoredPostBeforePublishTransition(db, ctx, params.id, "programar", "retomar");

  return executeMarketingCommandRpc({ ...ctx, db }, {
    id: params.id,
    command: "retry",
    revision: params.revision,
    auditAction: "marketing.post_retried",
  });
}

export interface EstudioMirroredPublicationInput {
  organizationId: string;
  actorUserId: string | null;
  assetId?: string | null;
  storagePath?: string | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
  mediaKind?: "image" | "video" | null;
  content: string;
  captionsByPlatform?: Record<string, string>;
  mediaItems: Array<{ type: "video" | "image"; url: string }>;
  targets: Array<{
    platform: string;
    accountId: string;
    youtubeTitle?: string;
    instagramContentType?: string;
    privacyLevel?: PostTargetOverride["privacy_level"];
    youtubeVisibility?: PostTargetOverride["youtube_visibility"];
  }>;
  scheduledFor?: string | null;
  timezone?: string | null;
  publicationResult: {
    ok: boolean;
    postId: string | null;
    submittedAt: string;
    results: Array<{
      platform: string;
      accountId: string;
      status: string;
      postId: string | null;
      permalink: string | null;
      error: string | null;
    }>;
  };
}

/**
 * Busca um ativo do Estúdio já registrado na biblioteca única da empresa (`estudio_export_ref`),
 * permitindo reutilizar o arquivo no Storage sem duplicar upload.
 */
export async function findExistingEstudioMarketingAsset(
  db: SupabaseClient,
  organizationId: string,
  estudioAssetId: string,
): Promise<{ id: string; storagePath: string; storageBucket: BucketDoEstudio;
  mediaKind: "image" | "video"; mimeType: string } | null> {
  const { id } = estudioMarketingAssetIdentity(organizationId, estudioAssetId);
  const { data, error } = await db
    .from("marketing_media_assets" as never)
    .select("id,organization_id,source_kind,estudio_export_ref,storage_bucket,storage_path,media_type,mime_type,archived_at")
    .eq("organization_id", organizationId)
    .eq("estudio_export_ref", estudioAssetId)
    .eq("source_kind", "estudio_export")
    .eq("id", id)
    .is("archived_at", null)
    .maybeSingle();
  if (error) throw new Error("Não foi possível conferir a exportação no Marketing.");
  if (!data) return null;
  const row = data as Record<string, unknown>;
  const storageBucket = bucketDaExportacao(organizationId, row);
  if (!storageBucket || row.archived_at !== null || row.id !== id ||
      row.estudio_export_ref !== estudioAssetId || typeof row.storage_path !== "string" ||
      (row.media_type !== "image" && row.media_type !== "video")) {
    throw new Error("A exportação não corresponde ao arquivo registrado por esta empresa.");
  }
  return {
    id, storagePath: assertOrganizationStoragePath(organizationId, row.storage_path),
    storageBucket, mediaKind: row.media_type,
    mimeType: typeof row.mime_type === "string" && row.mime_type
      ? row.mime_type
      : row.media_type === "video" ? "video/mp4" : "image/jpeg",
  };
}

export { estudioMarketingAssetIdentity };

export async function registerEstudioMarketingAsset(db: SupabaseClient, input: {
  organizationId: string; assetId: string; storagePath: string; storageBucket?: BucketDoEstudio; mediaKind: "image" | "video";
  mimeType: string; sizeBytes: number; actorUserId: string | null;
}): Promise<void> {
  assertOrganizationStoragePath(input.organizationId, input.storagePath);
  const bucket = input.storageBucket ?? "whatsapp-media";
  if (bucket !== "whatsapp-media" && !bucketDaExportacao(input.organizationId, {
    id: estudioMarketingAssetIdentity(input.organizationId, input.assetId).id, organization_id: input.organizationId,
    media_type: input.mediaKind, source_kind: "estudio_export", estudio_export_ref: input.assetId,
    storage_bucket: bucket, storage_path: input.storagePath,
  })) throw new Error("Arquivo de exportação inválido.");
  const { error } = await db.from("marketing_media_assets" as never).upsert({
    id: estudioMarketingAssetIdentity(input.organizationId, input.assetId).id,
    organization_id: input.organizationId, source_kind: "estudio_export", estudio_export_ref: input.assetId,
    title: `Exportação Estúdio · ${input.assetId.slice(0, 12)}`, media_type: input.mediaKind,
    mime_type: input.mimeType, size_bytes: input.sizeBytes, storage_bucket: bucket,
    storage_path: input.storagePath, created_by: input.actorUserId,
  } as never, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error("Não foi possível registrar a exportação na biblioteca de Marketing.");
}

/** O Estúdio solicita revisão, sem aprovar ou disparar a publicação em nome do operador. */
export async function queueEstudioMarketingPublication(ctx: MarketingActorContext,
  input: Omit<EstudioMirroredPublicationInput, "publicationResult" | "organizationId" | "actorUserId">,
): Promise<Record<string, unknown>> {
  const db = ctx.db ?? createAdminClient();
  const destinations = await listAuthorizedDestinationsForOrg(ctx.organizationId, {
    db, userId: ctx.actorUserId ?? undefined, userRole: ctx.actorRole as Role,
  });
  let marcaDoDestino: string | null = null;
  const targets = input.targets.map((t) => {
    const matches = destinations.filter((d) => d.network === t.platform &&
      [d.remoteDestinationId, d.grantId, d.id].includes(t.accountId));
    if (matches.length !== 1) throw new MarketingServiceError("marketing_destino_nao_autorizado",
      "Conecte e autorize um destino único em Marketing → Contas antes de publicar pelo Estúdio.", 403);
    const d = matches[0]!;
    if (d.brandId) {
      if (marcaDoDestino && marcaDoDestino !== d.brandId) {
        throw new MarketingServiceError("marketing_destino_nao_autorizado",
          "Separe os destinos de marcas diferentes em publicações distintas.", 403);
      }
      marcaDoDestino = d.brandId;
    }
    return { grant_id: d.grantId, connection_id: d.connectionId, destination_id: d.remoteDestinationId,
      platform: d.network, provider: d.providerId, account_type: d.accountType,
      canonical_identity_key: d.canonicalIdentityKey,
      ...(d.nativeTargetOverride ? { native_target: d.nativeTargetOverride } : {}),
      ...(t.instagramContentType ? { content_type: t.instagramContentType === "reels" ? "reel" : t.instagramContentType } : {}),
    };
  });
  const existing = input.assetId
    ? await findExistingEstudioMarketingAsset(db, ctx.organizationId, input.assetId)
    : null;
  if ((input.assetId || input.storagePath) && (!existing || existing.storagePath !== input.storagePath ||
      existing.mediaKind !== input.mediaItems[0]?.type)) {
    throw new MarketingServiceError("marketing_midia_invalida", "O arquivo do Estúdio não pôde ser confirmado na biblioteca.", 422);
  }
  const mediaItems = input.mediaItems.map((m, i) => i === 0 && existing
    ? { type: m.type, asset_id: existing.id }
    : { type: m.type, url: m.url });
  const overrides: Record<string, PostTargetOverride> = {};
  input.targets.forEach((t, i) => {
    const target = targets[i]!;
    overrides[`${target.connection_id}:${target.destination_id}`] = {
      ...(input.captionsByPlatform?.[t.platform] ? { custom_content: input.captionsByPlatform[t.platform] } : {}),
      ...(t.youtubeTitle ? { custom_title: t.youtubeTitle } : {}),
      ...(t.youtubeVisibility ? { youtube_visibility: t.youtubeVisibility } : {}),
      ...(t.privacyLevel ? { privacy_level: t.privacyLevel } : {}),
    };
  });
  if (!targets.length || !mediaItems.length) {
    throw new MarketingServiceError("validation_failed", "Escolha pelo menos uma mídia e um destino autorizado.", 422);
  }
  const schedule = input.scheduledFor
    ? resolveScheduledTimeToUtc({ scheduledFor: input.scheduledFor, timezone: input.timezone })
    : null;
  const created = await createMarketingPost({ ...ctx, db }, {
    brand_id: marcaDoDestino,
    title: "Publicação do Estúdio", content: input.content ?? "", media_items: mediaItems,
    targets, target_overrides: overrides, approval_required: true, tags: ["estudio"],
    ...(schedule ? { scheduled_local_at: schedule.scheduledLocalAt, scheduled_timezone: schedule.scheduledTimezone } : {}),
  });
  const { id, revision } = created;
  if (typeof id !== "string" || !id || !Number.isSafeInteger(revision) || Number(revision) < 1) {
    throw new MarketingServiceError("upstream_unavailable", "Confira a criação na fila de Marketing antes de tentar novamente.", 503);
  }
  // O rascunho já existe. Uma falha posterior não autoriza o navegador a criá-lo de novo.
  const conferir = { ok: false, postId: id, post_id: id, status: "draft", action: "draft", queued: false };
  try {
    const reviewed = await submitMarketingPostForReview({ ...ctx, db }, { id, revision: Number(revision) });
    if (reviewed.id !== id || reviewed.revision !== revision || reviewed.status !== "review") return conferir;
    return { ok: true, postId: id, post_id: id, status: "review", action: "review", queued: false };
  } catch {
    return conferir;
  }
}

const NIL_CONNECTION_UUID = "00000000-0000-0000-0000-000000000000";

/**
 * Registra de forma espelhada e auditável em `marketing_posts`, `marketing_versions`,
 * `marketing_deliveries` e `marketing_media_assets` toda publicação ou agendamento
 * disparado pelo Estúdio Criativo, mantendo uma trilha única no módulo de Marketing.
 */
export async function mirrorEstudioPublicationInMarketing(
  db: SupabaseClient,
  input: EstudioMirroredPublicationInput,
): Promise<string | null> {
  try {
    const nowIso = input.publicationResult.submittedAt || new Date().toISOString();
    let registeredAssetId: string | null = null;

    if (input.assetId && input.storagePath && input.mediaKind) {
      const { data: existingAsset } = await db
        .from("marketing_media_assets" as never)
        .select("id")
        .eq("organization_id", input.organizationId)
        .eq("estudio_export_ref", input.assetId)
        .is("archived_at", null)
        .limit(1)
        .maybeSingle();

      const existingId = (existingAsset as { id?: string } | null)?.id ?? null;
      if (existingId) {
        registeredAssetId = existingId;
      } else {
        const { data: createdAsset } = await db
          .from("marketing_media_assets" as never)
          .insert({
            organization_id: input.organizationId,
            source_kind: "estudio_export",
            estudio_export_ref: input.assetId,
            title: `Exportação Estúdio · ${input.assetId.slice(0, 12)}`,
            media_type: input.mediaKind,
            mime_type: input.mimeType || (input.mediaKind === "video" ? "video/mp4" : "image/jpeg"),
            size_bytes: input.sizeBytes ?? 0,
            storage_bucket: "whatsapp-media",
            storage_path: input.storagePath,
            created_by: input.actorUserId,
          } as never)
          .select("id")
          .maybeSingle();
        registeredAssetId = (createdAsset as { id?: string } | null)?.id ?? null;
      }
    }

    const scheduleResolved = input.scheduledFor
      ? resolveScheduledTimeToUtc({
          scheduledFor: input.scheduledFor,
          timezone: input.timezone,
        })
      : null;

    const deliveryStates = input.publicationResult.results.map((r) => {
      const s = r.status.toLowerCase();
      if (s === "published") return "published";
      if (s === "failed" || s === "error") return "failed";
      return "submitted";
    });
    const postStatus = aggregateDeliveryStatus(deliveryStates);

    const mediaRefs = input.storagePath
      ? [
          {
            ...(registeredAssetId ? { asset_id: registeredAssetId } : {}),
            ...(input.assetId ? { estudio_export_ref: input.assetId } : {}),
            type: input.mediaKind ?? "video",
            storage_path: input.storagePath,
          },
        ]
      : input.mediaItems.map((m) => ({
          type: m.type,
          url: m.url,
        }));

    const targetRefs = input.targets.map((t) => ({
      connection_id: NIL_CONNECTION_UUID,
      destination_id: t.accountId,
      platform: t.platform,
      provider: "zernio" as const,
      ...(t.instagramContentType ? { content_type: t.instagramContentType } : {}),
    }));

    const targetOverrides: Record<string, Record<string, unknown>> = {};
    if (input.captionsByPlatform) {
      for (const [plat, caption] of Object.entries(input.captionsByPlatform)) {
        if (caption.trim()) {
          targetOverrides[plat] = { custom_content: caption };
        }
      }
    }
    for (const t of input.targets) {
      if (t.youtubeTitle) {
        targetOverrides[t.platform] = {
          ...(targetOverrides[t.platform] ?? {}),
          custom_title: t.youtubeTitle,
        };
      }
    }

    const postTitle =
      input.targets.find((t) => t.youtubeTitle)?.youtubeTitle?.trim() ||
      input.content.trim().slice(0, 80) ||
      "Publicação do Estúdio";

    const mirroredPostId = randomUUID();
    const { error: postErr } = await db.from("marketing_posts" as never).insert({
      id: mirroredPostId,
      organization_id: input.organizationId,
      entry_kind: "post",
      title: postTitle,
      content: input.content,
      media_items: mediaRefs,
      targets: targetRefs,
      target_overrides: targetOverrides,
      tags: ["estudio"],
      revision: 1,
      approved_revision: 1,
      approved_by: input.actorUserId,
      approved_at: nowIso,
      approval_required: false,
      status: postStatus,
      scheduled_for: scheduleResolved?.scheduledForUtc ?? null,
      scheduled_timezone: scheduleResolved?.scheduledTimezone ?? (input.timezone || "America/Sao_Paulo"),
      scheduled_local_at: scheduleResolved?.scheduledLocalAt ?? null,
      created_by: input.actorUserId,
      created_at: nowIso,
      updated_at: nowIso,
    } as never);

    if (postErr) return null;

    const { error: verErr } = await db.from("marketing_versions" as never).insert({
      organization_id: input.organizationId,
      post_id: mirroredPostId,
      revision: 1,
      payload: {
        entry_kind: "post",
        title: postTitle,
        content: input.content,
        media_items: mediaRefs,
        targets: targetRefs,
        target_overrides: targetOverrides,
        tags: ["estudio"],
      },
      created_by: input.actorUserId,
      created_at: nowIso,
    } as never);

    if (verErr) return mirroredPostId;

    for (const res of input.publicationResult.results) {
      const normStatus =
        res.status.toLowerCase() === "published"
          ? "published"
          : res.status.toLowerCase() === "failed" || res.status.toLowerCase() === "error"
            ? "failed"
            : "unknown";

      await db.from("marketing_deliveries" as never).insert({
        organization_id: input.organizationId,
        post_id: mirroredPostId,
        revision: 1,
        connection_id: NIL_CONNECTION_UUID,
        destination_id: res.accountId,
        platform: res.platform,
        provider: "zernio",
        status: normStatus,
        remote_id: res.postId ?? input.publicationResult.postId,
        permalink: res.permalink,
        error: res.error,
        scheduled_for: scheduleResolved?.scheduledForUtc ?? nowIso,
        started_at: nowIso,
        submitted_at: nowIso,
        ...(normStatus === "published" || normStatus === "failed"
          ? { confirmed_at: nowIso }
          : {}),
        last_checked_at: nowIso,
        attempt_count: 1,
        logical_dispatch_key: `${mirroredPostId}:rev1:estudio:${res.accountId}`,
        next_attempt_at: new Date(Date.now() + 60_000).toISOString(),
        created_at: nowIso,
        updated_at: nowIso,
      } as never);
    }

    return mirroredPostId;
  } catch {
    return null;
  }
}
