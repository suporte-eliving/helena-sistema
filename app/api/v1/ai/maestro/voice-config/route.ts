/**
 * GET /api/v1/ai/maestro/voice-config — Lê preferências de voz do Maestro e status da chave Google Chirp 3: HD.
 * PUT /api/v1/ai/maestro/voice-config — Salva preferências de voz e opcionalmente valida/cadastra chave Google na hora.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { guardarCredencial, rotacionarCredencial } from "@/lib/ai/credenciais/guardar";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { validateProviderKey } from "@/lib/ai/provider-validators";
import {
  CHIRP3_HD_VOICES,
  lerPreferenciaDeVozDoMaestro,
} from "@/lib/ai/voz/sintetizar-google-chirp3";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin, roleAtLeast } from "@/lib/auth/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const DEFAULT_GOOGLE_VOICE_KEY_LABEL = "Google Voz Chirp 3 HD";

const updateVoiceSchema = z.object({
  voice_name: z.string().trim().min(2).max(60).optional(),
  speaking_rate: z.number().min(0.75).max(1.35).optional(),
  auto_listen: z.boolean().optional(),
  always_speak: z.boolean().optional(),
  google_api_key: z.string().trim().min(10).max(512).optional(),
  google_key_label: z.string().trim().min(2).max(80).optional(),
});

interface SafeCredentialSummary {
  id: string | null;
  provider: string | null;
  label: string | null;
  api_key_last4: string | null;
  validated_at: string | null;
  validation_error: string | null;
  is_active: boolean | null;
  created_at: string | null;
}

async function carregarConfiguracaoDeVoz(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
) {
  const [orgRes, credsRes] = await Promise.all([
    admin.from("organizations").select("settings").eq("id", organizationId).maybeSingle(),
    admin
      .from("ai_provider_credentials_safe")
      .select(
        "id, provider, label, api_key_last4, validated_at, validation_error, is_active, created_at",
      )
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("validated_at", { ascending: false, nullsFirst: false })
      .order("created_at", { ascending: false }),
  ]);

  if (orgRes.error) {
    throw new Error(orgRes.error.message);
  }
  if (credsRes.error) {
    throw new Error(credsRes.error.message);
  }

  const preferencia = lerPreferenciaDeVozDoMaestro(orgRes.data?.settings ?? null);
  const creds = ((credsRes.data ?? []) as SafeCredentialSummary[]).filter(
    (c) => c.is_active === true && c.provider !== PROVEDOR_POR_ASSINATURA,
  );

  const googleCreds = creds.filter((c) => c.provider === "google");
  const googleAtivaSemErro = googleCreds.find((c) => c.validation_error === null) ?? null;
  const googleExibida = googleAtivaSemErro ?? googleCreds[0] ?? null;

  const hasGoogleKey = Boolean(googleAtivaSemErro);
  const hasOpenAi = creds.some((c) => c.provider === "openai" && c.validation_error === null);
  const hasElevenLabs = creds.some(
    (c) => c.provider === "elevenlabs" && c.validation_error === null,
  );

  const activeEnginePreview = hasGoogleKey
    ? "google_chirp3_hd"
    : hasOpenAi
      ? "openai_tts_fallback"
      : hasElevenLabs
        ? "elevenlabs_fallback"
        : "none";

  return {
    voice_name: preferencia.voiceName,
    speaking_rate: preferencia.speakingRate,
    auto_listen: preferencia.autoListen,
    always_speak: preferencia.alwaysSpeak,
    has_google_key: hasGoogleKey,
    google_credential_id: googleExibida?.id ?? null,
    google_key_label: googleExibida?.label ?? null,
    google_key_last4: googleExibida?.api_key_last4 ?? null,
    google_key_validated: Boolean(
      googleExibida && googleExibida.validated_at && googleExibida.validation_error === null,
    ),
    has_openai_fallback: hasOpenAi,
    active_engine_preview: activeEnginePreview,
    voices: CHIRP3_HD_VOICES,
  };
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const authz = await requireRole("agent", {
    requestId,
    resource: "ai_agents",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  try {
    const payload = await carregarConfiguracaoDeVoz(admin, authz.org.orgId);
    return ok(payload, { requestId });
  } catch (err) {
    logger.error("[maestro/voice-config] falha ao carregar configuração de voz", {
      requestId,
      organization_id: authz.org.orgId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Não foi possível carregar a configuração de voz do Maestro.", 500, {
      requestId,
    });
  }
}

export async function PUT(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const authz = await requireRole("agent", {
    requestId,
    resource: "ai_agents",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const activeOrg = authz.org;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = updateVoiceSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados de configuração de voz inválidos.",
      400,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const input = parsed.data;
  const admin = createAdminClient();

  if (input.google_api_key) {
    const podeGerenciarCredencial =
      roleAtLeast(activeOrg.role, "admin") || escreveComoPlatformAdmin(authz.user);
    if (!podeGerenciarCredencial) {
      return fail(
        "forbidden_role",
        "Apenas administradores da empresa podem cadastrar ou alterar a chave do Google.",
        403,
        { requestId },
      );
    }

    const validacao = await validateProviderKey("google", input.google_api_key);
    if (!validacao.ok) {
      return fail(
        "validation_failed",
        "A chave do Google não foi validada. Confira se é uma chave ativa do Google AI Studio ou Google Cloud.",
        422,
        { requestId, details: { reason: validacao.error } },
      );
    }

    const labelEscolhido = input.google_key_label?.trim() || DEFAULT_GOOGLE_VOICE_KEY_LABEL;

    const { data: existente, error: buscaErr } = await admin
      .from("ai_provider_credentials")
      .select("id")
      .eq("organization_id", activeOrg.orgId)
      .eq("provider", "google")
      .eq("label", labelEscolhido)
      .maybeSingle();

    if (buscaErr) {
      logger.error("[maestro/voice-config] falha ao consultar credencial Google existente", {
        requestId,
        organization_id: activeOrg.orgId,
        error: buscaErr.message,
      });
      return fail("internal_error", "Não foi possível verificar as credenciais da empresa.", 500, {
        requestId,
      });
    }

    let credentialId: string;
    if (existente?.id) {
      const rotacionada = await rotacionarCredencial({
        admin,
        orgId: activeOrg.orgId,
        userId: authz.user.id,
        credentialId: existente.id,
        provider: "google",
        apiKey: input.google_api_key,
        label: labelEscolhido,
        requestId,
      });
      if (!rotacionada.ok) {
        return fail(
          "internal_error",
          "Não foi possível atualizar a credencial do Google.",
          500,
          { requestId, details: { motivo: rotacionada.motivo } },
        );
      }
      credentialId = rotacionada.id;
    } else {
      const criada = await guardarCredencial({
        admin,
        orgId: activeOrg.orgId,
        userId: authz.user.id,
        provider: "google",
        label: labelEscolhido,
        apiKey: input.google_api_key,
        requestId,
      });
      if (!criada.ok) {
        return fail(
          "internal_error",
          "Não foi possível salvar a credencial do Google.",
          500,
          { requestId, details: { motivo: criada.motivo } },
        );
      }
      credentialId = criada.id;
    }

    const { error: ativacaoErr } = await admin
      .from("ai_provider_credentials")
      .update({
        validated_at: new Date().toISOString(),
        validation_error: null,
        models_available: validacao.models ?? [],
        is_active: true,
      })
      .eq("id", credentialId)
      .eq("organization_id", activeOrg.orgId);

    if (ativacaoErr) {
      logger.error("[maestro/voice-config] falha ao carimbar validação síncrona da chave Google", {
        requestId,
        organization_id: activeOrg.orgId,
        credential_id: credentialId,
        error: ativacaoErr.message,
      });
    }
  }

  const temMudancaDePreferencia =
    input.voice_name !== undefined ||
    input.speaking_rate !== undefined ||
    input.auto_listen !== undefined ||
    input.always_speak !== undefined;

  if (temMudancaDePreferencia || !input.google_api_key) {
    const podeConfigurarPreferencia =
      roleAtLeast(activeOrg.role, "agent") || escreveComoPlatformAdmin(authz.user);
    if (!podeConfigurarPreferencia) {
      return fail(
        "forbidden_role",
        "Você não tem permissão para alterar as preferências de voz do Maestro.",
        403,
        { requestId },
      );
    }

    const { data: orgRow, error: orgReadErr } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", activeOrg.orgId)
      .maybeSingle();

    if (orgReadErr) {
      logger.error("[maestro/voice-config] falha ao ler settings da organização", {
        requestId,
        organization_id: activeOrg.orgId,
        error: orgReadErr.message,
      });
      return fail("internal_error", "Não foi possível carregar as preferências atuais.", 500, {
        requestId,
      });
    }

    const settingsAtuais =
      orgRow?.settings && typeof orgRow.settings === "object" && !Array.isArray(orgRow.settings)
        ? (orgRow.settings as Record<string, unknown>)
        : {};
    const maestroVoiceAtual =
      settingsAtuais.maestro_voice &&
      typeof settingsAtuais.maestro_voice === "object" &&
      !Array.isArray(settingsAtuais.maestro_voice)
        ? (settingsAtuais.maestro_voice as Record<string, unknown>)
        : {};

    const atualNormalizada = lerPreferenciaDeVozDoMaestro(settingsAtuais);
    const candidata = lerPreferenciaDeVozDoMaestro({
      maestro_voice: {
        voiceName: input.voice_name ?? atualNormalizada.voiceName,
        speakingRate: input.speaking_rate ?? atualNormalizada.speakingRate,
        autoListen: input.auto_listen ?? atualNormalizada.autoListen,
        alwaysSpeak: input.always_speak ?? atualNormalizada.alwaysSpeak,
      },
    });

    const proximoSettings = {
      ...settingsAtuais,
      maestro_voice: {
        ...maestroVoiceAtual,
        voice_name: candidata.voiceName,
        speaking_rate: candidata.speakingRate,
        auto_listen: candidata.autoListen,
        always_speak: candidata.alwaysSpeak,
        voiceName: candidata.voiceName,
        speakingRate: candidata.speakingRate,
        autoListen: candidata.autoListen,
        alwaysSpeak: candidata.alwaysSpeak,
      },
    };

    const { error: updateOrgErr } = await admin
      .from("organizations")
      .update({ settings: proximoSettings })
      .eq("id", activeOrg.orgId);

    if (updateOrgErr) {
      logger.error("[maestro/voice-config] falha ao salvar settings.maestro_voice", {
        requestId,
        organization_id: activeOrg.orgId,
        error: updateOrgErr.message,
      });
      return fail(
        "internal_error",
        "Não foi possível salvar as preferências de voz do Maestro.",
        500,
        { requestId },
      );
    }

    await audit({
      action: "ai.voz_settings_updated",
      actorUserId: authz.user.id,
      organizationId: activeOrg.orgId,
      resourceType: "organization",
      resourceId: activeOrg.orgId,
      requestId,
      metadata: {
        subsystem: "maestro",
        event: "ai.maestro_voice_configured",
        voice_name: candidata.voiceName,
        speaking_rate: candidata.speakingRate,
        auto_listen: candidata.autoListen,
        always_speak: candidata.alwaysSpeak,
        google_key_updated: Boolean(input.google_api_key),
      },
    });
  } else {
    await audit({
      action: "ai.voz_settings_updated",
      actorUserId: authz.user.id,
      organizationId: activeOrg.orgId,
      resourceType: "organization",
      resourceId: activeOrg.orgId,
      requestId,
      metadata: {
        subsystem: "maestro",
        event: "ai.maestro_voice_configured",
        google_key_updated: true,
      },
    });
  }

  try {
    const payload = await carregarConfiguracaoDeVoz(admin, activeOrg.orgId);
    return ok(payload, { requestId });
  } catch (err) {
    logger.error("[maestro/voice-config] falha ao recarregar estado de voz após salvar", {
      requestId,
      organization_id: activeOrg.orgId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail(
      "internal_error",
      "As alterações foram salvas, mas não foi possível recarregar o estado da voz.",
      500,
      { requestId },
    );
  }
}
