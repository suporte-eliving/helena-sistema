import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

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

export interface AlvoPublicacaoSocialCrm {
  platform: string;
  accountId: string;
  youtubeTitle?: string;
  instagramContentType?: string;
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

async function resolverCredencialPublicacaoDaOrg(
  db: SupabaseClient,
  orgId: string,
): Promise<{ key: string; profileId: string | null } | null> {
  const integracao = await readSocialIntegration(db, orgId);
  if (integracao) {
    return { key: integracao.key, profileId: integracao.profileId };
  }

  const chaveInstalacao = await chaveDaInstalacao();
  if (!chaveInstalacao) return null;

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
        status: casado.status,
        postId: casado.postId ?? postIdRaiz,
        permalink: casado.permalink,
        error: casado.error,
      };
    }

    return {
      platform: alvo.platform,
      accountId: alvo.accountId,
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

  const gruposPorLegenda = new Map<string, AlvoPublicacaoSocialCrm[]>();
  for (const target of input.targets) {
    const legendaPlataforma = input.captionsByPlatform?.[target.platform]?.trim();
    const textoEfetivo = legendaPlataforma || input.content;
    const grupo = gruposPorLegenda.get(textoEfetivo) ?? [];
    grupo.push(target);
    gruposPorLegenda.set(textoEfetivo, grupo);
  }

  const submittedAt = new Date().toISOString();
  const todosResultados: ResultadoAlvoPublicacaoSocialCrm[] = [];
  let primeiroPostId: string | null = null;

  for (const [textoGrupo, grupo] of gruposPorLegenda.entries()) {
    const payload = {
      content: textoGrupo,
      mediaItems: input.mediaItems,
      platforms: grupo.map((t) => {
        const platformSpecificData: Record<string, unknown> = {};
        if (t.youtubeTitle) {
          platformSpecificData.title = t.youtubeTitle;
        }
        if (t.instagramContentType) {
          platformSpecificData.contentType = t.instagramContentType;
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
