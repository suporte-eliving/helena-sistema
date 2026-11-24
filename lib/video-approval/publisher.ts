import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  consultarStatusPostCrm,
  publicarMidiaCanaisSociaisCrm,
  type AlvoPublicacaoSocialCrm,
} from "@/lib/channels/social/publicacao";
import { dispararAlertaOperacionalParaEquipe } from "@/lib/escalacao/alerta-operacional-equipe";
import { logger } from "@/lib/logger";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";

import { construirUrlLinkRastreavel, ehUrlPublicaSegura } from "./comment-automation";
import { baixarArquivoDriveParaTemporario } from "./google-drive";
import { resolverContasDestino } from "./schedule";
import {
  BUCKET_MIDIA_SOCIAL,
  DEFAULT_COVER_TIMESTAMP_MS,
  MAX_SOCIAL_VIDEO_BYTES,
  resolverPlacementDoAlvo,
  tiktokOptionsSchema,
  videoTargetAccountSchema,
  type SocialPublishJobRecord,
  type VideoTargetAccount,
  type VideoTikTokOptions,
} from "./types";

const BUCKET_FALLBACK_LEGADO = "whatsapp-media";
const SIGNED_URL_TTL_SECONDS = 7200;
const MAX_RETRIES = 3;
const BACKOFF_MINUTOS = [15, 30, 60] as const;
const LIMITE_PADRAO_CRON = 2;
const LIMITE_POLLING_JOBS = 25;
const STALE_PUBLISHING_MS = 10 * 60_000;
const MAX_SUBMITTED_AGE_MS = 2 * 60 * 60_000;
const MAX_CONCORRENCIA_UPLOAD_PESADO = 1;
const MAX_FALLBACK_BUFFER_UPLOAD_BYTES = 50 * 1024 * 1024;

let bucketSocialGarantido = false;
let uploadsPesadosAtivos = 0;
const filaEsperaUploadPesado: Array<() => void> = [];

async function comTravaUploadPesado<T>(fn: () => Promise<T>): Promise<T> {
  if (uploadsPesadosAtivos < MAX_CONCORRENCIA_UPLOAD_PESADO) {
    uploadsPesadosAtivos += 1;
  } else {
    await new Promise<void>((resolve) => {
      filaEsperaUploadPesado.push(resolve);
    });
  }
  try {
    return await fn();
  } finally {
    const proximo = filaEsperaUploadPesado.shift();
    if (proximo) {
      proximo();
    } else {
      uploadsPesadosAtivos -= 1;
    }
  }
}

function formatarListaInPostgrest(ids: ReadonlySet<string>): string {
  return `(${[...ids].map((id) => id.trim()).filter(Boolean).join(",")})`;
}

function ehErroIncompatibilidadeStream(erro: unknown): boolean {
  const msg = erro instanceof Error ? erro.message : String(erro ?? "");
  return /duplex|readablestream|stream.*not supported|err_invalid_arg_type/i.test(msg);
}

async function fecharReadStream(stream: fs.ReadStream): Promise<void> {
  if (stream.destroyed || stream.closed) return;
  await new Promise<void>((resolve) => {
    stream.once("close", () => resolve());
    stream.destroy();
  });
}

async function subirArquivoTemporarioParaStorage(
  admin: SupabaseClient,
  bucketAlvo: string,
  storagePath: string,
  filePath: string,
  contentType: string,
  sizeBytes: number,
): Promise<void> {
  const nodeStream = fs.createReadStream(filePath);
  const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;

  try {
    const { error: uploadErr } = await admin.storage
      .from(bucketAlvo)
      .upload(storagePath, webStream, {
        contentType,
        upsert: true,
        duplex: "half",
      });

    if (uploadErr) {
      if (
        sizeBytes <= MAX_FALLBACK_BUFFER_UPLOAD_BYTES &&
        ehErroIncompatibilidadeStream(uploadErr.message)
      ) {
        await fecharReadStream(nodeStream);
        const buf = await fsp.readFile(filePath);
        const { error: fallbackErr } = await admin.storage
          .from(bucketAlvo)
          .upload(storagePath, buf, {
            contentType,
            upsert: true,
          });
        if (fallbackErr) {
          throw new Error(
            `Falha ao subir vídeo temporário para o storage: ${fallbackErr.message}`,
          );
        }
        return;
      }
      throw new Error(`Falha ao subir vídeo temporário para o storage: ${uploadErr.message}`);
    }
  } catch (erro) {
    if (
      sizeBytes <= MAX_FALLBACK_BUFFER_UPLOAD_BYTES &&
      ehErroIncompatibilidadeStream(erro)
    ) {
      await fecharReadStream(nodeStream);
      const buf = await fsp.readFile(filePath);
      const { error: fallbackErr } = await admin.storage
        .from(bucketAlvo)
        .upload(storagePath, buf, {
          contentType,
          upsert: true,
        });
      if (fallbackErr) {
        throw new Error(`Falha ao subir vídeo temporário para o storage: ${fallbackErr.message}`);
      }
      return;
    }
    throw erro;
  } finally {
    await fecharReadStream(nodeStream);
  }
}

export async function garantirBucketMidiaSocial(admin: SupabaseClient): Promise<string> {
  if (bucketSocialGarantido) return BUCKET_MIDIA_SOCIAL;
  try {
    const { data: existente } = await admin.storage.getBucket(BUCKET_MIDIA_SOCIAL);
    if (existente) {
      bucketSocialGarantido = true;
      return BUCKET_MIDIA_SOCIAL;
    }
    const { error: createErr } = await admin.storage.createBucket(BUCKET_MIDIA_SOCIAL, {
      public: false,
      fileSizeLimit: MAX_SOCIAL_VIDEO_BYTES,
      allowedMimeTypes: ["video/*", "image/*"],
    });
    if (!createErr || createErr.message.toLowerCase().includes("already exists")) {
      bucketSocialGarantido = true;
      return BUCKET_MIDIA_SOCIAL;
    }
  } catch {
    // Recai no bucket legado caso a instância de storage bloqueie criação dinâmica
  }
  return BUCKET_FALLBACK_LEGADO;
}

