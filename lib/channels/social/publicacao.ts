import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import { SOCIAL_NETWORKS, type SocialNetwork, type SocialPlatform } from "./catalog";
import { listSocialAccounts, RecusaDeContaAntesDoEnvio, SocialError, socialRequest } from "./client";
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
  /** O POST pode ter sido aceito sem que o cliente recebesse a resposta. */
  resultadoIncerto?: boolean;
  platform: string;
  accountId: string;
  contentType?: string;
  status: string;
  postId: string | null;
  platformPostId?: string | null;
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

function ehConexaoMarketingExclusivaDaOrg(
  row: MarketingProviderConnectionRow,
  orgId: string,
): boolean {
  return (
    row.scope_mode === "selected" &&
    Array.isArray(row.allowed_organization_ids) &&
    row.allowed_organization_ids.length === 1 &&
    row.allowed_organization_ids[0] === orgId
  );
}

function extrairProfileIdDeDestinos(
  destinos: readonly MarketingRemoteDestinationRow[],
  orgId: string,
): string | null {
  for (const destino of destinos) {
    const metaOrg =
      destino.metadata &&
      (typeof destino.metadata.organization_id === "string"
        ? destino.metadata.organization_id.trim()
        : typeof destino.metadata.organizationId === "string"
          ? destino.metadata.organizationId.trim()
          : "");
    if (metaOrg && metaOrg !== orgId) continue;

    const metaProfile =
      destino.metadata && typeof destino.metadata.profileId === "string"
        ? destino.metadata.profileId.trim()
        : "";
    const refProfile = destino.remote_connection_ref?.trim() ?? "";
    const candidato = metaProfile || refProfile;
    if (candidato) {
      return candidato;
    }
  }
  return null;
}

async function resolverCredencialZernioDoMarketing(
  db: SupabaseClient,
  orgId: string,
): Promise<{ key: string; profileId: string } | null> {
  if (!db || typeof db.from !== "function") {
    return null;
  }

  const { data: conexoes, error } = await db
    .from("marketing_provider_connections")
    .select("id, credential_encrypted, scope_mode, allowed_organization_ids")
    .eq("provider", "zernio")
    .eq("enabled", true)
    .order("updated_at", { ascending: false });

  if (error || !Array.isArray(conexoes) || conexoes.length === 0) {
    return null;
  }

  const elegiveis = (conexoes as MarketingProviderConnectionRow[]).filter((row) => {
    if (!row.credential_encrypted) return false;
    if (row.scope_mode === "all") return true;
    return Array.isArray(row.allowed_organization_ids) && row.allowed_organization_ids.includes(orgId);
  });

  const elegivel =
    elegiveis.find((row) => ehConexaoMarketingExclusivaDaOrg(row, orgId)) ??
    elegiveis[0] ??
    null;

  if (!elegivel?.credential_encrypted) return null;

  const key = (await decryptWebhookSecret(db, elegivel.credential_encrypted))?.trim();
  if (!key) return null;

  const exclusivaDaOrg = ehConexaoMarketingExclusivaDaOrg(elegivel, orgId);
  let profileId: string | null = null;

  const { data: destinos, error: destinosErr } = await db
    .from("marketing_remote_destinations")
    .select("remote_connection_ref, metadata")
    .eq("organization_id", orgId)
    .eq("connection_id", elegivel.id)
    .eq("provider", "zernio")
    .eq("remote_status", "ACTIVE")
    .limit(5);

  if (!destinosErr && Array.isArray(destinos)) {
    profileId = extrairProfileIdDeDestinos(destinos as MarketingRemoteDestinationRow[], orgId);
  } else if (
    destinosErr &&
    exclusivaDaOrg &&
    (destinosErr.code === "42703" ||
      destinosErr.message?.toLowerCase().includes("organization_id"))
  ) {
    // Fallback somente quando a conexão é exclusiva desta única organização e a tabela não possui coluna organization_id.
    const { data: destinosExclusivos, error: exclusErr } = await db
      .from("marketing_remote_destinations")
      .select("remote_connection_ref, metadata")
      .eq("connection_id", elegivel.id)
      .eq("provider", "zernio")
      .eq("remote_status", "ACTIVE")
      .limit(5);
    if (!exclusErr && Array.isArray(destinosExclusivos)) {
      profileId = extrairProfileIdDeDestinos(
        destinosExclusivos as MarketingRemoteDestinationRow[],
        orgId,
      );
    }
  }

  if (!profileId) {
    try {
      const parsed = perfisInstalacaoSchema.safeParse(await socialRequest(key, "profiles"));
      if (parsed.success && parsed.data.profiles.length > 0) {
        const daOrg = parsed.data.profiles.find((p) => p.name.endsWith(` · ${orgId}`));
        profileId = daOrg?._id ?? null;
      }
    } catch {
      // Falha fechada abaixo caso o perfil desta organização não possa ser confirmado.
    }
  }

  if (!profileId) {
    return null;
  }

  return { key, profileId };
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

    const credencialMarketing = await resolverCredencialZernioDoMarketing(db, orgId);
    if (credencialMarketing) {
      return credencialMarketing;
    }

    return { key: chaveInstalacao, profileId: null };
  }

  return resolverCredencialZernioDoMarketing(db, orgId);
}

