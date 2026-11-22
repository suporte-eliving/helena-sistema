/**
 * Síntese de voz neural do Maestro — Google Cloud Chirp 3: HD como motor
 * primário (via Cloud Text-to-Speech v1 ou Gemini Audio TTS com as mesmas vozes
 * Chirp 3 HD), com queda automática para OpenAI TTS e ElevenLabs.
 *
 * Isolado por organização: lê apenas credenciais ativas e sem erro da própria
 * empresa (`organization_id`) e nunca aceita credencial de login por assinatura.
 */
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { byteaToBuffer, decryptKey } from "@/lib/crypto/aes_gcm";
import type { MaestroVoiceEngineUsed, MaestroVoicePreference } from "@/lib/maestro/types";
import type { createAdminClient } from "@/lib/supabase/admin";

import { sintetizarVoz } from "./sintetizar";
import { textoFalavel } from "./texto-falavel";

export interface Chirp3HdVoiceOption {
  id: string; // "Kore" | "Charon" | "Aoede" | "Fenrir" | "Orus" | "Leda" | "Puck" | "Zephyr"
  fullVoiceName: string; // ex: "pt-BR-Chirp3-HD-Kore"
  label: string;
  gender: "female" | "male";
  description: string;
  openAiFallbackVoice: "coral" | "nova" | "sage" | "ash" | "onyx" | "echo";
}

export const DEFAULT_CHIRP3_VOICE = "Kore";

export const CHIRP3_HD_VOICES: readonly Chirp3HdVoiceOption[] = [
  {
    id: "Kore",
    fullVoiceName: "pt-BR-Chirp3-HD-Kore",
    label: "Kore — Executiva e firme",
    gender: "female",
    description: "Voz feminina clara, segura e direta para comando operacional",
    openAiFallbackVoice: "coral",
  },
  {
    id: "Charon",
    fullVoiceName: "pt-BR-Chirp3-HD-Charon",
    label: "Charon — Executivo e sereno",
    gender: "male",
    description: "Voz masculina grave, calma e analítica para relatórios e decisões",
    openAiFallbackVoice: "ash",
  },
  {
    id: "Aoede",
    fullVoiceName: "pt-BR-Chirp3-HD-Aoede",
    label: "Aoede — Natural e acolhedora",
    gender: "female",
    description: "Voz feminina fluida e conversacional para rotina diária",
    openAiFallbackVoice: "nova",
  },
  {
    id: "Fenrir",
    fullVoiceName: "pt-BR-Chirp3-HD-Fenrir",
    label: "Fenrir — Dinâmico e ágil",
    gender: "male",
    description: "Voz masculina energética para acompanhamento comercial intenso",
    openAiFallbackVoice: "echo",
  },
  {
    id: "Orus",
    fullVoiceName: "pt-BR-Chirp3-HD-Orus",
    label: "Orus — Objetivo e firme",
    gender: "male",
    description: "Voz masculina estável e precisa para conferência financeira e metas",
    openAiFallbackVoice: "onyx",
  },
  {
    id: "Leda",
    fullVoiceName: "pt-BR-Chirp3-HD-Leda",
    label: "Leda — Articulada e leve",
    gender: "female",
    description: "Voz feminina nítida e expressiva para briefings rápidos",
    openAiFallbackVoice: "sage",
  },
  {
    id: "Puck",
    fullVoiceName: "pt-BR-Chirp3-HD-Puck",
    label: "Puck — Próximo e conversacional",
    gender: "male",
    description: "Voz masculina amigável e natural para brainstorm e operação",
    openAiFallbackVoice: "ash",
  },
  {
    id: "Zephyr",
    fullVoiceName: "pt-BR-Chirp3-HD-Zephyr",
    label: "Zephyr — Moderna e cristalina",
    gender: "female",
    description: "Voz feminina limpa e contemporânea para leitura de indicadores",
    openAiFallbackVoice: "coral",
  },
] as const;

export interface SintetizarVozMaestroOptions {
  texto: string;
  voiceNameOverride?: string | null;
  speakingRateOverride?: number | null;
  formatoPreferido?: "mp3" | "ogg_opus";
  fetchImpl?: typeof fetch;
}

