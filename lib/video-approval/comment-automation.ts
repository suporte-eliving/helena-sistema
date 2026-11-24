import type { SupabaseClient } from "@supabase/supabase-js";

import { SocialError } from "@/lib/channels/social/client";
import {
  enviarDmPrivadaDeComentarioCrm,
  listarComentariosPostSocialCrm,
  responderComentarioPostSocialCrm,
} from "@/lib/channels/social/publicacao";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";

import type { SocialCommentRuleRecord } from "./types";

const MAX_JOBS_POR_RODADA = 20;
const MAX_COMENTARIOS_POR_POST = 40;
const MAX_COMENTARIOS_PROCESSADOS_POR_RODADA = 60;
const MAX_PAGINAS_COMENTARIOS = 3;
const CHUNK_COMENTARIOS_DISPATCH = 100;

export function ehUrlPublicaSegura(url: string): boolean {
  const limpa = url.trim();
  if (!limpa) return false;

  let parsed: URL;
  try {
    parsed = new URL(limpa);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host.startsWith("127.") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local")
  ) {
    return false;
  }

  return true;
}

export function ehErroRateLimit429(erro: unknown): boolean {
  if (erro instanceof SocialError) {
    if (erro.status === 429 || erro.upstreamStatus === 429) return true;
  }
  const msg = erro instanceof Error ? erro.message : String(erro ?? "");
  return /\b429\b|too many requests|rate.?limit/i.test(msg);
}

export function ehErroTransitorioComentario(erro: unknown): boolean {
  if (ehErroRateLimit429(erro)) return true;

  if (erro instanceof SocialError) {
    if (typeof erro.upstreamStatus === "number") {
      return (
        erro.upstreamStatus === 429 ||
        erro.upstreamStatus === 408 ||
        erro.upstreamStatus >= 500
      );
    }
    return erro.status === 429 || erro.status >= 500;
  }

  if (erro instanceof Error) {
    if (erro.name === "TimeoutError" || erro.name === "AbortError") {
      return true;
    }
    return /timeout|timed out|aborted|econnreset|econnrefused|etimedout|enotfound|fetch failed|network|http 5\d\d|http 429|http 408/i.test(
      erro.message,
    );
  }

  return false;
}

function ehConflitoUnico(erro: { code?: string | null; message?: string | null } | null): boolean {
  if (!erro) return false;
  if (erro.code === "23505") return true;
  const msg = (erro.message ?? "").toLowerCase();
  return msg.includes("duplicate key") || msg.includes("unique constraint");
}