export interface AlvoValidacaoContaSocialCrm {
  accountId: string;
  platform?: string | null;
}

async function validarContasNaCredencial(
  credencial: { key: string; profileId: string },
  alvos: readonly AlvoValidacaoContaSocialCrm[],
  uso: "escrita" | "historico" | "antes-de-publicar" = "escrita",
): Promise<void> {
  if (!Array.isArray(alvos) || alvos.length === 0) return;

  // Somente as recusas explícitas desta validação têm a garantia de que
  // nenhuma publicação foi submetida. Falhas do GET mantêm o erro original.
  const Recusa = uso === "antes-de-publicar" ? RecusaDeContaAntesDoEnvio : SocialError;
  const esperadasPorId = new Map<string, string | null>();
  for (const alvo of alvos) {
    const accountId = alvo.accountId.trim();
    if (!accountId) {
      throw new Recusa("Identificador de conta social inválido.", 422);
    }
    const platform = alvo.platform?.trim().toLowerCase() || null;
    const previa = esperadasPorId.get(accountId);
    if (previa === undefined) {
      esperadasPorId.set(accountId, platform);
    } else if (platform && previa && previa !== platform) {
      throw new Recusa(
        "A conta social informada não corresponde à plataforma selecionada.",
        422,
      );
    } else if (platform && !previa) {
      esperadasPorId.set(accountId, platform);
    }
  }

  const contasDoPerfil = await listSocialAccounts(credencial.key, credencial.profileId);
  const contasPorId = new Map(contasDoPerfil.map((conta) => [conta._id.trim(), conta]));

  for (const [accountId, platformEsperada] of esperadasPorId.entries()) {
    const conta = contasPorId.get(accountId);
    if (!conta) {
      throw new Recusa(
        "Uma ou mais contas sociais informadas não pertencem a esta organização.",
        403,
      );
    }
    // A posse do histórico continua verificável mesmo se a conta foi
    // desconectada. Qualquer seleção para envio ou escrita exige conta ativa.
    if (uso !== "historico" && conta.isActive !== true) {
      throw new Recusa("Conta social inativa. Reconecte a conta antes de enviar.", 403);
    }
    if (platformEsperada && conta.platform.trim().toLowerCase() !== platformEsperada) {
      throw new Recusa(
        "A conta social informada não corresponde à plataforma selecionada.",
        422,
      );
    }
  }
}

export async function validarContasPublicacaoDaOrg(
  db: SupabaseClient,
  orgId: string,
  alvos: readonly AlvoValidacaoContaSocialCrm[],
): Promise<void> {
  if (!Array.isArray(alvos) || alvos.length === 0) return;

  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial || !credencial.profileId) {
    throw new SocialError(
      "Configure a integração social antes de selecionar contas de destino.",
      422,
    );
  }

  await validarContasNaCredencial(
    { key: credencial.key, profileId: credencial.profileId },
    alvos,
  );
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
    .filter((conta) => conta.isActive === true && plataformaConhecida(conta.platform))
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

