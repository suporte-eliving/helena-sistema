import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { SOCIAL_NETWORKS, type SocialNetwork, type SocialPlatform } from "./catalog";
import { listSocialAccounts, SocialError, socialRequest } from "./client";
import { configureSocialIntegration, readSocialIntegration } from "./store";
import { garantirPerfil } from "../zernio/conexao-pela-instalacao";
import { chaveDaInstalacao } from "../zernio/credentials";

export interface ContaPublicacaoCrm {
  accountId: string;
  platform: SocialPlatform;
  username: string;
  displayName: string;
  canPost: boolean;
  provider: "crm_social";
}

export interface EstadoContasPublicacaoCrm {
  configured: boolean;
  profileId: string | null;
  networks: readonly SocialNetwork[];
  accounts: ContaPublicacaoCrm[];
}

export interface OpcoesTikTokPublicacaoSocialCrm {
  privacyLevel?: string;
  allowComment?: boolean;
  allowDuet?: boolean;
  allowStitch?: boolean;
  videoMadeWithAi?: boolean;
}

export interface AlvoPublicacaoSocialCrm {
  platform: string;
  accountId: string;
  contentType?: string;
  shareToFeed?: boolean;
  youtubeTitle?: string;
  instagramContentType?: string;
  coverTimestampMs?: number;
  coverImageUrl?: string;
  tiktok?: OpcoesTikTokPublicacaoSocialCrm;
}

export interface ItemMidiaPublicacaoSocialCrm {
  type: "video" | "image";
  url: string;
}

export interface InputPublicacaoSocialCrm {
  content: string;
  captionsByPlatform?: Record<string, string>;
  mediaItems: ItemMidiaPublicacaoSocialCrm[];
  targets: AlvoPublicacaoSocialCrm[];
  scheduledFor?: string | null;
  timezone?: string;
}

export interface ResultadoAlvoPublicacaoSocialCrm {
  platform: string;
  accountId: string;
  contentType?: string;
  status: string;
  postId: string | null;
  permalink: string | null;
  error: string | null;
}

export interface ResultadoPublicacaoSocialCrm {
  ok: boolean;
  postId: string | null;
  submittedAt: string;
  results: ResultadoAlvoPublicacaoSocialCrm[];
}

export interface StatusPostSocialCrm {
  postId: string;
  status: string;
  scheduledFor: string | null;
  publishedAt: string | null;
  results: ResultadoAlvoPublicacaoSocialCrm[];
}

const perfisInstalacaoSchema = z.object({
  profiles: z.array(z.object({ _id: z.string(), name: z.string() })),
});

function enderecoSeguroParaAutorizacao(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (u.username || u.password) return false;
    return (
      u.protocol === "https:" ||
      (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"))
    );
  } catch {
    return false;
  }
}

function plataformaConhecida(platform: string): platform is SocialPlatform {
  return SOCIAL_NETWORKS.some((rede) => rede.id === platform);
}

interface MarketingProviderConnectionRow {
  id: string;
  credential_encrypted: string | null;
  scope_mode: string | null;
  allowed_organization_ids: string[] | null;
}

interface MarketingRemoteDestinationRow {
  remote_connection_ref: string | null;
  metadata: Record<string, unknown> | null;
}

