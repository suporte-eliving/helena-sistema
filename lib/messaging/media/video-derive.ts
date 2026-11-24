/**
 * Derivação de VÍDEO (Onda 3.1). ffmpeg extrai a faixa de áudio (→ transcrição)
 * e N frames (→ descrição por visão); o derivado combina os dois em texto que
 * qualquer modelo lê (camada universal). Atrás da flag por-agente
 * `video_frames_enabled` (custo: 1 transcrição + N chamadas de visão por vídeo).
 *
 * ffmpeg roda via child_process num diretório temporário isolado (limpo sempre,
 * inclusive em erro). As chamadas de ffmpeg são injetáveis (`runFfmpeg`) p/ teste.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TranscriptionProvider } from "@/lib/messaging/media/transcription";

/** Nº de frames amostrados do vídeo (distribuídos ao longo da duração). */
const FRAME_COUNT = 4;
/** Teto de segurança p/ o vídeo processado (evita ffmpeg travar em arquivo gigante). */
const FRAME_SCALE = "512:-1";
/** Prazo rígido de cada processo ffmpeg (alinha com `voice-transcode.ts`). */
export const FFMPEG_TIMEOUT_MS = 30_000;
/** Janela breve após SIGKILL para aguardar `close` antes de limpar o diretório temporário (EBUSY no Windows). */
export const FFMPEG_KILL_GRACE_MS = 1_000;
/** Teto de retenção do stderr do ffmpeg em memória (só a cauda importa). */
export const FFMPEG_STDERR_MAX_CHARS = 500;

const FFMPEG_CLOSE_PROMISE = Symbol("ffmpeg_close_promise");

interface ErrorWithClosePromise extends Error {
  [FFMPEG_CLOSE_PROMISE]?: Promise<void>;
}

/**
 * Só os contêineres de vídeo que chegam pelos canais, lidos só do arquivo local:
 * o ffmpeg não adivinha o formato de entrada. Vai ANTES do `-i`, nas duas
 * chamadas. Formato fora da lista falha, e a derivação segue sem aquela trilha,
 * como já faz com vídeo sem áudio.
 */
export const ENTRADA_DE_VIDEO = [
  "-protocol_whitelist", "file",
  "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm",
] as const;

export interface VideoDeriveDeps {
  transcriber: TranscriptionProvider;
  describeImage(buffer: Buffer, mime: string): Promise<string>;
  /** Executa ffmpeg com os args dados no cwd; rejeita em exit != 0. Injetável p/ teste. */
  runFfmpeg?: (args: string[], cwd: string) => Promise<void>;
}

export interface RunFfmpegOptions {
  timeoutMs?: number;
  killGraceMs?: number;
  spawnImpl?: typeof spawn;
}

export function defaultRunFfmpeg(
  args: string[],
  cwd: string,
  options: RunFfmpegOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? FFMPEG_TIMEOUT_MS;
  const killGraceMs = options.killGraceMs ?? FFMPEG_KILL_GRACE_MS;
  const spawnFn = options.spawnImpl ?? spawn;

  return new Promise((resolve, reject) => {
    const proc = spawnFn("ffmpeg", ["-nostdin", "-y", ...args], { cwd });
    let stderr = "";
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(() => {
      let closeSettled = false;
      const waitForClose = new Promise<void>((resolveClose) => {
        const done = () => {
          if (closeSettled) return;
          closeSettled = true;
          clearTimeout(graceTimer);
          resolveClose();
        };
        const graceTimer = setTimeout(done, killGraceMs);
        graceTimer.unref?.();
        proc.once("close", done);
        try {
          proc.kill("SIGKILL");
        } catch {
          // O processo já pode ter saído entre o disparo do timer e o SIGKILL.
          done();
        }
      });
      const timeoutErr: ErrorWithClosePromise = new Error(`ffmpeg_timeout: excedeu ${timeoutMs}ms`);
      timeoutErr[FFMPEG_CLOSE_PROMISE] = waitForClose;
      finish(timeoutErr);
    }, timeoutMs);

    proc.stderr?.on("data", (d: Buffer | string) => {
      stderr = (stderr + String(d)).slice(-FFMPEG_STDERR_MAX_CHARS);
    });
    proc.on("error", (err: NodeJS.ErrnoException) => {
      const code = err.code === "ENOENT" ? "ffmpeg_unavailable" : "ffmpeg_spawn_failed";
      finish(new Error(`${code}: ${err.message}`, { cause: err }));
    });
    proc.on("close", (code, signal) => {
      if (code === 0) finish();
      else finish(new Error(`ffmpeg_exit_${code ?? signal ?? "unknown"}: ${stderr}`));
    });
  });
}

type FatalFfmpegKind = "unavailable" | "timeout";

function classifyFatalFfmpegError(err: unknown): FatalFfmpegKind | null {
  const code =
    typeof err === "object" && err !== null && "code" in err
      ? (err as { code?: unknown }).code
      : undefined;
  if (code === "ENOENT") return "unavailable";

  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/\bffmpeg_timeout\b/i.test(msg)) return "timeout";
  if (/\b(?:ffmpeg_unavailable|ffmpeg_spawn_failed|ENOENT)\b/i.test(msg)) return "unavailable";
  return null;
}

