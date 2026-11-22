import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { marcaDaSaida } from "@/lib/branding/saida";
import { SOCIAL_NETWORKS } from "@/lib/channels/social/catalog";
import { SocialError } from "@/lib/channels/social/client";
import {
  consultarStatusPostCrm,
  gerarLinkConexaoPublicacaoCrm,
  listarContasPublicacaoCrm,
  publicarMidiaCanaisSociaisCrm,
} from "@/lib/channels/social/publicacao";
import { env } from "@/lib/env";
import {
  cabecalhosAssinadosDoEstudio,
  normalizarOrgIdDoEstudio,
  segredoDoProxyEstudio,
  urlInternaDoEstudio,
  verificarCabecalhosProxyEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const UUID_ZERO = "00000000-0000-0000-0000-000000000000";

const tiktokTargetOptionsSchema = z
  .object({
    privacyLevel: z.string().trim().max(40).optional(),
    privacy_level: z.string().trim().max(40).optional(),
    allowComment: z.boolean().optional(),
    allow_comment: z.boolean().optional(),
    allowDuet: z.boolean().optional(),
    allow_duet: z.boolean().optional(),
    allowStitch: z.boolean().optional(),
    allow_stitch: z.boolean().optional(),
    videoMadeWithAi: z.boolean().optional(),
    video_made_with_ai: z.boolean().optional(),
  })
  .optional();

const targetSchema = z
  .object({
    platform: z.string().trim().min(1).max(40),
    account_id: z.string().trim().min(1).max(120).optional(),
    accountId: z.string().trim().min(1).max(120).optional(),
    youtube_title: z.string().trim().max(100).optional(),
    youtubeTitle: z.string().trim().max(100).optional(),
    instagram_content_type: z.string().trim().max(40).optional(),
    instagramContentType: z.string().trim().max(40).optional(),
    tiktok: tiktokTargetOptionsSchema,
  })
  .refine((v) => Boolean(v.account_id || v.accountId), {
    message: "Informe account_id ou accountId.",
  });

const mediaItemInputSchema = z.object({
  type: z.enum(["video", "image"]),
  url: z.string().url(),
});

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("accounts"),
  }),
  z.object({
    action: z.literal("authorize"),
    platform: z
      .string()
      .trim()
      .refine((p) => SOCIAL_NETWORKS.some((n) => n.id === p)),
    redirect_url: z.string().url().optional(),
    redirectUrl: z.string().url().optional(),
  }),
  z.object({
    action: z.literal("publish"),
    asset_id: z.string().trim().min(1).max(160).optional(),
    assetId: z.string().trim().min(1).max(160).optional(),
    media_items: z.array(mediaItemInputSchema).max(10).optional(),
    mediaItems: z.array(mediaItemInputSchema).max(10).optional(),
    content: z.string().max(5000).default(""),
    captions_by_platform: z.record(z.string(), z.string().max(5000)).optional(),
    captionsByPlatform: z.record(z.string(), z.string().max(5000)).optional(),
    targets: z.array(targetSchema).min(1).max(15),
    scheduled_for: z.string().trim().min(10).max(64).nullable().optional(),
    scheduledFor: z.string().trim().min(10).max(64).nullable().optional(),
    timezone: z.string().trim().max(80).optional(),
  }),
  z
    .object({
      action: z.literal("post_status"),
      post_id: z.string().trim().min(1).max(160).optional(),
      postId: z.string().trim().min(1).max(160).optional(),
    })
    .refine((v) => Boolean(v.post_id || v.postId), {
      message: "Informe post_id ou postId.",
    }),
]);

function compararSegredoEmTempoConstante(recebido: string, esperado: string): boolean {
  const a = Buffer.from(recebido, "utf8");
  const b = Buffer.from(esperado, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

interface IdentidadeInternaSocial {
  orgId: string;
  userId: string;
  role: string;
}

function resolverIdentidadeInternaDoEstudio(headers: Headers): IdentidadeInternaSocial | null {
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
        return { orgId, userId: UUID_ZERO, role: "admin" };
      }
    }
  }

  const segredoExplicito = (headers.get("x-estudio-internal-secret") ?? "").trim();
  if (segredoExplicito && compararSegredoEmTempoConstante(segredoExplicito, segredo)) {
    return { orgId, userId: UUID_ZERO, role: "admin" };
  }

  return null;
}

