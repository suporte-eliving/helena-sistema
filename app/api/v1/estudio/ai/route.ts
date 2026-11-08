import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { podeAdministrarEmpresa } from "@/lib/auth/pode-administrar-empresa";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin } from "@/lib/auth/types";
import {
  normalizarOrgIdDoEstudio,
  segredoDoProxyEstudio,
  verificarCabecalhosProxyEstudio,
} from "@/lib/estudio/assinatura-proxy";
import {
  atualizarModelosOpenAiEditorEstudio,
  cancelarAgenteEditorNaVps,
  concluirLoginOauthOpenAiEstudio,
  conectarCredencialValidadaAoVivo,
  consultarFluxoOauthOpenAiEstudio,
  desconectarContaIaEstudio,
  diagnosticarContasIaDoEstudio,
  dispararAgenteEditorNaVps,
  iniciarLoginOauthOpenAiEstudio,
  salvarPreferenciaOpenAiEditorEstudio,
  testarConexaoVivaEstudio,
} from "@/lib/estudio/contas-ia";
import {
  conectarChaveElevenLabsAoVivo,
  desconectarElevenLabsEstudio,
  diagnosticarElevenLabsEstudio,
  listarVozesElevenLabsEstudio,
  salvarPreferenciasElevenLabsEstudio,
  sintetizarLocucaoElevenLabsEstudio,
} from "@/lib/estudio/elevenlabs";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { gerarCopySocialMultiRede } from "@/lib/estudio/social-copy-ai";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { requireSupportWrite } from "@/lib/impersonate/support";

export const dynamic = "force-dynamic";

const TEXTO_PREVIA_VOZ_PADRAO =
  "Olá! Esta é uma prévia da minha voz para narrar os seus vídeos e Reels.";

const queryGetSchema = z.object({
  flowId: z.string().uuid().optional(),
});

const postBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("openai_oauth_start"),
  }),
  z.object({
    action: z.literal("openai_oauth_complete"),
    flowId: z.string().uuid(),
    callbackUrl: z.string().trim().min(10).max(4096),
  }),
  z.object({
    action: z.literal("save_provider_key"),
    provider: z.enum(["openai", "anthropic"]),
    apiKey: z.string().trim().min(16).max(4096),
    label: z.string().trim().min(1).max(80).optional(),
  }),
  z.object({
    action: z.literal("disconnect_provider"),
    provider: z.enum(["openai-assinatura", "openai", "anthropic"]),
    credentialId: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal("refresh_openai_editor_models"),
    authKind: z.enum(["subscription", "api_key"]),
  }),
  z.object({
    action: z.literal("save_openai_editor_settings"),
    authKind: z.enum(["subscription", "api_key"]),
    model: z.string().trim().min(1).max(200),
  }),
  z.object({
    action: z.literal("test_live"),
    provider: z.enum(["openai", "claude"]),
    authKind: z.enum(["subscription", "api_key"]).optional(),
  }),
  z.object({
    action: z.literal("run_editor_agent"),
    taskId: z.string().trim().min(1).max(160),
    projectId: z.string().trim().min(1).max(160),
    mcpToken: z.string().regex(/^[0-9a-f]{64}$/i),
    providerChoice: z.enum(["openai", "claude"]),
  }),
  z.object({
    action: z.literal("cancel_editor_agent"),
    taskId: z.string().trim().min(1).max(160),
  }),
  z.object({
    action: z.literal("save_elevenlabs_key"),
    apiKey: z.string().min(10).max(500),
    label: z.string().max(120).optional(),
  }),
  z.object({
    action: z.literal("disconnect_elevenlabs"),
    credentialId: z.string().uuid().optional(),
  }),
  z.object({
    action: z.literal("save_elevenlabs_settings"),
    voiceId: z.string().max(200).optional(),
    voiceName: z.string().max(200).optional(),
    modelId: z.string().max(200).optional(),
    stability: z.number().min(0).max(1).optional(),
    similarityBoost: z.number().min(0).max(1).optional(),
  }),
  z.object({
    action: z.literal("list_elevenlabs_voices"),
  }),
  z.object({
    action: z.literal("preview_elevenlabs_voice"),
    voiceId: z.string().max(200).optional(),
    modelId: z.string().max(200).optional(),
    text: z.string().max(400).optional(),
  }),
  z.object({
    action: z.literal("synthesize_elevenlabs_voiceover"),
    text: z.string().max(4000).optional(),
    autoPrompt: z.string().max(4000).optional(),
    clipNames: z.array(z.string().max(260)).max(30).optional(),
    targetDurationSeconds: z.number().min(3).max(180).optional(),
    voiceId: z.string().max(200).optional(),
    modelId: z.string().max(200).optional(),
    stability: z.number().min(0).max(1).optional(),
    similarityBoost: z.number().min(0).max(1).optional(),
  }),
  z.object({
    action: z.literal("generate_social_copy"),
    title: z.string().trim().min(1).max(300),
    brief: z.string().trim().max(4000).optional(),
    transcript: z.string().trim().max(12000).optional(),
    durationSec: z.number().min(1).max(7200).optional(),
    platforms: z.array(z.string().trim().min(1).max(40)).min(1).max(15),
    tone: z.string().trim().max(120).optional(),
  }),
]);

