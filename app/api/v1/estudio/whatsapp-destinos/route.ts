import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { Actor } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { acaoDoEstudio, resultadoDoEnvio } from "@/lib/messaging/recibo-do-canal";
import { requireRole } from "@/lib/auth/require-role";
import type { Idioma } from "@/lib/i18n/idiomas";
import { marcaDaSaida } from "@/lib/branding/saida";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";
import {
  cabecalhosAssinadosDoEstudio,
  normalizarOrgIdDoEstudio,
  segredoDoProxyEstudio,
  urlInternaDoEstudio,
  verificarCabecalhosProxyEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { assumirConversaAposEnvio } from "@/lib/inbox/assumir-conversa-apos-envio";
import { logger } from "@/lib/logger";
import { extFromMime, MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import { validateOutboundMedia } from "@/lib/messaging/media/upload-validation";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const UUID_ZERO = "00000000-0000-0000-0000-000000000000";

const queryGetSchema = z.object({
  q: z.string().trim().max(120).optional(),
});

const postSchema = z.object({
  conversation_ids: z.array(z.string().uuid()).min(1).max(20),
  asset_id: z.string().trim().min(1).max(160),
  caption: z.string().trim().max(1024).optional(),
});

function compararSegredoEmTempoConstante(recebido: string, esperado: string): boolean {
  const a = Buffer.from(recebido, "utf8");
  const b = Buffer.from(esperado, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

interface IdentidadeInternaDestinos {
  orgId: string;
  userId: string;
  role: string;
}

function resolverIdentidadeInternaDoEstudio(headers: Headers): IdentidadeInternaDestinos | null {
  const segredo = segredoDoProxyEstudio().trim();
  if (segredo.length < 16) return null;

  const viaProxy = verificarCabecalhosProxyEstudio(headers, segredo);
  if (viaProxy.ok) {
    return {
      orgId: viaProxy.context.orgId,
      userId: viaProxy.context.userId || UUID_ZERO,
      role: viaProxy.context.role || "agent",
    };
  }

  const orgId = normalizarOrgIdDoEstudio(headers.get("x-estudio-org-id") ?? "");
  if (!orgId) return null;

  const mcpSig = (headers.get("x-estudio-mcp-sig") ?? "").trim();
  const mcpTs = (headers.get("x-estudio-mcp-ts") ?? "").trim();
  if (mcpSig && mcpTs) {
    const tsNum = Number(mcpTs);
    if (Number.isFinite(tsNum) && Math.abs(Date.now() - tsNum) <= 5 * 60_000) {
      const esperado = createHmac("sha256", segredo)
        .update(`mcp-bridge:v1:${mcpTs}`)
        .digest("hex");
      if (compararSegredoEmTempoConstante(mcpSig, esperado)) {
        return { orgId, userId: UUID_ZERO, role: "agent" };
      }
    }
  }

  const segredoExplicito = (headers.get("x-estudio-internal-secret") ?? "").trim();
  if (segredoExplicito && compararSegredoEmTempoConstante(segredoExplicito, segredo)) {
    return { orgId, userId: UUID_ZERO, role: "agent" };
  }

  return null;
}

function inferirMimeMidiaEstudio(bytes: Buffer, contentTypeHeader: string | null): string {
  const baseHeader = (contentTypeHeader ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }

  if (baseHeader === "image/png") return "image/png";
  if (baseHeader === "image/jpeg" || baseHeader === "image/jpg") return "image/jpeg";
  if (baseHeader === "image/webp") return "image/webp";
  if (baseHeader === "video/mp4" || baseHeader === "application/mp4") return "video/mp4";

  return "video/mp4";
}

interface ContatoResumo {
  name?: string | null;
  display_name?: string | null;
  address_book_name?: string | null;
  phone_number?: string | null;
  phone_whatsapp?: string | null;
}

function extrairContatoUnico(bruto: unknown): ContatoResumo | null {
  if (!bruto) return null;
  if (Array.isArray(bruto)) {
    const primeiro = bruto[0];
    return primeiro && typeof primeiro === "object" ? (primeiro as ContatoResumo) : null;
  }
  return typeof bruto === "object" ? (bruto as ContatoResumo) : null;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const url = new URL(req.url);
  const parsedQuery = queryGetSchema.safeParse({
    q: url.searchParams.get("q") ?? undefined,
  });
  if (!parsedQuery.success) {
    return fail("validation_failed", "Parâmetro de busca inválido.", 400, { requestId });
  }

  const interna = resolverIdentidadeInternaDoEstudio(req.headers);
  let orgId: string;

  if (interna) {
    orgId = interna.orgId;
  } else {
    const authz = await requireRole("agent", {
      requestId,
      resource: "estudio_whatsapp",
      allowPlatformAdmin: "leitura",
    });
    if (!authz.ok) return authz.response;
    orgId = authz.org.orgId;
  }

  const admin = createAdminClient();
  const { data: linhas, error } = await admin
    .from("conversations")
    .select(
      "id, status, updated_at, is_group, metadata, contacts(name, display_name, address_book_name, phone_number, phone_whatsapp)",
    )
    .eq("organization_id", orgId)
    .eq("channel", "whatsapp")
    .neq("status", "archived")
    .order("updated_at", { ascending: false })
    .limit(150);

  if (error) {
    logger.error("estudio.whatsapp_destinos: falha ao listar conversas", {
      requestId,
      organizationId: orgId,
      detalhe: error.message,
    });
    return fail("internal_error", "Não foi possível carregar as conversas recentes.", 500, {
      requestId,
    });
  }

  const termo = (parsedQuery.data.q ?? "").trim().toLowerCase();
  const digitosTermo = termo.replace(/\D/g, "");

  const mapeadas = (linhas ?? []).map((row) => {
    const contato = extrairContatoUnico(row.contacts);
    const meta =
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : {};
    const nomeGrupo =
      row.is_group && typeof meta.group_name === "string" && meta.group_name.trim()
        ? meta.group_name.trim()
        : row.is_group && typeof meta.subject === "string" && meta.subject.trim()
          ? meta.subject.trim()
          : null;

    const phone =
      contato?.phone_number?.trim() || contato?.phone_whatsapp?.trim() || "";
    const rotuloContato = contato ? rotuloDoContato(contato) : "";
    const title =
      nomeGrupo ||
      rotuloContato ||
      contato?.address_book_name?.trim() ||
      phone ||
      "Conversa";

    return {
      id: row.id as string,
      title,
      phone,
      status: (row.status as string) || "open",
      updated_at: row.updated_at as string,
    };
  });

  const filtradas = termo
    ? mapeadas.filter((item) => {
        if (item.title.toLowerCase().includes(termo)) return true;
        if (item.phone.toLowerCase().includes(termo)) return true;
        if (digitosTermo.length >= 2 && item.phone.replace(/\D/g, "").includes(digitosTermo)) {
          return true;
        }
        return false;
      })
    : mapeadas;

  filtradas.sort((a, b) => {
    const aAberta = a.status === "open" || a.status === "pending" ? 0 : 1;
    const bAberta = b.status === "open" || b.status === "pending" ? 0 : 1;
    if (aAberta !== bAberta) return aAberta - bAberta;
    return Date.parse(b.updated_at) - Date.parse(a.updated_at);
  });

  return ok({ conversations: filtradas.slice(0, 50) }, { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const bodyBruto = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(bodyBruto);
  if (!parsed.success) {
    return fail("validation_failed", "Dados de envio inválidos.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const interna = resolverIdentidadeInternaDoEstudio(req.headers);
  let orgId: string;
  let userId: string;
  let role: string;
  let idioma: Idioma = "pt-BR";
  let viaSessao = false;

  if (interna) {
    orgId = interna.orgId;
    userId = interna.userId;
    role = interna.role;
  } else {
    const authz = await requireRole("agent", {
      requestId,
      resource: "estudio_whatsapp",
      allowPlatformAdmin: true,
    });
    if (!authz.ok) return authz.response;
    orgId = authz.org.orgId;
    userId = authz.user.id;
    role = authz.org.role;
    idioma = authz.user.idioma;
    viaSessao = true;
  }

  const t = (texto: string) => traduzir(texto, idioma);
  const conversationIds = Array.from(new Set(parsed.data.conversation_ids));
  const { asset_id: assetId, caption } = parsed.data;

  const admin = createAdminClient();
  const { data: conversasBanco, error: convErr } = await admin
    .from("conversations")
    .select("id, channel")
    .eq("organization_id", orgId)
    .in("id", conversationIds);

  if (convErr) {
    return fail("internal_error", t("Erro ao validar conversa."), 500, { requestId });
  }

  const idsValidos = new Set(
    (conversasBanco ?? [])
      .filter((c) => c.channel === "whatsapp")
      .map((c) => c.id as string),
  );

  if (idsValidos.size === 0) {
    return fail("not_found", t("Conversa não encontrada."), 404, { requestId });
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
    userId,
    role,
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

  const mime = inferirMimeMidiaEstudio(bytes, respostaAsset.headers.get("content-type"));
  const veredicto = validateOutboundMedia(mime, bytes.length);
  if (!veredicto.ok || (veredicto.kind !== "video" && veredicto.kind !== "image")) {
    return fail(
      veredicto.ok ? "unsupported_media_type" : veredicto.code,
      veredicto.ok ? "Formato de mídia não suportado para envio." : veredicto.message,
      422,
      { requestId },
    );
  }

  const ext = extFromMime(mime);
  const temUsuarioHumano = userId !== UUID_ZERO;
  const actor: Actor = temUsuarioHumano
    ? { type: "user", id: userId, role }
    : { type: "api_token", id: "estudio-scheduler", role: "agent" };

  const clientEnvio = viaSessao ? await createClient() : admin;

  const results: Array<{
    conversation_id: string;
    ok: boolean;
    message_id: string | null;
    status: string;
    error: string | null;
    confirmation_required?: boolean;
  }> = [];

  for (const convId of conversationIds) {
    if (!idsValidos.has(convId)) {
      results.push({
        conversation_id: convId,
        ok: false,
        message_id: null,
        status: "not_found",
        error: "Conversa não pertence a esta empresa ou não é do canal WhatsApp.",
      });
      continue;
    }

    const storagePath = `${orgId}/${convId}/out-${randomUUID()}.${ext}`;
    const { error: upErr } = await admin.storage
      .from("whatsapp-media")
      .upload(storagePath, bytes, {
        contentType: mime,
        upsert: false,
      });

    if (upErr) {
      logger.error("estudio.whatsapp_destinos: falha ao subir mídia", {
        requestId,
        organizationId: orgId,
        conversationId: convId,
        detalhe: upErr.message,
      });
      results.push({
        conversation_id: convId,
        ok: false,
        message_id: null,
        status: "upload_failed",
        error: t("Erro ao subir o vídeo para envio."),
      });
      continue;
    }

    try {
      const mensagem = await sendMessageHandler(
        clientEnvio,
        {
          organization_id: orgId,
          actor,
          requestId,
          ...(idioma ? { idioma } : {}),
        },
        {
          conversation_id: convId,
          type: veredicto.kind,
          media_storage_path: storagePath,
          media_mime: mime,
          media_size_bytes: bytes.length,
          ...(caption ? { body: caption } : {}),
        },
      );

      const resultado = resultadoDoEnvio(mensagem, convId);
      if (resultado === "invalido") {
        results.push({
          conversation_id: convId, ok: false, message_id: null, status: "pending", confirmation_required: true,
          error: t("Não foi possível confirmar o envio. Confira a conversa antes de reenviar."),
        });
        continue;
      }
      const enviado = resultado === "enviado";
      const emFila = resultado === "fila";
      if ((enviado || emFila) && temUsuarioHumano && actor.type === "user") {
        await assumirConversaAposEnvio({
          supabase: clientEnvio,
          organizationId: orgId,
          actor,
          requestId,
          via: "session",
          conversationId: mensagem.conversation_id,
          status: mensagem.status,
        }).catch(() => null);
      }

      void audit({
        action: acaoDoEstudio(resultado),
        ...(temUsuarioHumano ? { actorUserId: userId } : {}),
        organizationId: orgId,
        resourceType: "conversation",
        resourceId: convId,
        requestId,
        metadata: {
          estudio_asset_id: assetId,
          media_type: veredicto.kind,
          bytes: bytes.length,
          message_id: mensagem.id,
          batch_size: conversationIds.length,
        },
      });

      results.push({
        conversation_id: convId,
        ok: enviado,
        message_id: mensagem.id,
        status: mensagem.status,
        confirmation_required: resultado === "incerto",
        error: enviado || emFila ? null : resultado === "recusado"
          ? t("Não foi possível enviar o vídeo na conversa.")
          : t("Não foi possível confirmar o envio. Confira a conversa antes de reenviar."),
      });
    } catch (err) {
      const recusado = err instanceof ApiError && [400, 401, 403, 404, 422].includes(err.status);
      const msgErro = recusado
        ? err.message
        : t("Não foi possível confirmar o envio. Confira a conversa antes de reenviar.");
      logger.error("estudio.whatsapp_destinos: falha ao enviar mídia na conversa", {
        requestId,
        organizationId: orgId,
        conversationId: convId,
        detalhe: err instanceof Error ? err.message : String(err),
      });
      results.push({
        conversation_id: convId,
        ok: false,
        message_id: null,
        status: "failed",
        confirmation_required: !recusado,
        error: msgErro,
      });
    }
  }

  const sentCount = results.filter((r) => r.ok).length;
  const queuedCount = results.filter((r) => r.status === "queued").length;
  const pendingCount = results.filter((r) => r.confirmation_required).length;
  const failedCount = results.length - sentCount - queuedCount - pendingCount;

  return ok(
    {
      sent_count: sentCount,
      queued_count: queuedCount,
      pending_count: pendingCount,
      failed_count: failedCount,
      media_type: veredicto.kind,
      results,
    },
    { requestId },
  );
}