async function resolverCredencialZernioDoMarketing(
  db: SupabaseClient,
  orgId: string,
): Promise<{ key: string; profileId: string | null } | null> {
  const { data: conexoes, error } = await db
    .from("marketing_provider_connections")
    .select("id, credential_encrypted, scope_mode, allowed_organization_ids")
    .eq("provider", "zernio")
    .eq("enabled", true)
    .order("updated_at", { ascending: false });

  if (error || !Array.isArray(conexoes) || conexoes.length === 0) {
    return null;
  }

  const elegivel = (conexoes as MarketingProviderConnectionRow[]).find((row) => {
    if (!row.credential_encrypted) return false;
    if (row.scope_mode === "all") return true;
    return Array.isArray(row.allowed_organization_ids) && row.allowed_organization_ids.includes(orgId);
  });

  if (!elegivel?.credential_encrypted) return null;

  const key = await decryptWebhookSecret(db, elegivel.credential_encrypted);
  if (!key?.trim()) return null;

  const { data: destinos } = await db
    .from("marketing_remote_destinations")
    .select("remote_connection_ref, metadata")
    .eq("connection_id", elegivel.id)
    .eq("provider", "zernio")
    .eq("remote_status", "ACTIVE")
    .limit(5);

  let profileId: string | null = null;
  for (const destino of (destinos ?? []) as MarketingRemoteDestinationRow[]) {
    const metaProfile =
      destino.metadata && typeof destino.metadata.profileId === "string"
        ? destino.metadata.profileId.trim()
        : "";
    const refProfile = destino.remote_connection_ref?.trim() ?? "";
    const candidato = metaProfile || refProfile;
    if (candidato) {
      profileId = candidato;
      break;
    }
  }

  if (!profileId) {
    try {
      const parsed = perfisInstalacaoSchema.safeParse(await socialRequest(key, "profiles"));
      if (parsed.success && parsed.data.profiles.length > 0) {
        const daOrg = parsed.data.profiles.find((p) => p.name.endsWith(` · ${orgId}`));
        profileId = daOrg?._id ?? parsed.data.profiles[0]?._id ?? null;
      }
    } catch {
      // Mantém a chave disponível mesmo se a listagem preliminar de perfis falhar.
    }
  }

  return { key: key.trim(), profileId };
}

async function resolverCredencialPublicacaoDaOrg(
  db: SupabaseClient,
  orgId: string,
): Promise<{ key: string; profileId: string | null } | null> {
  const integracao = await readSocialIntegration(db, orgId);
  if (integracao) {
    return { key: integracao.key, profileId: integracao.profileId };
  }

  const chaveInstalacao = await chaveDaInstalacao();
  if (chaveInstalacao) {
    try {
      const parsed = perfisInstalacaoSchema.safeParse(
        await socialRequest(chaveInstalacao, "profiles"),
      );
      if (parsed.success) {
        const perfilExistente = parsed.data.profiles.find((p) => p.name.endsWith(` · ${orgId}`));
        if (perfilExistente) {
          return { key: chaveInstalacao, profileId: perfilExistente._id };
        }
      }
    } catch {
      // Se a listagem preliminar de perfis falhar, mantém a chave da instalação disponível para provisionamento sob demanda.
    }

    return { key: chaveInstalacao, profileId: null };
  }

  return resolverCredencialZernioDoMarketing(db, orgId);
}

export async function listarContasPublicacaoCrm(
  db: SupabaseClient,
  orgId: string,
): Promise<EstadoContasPublicacaoCrm> {
  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial) {
    return {
      configured: false,
      profileId: null,
      networks: SOCIAL_NETWORKS,
      accounts: [],
    };
  }

  if (!credencial.profileId) {
    return {
      configured: true,
      profileId: null,
      networks: SOCIAL_NETWORKS,
      accounts: [],
    };
  }

  const brutas = await listSocialAccounts(credencial.key, credencial.profileId);
  const accounts: ContaPublicacaoCrm[] = brutas
    .filter((conta) => conta.isActive && plataformaConhecida(conta.platform))
    .map((conta) => {
      const username = conta.username?.trim() || conta.displayName?.trim() || conta._id;
      const displayName = conta.displayName?.trim() || conta.username?.trim() || conta._id;
      return {
        accountId: conta._id,
        platform: conta.platform as SocialPlatform,
        username,
        displayName,
        canPost: true,
        provider: "crm_social" as const,
      };
    });

  return {
    configured: true,
    profileId: credencial.profileId,
    networks: SOCIAL_NETWORKS,
    accounts,
  };
}

