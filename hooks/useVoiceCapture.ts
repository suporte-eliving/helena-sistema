"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { ApiError, type ApiErrorBody } from "@/lib/api/types";
import { HEADER_ORG_DA_ABA, orgDaAba } from "@/lib/auth/org-da-aba";
import { randomId } from "@/lib/random-id";

const PREFERRED_MIMES = [
  "audio/ogg;codecs=opus",
  "audio/webm;codecs=opus",
  "audio/mp4",
] as const;

const VAD_INTERVAL_MS = 90;
const NO_SPEECH_TIMEOUT_MS = 12_000;

function extensaoDaGravacao(mime: string): "ogg" | "webm" | "m4a" {
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mp4") || mime.includes("aac") || mime.includes("m4a")) return "m4a";
  return "webm";
}

function escolherMimeSuportado(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return PREFERRED_MIMES.find((m) => MediaRecorder.isTypeSupported(m));
}

function resolverConstrutorAudioContext(): (new () => AudioContext) | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & { webkitAudioContext?: new () => AudioContext };
  return window.AudioContext ?? win.webkitAudioContext ?? null;
}

export interface VoiceTranscriptionResult {
  text: string;
  provider: string;
  model: string | null;
}

export interface StartVoiceRecordingOptions {
  autoStopOnSilence?: boolean;
  silenceDurationMs?: number;
  silenceRmsThreshold?: number;
  maxDurationMs?: number;
}

export interface UseVoiceCaptureOptions extends StartVoiceRecordingOptions {
  onTranscribed?: (text: string, meta: VoiceTranscriptionResult) => void;
  onError?: (error: unknown) => void;
  onSilenceTimeout?: () => void;
}

