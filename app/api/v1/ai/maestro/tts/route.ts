/**
 * POST /api/v1/ai/maestro/tts — Sintetiza em áudio (somente Google)
 * um texto avulso ou o resumo final de uma missão do Maestro na organização ativa.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { sintetizarVozDoMaestro } from "@/lib/ai/voz/sintetizar-google-chirp3";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin, roleAtLeast } from "@/lib/auth/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const ttsSchema = z.object({
  text: z.string().trim().min(1).max(4000).optional(),
  mission_id: z.string().uuid().optional(),
  voice_name: z.string().trim().min(2).max(60).optional(),
  speaking_rate: z.number().min(0.75).max(1.35).optional(),
});

export async function POST(req: NextRequest) {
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

  const parsed = ttsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Parâmetros de síntese de voz inválidos.",
      400,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const input = parsed.data;
  if (!input.text && !input.mission_id) {
    return fail(
      "validation_failed",
      "Informe o texto ou o identificador da missão para sintetizar a voz.",
      400,
      { requestId },
    );
  }

  const admin = createAdminClient();
  let textoParaSintese = input.text ?? "";

  if (!textoParaSintese && input.mission_id) {
    const { data: missao, error: missaoErr } = await admin
      .from("maestro_missions")
      .select("final_summary, requested_by_user_id")
      .eq("id", input.mission_id)
      .eq("organization_id", activeOrg.orgId)
      .maybeSingle();

    if (missaoErr) {
      logger.error("[maestro/tts] falha ao consultar missão para síntese de voz", {
        requestId,
        organization_id: activeOrg.orgId,
        mission_id: input.mission_id,
        error: missaoErr.message,
      });
      return fail("internal_error", "Não foi possível consultar a missão solicitada.", 500, {
        requestId,
      });
    }

    if (!missao) {
      return fail("not_found", "Missão do Maestro não encontrada.", 404, { requestId });
    }

    const podeOuvirMissao =
      roleAtLeast(activeOrg.role, "manager") ||
      escreveComoPlatformAdmin(authz.user) ||
      missao.requested_by_user_id === authz.user.id;

    if (!podeOuvirMissao) {
      return fail(
        "forbidden",
        "Você não tem permissão para sintetizar o resumo desta missão.",
        403,
        { requestId },
      );
    }

    if (!missao.final_summary || !missao.final_summary.trim()) {
      return fail(
        "unprocessable_entity",
        "Esta missão ainda não possui resumo final disponível para síntese de voz.",
        422,
        { requestId },
      );
    }

    textoParaSintese = missao.final_summary.trim();
  }

  const res = await sintetizarVozDoMaestro(admin, activeOrg.orgId, {
    texto: textoParaSintese,
    voiceNameOverride: input.voice_name ?? null,
    speakingRateOverride: input.speaking_rate ?? null,
  });

  if (!res) {
    return fail(
      "provider_unavailable",
      "A voz Google está indisponível. Confira a credencial Google; o chat continua disponível em texto.",
      422,
      { requestId },
    );
  }

  return ok(
    {
      audio_base64: res.audio.toString("base64"),
      mime_type: res.mimeType,
      voice_name: res.voiceName,
      engine_used: res.engineUsed,
      characters: res.characters,
    },
    { requestId },
  );
}