export async function gerarLinkConexaoPublicacaoCrm(
  db: SupabaseClient,
  orgId: string,
  orgName: string,
  marcaNome: string | null | undefined,
  platform: string,
  redirectUrl: string,
): Promise<{ authUrl: string }> {
  if (!plataformaConhecida(platform)) {
    throw new SocialError("Rede social não suportada para publicação.", 422);
  }
  if (!enderecoSeguroParaAutorizacao(redirectUrl)) {
    throw new SocialError("Endereço de retorno inválido para autorização.", 422);
  }

  let integracao = await readSocialIntegration(db, orgId);
  if (!integracao) {
    const chaveInstalacao = await chaveDaInstalacao();
    if (!chaveInstalacao) {
      throw new SocialError("Configure a integração social primeiro.", 422);
    }
    const profileId = await garantirPerfil(chaveInstalacao, {
      id: orgId,
      nome: orgName || "Organização",
      marca: marcaNome ?? null,
      perfilGravado: null,
    });
    await configureSocialIntegration(db, orgId, chaveInstalacao, profileId);
    integracao = { key: chaveInstalacao, profileId };
  }

  const caminho = `connect/${encodeURIComponent(platform)}?profileId=${encodeURIComponent(integracao.profileId)}&redirect_url=${encodeURIComponent(redirectUrl)}`;
  const bruto = await socialRequest(integracao.key, caminho);
  const validado = z.object({ authUrl: z.string().url() }).safeParse(bruto);
  if (!validado.success || !enderecoSeguroParaAutorizacao(validado.data.authUrl)) {
    throw new SocialError("Endereço de autorização inválido retornado pelo provedor.", 502);
  }

  return { authUrl: validado.data.authUrl };
}

function extrairObjetoPost(bruto: unknown): Record<string, unknown> {
  if (!bruto || typeof bruto !== "object") return {};
  const obj = bruto as Record<string, unknown>;
  if (obj.post && typeof obj.post === "object") {
    return obj.post as Record<string, unknown>;
  }
  if (obj.data && typeof obj.data === "object") {
    return obj.data as Record<string, unknown>;
  }
  return obj;
}

function extrairStringOuNull(valor: unknown): string | null {
  return typeof valor === "string" && valor.trim().length > 0 ? valor.trim() : null;
}

function normalizarResultadosDoPost(
  postObj: Record<string, unknown>,
  postIdRaiz: string | null,
  grupoAlvos?: AlvoPublicacaoSocialCrm[],
  statusPadrao = "submitted",
): ResultadoAlvoPublicacaoSocialCrm[] {
  const listaBruta = Array.isArray(postObj.platforms)
    ? postObj.platforms
    : Array.isArray(postObj.results)
      ? postObj.results
      : [];

  const itensNormalizados: ResultadoAlvoPublicacaoSocialCrm[] = [];
  for (const item of listaBruta) {
    if (!item || typeof item !== "object") continue;
    const reg = item as Record<string, unknown>;
    const platform = extrairStringOuNull(reg.platform) ?? "";
    const accountId =
      extrairStringOuNull(reg.accountId) ??
      extrairStringOuNull(reg.account_id) ??
      (reg.account && typeof reg.account === "object"
        ? extrairStringOuNull((reg.account as Record<string, unknown>)._id)
        : null) ??
      "";
    if (!platform && !accountId) continue;
    itensNormalizados.push({
      platform,
      accountId,
      status: extrairStringOuNull(reg.status) ?? statusPadrao,
      postId:
        extrairStringOuNull(reg.platformPostId) ??
        extrairStringOuNull(reg.postId) ??
        extrairStringOuNull(reg._id) ??
        postIdRaiz,
      permalink:
        extrairStringOuNull(reg.platformPostUrl) ??
        extrairStringOuNull(reg.permalink) ??
        extrairStringOuNull(reg.url) ??
        null,
      error:
        extrairStringOuNull(reg.error) ??
        extrairStringOuNull(reg.errorMessage) ??
        null,
    });
  }

  if (!grupoAlvos || grupoAlvos.length === 0) {
    return itensNormalizados;
  }

  return grupoAlvos.map((alvo) => {
    const tipoAlvo =
      alvo.contentType?.trim().toLowerCase() ||
      alvo.instagramContentType?.trim().toLowerCase() ||
      undefined;
    const casado =
      itensNormalizados.find(
        (r) => r.accountId === alvo.accountId && r.platform === alvo.platform,
      ) ??
      itensNormalizados.find((r) => r.accountId === alvo.accountId) ??
      itensNormalizados.find((r) => r.platform === alvo.platform);

    if (casado) {
      return {
        platform: alvo.platform,
        accountId: alvo.accountId,
        ...(tipoAlvo ? { contentType: tipoAlvo } : {}),
        status: casado.status,
        postId: casado.postId ?? postIdRaiz,
        permalink: casado.permalink,
        error: casado.error,
      };
    }

    return {
      platform: alvo.platform,
      accountId: alvo.accountId,
      ...(tipoAlvo ? { contentType: tipoAlvo } : {}),
      status: statusPadrao,
      postId: postIdRaiz,
      permalink: null,
      error: null,
    };
  });
}