export interface SintetizarVozMaestroResult {
  audio: Buffer;
  mimeType: string;
  voiceName: string;
  engineUsed: MaestroVoiceEngineUsed;
  characters: number;
}

const MIN_SPEAKING_RATE = 0.75;
const MAX_SPEAKING_RATE = 1.35;
const DEFAULT_SPEAKING_RATE = 1.0;
const MAX_CARACTERES_MAESTRO = 1800;
const DEFAULT_GEMINI_TTS_MODEL = "gemini-2.5-flash-preview-tts";
const DEFAULT_ELEVENLABS_VOICE_ID = "21m00Tcm4TlvDq8ikWAM";

function resolverOpcaoDeVozChirp3(valor?: string | null): Chirp3HdVoiceOption {
  const padrao = CHIRP3_HD_VOICES[0]!;
  if (typeof valor !== "string") return padrao;
  const limpo = valor.trim().toLowerCase();
  if (!limpo) return padrao;
  const encontrada = CHIRP3_HD_VOICES.find(
    (v) => v.id.toLowerCase() === limpo || v.fullVoiceName.toLowerCase() === limpo,
  );
  return encontrada ?? padrao;
}

function normalizarVelocidade(valor: unknown): number {
  if (typeof valor !== "number" || !Number.isFinite(valor)) {
    return DEFAULT_SPEAKING_RATE;
  }
  return Math.min(MAX_SPEAKING_RATE, Math.max(MIN_SPEAKING_RATE, valor));
}

/**
 * Converte buffer PCM 16-bit signed little-endian cru em contêiner RIFF/WAVE
 * padrão de 44 bytes + payload PCM intacto.
 */
export function pcm16LeParaWav(
  pcmBuffer: Buffer,
  sampleRate = 24000,
  channels = 1,
): Buffer {
  const bitsPerSample = 16;
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  header.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM linear)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmBuffer.length, 40);

  return Buffer.concat([header, pcmBuffer]);
}

/**
 * Lê `organizations.settings.maestro_voice` com defaults seguros e normalizados.
 */
export function lerPreferenciaDeVozDoMaestro(settingsRaw: unknown): MaestroVoicePreference {
  const raiz =
    settingsRaw && typeof settingsRaw === "object"
      ? (settingsRaw as Record<string, unknown>)
      : {};
  const mv =
    raiz.maestro_voice && typeof raiz.maestro_voice === "object"
      ? (raiz.maestro_voice as Record<string, unknown>)
      : {};

  const rawVoice =
    typeof mv.voiceName === "string"
      ? mv.voiceName
      : typeof mv.voice_name === "string"
        ? mv.voice_name
        : DEFAULT_CHIRP3_VOICE;
  const rawRate = mv.speakingRate !== undefined ? mv.speakingRate : mv.speaking_rate;
  const rawAutoListen = mv.autoListen !== undefined ? mv.autoListen : mv.auto_listen;
  const rawAlwaysSpeak = mv.alwaysSpeak !== undefined ? mv.alwaysSpeak : mv.always_speak;

  return {
    voiceName: resolverOpcaoDeVozChirp3(rawVoice).id,
    speakingRate: normalizarVelocidade(rawRate),
    autoListen: typeof rawAutoListen === "boolean" ? rawAutoListen : true,
    alwaysSpeak: typeof rawAlwaysSpeak === "boolean" ? rawAlwaysSpeak : true,
  };
}

interface CredencialCifradaRow {
  id: string;
  provider: string;
  api_key_encrypted: unknown;
  api_key_iv: unknown;
  api_key_tag: unknown;
  models_available: string[] | null;
  validated_at: string | null;
  created_at: string;
}

function decifrarCredencial(cred: CredencialCifradaRow): string | null {
  if (cred.provider === PROVEDOR_POR_ASSINATURA) return null;
  try {
    const chave = decryptKey({
      ciphertext: byteaToBuffer(cred.api_key_encrypted),
      iv: byteaToBuffer(cred.api_key_iv),
      tag: byteaToBuffer(cred.api_key_tag),
    }).trim();
    return chave.length > 0 ? chave : null;
  } catch {
    return null;
  }
}