/**
 * Deriva texto de um vídeo: transcrição do áudio + descrições de frames.
 * Best-effort por trilha: se o vídeo não tem áudio, a transcrição é vazia e
 * seguimos só com os frames (e vice-versa). Quando nada pôde ser extraído por
 * indisponibilidade ou timeout do `ffmpeg`, lança erro explícito para o worker
 * retentar/falhar honestamente em vez de gravar `"ready"` vazio. Sempre limpa
 * os arquivos temporários.
 */
export async function deriveVideoText(buffer: Buffer, deps: VideoDeriveDeps): Promise<string> {
  const run = deps.runFfmpeg ?? defaultRunFfmpeg;
  const dir = await mkdtemp(join(tmpdir(), "vid-derive-"));
  const pendingClosePromises: Promise<void>[] = [];
  const collectClosePromise = (err: unknown) => {
    if (typeof err === "object" && err !== null && FFMPEG_CLOSE_PROMISE in err) {
      const p = (err as ErrorWithClosePromise)[FFMPEG_CLOSE_PROMISE];
      if (p) pendingClosePromises.push(p);
    }
  };

  try {
    await writeFile(join(dir, "in.mp4"), buffer);

    // 1) faixa de áudio → ogg/opus mono 16k (ideal p/ Whisper). Pode falhar se sem áudio.
    let transcript = "";
    let audioFatal: { kind: FatalFfmpegKind; cause: Error } | null = null;
    let audioApiError: Error | null = null;
    let audioFfmpegOk = false;
    try {
      await run([...ENTRADA_DE_VIDEO, "-i", "in.mp4", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "audio.ogg"], dir);
      audioFfmpegOk = true;
    } catch (err) {
      collectClosePromise(err);
      const kind = classifyFatalFfmpegError(err);
      if (kind) {
        audioFatal = { kind, cause: err instanceof Error ? err : new Error(String(err)) };
      }
    }

    // Curto-circuito imediato: se o binário `ffmpeg` está indisponível / falhou
    // no spawn, não gasta uma 2ª chamada fadada ao mesmo erro.
    if (audioFatal?.kind === "unavailable") {
      const detail = audioFatal.cause.message.startsWith("ffmpeg_unavailable:")
        ? audioFatal.cause.message
        : `ffmpeg_unavailable: ${audioFatal.cause.message}`;
      throw new Error(detail, { cause: audioFatal.cause });
    }

    if (audioFfmpegOk) {
      let audio: Buffer | null = null;
      try {
        audio = await readFile(join(dir, "audio.ogg"));
      } catch {
        audio = null;
      }
      if (audio && audio.byteLength > 0) {
        try {
          transcript = await deps.transcriber.transcribe(audio, "audio/ogg");
        } catch (err) {
          transcript = "";
          audioApiError = err instanceof Error ? err : new Error(String(err));
        }
      }
    }

    // 2) N frames distribuídos ao longo do vídeo → jpg.
    let frameDescriptions: string[] = [];
    let frameFatal: { kind: FatalFfmpegKind; cause: Error } | null = null;
    const frameApiErrors: Error[] = [];
    let framesFfmpegOk = false;
    try {
      await run(
        [...ENTRADA_DE_VIDEO, "-i", "in.mp4", "-vf", `thumbnail,scale=${FRAME_SCALE}`, "-frames:v", String(FRAME_COUNT), "frame-%02d.jpg"],
        dir,
      );
      framesFfmpegOk = true;
    } catch (err) {
      collectClosePromise(err);
      const kind = classifyFatalFfmpegError(err);
      if (kind) {
        frameFatal = { kind, cause: err instanceof Error ? err : new Error(String(err)) };
      }
    }

    if (framesFfmpegOk) {
      const files = (await readdir(dir)).filter((f) => f.startsWith("frame-")).sort();
      const described = await Promise.all(
        files.map(async (f) => {
          const bytes = await readFile(join(dir, f));
          try {
            return await deps.describeImage(bytes, "image/jpeg");
          } catch (err) {
            frameApiErrors.push(err instanceof Error ? err : new Error(String(err)));
            return "";
          }
        }),
      );
      frameDescriptions = described.filter((d) => d.trim() !== "");
    }

    const parts: string[] = [];
    if (transcript.trim() !== "") parts.push(`Transcrição do áudio do vídeo: ${transcript.trim()}`);
    if (frameDescriptions.length > 0)
      parts.push(`Cenas do vídeo:\n${frameDescriptions.map((d, i) => `- Quadro ${i + 1}: ${d.trim()}`).join("\n")}`);

    if (parts.length === 0) {
      const fatal =
        frameFatal?.kind === "unavailable"
          ? frameFatal
          : (audioFatal ?? frameFatal);
      if (fatal) {
        const code = fatal.kind === "unavailable" ? "ffmpeg_unavailable" : "ffmpeg_timeout";
        const detail = fatal.cause.message.startsWith(`${code}:`)
          ? fatal.cause.message
          : `${code}: ${fatal.cause.message}`;
        throw new Error(detail, { cause: fatal.cause });
      }
      const frameApiError = frameApiErrors[0] ?? null;
      const apiErr = audioApiError ?? frameApiError;
      if (apiErr) {
        const causas = [
          audioApiError ? `áudio: ${audioApiError.message}` : null,
          frameApiError ? `visão: ${frameApiError.message}` : null,
        ].filter(Boolean);
        throw new Error(`video_derive_api_failed: ${causas.join("; ")}`, { cause: apiErr });
      }
    }

    return parts.join("\n\n");
  } finally {
    if (pendingClosePromises.length > 0) {
      await Promise.allSettled(pendingClosePromises);
    }
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