export async function publicarMidiaCanaisSociaisCrm(
  db: SupabaseClient,
  orgId: string,
  input: InputPublicacaoSocialCrm,
): Promise<ResultadoPublicacaoSocialCrm> {
  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial || !credencial.profileId) {
    throw new SocialError("Configure a integração social primeiro.", 422);
  }

  if (!Array.isArray(input.targets) || input.targets.length === 0) {
    throw new SocialError("Selecione ao menos uma conta social de destino.", 422);
  }
  if (!Array.isArray(input.mediaItems) || input.mediaItems.length === 0) {
    throw new SocialError("Informe ao menos um item de mídia para publicar.", 422);
  }

  const resolverTipoConteudo = (t: AlvoPublicacaoSocialCrm): string => {
    const bruto = (t.contentType ?? t.instagramContentType ?? "").trim().toLowerCase();
    if (bruto === "reels") return "reel";
    if (bruto === "stories") return "story";
    if (bruto) return bruto;
    if (t.platform === "instagram" || t.platform === "facebook") return "reel";
    return "video";
  };

  // Agrupa por legenda efetiva E garante no máximo 1 entrada por `platform:accountId` em cada chamada POST /v1/posts
  // (assim Instagram Reel + Instagram Story e Facebook Reel + Facebook Story saem em lotes limpos sem colisão!).
  const lotesDeEnvio: Array<{ texto: string; alvos: AlvoPublicacaoSocialCrm[] }> = [];
  for (const target of input.targets) {
    const tipo = resolverTipoConteudo(target);
    // Stories de vídeo 9:16 não usam legenda longa de feed
    const textoEfetivo =
      tipo === "story"
        ? ""
        : input.captionsByPlatform?.[target.platform]?.trim() || input.content;
    const chaveConta = `${target.platform.toLowerCase()}:${target.accountId.trim()}`;

    let loteCompativel = lotesDeEnvio.find(
      (lote) =>
        lote.texto === textoEfetivo &&
        !lote.alvos.some(
          (existente) =>
            `${existente.platform.toLowerCase()}:${existente.accountId.trim()}` === chaveConta,
        ),
    );
    if (!loteCompativel) {
      loteCompativel = { texto: textoEfetivo, alvos: [] };
      lotesDeEnvio.push(loteCompativel);
    }
    loteCompativel.alvos.push(target);
  }

  const submittedAt = new Date().toISOString();
  const todosResultados: ResultadoAlvoPublicacaoSocialCrm[] = [];
  let primeiroPostId: string | null = null;

  for (const { texto: textoGrupo, alvos: grupo } of lotesDeEnvio) {
    const payload = {
      content: textoGrupo,
      mediaItems: input.mediaItems,
      platforms: grupo.map((t) => {
        const tipo = resolverTipoConteudo(t);
        const platformSpecificData: Record<string, unknown> = {};
        if (t.youtubeTitle) {
          platformSpecificData.title = t.youtubeTitle;
        }
        if (t.platform === "instagram") {
          if (tipo === "story") {
            platformSpecificData.contentType = "story";
          } else if (tipo === "feed") {
            platformSpecificData.contentType = "feed";
          } else {
            platformSpecificData.contentType = "reel";
            platformSpecificData.shareToFeed = t.shareToFeed ?? true;
            if (typeof t.coverTimestampMs === "number" && Number.isFinite(t.coverTimestampMs) && t.coverTimestampMs >= 0) {
              platformSpecificData.thumbOffset = Math.round(t.coverTimestampMs);
            }
            if (t.coverImageUrl) {
              platformSpecificData.reelCover = t.coverImageUrl;
            }
          }
        } else if (t.platform === "facebook") {
          if (tipo === "story") {
            platformSpecificData.contentType = "story";
          } else if (tipo === "feed") {
            platformSpecificData.contentType = "feed";
          } else {
            platformSpecificData.contentType = "reel";
            if (typeof t.coverTimestampMs === "number" && Number.isFinite(t.coverTimestampMs) && t.coverTimestampMs >= 0) {
              platformSpecificData.thumbOffset = Math.round(t.coverTimestampMs);
            }
          }
        } else if (t.instagramContentType) {
          platformSpecificData.contentType = t.instagramContentType;
        }
        if (t.platform === "tiktok") {
          if (typeof t.coverTimestampMs === "number" && Number.isFinite(t.coverTimestampMs) && t.coverTimestampMs >= 0) {
            platformSpecificData.videoCoverTimestampMs = Math.round(t.coverTimestampMs);
          }
          if (t.tiktok) {
            if (t.tiktok.privacyLevel) {
              platformSpecificData.privacyLevel = t.tiktok.privacyLevel;
            }
            if (typeof t.tiktok.allowComment === "boolean") {
              platformSpecificData.allowComment = t.tiktok.allowComment;
            }
            if (typeof t.tiktok.allowDuet === "boolean") {
              platformSpecificData.allowDuet = t.tiktok.allowDuet;
            }
            if (typeof t.tiktok.allowStitch === "boolean") {
              platformSpecificData.allowStitch = t.tiktok.allowStitch;
            }
            if (typeof t.tiktok.videoMadeWithAi === "boolean") {
              platformSpecificData.videoMadeWithAi = t.tiktok.videoMadeWithAi;
            }
            platformSpecificData.contentPreviewConfirmed = true;
            platformSpecificData.expressConsentGiven = true;
          }
        }
        return {
          platform: t.platform,
          accountId: t.accountId,
          ...(Object.keys(platformSpecificData).length > 0 ? { platformSpecificData } : {}),
        };
      }),
      ...(input.scheduledFor
        ? {
          scheduledFor: input.scheduledFor,
          timezone: input.timezone || "America/Sao_Paulo",
        }
        : { publishNow: true }),
    };

    try {
      const resposta = await socialRequest(credencial.key, "posts", payload, "POST", 60_000);
      const postObj = extrairObjetoPost(resposta);
      const postId =
        extrairStringOuNull(postObj._id) ?? extrairStringOuNull(postObj.id) ?? null;
      if (!primeiroPostId && postId) {
        primeiroPostId = postId;
      }
      const statusPadrao =
        extrairStringOuNull(postObj.status) ??
        (input.scheduledFor ? "scheduled" : "published");
      const resultadosGrupo = normalizarResultadosDoPost(
        postObj,
        postId,
        grupo,
        statusPadrao,
      );
      todosResultados.push(...resultadosGrupo);
    } catch (erro) {
      const mensagem =
        erro instanceof Error ? erro.message : "Falha ao submeter publicação ao provedor.";
      for (const t of grupo) {
        todosResultados.push({
          platform: t.platform,
          accountId: t.accountId,
          contentType: resolverTipoConteudo(t),
          status: "failed",
          postId: null,
          permalink: null,
          error: mensagem,
        });
      }
    }
  }

  const ok =
    todosResultados.length > 0 &&
    todosResultados.every((item) => item.status !== "failed" && !item.error);

  return {
    ok,
    postId: primeiroPostId,
    submittedAt,
    results: todosResultados,
  };
}

