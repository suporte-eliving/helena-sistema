import fs from "node:fs";
import fsp from "node:fs/promises";
import { Readable } from "node:stream";

import type { SupabaseClient } from "@supabase/supabase-js";

import { roleAtLeast } from "@/lib/auth/types";
import { RecusaDeContaAntesDoEnvio } from "@/lib/channels/social/client";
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
import { CONFERIR_ENVIO, REVER_CONTA, LIMITE_TENTATIVAS as MAX_RETRIES, erroSemConfirmacao, podeReservarVideo, vincularRecibo } from "./confirmacao";
import { baixarArquivoDriveParaTemporario } from "./google-drive";
import { PRESERVAR_PARCIAL, REVER_RESPONSAVEL, REVISAR_ARQUIVO, versaoDoDrive } from "./versao-do-drive";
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
const BACKOFF_MINUTOS = [15, 30, 60] as const;
const LIMITE_PADRAO_CRON = 2;
const LIMITE_POLLING_JOBS = 25;
const STALE_PUBLISHING_MS = 10 * 60_000;
const MAX_SUBMITTED_AGE_MS = 2 * 60 * 60_000;
// Persistir o aviso no destino conserva a pausa em vídeos com entregas parciais.
const MAX_CONCORRENCIA_UPLOAD_PESADO = 1;
const MAX_FALLBACK_BUFFER_UPLOAD_BYTES = 50 * 1024 * 1024;

// O destino conserva o motivo mesmo quando o último UPDATE do vídeo
// se perde ou ainda resta conciliar outro envio da mesma publicação.
function exigeRevisaoDaConta(jobs: ReadonlyArray<{ status: string; error_message: string | null }>) {
  return jobs.some((job) => job.status === "failed" && job.error_message === REVER_CONTA);
}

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
  approved_by: string | null;
  updated_at: string;
  last_error: string | null;
  id: string;
  organization_id: string;
  drive_file_id: string;
  drive_md5: string | null;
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
  created_at?: string | null;
  updated_at: string;
  organization_id: string;
}

const chaveJob = (platform: string, accountId: string, contentType?: string | null): string =>
  `${platform.toLowerCase()}:${accountId.trim()}:${(contentType || (platform === "instagram" || platform === "facebook" ? "reel" : "video")).toLowerCase()}`;

