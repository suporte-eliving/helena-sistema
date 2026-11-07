import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.AI_CRED_AES_KEY = Buffer.alloc(32, 9).toString("base64");
});

import {
  CHIRP3_HD_VOICES,
  DEFAULT_CHIRP3_VOICE,
  lerPreferenciaDeVozDoMaestro,
  pcm16LeParaWav,
  sintetizarVozDoMaestro,
} from "@/lib/ai/voz/sintetizar-google-chirp3";
import { bufToBytea, encryptKey } from "@/lib/crypto/aes_gcm";
import type { createAdminClient } from "@/lib/supabase/admin";

interface CredencialMock {
  id: string;
  provider: string;
  api_key_encrypted: string;
  api_key_iv: string;
  api_key_tag: string;
  models_available: string[] | null;
  validated_at: string | null;
  created_at: string;
}

function criarCredencialCifrada(
  provider: string,
  plaintextKey: string,
  modelsAvailable: string[] | null = null,
): CredencialMock {
  const enc = encryptKey(plaintextKey);
  return {
    id: `cred-${provider}`,
    provider,
    api_key_encrypted: bufToBytea(enc.ciphertext),
    api_key_iv: bufToBytea(enc.iv),
    api_key_tag: bufToBytea(enc.tag),
    models_available: modelsAvailable,
    validated_at: "2026-11-06T20:00:00.000Z",
    created_at: "2026-11-06T19:00:00.000Z",
  };
}

function criarAdminMock(params: {
  settings?: Record<string, unknown> | null;
  credentials?: CredencialMock[];
}) {
  const insertsLlmCalls: Array<Record<string, unknown>> = [];

  const admin = {
    from(table: string) {
      if (table === "organizations") {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({
            data: { settings: params.settings ?? {} },
            error: null,
          }),
        };
        return chain;
      }
      if (table === "ai_provider_credentials") {
        const chain = {
          select: () => chain,
          eq: () => chain,
          is: () => chain,
          order: () => chain,
          then(
            onfulfilled?: (value: { data: CredencialMock[]; error: null }) => unknown,
          ) {
            return Promise.resolve({
              data: params.credentials ?? [],
              error: null,
            }).then(onfulfilled);
          },
        };
        return chain;
      }
      if (table === "llm_calls") {
        return {
          insert: async (payload: Record<string, unknown>) => {
            insertsLlmCalls.push(payload);
            return { data: null, error: null };
          },
        };
      }
      throw new Error(`Tabela não esperada no teste: ${table}`);
    },
  } as unknown as ReturnType<typeof createAdminClient>;

  return { admin, insertsLlmCalls };
}