export async function consultarStatusPostCrm(
  db: SupabaseClient,
  orgId: string,
  postId: string,
): Promise<StatusPostSocialCrm> {
  const limpo = postId.trim();
  if (!limpo) {
    throw new SocialError("Identificador da publicação ausente.", 400);
  }

  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial || !credencial.profileId) {
    throw new SocialError("Configure a integração social primeiro.", 422);
  }

  const resposta = await socialRequest(
    credencial.key,
    `posts/${encodeURIComponent(limpo)}`,
    undefined,
    "GET",
  );
  const postObj = extrairObjetoPost(resposta);
  const idResolvido =
    extrairStringOuNull(postObj._id) ?? extrairStringOuNull(postObj.id) ?? limpo;
  const status = extrairStringOuNull(postObj.status) ?? "unknown";
  const scheduledFor =
    extrairStringOuNull(postObj.scheduledFor) ??
    extrairStringOuNull(postObj.scheduled_for) ??
    null;
  const publishedAt =
    extrairStringOuNull(postObj.publishedAt) ??
    extrairStringOuNull(postObj.published_at) ??
    null;

  return {
    postId: idResolvido,
    status,
    scheduledFor,
    publishedAt,
    results: normalizarResultadosDoPost(postObj, idResolvido, undefined, status),
  };
}