function escolherModeloGeminiTts(modelsAvailable: string[] | null | undefined): string {
  const lista = (modelsAvailable ?? []).map((m) => m.trim()).filter(Boolean);
  if (lista.includes("gemini-2.5-flash-preview-tts")) {
    return "gemini-2.5-flash-preview-tts";
  }
  if (lista.includes("gemini-2.5-pro-preview-tts")) {
    return "gemini-2.5-pro-preview-tts";
  }
  const terminaComTts = lista.find((m) => m.toLowerCase().endsWith("-tts"));
  if (terminaComTts) return terminaComTts;
  const contemTts = lista.find((m) => m.toLowerCase().includes("tts"));
  if (contemTts) return contemTts;
  return DEFAULT_GEMINI_TTS_MODEL;
}

async function registrarTelemetriaDeVoz(params: {
  admin: ReturnType<typeof createAdminClient>;
  organizationId: string;
  provider: string;
  model: string;
  caracteres: number;
  latencyMs: number;
}): Promise<void> {
  try {
    const costCents = Math.max(0, Math.round((params.caracteres / 1000) * 3));
    await params.admin.from("llm_calls").insert({
      organization_id: params.organizationId,
      provider: params.provider,
      model: params.model,
      purpose: "sintese_de_voz",
      input_tokens: 0,
      output_tokens: 0,
      cost_cents: costCents,
      latency_ms: params.latencyMs,
      status: "ok",
    });
  } catch {
    // Falha de telemetria nunca interrompe a entrega do áudio sintetizado.
  }
}