function detectarMidiaDoBuffer(
  bytes: Buffer,
  contentTypeHeader: string | null,
): { kind: "video" | "image"; mime: string; ext: string } {
  const baseHeader = (contentTypeHeader ?? "").split(";")[0]?.trim().toLowerCase() ?? "";

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { kind: "image", mime: "image/png", ext: "png" };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { kind: "image", mime: "image/webp", ext: "webp" };
  }

  if (baseHeader === "image/png") return { kind: "image", mime: "image/png", ext: "png" };
  if (baseHeader === "image/jpeg" || baseHeader === "image/jpg") {
    return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  }
  if (baseHeader === "image/webp") return { kind: "image", mime: "image/webp", ext: "webp" };
  if (baseHeader === "video/webm") return { kind: "video", mime: "video/webm", ext: "webm" };
  if (baseHeader === "video/quicktime") {
    return { kind: "video", mime: "video/quicktime", ext: "mov" };
  }

  return { kind: "video", mime: "video/mp4", ext: "mp4" };
}

function resolverRedirectSeguro(req: NextRequest, solicitado?: string): string {
  let baseOrigem: string | null = null;
  try {
    const appUrl = new URL(env.NEXT_PUBLIC_APP_URL);
    if (
      appUrl.hostname !== "placeholder.invalid" &&
      (appUrl.protocol === "https:" ||
        appUrl.hostname === "localhost" ||
        appUrl.hostname === "127.0.0.1")
    ) {
      baseOrigem = appUrl.origin;
    }
  } catch {
    baseOrigem = null;
  }

  if (!baseOrigem) {
    const reqUrl = new URL(req.url);
    if (
      reqUrl.protocol === "https:" ||
      reqUrl.hostname === "localhost" ||
      reqUrl.hostname === "127.0.0.1"
    ) {
      baseOrigem = reqUrl.origin;
    }
  }

  if (!baseOrigem) {
    throw new SocialError("Configure o endereço público HTTPS da instalação.", 422);
  }

  if (solicitado) {
    const urlSolicitada = new URL(solicitado);
    if (urlSolicitada.origin === baseOrigem) {
      return urlSolicitada.toString();
    }
  }

  return `${baseOrigem}/auth/social-return`;
}

async function obterResumoAtivosEstudio(params: {
  orgId: string;
  userId: string;
  role: string;
}): Promise<{ online: boolean; mode: string; readyAssetsCount: number }> {
  const servico = await garantirEstudioRodando();
  if (!servico.online) {
    return { online: false, mode: servico.mode, readyAssetsCount: 0 };
  }
  try {
    const marca = await marcaDaSaida(params.orgId);
    const cabecalhos = cabecalhosAssinadosDoEstudio({
      orgId: params.orgId,
      userId: params.userId,
      role: params.role,
      orgName: marca.nome,
      accentHex: marca.accent,
      logoUrl: marca.logoUrl ?? undefined,
    });
    const resp = await fetch(`${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace`, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(3500),
      headers: {
        "content-type": "application/json",
        "x-opencut-client": "integrations",
        ...cabecalhos,
      },
      body: JSON.stringify({ action: "snapshot" }),
    });
    if (!resp.ok) {
      return { online: true, mode: servico.mode, readyAssetsCount: 0 };
    }
    const dados = (await resp.json()) as {
      assets?: Array<{ id?: string; kind?: string }>;
    };
    const prontos = (dados.assets ?? []).filter(
      (a) =>
        typeof a.id === "string" &&
        (a.kind === "export" || a.kind === "video" || a.kind === "image"),
    ).length;
    return { online: true, mode: servico.mode, readyAssetsCount: prontos };
  } catch {
    return { online: servico.online, mode: servico.mode, readyAssetsCount: 0 };
  }
}