export interface ComentarioPostSocialCrm {
  commentId: string;
  postId: string;
  authorId: string | null;
  authorHandle: string | null;
  authorName: string | null;
  text: string;
  createdAt: string | null;
  isOwnReply: boolean;
}

export interface MetricasPostSocialCrm {
  postId: string;
  platform: string | null;
  accountId: string | null;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  reach: number;
  impressions: number;
}

function extrairNumeroInteiroPositivo(valor: unknown): number {
  if (typeof valor === "number" && Number.isFinite(valor) && valor >= 0) {
    return Math.round(valor);
  }
  if (typeof valor === "string" && valor.trim().length > 0) {
    const parsed = Number(valor.trim());
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed);
    }
  }
  return 0;
}

export async function listarComentariosPostSocialCrm(
  db: SupabaseClient,
  orgId: string,
  params: { postId: string; accountId: string },
): Promise<ComentarioPostSocialCrm[]> {
  const postId = params.postId.trim();
  const accountId = params.accountId.trim();
  if (!postId || !accountId) return [];

  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial) return [];

  const caminho = `inbox/comments/${encodeURIComponent(postId)}?accountId=${encodeURIComponent(accountId)}`;
  const bruto = await socialRequest(credencial.key, caminho, undefined, "GET");
  const obj = bruto && typeof bruto === "object" ? (bruto as Record<string, unknown>) : {};
  const listaBruta = Array.isArray(bruto)
    ? bruto
    : Array.isArray(obj.comments)
      ? obj.comments
      : Array.isArray(obj.data)
        ? obj.data
        : Array.isArray(obj.items)
          ? obj.items
          : [];

  const saida: ComentarioPostSocialCrm[] = [];
  for (const item of listaBruta) {
    if (!item || typeof item !== "object") continue;
    const reg = item as Record<string, unknown>;
    const commentId =
      extrairStringOuNull(reg.id) ??
      extrairStringOuNull(reg._id) ??
      extrairStringOuNull(reg.commentId) ??
      "";
    const text =
      extrairStringOuNull(reg.text) ??
      extrairStringOuNull(reg.message) ??
      extrairStringOuNull(reg.body) ??
      extrairStringOuNull(reg.content) ??
      "";
    if (!commentId || !text) continue;

    const autorObj =
      reg.author && typeof reg.author === "object"
        ? (reg.author as Record<string, unknown>)
        : reg.from && typeof reg.from === "object"
          ? (reg.from as Record<string, unknown>)
          : reg.user && typeof reg.user === "object"
            ? (reg.user as Record<string, unknown>)
            : null;

    const authorId =
      extrairStringOuNull(reg.authorId) ??
      (autorObj ? extrairStringOuNull(autorObj.id) ?? extrairStringOuNull(autorObj._id) : null);
    const authorHandle =
      extrairStringOuNull(reg.username) ??
      (autorObj ? extrairStringOuNull(autorObj.username) ?? extrairStringOuNull(autorObj.handle) : null);
    const authorName =
      extrairStringOuNull(reg.authorName) ??
      (autorObj ? extrairStringOuNull(autorObj.name) ?? extrairStringOuNull(autorObj.displayName) : null) ??
      authorHandle;

    const isOwnReply =
      reg.isOwn === true ||
      reg.fromSelf === true ||
      reg.isFromPage === true ||
      authorId === accountId;

    saida.push({
      commentId,
      postId,
      authorId,
      authorHandle,
      authorName,
      text,
      createdAt:
        extrairStringOuNull(reg.createdAt) ??
        extrairStringOuNull(reg.created_time) ??
        extrairStringOuNull(reg.timestamp) ??
        null,
      isOwnReply,
    });
  }

  return saida;
}