export async function sintetizarVozDoMaestro(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
  options: SintetizarVozMaestroOptions,
): Promise<SintetizarVozMaestroResult | null> {
  const limpo = textoFalavel(options.texto, MAX_CARACTERES_MAESTRO);
  if (!limpo) return null;

  const formatoPreferido = options.formatoPreferido ?? "mp3";
  const fetchFn = options.fetchImpl ?? fetch;

  const [orgRes, credsRes] = await Promise.all([
    admin.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
    admin
      .from("ai_provider_credentials")
      .select(
        "id, provider, api_key_encrypted, api_key_iv, api_key_tag, models_available, validated_at, created_at",
      )
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .is("validation_error", null)
      .order("validated_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false }),
  ]);

  const settings = orgRes.data?.settings ?? null;
  const preferencia = lerPreferenciaDeVozDoMaestro(settings);
  const voiceOption = resolverOpcaoDeVozChirp3(
    options.voiceNameOverride ?? preferencia.voiceName,
  );
  const speakingRate =
    options.speakingRateOverride !== undefined && options.speakingRateOverride !== null
      ? normalizarVelocidade(options.speakingRateOverride)
      : preferencia.speakingRate;

  const credenciais = ((credsRes.data ?? []) as CredencialCifradaRow[]).filter(
    (c) => c.provider !== PROVEDOR_POR_ASSINATURA,
  );

  // ── Caminho 1: Google Chirp 3: HD (Cloud TTS v1 → Gemini Audio TTS) ────────
  // Quando `ogg_opus` é solicitado (WhatsApp), o Gemini Audio TTS só entrega PCM/WAV;
  // guardamos como último recurso para preferir OpenAI/ElevenLabs em OGG/Opus nativo.
  let fallbackGeminiWav: {
    result: SintetizarVozMaestroResult;
    model: string;
    latencyMs: number;
  } | null = null;

  const credenciaisGoogle = credenciais.filter((c) => c.provider === "google");
  for (const credGoogle of credenciaisGoogle) {
    const googleApiKey = decifrarCredencial(credGoogle);
    if (!googleApiKey) continue;

    // Tentativa 1A — Cloud Text-to-Speech v1 (sem enviar `pitch`, que causa 400 em Chirp 3 HD)
    try {
      const inicio1A = Date.now();
      const res1A = await fetchFn("https://texttospeech.googleapis.com/v1/text:synthesize", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": googleApiKey,
        },
        body: JSON.stringify({
          input: { text: limpo },
          voice: {
            languageCode: "pt-BR",
            name: voiceOption.fullVoiceName,
          },
          audioConfig: {
            audioEncoding: formatoPreferido === "ogg_opus" ? "OGG_OPUS" : "MP3",
            speakingRate,
          },
        }),
      });

      if (res1A.ok) {
        const json1A = (await res1A.json()) as { audioContent?: string };
        if (typeof json1A.audioContent === "string" && json1A.audioContent.length > 0) {
          const audio = Buffer.from(json1A.audioContent, "base64");
          if (audio.length > 0) {
            const mimeType =
              formatoPreferido === "ogg_opus" ? "audio/ogg;codecs=opus" : "audio/mpeg";
            await registrarTelemetriaDeVoz({
              admin,
              organizationId,
              provider: "google",
              model: "chirp-3-hd",
              caracteres: limpo.length,
              latencyMs: Math.max(0, Date.now() - inicio1A),
            });
            return {
              audio,
              mimeType,
              voiceName: voiceOption.id,
              engineUsed: "google_cloud_chirp3_hd",
              characters: limpo.length,
            };
          }
        }
      }
    } catch {
      // Segue automaticamente para a Tentativa 1B (Gemini Audio TTS).
    }

    // Tentativa 1B — Gemini Audio TTS com as mesmas vozes Chirp 3 HD (sem `languageCode` em v1beta)
    try {
      const ttsModel = escolherModeloGeminiTts(credGoogle.models_available);
      const inicio1B = Date.now();
      const res1B = await fetchFn(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
          ttsModel,
        )}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": googleApiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: limpo }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: voiceOption.id,
                  },
                },
              },
            },
          }),
        },
      );

      if (res1B.ok) {
        const json1B = (await res1B.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                inlineData?: {
                  data?: string;
                  mimeType?: string;
                };
              }>;
            };
          }>;
        };
        const partes = json1B.candidates?.[0]?.content?.parts ?? [];
        const inlineData = partes.find(
          (p) => typeof p.inlineData?.data === "string" && p.inlineData.data.length > 0,
        )?.inlineData;

        if (inlineData?.data) {
          const rawBuf = Buffer.from(inlineData.data, "base64");
          if (rawBuf.length > 0) {
            const rawMime = (inlineData.mimeType ?? "").trim();
            const lowerMime = rawMime.toLowerCase();
            let audio: Buffer;
            let mimeType: string;

            if (lowerMime.startsWith("audio/mpeg")) {
              audio = rawBuf;
              mimeType = "audio/mpeg";
            } else if (lowerMime.startsWith("audio/ogg")) {
              audio = rawBuf;
              mimeType = lowerMime.includes("opus") ? "audio/ogg;codecs=opus" : "audio/ogg";
            } else if (
              lowerMime.startsWith("audio/wav") ||
              lowerMime.startsWith("audio/x-wav") ||
              lowerMime.startsWith("audio/wave")
            ) {
              audio = rawBuf;
              mimeType = "audio/wav";
            } else {
              const rateMatch = /rate=(\d+)/i.exec(rawMime);
              const parsedRate = rateMatch?.[1] ? Number(rateMatch[1]) : 24000;
              const sampleRate =
                Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 24000;
              audio = pcm16LeParaWav(rawBuf, sampleRate, 1);
              mimeType = "audio/wav";
            }

            const latencyMs = Math.max(0, Date.now() - inicio1B);
            const resultadoGemini: SintetizarVozMaestroResult = {
              audio,
              mimeType,
              voiceName: voiceOption.id,
              engineUsed: "google_gemini_chirp3_hd",
              characters: limpo.length,
            };

            if (formatoPreferido === "ogg_opus" && !mimeType.startsWith("audio/ogg")) {
              if (!fallbackGeminiWav) {
                fallbackGeminiWav = {
                  result: resultadoGemini,
                  model: ttsModel,
                  latencyMs,
                };
              }
              continue;
            }

            await registrarTelemetriaDeVoz({
              admin,
              organizationId,
              provider: "google",
              model: ttsModel,
              caracteres: limpo.length,
              latencyMs,
            });

            return resultadoGemini;
          }
        }
      }
    } catch {
      // Tenta próxima credencial Google ou cai nos fallbacks abaixo.
    }
  }

  // ── Caminho 2: Fallback OpenAI TTS (`gpt-4o-mini-tts` → `tts-1-hd`) ────────
  const credenciaisOpenAi = credenciais.filter((c) => c.provider === "openai");
  for (const credOpenAi of credenciaisOpenAi) {
    const openAiKey = decifrarCredencial(credOpenAi);
    if (!openAiKey) continue;

    const responseFormat = formatoPreferido === "ogg_opus" ? "opus" : "mp3";
    const mimeType =
      formatoPreferido === "ogg_opus" ? "audio/ogg;codecs=opus" : "audio/mpeg";

    const tentativasOpenAi: ReadonlyArray<{ model: string; voice: string }> = [
      { model: "gpt-4o-mini-tts", voice: voiceOption.openAiFallbackVoice },
      { model: "tts-1-hd", voice: voiceOption.gender === "female" ? "nova" : "onyx" },
    ];

    for (const tentativa of tentativasOpenAi) {
      try {
        const inicioOpenAi = Date.now();
        const resOpenAi = await fetchFn("https://api.openai.com/v1/audio/speech", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${openAiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: tentativa.model,
            voice: tentativa.voice,
            input: limpo,
            response_format: responseFormat,
            speed: speakingRate,
          }),
        });

        if (resOpenAi.ok) {
          const audio = Buffer.from(await resOpenAi.arrayBuffer());
          if (audio.length > 0) {
            await registrarTelemetriaDeVoz({
              admin,
              organizationId,
              provider: "openai",
              model: tentativa.model,
              caracteres: limpo.length,
              latencyMs: Math.max(0, Date.now() - inicioOpenAi),
            });
            return {
              audio,
              mimeType,
              voiceName: tentativa.voice,
              engineUsed: "openai_tts_fallback",
              characters: limpo.length,
            };
          }
        }
      } catch {
        // Segue para a segunda tentativa OpenAI ou para o fallback seguinte.
      }
    }
  }

  // ── Caminho 3: Fallback ElevenLabs (`sintetizarVoz`) ───────────────────────
  const credenciaisElevenLabs = credenciais.filter((c) => c.provider === "elevenlabs");
  const settingsObj =
    settings && typeof settings === "object" ? (settings as Record<string, unknown>) : {};
  const vozOrg =
    settingsObj.voz && typeof settingsObj.voz === "object"
      ? (settingsObj.voz as Record<string, unknown>)
      : {};
  const voiceId =
    typeof vozOrg.voice_id === "string" && vozOrg.voice_id.trim().length > 0
      ? vozOrg.voice_id.trim()
      : DEFAULT_ELEVENLABS_VOICE_ID;
  const modelId =
    typeof vozOrg.model_id === "string" && vozOrg.model_id.trim().length > 0
      ? vozOrg.model_id.trim()
      : undefined;

  for (const credEleven of credenciaisElevenLabs) {
    const elevenKey = decifrarCredencial(credEleven);
    if (!elevenKey) continue;

    try {
      const inicioEleven = Date.now();
      const resultado = await sintetizarVoz(
        {
          apiKey: elevenKey,
          voiceId,
          ...(modelId ? { modelId } : {}),
          texto: limpo,
          formato: formatoPreferido,
        },
        fetchFn,
      );
      await registrarTelemetriaDeVoz({
        admin,
        organizationId,
        provider: "elevenlabs",
        model: modelId ?? "eleven_multilingual_v2",
        caracteres: resultado.caracteres,
        latencyMs: Math.max(0, Date.now() - inicioEleven),
      });
      return {
        audio: resultado.audio,
        mimeType: resultado.mimeType,
        voiceName: voiceId,
        engineUsed: "elevenlabs_fallback",
        characters: resultado.caracteres,
      };
    } catch {
      continue;
    }
  }

  if (fallbackGeminiWav) {
    await registrarTelemetriaDeVoz({
      admin,
      organizationId,
      provider: "google",
      model: fallbackGeminiWav.model,
      caracteres: limpo.length,
      latencyMs: fallbackGeminiWav.latencyMs,
    });
    return fallbackGeminiWav.result;
  }

  return null;
}
