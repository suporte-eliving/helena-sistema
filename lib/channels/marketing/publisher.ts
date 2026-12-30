import { graphVersion } from "@/lib/graph-version";
import type { SupabaseClient } from "@supabase/supabase-js";

import { zernioBaseUrl } from "../zernio/credentials";
import { impedimentoDaPagina } from "./facebook-formatos";
import { normalizeMarketingNetwork } from "./identity";
import {
  formatarImagensInstagram, impedimentoDaEntregaInstagram, somenteVideosInstagram, urlDeMidiaParaEntrega,
} from "./instagram-imagens";
import { linkDaPublicacao, redeComPermalinkRestrito } from "./link-da-publicacao";
import { validateExternalMediaUrl } from "./media-inspector";
import {
  resolveEffectiveTargetPayload,
  type Delivery,
  type MarketingDraft,
  type WorkflowTarget,
} from "./workflow-model";

export type PublishErrorOutcome =
  | "failed"
  | "unknown"
  | "retryable"
  | "awaiting_reconciliation";

export class PublishError extends Error {
  public readonly code: string;
  public readonly httpStatus: number | null;
  public readonly retryAfterSeconds: number | null;

  constructor(
    message: string,
    public outcome: PublishErrorOutcome = "failed",
    options?: {
      code?: string;
      httpStatus?: number | null;
      retryAfterSeconds?: number | null;
    },
  ) {
    super(message);
    this.name = "PublishError";
    this.code =
      options?.code ??
      (outcome === "unknown" || outcome === "awaiting_reconciliation"
        ? "ambiguous_timeout"
        : outcome === "retryable"
          ? "retryable_error"
          : "provider_rejected");
    this.httpStatus = options?.httpStatus ?? null;
    this.retryAfterSeconds = options?.retryAfterSeconds ?? null;
  }
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

export interface PublishMediaInput {
  type: "image" | "video" | "document";
  url: string;
  altText?: string | null;
  coverUrl?: string | null;
  mimeType?: string | null;
  width?: number | null;
  height?: number | null;
  sizeBytes?: number | null;
  assetId?: string | null;
}

export interface DispatchDestinationOptions {
  remoteConnectionRef?: string | null;
  nativeTargetOverride?: string | null;
  accountType?: string | null;
}

export interface PublishResult {
  status: "submitted" | "published" | "failed" | "unknown" | "awaiting_reconciliation";
  remote_id: string | null;
  permalink: string | null;
  error: string | null;
  error_code?: string | null;
  http_status?: number | null;
  provider_payload?: Record<string, unknown>;
}

export type PollReconciliationResult = PublishResult;

function parseRetryAfterHeader(headerVal: string | null): number {
  if (!headerVal) return 60;
  const trimmed = headerVal.trim();
  const asSeconds = Number(trimmed);
  if (Number.isFinite(asSeconds) && asSeconds > 0) {
    return Math.min(Math.max(Math.ceil(asSeconds), 5), 3600);
  }
  const asDateMs = Date.parse(trimmed);
  if (!Number.isNaN(asDateMs)) {
    const diffSec = Math.ceil((asDateMs - Date.now()) / 1000);
    return Math.min(Math.max(diffSec, 5), 3600);
  }
  return 60;
}

function extractTargetAccountId(t: Obj): string | null {
  return (
    str(t.accountId) ??
    str(t.account_id) ??
    str(obj(t.accountId)._id) ??
    str(obj(t.account)._id)
  );
}

function extractErrorDetail(raw: Obj, target?: Obj): string | null {
  const targetErr =
    str(target?.error) ??
    str(target?.errorMessage) ??
    str(obj(target?.error).message) ??
    str(obj(target?.error).reason);
  if (targetErr) return targetErr;
  return (
    str(raw.message) ??
    str(raw.error) ??
    str(obj(raw.error).message) ??
    str(obj(raw.post).error)
  );
}

/**
 * Escapa caracteres reservados do formato `littleText` da API Posts do LinkedIn (versão 202606),
 * impedindo truncamento silencioso em parênteses, colchetes, arrobas ou hashtags.
 */
export function escapeLinkedInLittleText(text: string): string {
  return text.replace(/([|{}@[\]()<>#\\*_~])/g, "\\$1");
}

export function normalizeZernio(
  raw: unknown,
  destinationId: string,
  knownId: string | null = null,
  httpStatus = 200,
  entrega?: Pick<Delivery, "platform" | "permalink">,
): PublishResult {
  const root = obj(raw);
  const p = Object.keys(obj(root.post)).length ? obj(root.post) : root;
  const platforms = Array.isArray(p.platforms)
    ? p.platforms.map(obj)
    : Array.isArray(root.results)
      ? root.results.map(obj)
      : [];

  // Casa estritamente pelo accountId do destino; só usa platforms[0] se ela não declarar accountId algum
  const exactTarget = platforms.find((t) => extractTargetAccountId(t) === destinationId);
  const target =
    exactTarget ??
    (platforms.length === 1 && !extractTargetAccountId(platforms[0]!)
      ? platforms[0]
      : undefined);

  const state = str(target?.status) ?? (platforms.length === 0 ? str(p.status) : null);
  const id =
    str(p._id) ??
    str(p.id) ??
    str(root.postId) ??
    str(target?.platformPostId) ??
    knownId;
  const restrita = entrega && redeComPermalinkRestrito(entrega.platform) ? entrega : null;
  // Em recibos com mais de uma conta, o link global pode ser de outro destino.
  const usarLinkGeral = !restrita || !platforms.length || (platforms.length === 1 && !!target);
  const url =
    str(target?.platformPostUrl) ??
    str(target?.permalink) ??
    (usarLinkGeral ? str(p.platformPostUrl) : null);
  const safePermalink = restrita
    ? permalinkDaEntrega(restrita, url)
    : url && /^https:\/\//i.test(url) ? url : null;
  const errDetail = extractErrorDetail(root, target);

  if (httpStatus === 202 || state === "pending_credits" || str(root.code) === "pending_credits") {
    return {
      status: "failed",
      remote_id: id,
      permalink: null,
      error:
        "Publicação retida por saldo ou créditos insuficientes na API da rede social (pending_credits). Regularize os créditos da conta conectada antes de tentar novamente.",
      error_code: "pending_credits",
      http_status: httpStatus,
    };
  }

  if (httpStatus === 207) {
    const normalizedTargetState = (state ?? "").toLowerCase();
    if (["published", "completed"].includes(normalizedTargetState) && id) {
      return {
        status: "published",
        remote_id: id,
        permalink: safePermalink,
        error: null,
        http_status: 207,
      };
    }
    if (
      ["failed", "cancelled", "canceled", "error", "rejected"].includes(normalizedTargetState) ||
      (!normalizedTargetState && Boolean(errDetail))
    ) {
      return {
        status: "failed",
        remote_id: id,
        permalink: null,
        error: errDetail
          ? `Falha parcial reportada para este destino: ${errDetail}`
          : "O provedor informou falha parcial (HTTP 207) neste destino.",
        error_code: "provider_partial_failure",
        http_status: 207,
      };
    }
    // Estados transitórios em 207 ("pending", "scheduled", "publishing", "retrying") vão para reconciliação!
    if (id) {
      return {
        status: "submitted",
        remote_id: id,
        permalink: safePermalink,
        error: null,
        http_status: 207,
      };
    }
    return {
      status: "awaiting_reconciliation",
      remote_id: null,
      permalink: null,
      error:
        "O provedor retornou status parcial (HTTP 207) sem identificador remoto. Marcado para reconciliação.",
      error_code: "missing_remote_id",
      http_status: 207,
    };
  }

  const status: PublishResult["status"] =
    state === "published" && id
      ? "published"
      : ["failed", "cancelled", "canceled", "error"].includes(state ?? "")
        ? "failed"
        : id
          ? "submitted"
          : "unknown";

  return {
    status,
    remote_id: id,
    permalink: safePermalink,
    error:
      status === "failed"
        ? errDetail
          ? `O provedor informou falha neste destino: ${errDetail}`
          : "O provedor informou falha ou cancelamento neste destino."
        : status === "unknown"
          ? "O provedor não devolveu um identificador. Confira a conta antes de repetir."
          : null,
    ...(status === "failed" ? { error_code: "provider_rejected" } : {}),
    ...(status === "unknown" ? { error_code: "missing_remote_id" } : {}),
    http_status: httpStatus,
  };
}

interface HttpCallOptions {
  method?: "GET" | "POST" | "PUT";
  body?: unknown;
  rawBinaryBody?: Buffer | Uint8Array;
  contentType?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  instagramImage?: boolean;
  instagramVideo?: boolean;
  facebookPage?: boolean;
  instagramAnalytics?: boolean;
}

async function request(
  url: string,
  key: string,
  body?: unknown,
  headers: Record<string, string> = {},
  extra?: Omit<HttpCallOptions, "body" | "headers">,
): Promise<{ data: unknown; response: Response }> {
  const method =
    extra?.method ?? (extra?.rawBinaryBody ? "PUT" : body === undefined ? "GET" : "POST");

  const finalHeaders: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    ...headers,
  };
  if (extra?.rawBinaryBody) {
    finalHeaders["Content-Type"] = extra.contentType ?? "application/octet-stream";
  } else if (body !== undefined) {
    finalHeaders["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: finalHeaders,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(extra?.timeoutMs ?? 40_000),
      ...(extra?.rawBinaryBody
        ? { body: Buffer.from(extra.rawBinaryBody) }
        : body === undefined
          ? {}
          : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new PublishError(
      "A conexão foi interrompida. Verifique no provedor antes de repetir.",
      "unknown",
      { code: "network_timeout" },
    );
  }

  const text = await response.text();
  let parsedBody: unknown = {};
  if (text) {
    try {
      parsedBody = JSON.parse(text);
    } catch {
      if (!response.ok) {
        parsedBody = { error: text.slice(0, 240) };
      } else if (method !== "PUT") {
        throw new PublishError(
          "Resposta do provedor incompatível. Confira o resultado antes de repetir.",
          "unknown",
          { code: "malformed_provider_response", httpStatus: response.status },
        );
      }
    }
  }

  if ((extra?.facebookPage || extra?.instagramVideo) && response.status === 202) {
    // A gravação pode estar em andamento. Um postId permite consultar, não confirmar.
    return { data: parsedBody, response };
  }
  if (extra?.facebookPage && [408, 409].includes(response.status)) {
    // existingPostId também pode ser de uma publicação anterior com conteúdo igual.
    throw new PublishError(
      "Entrega inconclusiva. Confira a Página do Facebook antes de repetir.",
      "unknown",
      { code: "facebook_unconfirmed", httpStatus: response.status },
    );
  }
  // O POST de foto v1 pode já existir ou estar em andamento. Nunca repetir às cegas.
  if ((extra?.instagramImage || extra?.instagramVideo) && [202, 408, 409].includes(response.status)) {
    throw new PublishError(
      "Entrega inconclusiva. Confira a conta do Instagram antes de repetir.",
      "unknown",
      { code: "instagram_unconfirmed", httpStatus: response.status },
    );
  }

  if (response.status === 429) {
    const retryAfterSeconds = parseRetryAfterHeader(response.headers.get("retry-after"));
    throw new PublishError(
      `Limite de requisições atingido no provedor social (HTTP 429). Nova tentativa agendada em ${retryAfterSeconds}s.`,
      "retryable",
      {
        code: "rate_limited",
        httpStatus: 429,
        retryAfterSeconds,
      },
    );
  }

  if (response.status === 401 || response.status === 403) {
    const detail = extra?.instagramImage || extra?.instagramVideo || extra?.facebookPage ? null : extractErrorDetail(obj(parsedBody));
    throw new PublishError(
      detail
        ? `Credencial ou permissão recusada pelo provedor social (HTTP ${response.status}): ${detail}`
        : `Credencial ou permissão recusada pelo provedor social (HTTP ${response.status}). Revalide a conexão.`,
      "failed",
      {
        code: "auth_invalid",
        httpStatus: response.status,
      },
    );
  }

  // Analytics v1 devolve 202 enquanto sincroniza. Não é uma recusa de publicação.
  if (extra?.instagramAnalytics && response.status === 202) {
    throw new PublishError("A sincronização das métricas do Instagram está pendente.", "retryable", {
      code: "metrics_pending",
      httpStatus: 202,
    });
  }

  if (response.status === 202) {
    throw new PublishError(
      "Publicação retida no provedor por falta de créditos na API da rede social (HTTP 202 pending_credits). Regularize os créditos da conta conectada antes de reenviar.",
      "failed",
      {
        code: "pending_credits",
        httpStatus: 202,
      },
    );
  }

  if (!response.ok) {
    const detail = extra?.instagramImage || extra?.instagramVideo || extra?.facebookPage ? null : extractErrorDetail(obj(parsedBody));
    const isServerSide = response.status >= 500;
    throw new PublishError(
      detail
        ? `Provedor recusou a operação (HTTP ${response.status}): ${detail}`
        : `Provedor recusou a operação (HTTP ${response.status}).`,
      isServerSide ? "unknown" : "failed",
      {
        code: isServerSide ? "upstream_5xx" : "provider_rejected",
        httpStatus: response.status,
      },
    );
  }

  return { data: parsedBody, response };
}

export interface ParsedMatonRoute {
  matonAppType: string | null;
  connectionRef: string;
  subTargetId: string | null;
}

/**
 * Extrai e valida obrigatoriamente o identificador `Maton-Connection`.
 * Aceita `remoteConnectionRef` explícito, formato canônico `maton:<tipo>:<connId>:<subId>`
 * ou `destination_id` direto validado. Se `connId` estiver ausente, recusa imediatamente.
 */
export function resolveMatonConnectionTarget(
  d: Pick<Delivery, "destination_id" | "platform">,
  target: Pick<WorkflowTarget, "native_target" | "account_type">,
  options?: DispatchDestinationOptions,
): ParsedMatonRoute {
  let matonAppType: string | null = null;
  let connectionRef = options?.remoteConnectionRef?.trim() || "";
  let subTargetId: string | null =
    options?.nativeTargetOverride?.trim() || target.native_target?.trim() || null;

  const rawDest = d.destination_id.trim();
  if (rawDest.startsWith("maton:")) {
    const parts = rawDest.split(":");
    matonAppType = parts[1]?.trim() || null;
    if (!connectionRef) {
      connectionRef = parts[2]?.trim() || "";
    }
    const parsedSub = parts.slice(3).join(":").trim();
    if (parsedSub) {
      const authorizedSub = options?.nativeTargetOverride?.trim() || parsedSub;
      if (target.native_target?.trim() && target.native_target.trim() !== authorizedSub) {
        throw new PublishError("Destino Maton divergente da autorização concedida.", "failed", { code: "maton_destination_mismatch" });
      }
      subTargetId = authorizedSub;
    }
  } else if (!connectionRef) {
    connectionRef = rawDest;
  }

  if (!connectionRef || connectionRef.includes(" ") || connectionRef.includes("/")) {
    throw new PublishError(
      "Cabeçalho Maton-Connection obrigatório ausente ou inválido para este destino. Sincronize a conexão antes de publicar.",
      "failed",
      { code: "maton_connection_missing" },
    );
  }

  return {
    matonAppType,
    connectionRef,
    subTargetId,
  };
}

function buildZernioPlatformSpecificData(
  platform: string,
  effective: ReturnType<typeof resolveEffectiveTargetPayload>,
): Record<string, unknown> {
  const specific: Record<string, unknown> = {};

  if (platform === "youtube") {
    specific.title = effective.title;
    if (effective.youtubeVisibility) {
      specific.visibility = effective.youtubeVisibility;
    }
  } else if (platform === "pinterest") {
    specific.title = effective.title;
    if (effective.linkUrl) {
      specific.link = effective.linkUrl;
    }
  } else if (platform === "instagram") {
    specific.contentType = effective.contentType ?? "feed";
    if (effective.firstComment) {
      specific.firstComment = effective.firstComment;
    }
    if (effective.altText) {
      specific.altText = effective.altText;
    }
    if (effective.coverTimestampMs !== null) {
      specific.thumbOffset = effective.coverTimestampMs;
    }
  } else if (platform === "facebook") {
    // Na API v1, o Feed é o padrão. Só Story e Reel recebem este campo.
    if (effective.contentType === "story" || effective.contentType === "reel") {
      specific.contentType = effective.contentType;
    }
    if (effective.firstComment) {
      specific.firstComment = effective.firstComment;
    }
    if (effective.linkUrl) {
      specific.link = effective.linkUrl;
    }
  } else if (platform === "linkedin") {
    if (effective.firstComment) {
      specific.firstComment = effective.firstComment;
    }
    if (effective.linkUrl) {
      specific.link = effective.linkUrl;
    }
    if (effective.altText) {
      specific.altText = effective.altText;
    }
  } else if (platform === "tiktok") {
    if (effective.privacyLevel) {
      specific.privacyLevel = effective.privacyLevel;
    }
  }

  return specific;
}

async function fetchMediaBytesSafely(mediaUrl: string): Promise<{ bytes: Buffer; contentType: string }> {
  await validateExternalMediaUrl(mediaUrl);
  let resp: Response;
  try {
    resp = await fetch(mediaUrl, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new PublishError(
      "Não foi possível baixar a imagem preparada para envio ao LinkedIn.",
      "retryable",
      { code: "media_download_failed" },
    );
  }
  if (!resp.ok) {
    throw new PublishError(
      `Falha ao carregar o arquivo de imagem para upload (HTTP ${resp.status}).`,
      "failed",
      { code: "media_download_failed", httpStatus: resp.status },
    );
  }
  const bytes = Buffer.from(await resp.arrayBuffer());
  if (bytes.length === 0) {
    throw new PublishError("Arquivo de imagem vazio ao preparar upload.", "failed", {
      code: "marketing_midia_invalida",
    });
  }
  const contentType = resp.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
  return { bytes, contentType };
}

async function resolveFacebookPageAccessTokenInMemory(
  matonKey: string,
  connectionRef: string,
  desiredPageId: string | null,
): Promise<{ pageId: string; pageAccessToken: string }> {
  const { data } = await request(
    `https://api.maton.ai/facebook-page/${graphVersion()}/me/accounts?fields=id,name,access_token`,
    matonKey,
    undefined,
    { "Maton-Connection": connectionRef },
  );

  const root = obj(data);
  const accounts = Array.isArray(root.data) ? root.data.map(obj) : [];
  if (accounts.length === 0) {
    throw new PublishError(
      "Nenhuma Página do Facebook autorizada foi retornada para esta conexão Maton.",
      "failed",
      { code: "auth_invalid" },
    );
  }

  const matched = desiredPageId
    ? accounts.find((acc) => str(acc.id) === desiredPageId)
    : accounts.length === 1
      ? accounts[0]
      : undefined;

  if (!matched) {
    throw new PublishError(
      desiredPageId
        ? `A Página do Facebook (${desiredPageId}) não está mais autorizada nesta conexão.`
        : "Múltiplas Páginas do Facebook encontradas na conexão; selecione explicitamente a página de destino.",
      "failed",
      { code: "marketing_destino_nao_autorizado" },
    );
  }

  const pageId = str(matched.id);
  const pageAccessToken = str(matched.access_token);
  if (!pageId || !pageAccessToken) {
    throw new PublishError(
      "A API não retornou o token temporário da Página do Facebook para publicação.",
      "failed",
      { code: "auth_invalid" },
    );
  }

  // O token fica estritamente em memória nesta execução e jamais é persistido ou logado!
  return { pageId, pageAccessToken };
}

export async function dispatchMaton(
  key: string,
  d: Delivery,
  target: WorkflowTarget,
  effective: ReturnType<typeof resolveEffectiveTargetPayload>,
  media: PublishMediaInput[],
  options?: DispatchDestinationOptions,
): Promise<PublishResult> {
  if (d.platform === "facebook" || target.platform === "facebook") {
    if (
      d.platform !== target.platform ||
      d.provider !== "maton" ||
      target.provider !== "maton" ||
      d.connection_id !== target.connection_id ||
      d.destination_id !== target.destination_id
    ) {
      throw new PublishError("Destino Maton divergente da autorização concedida.", "failed", {
        code: "maton_destination_mismatch",
      });
    }
    // Versões antigas podem chegar à fila sem a validação atual do compositor.
    // Confira a seleção específica da página antes de consultar /me/accounts.
    const approved = effective.mediaItems[0];
    const resolved = media?.[0];
    if (
      (target.content_type ?? "feed") !== "feed" ||
      (effective.contentType ?? "feed") !== "feed" ||
      !Array.isArray(media) || media.length !== effective.mediaItems.length ||
      media.length > 1 ||
      (media.length === 1 &&
        (!approved ||
          !resolved || !urlDeMidiaParaEntrega(resolved.url) ||
          (approved.type !== "image" && approved.type !== "video") ||
          approved.type !== resolved.type ||
          (approved.asset_id && approved.asset_id !== resolved.assetId) ||
          (approved.url && approved.url.trim() !== resolved.url)))
    ) {
      throw new PublishError(
        "Confira o formato e a mídia aprovados para a Página do Facebook.",
        "failed",
        { code: "marketing_midia_invalida" },
      );
    }
  }

  if (d.platform === "instagram" || target.platform === "instagram") {
    throw new PublishError("Esta conexão não permite publicar no Instagram.", "failed", {
      code: "maton_destination_mismatch",
    });
  }
  const route = resolveMatonConnectionTarget(d, target, options);
  const baseMatonHeaders: Record<string, string> = {
    "Maton-Connection": route.connectionRef,
  };

  // 1. FACEBOOK PAGE (`facebook-page/v25.0`)
  if (d.platform === "facebook") {
    const { pageId, pageAccessToken } = await resolveFacebookPageAccessTokenInMemory(
      key,
      route.connectionRef,
      route.subTargetId,
    );

    const firstMedia = media[0];
    let endpoint = `https://api.maton.ai/facebook-page/${graphVersion()}/${encodeURIComponent(pageId)}/feed`;
    let payload: Record<string, unknown>;

    if (firstMedia?.type === "video") {
      endpoint = `https://api.maton.ai/facebook-page/${graphVersion()}/${encodeURIComponent(pageId)}/videos`;
      payload = {
        file_url: firstMedia.url,
        description: effective.content,
        access_token: pageAccessToken,
      };
    } else if (firstMedia?.type === "image") {
      endpoint = `https://api.maton.ai/facebook-page/${graphVersion()}/${encodeURIComponent(pageId)}/photos`;
      payload = {
        url: firstMedia.url,
        caption: effective.content,
        published: true,
        access_token: pageAccessToken,
      };
    } else {
      payload = {
        message: effective.content,
        ...(effective.linkUrl ? { link: effective.linkUrl } : {}),
        access_token: pageAccessToken,
      };
    }

    const { data, response } = await request(endpoint, key, payload, baseMatonHeaders);
    const resObj = obj(data);
    const remoteId = str(resObj.post_id) ?? str(resObj.id);
    const permalink = str(resObj.permalink_url);
    return {
      status: remoteId ? "published" : "unknown",
      remote_id: remoteId,
      permalink: permalinkDaEntrega(d, permalink),
      error: remoteId
        ? null
        : "A Página do Facebook aceitou a requisição sem devolver o identificador do post.",
      ...(remoteId ? {} : { error_code: "missing_remote_id" }),
      http_status: response.status,
    };
  }

  // 2. LINKEDIN PESSOAL E COMPANY PAGE (`linkedin` / `linkedin-community-management`)
  if (d.platform === "linkedin") {
    const accountType = options?.accountType ?? target.account_type ?? "";
    const isOrganization =
      accountType === "organization" ||
      (route.matonAppType === "linkedin-community-management" || route.matonAppType === "linkedin-org") ||
      Boolean(route.subTargetId?.startsWith("urn:li:organization:"));

    const liPrefix = isOrganization ? "linkedin-community-management" : "linkedin";
    const liHeaders: Record<string, string> = {
      ...baseMatonHeaders,
      "X-Restli-Protocol-Version": "2.0.0",
      "LinkedIn-Version": "202606",
    };

    let authorUrn: string | null = null;
    if (isOrganization) {
      if (route.subTargetId) {
        authorUrn = route.subTargetId.startsWith("urn:li:organization:")
          ? route.subTargetId
          : `urn:li:organization:${route.subTargetId}`;
      } else {
        const acls = await request(
          `https://api.maton.ai/${liPrefix}/rest/organizationAcls?q=roleAssignee&state=APPROVED`,
          key,
          undefined,
          liHeaders,
        );
        const elements = Array.isArray(obj(acls.data).elements)
          ? (obj(acls.data).elements as unknown[]).map(obj)
          : [];
        const orgTargets = elements
          .map((el) => str(el.organizationalTarget))
          .filter((u): u is string => Boolean(u));
        if (orgTargets.length === 1) {
          authorUrn = orgTargets[0]!;
        } else {
          throw new PublishError(
            "Informe explicitamente a Company Page do LinkedIn de destino para publicar.",
            "failed",
            { code: "marketing_destino_nao_autorizado" },
          );
        }
      }
    } else if (route.subTargetId) {
      authorUrn = route.subTargetId.startsWith("urn:li:person:")
        ? route.subTargetId
        : `urn:li:person:${route.subTargetId}`;
    } else {
      const me = await request(
        `https://api.maton.ai/${liPrefix}/rest/me`,
        key,
        undefined,
        liHeaders,
      );
      const personId = str(obj(me.data).id) ?? str(obj(me.data).sub);
      if (!personId) {
        throw new PublishError("Não foi possível identificar o autor da conexão LinkedIn.");
      }
      authorUrn = personId.startsWith("urn:li:person:") ? personId : `urn:li:person:${personId}`;
    }

    let postContentField: Record<string, unknown> | undefined;
    const firstMedia = media[0];

    if (firstMedia?.type === "image") {
      const initUpload = await request(
        `https://api.maton.ai/${liPrefix}/rest/images?action=initializeUpload`,
        key,
        { initializeUploadRequest: { owner: authorUrn } },
        liHeaders,
      );
      const initValue = obj(obj(initUpload.data).value);
      const uploadUrl = str(initValue.uploadUrl);
      const imageUrn = str(initValue.image);
      if (!uploadUrl || !imageUrn) {
        throw new PublishError(
          "O LinkedIn não disponibilizou o endereço de upload da imagem.",
          "failed",
          { code: "provider_rejected" },
        );
      }

      // Valida o endereço de upload contra SSRF antes de enviar os bytes
      await validateExternalMediaUrl(uploadUrl);
      const { bytes, contentType } = await fetchMediaBytesSafely(firstMedia.url);
      let putResp: Response;
      try {
        putResp = await fetch(uploadUrl, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": contentType,
          },
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(40_000),
          body: Buffer.from(bytes),
        });
      } catch {
        throw new PublishError(
          "Falha de rede durante o envio binário da imagem ao LinkedIn.",
          "retryable",
          { code: "media_upload_timeout" },
        );
      }
      if (!putResp.ok) {
        throw new PublishError(
          `O LinkedIn recusou o upload binário da imagem (HTTP ${putResp.status}).`,
          putResp.status >= 500 ? "retryable" : "failed",
          { code: "media_upload_rejected", httpStatus: putResp.status },
        );
      }

      postContentField = {
        media: {
          id: imageUrn,
          ...(firstMedia.altText || effective.altText
            ? { altText: firstMedia.altText || effective.altText }
            : {}),
        },
      };
    } else if (effective.linkUrl) {
      postContentField = {
        article: {
          source: effective.linkUrl,
          title: effective.title || effective.linkUrl,
        },
      };
    }

    const postBody: Record<string, unknown> = {
      author: authorUrn,
      commentary: escapeLinkedInLittleText(effective.content),
      visibility: "PUBLIC",
      distribution: {
        feedDistribution: "MAIN_FEED",
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
      ...(postContentField ? { content: postContentField } : {}),
    };

    const { data, response } = await request(
      `https://api.maton.ai/${liPrefix}/rest/posts`,
      key,
      postBody,
      liHeaders,
    );
    const id = response.headers.get("x-restli-id") ?? str(obj(data).id);
    const returnedPermalink = str(obj(data).permalink);
    return {
      status: id ? "published" : "unknown",
      remote_id: id,
      permalink:
        returnedPermalink && /^https:\/\//i.test(returnedPermalink) ? returnedPermalink : null,
      error: id
        ? null
        : "LinkedIn aceitou a solicitação sem devolver o ID. Confira antes de repetir.",
      ...(id ? {} : { error_code: "missing_remote_id" }),
      http_status: response.status,
    };
  }

  // 3. PERFIL DA EMPRESA NO GOOGLE (`google-business-profile/v4`)
  if (d.platform === "googlebusiness") {
    const locationFullPath = (route.subTargetId ?? "").replace(/^\/+/, "");
    if (!/^accounts\/[^/]+\/locations\/[^/]+$/i.test(locationFullPath)) {
      throw new PublishError(
        "Informe o caminho completo da ficha comercial no Google (accounts/{conta}/locations/{local}).",
        "failed",
        { code: "marketing_destino_nao_autorizado" },
      );
    }

    const firstMedia = media[0];
    const gbpBody: Record<string, unknown> = {
      languageCode: "pt-BR",
      summary: effective.content,
      topicType: "STANDARD",
      ...(effective.linkUrl
        ? {
            callToAction: {
              actionType: "LEARN_MORE",
              url: effective.linkUrl,
            },
          }
        : {}),
      ...(firstMedia?.type === "image"
        ? {
            media: [
              {
                mediaFormat: "PHOTO",
                sourceUrl: firstMedia.url,
              },
            ],
          }
        : {}),
    };

    const { data, response } = await request(
      `https://api.maton.ai/google-business-profile/v4/${locationFullPath}/localPosts`,
      key,
      gbpBody,
      baseMatonHeaders,
    );
    const resObj = obj(data);
    const remoteId = str(resObj.name);
    const searchUrl = str(resObj.searchUrl);
    return {
      status: remoteId ? "published" : "unknown",
      remote_id: remoteId,
      permalink: searchUrl && /^https:\/\//i.test(searchUrl) ? searchUrl : null,
      error: remoteId
        ? null
        : "O Perfil da Empresa no Google não devolveu o identificador da postagem.",
      ...(remoteId ? {} : { error_code: "missing_remote_id" }),
      http_status: response.status,
    };
  }

  // 4. TELEGRAM (`telegram/:token/...`)
  if (d.platform === "telegram") {
    const chatId = route.subTargetId;
    if (!chatId) {
      throw new PublishError(
        "Informe explicitamente o @canal ou chat_id de destino no Telegram.",
        "failed",
        { code: "marketing_destino_nao_autorizado" },
      );
    }
    const m = media[0];
    const method = m
      ? m.type === "video"
        ? "sendVideo"
        : m.type === "document"
          ? "sendDocument"
          : "sendPhoto"
      : "sendMessage";
    const mediaField =
      m?.type === "video" ? "video" : m?.type === "document" ? "document" : "photo";
    const body = {
      chat_id: chatId,
      ...(m
        ? { [mediaField]: m.url, ...(effective.content ? { caption: effective.content } : {}) }
        : { text: effective.content }),
    };

    const { data, response } = await request(
      `https://api.maton.ai/telegram/:token/${method}`,
      key,
      body,
      baseMatonHeaders,
    );
    const root = obj(data);
    const result = obj(root.result);
    const messageId = result.message_id;
    if (root.ok === false) {
      throw new PublishError(
        str(root.description)
          ? `O Telegram recusou o envio: ${str(root.description)}`
          : "O Telegram recusou o envio. Confira o bot e o chat de destino.",
        "failed",
        { code: "provider_rejected" },
      );
    }
    const id =
      typeof messageId === "number"
        ? String(messageId)
        : typeof messageId === "string"
          ? messageId
          : null;
    return {
      status: id ? "published" : "unknown",
      remote_id: id,
      permalink: null,
      error: id ? null : "Telegram não confirmou o ID da mensagem. Confira antes de repetir.",
      ...(id ? {} : { error_code: "missing_remote_id" }),
      http_status: response.status,
    };
  }

  throw new PublishError("Formato sem adaptador de publicação nesta versão.");
}

// A classificação depende da revisão aprovada. Uma lista de arquivos vazia
// não pode mudar o tipo do recibo nem liberar o transporte genérico de vídeo.
function envioDeFotosInstagram(
  d: Delivery,
  target: WorkflowTarget,
  effective: ReturnType<typeof resolveEffectiveTargetPayload>,
  media: PublishMediaInput[],
) {
  if (d.platform !== "instagram" && target.platform !== "instagram") return false;
  if (target.provider !== d.provider || target.platform !== d.platform ||
      target.connection_id !== d.connection_id || target.destination_id !== d.destination_id ||
      !d.destination_id.trim() || !d.id.trim()) {
    throw new PublishError("A conta do Instagram diverge da versão aprovada.", "failed", {
      code: "marketing_destino_nao_autorizado",
    });
  }
  if (!somenteVideosInstagram(effective)) return true;
  const motivo = impedimentoDaEntregaInstagram(effective, media);
  if (motivo) throw new PublishError(motivo, "failed", { code: "marketing_midia_invalida" });
  return false;
}

function pendingInstagramReceipt(d: Delivery, httpStatus: number): PublishResult {
  return {
    status: "awaiting_reconciliation",
    remote_id: d.remote_id,
    permalink: null,
    error: "Não foi possível confirmar a publicação nesta conta do Instagram. Confira antes de reenviar.",
    error_code: "instagram_unconfirmed",
    http_status: httpStatus,
  };
}

function permalinkDaEntrega(d: Pick<Delivery, "platform" | "permalink">, valor: unknown) {
  return linkDaPublicacao(d.platform, valor) ?? linkDaPublicacao(d.platform, d.permalink);
}

/** O ID nativo do Instagram não é o identificador do post usado no GET da Zernio. */
function normalizeInstagramImage(raw: unknown, d: Delivery, httpStatus: number): PublishResult {
  const root = obj(raw);
  const post = obj(root.post ?? root);
  const id = str(post._id);
  const platforms = Array.isArray(post.platforms) ? post.platforms.map(obj) : [];
  const target = platforms.length === 1 ? platforms[0] : undefined;
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id) || (d.remote_id && id !== d.remote_id) ||
      [root, post].some((v) => !identidadeDoCanal(v, d, false) ||
        (v.externalId != null && v.externalId !== d.id) ||
        (v.idempotencyKey != null && v.idempotencyKey !== (d.logical_dispatch_key?.trim() || d.id)) ||
        v.isDraft === true || v.status === "draft") ||
      !target || target.isDraft === true || !identidadeDoCanal(target, d, true) || extractTargetAccountId(target) !== d.destination_id) {
    return pendingInstagramReceipt(d, httpStatus);
  }
  // Nunca persistir URLs temporárias ou o texto livre de um erro devolvido pelo canal.
  const normalized = normalizeZernio({
    post: { _id: id, platforms: [{ accountId: d.destination_id, status: target.status }] },
  }, d.destination_id, null, httpStatus);
  return {
    ...normalized,
    permalink: normalized.status === "published" ? permalinkDaEntrega(d, target.platformPostUrl) : null,
  };
}

async function dispatchInstagramImages(
  key: string,
  d: Delivery,
  effective: ReturnType<typeof resolveEffectiveTargetPayload>,
  media: PublishMediaInput[],
): Promise<PublishResult> {
  const formatted = formatarImagensInstagram(effective, media);
  if (typeof formatted === "string") {
    throw new PublishError(formatted, "failed", { code: "marketing_midia_invalida" });
  }
  const { content, mediaItems, platformSpecificData } = formatted;
  const { data, response } = await request(
    `${zernioBaseUrl()}/v1/posts`,
    key,
    {
      content,
      mediaItems,
      externalId: d.id,
      publishNow: true,
      platforms: [{ platform: d.platform, accountId: d.destination_id, platformSpecificData }],
    },
    { "Idempotency-Key": d.logical_dispatch_key?.trim() || d.id },
    { instagramImage: true },
  );
  return normalizeInstagramImage(data, d, response.status);
}

function paginaInconclusiva(d: Delivery, httpStatus: number, protocolo?: string): PublishResult {
  return {
    status: "awaiting_reconciliation",
    remote_id: d.remote_id ?? protocolo ?? null,
    permalink: null,
    error: "Entrega inconclusiva. Confira a Página do Facebook antes de repetir.",
    error_code: "facebook_unconfirmed",
    http_status: httpStatus,
  };
}

function contasDoRecibo(item: Obj) {
  return [
    typeof item.accountId === "object" ? obj(item.accountId)._id : item.accountId,
    item.account_id, obj(item.account)._id, obj(item.account).accountId,
  ].filter((id) => id != null);
}

function identidadeDoCanal(item: Obj, d: Delivery, obrigatoria: boolean) {
  const contas = contasDoRecibo(item);
  const redes = [item.platform, obj(item.accountId).platform, obj(item.account).platform]
    .filter((v) => v != null);
  return (!obrigatoria || (contas.length > 0 && redes.length > 0)) &&
    contas.every((id) => id === d.destination_id) &&
    redes.every((r) => typeof r === "string" && normalizeMarketingNetwork(r) === d.platform);
}

// Um vídeo antigo pode ter sido enviado para várias contas. O resultado geral
// ou um recibo contraditório não comprova a entrega nesta conta do Instagram.
function reciboDoDestino(raw: unknown, d: Delivery, httpStatus: number): PublishResult {
  if (d.platform !== "instagram") {
    return normalizeZernio(raw, d.destination_id, d.remote_id, httpStatus, d);
  }
  const root = obj(raw);
  const post = obj(root.post ?? root);
  const canais = post.platforms === undefined ? root.results : post.platforms;
  const protocolo = str(post._id) ?? str(post.id) ?? str(root.postId) ?? d.remote_id;
  const chave = d.logical_dispatch_key?.trim() || d.id;
  if (!protocolo || !/^[a-zA-Z0-9_-]+$/.test(protocolo) ||
      [post._id, post.id, root.postId, d.remote_id].some((v) => v != null && v !== protocolo) ||
      [root, post].some((v) => !identidadeDoCanal(v, d, false) ||
        (v.externalId != null && v.externalId !== d.id) ||
        (v.idempotencyKey != null && v.idempotencyKey !== chave) ||
        v.isDraft === true || v.status === "draft")) {
    return pendingInstagramReceipt(d, httpStatus);
  }
  // O protocolo do POST permite consulta posterior, mesmo sem o resultado por conta.
  if (canais == null || (Array.isArray(canais) && canais.length === 0)) {
    return pendingInstagramReceipt({ ...d, remote_id: protocolo }, httpStatus);
  }
  const alvos = Array.isArray(canais)
    ? canais.map(obj).filter((alvo) => contasDoRecibo(alvo).includes(d.destination_id))
    : [];
  const alvo = alvos[0];
  if (alvos.length !== 1 || !alvo || !identidadeDoCanal(alvo, d, true) ||
      extractTargetAccountId(alvo) !== d.destination_id || alvo.isDraft === true ||
      (alvo.idempotencyKey != null && alvo.idempotencyKey !== chave)) {
    return pendingInstagramReceipt(d, httpStatus);
  }
  if (httpStatus === 202) return pendingInstagramReceipt({ ...d, remote_id: protocolo }, httpStatus);
  // Nunca persistir o texto livre do provedor ou usar o ID nativo como protocolo.
  const resultado = normalizeZernio({
    post: { _id: protocolo, platforms: [{ accountId: d.destination_id, status: alvo.status }] },
  }, d.destination_id, null, httpStatus);
  return {
    ...resultado,
    permalink: resultado.status === "published"
      ? permalinkDaEntrega(d, alvo.platformPostUrl ?? alvo.permalink) : null,
  };
}

// O ID nativo e o link global não são comprovantes do post Zernio desta Página.
// Posts antigos podem reunir mais de uma conta. Somente o alvo exato fornece o estado e o link.
function reciboDaPagina(raw: unknown, d: Delivery, httpStatus: number): PublishResult {
  const root = obj(raw);
  const post = root.post === undefined ? root : obj(root.post);
  const id = str(post._id) ?? str(post.id) ?? str(root.postId);
  const chave = d.logical_dispatch_key?.trim() || d.id;
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id) ||
      [post._id, post.id, root.postId, d.remote_id].some((v) => v != null && v !== id) ||
      [post, root].some((v) => !identidadeDoCanal(v, d, false) ||
        (v.externalId != null && v.externalId !== d.id) ||
        (v.idempotencyKey != null && v.idempotencyKey !== chave))) {
    return paginaInconclusiva(d, httpStatus);
  }

  const canais = post.platforms === undefined ? root.results : post.platforms;
  if (httpStatus === 202 && (canais == null || (Array.isArray(canais) && !canais.length))) {
    const protocolo = root.postId === id || obj(root.post)._id === id ? id : undefined;
    return paginaInconclusiva(d, httpStatus, protocolo);
  }
  if (!Array.isArray(canais) ||
      ((post.externalId != null || root.externalId != null) && canais.length !== 1)) {
    return paginaInconclusiva(d, httpStatus);
  }
  const alvos = canais.map(obj).filter((p) => contasDoRecibo(p).includes(d.destination_id));
  const alvo = alvos[0];
  if (alvos.length !== 1 || !alvo || !identidadeDoCanal(alvo, d, true) ||
      obj(obj(alvo.platformSpecificData).facebookSettings).draft === true ||
      obj(post.facebookSettings).draft === true || post.isDraft === true || post.status === "draft") {
    return paginaInconclusiva(d, httpStatus);
  }
  if (httpStatus === 202) return paginaInconclusiva(d, httpStatus, id);
  const resultado = normalizeZernio({
    post: { _id: id, platforms: [{ accountId: d.destination_id, status: alvo.status }] },
  }, d.destination_id, null, httpStatus);
  return {
    ...resultado,
    permalink: resultado.status === "published"
      ? permalinkDaEntrega(d, alvo.platformPostUrl ?? alvo.permalink) : null,
  };
}

function listaCompletaDaPagina(root: Obj, quantidade: number) {
  if (root.pagination != null && (typeof root.pagination !== "object" || Array.isArray(root.pagination))) {
    return false;
  }
  return [root, obj(root.pagination)].every((p) =>
    !p.nextCursor && !p.hasMore && !p.hasNextPage &&
    (p.page == null || p.page === 1) &&
    (p.total == null || p.total === quantidade) &&
    [p.pages, p.totalPages].every((n) => n == null || n === 1 || (!quantidade && n === 0)));
}

async function localizarPostDaPagina(key: string, d: Delivery): Promise<PublishResult> {
  const consulta = (parametros: Record<string, string>) => {
    const query = new URLSearchParams({ accountId: d.destination_id, ...parametros });
    return request(zernioBaseUrl() + "/v1/posts?" + query.toString(), key, undefined, {}, { facebookPage: true });
  };
  // externalId é exato, mas não é único. Um erro, paginação ou conflito encerra a consulta.
  const { data, response } = await consulta({ externalId: d.id, limit: "2" });
  const root = obj(data);
  const posts = root.posts;
  if (response.status !== 200 || root.error != null || !Array.isArray(posts) || posts.length > 1 ||
      !listaCompletaDaPagina(root, posts.length)) return paginaInconclusiva(d, response.status);
  if (posts.length === 1) {
    if (obj(posts[0]).externalId !== d.id) return paginaInconclusiva(d, response.status);
    return reciboDaPagina({ post: posts[0] }, d, response.status);
  }

  // Antes de incluir externalId, só a chave lógica podia identificar a tentativa sem protocolo.
  // A compatibilidade é apenas de leitura. Nunca buscar por horário, legenda ou URL.
  const anterior = await consulta({ limit: "10" });
  const lista = obj(anterior.data);
  const antigos = lista.posts === undefined ? lista.data : lista.posts;
  if (anterior.response.status !== 200 || lista.error != null || !Array.isArray(antigos) ||
      !listaCompletaDaPagina(lista, antigos.length) ||
      (antigos.length >= 10 && obj(lista.pagination).total !== antigos.length)) {
    return paginaInconclusiva(d, anterior.response.status);
  }
  const chave = d.logical_dispatch_key?.trim() || d.id;
  const achados = antigos.map(obj).filter((p) => p.idempotencyKey === chave);
  if (achados.length !== 1 || achados[0]?.externalId != null) {
    return paginaInconclusiva(d, anterior.response.status);
  }
  return reciboDaPagina({ post: achados[0] }, d, anterior.response.status);
}

/**
 * Consulta o provedor para confirmar ou reconciliar uma entrega antes de qualquer reenvio.
 */
export async function pollDelivery(
  key: string,
  d: Delivery,
  draft?: MarketingDraft,
  options?: DispatchDestinationOptions,
): Promise<PollReconciliationResult> {
  if (d.provider === "zernio") {
    const target = draft?.targets.find(
      (t) => t.connection_id === d.connection_id && t.destination_id === d.destination_id,
    );
    const photo = !!(draft && target && d.platform === "instagram" &&
      !somenteVideosInstagram(resolveEffectiveTargetPayload(draft, target)));
    const facebookPage = d.platform === "facebook";
    if (d.platform === "instagram" && (!d.id.trim() || !d.destination_id.trim() ||
        (draft && (!target || target.provider !== d.provider || target.platform !== d.platform)))) {
      return pendingInstagramReceipt(d, 0);
    }
    if (facebookPage && (!d.id.trim() || !d.destination_id.trim() ||
        (draft && (!target || target.provider !== d.provider || target.platform !== d.platform)))) {
      return paginaInconclusiva(d, 0);
    }
    if (d.remote_id) {
      const { data, response } = await request(
        `${zernioBaseUrl()}/v1/posts/${encodeURIComponent(d.remote_id)}`,
        key,
        undefined,
        {},
        { instagramImage: photo, instagramVideo: d.platform === "instagram" && !photo, facebookPage },
      );
      if (facebookPage) return reciboDaPagina(data, d, response.status);
      if (photo) return normalizeInstagramImage(data, d, response.status);
      return reciboDoDestino(data, d, response.status);
    }

    if (facebookPage) return localizarPostDaPagina(key, d);
    if (photo) {
      // externalId é pesquisável, mas não único. Um segundo resultado já torna a consulta ambígua.
      const query = new URLSearchParams({ accountId: d.destination_id, externalId: d.id, limit: "2" });
      const { data, response } = await request(
        `${zernioBaseUrl()}/v1/posts?${query}`, key, undefined, {}, { instagramImage: true },
      );
      const root = obj(data);
      const page = obj(root.pagination);
      const posts = Array.isArray(root.posts) ? root.posts.map(obj) : [];
      if (posts.length !== 1 || posts[0]?.externalId !== d.id || page.nextCursor ||
          page.hasMore || (page.total != null && page.total !== 1) ||
          (page.pages != null && page.pages !== 1) || (page.page != null && page.page !== 1)) {
        return pendingInstagramReceipt(d, response.status);
      }
      return normalizeInstagramImage({ post: posts[0] }, d, response.status);
    }

    // Reconciliação sem remote_id (ex.: timeout ambíguo na submissão inicial):
    // consulta as postagens recentes da conta no provedor antes de decidir qualquer ação!
    const { data, response } = await request(
      `${zernioBaseUrl()}/v1/posts?accountId=${encodeURIComponent(d.destination_id)}&limit=10`,
      key, undefined, {}, { instagramVideo: d.platform === "instagram" },
    );
    const root = obj(data);
    const posts = Array.isArray(root.posts)
      ? root.posts.map(obj)
      : Array.isArray(root.data)
        ? root.data.map(obj)
        : [];

    // A lista é parcial. Nem a ausência nela nem outra postagem de texto
    // igual comprovam o resultado desta operação.
    const matches = posts.filter((candidate) => {
      if (str(candidate.idempotencyKey) !== (d.logical_dispatch_key?.trim() || d.id)) return false;
      const platforms = Array.isArray(candidate.platforms) ? candidate.platforms.map(obj) : [];
      return platforms.some((p) => extractTargetAccountId(p) === d.destination_id);
    });
    const match = matches.length === 1 ? matches[0] : undefined;

    if (match) {
      return reciboDoDestino({ post: match }, d, response.status);
    }

    return {
      status: "awaiting_reconciliation",
      remote_id: null,
      permalink: null,
      error: "Sem identificação inequívoca desta tentativa na lista recente. Confira a conta antes de prosseguir.",
      error_code: "not_found_on_reconcile",
      http_status: response.status,
    };
  }

  if (d.provider === "maton") {
    const target: WorkflowTarget =
      draft?.targets.find(
        (t) => t.connection_id === d.connection_id && t.destination_id === d.destination_id,
      ) ?? {
        connection_id: d.connection_id,
        destination_id: d.destination_id,
        platform: d.platform,
        provider: "maton",
      };
    const route = resolveMatonConnectionTarget(d, target, options);

    if (d.remote_id && d.platform === "facebook") {
      const { pageAccessToken } = await resolveFacebookPageAccessTokenInMemory(
        key,
        route.connectionRef,
        route.subTargetId,
      );
      const { data, response } = await request(
        `https://api.maton.ai/facebook-page/${graphVersion()}/${encodeURIComponent(d.remote_id)}?fields=id,permalink_url&access_token=${encodeURIComponent(pageAccessToken)}`,
        key,
        undefined,
        { "Maton-Connection": route.connectionRef },
      );
      const resObj = obj(data);
      const foundId = str(resObj.id) ?? d.remote_id;
      const permalink = str(resObj.permalink_url);
      return {
        status: "published",
        remote_id: foundId,
        permalink: permalinkDaEntrega(d, permalink),
        error: null,
        http_status: response.status,
      };
    }

    if (d.remote_id && d.platform === "googlebusiness") {
      const cleanPath = d.remote_id.replace(/^\/+/, "");
      const { data, response } = await request(
        `https://api.maton.ai/google-business-profile/v4/${cleanPath}`,
        key,
        undefined,
        { "Maton-Connection": route.connectionRef },
      );
      const resObj = obj(data);
      const searchUrl = str(resObj.searchUrl);
      return {
        status: "published",
        remote_id: str(resObj.name) ?? d.remote_id,
        permalink: searchUrl && /^https:\/\//i.test(searchUrl) ? searchUrl : d.permalink,
        error: null,
        http_status: response.status,
      };
    }

    return {
      status: d.remote_id ? "published" : "unknown",
      remote_id: d.remote_id,
      permalink: d.permalink,
      error: d.remote_id
        ? null
        : "Este conector não oferece listagem retroativa sem ID remoto; confira a conta antes de reenviar.",
      ...(d.remote_id ? {} : { error_code: "manual_reconciliation_required" }),
    };
  }

  throw new PublishError("Provedor desconhecido na reconciliação.");
}

/**
 * Dispara uma entrega na fila unificada: sempre publicação imediata no provedor (`publishNow: true`),
 * deixando todo o agendamento concentrado exclusivamente na nossa fila.
 */
function conferirMidiaDaPagina(
  d: Delivery,
  target: WorkflowTarget,
  effective: ReturnType<typeof resolveEffectiveTargetPayload>,
  media: PublishMediaInput[],
) {
  if (d.platform !== "facebook" && target.platform !== "facebook") return;
  if (d.platform !== target.platform || target.provider !== d.provider ||
    !d.id.trim() || !d.destination_id.trim() ||
    d.connection_id !== target.connection_id || d.destination_id !== target.destination_id) {
    throw new PublishError("A Página do Facebook não corresponde ao destino aprovado.", "failed", {
      code: "marketing_destino_nao_autorizado",
    });
  }
  const motivo = impedimentoDaPagina(target, effective);
  if (motivo) {
    throw new PublishError(motivo, "failed", { code: "marketing_midia_invalida" });
  }
  // Uma versão aprovada com quatro fotos nunca pode virar uma entrega com três.
  // Para armazenamento privado, o resolvedor confere o caminho antes de assinar a URL.
  const esperadas = effective.mediaItems;
  if (!Array.isArray(media) || media.length !== esperadas.length || esperadas.some((ref, indice) => {
    const item = media[indice];
    return !item || !urlDeMidiaParaEntrega(item.url) || ref.type !== item.type ||
      (item.coverUrl != null && !urlDeMidiaParaEntrega(item.coverUrl)) ||
      Boolean(ref.asset_id && ref.asset_id !== item.assetId) ||
      Boolean(ref.url && ref.url.trim() !== item.url);
  })) {
    throw new PublishError(
      "As mídias da Página do Facebook não correspondem à versão aprovada. Revise os anexos.",
      "failed",
      { code: "marketing_midia_invalida" },
    );
  }
}

export async function dispatchDelivery(
  key: string,
  d: Delivery,
  draft: MarketingDraft,
  media: PublishMediaInput[],
  options?: DispatchDestinationOptions,
): Promise<PublishResult> {
  const target = draft.targets.find(
    (t) => t.connection_id === d.connection_id && t.destination_id === d.destination_id,
  );
  if (!target) {
    throw new PublishError("Destino ausente na versão aprovada.", "failed", {
      code: "marketing_destino_nao_autorizado",
    });
  }

  const effective = resolveEffectiveTargetPayload(draft, target);

  if (d.provider === "zernio") {
    if (envioDeFotosInstagram(d, target, effective, media)) {
      return dispatchInstagramImages(key, d, effective, media);
    }
    conferirMidiaDaPagina(d, target, effective, media);
    const specificData = buildZernioPlatformSpecificData(d.platform, effective);
    const body = {
      ...(d.platform === "facebook" ? { externalId: d.id } : {}),
      content: effective.content,
      mediaItems: media.map((m) => ({
        type: m.type,
        url: m.url,
        ...((d.platform !== "facebook" || effective.contentType !== "story") && (m.altText || effective.altText)
          ? { altText: m.altText || effective.altText } : {}),
        ...(m.coverUrl ? { coverUrl: m.coverUrl } : {}),
      })),
      // Agendador único = nossa fila! Jamais delega segundo agendamento paralelo ao provedor.
      publishNow: true,
      platforms: [
        {
          platform: d.platform,
          accountId: d.destination_id,
          platformSpecificData: specificData,
        },
      ],
    };

    const idempotencyKey = d.logical_dispatch_key?.trim() || d.id;
    const { data, response } = await request(
      `${zernioBaseUrl()}/v1/posts`,
      key,
      body,
      { "Idempotency-Key": idempotencyKey },
      { facebookPage: d.platform === "facebook", instagramVideo: d.platform === "instagram" },
    );
    if (d.platform === "facebook") return reciboDaPagina(data, d, response.status);
    const normalized = reciboDoDestino(data, d, response.status);
    if (normalized.status === "unknown") {
      return {
        ...normalized,
        status: "awaiting_reconciliation",
        error:
          "O provedor respondeu HTTP 200/201 sem identificador remoto da postagem. Entrega marcada para reconciliação auditável antes de qualquer reenvio.",
        error_code: "missing_remote_id",
      };
    }
    return normalized;
  }

  const matonRes = await dispatchMaton(key, d, target, effective, media, options);
  if (matonRes.status === "unknown") {
    return {
      ...matonRes,
      status: "awaiting_reconciliation",
      error_code: matonRes.error_code ?? "missing_remote_id",
    };
  }
  return matonRes;
}

/**
 * Ponto de entrada compatível com chamadas diretas legadas (`publishDestination`),
 * preservando semântica de retorno e idempotência por entrega.
 */
export async function publishDestination(
  key: string,
  d: Delivery,
  draft: MarketingDraft,
  media: PublishMediaInput[],
  poll = false,
  options?: DispatchDestinationOptions,
): Promise<PublishResult> {
  const target = draft.targets.find(
    (t) => t.connection_id === d.connection_id && t.destination_id === d.destination_id,
  );
  if (!target) throw new PublishError("Destino ausente na versão aprovada.");

  if (poll) {
    const polled = await pollDelivery(key, d, draft, options);
    return {
      status: polled.status === "awaiting_reconciliation" ? "unknown" : polled.status,
      remote_id: polled.remote_id,
      permalink: polled.permalink,
      error: polled.error,
      ...(polled.error_code ? { error_code: polled.error_code } : {}),
      ...(polled.http_status ? { http_status: polled.http_status } : {}),
    };
  }

  const effective = resolveEffectiveTargetPayload(draft, target);
  if (d.provider === "zernio") {
    if (envioDeFotosInstagram(d, target, effective, media)) {
      return dispatchInstagramImages(key, d, effective, media);
    }
    conferirMidiaDaPagina(d, target, effective, media);
    const specificData = buildZernioPlatformSpecificData(d.platform, effective);
    const body = {
      ...(d.platform === "facebook" ? { externalId: d.id } : {}),
      content: effective.content,
      mediaItems: media.map((m) => ({
        type: m.type,
        url: m.url,
        ...((d.platform !== "facebook" || effective.contentType !== "story") && (m.altText || effective.altText)
          ? { altText: m.altText || effective.altText } : {}),
        ...(m.coverUrl ? { coverUrl: m.coverUrl } : {}),
      })),
      publishNow: true,
      platforms: [
        {
          platform: d.platform,
          accountId: d.destination_id,
          platformSpecificData: specificData,
        },
      ],
    };
    const idempotencyKey = d.logical_dispatch_key?.trim() || d.id;
    const { data, response } = await request(
      `${zernioBaseUrl()}/v1/posts`,
      key,
      body,
      { "Idempotency-Key": idempotencyKey },
      { facebookPage: d.platform === "facebook", instagramVideo: d.platform === "instagram" },
    );
    if (d.platform === "facebook") return reciboDaPagina(data, d, response.status);
    return reciboDoDestino(data, d, response.status);
  }

  return dispatchMaton(key, d, target, effective, media, options);
}

export async function fetchMatonMetrics(
  key: string,
  d: Delivery,
  options?: DispatchDestinationOptions,
): Promise<Record<string, number | null>> {
  if (!d.remote_id) {
    throw new Error("Métricas exigem identificador remoto confirmado da publicação.");
  }

  const route = resolveMatonConnectionTarget(
    d,
    { native_target: options?.nativeTargetOverride ?? undefined },
    options,
  );

  if (d.platform === "facebook") {
    const { pageAccessToken } = await resolveFacebookPageAccessTokenInMemory(
      key,
      route.connectionRef,
      route.subTargetId,
    );
    const { data } = await request(
      `https://api.maton.ai/facebook-page/${graphVersion()}/${encodeURIComponent(d.remote_id)}?fields=shares,comments.summary(true),likes.summary(true)&access_token=${encodeURIComponent(pageAccessToken)}`,
      key,
      undefined,
      { "Maton-Connection": route.connectionRef },
    );
    const root = obj(data);
    const likes = numOrNull(obj(obj(root.likes).summary).total_count);
    const comments = numOrNull(obj(obj(root.comments).summary).total_count);
    const shares = numOrNull(obj(root.shares).count);

    return {
      views: null,
      impressions: null,
      reach: null,
      likes,
      comments,
      shares,
      clicks: null,
      saves: null,
      engagementRate: null,
    };
  }

  throw new PublishError(
    `Este conector ainda não implementa métricas por postagem para ${d.platform}.`,
    "failed",
    { code: "metrics_unsupported" },
  );
}

export async function fetchDeliveryMetrics(
  key: string,
  d: Delivery,
  options?: DispatchDestinationOptions,
): Promise<Record<string, number | null>> {
  if (!d.remote_id) {
    throw new Error("Métricas disponíveis apenas para publicações confirmadas com ID remoto.");
  }

  if (d.provider === "maton") {
    return fetchMatonMetrics(key, d, options);
  }

  if (d.provider !== "zernio") {
    throw new Error("Provedor sem suporte a métricas de publicação.");
  }

  const { data } = await request(
    `${zernioBaseUrl()}/v1/analytics?postId=${encodeURIComponent(d.remote_id)}&accountId=${encodeURIComponent(d.destination_id)}`,
    key,
    undefined,
    {},
    { instagramAnalytics: d.platform === "instagram" },
  );
  const root = obj(data);
  if (root.syncStatus && root.syncStatus !== "synced") {
    throw new Error("As métricas ainda não estão sincronizadas no provedor.");
  }
  let a = obj(root.analytics);
  // O agregado pode somar outras contas. Para foto, usar só a linha confirmada do destino.
  if (d.platform === "instagram" && root.mediaType === "image") {
    const entries = Array.isArray(root.platformAnalytics) ? root.platformAnalytics.map(obj) : [];
    const matches = entries.filter(
      (entry) => entry.platform === d.platform && extractTargetAccountId(entry) === d.destination_id,
    );
    const entry = matches.length === 1 ? matches[0] : undefined;
    if ((str(root.latePostId) ?? str(root.postId)) !== d.remote_id || !entry ||
        entry.status !== "published" || entry.syncStatus !== "synced") {
      throw new PublishError("Não foi possível confirmar as métricas da foto nesta conta.", "failed", {
        code: "metrics_invalid_response",
      });
    }
    a = obj(entry.analytics);
  }
  const metrics: Record<string, number | null> = {};
  for (const k of [
    "views",
    "impressions",
    "reach",
    "likes",
    "comments",
    "shares",
    "clicks",
    "saves",
    "engagementRate",
  ]) {
    metrics[k] = numOrNull(a[k]);
  }
  if (!Object.values(metrics).some((v) => v !== null)) {
    throw new Error("O provedor ainda não disponibilizou métricas para esta publicação.");
  }
  return metrics;
}

export async function recordSocialProviderOperationCost(
  db: SupabaseClient,
  params: {
    organizationId: string;
    provider: string;
    operation: string;
    postId?: string | null;
    deliveryId?: string | null;
    units?: number;
    estimatedCostCents?: number;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await db.from("marketing_operation_costs" as never).insert({
      organization_id: params.organizationId,
      cost_category: "social_provider",
      provider: params.provider,
      operation: params.operation,
      units: params.units ?? 1,
      unit_label: "request",
      estimated_cost_cents: params.estimatedCostCents ?? 0,
      currency: "BRL",
      post_id: params.postId ?? null,
      delivery_id: params.deliveryId ?? null,
      metadata: params.metadata ?? {},
    } as never);
  } catch {
    // Registro de custo operacional nunca interrompe uma entrega já efetuada
  }
}

export async function markDestinationPublishVerified(
  db: SupabaseClient,
  params: {
    connectionId: string;
    remoteDestinationId: string;
    verifiedAtIso?: string;
  },
): Promise<void> {
  const nowIso = params.verifiedAtIso ?? new Date().toISOString();
  try {
    await db
      .from("marketing_remote_destinations" as never)
      .update({
        publish_verified_at: nowIso,
        health_status: "healthy",
        updated_at: nowIso,
      } as never)
      .eq("connection_id", params.connectionId)
      .eq("remote_destination_id", params.remoteDestinationId);

    await db
      .from("marketing_provider_connections" as never)
      .update({
        connection_state: "publish_verified",
        last_error: null,
        updated_at: nowIso,
      } as never)
      .eq("id", params.connectionId);
  } catch {
    // Compatível com instalações onde a conexão veio do registro legado
  }
}

export async function markConnectionAuthInvalid(
  db: SupabaseClient,
  params: {
    connectionId: string;
    remoteDestinationId?: string;
    reason: string;
  },
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    await db
      .from("marketing_provider_connections" as never)
      .update({
        connection_state: "invalid",
        last_error: params.reason.slice(0, 500),
        updated_at: nowIso,
      } as never)
      .eq("id", params.connectionId);

    if (params.remoteDestinationId) {
      await db
        .from("marketing_remote_destinations" as never)
        .update({
          health_status: "error",
          updated_at: nowIso,
        } as never)
        .eq("connection_id", params.connectionId)
        .eq("remote_destination_id", params.remoteDestinationId);
    }
  } catch {
    // Best-effort na marcação de saúde da conexão
  }
}