function responderErroSocial(erro: unknown, requestId: string): Response {
  if (erro instanceof SocialError) {
    const codigo =
      erro.status === 404
        ? "not_found"
        : erro.status === 429
          ? "rate_limited"
          : erro.status >= 500
            ? "channel_unavailable"
            : "unprocessable_entity";
    return fail(codigo, erro.message, erro.status, { requestId });
  }
  return fail(
    "channel_unavailable",
    "Não foi possível concluir a operação nos canais sociais.",
    502,
    { requestId },
  );
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const interna = resolverIdentidadeInternaDoEstudio(req.headers);
  let orgId: string;
  let userId: string;
  let role: string;

  if (interna) {
    orgId = interna.orgId;
    userId = interna.userId;
    role = interna.role;
  } else {
    const authz = await requireRole("agent", {
      requestId,
      resource: "estudio_social",
      allowPlatformAdmin: "leitura",
    });
    if (!authz.ok) return authz.response;
    orgId = authz.org.orgId;
    userId = authz.user.id;
    role = authz.org.role;
  }

  try {
    const admin = createAdminClient();
    const [contas, studio] = await Promise.all([
      listarContasPublicacaoCrm(admin, orgId),
      obterResumoAtivosEstudio({ orgId, userId, role }),
    ]);

    return ok(
      {
        configured: contas.configured,
        profile_id: contas.profileId,
        profileId: contas.profileId,
        networks: contas.networks,
        accounts: contas.accounts,
        studio: {
          online: studio.online,
          mode: studio.mode,
          ready_assets_count: studio.readyAssetsCount,
        },
      },
      { requestId },
    );
  } catch (erro) {
    return responderErroSocial(erro, requestId);
  }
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
    return fail("validation_failed", "Dados inválidos na solicitação social do Estúdio.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const payload = parsed.data;
  const exigeAdmin = payload.action === "authorize";
  const interna = resolverIdentidadeInternaDoEstudio(req.headers);

  let orgId: string;
  let userId: string;
  let role: string;
  let temUsuarioReal = false;

  if (interna) {
    if (exigeAdmin && interna.role !== "admin" && interna.role !== "owner") {
      return fail(
        "forbidden_role",
        "Apenas administradores da empresa podem autorizar novas contas sociais.",
        403,
        { requestId },
      );
    }
    orgId = interna.orgId;
    userId = interna.userId;
    role = interna.role;
    temUsuarioReal = userId !== UUID_ZERO;
  } else {
    const authz = await requireRole(exigeAdmin ? "admin" : "agent", {
      requestId,
      resource: "estudio_social",
      allowPlatformAdmin: true,
    });
    if (!authz.ok) return authz.response;
    orgId = authz.org.orgId;
    userId = authz.user.id;
    role = authz.org.role;
    temUsuarioReal = true;
  }

  const admin = createAdminClient();

  try {
    if (payload.action === "accounts") {
      const contas = await listarContasPublicacaoCrm(admin, orgId);
      return ok(
        {
          configured: contas.configured,
          profile_id: contas.profileId,
          profileId: contas.profileId,
          networks: contas.networks,
          accounts: contas.accounts,
        },
        { requestId },
      );
    }

    if (payload.action === "authorize") {
      const [{ data: orgRow }, marca] = await Promise.all([
        admin.from("organizations").select("name").eq("id", orgId).maybeSingle(),
        marcaDaSaida(orgId),
      ]);
      const nomeOrg =
        typeof orgRow?.name === "string" && orgRow.name.trim()
          ? orgRow.name.trim()
          : marca.nome;
      const redirectUrl = resolverRedirectSeguro(
        req,
        payload.redirect_url ?? payload.redirectUrl,
      );

      const conexao = await gerarLinkConexaoPublicacaoCrm(
        admin,
        orgId,
        nomeOrg,
        marca.nome,
        payload.platform,
        redirectUrl,
      );

      void audit({
        action: "channel.social_configured",
        organizationId: orgId,
        ...(temUsuarioReal ? { actorUserId: userId } : {}),
        resourceType: "social_connections",
        requestId,
        metadata: {
          operation: "estudio_authorize",
          platform: payload.platform,
        },
      });

      return ok(
        {
          auth_url: conexao.authUrl,
          authUrl: conexao.authUrl,
        },
        { requestId },
      );
    }

    if (payload.action === "post_status") {
      const postId = (payload.post_id ?? payload.postId ?? "").trim();
      const status = await consultarStatusPostCrm(admin, orgId, postId);
      return ok(status, { requestId });
    }

    const assetId = (payload.asset_id ?? payload.assetId ?? "").trim();
    const mediaItemsInformados = payload.media_items ?? payload.mediaItems ?? [];
    const mediaItemsFinais: Array<{ type: "video" | "image"; url: string }> = [
      ...mediaItemsInformados,
    ];

    if (assetId) {
      const servico = await garantirEstudioRodando();
      if (!servico.online) {
        return fail(
          "upstream_unavailable",
          "O motor do Estúdio não está respondendo no momento.",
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
          "Ativo de mídia não encontrado no Estúdio desta empresa.",
          404,
          { requestId },
        );
      }

      const bytes = Buffer.from(await respostaAsset.arrayBuffer());
      if (bytes.length === 0 || bytes.length > MAX_MEDIA_BYTES) {
        return fail(
          "payload_too_large",
          "O arquivo de mídia excede o limite de 50 MB permitido para publicação.",
          413,
          { requestId },
        );
      }

      const midiaDetectada = detectarMidiaDoBuffer(
        bytes,
        respostaAsset.headers.get("content-type"),
      );
      const storagePath = `${orgId}/social-posts/${randomUUID()}.${midiaDetectada.ext}`;

      const { error: upErr } = await admin.storage
        .from("whatsapp-media")
        .upload(storagePath, bytes, {
          contentType: midiaDetectada.mime,
          upsert: false,
        });

      if (upErr) {
        logger.error("estudio.social: falha ao subir mídia para storage", {
          requestId,
          organizationId: orgId,
          detalhe: upErr.message,
        });
        return fail(
          "internal_error",
          "Não foi possível preparar a mídia para publicação nas redes.",
          500,
          { requestId },
        );
      }

      const { data: signedData, error: signErr } = await admin.storage
        .from("whatsapp-media")
        .createSignedUrl(storagePath, 7200);

      if (signErr || !signedData?.signedUrl) {
        logger.error("estudio.social: falha ao assinar URL temporária de mídia", {
          requestId,
          organizationId: orgId,
          detalhe: signErr?.message ?? "url_ausente",
        });
        return fail(
          "internal_error",
          "Não foi possível gerar o endereço seguro da mídia para publicação.",
          500,
          { requestId },
        );
      }

      mediaItemsFinais.unshift({
        type: midiaDetectada.kind,
        url: signedData.signedUrl,
      });
    }

    if (mediaItemsFinais.length === 0) {
      return fail(
        "validation_failed",
        "Informe asset_id ou media_items para realizar a publicação.",
        422,
        { requestId },
      );
    }

    const alvosNormalizados = payload.targets.map((t) => ({
      platform: t.platform,
      accountId: (t.account_id ?? t.accountId ?? "").trim(),
      youtubeTitle: t.youtube_title ?? t.youtubeTitle,
      instagramContentType: t.instagram_content_type ?? t.instagramContentType,
      ...(t.tiktok
        ? {
            tiktok: {
              privacyLevel: t.tiktok.privacyLevel ?? t.tiktok.privacy_level,
              allowComment: t.tiktok.allowComment ?? t.tiktok.allow_comment,
              allowDuet: t.tiktok.allowDuet ?? t.tiktok.allow_duet,
              allowStitch: t.tiktok.allowStitch ?? t.tiktok.allow_stitch,
              videoMadeWithAi: t.tiktok.videoMadeWithAi ?? t.tiktok.video_made_with_ai,
            },
          }
        : {}),
    }));

    const scheduledFor = payload.scheduled_for ?? payload.scheduledFor ?? null;
    const captionsByPlatform = payload.captions_by_platform ?? payload.captionsByPlatform;

    const resultado = await publicarMidiaCanaisSociaisCrm(admin, orgId, {
      content: payload.content,
      captionsByPlatform,
      mediaItems: mediaItemsFinais,
      targets: alvosNormalizados,
      scheduledFor,
      timezone: payload.timezone,
    });

    void audit({
      action: "channel.social_configured",
      organizationId: orgId,
      ...(temUsuarioReal ? { actorUserId: userId } : {}),
      resourceType: "estudio_social_post",
      resourceId: null,
      requestId,
      metadata: {
        operation: "estudio_publish",
        external_post_id: resultado.postId ?? null,
        ok: resultado.ok,
        scheduled: Boolean(scheduledFor),
        platforms: alvosNormalizados.map((a) => a.platform),
        targets_count: alvosNormalizados.length,
      },
    });

    return ok(resultado, { requestId });
  } catch (erro) {
    return responderErroSocial(erro, requestId);
  }
}