function compararSegredoEmTempoConstante(recebido: string, esperado: string): boolean {
  const a = Buffer.from(recebido, "utf8");
  const b = Buffer.from(esperado, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function resolverIdentidadeInternaDoEstudio(
  headers: Headers,
): { orgId: string; userId: string } | null {
  const segredo = segredoDoProxyEstudio().trim();
  if (segredo.length < 16) return null;

  const viaProxy = verificarCabecalhosProxyEstudio(headers, segredo);
  if (viaProxy.ok) {
    return {
      orgId: viaProxy.context.orgId,
      userId: viaProxy.context.userId || "00000000-0000-0000-0000-000000000000",
    };
  }

  const orgId = normalizarOrgIdDoEstudio(headers.get("x-estudio-org-id") ?? "");
  if (!orgId) return null;

  const mcpSig = (headers.get("x-estudio-mcp-sig") ?? "").trim();
  const mcpTs = (headers.get("x-estudio-mcp-ts") ?? "").trim();
  if (mcpSig && mcpTs) {
    const tsNum = Number(mcpTs);
    if (Number.isFinite(tsNum) && Math.abs(Date.now() - tsNum) <= 5 * 60_000) {
      const esperado = createHmac("sha256", segredo).update(`mcp-bridge:v1:${mcpTs}`).digest("hex");
      if (compararSegredoEmTempoConstante(mcpSig, esperado)) {
        return {
          orgId,
          userId: "00000000-0000-0000-0000-000000000000",
        };
      }
    }
  }

  const segredoExplicito = (headers.get("x-estudio-internal-secret") ?? "").trim();
  if (segredoExplicito && compararSegredoEmTempoConstante(segredoExplicito, segredo)) {
    return {
      orgId,
      userId: "00000000-0000-0000-0000-000000000000",
    };
  }

  return null;
}

function codigoDeErroDaSintese(status: number) {
  if (status === 402) return "plan_limit_reached" as const;
  if (status >= 500) return "ai_provider_error" as const;
  return "unprocessable_entity" as const;
}

async function executarPreviewDeVozComFallback(params: {
  orgId: string;
  voiceId?: string;
  modelId?: string;
  text?: string;
  requestId: string;
}): Promise<Response> {
  const textoPreview = params.text?.trim() ? params.text.trim() : TEXTO_PREVIA_VOZ_PADRAO;
  const sintese = await sintetizarLocucaoElevenLabsEstudio({
    orgId: params.orgId,
    text: textoPreview,
    voiceId: params.voiceId,
    modelId: params.modelId,
  });

  if (sintese.ok) {
    return ok(
      {
        audioBase64: sintese.audioBase64,
        mimeType: sintese.mimeType,
        voiceId: sintese.voiceId,
        modelId: sintese.modelId,
        characters: sintese.characters,
      },
      { requestId: params.requestId },
    );
  }

  const listagem = await listarVozesElevenLabsEstudio(params.orgId);
  if (listagem.ok && listagem.voices.length > 0) {
    const voiceIdAlvo = params.voiceId?.trim() || "";
    let vozEscolhida = voiceIdAlvo
      ? listagem.voices.find((v) => v.voiceId === voiceIdAlvo)
      : undefined;

    if (!voiceIdAlvo) {
      const status = await diagnosticarElevenLabsEstudio(params.orgId);
      vozEscolhida =
        (status.defaultVoiceId
          ? listagem.voices.find((v) => v.voiceId === status.defaultVoiceId)
          : undefined) ?? listagem.voices[0];
    }

    if (vozEscolhida?.previewUrl && vozEscolhida.previewUrl.startsWith("https://")) {
      return ok(
        {
          previewUrl: vozEscolhida.previewUrl,
          voiceId: vozEscolhida.voiceId,
          fallbackSample: true,
          warning: sintese.message,
        },
        { requestId: params.requestId },
      );
    }
  }

  return fail(codigoDeErroDaSintese(sintese.status), sintese.message, sintese.status, {
    requestId: params.requestId,
  });
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const url = new URL(req.url);
  const parsedQuery = queryGetSchema.safeParse({
    flowId: url.searchParams.get("flowId") ?? undefined,
  });
  if (!parsedQuery.success) {
    return fail("validation_failed", "Parâmetro flowId inválido.", 400, { requestId });
  }

  const interna = resolverIdentidadeInternaDoEstudio(req.headers);
  if (interna) {
    const diagnostico = await diagnosticarContasIaDoEstudio(interna.orgId);
    const flow = parsedQuery.data.flowId
      ? consultarFluxoOauthOpenAiEstudio({
          orgId: interna.orgId,
          flowId: parsedQuery.data.flowId,
        })
      : undefined;

    return ok(
      {
        ...diagnostico,
        canManageCredentials: false,
        ...(flow ? { flow } : {}),
      },
      { requestId },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio_ai",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const diagnostico = await diagnosticarContasIaDoEstudio(authz.org.orgId);
  const flow = parsedQuery.data.flowId
    ? consultarFluxoOauthOpenAiEstudio({
        orgId: authz.org.orgId,
        flowId: parsedQuery.data.flowId,
      })
    : undefined;

  return ok(
    {
      ...diagnostico,
      canManageCredentials: podeAdministrarEmpresa(authz.user, authz.org),
      ...(flow ? { flow } : {}),
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = postBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", "Parâmetros inválidos na solicitação de IA do Estúdio.", 400, {
      requestId,
    });
  }

  const payload = parsed.data;
  if (payload.action === "run_editor_agent") {
    const worker = verificarCabecalhosProxyEstudio(req.headers, segredoDoProxyEstudio());
    if (worker.ok && worker.context.role === "native-editor-worker" && worker.context.userId === payload.taskId) {
      const execucao = await dispararAgenteEditorNaVps({
        orgId: worker.context.orgId,
        taskId: payload.taskId,
        projectId: payload.projectId,
        mcpToken: payload.mcpToken,
        providerChoice: payload.providerChoice,
      });
      return execucao.ok ? ok(execucao, { requestId }) :
        fail("invalid_credentials", execucao.error, 422, { requestId });
    }
  }
  const permitePonteInterna =
    payload.action === "list_elevenlabs_voices" ||
    payload.action === "preview_elevenlabs_voice" ||
    payload.action === "synthesize_elevenlabs_voiceover" ||
    payload.action === "generate_social_copy" ||
    payload.action === "cancel_editor_agent";

  const identidadeInterna = permitePonteInterna
    ? resolverIdentidadeInternaDoEstudio(req.headers)
    : null;

  if (identidadeInterna) {
    if (payload.action === "cancel_editor_agent") {
      const cancelado = cancelarAgenteEditorNaVps({
        orgId: identidadeInterna.orgId,
        taskId: payload.taskId,
      });
      return ok(cancelado, { requestId });
    }
    if (payload.action === "generate_social_copy") {
      const copy = await gerarCopySocialMultiRede({
        orgId: identidadeInterna.orgId,
        title: payload.title,
        brief: payload.brief,
        transcript: payload.transcript,
        durationSec: payload.durationSec,
        platforms: payload.platforms,
        tone: payload.tone,
      });
      return ok(
        {
          source: copy.source,
          baseCaption: copy.baseCaption,
          youtubeTitle: copy.youtubeTitle,
          byPlatform: copy.byPlatform,
        },
        { requestId },
      );
    }

    if (payload.action === "list_elevenlabs_voices") {
      const listagem = await listarVozesElevenLabsEstudio(identidadeInterna.orgId);
      if (!listagem.ok) {
        return fail("invalid_credentials", listagem.message, 422, { requestId });
      }
      return ok({ voices: listagem.voices }, { requestId });
    }

    if (payload.action === "preview_elevenlabs_voice") {
      return executarPreviewDeVozComFallback({
        orgId: identidadeInterna.orgId,
        voiceId: payload.voiceId,
        modelId: payload.modelId,
        text: payload.text,
        requestId,
      });
    }

    if (payload.action === "synthesize_elevenlabs_voiceover") {
      const sintese = await sintetizarLocucaoElevenLabsEstudio({
        orgId: identidadeInterna.orgId,
        text: payload.text,
        autoPrompt: payload.autoPrompt,
        clipNames: payload.clipNames,
        targetDurationSeconds: payload.targetDurationSeconds,
        voiceId: payload.voiceId,
        modelId: payload.modelId,
        stability: payload.stability,
        similarityBoost: payload.similarityBoost,
      });
      if (!sintese.ok) {
        return fail(codigoDeErroDaSintese(sintese.status), sintese.message, sintese.status, {
          requestId,
        });
      }
      return ok(
        {
          audioBase64: sintese.audioBase64,
          mimeType: sintese.mimeType,
          voiceId: sintese.voiceId,
          modelId: sintese.modelId,
          characters: sintese.characters,
          scriptText: sintese.scriptText,
        },
        { requestId },
      );
    }
  }

  const exigeAdmin =
    payload.action === "openai_oauth_start" ||
    payload.action === "openai_oauth_complete" ||
    payload.action === "save_provider_key" ||
    payload.action === "save_openai_editor_settings" ||
    payload.action === "refresh_openai_editor_models" ||
    payload.action === "disconnect_provider" ||
    payload.action === "save_elevenlabs_key" ||
    payload.action === "disconnect_elevenlabs" ||
    payload.action === "save_elevenlabs_settings";

  const authz = await requireRole(exigeAdmin ? "admin" : "agent", {
    requestId,
    resource: "estudio_ai",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  if (payload.action === "openai_oauth_start") {
    const iniciado = await iniciarLoginOauthOpenAiEstudio({
      orgId: authz.org.orgId,
      userId: authz.user.id,
      isPlatformAdmin: escreveComoPlatformAdmin(authz.user),
      requestId,
    });
    if (!iniciado.ok) {
      return fail("invalid_request", iniciado.error, 422, { requestId });
    }
    return ok(iniciado, { requestId });
  }

  if (payload.action === "openai_oauth_complete") {
    const concluido = await concluirLoginOauthOpenAiEstudio({
      orgId: authz.org.orgId,
      userId: authz.user.id,
      flowId: payload.flowId,
      callbackUrl: payload.callbackUrl,
      requestId,
      ip: ipDoCliente(req.headers),
      userAgent: req.headers.get("user-agent"),
    });
    if (!concluido.ok) {
      return fail("invalid_credentials", concluido.error, 422, { requestId });
    }
    const diagnostico = await diagnosticarContasIaDoEstudio(authz.org.orgId);
    return ok({ ...concluido, accounts: diagnostico }, { requestId });
  }

  if (payload.action === "save_provider_key") {
    const salvo = await conectarCredencialValidadaAoVivo({
      orgId: authz.org.orgId,
      userId: authz.user.id,
      provider: payload.provider,
      apiKey: payload.apiKey,
      label: payload.label,
      requestId,
    });
    if (!salvo.ok) {
      return fail("invalid_credentials", salvo.error, 422, { requestId });
    }
    const diagnostico = await diagnosticarContasIaDoEstudio(authz.org.orgId);
    return ok({ ...salvo, accounts: diagnostico }, { requestId });
  }

  if (payload.action === "refresh_openai_editor_models") {
    const atualizado = await atualizarModelosOpenAiEditorEstudio({
      orgId: authz.org.orgId,
      authKind: payload.authKind,
    });
    if (!atualizado.ok) {
      return fail("invalid_credentials", atualizado.error, atualizado.status, { requestId });
    }
    const diagnostico = await diagnosticarContasIaDoEstudio(authz.org.orgId);
    return ok({ accounts: diagnostico }, { requestId });
  }

  if (payload.action === "save_openai_editor_settings") {
    const salvo = await salvarPreferenciaOpenAiEditorEstudio({
      orgId: authz.org.orgId,
      userId: authz.user.id,
      authKind: payload.authKind,
      model: payload.model,
      requestId,
    });
    if (!salvo.ok) {
      return fail("invalid_request", salvo.error, salvo.status, { requestId });
    }
    const diagnostico = await diagnosticarContasIaDoEstudio(authz.org.orgId);
    return ok({ saved: true, accounts: diagnostico }, { requestId });
  }

  if (payload.action === "disconnect_provider") {
    const desconectado = await desconectarContaIaEstudio({
      orgId: authz.org.orgId,
      userId: authz.user.id,
      provider: payload.provider,
      credentialId: payload.credentialId,
      requestId,
    });
    if (!desconectado.ok) {
      return fail("invalid_request", desconectado.error, 422, { requestId });
    }
    const diagnostico = await diagnosticarContasIaDoEstudio(authz.org.orgId);
    return ok({ disconnected: true, accounts: diagnostico }, { requestId });
  }

  if (payload.action === "save_elevenlabs_key") {
    const salvo = await conectarChaveElevenLabsAoVivo({
      orgId: authz.org.orgId,
      userId: authz.user.id,
      apiKey: payload.apiKey,
      label: payload.label,
      requestId,
    });
    if (!salvo.ok) {
      return fail("invalid_credentials", salvo.message, salvo.status, { requestId });
    }
    const status = await diagnosticarElevenLabsEstudio(authz.org.orgId);
    return ok({ status, voices: salvo.voices }, { requestId });
  }

  if (payload.action === "disconnect_elevenlabs") {
    const desconectado = await desconectarElevenLabsEstudio({
      orgId: authz.org.orgId,
      userId: authz.user.id,
      credentialId: payload.credentialId,
      requestId,
    });
    if (!desconectado.ok) {
      return fail("invalid_request", desconectado.message, desconectado.status, { requestId });
    }
    const status = await diagnosticarElevenLabsEstudio(authz.org.orgId);
    return ok({ status }, { requestId });
  }

  if (payload.action === "save_elevenlabs_settings") {
    const salvo = await salvarPreferenciasElevenLabsEstudio({
      orgId: authz.org.orgId,
      userId: authz.user.id,
      voiceId: payload.voiceId,
      voiceName: payload.voiceName,
      modelId: payload.modelId,
      stability: payload.stability,
      similarityBoost: payload.similarityBoost,
      requestId,
    });
    if (!salvo.ok) {
      return fail("invalid_request", salvo.message, salvo.status, { requestId });
    }
    const status = await diagnosticarElevenLabsEstudio(authz.org.orgId);
    return ok({ status }, { requestId });
  }

  if (payload.action === "list_elevenlabs_voices") {
    const listagem = await listarVozesElevenLabsEstudio(authz.org.orgId);
    if (!listagem.ok) {
      return fail("invalid_credentials", listagem.message, 422, { requestId });
    }
    return ok({ voices: listagem.voices }, { requestId });
  }

  if (payload.action === "preview_elevenlabs_voice") {
    return executarPreviewDeVozComFallback({
      orgId: authz.org.orgId,
      voiceId: payload.voiceId,
      modelId: payload.modelId,
      text: payload.text,
      requestId,
    });
  }

  if (payload.action === "synthesize_elevenlabs_voiceover") {
    const sintese = await sintetizarLocucaoElevenLabsEstudio({
      orgId: authz.org.orgId,
      text: payload.text,
      autoPrompt: payload.autoPrompt,
      clipNames: payload.clipNames,
      targetDurationSeconds: payload.targetDurationSeconds,
      voiceId: payload.voiceId,
      modelId: payload.modelId,
      stability: payload.stability,
      similarityBoost: payload.similarityBoost,
    });
    if (!sintese.ok) {
      return fail(codigoDeErroDaSintese(sintese.status), sintese.message, sintese.status, {
        requestId,
      });
    }
    return ok(
      {
        audioBase64: sintese.audioBase64,
        mimeType: sintese.mimeType,
        voiceId: sintese.voiceId,
        modelId: sintese.modelId,
        characters: sintese.characters,
        scriptText: sintese.scriptText,
      },
      { requestId },
    );
  }

  if (payload.action === "generate_social_copy") {
    const copy = await gerarCopySocialMultiRede({
      orgId: authz.org.orgId,
      title: payload.title,
      brief: payload.brief,
      transcript: payload.transcript,
      durationSec: payload.durationSec,
      platforms: payload.platforms,
      tone: payload.tone,
    });
    return ok(
      {
        source: copy.source,
        baseCaption: copy.baseCaption,
        youtubeTitle: copy.youtubeTitle,
        byPlatform: copy.byPlatform,
      },
      { requestId },
    );
  }

  if (payload.action === "test_live") {
    const resultado = await testarConexaoVivaEstudio({
      orgId: authz.org.orgId,
      provider: payload.provider,
      authKind: payload.authKind,
    });
    if (!resultado.ok) {
      return fail("invalid_credentials", resultado.error, 422, { requestId });
    }
    return ok(resultado, { requestId });
  }

  if (payload.action === "cancel_editor_agent") {
    const cancelado = cancelarAgenteEditorNaVps({
      orgId: authz.org.orgId,
      taskId: payload.taskId,
    });
    return ok(cancelado, { requestId });
  }

  const execucao = await dispararAgenteEditorNaVps({
    orgId: authz.org.orgId,
    taskId: payload.taskId,
    projectId: payload.projectId,
    mcpToken: payload.mcpToken,
    providerChoice: payload.providerChoice,
  });
  if (!execucao.ok) {
    return fail("invalid_credentials", execucao.error, 422, { requestId });
  }
  return ok(execucao, { requestId });
}