interface VideoQueueDbRow {
  id: string;
  organization_id: string;
  drive_file_id: string;
  drive_file_name: string;
  character_name: string;
  title: string;
  caption_instagram: string;
  caption_tiktok: string;
  status: string;
  publish_mode: string;
  target_accounts: unknown;
  tiktok_options: unknown;
  cover_timestamp_ms?: number | null;
  tracking_link_id?: string | null;
  scheduled_for: string | null;
  retry_count: number;
  next_retry_at: string | null;
}

interface DriveSourceConfigRow {
  default_targets: unknown;
  character_targets: unknown;
  default_tiktok_options: unknown;
  default_cover_timestamp_ms?: number | null;
  auto_append_tracking_link?: boolean | null;
}

interface PublishJobDbRow extends SocialPublishJobRecord {
  organization_id: string;
}

export interface ResultadoPublicacaoVideo {
  ok: boolean;
  status: "published" | "publishing" | "failed" | "skipped";
  videoId: string;
  error?: string;
}

export interface ResultadoProcessamentoFila {
  processados: number;
  publicados: number;
  falhas: number;
  statusAtualizados: number;
  alertasGradeBaixa?: number;
}

function caminhoStorageTemporario(orgId: string, videoId: string): string {
  return `${orgId}/video-approval/${videoId}.mp4`;
}

function parseTargetAccounts(raw: unknown): VideoTargetAccount[] {
  if (!Array.isArray(raw)) return [];
  const validos: VideoTargetAccount[] = [];
  for (const item of raw) {
    const parsed = videoTargetAccountSchema.safeParse(item);
    if (parsed.success) {
      validos.push(parsed.data);
    }
  }
  return validos;
}

function parseCharacterTargets(raw: unknown): Record<string, VideoTargetAccount[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const resultado: Record<string, VideoTargetAccount[]> = {};
  for (const [chave, valor] of Object.entries(raw as Record<string, unknown>)) {
    const contas = parseTargetAccounts(valor);
    if (contas.length > 0) {
      resultado[chave] = contas;
    }
  }
  return resultado;
}

function parseTikTokOptions(defaultRaw: unknown, itemRaw: unknown): VideoTikTokOptions {
  const baseObj =
    defaultRaw && typeof defaultRaw === "object" && !Array.isArray(defaultRaw)
      ? (defaultRaw as Record<string, unknown>)
      : {};
  const itemObj =
    itemRaw && typeof itemRaw === "object" && !Array.isArray(itemRaw)
      ? (itemRaw as Record<string, unknown>)
      : {};
  const parsed = tiktokOptionsSchema.safeParse({ ...baseObj, ...itemObj });
  return parsed.success ? parsed.data : tiktokOptionsSchema.parse({});
}

function normalizarStatusJob(
  statusBruto: string,
  erro: string | null,
): "published" | "submitted" | "failed" {
  const s = statusBruto.trim().toLowerCase();
  if (erro || s === "failed" || s === "error" || s === "rejected" || s === "cancelled") {
    return "failed";
  }
  if (s === "published" || s === "completed" || s === "succeeded" || s === "success") {
    return "published";
  }
  return "submitted";
}

function calcularProximoRetry(retryAtual: number, agora: Date): {
  retryCount: number;
  nextRetryAt: string | null;
} {
  const novoRetry = retryAtual + 1;
  if (novoRetry >= MAX_RETRIES) {
    return { retryCount: novoRetry, nextRetryAt: null };
  }
  const atrasoMin = BACKOFF_MINUTOS[Math.min(retryAtual, BACKOFF_MINUTOS.length - 1)] ?? 60;
  return {
    retryCount: novoRetry,
    nextRetryAt: new Date(agora.getTime() + atrasoMin * 60_000).toISOString(),
  };
}

async function limparArquivoTemporario(
  admin: SupabaseClient,
  orgId: string,
  videoId: string,
): Promise<void> {
  const path = caminhoStorageTemporario(orgId, videoId);
  try {
    await Promise.allSettled([
      admin.storage.from(BUCKET_MIDIA_SOCIAL).remove([path]),
      admin.storage.from(BUCKET_FALLBACK_LEGADO).remove([path]),
    ]);
  } catch (erro) {
    logger.warn("[video-approval-publisher] falha ao limpar arquivo temporário", {
      orgId,
      videoId,
      error: erro instanceof Error ? erro.message : String(erro),
    });
  }
}

/**
 * Publica um vídeo da fila nas contas destino (Instagram/TikTok/etc.) com claim atômico,
 * idempotência por destino em `social_publish_jobs` e download/upload sob demanda.
 */