function normalizarTipoConteudoOpcional(bruto: string | null | undefined): string | undefined {
  const limpo = bruto?.trim().toLowerCase() ?? "";
  if (!limpo) return undefined;
  if (limpo === "reels") return "reel";
  if (limpo === "stories") return "story";
  return limpo;
}

function extrairTipoConteudoDoRegistro(reg: Record<string, unknown>): string | undefined {
  const psd =
    reg.platformSpecificData && typeof reg.platformSpecificData === "object"
      ? (reg.platformSpecificData as Record<string, unknown>)
      : null;
  const raw =
    extrairStringOuNull(reg.contentType) ??
    extrairStringOuNull(reg.content_type) ??
    (psd ? extrairStringOuNull(psd.contentType) : null);
  return normalizarTipoConteudoOpcional(raw);
}

function normalizarResultadosDoPost(
  postObj: Record<string, unknown>,
  postIdRaiz: string | null,
  grupoAlvos?: AlvoPublicacaoSocialCrm[],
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
      (reg.accountId && typeof reg.accountId === "object"
        ? extrairStringOuNull((reg.accountId as Record<string, unknown>)._id)
        : null) ??
      extrairStringOuNull(reg.account_id) ??
      (reg.account && typeof reg.account === "object"
        ? extrairStringOuNull((reg.account as Record<string, unknown>)._id)
        : null) ??
      "";
    if (!platform && !accountId) continue;
    const contentType = extrairTipoConteudoDoRegistro(reg);
    const platformPostId = extrairStringOuNull(reg.platformPostId);
    const postId =
      postIdRaiz ??
      extrairStringOuNull(reg.postId) ??
      extrairStringOuNull(reg._id) ??
      platformPostId;
    itensNormalizados.push({
      platform,
      accountId,
      ...(contentType ? { contentType } : {}),
      // Um estado global pode descrever só os outros destinos.
      status: extrairStringOuNull(reg.status) ?? "submitted",
      postId,
      platformPostId,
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
    const tipoAlvo = normalizarTipoConteudoOpcional(
      alvo.contentType ?? alvo.instagramContentType,
    );
    // Uma mesma chamada pode conter mais de uma conta da mesma rede.
    // Um recibo de outro destino jamais confirma a operação neste alvo.
    const candidatos = itensNormalizados.filter((r) =>
      r.accountId === alvo.accountId &&
      r.platform === alvo.platform &&
      (!tipoAlvo || !r.contentType || r.contentType === tipoAlvo),
    );
    const casado = candidatos.length === 1 ? candidatos[0] : undefined;
    if (!casado) {
      return {
        platform: alvo.platform,
        accountId: alvo.accountId,
        ...(tipoAlvo ? { contentType: tipoAlvo } : {}),
        resultadoIncerto: true,
        status: "failed",
        postId: postIdRaiz,
        platformPostId: null,
        permalink: null,
        error: "O provedor não confirmou esta conta e formato. Confira a entrega antes de reenviar.",
      };
    }

    const contentTypeResolvido = tipoAlvo ?? casado.contentType;
    return {
      ...casado,
      ...(contentTypeResolvido ? { contentType: contentTypeResolvido } : {}),
      postId: casado.postId ?? postIdRaiz,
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

  await validarContasNaCredencial(
    { key: credencial.key, profileId: credencial.profileId },
    input.targets,
    "antes-de-publicar",
  );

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
      let aceitoParaProcessamento = false;
      const resposta = await socialRequest(credencial.key, "posts", payload, "POST", 120_000, (http) => {
        aceitoParaProcessamento = http === 202;
      });
      const postObj = extrairObjetoPost(resposta);
      const postId =
        extrairStringOuNull(postObj._id) ?? extrairStringOuNull(postObj.id) ?? null;
      if (!primeiroPostId && postId) {
        primeiroPostId = postId;
      }
      const resultadosGrupo = normalizarResultadosDoPost(postObj, postId, grupo);
      for (const item of resultadosGrupo) {
        if (aceitoParaProcessamento) {
          // HTTP 202 permite consultar o recibo depois. Nunca é autorização para
          // reenviar o conteúdo ou para mostrá-lo como publicado.
          todosResultados.push({
            ...item,
            status: "failed",
            resultadoIncerto: true,
            error: "Publicação em processamento. Confira o resultado antes de reenviar.",
          });
          continue;
        }
        const semRecibo = !item.postId && !item.platformPostId && !item.permalink;
        const recusado = item.error || ["failed", "error", "rejected", "cancelled"].includes(item.status.toLowerCase());
        todosResultados.push(semRecibo && !recusado
          ? { ...item, resultadoIncerto: true, status: "failed", error: "Publicação sem recibo." }
          : item);
      }
    } catch (erro) {
      const mensagem =
        erro instanceof Error ? erro.message : "Falha ao submeter publicação ao provedor.";
      // Uma recusa explícita (inclusive 429) não é o mesmo que perder a resposta ao POST.
      const http = erro instanceof SocialError ? erro.upstreamStatus : undefined;
      const incerto = http === undefined || http === 408 || http === 409 || http >= 500;
      for (const t of grupo) {
        todosResultados.push({
          platform: t.platform,
          accountId: t.accountId,
          contentType: resolverTipoConteudo(t),
          ...(incerto ? { resultadoIncerto: true } : {}),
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
    todosResultados.every((item) => !item.resultadoIncerto && !item.error &&
      !["failed", "error", "rejected", "cancelled"].includes(item.status.toLowerCase()));

  return {
    ok,
    postId: primeiroPostId,
    submittedAt,
    results: todosResultados,
  };
}

function extrairProfileIdDoObjeto(obj: Record<string, unknown>): string | null {
  const candidatos = [obj.profileId, obj.profile_id, obj.profile];
  for (const raw of candidatos) {
    const direto = extrairStringOuNull(raw);
    if (direto) return direto;
    if (raw && typeof raw === "object") {
      const nested = raw as Record<string, unknown>;
      const id = extrairStringOuNull(nested._id) ?? extrairStringOuNull(nested.id);
      if (id) return id;
    }
  }
  return null;
}

function extrairProfileIdsDasPlataformas(postObj: Record<string, unknown>): string[] {
  const listaBruta = Array.isArray(postObj.platforms)
    ? postObj.platforms
    : Array.isArray(postObj.results)
      ? postObj.results
      : [];
  const ids: string[] = [];
  for (const item of listaBruta) {
    if (!item || typeof item !== "object") continue;
    const reg = item as Record<string, unknown>;
    const direto = extrairProfileIdDoObjeto(reg);
    if (direto) ids.push(direto);
    if (reg.account && typeof reg.account === "object") {
      const daConta = extrairProfileIdDoObjeto(reg.account as Record<string, unknown>);
      if (daConta) ids.push(daConta);
    }
  }
  return ids;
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
  const results = normalizarResultadosDoPost(postObj, idResolvido);

  const postProfileId = extrairProfileIdDoObjeto(postObj);
  const platformProfileIds = extrairProfileIdsDasPlataformas(postObj);

  if (
    (postProfileId && postProfileId !== credencial.profileId) ||
    platformProfileIds.some((pid) => pid !== credencial.profileId)
  ) {
    throw new SocialError("A publicação informada não pertence a esta organização.", 403);
  }

  const posseConfirmadaPorPerfil =
    postProfileId === credencial.profileId || platformProfileIds.length > 0;

  if (!posseConfirmadaPorPerfil) {
    const alvosComConta = results
      .filter((item) => item.accountId.trim().length > 0)
      .map((item) => ({
        accountId: item.accountId,
        ...(item.platform ? { platform: item.platform } : {}),
      }));

    if (alvosComConta.length > 0) {
      await validarContasNaCredencial(
        { key: credencial.key, profileId: credencial.profileId },
        alvosComConta,
        "historico",
      );
    } else {
      let posseLocalConfirmada = false;
      if (db && typeof db.from === "function") {
        const { data: jobLocal, error: jobErr } = await db
          .from("social_publish_jobs")
          .select("id")
          .eq("organization_id", orgId)
          .eq("external_post_id", limpo)
          .limit(1);
        posseLocalConfirmada = !jobErr && Array.isArray(jobLocal) && jobLocal.length > 0;
      }
      if (!posseLocalConfirmada) {
        throw new SocialError("A publicação informada não pertence a esta organização.", 403);
      }
    }
  }

  return {
    postId: idResolvido,
    status,
    scheduledFor,
    publishedAt,
    results,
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
  platformPostId?: string | null;
  platform: string | null;
  accountId: string | null;
  contentType?: string | null;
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

function normalizarHandleComparacao(valor: string | null | undefined): string {
  return (valor ?? "").trim().replace(/^@+/, "").toLowerCase();
}

function extrairProximaPaginacaoComentarios(
  obj: Record<string, unknown>,
): { cursor: string | null; nextPage: string | null } {
  const pagination =
    obj.pagination && typeof obj.pagination === "object"
      ? (obj.pagination as Record<string, unknown>)
      : null;
  const paging =
    obj.paging && typeof obj.paging === "object"
      ? (obj.paging as Record<string, unknown>)
      : null;
  const pagingCursors =
    paging?.cursors && typeof paging.cursors === "object"
      ? (paging.cursors as Record<string, unknown>)
      : null;

  const cursor =
    extrairStringOuNull(obj.nextCursor) ??
    extrairStringOuNull(obj.next_cursor) ??
    extrairStringOuNull(obj.cursor) ??
    (pagination
      ? extrairStringOuNull(pagination.nextCursor) ??
        extrairStringOuNull(pagination.next_cursor) ??
        extrairStringOuNull(pagination.cursor)
      : null) ??
    (pagingCursors ? extrairStringOuNull(pagingCursors.after) : null);

  const rawNextPage =
    obj.nextPage ??
    obj.next_page ??
    (pagination ? pagination.nextPage ?? pagination.next_page : undefined);
  const nextPage =
    typeof rawNextPage === "number" && Number.isFinite(rawNextPage)
      ? String(rawNextPage)
      : extrairStringOuNull(rawNextPage);

  return { cursor, nextPage };
}

export async function listarComentariosPostSocialCrm(
  db: SupabaseClient,
  orgId: string,
  params: {
    postId: string;
    accountId: string;
    accountHandle?: string | null;
    maxPages?: number;
  },
): Promise<ComentarioPostSocialCrm[]> {
  const postId = params.postId.trim();
  const accountId = params.accountId.trim();
  if (!postId || !accountId) return [];

  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial || !credencial.profileId) return [];

  await validarContasNaCredencial(
    { key: credencial.key, profileId: credencial.profileId },
    [{ accountId }],
    "historico",
  );

  const maxPages = Math.max(1, Math.min(3, Math.floor(params.maxPages ?? 3)));
  const saida: ComentarioPostSocialCrm[] = [];
  const vistos = new Set<string>();
  const tokensVistos = new Set<string>();
  let cursorAtual: string | null = null;
  let pageAtual: string | null = null;

  for (let pagina = 0; pagina < maxPages; pagina += 1) {
    const query = new URLSearchParams({ accountId });
    if (cursorAtual) {
      query.set("cursor", cursorAtual);
    } else if (pageAtual) {
      query.set("page", pageAtual);
    }

    const caminho = `inbox/comments/${encodeURIComponent(postId)}?${query.toString()}`;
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

    const handleDaConta = normalizarHandleComparacao(
      params.accountHandle ??
        extrairStringOuNull(obj.accountUsername) ??
        extrairStringOuNull(obj.accountHandle) ??
        extrairStringOuNull(obj.pageUsername) ??
        extrairStringOuNull(obj.pageHandle),
    );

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
      if (!commentId || !text || vistos.has(commentId)) continue;
      vistos.add(commentId);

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
        extrairStringOuNull(reg.author_id) ??
        (autorObj ? extrairStringOuNull(autorObj.id) ?? extrairStringOuNull(autorObj._id) : null);
      const authorHandle =
        extrairStringOuNull(reg.username) ??
        extrairStringOuNull(reg.authorHandle) ??
        extrairStringOuNull(reg.authorUsername) ??
        (autorObj
          ? extrairStringOuNull(autorObj.username) ?? extrairStringOuNull(autorObj.handle)
          : null);
      const authorName =
        extrairStringOuNull(reg.authorName) ??
        extrairStringOuNull(reg.author_name) ??
        (autorObj
          ? extrairStringOuNull(autorObj.name) ?? extrairStringOuNull(autorObj.displayName)
          : null) ??
        authorHandle;

      const authorHandleNorm = normalizarHandleComparacao(authorHandle);
      const authorNameNorm = normalizarHandleComparacao(authorName);
      const mesmoHandleDaConta = Boolean(
        handleDaConta &&
          (authorHandleNorm === handleDaConta || authorNameNorm === handleDaConta),
      );

      const isOwnReply =
        reg.isOwn === true ||
        reg.is_own === true ||
        reg.fromSelf === true ||
        reg.from_self === true ||
        reg.isFromPage === true ||
        reg.is_from_page === true ||
        reg.isAuthorPage === true ||
        reg.isReplyFromPage === true ||
        (Boolean(authorId) && authorId === accountId) ||
        mesmoHandleDaConta;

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

    if (listaBruta.length === 0) break;
    const prox = extrairProximaPaginacaoComentarios(obj);
    const chaveToken = prox.cursor
      ? `c:${prox.cursor}`
      : prox.nextPage
        ? `p:${prox.nextPage}`
        : "";
    if (!chaveToken || tokensVistos.has(chaveToken)) break;
    tokensVistos.add(chaveToken);
    cursorAtual = prox.cursor;
    pageAtual = prox.cursor ? null : prox.nextPage;
  }

  return saida;
}

export async function responderComentarioPostSocialCrm(
  db: SupabaseClient,
  orgId: string,
  params: { postId: string; accountId: string; commentId: string; message: string },
): Promise<void> {
  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial || !credencial.profileId) {
    throw new SocialError("Configure a integração social primeiro.", 422);
  }
  await validarContasNaCredencial(
    { key: credencial.key, profileId: credencial.profileId },
    [{ accountId: params.accountId }],
  );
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
  if (!credencial || !credencial.profileId) {
    throw new SocialError("Configure a integração social primeiro.", 422);
  }
  await validarContasNaCredencial(
    { key: credencial.key, profileId: credencial.profileId },
    [{ accountId: params.accountId }],
  );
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

function extrairIdsCandidatosMetrica(
  reg: Record<string, unknown>,
  postIdPadrao: string,
): string[] {
  const brutos = [
    extrairStringOuNull(reg.postId),
    extrairStringOuNull(reg._id),
    extrairStringOuNull(reg.id),
    extrairStringOuNull(reg.platformPostId),
    postIdPadrao.trim() || null,
  ];
  const unicos: string[] = [];
  for (const id of brutos) {
    if (id && !unicos.includes(id)) {
      unicos.push(id);
    }
  }
  return unicos;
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

  const accountId =
    extrairStringOuNull(reg.accountId) ??
    extrairStringOuNull(reg.account_id) ??
    (reg.account && typeof reg.account === "object"
      ? extrairStringOuNull((reg.account as Record<string, unknown>)._id)
      : null);

  return {
    postId:
      extrairStringOuNull(reg.postId) ??
      extrairStringOuNull(reg._id) ??
      extrairStringOuNull(reg.id) ??
      extrairStringOuNull(reg.platformPostId) ??
      postIdPadrao,
    platformPostId: extrairStringOuNull(reg.platformPostId),
    platform: extrairStringOuNull(reg.platform),
    accountId,
    contentType: extrairTipoConteudoDoRegistro(reg) ?? null,
    views,
    likes,
    comments,
    shares,
    saves,
    reach,
    impressions,
  };
}

function registrarMetricaNoMapa(
  resultado: Map<string, MetricasPostSocialCrm>,
  metrica: MetricasPostSocialCrm,
  idsCandidatos: readonly string[],
  postIdSet: ReadonlySet<string>,
  forcarRaiz = false,
): void {
  const idsRelevantes = idsCandidatos.filter((id) => forcarRaiz || postIdSet.has(id));
  if (idsRelevantes.length === 0) return;

  const plat = metrica.platform?.trim().toLowerCase() ?? "";
  const acc = metrica.accountId?.trim() ?? "";
  const ct = metrica.contentType?.trim().toLowerCase() ?? "";

  for (const id of idsRelevantes) {
    if (plat && acc && ct) {
      resultado.set(`${id}::${plat}::${acc}::${ct}`, metrica);
    }
    if (plat && acc) {
      resultado.set(`${id}::${plat}::${acc}`, metrica);
    }
    if (plat && ct) {
      resultado.set(`${id}::${plat}::${ct}`, metrica);
    }
    if (plat) {
      resultado.set(`${id}::${plat}`, metrica);
    }
    if (!resultado.has(id) || forcarRaiz) {
      resultado.set(id, metrica);
    }
  }
}

export async function consultarMetricasPostsSociaisCrm(
  db: SupabaseClient,
  orgId: string,
  postIds: readonly string[],
): Promise<Map<string, MetricasPostSocialCrm>> {
  const resultado = new Map<string, MetricasPostSocialCrm>();
  if (postIds.length === 0) return resultado;

  const credencial = await resolverCredencialPublicacaoDaOrg(db, orgId);
  if (!credencial || !credencial.profileId) return resultado;

  const postIdSet = new Set(postIds.map((id) => id.trim()).filter(Boolean));

  // 1. Tenta listagem agregada de analytics quando disponível
  try {
    const query = `analytics?profileId=${encodeURIComponent(credencial.profileId)}`;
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
      const idsRaiz = extrairIdsCandidatosMetrica(reg, "");
      registrarMetricaNoMapa(resultado, m, idsRaiz, postIdSet);

      const plataformas = Array.isArray(reg.platforms)
        ? reg.platforms
        : Array.isArray(reg.results)
          ? reg.results
          : [];
      for (const platItem of plataformas) {
        if (!platItem || typeof platItem !== "object") continue;
        const platReg = platItem as Record<string, unknown>;
        const mPlat = extrairMetricasDeObjeto(platReg, m.postId);
        const idsPlat = [
          ...idsRaiz,
          ...extrairIdsCandidatosMetrica(platReg, m.postId),
        ];
        registrarMetricaNoMapa(resultado, mPlat, idsPlat, postIdSet);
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
      const idsRaiz = extrairIdsCandidatosMetrica(postObj, postId);
      registrarMetricaNoMapa(resultado, mRaiz, idsRaiz, postIdSet, true);

      const plataformas = Array.isArray(postObj.platforms)
        ? postObj.platforms
        : Array.isArray(postObj.results)
          ? postObj.results
          : [];
      for (const platItem of plataformas) {
        if (!platItem || typeof platItem !== "object") continue;
        const platReg = platItem as Record<string, unknown>;
        const mPlat = extrairMetricasDeObjeto(platReg, postId);
        const idsPlat = [
          postId,
          ...idsRaiz,
          ...extrairIdsCandidatosMetrica(platReg, postId),
        ];
        registrarMetricaNoMapa(resultado, mPlat, idsPlat, postIdSet, true);
      }
    } catch {
      // Ignora post individual inacessível sem travar a sincronização
    }
  }

  return resultado;
}