// A correção de um destino não apaga a tentativa anterior. Só retire da
// consolidação a recusa local sem qualquer sinal de submissão, e apenas
// quando a nova aprovação identifica todos os destinos que a substituem.
async function lerDestinosDaAprovacao(
  db: SupabaseClient, orgId: string, videoId: string, destinos: unknown,
) {
  const { data, error, count } = await db.from("social_publish_jobs")
    .select(
      "id, organization_id, video_id, platform, account_id, account_label, content_type, status, external_post_id, permalink, error_message, attempts, submitted_at, published_at, updated_at, created_at",
      { count: "exact" },
    )
    .eq("organization_id", orgId).eq("video_id", videoId);
  if (error || !data || count !== data.length) return null;

  const alvos = parseTargetAccounts(destinos);
  if (Array.isArray(destinos) && destinos.length !== alvos.length) return null;
  const esperados = new Set(alvos.map((alvo) =>
    chaveJob(alvo.platform, alvo.accountId, resolverPlacementDoAlvo(alvo))));
  const jobs: PublishJobDbRow[] = [];
  const historico = new Map<string, string>();
  const chaves = new Set<string>();
  const ids = new Set<string>();
  let foraDaAprovacao = false;
  for (const job of data as PublishJobDbRow[]) {
    if (job.organization_id !== orgId || job.video_id !== videoId ||
        !job.id || ids.has(job.id) || !job.platform || !job.account_id?.trim()) return null;
    const chave = chaveJob(job.platform, job.account_id, job.content_type);
    if (chaves.has(chave)) return null;
    chaves.add(chave);
    ids.add(job.id);
    const recusado = job.status === "failed" && job.error_message === REVER_CONTA;
    if (recusado && (!job.updated_at || !job.content_type ||
        !Number.isSafeInteger(job.attempts) || job.attempts < 1 ||
        job.external_post_id !== null || job.permalink !== null ||
        job.submitted_at !== null || job.published_at !== null)) return null;
    if (esperados.size > 0 && !esperados.has(chave)) {
      if (recusado) {
        historico.set(job.id, job.updated_at);
        continue;
      }
      foraDaAprovacao = true;
    }
    jobs.push(job);
  }
  // Se a instância parou antes de criar o primeiro destino, o mecanismo
  // de recuperação pode repetir o preparo. Um lote parcial exige conferência.
  if (data.length && [...esperados].some((chave) => !chaves.has(chave))) return null;
  return { jobs, historico, foraDaAprovacao };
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

// O token de API pode aprovar sem uma pessoa. A coluna também é nula
// no legado e após ON DELETE SET NULL. Não inferir autoria nesses casos.
// Erro ao ler o vínculo não comprova revogação, mas impede um novo envio.
async function acessoDoResponsavel(
  db: SupabaseClient, orgId: string, pessoa: string | null,
): Promise<"ativo" | "negado" | "incerto"> {
  if (pessoa === null) return "ativo";
  if (!pessoa) return "incerto";
  const { data, error } = await db.from("user_organizations")
    .select("user_id, organization_id, role, revoked_at")
    .eq("organization_id", orgId).eq("user_id", pessoa).is("revoked_at", null).maybeSingle();
  if (error) return "incerto";
  return data && data.organization_id === orgId && data.user_id === pessoa &&
    data.revoked_at === null && data.role !== "ai_operator" && roleAtLeast(data.role, "agent")
    ? "ativo" : "negado";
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
      "id, organization_id, approved_by, drive_file_id, drive_md5, drive_file_name, character_name, title, caption_instagram, caption_tiktok, status, publish_mode, target_accounts, tiktok_options, cover_timestamp_ms, tracking_link_id, scheduled_for, retry_count, next_retry_at, updated_at, last_error",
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
  // A lista do cron é apenas uma indicação. O item pode ter sido adiado,
  // cancelado ou reenviado por outra sessão entre a listagem e esta leitura.
  const ignorar: ResultadoPublicacaoVideo = { ok: false, status: "skipped", videoId };
  if (video.id !== videoId || video.organization_id !== orgId || !podeReservarVideo(video, agora)) {
    return ignorar;
  }

  const acesso = await acessoDoResponsavel(admin, orgId, video.approved_by);
  if (acesso === "incerto") return ignorar;
  if (acesso === "negado" && video.approved_by) {
    // Não tocar em tentativas já em curso ou com resultado incerto. O polling
    // e a recuperação dos vídeos em publicação independem do aprovador.
    const { data: jobs, count, error: leitura } = await admin.from("social_publish_jobs")
      .select("organization_id, video_id, status, error_message", { count: "exact" })
      .eq("organization_id", orgId).eq("video_id", videoId);
    if (leitura || !jobs || count !== jobs.length || erroSemConfirmacao(jobs) ||
        jobs.some((j) => j.organization_id !== orgId || j.video_id !== videoId ||
          j.status === "submitted" || j.status === "submitting")) return ignorar;
    const { data, error } = await admin.from("social_video_queue")
      .update({ status: "failed", last_error: REVER_RESPONSAVEL, next_retry_at: null, updated_at: agoraIso })
      .eq("id", videoId).eq("organization_id", orgId).eq("approved_by", video.approved_by)
      .eq("status", video.status).eq("updated_at", video.updated_at)
      .select("id").maybeSingle();
    if (error || data?.id !== videoId) return ignorar;
    return { ok: false, status: "failed", videoId, error: REVER_RESPONSAVEL };
  }

  const { data: fonteData, error: erroFonte } = await admin
    .from("social_drive_sources")
    .select(
      "default_targets, character_targets, default_tiktok_options, default_cover_timestamp_ms, auto_append_tracking_link",
    )
    .eq("organization_id", orgId)
    .maybeSingle();

  if (erroFonte) return ignorar;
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

  const semDestino = !contasDestino.length;
  const mensagemSemDestino = "Selecione ao menos uma conta Instagram ou TikTok.";
  const tentativa = admin
    .from("social_video_queue")
    .update(semDestino
      ? { status: "failed", last_error: mensagemSemDestino, next_retry_at: null, updated_at: agoraIso }
      : { status: "publishing", last_error: null, updated_at: agoraIso })
    .eq("id", videoId)
    .eq("organization_id", orgId)
    .eq("status", video.status)
    .eq("updated_at", video.updated_at);
  const reservaDoAutor = video.approved_by === null
    ? tentativa.is("approved_by", null)
    : tentativa.eq("approved_by", video.approved_by);
  const { data: claimed, error: claimErr } = await reservaDoAutor.select("id, updated_at").maybeSingle();

  if (claimErr || claimed?.id !== videoId || !claimed.updated_at) return ignorar;
  if (semDestino) return { ok: false, status: "failed", videoId, error: mensagemSemDestino };
  const versao = claimed.updated_at as string;
  const atualizarVideo = async (campos: Record<string, unknown>) => {
    const { data, error } = await admin.from("social_video_queue").update(campos)
      .eq("id", videoId).eq("organization_id", orgId)
      .eq("status", "publishing").eq("updated_at", versao)
      .select("id").maybeSingle();
    return !error && data?.id === videoId;
  };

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
    await atualizarVideo({
      status: "failed",
      last_error: `Falha ao preparar destinos de publicação: ${upsertJobsErr.message}`,
      retry_count: retryCount,
      next_retry_at: nextRetryAt,
      updated_at: agoraIso,
    });
    return { ok: false, status: "failed", videoId, error: upsertJobsErr.message };
  }

  const destinosAtuais = await lerDestinosDaAprovacao(admin, orgId, videoId, contasDestino);
  if (!destinosAtuais || destinosAtuais.foraDaAprovacao) {
    // Uma troca de A por B não resolve a pendência nem o recibo de A.
    const emCurso = destinosAtuais?.jobs.some((job) =>
      job.status === "submitted" || job.status === "submitting");
    const status = emCurso ? "publishing" : "failed";
    const gravou = await atualizarVideo({
      status, last_error: CONFERIR_ENVIO, next_retry_at: null, updated_at: agoraIso,
    });
    if (!gravou) return ignorar;
    return { ok: false, status, videoId, error: CONFERIR_ENVIO };
  }
  const jobsAtuais = destinosAtuais.jobs;
  const mapaJobs = new Map<string, PublishJobDbRow>();
  for (const job of jobsAtuais) {
    mapaJobs.set(chaveJob(job.platform, job.account_id, job.content_type), job);
  }

  // Pula destinos que já foram submetidos ou publicados (idempotência absoluta por conta + formato).
  const pendencias: Array<{ conta: VideoTargetAccount; job: PublishJobDbRow }> = [];
  const vistos = new Set<string>();
  for (const conta of contasDestino) {
    const chave = chaveJob(conta.platform, conta.accountId, resolverPlacementDoAlvo(conta));
    const job = mapaJobs.get(chave);
    if (!job || vistos.has(chave) || job.video_id !== videoId || job.organization_id !== orgId ||
        !job.updated_at || !Number.isSafeInteger(job.attempts) || job.attempts < 0 ||
        job.status === "submitting" || (job.status === "failed" && erroSemConfirmacao([job]))) {
      await atualizarVideo({
        status: "failed", last_error: CONFERIR_ENVIO, next_retry_at: null, updated_at: new Date().toISOString(),
      });
      return { ok: false, status: "failed", videoId, error: CONFERIR_ENVIO };
    }
    vistos.add(chave);
    if (job.status === "queued" || job.status === "failed") pendencias.push({ conta, job });
  }

  if (pendencias.length === 0) {
    if (jobsAtuais.length > 0 && jobsAtuais.every((j) => j.status === "published")) {
      const gravou = await atualizarVideo({
        status: "published", published_at: agoraIso, last_error: null, next_retry_at: null, updated_at: agoraIso,
      });
      if (!gravou) return ignorar;
      await limparArquivoTemporario(admin, orgId, videoId);
      return { ok: true, status: "published", videoId };
    }
    return { ok: true, status: "publishing", videoId };
  }

  // Sem uma versão correspondente ao conteúdo revisado, nunca autorize
  // os bytes atuais pelo mero identificador do arquivo no Drive.
  const versaoAprovada = versaoDoDrive(video.drive_md5);
  const entregaAnterior = jobsAtuais.some((job) =>
    job.status === "published" || job.status === "submitted" ||
    job.published_at || job.submitted_at || job.permalink || job.external_post_id);
  const mensagemDaVersao = entregaAnterior ? PRESERVAR_PARCIAL : REVISAR_ARQUIVO;
  if (!versaoAprovada) {
    await atualizarVideo({
      status: "failed", last_error: mensagemDaVersao, next_retry_at: null,
      updated_at: new Date().toISOString(),
    });
    return { ok: false, status: "failed", videoId, error: mensagemDaVersao };
  }

  // Uma gravação sem linha correspondente não reserva o destino. A tentativa
  // individual impede que um retorno atrasado altere o envio seguinte.
  const reservados: PublishJobDbRow[] = [];
  async function gravarDestino(job: PublishJobDbRow, campos: Record<string, unknown>) {
    const { data, error } = await admin.from("social_publish_jobs").update(campos)
      .eq("id", job.id).eq("organization_id", orgId).eq("video_id", videoId)
      .eq("status", "submitting").eq("attempts", job.attempts + 1)
      .select("id").maybeSingle();
    return !error && data?.id === job.id;
  }
  for (const { job } of pendencias) {
    const { data, error } = await admin.from("social_publish_jobs")
      .update({
        status: "submitting", attempts: job.attempts + 1, error_message: null,
        submitted_at: null, external_post_id: null, permalink: null, updated_at: agoraIso,
      })
      .eq("id", job.id).eq("organization_id", orgId).eq("video_id", videoId)
      .eq("status", job.status).eq("attempts", job.attempts).eq("updated_at", job.updated_at)
      .select("id").maybeSingle();
    if (error || data?.id !== job.id) {
      const motivo = "Reserva do envio não confirmada. Confira a fila antes de tentar novamente.";
      for (const anterior of reservados) {
        await gravarDestino(anterior, { status: "failed", error_message: motivo, updated_at: agoraIso });
      }
      await atualizarVideo({ status: "failed", last_error: motivo, next_retry_at: null, updated_at: agoraIso });
      return { ok: false, status: "failed", videoId, error: motivo };
    }
    reservados.push(job);
  }
  const destinosPendentes = pendencias.map(({ conta }) => conta);

  const storagePath = caminhoStorageTemporario(orgId, videoId);
  let signedUrl: string;
  const versaoDivergente = new Error(mensagemDaVersao);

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
        if (versaoDoDrive(arquivoTemp.md5) !== versaoAprovada) throw versaoDivergente;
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

    for (const job of reservados) {
      await gravarDestino(job, {
        status: "failed", error_message: mensagem.slice(0, 500), updated_at: new Date().toISOString(),
      });
    }

    const { retryCount, nextRetryAt } = erro === versaoDivergente
      ? { retryCount: video.retry_count, nextRetryAt: null }
      : calcularProximoRetry(video.retry_count ?? 0, new Date());
    await atualizarVideo({
      status: "failed", last_error: mensagem.slice(0, 500),
      retry_count: retryCount, next_retry_at: nextRetryAt, updated_at: new Date().toISOString(),
    });

    if (erro !== versaoDivergente) await limparArquivoTemporario(admin, orgId, videoId);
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

  // Revalida a reserva após o preparo do arquivo. Se houve intervenção
  // ou o cron já iniciou a recuperação, não faça a chamada externa.
  const acessoAtual = await acessoDoResponsavel(admin, orgId, video.approved_by);
  const { data: reserva, error: erroReserva } = await admin.from("social_video_queue")
    .select("id, approved_by").eq("id", videoId).eq("organization_id", orgId)
    .eq("status", "publishing").eq("updated_at", versao).maybeSingle();
  if (erroReserva || reserva?.id !== videoId || reserva.approved_by !== video.approved_by ||
      Date.now() - agora.getTime() >= STALE_PUBLISHING_MS) {
    for (const job of reservados) {
      await gravarDestino(job, {
        status: "failed", error_message: "A reserva venceu antes do envio.", updated_at: new Date().toISOString(),
      });
    }
    await atualizarVideo({
      status: "failed", last_error: "Reserva vencida antes do envio. Confira os dados do vídeo.",
      next_retry_at: null, updated_at: new Date().toISOString(),
    });
    return ignorar;
  }
  if (acessoAtual !== "ativo") {
    // Até aqui não houve chamada de publicação. Encerrar só as tentativas
    // que acabamos de reservar. Os destinos anteriores mantêm seus recibos.
    const fim = new Date().toISOString();
    let falhou = false;
    for (const job of reservados) {
      const salvo = await gravarDestino(job, {
        status: "failed", error_message: REVER_RESPONSAVEL, updated_at: fim,
      });
      if (!salvo) falhou = true;
    }
    const mensagem = falhou ? CONFERIR_ENVIO : REVER_RESPONSAVEL;
    const emCurso = jobsAtuais.some((job) => job.status === "submitted");
    const salvo = await atualizarVideo({
      status: emCurso ? "publishing" : "failed", last_error: mensagem, next_retry_at: null, updated_at: fim,
    });
    if (!salvo) return ignorar;
    if (!emCurso) await limparArquivoTemporario(admin, orgId, videoId);
    return { ok: false, status: emCurso ? "publishing" : "failed", videoId, error: mensagem };
  }
  if (destinosAtuais.historico.size > 0) {
    // Uma conciliação pode ter gravado um recibo durante o preparo da mídia.
    const nova = await lerDestinosDaAprovacao(admin, orgId, videoId, contasDestino);
    if (!nova || nova.foraDaAprovacao || nova.historico.size !== destinosAtuais.historico.size ||
        [...destinosAtuais.historico].some(([id, versaoJob]) => nova.historico.get(id) !== versaoJob) ||
        !reservados.every((job) => nova.jobs.some((atual) => atual.id === job.id &&
          atual.status === "submitting" && atual.attempts === job.attempts + 1))) {
      const fim = new Date().toISOString();
      for (const job of reservados) {
        await gravarDestino(job, { status: "failed", error_message: CONFERIR_ENVIO, updated_at: fim });
      }
      const salvo = await atualizarVideo({
        status: "failed", last_error: CONFERIR_ENVIO, next_retry_at: null, updated_at: fim,
      });
      if (!salvo) return ignorar;
      if (nova && !nova.foraDaAprovacao) await limparArquivoTemporario(admin, orgId, videoId);
      return { ok: false, status: "failed", videoId, error: CONFERIR_ENVIO };
    }
  }

  let faltouRecibo = false;
  let respostaRecebida = false;
  let recusouAntesDoEnvio = false;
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
    respostaRecebida = true;

    const agoraPosEnvio = new Date().toISOString();

    for (const { conta, job } of pendencias) {
      const placement = resolverPlacementDoAlvo(conta);
      const resAlvo = vincularRecibo(resultado.results, conta.platform, conta.accountId, placement);
      const incerto = !resAlvo || resAlvo.resultadoIncerto;
      const postId = resAlvo?.postId ?? null;
      const statusJob = incerto
        ? postId ? "submitted" : "failed"
        : normalizarStatusJob(resAlvo?.status ?? "submitted", resAlvo?.error ?? null);
      const erroMsg = incerto ? CONFERIR_ENVIO :
        resAlvo?.error ?? (statusJob === "failed" ? "Falha ao publicar no destino." : null);

      const gravou = await gravarDestino(job, {
        status: statusJob,
        external_post_id: postId,
        permalink: resAlvo?.permalink ?? null,
        error_message: erroMsg ? erroMsg.slice(0, 500) : null,
        submitted_at: resultado.submittedAt,
        published_at: statusJob === "published" ? agoraPosEnvio : null,
        updated_at: agoraPosEnvio,
      });
      if (!gravou) faltouRecibo = true;
    }
  } catch (erro) {
    // Só a validação de conta anterior ao primeiro POST pode atestar
    // que nada foi enviado. Não deduza isso do código HTTP ou da mensagem.
    recusouAntesDoEnvio = !respostaRecebida && erro instanceof RecusaDeContaAntesDoEnvio;
    faltouRecibo = !recusouAntesDoEnvio;
    for (const job of reservados) {
      const gravou = await gravarDestino(job, {
        status: "failed", error_message: recusouAntesDoEnvio ? REVER_CONTA : CONFERIR_ENVIO,
        updated_at: new Date().toISOString(),
      });
      if (!gravou) faltouRecibo = true;
    }
  }

  const destinosFinais = await lerDestinosDaAprovacao(admin, orgId, videoId, contasDestino);
  if (!destinosFinais || destinosFinais.foraDaAprovacao || !destinosFinais.jobs.length) {
    // O provedor pode já estar lendo a URL. Guarde o temporário e deixe
    // a conciliação consultar de novo em vez de reenviar ou apagar a mídia.
    const gravou = await atualizarVideo({
      status: "publishing", last_error: CONFERIR_ENVIO, next_retry_at: null,
      updated_at: new Date().toISOString(),
    });
    if (!gravou) return ignorar;
    return { ok: false, status: "publishing", videoId, error: CONFERIR_ENVIO };
  }
  const jobsFinais = destinosFinais.jobs;
  const agoraFinal = new Date();
  const agoraFinalIso = agoraFinal.toISOString();

  const todosPublicados =
    jobsFinais.length > 0 && jobsFinais.every((j) => j.status === "published");
  const algumEmProcessamento = jobsFinais.some(
    (j) => j.status === "submitted" || j.status === "submitting",
  );
  const completos = jobsAtuais.every((j) => jobsFinais.some((fim) => fim.id === j.id));
  if (recusouAntesDoEnvio && !reservados.every((job) => jobsFinais.some(
    (fim) => fim.id === job.id && fim.status === "failed" && fim.error_message === REVER_CONTA,
  ))) faltouRecibo = true;
  const reverConta = exigeRevisaoDaConta(jobsFinais);
  const conferir = faltouRecibo || !completos
    ? CONFERIR_ENVIO
    : erroSemConfirmacao(jobsFinais);
  const primeiroErro = conferir ?? (reverConta ? REVER_CONTA : null) ??
    jobsFinais.find((j) => j.error_message)?.error_message ??
    "Falha ao publicar vídeo nos canais selecionados.";

  if (todosPublicados && !conferir) {
    const gravou = await atualizarVideo({
      status: "published", published_at: agoraFinalIso, last_error: null,
      next_retry_at: null, updated_at: agoraFinalIso,
    });
    if (!gravou) return ignorar;
    await limparArquivoTemporario(admin, orgId, videoId);
    return { ok: true, status: "published", videoId };
  }

  if (algumEmProcessamento) {
    const gravou = await atualizarVideo({
      status: "publishing",
      last_error: conferir || jobsFinais.some((j) => j.status === "failed") ? primeiroErro.slice(0, 500) : null,
      next_retry_at: null, updated_at: agoraFinalIso,
    });
    if (!gravou) return ignorar;
    if (recusouAntesDoEnvio) return { ok: false, status: "publishing", videoId, error: primeiroErro };
    return { ok: true, status: "publishing", videoId };
  }

  const { retryCount, nextRetryAt } = conferir || reverConta
    ? { retryCount: video.retry_count ?? 0, nextRetryAt: null }
    : calcularProximoRetry(video.retry_count ?? 0, agoraFinal);
  const gravou = await atualizarVideo({
    status: "failed", last_error: primeiroErro.slice(0, 500), retry_count: retryCount,
    next_retry_at: nextRetryAt, updated_at: agoraFinalIso,
  });
  if (!gravou) return ignorar;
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
  if (opcoes?.orgId && orgsParadas.has(opcoes.orgId)) {
    return { processados, publicados, falhas, statusAtualizados, alertasGradeBaixa: 0 };
  }

  // Recuperação e consulta podem correr em duas instâncias. Só quem
  // transformou a versão observada conta o resultado ou remove o arquivo.
  async function fecharVideo(orgId: string, videoId: string, versao: string, campos: Record<string, unknown>) {
    const { data, error } = await admin.from("social_video_queue").update(campos)
      .eq("id", videoId).eq("organization_id", orgId)
      .eq("status", "publishing").eq("updated_at", versao).select("id").maybeSingle();
    return !error && data?.id === videoId;
  }

  async function atualizarDestino(
    job: {
      id: string; organization_id: string; video_id: string;
      updated_at?: string | null; external_post_id: string | null;
    },
    status: string,
    campos: Record<string, unknown>,
  ) {
    if (!job.updated_at || orgsParadas.has(job.organization_id) ||
        (opcoes?.orgId && job.organization_id !== opcoes.orgId)) return false;
    const base = admin.from("social_publish_jobs").update(campos)
      .eq("id", job.id).eq("organization_id", job.organization_id).eq("video_id", job.video_id)
      .eq("status", status).eq("updated_at", job.updated_at);
    const query = job.external_post_id === null
      ? base.is("external_post_id", null)
      : base.eq("external_post_id", job.external_post_id);
    const { data, error } = await query.select("id").maybeSingle();
    return !error && data?.id === job.id;
  }
  // Recupera vídeos presos em `publishing` há mais de 10 min sem job `submitted` ativo
  // (e expira jobs `submitted` travados há >= 2h, com ou sem `external_post_id`).
  let queryTravados = admin
    .from("social_video_queue")
    .select("id, organization_id, retry_count, updated_at, target_accounts")
    .eq("status", "publishing")
    .lte("updated_at", limiteTravadoIso)
    .limit(20);

  if (opcoes?.orgId) {
    queryTravados = queryTravados.eq("organization_id", opcoes.orgId);
  } else if (filtroOrgsParadas) {
    queryTravados = queryTravados.not("organization_id", "in", filtroOrgsParadas);
  }

  const { data: travadosData } = await queryTravados;
  if (Array.isArray(travadosData) && travadosData.length > 0) {
    for (const travado of travadosData as Array<{
      id: string;
      organization_id: string;
      retry_count: number;
      target_accounts: unknown;
      updated_at?: string | null;
    }>) {
      if (!travado.updated_at || orgsParadas.has(travado.organization_id) ||
          (opcoes?.orgId && travado.organization_id !== opcoes.orgId)) continue;
      const destinos = await lerDestinosDaAprovacao(
        admin, travado.organization_id, travado.id, travado.target_accounts,
      );
      if (!destinos) continue;
      const listaJobs = destinos.jobs;

      // Se todos os recibos chegaram, só faltou o último UPDATE do vídeo.
      // Não publique novamente nem gaste uma tentativa para concluir o registro.
      if (listaJobs.length && listaJobs.every((j) => j.status === "published")) {
        const fechou = await fecharVideo(travado.organization_id, travado.id, travado.updated_at, {
          status: "published", published_at: agoraIso, last_error: null, next_retry_at: null, updated_at: agoraIso,
        });
        if (fechou) {
          await limparArquivoTemporario(admin, travado.organization_id, travado.id);
          publicados += 1;
        }
        continue;
      }
      const idsExpirados = new Set<string>();
      let motivoFalha =
        "Tempo limite excedido durante o envio. Reagendado para nova tentativa.";

      for (const job of listaJobs) {
        // Com identificador, tente a consulta de estado abaixo inclusive após 2 h.
        if (job.status !== "submitted" || job.external_post_id) continue;
        const jobExpirou = expirouSubmitted([
          job.submitted_at,
          job.created_at,
          job.updated_at,
          travado.updated_at,
        ]);
        if (!jobExpirou) continue;

        const gravou = await atualizarDestino(
          { ...job, organization_id: travado.organization_id, video_id: travado.id }, "submitted",
          { status: "failed", error_message: CONFERIR_ENVIO, updated_at: agoraIso },
        );
        if (!gravou) continue;
        idsExpirados.add(job.id);
        motivoFalha = CONFERIR_ENVIO;
        statusAtualizados += 1;
      }

      const temSubmittedAtivo = listaJobs.some(
        (j) => j.status === "submitted" && !idsExpirados.has(j.id),
      );
      if (temSubmittedAtivo) continue;
      const conferir = idsExpirados.size > 0 || Boolean(erroSemConfirmacao(listaJobs)) ||
        listaJobs.some((job) => job.status === "submitting");
      const reverConta = exigeRevisaoDaConta(listaJobs);
      if (conferir) motivoFalha = CONFERIR_ENVIO;
      else if (reverConta) motivoFalha = REVER_CONTA;

      let perdeuReserva = false;
      for (const job of listaJobs) {
        if (job.status !== "submitting" && job.status !== "queued") continue;
        const gravou = await atualizarDestino(
          { ...job, organization_id: travado.organization_id, video_id: travado.id }, job.status,
          { status: "failed", error_message: motivoFalha, updated_at: agoraIso },
        );
        if (gravou) statusAtualizados += 1;
        else perdeuReserva = true;
      }
      if (perdeuReserva) continue;
      const { retryCount, nextRetryAt } = conferir || reverConta
        ? { retryCount: travado.retry_count ?? 0, nextRetryAt: null }
        : calcularProximoRetry(travado.retry_count ?? 0, agora);
      const fechou = await fecharVideo(travado.organization_id, travado.id, travado.updated_at, {
        status: "failed", last_error: motivoFalha, retry_count: retryCount,
        next_retry_at: nextRetryAt, updated_at: agoraIso,
      });
      if (!fechou) continue;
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
    if (orgsParadas.has(item.organization_id) || (opcoes?.orgId && item.organization_id !== opcoes.orgId)) continue;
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
    const expirou = await atualizarDestino({ ...jobOrfao, external_post_id: null }, "submitted", {
      status: "failed", error_message: CONFERIR_ENVIO, updated_at: agoraIso,
    });
    if (!expirou) continue;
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
    if (!job.external_post_id || orgsParadas.has(job.organization_id) ||
        (opcoes?.orgId && job.organization_id !== opcoes.orgId)) continue;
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
      if (consulta.postId !== primeiro.external_post_id) {
        throw new Error("O recibo não corresponde à publicação consultada.");
      }
      const agoraPoll = new Date().toISOString();

      for (const job of grupo) {
        const placementJob = normalizarPlacementJob(job.platform, job.content_type);
        const resAlvo = vincularRecibo(
          consulta.results, job.platform, job.account_id, placementJob,
        );
        let statusResolvido = normalizarStatusJob(
          resAlvo?.resultadoIncerto ? "submitted" : resAlvo?.status ?? "submitted",
          resAlvo?.resultadoIncerto ? null : resAlvo?.error ?? null,
        );
        let erroResolvido = resAlvo?.resultadoIncerto ? CONFERIR_ENVIO : resAlvo?.error ?? null;

        if (
          statusResolvido === "submitted" &&
          expirouSubmitted([job.submitted_at, job.created_at, job.updated_at])
        ) {
          statusResolvido = "failed";
          erroResolvido = CONFERIR_ENVIO;
        }

        const novoPermalink = resAlvo?.permalink ?? job.permalink ?? null;
        const mudouStatus = statusResolvido !== job.status;
        const ganhouPermalink = Boolean(novoPermalink && novoPermalink !== job.permalink);

        if (mudouStatus || ganhouPermalink) {
          const recebeu = await atualizarDestino(job, "submitted", {
            status: statusResolvido,
            permalink: novoPermalink,
            error_message: erroResolvido ? erroResolvido.slice(0, 500) : null,
            published_at: statusResolvido === "published" ? (consulta.publishedAt ?? agoraPoll) : null,
            updated_at: agoraPoll,
          });
          if (!recebeu) continue;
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
        const expirou = await atualizarDestino(job, "submitted", {
          status: "failed", error_message: CONFERIR_ENVIO, updated_at: agoraErroPoll,
        });
        if (!expirou) continue;
        statusAtualizados += 1;
        videosAfetados.set(`${job.organization_id}::${job.video_id}`, {
          orgId: job.organization_id,
          videoId: job.video_id,
        });
      }
    }
  }

  for (const { orgId, videoId } of videosAfetados.values()) {
    const { data: atual, error: erroVideo } = await admin.from("social_video_queue")
      .select("retry_count, updated_at, status, target_accounts")
      .eq("id", videoId).eq("organization_id", orgId).maybeSingle();
    if (erroVideo || atual?.status !== "publishing" || !atual.updated_at) continue;
    const destinos = await lerDestinosDaAprovacao(admin, orgId, videoId, atual.target_accounts);
    if (!destinos?.jobs.length) continue;
    const jobs = destinos.jobs;
    const sucesso = jobs.every((j) => j.status === "published");
    if (!sucesso && jobs.some((j) => j.status !== "published" && j.status !== "failed")) continue;

    const conferir = erroSemConfirmacao(jobs);
    const reverConta = exigeRevisaoDaConta(jobs);
    const erro = conferir ?? (reverConta ? REVER_CONTA : null) ??
      jobs.find((j) => j.error_message)?.error_message ??
      "Publicação falhou em um ou mais destinos.";
    const retryBase = typeof atual.retry_count === "number" ? atual.retry_count : 0;
    const tentativa = conferir || reverConta || sucesso
      ? { retryCount: retryBase, nextRetryAt: null }
      : calcularProximoRetry(retryBase, new Date());
    const fecho = new Date().toISOString();
    const finalizado = await fecharVideo(orgId, videoId, atual.updated_at, sucesso
      ? { status: "published", published_at: fecho, last_error: null, next_retry_at: null, updated_at: fecho }
      : {
          status: "failed", last_error: erro.slice(0, 500), retry_count: tentativa.retryCount,
          next_retry_at: tentativa.nextRetryAt, updated_at: fecho,
        });
    if (!finalizado) continue;
    await limparArquivoTemporario(admin, orgId, videoId);
    if (sucesso) publicados += 1;
    else falhas += 1;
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
          body: `Restam apenas ${agendados} vídeo(s) agendado(s) na grade automática e há ${pendentes} aguardando aprovação. Abra Vídeos e imagens ou envie "Maestro aprovar ${loteSugestao} vídeos" no WhatsApp.`,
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
