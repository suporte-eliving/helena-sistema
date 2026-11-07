/**
 * POST /api/v1/ai/maestro/transcribe — Transcreve áudio de comando de voz do Maestro
 * usando o glossário operacional vivo da organização e a escada oficial de transcrição.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { loadCredential } from "@/lib/ai/credentials";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { env } from "@/lib/env";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import {
  buildOrgTranscriptionGlossary,
  loadTenantOperationalBlueprint,
} from "@/lib/maestro";
import {
  decidirTranscricao,
  type ConversaDaOrganizacao,
} from "@/lib/messaging/media/escada-de-transcricao";
import {
  camposDeIdioma,
  extFor,
  idiomasDaTranscricao,
  modeloDeTranscricaoEmVigor,
} from "@/lib/messaging/media/transcription";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const MAX_AUDIO_BYTES = 20 * 1024 * 1024; // 20 MB

function chaveDeAmbienteDoProvedor(provider: string): string | null {
  if (provider === "openai") return env.OPENAI_API_KEY.trim() || null;
  if (provider === "anthropic") return env.ANTHROPIC_API_KEY.trim() || null;
  if (provider === "openrouter") return env.OPENROUTER_API_KEY.trim() || null;
  return null;
}

async function transcreverOpenaiComGlossario(params: {
  audio: Buffer;
  mime: string;
  apiKey: string;
  model: string;
  baseUrl?: string;
  languages: readonly string[];
  glossaryPrompt: string;
}): Promise<string> {
  const rawBase = (params.baseUrl?.trim() || "https://api.openai.com").replace(/\/+$/, "");
  const base = rawBase.replace(/\/v1$/, "");
  const form = new FormData();
  form.append("model", params.model);
  form.append(
    "file",
    new Blob([new Uint8Array(params.audio)], { type: params.mime.split(";")[0]!.trim() }),
    `audio.${extFor(params.mime)}`,
  );
  for (const [campo, valor] of camposDeIdioma(params.model, params.languages)) {
    form.append(campo, valor);
  }
  if (params.glossaryPrompt.trim().length > 0) {
    form.append("prompt", params.glossaryPrompt.trim().slice(0, 800));
  }

  const res = await fetch(`${base}/v1/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${params.apiKey}` },
    body: form,
  });

  if (!res.ok) {
    throw new Error(`transcription_${res.status}`);
  }
  const json = (await res.json()) as { text?: string };
  return (json.text ?? "").trim();
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const supportErr = await requireSupportWrite();
  if (supportErr) return supportErr;

  const authz = await requireRole("agent", {
    requestId,
    resource: "maestro_missions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return fail("invalid_request", "Formulário de áudio inválido.", 400, { requestId });
  }

  const audioField = formData.get("audio");
  if (!audioField || !(audioField instanceof Blob)) {
    return fail("validation_failed", "Envie o arquivo de áudio no campo 'audio'.", 400, {
      requestId,
    });
  }

  if (audioField.size === 0) {
    return fail("validation_failed", "O arquivo de áudio está vazio.", 400, { requestId });
  }

  if (audioField.size > MAX_AUDIO_BYTES) {
    return fail("payload_too_large", "O áudio excede o limite máximo de 20 MB.", 413, {
      requestId,
    });
  }

  const arrayBuffer = await audioField.arrayBuffer();
  const audioBuffer = Buffer.from(arrayBuffer);
  const mimeType = audioField.type || "audio/webm";
  const orgId = authz.org.orgId;
  const admin = createAdminClient();

  const [credsRes, orgRes, bindingRes, glossaryPrompt] = await Promise.all([
    admin
      .from("ai_provider_credentials")
      .select("id, provider, is_active, validated_at")
      .eq("organization_id", orgId)
      .eq("is_active", true)
      .not("validated_at", "is", null)
      .order("validated_at", { ascending: false }),
    admin.from("organizations").select("settings").eq("id", orgId).maybeSingle(),
    admin
      .from("ai_purpose_bindings")
      .select("provider, model_id, credential_id, is_enabled")
      .eq("organization_id", orgId)
      .eq("purpose", "transcricao_de_audio")
      .maybeSingle(),
    loadTenantOperationalBlueprint(orgId)
      .then((bp) => buildOrgTranscriptionGlossary(bp) ?? "")
      .catch((err) => {
        logger.warn("[maestro/transcribe] glossário indisponível; seguindo sem glossário", {
          requestId,
          organization_id: orgId,
          error: err instanceof Error ? err.message : String(err),
        });
        return "";
      }),
  ]);

  const credenciaisValidadas = credsRes.data ?? [];

  const carregarChaveDoProvedor = async (
    provider: string,
    preferredCredentialId?: string | null,
  ): Promise<{ apiKey: string; baseUrl: string | null } | null> => {
    const candidatas = preferredCredentialId
      ? [
          ...credenciaisValidadas.filter((c) => c.id === preferredCredentialId),
          ...credenciaisValidadas.filter(
            (c) => c.provider === provider && c.id !== preferredCredentialId,
          ),
        ]
      : credenciaisValidadas.filter((c) => c.provider === provider);

    for (const cand of candidatas) {
      try {
        const decifrada = await loadCredential(cand.id, orgId);
        return { apiKey: decifrada.apiKey, baseUrl: decifrada.baseUrl };
      } catch {
        continue;
      }
    }

    const doAmbiente = chaveDeAmbienteDoProvedor(provider);
    return doAmbiente ? { apiKey: doAmbiente, baseUrl: null } : null;
  };

  const settingsLlm = (
    (orgRes.data?.settings as { llm?: { provider?: string; default_model?: string } } | null)
      ?.llm ?? null
  );

  let conversaDaOrg: ConversaDaOrganizacao | null = null;
  if (settingsLlm?.provider && settingsLlm?.default_model) {
    const credConversa = await carregarChaveDoProvedor(settingsLlm.provider);
    if (credConversa) {
      conversaDaOrg = {
        provider: settingsLlm.provider,
        apiKey: credConversa.apiKey,
        modelId: settingsLlm.default_model,
        baseUrl: credConversa.baseUrl,
      };
    }
  }

  let chaveOpenaiResolvida: string | null = null;
  const idiomasConfigurados = idiomasDaTranscricao(env.TRANSCRIPTION_LANGUAGES);
  const idiomasEfetivos = idiomasConfigurados.length > 0 ? idiomasConfigurados : ["pt"];

  const decisao = await decidirTranscricao({
    conversa: conversaDaOrg,
    idiomas: idiomasEfetivos,
    chaveOpenai: async () => {
      const cred = await carregarChaveDoProvedor("openai");
      chaveOpenaiResolvida = cred?.apiKey ?? null;
      return chaveOpenaiResolvida;
    },
    elevenlabsEscolhido: async () => {
      const b = bindingRes.data;
      if (!b?.is_enabled || b.provider !== "elevenlabs") return null;
      const cred = await carregarChaveDoProvedor("elevenlabs", b.credential_id);
      if (!cred) return null;
      return { apiKey: cred.apiKey, modelId: b.model_id || "scribe_v1" };
    },
  });

  if (!decisao.transcriber) {
    return fail(
      "ai_provider_error",
      "Nenhuma credencial de transcrição ativa foi encontrada. Conecte uma chave OpenAI ou um provedor com suporte a áudio em Provedores de IA.",
      422,
      { requestId, details: { motivo: decisao.motivo } },
    );
  }

  try {
    let textoTranscrito = "";

    if (
      glossaryPrompt.trim().length > 0 &&
      (decisao.origem === "padrao_openai_compativel" ||
        decisao.origem === "servico_da_instalacao")
    ) {
      const apiKeyParaWhisper =
        decisao.origem === "servico_da_instalacao"
          ? env.TRANSCRIPTION_API_KEY.trim()
          : (chaveOpenaiResolvida ?? "");
      const modeloWhisper =
        decisao.anuncio.modelId ??
        modeloDeTranscricaoEmVigor({
          model: env.TRANSCRIPTION_MODEL,
          apiKey: env.TRANSCRIPTION_API_KEY,
          baseUrl: env.TRANSCRIPTION_BASE_URL,
        });

      if (apiKeyParaWhisper) {
        try {
          textoTranscrito = await transcreverOpenaiComGlossario({
            audio: audioBuffer,
            mime: mimeType,
            apiKey: apiKeyParaWhisper,
            model: modeloWhisper,
            baseUrl:
              decisao.origem === "servico_da_instalacao"
                ? env.TRANSCRIPTION_BASE_URL || undefined
                : undefined,
            languages: idiomasEfetivos,
            glossaryPrompt,
          });
        } catch {
          textoTranscrito = await decisao.transcriber.transcribe(audioBuffer, mimeType);
        }
      } else {
        textoTranscrito = await decisao.transcriber.transcribe(audioBuffer, mimeType);
      }
    } else {
      textoTranscrito = await decisao.transcriber.transcribe(audioBuffer, mimeType);
    }

    return ok(
      {
        text: textoTranscrito.trim(),
        provider: decisao.anuncio.provider,
        model: decisao.anuncio.modelId,
      },
      { requestId },
    );
  } catch (err) {
    logger.error("[maestro/transcribe] falha ao transcrever áudio", {
      requestId,
      organization_id: orgId,
      origem: decisao.origem,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail(
      "ai_provider_error",
      "Falha ao transcrever o áudio com o provedor configurado. Tente novamente.",
      502,
      { requestId },
    );
  }
}