export async function responderComentarioPostSocialCrm(
  db: SupabaseClient,
  orgId: string,
  params: { postId: string; accountId: string; commentId: string; message: string },
): Promise<void> {
  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial) {
    throw new SocialError("Configure a integração social primeiro.", 422);
  }
  await socialRequest(
    credencial.key,
    `inbox/comments/${encodeURIComponent(params.postId.trim())}`,
    {
      accountId: params.accountId.trim(),
      commentId: params.commentId.trim(),
      message: params.message.trim(),
    },
    "POST",
  );
}

export async function enviarDmPrivadaDeComentarioCrm(
  db: SupabaseClient,
  orgId: string,
  params: { postId: string; commentId: string; accountId: string; message: string },
): Promise<void> {
  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial) {
    throw new SocialError("Configure a integração social primeiro.", 422);
  }
  await socialRequest(
    credencial.key,
    `inbox/comments/${encodeURIComponent(params.postId.trim())}/${encodeURIComponent(params.commentId.trim())}/private-reply`,
    {
      accountId: params.accountId.trim(),
      message: params.message.trim(),
    },
    "POST",
  );
}

function extrairMetricasDeObjeto(
  reg: Record<string, unknown>,
  postIdPadrao: string,
): MetricasPostSocialCrm {
  const sub =
    reg.metrics && typeof reg.metrics === "object"
      ? (reg.metrics as Record<string, unknown>)
      : reg.analytics && typeof reg.analytics === "object"
        ? (reg.analytics as Record<string, unknown>)
        : reg.insights && typeof reg.insights === "object"
          ? (reg.insights as Record<string, unknown>)
          : reg;

  const views = Math.max(
    extrairNumeroInteiroPositivo(sub.views),
    extrairNumeroInteiroPositivo(sub.videoViews),
    extrairNumeroInteiroPositivo(sub.playCount),
    extrairNumeroInteiroPositivo(sub.plays),
    extrairNumeroInteiroPositivo(sub.impressions),
  );
  const likes = Math.max(
    extrairNumeroInteiroPositivo(sub.likes),
    extrairNumeroInteiroPositivo(sub.likeCount),
    extrairNumeroInteiroPositivo(sub.reactions),
  );
  const comments = Math.max(
    extrairNumeroInteiroPositivo(sub.comments),
    extrairNumeroInteiroPositivo(sub.commentCount),
  );
  const shares = Math.max(
    extrairNumeroInteiroPositivo(sub.shares),
    extrairNumeroInteiroPositivo(sub.shareCount),
  );
  const saves = Math.max(
    extrairNumeroInteiroPositivo(sub.saves),
    extrairNumeroInteiroPositivo(sub.saved),
    extrairNumeroInteiroPositivo(sub.bookmarkCount),
  );
  const reach = extrairNumeroInteiroPositivo(sub.reach);
  const impressions = extrairNumeroInteiroPositivo(sub.impressions);

  return {
    postId:
      extrairStringOuNull(reg.postId) ??
      extrairStringOuNull(reg.platformPostId) ??
      extrairStringOuNull(reg._id) ??
      extrairStringOuNull(reg.id) ??
      postIdPadrao,
    platform: extrairStringOuNull(reg.platform),
    accountId: extrairStringOuNull(reg.accountId) ?? extrairStringOuNull(reg.account_id),
    views,
    likes,
    comments,
    shares,
    saves,
    reach,
    impressions,
  };
}