export async function publicarVideoDaFila(
  admin: SupabaseClient,
  orgId: string,
  videoId: string,
): Promise<ResultadoPublicacaoVideo> {
  const agora = new Date();
  const agoraIso = agora.toISOString();

  const { data: videoData, error: videoErr } = await admin
    .from("social_video_queue")
    .select(
      "id, organization_id, drive_file_id, drive_file_name, character_name, title, caption_instagram, caption_tiktok, status, publish_mode, target_accounts, tiktok_options, cover_timestamp_ms, tracking_link_id, scheduled_for, retry_count, next_retry_at",
    )
    .eq("id", videoId)
    .eq("organization_id", orgId)
    .maybeSingle();

  if (videoErr || !videoData) {
    return {
      ok: false,
      status: "skipped",
      videoId,
      error: videoErr?.message ?? "Vídeo não encontrado na fila.",
    };
  }

  const video = videoData as VideoQueueDbRow;

  const { data: fonteData } = await admin
    .from("social_drive_sources")
    .select(
      "default_targets, character_targets, default_tiktok_options, default_cover_timestamp_ms, auto_append_tracking_link",
    )
    .eq("organization_id", orgId)
    .maybeSingle();

  const fonte = (fonteData as DriveSourceConfigRow | null) ?? null;

  const contasDestino = resolverContasDestino(
    {
      character_name: video.character_name,
      target_accounts: parseTargetAccounts(video.target_accounts),
    },
    {
      defaultTargets: parseTargetAccounts(fonte?.default_targets),
      characterTargets: parseCharacterTargets(fonte?.character_targets),
    },
  );

  if (contasDestino.length === 0) {
    const mensagem = "Selecione ao menos uma conta Instagram ou TikTok.";
    await admin
      .from("social_video_queue")
      .update({
        status: "failed",
        last_error: mensagem,
        next_retry_at: null,
        updated_at: agoraIso,
      })
      .eq("id", videoId)
      .eq("organization_id", orgId);
    return { ok: false, status: "failed", videoId, error: mensagem };
  }

  // Claim atômico para evitar publicação duplicada entre cron e clique manual.
  const { data: claimed, error: claimErr } = await admin
    .from("social_video_queue")
    .update({
      status: "publishing",
      last_error: null,
      updated_at: agoraIso,
    })
    .eq("id", videoId)
    .eq("organization_id", orgId)
    .in("status", ["approved", "scheduled", "failed"])
    .select("id")
    .maybeSingle();

  if (claimErr || !claimed) {
    return { ok: false, status: "skipped", videoId };
  }

  // Garante linhas idempotentes em social_publish_jobs para cada conta + formato destino (reel, story, video...).
  const chaveJob = (platform: string, accountId: string, contentType?: string | null): string =>
    `${platform.toLowerCase()}:${accountId.trim()}:${(contentType || (platform === "instagram" || platform === "facebook" ? "reel" : "video")).toLowerCase()}`;

  const jobsSeed = contasDestino.map((conta) => {
    const contentType = resolverPlacementDoAlvo(conta);
    return {
      organization_id: orgId,
      video_id: videoId,
      platform: conta.platform,
      account_id: conta.accountId,
      account_label: conta.label ?? null,
      content_type: contentType,
      status: "queued" as const,
      updated_at: agoraIso,
    };
  });

  const { error: upsertJobsErr } = await admin
    .from("social_publish_jobs")
    .upsert(jobsSeed, {
      onConflict: "organization_id,video_id,platform,account_id,content_type",
      ignoreDuplicates: true,
    });

  if (upsertJobsErr) {
    const { retryCount, nextRetryAt } = calcularProximoRetry(video.retry_count ?? 0, agora);
    await admin
      .from("social_video_queue")
      .update({
        status: "failed",
        last_error: `Falha ao preparar destinos de publicação: ${upsertJobsErr.message}`,
        retry_count: retryCount,
        next_retry_at: nextRetryAt,
        updated_at: agoraIso,
      })
      .eq("id", videoId)
      .eq("organization_id", orgId);
    return { ok: false, status: "failed", videoId, error: upsertJobsErr.message };
  }

  const { data: jobsAtuaisData, error: jobsErr } = await admin
    .from("social_publish_jobs")
    .select(
      "id, organization_id, video_id, platform, account_id, account_label, content_type, status, external_post_id, permalink, error_message, attempts, submitted_at, published_at",
    )
    .eq("organization_id", orgId)
    .eq("video_id", videoId);

  if (jobsErr) {
    const { retryCount, nextRetryAt } = calcularProximoRetry(video.retry_count ?? 0, agora);
    await admin
      .from("social_video_queue")
      .update({
        status: "failed",
        last_error: `Falha ao consultar jobs de publicação: ${jobsErr.message}`,
        retry_count: retryCount,
        next_retry_at: nextRetryAt,
        updated_at: agoraIso,
      })
      .eq("id", videoId)
      .eq("organization_id", orgId);
    return { ok: false, status: "failed", videoId, error: jobsErr.message };
  }

  const jobsAtuais = (jobsAtuaisData ?? []) as PublishJobDbRow[];
  const mapaJobs = new Map<string, PublishJobDbRow>();
  for (const job of jobsAtuais) {
    mapaJobs.set(chaveJob(job.platform, job.account_id, job.content_type), job);
  }

  // Pula destinos que já foram submetidos ou publicados (idempotência absoluta por conta + formato).
  const destinosPendentes = contasDestino.filter((conta) => {
    const job = mapaJobs.get(
      chaveJob(conta.platform, conta.accountId, resolverPlacementDoAlvo(conta)),
    );
    return !job || (job.status !== "submitted" && job.status !== "published");
  });

  if (destinosPendentes.length === 0) {
    const todosPublicados =
      jobsAtuais.length > 0 && jobsAtuais.every((job) => job.status === "published");
    if (todosPublicados) {
      await admin
        .from("social_video_queue")
        .update({
          status: "published",
          published_at: agoraIso,
          last_error: null,
          next_retry_at: null,
          updated_at: agoraIso,
        })
        .eq("id", videoId)
        .eq("organization_id", orgId);
      await limparArquivoTemporario(admin, orgId, videoId);
      return { ok: true, status: "published", videoId };
    }
    return { ok: true, status: "publishing", videoId };
  }

  for (const conta of destinosPendentes) {
    const job = mapaJobs.get(
      chaveJob(conta.platform, conta.accountId, resolverPlacementDoAlvo(conta)),
    );
    if (!job) continue;
    await admin
      .from("social_publish_jobs")
      .update({
        status: "submitting",
        attempts: (job.attempts ?? 0) + 1,
        error_message: null,
        updated_at: agoraIso,
      })
      .eq("id", job.id)
      .eq("organization_id", orgId);
  }

  const storagePath = caminhoStorageTemporario(orgId, videoId);
  let signedUrl: string;

  try {
    const bucketAlvo = await garantirBucketMidiaSocial(admin);
    const limiteBytes =
      bucketAlvo === BUCKET_MIDIA_SOCIAL ? MAX_SOCIAL_VIDEO_BYTES : MAX_MEDIA_BYTES;

    signedUrl = await comTravaUploadPesado(async () => {
      const arquivoTemp = await baixarArquivoDriveParaTemporario(
        admin,
        orgId,
        video.drive_file_id,
        limiteBytes,
      );

      try {
        await subirArquivoTemporarioParaStorage(
          admin,
          bucketAlvo,
          storagePath,
          arquivoTemp.filePath,
          arquivoTemp.contentType || "video/mp4",
          arquivoTemp.sizeBytes,
        );
      } finally {
        await arquivoTemp.cleanup();
      }

      const { data: signedData, error: signedErr } = await admin.storage
        .from(bucketAlvo)
        .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);

      if (signedErr || !signedData?.signedUrl) {
        throw new Error(
          `Falha ao gerar URL assinada do vídeo: ${signedErr?.message ?? "URL vazia"}`,
        );
      }

      return signedData.signedUrl;
    });
  } catch (erro) {
    const mensagem =
      erro instanceof Error ? erro.message : "Falha ao preparar arquivo de vídeo para envio.";

    for (const conta of destinosPendentes) {
      const job = mapaJobs.get(
        chaveJob(conta.platform, conta.accountId, resolverPlacementDoAlvo(conta)),
      );
      if (!job) continue;
      await admin
        .from("social_publish_jobs")
        .update({
          status: "failed",
          error_message: mensagem.slice(0, 500),
          updated_at: new Date().toISOString(),
        })
        .eq("id", job.id)
        .eq("organization_id", orgId);
    }

    const { retryCount, nextRetryAt } = calcularProximoRetry(video.retry_count ?? 0, new Date());
    await admin
      .from("social_video_queue")
      .update({
        status: "failed",
        last_error: mensagem.slice(0, 500),
        retry_count: retryCount,
        next_retry_at: nextRetryAt,
        updated_at: new Date().toISOString(),
      })
      .eq("id", videoId)
      .eq("organization_id", orgId);

    await limparArquivoTemporario(admin, orgId, videoId);
    return { ok: false, status: "failed", videoId, error: mensagem };
  }

  const opcoesTikTok = parseTikTokOptions(fonte?.default_tiktok_options, video.tiktok_options);
  const coverTimestampMs =
    typeof video.cover_timestamp_ms === "number" && Number.isFinite(video.cover_timestamp_ms)
      ? Math.max(0, Math.round(video.cover_timestamp_ms))
      : typeof fonte?.default_cover_timestamp_ms === "number" &&
          Number.isFinite(fonte.default_cover_timestamp_ms)
        ? Math.max(0, Math.round(fonte.default_cover_timestamp_ms))
        : DEFAULT_COVER_TIMESTAMP_MS;

  const baseLegendaIg = video.caption_instagram.trim() || video.title.trim();
  const baseLegendaTt = video.caption_tiktok.trim() || baseLegendaIg;

  const deveAnexarLink = fonte?.auto_append_tracking_link !== false;
  const appBaseUrl = (process.env.NEXT_PUBLIC_APP_URL || "").trim();
  let urlRastreio: string | null = null;
  if (deveAnexarLink && video.tracking_link_id) {
    if (!ehUrlPublicaSegura(appBaseUrl)) {
      logger.warn(
        "[video-approval-publisher] NEXT_PUBLIC_APP_URL ausente ou insegura; link rastreavel omitido da legenda",
        { orgId, videoId, appBaseUrl: appBaseUrl || null },
      );
    } else {
      const { data: trackingLinkRow, error: trackingLinkErr } = await admin
        .from("ad_tracking_links")
        .select("id, enabled")
        .eq("organization_id", orgId)
        .eq("id", video.tracking_link_id)
        .maybeSingle();

      if (trackingLinkErr) {
        logger.warn("[video-approval-publisher] falha ao verificar status do link rastreavel", {
          orgId,
          videoId,
          trackingLinkId: video.tracking_link_id,
          error: trackingLinkErr.message,
        });
      } else if (
        trackingLinkRow &&
        (trackingLinkRow as { enabled?: unknown }).enabled === true
      ) {
        urlRastreio = construirUrlLinkRastreavel(appBaseUrl, video.tracking_link_id, {
          videoId: video.id,
          characterName: video.character_name,
        });
      } else {
        logger.warn(
          "[video-approval-publisher] link rastreavel desativado ou inexistente; omitido da legenda",
          { orgId, videoId, trackingLinkId: video.tracking_link_id },
        );
      }
    }
  }

  const anexarSeAusente = (texto: string, url: string | null): string => {
    if (!url || texto.includes("/api/v1/rastreio/")) return texto;
    const sufixo = `\n\n👉 Fale agora: ${url}`;
    return texto.length + sufixo.length <= 2200 ? `${texto}${sufixo}` : texto;
  };

  // No Instagram Reels links na legenda não são clicáveis (o Comment-to-DM envia o link clicável no Direct);
  // no Facebook e TikTok anexamos o link rastreável se couber nos 2200 caracteres.
  const legendaInstagram = baseLegendaIg;
  const legendaFacebook = anexarSeAusente(baseLegendaIg, urlRastreio);
  const legendaTiktok = anexarSeAusente(baseLegendaTt, urlRastreio);
  const conteudoPrincipal = legendaInstagram || legendaTiktok || video.title.trim();

  const alvosCrm: AlvoPublicacaoSocialCrm[] = destinosPendentes.map((conta) => {
    const placement = resolverPlacementDoAlvo(conta);
    return {
      platform: conta.platform,
      accountId: conta.accountId,
      contentType: placement,
      ...(placement !== "story" ? { coverTimestampMs } : {}),
      ...(placement === "reel" &&
      (conta.platform === "instagram" || conta.platform === "facebook")
        ? { shareToFeed: conta.shareToFeed ?? true }
        : {}),
      ...(conta.platform === "instagram"
        ? {
            instagramContentType:
              placement === "story" || placement === "feed" ? placement : "reel",
          }
        : {}),
      ...(conta.platform === "tiktok" ? { tiktok: opcoesTikTok } : {}),
      ...(conta.platform === "youtube" ? { youtubeTitle: video.title.trim() } : {}),
    };
  });

  try {
    const resultado = await publicarMidiaCanaisSociaisCrm(admin, orgId, {
      content: conteudoPrincipal,
      captionsByPlatform: {
        instagram: legendaInstagram,
        facebook: legendaFacebook,
        tiktok: legendaTiktok,
      },
      mediaItems: [{ type: "video", url: signedUrl }],
      targets: alvosCrm,
    });

    const agoraPosEnvio = new Date().toISOString();

    for (const conta of destinosPendentes) {
      const placement = resolverPlacementDoAlvo(conta);
      const resAlvo =
        resultado.results.find(
          (r) =>
            r.platform === conta.platform &&
            r.accountId === conta.accountId &&
            (r.contentType ?? placement) === placement,
        ) ??
        resultado.results.find(
          (r) => r.platform === conta.platform && r.accountId === conta.accountId,
        ) ??
        null;

      const statusJob = resAlvo
        ? normalizarStatusJob(resAlvo.status, resAlvo.error)
        : resultado.ok
          ? "submitted"
          : "failed";

      const postId = resAlvo?.postId ?? resultado.postId ?? null;
      const erroMsg = resAlvo?.error ?? (statusJob === "failed" ? "Falha ao publicar no destino." : null);

      await admin
        .from("social_publish_jobs")
        .update({
          status: statusJob,
          external_post_id: postId,
          permalink: resAlvo?.permalink ?? null,
          error_message: erroMsg ? erroMsg.slice(0, 500) : null,
          submitted_at: resultado.submittedAt,
          published_at: statusJob === "published" ? agoraPosEnvio : null,
          updated_at: agoraPosEnvio,
        })
        .eq("organization_id", orgId)
        .eq("video_id", videoId)
        .eq("platform", conta.platform)
        .eq("account_id", conta.accountId)
        .eq("content_type", placement);
    }
  } catch (erro) {
    const mensagem =
      erro instanceof Error ? erro.message : "Erro ao enviar publicação para os canais sociais.";
    const agoraErro = new Date().toISOString();

    for (const conta of destinosPendentes) {
      const placement = resolverPlacementDoAlvo(conta);
      await admin
        .from("social_publish_jobs")
        .update({
          status: "failed",
          error_message: mensagem.slice(0, 500),
          updated_at: agoraErro,
        })
        .eq("organization_id", orgId)
        .eq("video_id", videoId)
        .eq("platform", conta.platform)
        .eq("account_id", conta.accountId)
        .eq("content_type", placement);
    }
  }

  // Reavalia o estado consolidado de todos os jobs do vídeo.
  const { data: jobsFinaisData } = await admin
    .from("social_publish_jobs")
    .select("status, error_message")
    .eq("organization_id", orgId)
    .eq("video_id", videoId);

  const jobsFinais = (jobsFinaisData ?? []) as Array<{ status: string; error_message: string | null }>;
  const agoraFinal = new Date();
  const agoraFinalIso = agoraFinal.toISOString();

  const todosPublicados =
    jobsFinais.length > 0 && jobsFinais.every((j) => j.status === "published");
  const algumEmProcessamento = jobsFinais.some(
    (j) => j.status === "submitted" || j.status === "submitting",
  );
  const primeiroErro =
    jobsFinais.find((j) => j.error_message)?.error_message ??
    "Falha ao publicar vídeo nos canais selecionados.";

  if (todosPublicados) {
    await admin
      .from("social_video_queue")
      .update({
        status: "published",
        published_at: agoraFinalIso,
        last_error: null,
        next_retry_at: null,
        updated_at: agoraFinalIso,
      })
      .eq("id", videoId)
      .eq("organization_id", orgId);

    await limparArquivoTemporario(admin, orgId, videoId);
    return { ok: true, status: "published", videoId };
  }

  if (algumEmProcessamento) {
    await admin
      .from("social_video_queue")
      .update({
        status: "publishing",
        last_error: jobsFinais.some((j) => j.status === "failed") ? primeiroErro.slice(0, 500) : null,
        updated_at: agoraFinalIso,
      })
      .eq("id", videoId)
      .eq("organization_id", orgId);

    return { ok: true, status: "publishing", videoId };
  }

  const { retryCount, nextRetryAt } = calcularProximoRetry(video.retry_count ?? 0, agoraFinal);
  await admin
    .from("social_video_queue")
    .update({
      status: "failed",
      last_error: primeiroErro.slice(0, 500),
      retry_count: retryCount,
      next_retry_at: nextRetryAt,
      updated_at: agoraFinalIso,
    })
    .eq("id", videoId)
    .eq("organization_id", orgId);

  await limparArquivoTemporario(admin, orgId, videoId);
  return { ok: false, status: "failed", videoId, error: primeiroErro };
}

