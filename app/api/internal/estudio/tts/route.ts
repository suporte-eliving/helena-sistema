import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import {
  segredoDoProxyEstudio,
  verificarCabecalhosProxyEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { sintetizarLocucaoElevenLabsEstudio } from "@/lib/estudio/elevenlabs";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { ehOperante } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  text: z.string().max(4000).optional(),
  autoPrompt: z.string().max(4000).optional(),
  clipNames: z.array(z.string().max(260)).max(30).optional(),
  targetDurationSeconds: z.number().min(3).max(180).optional(),
  voiceId: z.string().max(200).optional(),
  modelId: z.string().max(200).optional(),
  stability: z.number().min(0).max(1).optional(),
  similarityBoost: z.number().min(0).max(1).optional(),
});

function codigoDeErroDaSintese(status: number) {
  if (status === 402) return "plan_limit_reached" as const;
  if (status >= 500) return "ai_provider_error" as const;
  return "unprocessable_entity" as const;
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const segredo = segredoDoProxyEstudio().trim();
  const verificado = verificarCabecalhosProxyEstudio(req.headers, segredo);
  if (!verificado.ok) {
    return fail("unauthorized", "Assinatura interna inválida.", 401, { requestId });
  }

  const orgId = verificado.context.orgId;
  const admin = createAdminClient();
  const { data: org } = await admin
    .from("organizations")
    .select("id, status")
    .eq("id", orgId)
    .maybeSingle();

  if (!org) {
    return fail("not_found", "Organização não encontrada.", 404, { requestId });
  }
  if (!ehOperante(org.status)) {
    return fail("forbidden", "Organização suspensa.", 403, { requestId });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = bodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", "Parâmetros inválidos para síntese de voz.", 422, {
      requestId,
    });
  }

  const sintese = await sintetizarLocucaoElevenLabsEstudio({
    orgId,
    text: parsed.data.text,
    autoPrompt: parsed.data.autoPrompt,
    clipNames: parsed.data.clipNames,
    targetDurationSeconds: parsed.data.targetDurationSeconds,
    voiceId: parsed.data.voiceId,
    modelId: parsed.data.modelId,
    stability: parsed.data.stability,
    similarityBoost: parsed.data.similarityBoost,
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