export async function consultarMetricasPostsSociaisCrm(
  db: SupabaseClient,
  orgId: string,
  postIds: readonly string[],
): Promise<Map<string, MetricasPostSocialCrm>> {
  const resultado = new Map<string, MetricasPostSocialCrm>();
  if (postIds.length === 0) return resultado;

  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial) return resultado;

  const postIdSet = new Set(postIds.map((id) => id.trim()).filter(Boolean));

  // 1. Tenta listagem agregada de analytics quando disponível
  try {
    const query = credencial.profileId
      ? `analytics?profileId=${encodeURIComponent(credencial.profileId)}`
      : "analytics";
    const bruto = await socialRequest(credencial.key, query, undefined, "GET");
    const obj = bruto && typeof bruto === "object" ? (bruto as Record<string, unknown>) : {};
    const lista = Array.isArray(bruto)
      ? bruto
      : Array.isArray(obj.posts)
        ? obj.posts
        : Array.isArray(obj.data)
          ? obj.data
          : Array.isArray(obj.items)
            ? obj.items
            : [];

    for (const item of lista) {
      if (!item || typeof item !== "object") continue;
      const reg = item as Record<string, unknown>;
      const m = extrairMetricasDeObjeto(reg, "");
      if (!m.postId || !postIdSet.has(m.postId)) continue;
      resultado.set(m.postId, m);
      if (m.platform) {
        resultado.set(`${m.postId}::${m.platform.toLowerCase()}`, m);
      }
    }
  } catch {
    // Segue para inspeção individual de posts caso o endpoint agregado não esteja habilitado no plano
  }

  // 2. Complementa por post individual (máx 15 por rodada) para posts ainda sem métrica
  const faltantes = [...postIdSet].filter((id) => !resultado.has(id)).slice(0, 15);
  for (const postId of faltantes) {
    try {
      const bruto = await socialRequest(
        credencial.key,
        `posts/${encodeURIComponent(postId)}`,
        undefined,
        "GET",
      );
      const postObj = extrairObjetoPost(bruto);
      const mRaiz = extrairMetricasDeObjeto(postObj, postId);
      resultado.set(postId, mRaiz);

      const plataformas = Array.isArray(postObj.platforms)
        ? postObj.platforms
        : Array.isArray(postObj.results)
          ? postObj.results
          : [];
      for (const platItem of plataformas) {
        if (!platItem || typeof platItem !== "object") continue;
        const mPlat = extrairMetricasDeObjeto(platItem as Record<string, unknown>, postId);
        if (mPlat.platform) {
          resultado.set(`${postId}::${mPlat.platform.toLowerCase()}`, mPlat);
        }
        if (mPlat.postId && mPlat.postId !== postId) {
          resultado.set(mPlat.postId, mPlat);
        }
      }
    } catch {
      // Ignora post individual inacessível sem travar a sincronização
    }
  }

  return resultado;
}