/**
 * Processa publicações vencidas na fila e faz polling de jobs `submitted` para
 * concluir publicações assíncronas e limpar temporários do storage.
 */
export async function processarPublicacoesPendentes(
  admin: SupabaseClient,
  opcoes?: { orgId?: string; limite?: number },
): Promise<ResultadoProcessamentoFila> {
  const limite = Math.max(1, Math.min(20, Math.floor(opcoes?.limite ?? LIMITE_PADRAO_CRON)));
  const agora = new Date();
  const agoraIso = agora.toISOString();
  const limiteTravadoIso = new Date(agora.getTime() - STALE_PUBLISHING_MS).toISOString();
  const limiteSubmittedIso = new Date(agora.getTime() - MAX_SUBMITTED_AGE_MS).toISOString();
  const orgsParadas = new Set(await idsDeOrgsParadas(admin));
  const filtroOrgsParadas =
    !opcoes?.orgId && orgsParadas.size > 0 ? formatarListaInPostgrest(orgsParadas) : null;

  const expirouSubmitted = (
    timestamps: readonly (string | null | undefined)[],
  ): boolean => {
    for (const ts of timestamps) {
      if (!ts) continue;
      const ms = Date.parse(ts);
      if (Number.isFinite(ms)) {
        return agora.getTime() - ms >= MAX_SUBMITTED_AGE_MS;
      }
    }
    return false;
  };

  let processados = 0;
  let publicados = 0;
  let falhas = 0;
  let statusAtualizados = 0;

  // Recupera vídeos presos em `publishing` há mais de 10 min sem job `submitted` ativo
  // (e expira jobs `submitted` travados há >= 2h, com ou sem `external_post_id`).
  let queryTravados = admin
    .from("social_video_queue")
    .select("id, organization_id, retry_count, updated_at")
    .eq("status", "publishing")
    .lte("updated_at", limiteTravadoIso)
    .limit(20);

  if (opcoes?.orgId) {
    queryTravados = queryTravados.eq("organization_id", opcoes.orgId);
  }

  const { data: travadosData } = await queryTravados;
  if (Array.isArray(travadosData) && travadosData.length > 0) {
    for (const travado of travadosData as Array<{
      id: string;
      organization_id: string;
      retry_count: number;
      updated_at?: string | null;
    }>) {
      const { data: jobsTravados } = await admin
        .from("social_publish_jobs")
        .select("id, status, external_post_id, submitted_at, created_at, updated_at")
        .eq("organization_id", travado.organization_id)
        .eq("video_id", travado.id);

      const listaJobs = (jobsTravados ?? []) as Array<{
        id: string;
        status: string;
        external_post_id: string | null;
        submitted_at?: string | null;
        created_at?: string | null;
        updated_at?: string | null;
      }>;

      const idsExpirados = new Set<string>();
      let motivoFalha =
        "Tempo limite excedido durante o envio. Reagendado para nova tentativa.";

      for (const job of listaJobs) {
        if (job.status !== "submitted") continue;
        const jobExpirou = expirouSubmitted([
          job.submitted_at,
          job.created_at,
          job.updated_at,
          travado.updated_at,
        ]);
        if (!jobExpirou) continue;

        idsExpirados.add(job.id);
        const msgJob = !job.external_post_id
          ? "Publicação sem identificador externo excedeu o tempo limite máximo de confirmação (2h)."
          : "Publicação no provedor social excedeu o tempo limite máximo de confirmação (2h).";
        motivoFalha = msgJob;

        await admin
          .from("social_publish_jobs")
          .update({
            status: "failed",
            error_message: msgJob,
            updated_at: agoraIso,
          })
          .eq("id", job.id)
          .eq("organization_id", travado.organization_id);
        statusAtualizados += 1;
      }

      const temSubmittedAtivo = listaJobs.some(
        (j) => j.status === "submitted" && !idsExpirados.has(j.id),
      );
      if (temSubmittedAtivo) continue;

      for (const job of listaJobs) {
        if (job.status === "submitting" || job.status === "queued") {
          await admin
            .from("social_publish_jobs")
            .update({
              status: "failed",
              error_message: motivoFalha,
              updated_at: agoraIso,
            })
            .eq("id", job.id)
            .eq("organization_id", travado.organization_id);
        }
      }

      const { retryCount, nextRetryAt } = calcularProximoRetry(travado.retry_count ?? 0, agora);
      await admin
        .from("social_video_queue")
        .update({
          status: "failed",
          last_error: motivoFalha,
          retry_count: retryCount,
          next_retry_at: nextRetryAt,
          updated_at: agoraIso,
        })
        .eq("id", travado.id)
        .eq("organization_id", travado.organization_id)
        .eq("status", "publishing");

      await limparArquivoTemporario(admin, travado.organization_id, travado.id);
      falhas += 1;
    }
  }

  let queryVencidos = admin
    .from("social_video_queue")
    .select("id, organization_id")
    .in("status", ["approved", "scheduled"])
    .or(`publish_mode.eq.immediate,scheduled_for.lte.${agoraIso}`)
    .order("scheduled_for", { ascending: true, nullsFirst: true })
    .order("created_at", { ascending: true })
    .limit(limite);

  if (opcoes?.orgId) {
    queryVencidos = queryVencidos.eq("organization_id", opcoes.orgId);
  } else if (filtroOrgsParadas) {
    queryVencidos = queryVencidos.not("organization_id", "in", filtroOrgsParadas);
  }

  const { data: vencidosData, error: vencidosErr } = await queryVencidos;
  if (vencidosErr) {
    logger.warn("[video-approval-publisher] falha ao buscar vídeos vencidos", {
      error: vencidosErr.message,
    });
  }

  const fila: Array<{ id: string; organization_id: string }> = [
    ...((vencidosData ?? []) as Array<{ id: string; organization_id: string }>),
  ];

  const restante = limite - fila.length;
  if (restante > 0) {
    let queryRetries = admin
      .from("social_video_queue")
      .select("id, organization_id")
      .eq("status", "failed")
      .lt("retry_count", MAX_RETRIES)
      .lte("next_retry_at", agoraIso)
      .order("next_retry_at", { ascending: true })
      .limit(restante);

    if (opcoes?.orgId) {
      queryRetries = queryRetries.eq("organization_id", opcoes.orgId);
    } else if (filtroOrgsParadas) {
      queryRetries = queryRetries.not("organization_id", "in", filtroOrgsParadas);
    }

    const { data: retriesData, error: retriesErr } = await queryRetries;
    if (retriesErr) {
      logger.warn("[video-approval-publisher] falha ao buscar vídeos para retentativa", {
        error: retriesErr.message,
      });
    } else if (retriesData) {
      const vistos = new Set(fila.map((v) => v.id));
      for (const item of retriesData as Array<{ id: string; organization_id: string }>) {
        if (!vistos.has(item.id)) {
          vistos.add(item.id);
          fila.push(item);
        }
      }
    }
  }

  for (const item of fila) {
    if (orgsParadas.has(item.organization_id)) continue;
    const res = await publicarVideoDaFila(admin, item.organization_id, item.id);
    if (res.status === "skipped") continue;
    processados += 1;
    if (res.status === "published") publicados += 1;
    if (res.status === "failed") falhas += 1;
  }

  const videosAfetados = new Map<string, { orgId: string; videoId: string }>();

  // Expira jobs `submitted` órfãos (sem `external_post_id`) que já passaram do limite máximo de 2h.
  let queryJobsSemPostId = admin
    .from("social_publish_jobs")
    .select("id, organization_id, video_id, submitted_at, created_at, updated_at")
    .eq("status", "submitted")
    .is("external_post_id", null)
    .lte("updated_at", limiteSubmittedIso)
    .limit(LIMITE_POLLING_JOBS);

  if (opcoes?.orgId) {
    queryJobsSemPostId = queryJobsSemPostId.eq("organization_id", opcoes.orgId);
  } else if (filtroOrgsParadas) {
    queryJobsSemPostId = queryJobsSemPostId.not("organization_id", "in", filtroOrgsParadas);
  }

  const { data: jobsSemPostIdData } = await queryJobsSemPostId;
  for (const jobOrfao of (jobsSemPostIdData ?? []) as Array<{
    id: string;
    organization_id: string;
    video_id: string;
    submitted_at?: string | null;
    created_at?: string | null;
    updated_at?: string | null;
  }>) {
    if (orgsParadas.has(jobOrfao.organization_id)) continue;
    if (!expirouSubmitted([jobOrfao.submitted_at, jobOrfao.created_at, jobOrfao.updated_at])) {
      continue;
    }
    await admin
      .from("social_publish_jobs")
      .update({
        status: "failed",
        error_message:
          "Publicação sem identificador externo excedeu o tempo limite máximo de confirmação (2h).",
        updated_at: agoraIso,
      })
      .eq("id", jobOrfao.id)
      .eq("organization_id", jobOrfao.organization_id);

    statusAtualizados += 1;
    videosAfetados.set(`${jobOrfao.organization_id}::${jobOrfao.video_id}`, {
      orgId: jobOrfao.organization_id,
      videoId: jobOrfao.video_id,
    });
  }

  // Polling de jobs em andamento (`submitted`) com `external_post_id`.
  const queryJobsBase = admin
    .from("social_publish_jobs")
    .select(
      "id, organization_id, video_id, platform, account_id, content_type, external_post_id, permalink, status, submitted_at, created_at, updated_at",
    )
    .eq("status", "submitted")
    .not("external_post_id", "is", null)
    .order("updated_at", { ascending: true })
    .limit(LIMITE_POLLING_JOBS);

  const queryJobs = opcoes?.orgId
    ? queryJobsBase.eq("organization_id", opcoes.orgId)
    : filtroOrgsParadas
      ? queryJobsBase.not("organization_id", "in", filtroOrgsParadas)
      : queryJobsBase;

  const { data: jobsSubmittedData, error: jobsSubmittedErr } = await queryJobs;
  if (jobsSubmittedErr) {
    logger.warn("[video-approval-publisher] falha ao consultar jobs submitted", {
      error: jobsSubmittedErr.message,
    });
    return { processados, publicados, falhas, statusAtualizados };
  }

  const jobsSubmitted = (jobsSubmittedData ?? []) as Array<{
    id: string;
    organization_id: string;
    video_id: string;
    platform: string;
    account_id: string;
    content_type?: string | null;
    external_post_id: string | null;
    permalink: string | null;
    status: string;
    submitted_at?: string | null;
    created_at?: string | null;
    updated_at?: string | null;
  }>;

  const gruposPorPost = new Map<string, typeof jobsSubmitted>();
  for (const job of jobsSubmitted) {
    if (!job.external_post_id || orgsParadas.has(job.organization_id)) continue;
    const chave = `${job.organization_id}::${job.external_post_id}`;
    const lista = gruposPorPost.get(chave);
    if (lista) {
      lista.push(job);
    } else {
      gruposPorPost.set(chave, [job]);
    }
  }

  const normalizarPlacementJob = (platform: string, contentType?: string | null): string => {
    const limpo = contentType?.trim().toLowerCase() ?? "";
    if (limpo === "reels") return "reel";
    if (limpo === "stories") return "story";
    if (limpo) return limpo;
    return platform === "instagram" || platform === "facebook" ? "reel" : "video";
  };

  for (const grupo of gruposPorPost.values()) {
    const primeiro = grupo[0];
    if (!primeiro?.external_post_id) continue;

    try {
      const consulta = await consultarStatusPostCrm(
        admin,
        primeiro.organization_id,
        primeiro.external_post_id,
      );
      const agoraPoll = new Date().toISOString();

      for (const job of grupo) {
        const placementJob = normalizarPlacementJob(job.platform, job.content_type);
        const resAlvo =
          consulta.results.find(
            (r) =>
              r.accountId === job.account_id &&
              r.platform === job.platform &&
              r.contentType?.toLowerCase() === placementJob,
          ) ??
          consulta.results.find(
            (r) => r.accountId === job.account_id && r.platform === job.platform,
          ) ??
          consulta.results.find((r) => r.accountId === job.account_id) ??
          consulta.results.find((r) => r.platform === job.platform) ??
          null;

        let statusResolvido = normalizarStatusJob(
          resAlvo?.status ?? consulta.status,
          resAlvo?.error ?? null,
        );
        let erroResolvido = resAlvo?.error ?? null;

        if (
          statusResolvido === "submitted" &&
          expirouSubmitted([job.submitted_at, job.created_at, job.updated_at])
        ) {
          statusResolvido = "failed";
          erroResolvido =
            "Publicação no provedor social excedeu o tempo limite máximo de confirmação (2h).";
        }

        const novoPermalink = resAlvo?.permalink ?? job.permalink ?? null;
        const mudouStatus = statusResolvido !== job.status;
        const ganhouPermalink = Boolean(novoPermalink && novoPermalink !== job.permalink);

        if (mudouStatus || ganhouPermalink) {
          await admin
            .from("social_publish_jobs")
            .update({
              status: statusResolvido,
              permalink: novoPermalink,
              error_message: erroResolvido ? erroResolvido.slice(0, 500) : null,
              published_at:
                statusResolvido === "published" ? (consulta.publishedAt ?? agoraPoll) : null,
              updated_at: agoraPoll,
            })
            .eq("id", job.id)
            .eq("organization_id", job.organization_id);

          statusAtualizados += 1;
          videosAfetados.set(`${job.organization_id}::${job.video_id}`, {
            orgId: job.organization_id,
            videoId: job.video_id,
          });
        }
      }
    } catch (erro) {
      const erroTexto = erro instanceof Error ? erro.message : String(erro);
      logger.warn("[video-approval-publisher] falha ao consultar status externo do post", {
        orgId: primeiro.organization_id,
        postId: primeiro.external_post_id,
        error: erroTexto,
      });

      const agoraErroPoll = new Date().toISOString();
      for (const job of grupo) {
        if (!expirouSubmitted([job.submitted_at, job.created_at, job.updated_at])) {
          continue;
        }
        const msgTimeout = `Falha persistente ao consultar status da publicação após 2h: ${erroTexto}`.slice(
          0,
          500,
        );
        await admin
          .from("social_publish_jobs")
          .update({
            status: "failed",
            error_message: msgTimeout,
            updated_at: agoraErroPoll,
          })
          .eq("id", job.id)
          .eq("organization_id", job.organization_id);

        statusAtualizados += 1;
        videosAfetados.set(`${job.organization_id}::${job.video_id}`, {
          orgId: job.organization_id,
          videoId: job.video_id,
        });
      }
    }
  }

  for (const { orgId, videoId } of videosAfetados.values()) {
    const { data: todosJobsData } = await admin
      .from("social_publish_jobs")
      .select("status, error_message")
      .eq("organization_id", orgId)
      .eq("video_id", videoId);

    const todosJobs = (todosJobsData ?? []) as Array<{
      status: string;
      error_message: string | null;
    }>;
    if (todosJobs.length === 0) continue;

    const agoraFecho = new Date().toISOString();
    const todosPublicados = todosJobs.every((j) => j.status === "published");
    const algumPendente = todosJobs.some(
      (j) => j.status === "queued" || j.status === "submitting" || j.status === "submitted",
    );

    if (todosPublicados) {
      await admin
        .from("social_video_queue")
        .update({
          status: "published",
          published_at: agoraFecho,
          last_error: null,
          next_retry_at: null,
          updated_at: agoraFecho,
        })
        .eq("id", videoId)
        .eq("organization_id", orgId);

      await limparArquivoTemporario(admin, orgId, videoId);
      publicados += 1;
    } else if (!algumPendente) {
      const primeiroErro =
        todosJobs.find((j) => j.error_message)?.error_message ??
        "Publicação falhou em um ou mais destinos.";
      const { data: videoAtualRow } = await admin
        .from("social_video_queue")
        .select("retry_count")
        .eq("id", videoId)
        .eq("organization_id", orgId)
        .maybeSingle();
      const retryBase =
        typeof (videoAtualRow as { retry_count?: unknown } | null)?.retry_count === "number"
          ? ((videoAtualRow as { retry_count: number }).retry_count)
          : 0;
      const { retryCount, nextRetryAt } = calcularProximoRetry(retryBase, new Date());
      await admin
        .from("social_video_queue")
        .update({
          status: "failed",
          last_error: primeiroErro.slice(0, 500),
          retry_count: retryCount,
          next_retry_at: nextRetryAt,
          updated_at: agoraFecho,
        })
        .eq("id", videoId)
        .eq("organization_id", orgId);

      await limparArquivoTemporario(admin, orgId, videoId);
      falhas += 1;
    }
  }

  let alertasGradeBaixa = 0;
  try {
    let queryFontesAlerta = admin
      .from("social_drive_sources")
      .select(
        "organization_id, low_queue_alert_threshold, last_low_queue_alert_at",
      )
      .gt("low_queue_alert_threshold", 0);

    if (opcoes?.orgId) {
      queryFontesAlerta = queryFontesAlerta.eq("organization_id", opcoes.orgId);
    }

    const { data: fontesAlertaData } = await queryFontesAlerta;
    const janela24hMs = 24 * 60 * 60_000;

    for (const src of (fontesAlertaData ?? []) as Array<{
      organization_id: string;
      low_queue_alert_threshold: number | null;
      last_low_queue_alert_at: string | null;
    }>) {
      if (orgsParadas.has(src.organization_id)) continue;
      const limiar = src.low_queue_alert_threshold ?? 4;
      if (limiar <= 0) continue;

      if (src.last_low_queue_alert_at) {
        const ultimoMs = new Date(src.last_low_queue_alert_at).getTime();
        if (Number.isFinite(ultimoMs) && agora.getTime() - ultimoMs < janela24hMs) {
          continue;
        }
      }

      const [{ count: agendadosCount }, { count: pendentesCount }] = await Promise.all([
        admin
          .from("social_video_queue")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", src.organization_id)
          .in("status", ["scheduled", "approved", "publishing"]),
        admin
          .from("social_video_queue")
          .select("id", { count: "exact", head: true })
          .eq("organization_id", src.organization_id)
          .eq("status", "pending_approval"),
      ]);

      const agendados = agendadosCount ?? 0;
      const pendentes = pendentesCount ?? 0;
      if (agendados < limiar && pendentes > 0) {
        const loteSugestao = Math.min(10, pendentes);
        const alertaRes = await dispararAlertaOperacionalParaEquipe(admin, {
          organizationId: src.organization_id,
          severity: "warn",
          title: `Grade automática de vídeos baixa (${agendados} agendado${agendados === 1 ? "" : "s"})`,
          body: `Restam apenas ${agendados} vídeo(s) agendado(s) na grade automática e há ${pendentes} aguardando aprovação. Abra Aprovação de Vídeos ou envie "Maestro aprovar ${loteSugestao} vídeos" no WhatsApp.`,
          whatsappText: `🎬 *Aviso da Grade de Vídeos*: restam apenas *${agendados}* vídeo(s) agendado(s) e há *${pendentes}* prontos aguardando aprovação.\n\nResponda aqui mesmo:\n👉 *Maestro aprovar ${loteSugestao} vídeos*`,
        });

        if (alertaRes.inboxCreated || alertaRes.whatsappSentCount > 0) {
          alertasGradeBaixa += 1;
          await admin
            .from("social_drive_sources")
            .update({ last_low_queue_alert_at: agoraIso, updated_at: agoraIso })
            .eq("organization_id", src.organization_id);
        }
      }
    }
  } catch (alertErr) {
    logger.warn("[video-approval-publisher] falha best-effort no alerta de grade baixa", {
      error: alertErr instanceof Error ? alertErr.message : String(alertErr),
    });
  }

  return {
    processados,
    publicados,
    falhas,
    statusAtualizados,
    alertasGradeBaixa,
  };
}