describe("sintetizar-google-chirp3 — catálogo, WAV e motor de síntese do Maestro", () => {
  it("expõe as 8 vozes oficiais Chirp 3: HD com prefixo pt-BR-Chirp3-HD- e Kore como padrão", () => {
    expect(DEFAULT_CHIRP3_VOICE).toBe("Kore");
    expect(CHIRP3_HD_VOICES).toHaveLength(8);
    expect(CHIRP3_HD_VOICES.map((v) => v.id)).toEqual([
      "Kore",
      "Charon",
      "Aoede",
      "Fenrir",
      "Orus",
      "Leda",
      "Puck",
      "Zephyr",
    ]);

    for (const voz of CHIRP3_HD_VOICES) {
      expect(voz.fullVoiceName).toBe(`pt-BR-Chirp3-HD-${voz.id}`);
      expect(voz.label.length).toBeGreaterThan(5);
      expect(voz.description.length).toBeGreaterThan(10);
      expect(["female", "male"]).toContain(voz.gender);
      expect(["coral", "nova", "sage", "ash", "onyx", "echo"]).toContain(
        voz.openAiFallbackVoice,
      );
    }
  });

  it("pcm16LeParaWav monta cabeçalho RIFF/WAVE de 44 bytes válido e preserva o payload PCM intacto", () => {
    const pcm = Buffer.from([0x10, 0x00, 0xf0, 0xff, 0x20, 0x01, 0xe0, 0xfe]);
    const wav = pcm16LeParaWav(pcm, 24000, 1);

    expect(wav.length).toBe(44 + pcm.length);
    expect(wav.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(wav.readUInt32LE(4)).toBe(36 + pcm.length);
    expect(wav.subarray(8, 12).toString("ascii")).toBe("WAVE");
    expect(wav.subarray(12, 16).toString("ascii")).toBe("fmt ");
    expect(wav.readUInt32LE(16)).toBe(16);
    expect(wav.readUInt16LE(20)).toBe(1); // formato PCM linear
    expect(wav.readUInt16LE(22)).toBe(1); // 1 canal
    expect(wav.readUInt32LE(24)).toBe(24000); // sampleRate
    expect(wav.readUInt32LE(28)).toBe(48000); // byteRate = 24000 * 1 * 2
    expect(wav.readUInt16LE(32)).toBe(2); // blockAlign = 1 * 2
    expect(wav.readUInt16LE(34)).toBe(16); // bitsPerSample = 16
    expect(wav.subarray(36, 40).toString("ascii")).toBe("data");
    expect(wav.readUInt32LE(40)).toBe(pcm.length);
    expect(wav.subarray(44).equals(pcm)).toBe(true);
  });

  it("lerPreferenciaDeVozDoMaestro normaliza nomes de voz, aplica clamp em speakingRate e garante defaults", () => {
    expect(lerPreferenciaDeVozDoMaestro(null)).toEqual({
      voiceName: "Kore",
      speakingRate: 1,
      autoListen: true,
      alwaysSpeak: true,
    });

    expect(
      lerPreferenciaDeVozDoMaestro({
        maestro_voice: {
          voice_name: "charon",
          speaking_rate: 2.2,
          auto_listen: false,
          always_speak: false,
        },
      }),
    ).toEqual({
      voiceName: "Charon",
      speakingRate: 1.35,
      autoListen: false,
      alwaysSpeak: false,
    });

    expect(
      lerPreferenciaDeVozDoMaestro({
        maestro_voice: {
          voiceName: "pt-BR-Chirp3-HD-Aoede",
          speakingRate: 0.3,
        },
      }),
    ).toEqual({
      voiceName: "Aoede",
      speakingRate: 0.75,
      autoListen: true,
      alwaysSpeak: true,
    });

    expect(
      lerPreferenciaDeVozDoMaestro({
        maestro_voice: {
          voice_name: "VozInexistente",
        },
      }).voiceName,
    ).toBe("Kore");
  });

  it("sintetizarVozDoMaestro usa Google Cloud TTS (google_cloud_chirp3_hd) direto sem enviar pitch", async () => {
    const mp3Falso = Buffer.from("ID3-chirp3-hd-audio-payload");
    const { admin, insertsLlmCalls } = criarAdminMock({
      settings: {
        maestro_voice: { voice_name: "Leda", speaking_rate: 1.1 },
      },
      credentials: [criarCredencialCifrada("google", "AIzaSyChaveGoogleTeste1234")],
    });

    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        input: { text: string };
        voice: { languageCode: string; name: string };
        audioConfig: Record<string, unknown>;
      };
      expect(body.voice.languageCode).toBe("pt-BR");
      expect(body.voice.name).toBe("pt-BR-Chirp3-HD-Leda");
      expect(body.audioConfig.audioEncoding).toBe("MP3");
      expect(body.audioConfig.speakingRate).toBe(1.1);
      expect("pitch" in body.audioConfig).toBe(false);

      return new Response(
        JSON.stringify({ audioContent: mp3Falso.toString("base64") }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await sintetizarVozDoMaestro(admin, "org-1", {
      texto: "Resumo operacional pronto: R$ 1.500,00 faturados hoje.",
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://texttospeech.googleapis.com/v1/text:synthesize",
    );
    expect(res).not.toBeNull();
    expect(res?.engineUsed).toBe("google_cloud_chirp3_hd");
    expect(res?.voiceName).toBe("Leda");
    expect(res?.mimeType).toBe("audio/mpeg");
    expect(res?.audio.equals(mp3Falso)).toBe(true);
    expect(insertsLlmCalls).toHaveLength(1);
    expect(insertsLlmCalls[0]?.purpose).toBe("sintese_de_voz");
    expect(insertsLlmCalls[0]?.provider).toBe("google");
    expect(insertsLlmCalls[0]?.model).toBe("chirp-3-hd");
  });

  it("faz fallback automático de Cloud TTS (403) para Gemini Audio TTS convertendo PCM 24kHz em WAV", async () => {
    const pcmCru = Buffer.from([0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]);
    const { admin, insertsLlmCalls } = criarAdminMock({
      settings: { maestro_voice: { voice_name: "Charon" } },
      credentials: [
        criarCredencialCifrada("google", "AIzaSyGeminiStudioKey9999", [
          "gemini-2.5-pro",
          "gemini-2.5-pro-preview-tts",
        ]),
      ],
    });

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes("texttospeech.googleapis.com")) {
        return new Response(JSON.stringify({ error: { code: 403 } }), { status: 403 });
      }
      expect(urlStr).toContain(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro-preview-tts:generateContent",
      );
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        generationConfig?: { speechConfig?: Record<string, unknown> };
      };
      expect(body.generationConfig?.speechConfig).toBeDefined();
      expect("languageCode" in (body.generationConfig?.speechConfig ?? {})).toBe(false);

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "audio/L16;codec=pcm;rate=24000",
                      data: pcmCru.toString("base64"),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await sintetizarVozDoMaestro(admin, "org-2", {
      texto: "Relatório financeiro conferido com sucesso.",
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res).not.toBeNull();
    expect(res?.engineUsed).toBe("google_gemini_chirp3_hd");
    expect(res?.voiceName).toBe("Charon");
    expect(res?.mimeType).toBe("audio/wav");
    expect(res?.audio.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(res?.audio.length).toBe(44 + pcmCru.length);
    expect(res?.audio.subarray(44).equals(pcmCru)).toBe(true);
    expect(insertsLlmCalls).toHaveLength(1);
    expect(insertsLlmCalls[0]?.model).toBe("gemini-2.5-pro-preview-tts");
  });

  it("faz fallback para OpenAI TTS (openai_tts_fallback) quando não há chave Google e ignora openai-assinatura", async () => {
    const mp3OpenAi = Buffer.from("ID3-openai-fallback-mp3");
    const { admin, insertsLlmCalls } = criarAdminMock({
      settings: { maestro_voice: { voice_name: "Aoede", speaking_rate: 1.05 } },
      credentials: [
        criarCredencialCifrada("openai-assinatura", '{"access_token":"tok"}'),
        criarCredencialCifrada("openai", "sk-proj-chaveOpenAiReal5678"),
      ],
    });

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://api.openai.com/v1/audio/speech");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer sk-proj-chaveOpenAiReal5678");
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      expect(body.model).toBe("gpt-4o-mini-tts");
      expect(body.voice).toBe("nova");
      expect(body.response_format).toBe("mp3");
      expect(body.speed).toBe(1.05);

      return new Response(mp3OpenAi, {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      });
    });

    const res = await sintetizarVozDoMaestro(admin, "org-3", {
      texto: "Três compromissos confirmados para amanhã cedo.",
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res).not.toBeNull();
    expect(res?.engineUsed).toBe("openai_tts_fallback");
    expect(res?.voiceName).toBe("nova");
    expect(res?.mimeType).toBe("audio/mpeg");
    expect(res?.audio.equals(mp3OpenAi)).toBe(true);
    expect(insertsLlmCalls).toHaveLength(1);
    expect(insertsLlmCalls[0]?.provider).toBe("openai");
    expect(insertsLlmCalls[0]?.purpose).toBe("sintese_de_voz");
  });
});