export function useVoiceCapture(options: UseVoiceCaptureOptions = {}) {
  const t = useT();
  const [isRecording, setIsRecording] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const vadTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const discardRef = useRef(false);
  const startingRef = useRef(false);
  const generationRef = useRef(0);
  const pendingStopResolveRef = useRef<((value: VoiceTranscriptionResult | null) => void) | null>(
    null,
  );

  const onTranscribedRef = useRef(options.onTranscribed);
  const onErrorRef = useRef(options.onError);
  const onSilenceTimeoutRef = useRef(options.onSilenceTimeout);
  const defaultVadOptionsRef = useRef({
    autoStopOnSilence: options.autoStopOnSilence ?? false,
    silenceDurationMs: options.silenceDurationMs ?? 1500,
    silenceRmsThreshold: options.silenceRmsThreshold ?? 0.018,
    maxDurationMs: options.maxDurationMs ?? 45_000,
  });

  useEffect(() => {
    onTranscribedRef.current = options.onTranscribed;
    onErrorRef.current = options.onError;
    onSilenceTimeoutRef.current = options.onSilenceTimeout;
    defaultVadOptionsRef.current = {
      autoStopOnSilence: options.autoStopOnSilence ?? false,
      silenceDurationMs: options.silenceDurationMs ?? 1500,
      silenceRmsThreshold: options.silenceRmsThreshold ?? 0.018,
      maxDurationMs: options.maxDurationMs ?? 45_000,
    };
  }, [
    options.onTranscribed,
    options.onError,
    options.onSilenceTimeout,
    options.autoStopOnSilence,
    options.silenceDurationMs,
    options.silenceRmsThreshold,
    options.maxDurationMs,
  ]);

  useEffect(() => {
    if (!isRecording) return;
    const timer = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [isRecording]);

  const cleanupStream = useCallback(() => {
    if (vadTimerRef.current !== null) {
      clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      void ctx.close().catch(() => {});
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setAudioLevel(0);
  }, []);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
      discardRef.current = true;
      if (recorderRef.current?.state === "recording") {
        recorderRef.current.stop();
      }
      cleanupStream();
    };
  }, [cleanupStream]);

  const transcreverBlob = useCallback(
    async (blob: Blob, mime: string): Promise<VoiceTranscriptionResult | null> => {
      setIsTranscribing(true);
      const requestId = randomId();
      try {
        const form = new FormData();
        form.append("audio", blob, `maestro-voz.${extensaoDaGravacao(mime)}`);

        const headers: Record<string, string> = {
          Accept: "application/json",
          "X-Request-Id": requestId,
        };
        const aba = orgDaAba();
        if (aba?.orgId) {
          headers[HEADER_ORG_DA_ABA] = aba.orgId;
        }

        const res = await fetch("/api/v1/ai/maestro/transcribe", {
          method: "POST",
          headers,
          body: form,
          credentials: "same-origin",
        });

        const json = (await res.json().catch(() => ({}))) as Partial<ApiErrorBody> & {
          data?: VoiceTranscriptionResult;
        };

        if (!res.ok || !json.data) {
          const errInfo = json.error;
          throw new ApiError(
            res.status,
            errInfo?.code ?? "transcription_failed",
            errInfo?.details,
            errInfo?.request_id ?? requestId,
            errInfo?.message ?? t("Não foi possível transcrever o áudio."),
          );
        }

        const textoLimpo = json.data.text.trim();
        const resultado: VoiceTranscriptionResult = {
          text: textoLimpo,
          provider: json.data.provider,
          model: json.data.model ?? null,
        };
        onTranscribedRef.current?.(textoLimpo, resultado);
        return resultado;
      } catch (err) {
        if (onErrorRef.current) {
          onErrorRef.current(err);
        } else {
          showApiError(err);
        }
        return null;
      } finally {
        setIsTranscribing(false);
      }
    },
    [t],
  );

  const startRecording = useCallback(
    async (overrideOptions?: StartVoiceRecordingOptions): Promise<boolean> => {
      if (startingRef.current || isRecording || isTranscribing) return false;
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        const err = new Error(
          t("Seu navegador não suporta gravação de áudio neste ambiente."),
        );
        if (onErrorRef.current) onErrorRef.current(err);
        else showApiError(err);
        return false;
      }

      const optsLimpos =
        overrideOptions &&
        typeof overrideOptions === "object" &&
        !("nativeEvent" in overrideOptions)
          ? overrideOptions
          : undefined;

      const autoStopActive =
        optsLimpos?.autoStopOnSilence ?? defaultVadOptionsRef.current.autoStopOnSilence;
      const silenceDurationMs =
        optsLimpos?.silenceDurationMs ?? defaultVadOptionsRef.current.silenceDurationMs;
      const silenceRmsThreshold =
        optsLimpos?.silenceRmsThreshold ?? defaultVadOptionsRef.current.silenceRmsThreshold;
      const maxDurationMs =
        optsLimpos?.maxDurationMs ?? defaultVadOptionsRef.current.maxDurationMs;

      startingRef.current = true;
      const generation = generationRef.current;

      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (generation !== generationRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return false;
        }

        streamRef.current = stream;
        const mime = escolherMimeSuportado();
        const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
        chunksRef.current = [];
        discardRef.current = false;

        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            chunksRef.current.push(event.data);
          }
        };

        recorder.onstop = () => {
          cleanupStream();
          setIsRecording(false);
          setElapsedSeconds(0);

          const resolver = pendingStopResolveRef.current;
          pendingStopResolveRef.current = null;

          if (discardRef.current || chunksRef.current.length === 0) {
            resolver?.(null);
            return;
          }

          const recordedType = recorder.mimeType || mime || "audio/webm";
          const blob = new Blob(chunksRef.current, { type: recordedType });
          chunksRef.current = [];

          void transcreverBlob(blob, recordedType).then((res) => {
            resolver?.(res);
          });
        };

        recorderRef.current = recorder;
        recorder.start(250);
        setIsRecording(true);
        setElapsedSeconds(0);
        setAudioLevel(0);

        // Conecta análise leve de nível e detecção de atividade de voz (VAD) quando suportado
        const AudioContextCtor = resolverConstrutorAudioContext();
        if (AudioContextCtor) {
          try {
            const audioCtx = new AudioContextCtor();
            audioCtxRef.current = audioCtx;
            if (audioCtx.state === "suspended") {
              void audioCtx.resume().catch(() => {});
            }
            const source = audioCtx.createMediaStreamSource(stream);
            const analyser = audioCtx.createAnalyser();
            analyser.fftSize = 512;
            source.connect(analyser);

            const floatSamples =
              typeof analyser.getFloatTimeDomainData === "function"
                ? new Float32Array(analyser.fftSize)
                : null;
            const byteSamples = !floatSamples ? new Uint8Array(analyser.fftSize) : null;

            const startedAtMs = Date.now();
            let consecutiveSpeechFrames = 0;
            let hasDetectedSpeech = false;
            let silenceSinceMs: number | null = null;
            let autoStopped = false;

            vadTimerRef.current = setInterval(() => {
              if (autoStopped || recorder.state !== "recording") return;

              let sumSquares = 0;
              if (floatSamples) {
                analyser.getFloatTimeDomainData(floatSamples);
                for (let i = 0; i < floatSamples.length; i += 1) {
                  const s = floatSamples[i] ?? 0;
                  sumSquares += s * s;
                }
              } else if (byteSamples) {
                analyser.getByteTimeDomainData(byteSamples);
                for (let i = 0; i < byteSamples.length; i += 1) {
                  const s = ((byteSamples[i] ?? 128) - 128) / 128;
                  sumSquares += s * s;
                }
              }

              const sampleCount = floatSamples?.length ?? byteSamples?.length ?? 1;
              const rms = Math.sqrt(sumSquares / sampleCount);
              const nivel = Math.min(100, Math.round(rms * 320));
              setAudioLevel(nivel);

              if (!autoStopActive) return;

              const now = Date.now();
              const totalMs = now - startedAtMs;

              if (rms >= silenceRmsThreshold) {
                consecutiveSpeechFrames += 1;
                silenceSinceMs = null;
                if (consecutiveSpeechFrames >= 2) {
                  hasDetectedSpeech = true;
                }
              } else {
                consecutiveSpeechFrames = 0;
                if (hasDetectedSpeech) {
                  if (silenceSinceMs === null) {
                    silenceSinceMs = now;
                  } else if (now - silenceSinceMs >= silenceDurationMs) {
                    autoStopped = true;
                    discardRef.current = false;
                    recorder.stop();
                    return;
                  }
                } else if (totalMs >= NO_SPEECH_TIMEOUT_MS) {
                  autoStopped = true;
                  discardRef.current = true;
                  recorder.stop();
                  onSilenceTimeoutRef.current?.();
                  return;
                }
              }

              if (totalMs >= maxDurationMs) {
                autoStopped = true;
                discardRef.current = !hasDetectedSpeech;
                recorder.stop();
                if (!hasDetectedSpeech) {
                  onSilenceTimeoutRef.current?.();
                }
              }
            }, VAD_INTERVAL_MS);
          } catch {
            // Se o ambiente não permitir AudioContext, a gravação manual segue funcionando.
          }
        }

        return true;
      } catch {
        if (generation !== generationRef.current) return false;
        cleanupStream();
        const err = new Error(
          t("Não consegui acessar o microfone. Verifique a permissão do navegador."),
        );
        if (onErrorRef.current) onErrorRef.current(err);
        else showApiError(err);
        return false;
      } finally {
        startingRef.current = false;
      }
    },
    [cleanupStream, isRecording, isTranscribing, t, transcreverBlob],
  );

  const stopRecording = useCallback(async (): Promise<VoiceTranscriptionResult | null> => {
    if (!recorderRef.current || recorderRef.current.state !== "recording") {
      return null;
    }
    discardRef.current = false;
    return new Promise<VoiceTranscriptionResult | null>((resolve) => {
      pendingStopResolveRef.current = resolve;
      recorderRef.current?.stop();
    });
  }, []);

  const cancelRecording = useCallback((): void => {
    discardRef.current = true;
    if (recorderRef.current && recorderRef.current.state === "recording") {
      recorderRef.current.stop();
    } else {
      cleanupStream();
      setIsRecording(false);
      setElapsedSeconds(0);
    }
  }, [cleanupStream]);

  return {
    startRecording,
    stopRecording,
    cancelRecording,
    isRecording,
    elapsedSeconds,
    isTranscribing,
    audioLevel,
  };
}
