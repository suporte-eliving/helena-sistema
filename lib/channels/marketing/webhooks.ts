import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { valorDaInstalacao } from "@/lib/instalacao/config";
import { STATUS_OPERANTE } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";
import { MARKETING_PROVIDERS, type MarketingProviderId } from "./contracts";
import { normalizeMarketingNetwork } from "./identity";
import { linkDaPublicacao, redeComPermalinkRestrito } from "./link-da-publicacao";
import { markDestinationPublishVerified } from "./publisher";
import { aggregateDeliveryStatus } from "./workflow-model";

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const asStr = (v: unknown): string | null =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : null;

export function isSupportedMarketingWebhookProvider(
  provider: string,
): provider is MarketingProviderId {
  return (MARKETING_PROVIDERS as readonly string[]).includes(provider);
}

/**
 * Valida assinatura HMAC-SHA256 em tempo constante (`timingSafeEqual`),
 * aceitando hex puro ou prefixo `sha256=`. Falha fechada quando segredo ou header faltam.
 */
export function verifyMarketingWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string | null | undefined,
): boolean {
  if (!secret || !signatureHeader) return false;
  const trimmedSecret = secret.trim();
  const trimmedHeader = signatureHeader.trim();
  if (!trimmedSecret || !trimmedHeader) return false;

  const receivedHex = trimmedHeader.toLowerCase().startsWith("sha256=")
    ? trimmedHeader.slice(7).trim()
    : trimmedHeader;
  if (!/^[0-9a-f]{64}$/i.test(receivedHex)) return false;

  const expectedHex = createHmac("sha256", trimmedSecret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(receivedHex, "hex");
  const b = Buffer.from(expectedHex, "hex");
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

async function resolveProviderWebhookSecret(provider: MarketingProviderId): Promise<string | null> {
  if (provider === "zernio") {
    const dedicated = await valorDaInstalacao("ZERNIO_MARKETING_WEBHOOK_SECRET").catch(() => ({
      valor: null,
    }));
    if (dedicated.valor?.trim()) return dedicated.valor.trim();

    const platform = await valorDaInstalacao("ZERNIO_PLATFORM_WEBHOOK_SECRET").catch(() => ({
      valor: null,
    }));
    if (platform.valor?.trim()) return platform.valor.trim();

    return process.env.ZERNIO_WEBHOOK_SECRET?.trim() || null;
  }

  const matonDedicated = await valorDaInstalacao("MATON_WEBHOOK_SECRET").catch(() => ({
    valor: null,
  }));
  if (matonDedicated.valor?.trim()) return matonDedicated.valor.trim();

  return process.env.MATON_WEBHOOK_SECRET?.trim() || null;
}

function extractSignatureHeader(headers: Headers): string | null {
  return (
    headers.get("x-zernio-signature") ??
    headers.get("x-webhook-signature") ??
    headers.get("x-hub-signature-256")
  );
}

function extractWebhookEventIdentity(
  rawBody: string,
  payload: Obj,
): {
  eventId: string;
  eventType: string;
} {
  const eventType =
    asStr(payload.event) ??
    asStr(payload.type) ??
    asStr(payload.eventType) ??
    asStr(payload.topic) ??
    "unknown";

  const explicitId =
    asStr(payload.eventId) ??
    asStr(payload.event_id) ??
    asStr(payload.webhookEventId) ??
    asStr(payload.id);

  const eventId =
    explicitId ?? createHash("sha256").update(`${eventType}:${rawBody}`, "utf8").digest("hex");

  return { eventId, eventType };
}

/**
 * Regras monotônicas de proteção contra eventos fora de ordem:
 * uma entrega confirmada como `published` (ou `cancelled`) jamais regride para estados anteriores!
 */
export function canTransitionDeliveryStatusFromWebhook(
  currentStatus: string,
  incomingStatus: string,
): boolean {
  if (currentStatus === "published") {
    return false;
  }
  if (currentStatus === "cancelled") {
    return false;
  }
  if (currentStatus === incomingStatus) {
    return false;
  }
  if (
    currentStatus === "failed" &&
    ["queued", "preparing", "sending", "submitted"].includes(incomingStatus)
  ) {
    return false;
  }
  return true;
}

function mapEventToDeliveryStatus(
  eventType: string,
  payload: Obj,
): "published" | "failed" | "submitted" | "sending" | null {
  const lower = eventType.toLowerCase();
  if (lower === "post.published" || lower === "delivery.published") return "published";
  if (lower === "post.failed" || lower === "delivery.failed") return "failed";
  if (lower === "post.submitted" || lower === "post.scheduled" || lower === "delivery.submitted") {
    return "submitted";
  }
  if (lower === "post.processing" || lower === "post.publishing" || lower === "delivery.sending") {
    return "sending";
  }

  const post = asObj(payload.post);
  const rawStatus = (asStr(payload.status) ?? asStr(post.status) ?? "").toLowerCase();
  if (rawStatus === "published") return "published";
  if (rawStatus === "failed" || rawStatus === "error") return "failed";
  if (rawStatus === "publishing" || rawStatus === "processing") return "submitted";
  return null;
}

function mapEventToInteractionKind(
  eventType: string,
): "comment" | "mention" | "review" | "dm" | null {
  const lower = eventType.toLowerCase();
  if (lower === "comment.received" || lower === "comment.created") return "comment";
  if (lower === "mention.received" || lower === "mention.created") return "mention";
  if (lower === "review.new" || lower === "review.received" || lower === "review.updated") {
    return "review";
  }
  if (lower === "dm.received" || lower === "message.received") return "dm";
  return null;
}

interface DeliveryLookupRow {
  id: string;
  organization_id: string;
  post_id: string;
  revision: number;
  connection_id: string;
  destination_id: string;
  platform: string;
  provider: string;
  status: string;
  remote_id: string | null;
  permalink: string | null;
  confirmed_at: string | null;
  updated_at: string;
}

type EntregaConfirmada = Pick<
  DeliveryLookupRow, "id" | "organization_id" | "status" | "remote_id" | "destination_id"
>;

function contaDoEvento(dados: Obj) {
  return asStr(dados.accountId) ?? asStr(dados.account_id) ??
    asStr(asObj(dados.accountId)._id) ?? asStr(asObj(dados.account)._id) ??
    asStr(asObj(dados.account).accountId);
}

// Mesmo formato alternativo que normalizeZernio. Se houver uma lista, só
// uma entrada inequívoca pode confirmar a conta ou fornecer o link.
function canaisDoRecibo(d: DeliveryLookupRow, evento: Obj, post: Obj): unknown {
  if (post.platforms !== undefined) return post.platforms;
  if (evento.platforms !== undefined) return evento.platforms;
  return d.provider === "zernio" && redeComPermalinkRestrito(d.platform) ? evento.results : undefined;
}

// Uma publicação com vários destinos pode terminar em estados diferentes. O
// sucesso geral nunca substitui uma resposta ausente ou pendente para a conta.
function alvoDoRecibo(d: DeliveryLookupRow, evento: Obj, post: Obj) {
  const rede = normalizeMarketingNetwork(d.platform);
  const coincide = (linha: Obj) => {
    const conta = contaDoEvento(linha);
    const canal = asStr(linha.platform) ?? asStr(asObj(linha.account).platform);
    return (!conta || conta === d.destination_id) &&
      (!canal || normalizeMarketingNetwork(canal) === rede);
  };
  if (!coincide(evento) || !coincide(post)) return null;
  if (d.provider === "zernio" && [post.externalId, evento.externalId].some(
    (id) => id != null && id !== d.id,
  )) return null;
  const canais = canaisDoRecibo(d, evento, post);
  if (canais === undefined) {
    if (d.provider === "zernio" && rede === "instagram" && !contaDoEvento(evento) && !contaDoEvento(post)) {
      return null;
    }
    return { entrada: null };
  }
  if (!Array.isArray(canais)) return null;
  const entradas = canais.map(asObj).filter((p) => contaDoEvento(p) === d.destination_id);
  return entradas.length === 1 && coincide(entradas[0]!) ? { entrada: entradas[0]! } : null;
}

async function consolidatePostStatusAfterWebhook(
  db: SupabaseClient,
  organizationId: string,
  postId: string,
  revision: number,
): Promise<string | null> {
  const { data: current, error: postError } = await db.from("marketing_posts")
    .select("revision,status,updated_at").eq("organization_id", organizationId).eq("id", postId).maybeSingle();
  if (postError || !current) return null;
  if (current.revision !== revision) return "superseded";
  const { data: states, error: readError, count } = await db
    .from("marketing_deliveries")
    .select("status", { count: "exact" })
    .eq("organization_id", organizationId)
    .eq("post_id", postId)
    .eq("revision", revision);

  if (readError || !states?.length || count !== states.length) return null;
  const nextPostStatus = aggregateDeliveryStatus(states.map((row) => row.status));
  // Uma confirmação da auditoria pode faltar mesmo com o resumo já salvo.
  if (current.status === nextPostStatus) return nextPostStatus;
  const { data: changed, error } = await db
    .from("marketing_posts")
    .update({
      status: nextPostStatus,
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", organizationId)
    .eq("id", postId)
    .eq("revision", revision)
    .eq("updated_at", current.updated_at)
    .eq("status", current.status)
    .select("id,organization_id,revision,status");

  const row = changed?.[0];
  if (error || changed?.length !== 1 || !row || row.id !== postId || row.organization_id !== organizationId ||
      row.revision !== revision || row.status !== nextPostStatus) return null;
  return nextPostStatus;
}

async function resolveContactBySocialHandle(
  db: SupabaseClient,
  organizationId: string,
  network: string,
  authorHandle: string | null,
  authorExternalId: string | null,
): Promise<string | null> {
  const cleanHandle = authorHandle?.trim().replace(/^@+/, "").toLowerCase() || null;
  const candidates = new Set<string>();
  if (cleanHandle) {
    candidates.add(cleanHandle);
    candidates.add(`@${cleanHandle}`);
    candidates.add(`${network}:${cleanHandle}`);
    candidates.add(`${network}:@${cleanHandle}`);
  }
  if (authorExternalId?.trim()) {
    const ext = authorExternalId.trim();
    candidates.add(ext);
    candidates.add(`${network}:${ext}`);
  }
  if (candidates.size === 0) return null;

  try {
    const { data } = await db
      .from("contacts")
      .select("id,social_identity")
      .eq("organization_id", organizationId)
      .eq("is_anonymized", false)
      .is("is_merged_into", null)
      .in("social_identity", [...candidates])
      .limit(2);

    const rows = (data ?? []) as Array<{ id: string; social_identity: string | null }>;
    if (rows.length === 1) {
      return rows[0]!.id;
    }
  } catch {
    return null;
  }
  return null;
}

export interface ProcessMarketingWebhookParams {
  provider: string;
  rawBody: string;
  headers: Headers;
  requestId?: string;
  db?: SupabaseClient;
  secretOverride?: string | null;
}

export interface ProcessMarketingWebhookResult {
  ok: boolean;
  httpStatus: number;
  code?: string;
  message?: string;
  duplicate?: boolean;
  ignoredOutOfOrder?: boolean;
  eventId?: string;
  resolvedOrgId?: string | null;
}

export async function processMarketingProviderWebhook(
  params: ProcessMarketingWebhookParams,
): Promise<ProcessMarketingWebhookResult> {
  if (!isSupportedMarketingWebhookProvider(params.provider)) {
    return {
      ok: false,
      httpStatus: 404,
      code: "not_found",
      message: "Conector de webhook de Marketing desconhecido.",
    };
  }

  const provider = params.provider;
  const secret =
    params.secretOverride !== undefined
      ? params.secretOverride
      : await resolveProviderWebhookSecret(provider);

  const sigHeader = extractSignatureHeader(params.headers);
  if (!verifyMarketingWebhookSignature(params.rawBody, sigHeader, secret)) {
    void audit({
      action: "webhook.hmac_invalid",
      resourceType: "marketing_webhook",
      ...(params.requestId ? { requestId: params.requestId } : {}),
      metadata: {
        provider,
        reason: secret ? "invalid_signature" : "missing_secret",
      },
    });
    return {
      ok: false,
      httpStatus: 401,
      code: "unauthorized",
      message: "Assinatura do webhook ausente ou inválida.",
    };
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(params.rawBody);
  } catch {
    return {
      ok: false,
      httpStatus: 400,
      code: "invalid_request",
      message: "Corpo JSON inválido no webhook.",
    };
  }

  const payload = asObj(parsedUnknown);
  const { eventId, eventType } = extractWebhookEventIdentity(params.rawBody, payload);
  const db = params.db ?? createAdminClient();
  const nowIso = new Date().toISOString();

  const interactionKind =
    eventType.toLowerCase() === "message.received" && provider !== "zernio"
      ? null
      : mapEventToInteractionKind(eventType);
  const incomingStatus = interactionKind ? null : mapEventToDeliveryStatus(eventType, payload);
  const fingerprint = incomingStatus ? createHash("sha256").update(params.rawBody, "utf8").digest("hex") : null;
  let consolidar: { org: string; entrega: string } | null = null;
  const indisponivel: ProcessMarketingWebhookResult = {
    ok: false, httpStatus: 503, code: "upstream_unavailable",
    message: "Não foi possível concluir o processamento do webhook de Marketing.",
  };

  // 1. Deduplicação atômica por (provider, event_id)
  const { error: dedupErr } = await db.from("marketing_webhook_events" as never).insert({
    provider,
    event_id: eventId,
    event_type: eventType,
    signature_valid: true,
    processed_status: "processing",
    payload_summary: {
      event_type: eventType,
      received_at: nowIso,
      ...(fingerprint ? { fingerprint } : {}),
    },
    received_at: nowIso,
  } as never);

  if (dedupErr) {
    if ((dedupErr as { code?: string }).code !== "23505") return indisponivel;
    const duplicado = { ok: true, httpStatus: 200, duplicate: true, eventId };
    if (!fingerprint) return duplicado;
    const { data: existing, error } = await db.from("marketing_webhook_events")
      .select("event_type,signature_valid,processed_status,payload_summary,resolved_org_id,delivery_id")
      .eq("provider", provider).eq("event_id", eventId).maybeSingle();
    if (error || !existing) return indisponivel;
    const anterior = asObj(existing);
    const assinatura = asStr(asObj(anterior.payload_summary).fingerprint);
    const estado = asStr(anterior.processed_status);
    if (anterior.event_type !== eventType || anterior.signature_valid !== true ||
        (assinatura && assinatura !== fingerprint)) {
      return { ok: false, httpStatus: 409, code: "state_conflict", message: "O evento recebido diverge do registro anterior." };
    }
    if (!estado || estado === "processing") return indisponivel;
    if (estado !== "unconfirmed_delivery" && estado !== "unconfirmed_summary") return duplicado;
    // Sem prova do corpo original nunca reabrir uma operação antiga.
    if (!assinatura) return indisponivel;
    if (estado === "unconfirmed_summary") {
      const org = asStr(anterior.resolved_org_id);
      const entrega = asStr(anterior.delivery_id);
      if (!org || !entrega) return indisponivel;
      consolidar = { org, entrega };
    }
    // A mudança condicional dá a uma só requisição a posse da retomada.
    const { data: posse, error: erroPosse } = await db.from("marketing_webhook_events")
      .update({ processed_status: "processing" })
      .eq("provider", provider).eq("event_id", eventId).eq("processed_status", estado)
      .eq("payload_summary->>fingerprint", fingerprint)
      .select("event_id,processed_status");
    if (erroPosse || posse?.length !== 1 || posse[0]?.event_id !== eventId ||
        posse[0]?.processed_status !== "processing") return indisponivel;
  }

  // 2. Eventos de interação social (`comment.received`, `mention.received`, `review.new`, `dm.received`)
  if (interactionKind) {
    const officialMessage = provider === "zernio" && eventType.toLowerCase() === "message.received";
    const message = asObj(payload.message);
    const conversation = asObj(payload.conversation);
    const account = asObj(payload.account);
    const interactionObj = officialMessage
      ? message
      : ([payload.interaction, payload.comment, payload.review]
          .map(asObj)
          .find((entry) => Object.keys(entry).length > 0) ?? payload);

    // Zernio documents the same platform ID in GET inbox messages and in the
    // inbound webhook. Its event/message database IDs are different identifiers.
    const nativeMessageId = officialMessage ? asStr(message.platformMessageId) : null;
    const conversationId = asStr(interactionObj.conversationId) ?? asStr(conversation.id);
    const externalInteractionId =
      nativeMessageId ??
      asStr(interactionObj.id) ??
      asStr(interactionObj.interactionId) ??
      asStr(interactionObj.commentId) ??
      asStr(interactionObj.reviewId) ??
      eventId;

    const remotePostId =
      asStr(interactionObj.postId) ??
      asStr(interactionObj.remotePostId) ??
      asStr(asObj(payload.post)._id) ??
      asStr(asObj(payload.post).id) ??
      asStr(payload.postId);

    const accountId =
      asStr(account.accountId) ??
      asStr(interactionObj.accountId) ??
      asStr(account.id) ??
      asStr(account._id) ??
      asStr(payload.accountId);

    const network =
      asStr(interactionObj.platform) ??
      asStr(conversation.platform) ??
      asStr(account.platform) ??
      asStr(payload.platform) ??
      asStr(payload.network);
    if (
      officialMessage &&
      (!nativeMessageId ||
        !conversationId ||
        !accountId ||
        !network ||
        message.direction === "outgoing" ||
        message.contentNotRetained === true)
    ) {
      await db
        .from("marketing_webhook_events" as never)
        .update({ processed_status: "ignored_unhandled_event" } as never)
        .eq("provider", provider)
        .eq("event_id", eventId);
      return { ok: true, httpStatus: 200, eventId };
    }
    const normalizedNetwork = normalizeMarketingNetwork(network ?? "instagram");

    let matchedDelivery: DeliveryLookupRow | null = null;
    if (remotePostId && interactionKind !== "dm") {
      let query = db
        .from("marketing_deliveries")
        .select(
          "id,organization_id,post_id,revision,connection_id,destination_id,platform,provider,status,remote_id,permalink,confirmed_at",
        )
        .eq("provider", provider)
        .eq("remote_id", remotePostId);
      if (accountId) {
        query = query.eq("destination_id", accountId);
      }
      const { data: deliveries } = await query.limit(1);
      matchedDelivery = ((deliveries ?? [])[0] as unknown as DeliveryLookupRow | undefined) ?? null;
    }

    let resolvedOrgId: string | null = matchedDelivery?.organization_id ?? null;
    let resolvedGrantId: string | null = null;

    const targetDestId = matchedDelivery?.destination_id ?? accountId;
    if (targetDestId) {
      let grantQuery = db
        .from("marketing_destination_grants" as never)
        .select("id,organization_id,connection_id")
        .eq("remote_destination_id", targetDestId)
        .eq("enabled", true);
      if (officialMessage) {
        grantQuery = grantQuery
          .select(
            "id,organization_id,connection_id,marketing_remote_destinations!inner(provider,network,remote_status),connection:connection_id!inner(provider,enabled,connection_state),organizations:organization_id!inner(status)",
          )
          .eq("marketing_remote_destinations.provider", provider)
          .eq("marketing_remote_destinations.network", normalizedNetwork)
          .eq("marketing_remote_destinations.remote_status", "ACTIVE")
          .eq("connection.provider", provider)
          .eq("connection.enabled", true)
          .not("connection.connection_state", "in", "(invalid,disabled)")
          .eq("organizations.status", STATUS_OPERANTE);
      }
      if (resolvedOrgId) {
        grantQuery = grantQuery.eq("organization_id", resolvedOrgId);
      }
      const { data: grants, error: grantsError } = await grantQuery.limit(2);
      if (grantsError && officialMessage) {
        await db
          .from("marketing_webhook_events" as never)
          .delete()
          .eq("provider", provider)
          .eq("event_id", eventId);
        throw new Error("Não foi possível resolver a conta do evento de interação.");
      }
      const grantRows = (grants ?? []) as Array<{ id: string; organization_id: string }>;
      if (grantRows.length === 1) {
        resolvedOrgId = resolvedOrgId ?? grantRows[0]!.organization_id;
        resolvedGrantId = grantRows[0]!.id;
      }
    }

    if (!resolvedOrgId) {
      await db
        .from("marketing_webhook_events" as never)
        .update({ processed_status: "unmatched_tenant" } as never)
        .eq("provider", provider)
        .eq("event_id", eventId);

      return { ok: true, httpStatus: 200, eventId, resolvedOrgId: null };
    }

    const authorObj = asObj(officialMessage ? message.sender : interactionObj.author);
    const authorHandle =
      asStr(authorObj.username) ??
      asStr(authorObj.handle) ??
      asStr(interactionObj.authorHandle) ??
      asStr(interactionObj.username);
    const authorExternalId =
      asStr(authorObj.id) ??
      asStr(interactionObj.authorId) ??
      asStr(interactionObj.authorExternalId);
    const authorName =
      asStr(authorObj.name) ??
      asStr(authorObj.displayName) ??
      asStr(interactionObj.authorName) ??
      authorHandle ??
      " Seguidor";

    const bodyText =
      asStr(interactionObj.text) ??
      asStr(interactionObj.body) ??
      asStr(interactionObj.comment) ??
      asStr(interactionObj.message) ??
      "";

    const rawRating = interactionObj.rating ?? interactionObj.starRating;
    const rating =
      typeof rawRating === "number" && rawRating >= 1 && rawRating <= 5
        ? Math.round(rawRating)
        : null;

    const contactId = await resolveContactBySocialHandle(
      db,
      resolvedOrgId,
      matchedDelivery?.platform ?? normalizedNetwork,
      authorHandle,
      authorExternalId,
    );

    const { error: interactionError } = await db
      .from("marketing_social_interactions" as never)
      .upsert(
        {
          organization_id: resolvedOrgId,
          destination_grant_id: resolvedGrantId,
          delivery_id: matchedDelivery?.id ?? null,
          post_id: matchedDelivery?.post_id ?? null,
          contact_id: contactId,
          provider,
          network: matchedDelivery?.platform ?? normalizedNetwork,
          interaction_kind: interactionKind,
          external_interaction_id: externalInteractionId,
          reply_context: {
            postId: remotePostId,
            conversationId,
          },
          author_name: authorName.trim(),
          author_handle: authorHandle,
          author_external_id: authorExternalId,
          body: bodyText,
          rating,
          occurred_at: asStr(interactionObj.createdAt) ?? asStr(payload.timestamp) ?? nowIso,
          updated_at: nowIso,
        } as never,
        {
          onConflict: "organization_id,provider,network,external_interaction_id",
          ignoreDuplicates: officialMessage,
        },
      );
    if (interactionError) {
      // Preserve retry: a failed write must not leave an event deduplicated as processed.
      await db
        .from("marketing_webhook_events" as never)
        .delete()
        .eq("provider", provider)
        .eq("event_id", eventId);
      throw new Error("Não foi possível registrar a interação do webhook.");
    }

    await db
      .from("marketing_webhook_events" as never)
      .update({
        resolved_org_id: resolvedOrgId,
        delivery_id: matchedDelivery?.id ?? null,
        processed_status: "processed_interaction",
      } as never)
      .eq("provider", provider)
      .eq("event_id", eventId);

    await audit({
      action: "marketing.interaction_updated",
      organizationId: resolvedOrgId,
      resourceType: "marketing_social_interaction",
      resourceId: null,
      ...(params.requestId ? { requestId: params.requestId } : {}),
      metadata: {
        kind: interactionKind,
        external_interaction_id: externalInteractionId,
        network: matchedDelivery?.platform ?? normalizedNetwork,
        linked_post: Boolean(matchedDelivery?.post_id),
        linked_contact: Boolean(contactId),
      },
    });

    return {
      ok: true,
      httpStatus: 200,
      eventId,
      resolvedOrgId,
    };
  }

  // 3. Eventos de status de publicação
  const postObj = Object.keys(asObj(payload.post)).length ? asObj(payload.post) : payload;
  // No envelope plano, id também identifica o evento. Havendo postId ou
  // remoteId, não procurar uma publicação pelo identificador desse evento.
  const idExplicito = asStr(payload.postId) ?? asStr(payload.remoteId);
  const remotePostId = asStr(postObj._id) ?? (postObj === payload
    ? idExplicito ?? asStr(payload.id)
    : asStr(postObj.id) ?? idExplicito);

  if (!remotePostId || !incomingStatus) {
    await db
      .from("marketing_webhook_events" as never)
      .update({ processed_status: "ignored_unhandled_event" } as never)
      .eq("provider", provider)
      .eq("event_id", eventId);
    return { ok: true, httpStatus: 200, eventId };
  }

  async function semConfirmacao(): Promise<ProcessMarketingWebhookResult> {
    await db.from("marketing_webhook_events" as never)
      .update((consolidar ? { processed_status: "unconfirmed_summary",
        resolved_org_id: consolidar.org, delivery_id: consolidar.entrega } :
        { processed_status: "unconfirmed_delivery" }) as never)
      .eq("provider", provider).eq("event_id", eventId).eq("processed_status", "processing");
    return indisponivel;
  }
  const { data: deliveriesData, count, error: readError } = await db
    .from("marketing_deliveries")
    .select(
      "id,organization_id,post_id,revision,connection_id,destination_id,platform,provider,status,remote_id,permalink,confirmed_at,updated_at",
      { count: "exact" },
    )
    .eq("provider", provider)
    .eq("remote_id", remotePostId);

  if (readError || !Array.isArray(deliveriesData) || count !== deliveriesData.length) return semConfirmacao();
  const deliveries = deliveriesData as unknown as DeliveryLookupRow[];
  if (consolidar) {
    const { org, entrega } = consolidar;
    const row = deliveries.find((d) => d.id === entrega && d.organization_id === org);
    if (!row || !alvoDoRecibo(row, payload, postObj)) return semConfirmacao();
    const status = await consolidatePostStatusAfterWebhook(db, org, row.post_id, row.revision);
    if (!status) return semConfirmacao();
    const { data: result, error } = await db.from("marketing_webhook_events")
      .update({ processed_status: "processed" })
      .eq("provider", provider).eq("event_id", eventId).eq("processed_status", "processing")
      .select("event_id");
    if (error || result?.length !== 1 || result[0]?.event_id !== eventId) return semConfirmacao();
    return { ok: true, httpStatus: 200, eventId, resolvedOrgId: org };
  }
  if (deliveries.length === 0) {
    await db
      .from("marketing_webhook_events" as never)
      .update({ processed_status: "unmatched_delivery" } as never)
      .eq("provider", provider)
      .eq("event_id", eventId);
    return { ok: true, httpStatus: 200, eventId };
  }

  // (provider, remote_id) é apenas um índice, não uma identidade única.
  const candidatos = deliveries.flatMap((d) => {
    const alvo = alvoDoRecibo(d, payload, postObj);
    return alvo ? [{ d, platformEntry: alvo.entrada }] : [];
  });
  let anyUpdated = false;
  let anyIgnoredOutOfOrder = deliveries.every((d) =>
    !canTransitionDeliveryStatusFromWebhook(d.status, incomingStatus));
  let firstOrgId: string | null = null;
  let firstDeliveryId: string | null = null;

  for (const { d, platformEntry } of candidatos.length === 1 ? candidatos : []) {
    const specificStatusRaw = asStr(platformEntry?.status)?.toLowerCase();
    const effectiveIncoming = !platformEntry ? incomingStatus
      : specificStatusRaw === "published" || specificStatusRaw === "completed" ? "published"
      : specificStatusRaw === "failed" || specificStatusRaw === "cancelled" ||
          specificStatusRaw === "canceled" || specificStatusRaw === "error" ? "failed"
      : specificStatusRaw === "submitted" || specificStatusRaw === "scheduled" ||
          specificStatusRaw === "processing" || specificStatusRaw === "publishing" ? "submitted"
      : null;
    if (!effectiveIncoming) continue;

    if (!canTransitionDeliveryStatusFromWebhook(d.status, effectiveIncoming)) {
      anyIgnoredOutOfOrder = true;
      continue;
    }

    // Um link geral de uma entrega múltipla pode apontar para a publicação de outra conta.
    const canaisDoPost = canaisDoRecibo(d, payload, postObj);
    const filtrar = redeComPermalinkRestrito(d.platform);
    const geral = filtrar && Array.isArray(canaisDoPost) && canaisDoPost.length > 1
      ? null : asStr(postObj.platformPostUrl);
    const recebido = asStr(platformEntry?.platformPostUrl) ??
      (filtrar && d.provider === "zernio" ? asStr(platformEntry?.permalink) : null) ?? geral;
    const safePermalink = linkDaPublicacao(d.platform, recebido) ??
      (filtrar ? linkDaPublicacao(d.platform, d.permalink) : d.permalink);

    const errDetail =
      effectiveIncoming === "failed"
        ? (asStr(platformEntry?.error) ??
          asStr(payload.error) ??
          "O provedor notificou falha na publicação via webhook.")
        : null;

    const gravacao: { data: EntregaConfirmada[] | null; error: unknown } = await db
      .from("marketing_deliveries")
      .update({
        status: effectiveIncoming,
        permalink: safePermalink,
        error: errDetail,
        ...(effectiveIncoming === "failed"
          ? { error_code: "provider_webhook_failed" }
          : { error_code: null }),
        // Uma falha anterior também preenche confirmed_at. Somente uma transição
        // aceita recebe novo instante. Duplicatas e regressões são recusadas acima.
        ...(effectiveIncoming === "published" || effectiveIncoming === "failed"
          ? { confirmed_at: nowIso }
          : {}),
        last_checked_at: nowIso,
        updated_at: nowIso,
      } as never)
      .eq("organization_id", d.organization_id)
      .eq("id", d.id)
      .eq("provider", provider)
      .eq("remote_id", remotePostId)
      .eq("destination_id", d.destination_id)
      .eq("revision", d.revision)
      .eq("status", d.status)
      .eq("updated_at", d.updated_at)
      .select("id,organization_id,status,remote_id,destination_id");
    const updated: EntregaConfirmada | undefined = gravacao.data?.[0];
    if (gravacao.error || gravacao.data?.length !== 1 || !updated || updated.id !== d.id ||
        updated.organization_id !== d.organization_id || updated.status !== effectiveIncoming ||
        updated.remote_id !== remotePostId || updated.destination_id !== d.destination_id) {
      return semConfirmacao();
    }
    firstOrgId = d.organization_id;
    firstDeliveryId = d.id;

    await db.from("marketing_delivery_attempts" as never).insert({
      organization_id: d.organization_id,
      delivery_id: d.id,
      attempt_no: 1,
      phase: "webhook",
      outcome:
        effectiveIncoming === "published"
          ? "published"
          : effectiveIncoming === "failed"
            ? "permanent_error"
            : "submitted",
      remote_id: remotePostId,
      error_code: effectiveIncoming === "failed" ? "provider_webhook_failed" : null,
      error_message: errDetail,
    } as never);

    if (effectiveIncoming === "published") {
      await markDestinationPublishVerified(db, {
        connectionId: d.connection_id,
        remoteDestinationId: d.destination_id,
        verifiedAtIso: nowIso,
      });
    }

    const consolidatedStatus = await consolidatePostStatusAfterWebhook(
      db,
      d.organization_id,
      d.post_id,
      d.revision,
    );

    await audit({
      action: "marketing.delivery_updated",
      organizationId: d.organization_id,
      resourceType: "marketing_post",
      resourceId: d.post_id,
      ...(params.requestId ? { requestId: params.requestId } : {}),
      metadata: {
        operation: "webhook",
        delivery_id: d.id,
        delivery_status: effectiveIncoming,
        post_status: consolidatedStatus === "superseded" ? null : consolidatedStatus,
      },
    });

    if (!consolidatedStatus) {
      consolidar = { org: d.organization_id, entrega: d.id };
      return semConfirmacao();
    }
    anyUpdated = true;
  }

  const { data: finalizados, error: falhaFinal } = await db
    .from("marketing_webhook_events")
    .update({
      resolved_org_id: firstOrgId,
      delivery_id: firstDeliveryId,
      processed_status: anyUpdated
        ? "processed"
        : anyIgnoredOutOfOrder
          ? "ignored_out_of_order"
          : "noop",
    })
    .eq("provider", provider)
    .eq("event_id", eventId)
    .eq("processed_status", "processing")
    .select("event_id");
  if (falhaFinal || finalizados?.length !== 1 || finalizados[0]?.event_id !== eventId) {
    if (anyUpdated && firstOrgId && firstDeliveryId) consolidar = { org: firstOrgId, entrega: firstDeliveryId };
    return semConfirmacao();
  }

  return {
    ok: true,
    httpStatus: 200,
    eventId,
    resolvedOrgId: firstOrgId,
    ...(anyIgnoredOutOfOrder && !anyUpdated ? { ignoredOutOfOrder: true } : {}),
  };
}
