import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { ApiError } from "@/lib/api/types";
import { prepararIntencao } from "@/lib/api/intencao-de-escrita";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { acaoDoEstudio, resultadoDoEnvio } from "@/lib/messaging/recibo-do-canal";
import { requireRole } from "@/lib/auth/require-role";
import { marcaDaSaida } from "@/lib/branding/saida";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { canalDesativado } from "@/lib/channels/desativado";
import { estadoDaJanela } from "@/lib/channels/janela";
import { MENSAGEM_DO_NUMERO, quadroDoNumero, vereditoDoNumero } from "@/lib/channels/numero-do-atendente";
import {
  cabecalhosAssinadosDoEstudio,
  urlInternaDoEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assumirConversaAposEnvio } from "@/lib/inbox/assumir-conversa-apos-envio";
import { logger } from "@/lib/logger";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import { validateOutboundMedia } from "@/lib/messaging/media/upload-validation";
import { CONVERSATION_TERMINAL_STATUSES, conversationStatusFiltroSchema } from "@/lib/schemas/messaging";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const enviarVideoSchema = z.object({
  conversation_id: z.string().uuid(),
  asset_id: z.string().trim().min(1).max(120),
  caption: z.string().trim().max(1024).optional(),
});

// Uma relação que a sessão não consegue ler não pode autorizar a cópia do vídeo.
const destinoSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  channel: z.literal("whatsapp"),
  status: conversationStatusFiltroSchema,
  last_inbound_at: z.string().nullable(),
  contacts: z.object({
    organization_id: z.string(),
    is_personal: z.boolean(),
    is_blocked: z.boolean(),
  }),
  channel_sessions: z.object({
    id: z.string(),
    organization_id: z.string(),
    provider: z.string(),
    metadata: z.unknown(),
    archived_at: z.string().nullish(),
  }),
});

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const body = await req.json().catch(() => null);
  const parsed = enviarVideoSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Dados de envio inválidos.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio_whatsapp",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const orgId = authz.org.orgId;
  const { conversation_id: conversationId, asset_id: assetId, caption } = parsed.data;

  const supabase = await createClient();
  const lerDestino = (comArquivo: boolean) => supabase
    .from("conversations")
    .select(`id, organization_id, channel, status, last_inbound_at,
      contacts:contact_id(organization_id, is_personal, is_blocked),
      channel_sessions:channel_session_id(id, organization_id, provider, metadata${comArquivo ? `, ${ARCHIVED_AT}` : ""})`)
    .eq("id", conversationId)
    .eq("organization_id", orgId)
    .maybeSingle();
  const { data, error: convErr } = await queryTolerantToMissingArchived(
    () => lerDestino(true),
    () => lerDestino(false),
  );

  if (convErr) {
    return fail("internal_error", t("Erro ao validar conversa."), 500, { requestId });
  }
  const destino = destinoSchema.safeParse(data);
  const conversa = destino.data;
  if (
    !conversa || conversa.id !== conversationId || conversa.organization_id !== orgId ||
    conversa.contacts.organization_id !== orgId || conversa.channel_sessions.organization_id !== orgId ||
    conversa.contacts.is_personal || conversa.channel_sessions.archived_at ||
    canalDesativado(conversa.channel_sessions.metadata) ||
    CONVERSATION_TERMINAL_STATUSES.some((status) => status === conversa.status)
  ) {
    return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
  }
  if (conversa.contacts.is_blocked) {
    return fail("forbidden", t("Contato bloqueou o atendimento."), 403, { requestId });
  }

  // Mesmas regras do Inbox, antes de baixar ou persistir o MP4. O serviço de
  // mensagens continua validando a permissão no momento do disparo.
  const sessao = conversa.channel_sessions;
  const numero = await quadroDoNumero(supabase, {
    organizationId: orgId,
    userId: authz.user.id,
    channelSessionId: sessao.id,
    provider: sessao.provider,
  });
  if (numero.leitura === "indisponivel") {
    return fail("numero_do_atendente_indisponivel",
      t("Não foi possível conferir o número desta conversa. Nada foi enviado."), 503, { requestId });
  }
  const acesso = vereditoDoNumero(numero.quadro);
  if (!acesso.ok) {
    return fail(acesso.codigo, t(MENSAGEM_DO_NUMERO[acesso.codigo]), 409, { requestId });
  }
  const intencao = await prepararIntencao({
    req, db: supabase, organizationId: authz.org.orgId, actorId: authz.user.id, requestId,
    endpoint: "POST /api/v1/estudio/enviar-whatsapp", corpo: parsed.data, alvo: conversationId,
    reler: async (registro) => {
      const { data, error } = await supabase.from("messages").select("id, conversation_id, status, error_code, external_id")
        .eq("organization_id", authz.org.orgId).eq("id", registro)
        .eq("conversation_id", conversationId).eq("channel_session_id", sessao.id)
        .eq("direction", "outbound").eq("type", "video").eq("sent_by_user_id", authz.user.id)
        .maybeSingle();
      if (!data || error) return { data: null, error };
      // A releitura não expõe o identificador externo nem detalhes do provedor.
      const { id, conversation_id, status } = data;
      const recusa = resultadoDoEnvio(data, conversationId) === "recusado";
      return { data: { id, conversation_id, status, ...(recusa ? { error_code: data.error_code } : {}) }, error };
    },
  });
  if ("resposta" in intencao) return intencao.resposta;

  if (estadoDaJanela(sessao.provider, conversa.last_inbound_at, new Date()).tipo === "fechada") {
    return fail("janela_fechada",
      t("Janela de 24 horas fechada: texto livre é recusado pela plataforma (131047). Envie um modelo aprovado ou aguarde o cliente escrever."),
      422, { requestId });
  }

  const servico = await garantirEstudioRodando();
  if (!servico.online) {
    return fail(
      "upstream_unavailable",
      t("O motor do Estúdio não está respondendo no momento."),
      502,
      { requestId },
    );
  }

  const marca = await marcaDaSaida(orgId);
  const cabecalhos = cabecalhosAssinadosDoEstudio({
    orgId,
    userId: authz.user.id,
    role: authz.org.role,
    orgName: marca.nome,
    accentHex: marca.accent,
    logoUrl: marca.logoUrl ?? undefined,
  });

  const respostaAsset = await fetch(
    `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace/assets?id=${encodeURIComponent(assetId)}`,
    {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
      headers: cabecalhos,
    },
  ).catch(() => null);

  if (!respostaAsset || !respostaAsset.ok) {
    return fail(
      "not_found",
      t("Vídeo exportado não encontrado no Estúdio desta empresa."),
      404,
      { requestId },
    );
  }

  const bytes = Buffer.from(await respostaAsset.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) {
    return fail(
      "payload_too_large",
      t("O vídeo excede o limite de 50 MB permitido no WhatsApp."),
      413,
      { requestId },
    );
  }

  const veredicto = validateOutboundMedia("video/mp4", bytes.length);
  if (!veredicto.ok) {
    return fail(veredicto.code, veredicto.message, 422, { requestId });
  }

  const bloqueio = await intencao.reservar();
  if (bloqueio) return bloqueio;

  const storagePath = `${orgId}/${conversationId}/out-${randomUUID()}.mp4`;
  const admin = createAdminClient();
  const { error: upErr } = await admin.storage
    .from("whatsapp-media")
    .upload(storagePath, bytes, {
      contentType: "video/mp4",
      upsert: false,
    });

  if (upErr) {
    logger.error("estudio: falha ao subir MP4 para whatsapp-media", {
      requestId,
      organizationId: orgId,
      detalhe: upErr.message,
    });
    return fail("internal_error", t("Erro ao subir o vídeo para envio."), 500, {
      requestId,
    });
  }

  try {
    const actor = { type: "user" as const, id: authz.user.id };
    const mensagem = await sendMessageHandler(
      supabase,
      {
        organization_id: orgId,
        actor,
        requestId,
        idioma: authz.user.idioma,
      },
      {
        conversation_id: conversationId,
        type: "video",
        media_storage_path: storagePath,
        media_mime: "video/mp4",
        media_size_bytes: bytes.length,
        ...(caption ? { body: caption } : {}),
      },
    );

    const resultado = resultadoDoEnvio(mensagem, conversationId);
    if (resultado === "invalido") {
      return fail("idempotency_in_progress",
        t("Não foi possível confirmar o envio. Confira a conversa antes de reenviar."), 409, { requestId });
    }
    await intencao.confirmar(mensagem.id);
    if (resultado === "enviado" || resultado === "fila") await assumirConversaAposEnvio({
      supabase,
      organizationId: orgId,
      actor,
      requestId,
      via: "session",
      conversationId: mensagem.conversation_id,
      status: mensagem.status,
    });

    void audit({
      action: acaoDoEstudio(resultado),
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "conversation",
      resourceId: conversationId,
      requestId,
      metadata: {
        estudio_asset_id: assetId,
        bytes: bytes.length,
        message_id: mensagem.id,
      },
    });

    return ok(mensagem, { requestId });
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { requestId });
    }
    logger.error("estudio: falha ao disparar vídeo no WhatsApp", {
      requestId,
      organizationId: orgId,
      detalhe: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", t("Não foi possível enviar o vídeo na conversa."), 500, {
      requestId,
    });
  }
}