function normalizarTextoComparacao(valor: string): string {
  return valor
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function comentarioCasaComRegra(
  textoComentario: string,
  regra: Pick<SocialCommentRuleRecord, "keywords" | "match_mode">,
): boolean {
  const textoNorm = normalizarTextoComparacao(textoComentario);
  if (!textoNorm) return false;

  if (regra.match_mode === "any") {
    return true;
  }

  const palavras = (regra.keywords ?? [])
    .map((k) => normalizarTextoComparacao(k))
    .filter((k) => k.length > 0);
  if (palavras.length === 0) return false;

  if (regra.match_mode === "exact") {
    const semPontuacao = textoNorm.replace(/^[#@!?,.:;\s]+|[!?,.:;\s]+$/g, "").trim();
    return palavras.some((kw) => semPontuacao === kw);
  }

  return palavras.some((kw) => textoNorm.includes(kw));
}

export function construirUrlLinkRastreavel(
  appBaseUrl: string,
  trackingLinkId: string | null | undefined,
  opcoes?: { videoId?: string | null; characterName?: string | null },
): string | null {
  if (!trackingLinkId) return null;
  const baseLimpa = appBaseUrl.trim().replace(/\/+$/, "");
  if (!baseLimpa || !ehUrlPublicaSegura(baseLimpa)) return null;

  const params = new URLSearchParams();
  if (opcoes?.videoId) {
    params.set("utm_content", opcoes.videoId);
  }
  if (opcoes?.characterName) {
    params.set("utm_term", opcoes.characterName);
  }
  const qs = params.toString();
  return qs
    ? `${baseLimpa}/api/v1/rastreio/${encodeURIComponent(trackingLinkId)}?${qs}`
    : `${baseLimpa}/api/v1/rastreio/${encodeURIComponent(trackingLinkId)}`;
}

export function renderizarMensagemAutomacaoComentario(
  template: string,
  variaveis: {
    trackingUrl?: string | null;
    authorName?: string | null;
    characterName?: string | null;
    videoTitle?: string | null;
  },
): string {
  let saida = template.trim();
  if (!saida) return "";

  const nome = variaveis.authorName?.trim() || "";
  const url = variaveis.trackingUrl?.trim() || "";
  const personagem = variaveis.characterName?.trim() || "";
  const titulo = variaveis.videoTitle?.trim() || "";

  saida = saida
    .replaceAll("{{tracking_url}}", url)
    .replaceAll("{{link}}", url)
    .replaceAll("{{nome}}", nome)
    .replaceAll("{{personagem}}", personagem)
    .replaceAll("{{titulo}}", titulo)
    .replace(/\s{2,}/g, " ")
    .trim();

  if (url && !template.includes("{{tracking_url}}") && !template.includes("{{link}}")) {
    saida = `${saida} ${url}`.trim();
  }

  return saida;
}

export function escolherRegraParaComentario(
  textoComentario: string,
  characterName: string | null | undefined,
  regras: readonly SocialCommentRuleRecord[],
): SocialCommentRuleRecord | null {
  const charNorm = normalizarTextoComparacao(characterName ?? "");
  const ativas = regras.filter((r) => r.is_active);

  // Prioriza regras específicas do personagem antes das regras gerais
  const especificas = ativas.filter((r) => {
    const filtro = normalizarTextoComparacao(r.character_filter ?? "");
    return filtro.length > 0 && charNorm.includes(filtro);
  });
  for (const regra of especificas) {
    if (comentarioCasaComRegra(textoComentario, regra)) {
      return regra;
    }
  }

  const gerais = ativas.filter((r) => !normalizarTextoComparacao(r.character_filter ?? ""));
  for (const regra of gerais) {
    if (comentarioCasaComRegra(textoComentario, regra)) {
      return regra;
    }
  }

  return null;
}

export interface ResultadoAutomacaoComentarios {
  orgsVerificadas: number;
  postsInspecionados: number;
  comentariosLidos: number;
  respostasPublicasEnviadas: number;
  dmsEnviadas: number;
  erros: number;
}

export async function processarAutomacaoComentariosSociais(
  admin: SupabaseClient,
  opcoes?: { orgId?: string; baseUrl?: string; maxCommentsPerRun?: number },
): Promise<ResultadoAutomacaoComentarios> {
  const baseUrlBruta = (opcoes?.baseUrl || process.env.NEXT_PUBLIC_APP_URL || "")
    .trim()
    .replace(/\/+$/, "");
  const baseUrlSegura = ehUrlPublicaSegura(baseUrlBruta) ? baseUrlBruta : "";
  let avisouUrlBaseInsegura = false;
  if (!baseUrlSegura && baseUrlBruta) {
    avisouUrlBaseInsegura = true;
    logger.warn(
      "[social-comment-automation] URL base insegura ou local detectada; links rastreaveis serao omitidos",
      { baseUrl: baseUrlBruta },
    );
  }

  const maxComentariosRodada = Math.max(
    1,
    Math.min(
      MAX_COMENTARIOS_PROCESSADOS_POR_RODADA,
      Math.floor(opcoes?.maxCommentsPerRun ?? MAX_COMENTARIOS_PROCESSADOS_POR_RODADA),
    ),
  );

  const orgsParadas = new Set(await idsDeOrgsParadas(admin));

  let regrasQuery = admin
    .from("social_comment_rules")
    .select("*")
    .eq("is_active", true)
    .order("created_at", { ascending: true });

  if (opcoes?.orgId) {
    regrasQuery = regrasQuery.eq("organization_id", opcoes.orgId);
  }

  const { data: regrasData, error: regrasErr } = await regrasQuery;
  if (regrasErr || !regrasData || regrasData.length === 0) {
    return {
      orgsVerificadas: 0,
      postsInspecionados: 0,
      comentariosLidos: 0,
      respostasPublicasEnviadas: 0,
      dmsEnviadas: 0,
      erros: 0,
    };
  }

  const regrasPorOrg = new Map<string, SocialCommentRuleRecord[]>();
  for (const row of regrasData as SocialCommentRuleRecord[]) {
    if (orgsParadas.has(row.organization_id)) continue;
    const lista = regrasPorOrg.get(row.organization_id) ?? [];
    lista.push(row);
    regrasPorOrg.set(row.organization_id, lista);
  }

  let orgsVerificadas = 0;
  let postsInspecionados = 0;
  let comentariosLidos = 0;
  let respostasPublicasEnviadas = 0;
  let dmsEnviadas = 0;
  let erros = 0;
  let comentariosProcessadosRodada = 0;
  let rateLimited = false;

  for (const [orgId, regrasDaOrg] of regrasPorOrg.entries()) {
    if (rateLimited || comentariosProcessadosRodada >= maxComentariosRodada) break;
    orgsVerificadas += 1;

    const { data: jobsData } = await admin
      .from("social_publish_jobs")
      .select(
        "id, video_id, platform, account_id, account_label, content_type, external_post_id, last_comment_sync_at",
      )
      .eq("organization_id", orgId)
      .eq("status", "published")
      .in("platform", ["instagram", "facebook"])
      .neq("content_type", "story")
      .not("external_post_id", "is", null)
      .order("last_comment_sync_at", { ascending: true, nullsFirst: true })
      .limit(MAX_JOBS_POR_RODADA);

    const jobs = (jobsData ?? []) as Array<{
      id: string;
      video_id: string;
      platform: string;
      account_id: string;
      account_label?: string | null;
      content_type: string | null;
      external_post_id: string | null;
    }>;
    if (jobs.length === 0) continue;

    const videoIds = [...new Set(jobs.map((j) => j.video_id))];
    const { data: videosData } = await admin
      .from("social_video_queue")
      .select("id, title, character_name, tracking_link_id")
      .eq("organization_id", orgId)
      .in("id", videoIds);

    const videosMap = new Map<
      string,
      { id: string; title: string; character_name: string; tracking_link_id: string | null }
    >();
    const candidateTrackingIds = new Set<string>();
    for (const v of (videosData ?? []) as Array<{
      id: string;
      title: string;
      character_name: string;
      tracking_link_id: string | null;
    }>) {
      videosMap.set(v.id, v);
      if (v.tracking_link_id) candidateTrackingIds.add(v.tracking_link_id);
    }
    for (const r of regrasDaOrg) {
      if (r.tracking_link_id) candidateTrackingIds.add(r.tracking_link_id);
    }

    const enabledTrackingLinks = new Set<string>();
    if (candidateTrackingIds.size > 0) {
      const { data: linksData } = await admin
        .from("ad_tracking_links")
        .select("id, enabled")
        .eq("organization_id", orgId)
        .in("id", [...candidateTrackingIds]);
      for (const link of (linksData ?? []) as Array<{ id: string; enabled: boolean }>) {
        if (link.enabled === true) {
          enabledTrackingLinks.add(link.id);
        }
      }
    }

    for (const job of jobs) {
      if (rateLimited || comentariosProcessadosRodada >= maxComentariosRodada) break;
      if (!job.external_post_id) continue;
      postsInspecionados += 1;
      const agoraIso = new Date().toISOString();

      try {
        const comentarios = await listarComentariosPostSocialCrm(admin, orgId, {
          postId: job.external_post_id,
          accountId: job.account_id,
          accountHandle: job.account_label ?? null,
          maxPages: MAX_PAGINAS_COMENTARIOS,
        });

        await admin
          .from("social_publish_jobs")
          .update({ last_comment_sync_at: agoraIso, updated_at: agoraIso })
          .eq("organization_id", orgId)
          .eq("id", job.id);

        const comentariosValidos = comentarios.filter(
          (c) => !c.isOwnReply && c.commentId && c.text.trim().length > 0,
        );

        comentariosLidos += comentariosValidos.length;
        if (comentariosValidos.length === 0) continue;

        const jaProcessados = new Set<string>();
        const commentIds = comentariosValidos.map((c) => c.commentId);
        for (let i = 0; i < commentIds.length; i += CHUNK_COMENTARIOS_DISPATCH) {
          const chunkIds = commentIds.slice(i, i + CHUNK_COMENTARIOS_DISPATCH);
          const { data: jaProcessadosData } = await admin
            .from("social_comment_dispatches")
            .select("external_comment_id")
            .eq("organization_id", orgId)
            .eq("platform", job.platform)
            .in("external_comment_id", chunkIds);

          for (const row of (jaProcessadosData ?? []) as Array<{ external_comment_id: string }>) {
            if (row.external_comment_id) {
              jaProcessados.add(row.external_comment_id);
            }
          }
        }

        const candidatos = comentariosValidos
          .filter((c) => !jaProcessados.has(c.commentId))
          .slice(0, MAX_COMENTARIOS_POR_POST);

        if (candidatos.length === 0) continue;

        const videoMeta = videosMap.get(job.video_id) ?? null;

        for (const comentario of candidatos) {
          if (rateLimited || comentariosProcessadosRodada >= maxComentariosRodada) break;
          if (jaProcessados.has(comentario.commentId)) continue;

          const regra = escolherRegraParaComentario(
            comentario.text,
            videoMeta?.character_name ?? null,
            regrasDaOrg,
          );
          if (!regra) continue;

          const trackingLinkIdEfetivo =
            videoMeta?.tracking_link_id ?? regra.tracking_link_id ?? null;

          let trackingUrl: string | null = null;
          if (trackingLinkIdEfetivo) {
            if (!baseUrlSegura) {
              if (!avisouUrlBaseInsegura) {
                avisouUrlBaseInsegura = true;
                logger.warn(
                  "[social-comment-automation] URL base publica ausente ou insegura; link rastreavel omitido da DM",
                  { orgId, videoId: job.video_id, trackingLinkId: trackingLinkIdEfetivo },
                );
              }
            } else if (!enabledTrackingLinks.has(trackingLinkIdEfetivo)) {
              logger.warn(
                "[social-comment-automation] link rastreavel desativado ou inexistente; omitido da DM",
                { orgId, videoId: job.video_id, trackingLinkId: trackingLinkIdEfetivo },
              );
            } else {
              trackingUrl = construirUrlLinkRastreavel(baseUrlSegura, trackingLinkIdEfetivo, {
                videoId: job.video_id,
                characterName: videoMeta?.character_name ?? null,
              });
            }
          }

          const textoDm = renderizarMensagemAutomacaoComentario(regra.dm_reply_template, {
            trackingUrl,
            authorName: comentario.authorName ?? comentario.authorHandle,
            characterName: videoMeta?.character_name ?? null,
            videoTitle: videoMeta?.title ?? null,
          });

          const textoPublico = renderizarMensagemAutomacaoComentario(
            regra.public_reply_template,
            {
              trackingUrl: null,
              authorName: comentario.authorName ?? comentario.authorHandle,
              characterName: videoMeta?.character_name ?? null,
              videoTitle: videoMeta?.title ?? null,
            },
          );

          // Claim atômico ANTES do envio para impedir spam duplicado (TOCTOU entre crons concorrentes).
          const { data: claimData, error: claimErr } = await admin
            .from("social_comment_dispatches")
            .insert({
              organization_id: orgId,
              rule_id: regra.id,
              video_id: job.video_id,
              platform: job.platform,
              account_id: job.account_id,
              external_post_id: job.external_post_id,
              external_comment_id: comentario.commentId,
              commenter_handle: comentario.authorHandle ?? comentario.authorName ?? null,
              comment_text: comentario.text.slice(0, 500),
              public_replied: false,
              dm_sent: false,
              error_message: null,
            })
            .select("id")
            .single();

          if (claimErr) {
            if (ehConflitoUnico(claimErr)) {
              jaProcessados.add(comentario.commentId);
              continue;
            }
            erros += 1;
            logger.warn("[social-comment-automation] falha ao reservar dispatch do comentario", {
              orgId,
              jobId: job.id,
              commentId: comentario.commentId,
              error: claimErr.message,
            });
            continue;
          }

          const claimId =
            claimData && typeof (claimData as { id?: unknown }).id === "string"
              ? (claimData as { id: string }).id
              : null;

          jaProcessados.add(comentario.commentId);
          comentariosProcessadosRodada += 1;

          let dmSent = false;
          let publicReplied = false;
          let errorMessage: string | null = null;
          let dmErro: unknown = null;
          let pubErro: unknown = null;

          if (textoDm && !rateLimited) {
            try {
              await enviarDmPrivadaDeComentarioCrm(admin, orgId, {
                postId: job.external_post_id,
                commentId: comentario.commentId,
                accountId: job.account_id,
                message: textoDm,
              });
              dmSent = true;
              dmsEnviadas += 1;
            } catch (dmErr) {
              dmErro = dmErr;
              errorMessage =
                dmErr instanceof Error ? dmErr.message : "Falha ao enviar mensagem privada.";
              erros += 1;
              if (ehErroRateLimit429(dmErr)) {
                rateLimited = true;
              }
            }
          }

          if (textoPublico && !rateLimited) {
            try {
              await responderComentarioPostSocialCrm(admin, orgId, {
                postId: job.external_post_id,
                accountId: job.account_id,
                commentId: comentario.commentId,
                message: textoPublico,
              });
              publicReplied = true;
              respostasPublicasEnviadas += 1;
            } catch (pubErr) {
              pubErro = pubErr;
              const msgPub =
                pubErr instanceof Error ? pubErr.message : "Falha ao responder comentário.";
              errorMessage = errorMessage ? `${errorMessage} | ${msgPub}` : msgPub;
              erros += 1;
              if (ehErroRateLimit429(pubErr)) {
                rateLimited = true;
              }
            }
          }

          const falhaTransitoriaTotal =
            !dmSent &&
            !publicReplied &&
            ((dmErro !== null && ehErroTransitorioComentario(dmErro)) ||
              (pubErro !== null && ehErroTransitorioComentario(pubErro)));

          if (falhaTransitoriaTotal) {
            // Libera o claim em falha transitória (429/5xx/timeout) para o próximo cron retentar sem perder o lead.
            if (claimId) {
              await admin
                .from("social_comment_dispatches")
                .delete()
                .eq("organization_id", orgId)
                .eq("id", claimId);
            } else {
              await admin
                .from("social_comment_dispatches")
                .delete()
                .eq("organization_id", orgId)
                .eq("platform", job.platform)
                .eq("external_comment_id", comentario.commentId);
            }
          } else {
            const payloadFinal = {
              public_replied: publicReplied,
              dm_sent: dmSent,
              error_message: errorMessage ? errorMessage.slice(0, 500) : null,
            };
            if (claimId) {
              await admin
                .from("social_comment_dispatches")
                .update(payloadFinal)
                .eq("organization_id", orgId)
                .eq("id", claimId);
            } else {
              await admin
                .from("social_comment_dispatches")
                .update(payloadFinal)
                .eq("organization_id", orgId)
                .eq("platform", job.platform)
                .eq("external_comment_id", comentario.commentId);
            }
          }

          if (dmSent || publicReplied) {
            await admin
              .from("social_comment_rules")
              .update({
                triggers_count: (regra.triggers_count ?? 0) + 1,
                last_triggered_at: agoraIso,
                updated_at: agoraIso,
              })
              .eq("organization_id", orgId)
              .eq("id", regra.id);
            regra.triggers_count = (regra.triggers_count ?? 0) + 1;
          }

          if (rateLimited) {
            logger.warn(
              "[social-comment-automation] circuit breaker 429 acionado; encerrando rodada imediatamente",
              { orgId, jobId: job.id, commentId: comentario.commentId },
            );
            break;
          }
        }
      } catch (err) {
        erros += 1;
        if (ehErroRateLimit429(err)) {
          rateLimited = true;
          logger.warn(
            "[social-comment-automation] circuit breaker 429 acionado na listagem de comentarios; encerrando rodada",
            { orgId, jobId: job.id },
          );
          break;
        }
        logger.warn("[social-comment-automation] falha ao sincronizar comentarios do post", {
          orgId,
          jobId: job.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return {
    orgsVerificadas,
    postsInspecionados,
    comentariosLidos,
    respostasPublicasEnviadas,
    dmsEnviadas,
    erros,
  };
}
