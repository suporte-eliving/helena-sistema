import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { marcaDaSaida } from "@/lib/branding/saida";
import { listAuthorizedDestinationsForOrg } from "@/lib/channels/marketing/store";
import { ehOperante } from "@/lib/organizacao/operante";
import { inspectMediaBuffer, MediaInspectionError } from "@/lib/channels/marketing/media-inspector";
import {
  MarketingServiceError,
  estudioMarketingAssetIdentity,
  findExistingEstudioMarketingAsset,
  queueEstudioMarketingPublication,
  registerEstudioMarketingAsset,
} from "@/lib/channels/marketing/service";
import { SOCIAL_NETWORKS } from "@/lib/channels/social/catalog";
import { SocialError } from "@/lib/channels/social/client";
import {
  consultarStatusPostCrm,
  gerarLinkConexaoPublicacaoCrm,
  listarContasPublicacaoCrm,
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
import { DRIVE_ONLY_MESSAGE, isMarketingDriveMode } from "@/lib/marketing/drive-mode";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import { createAdminClient } from "@/lib/supabase/admin";
import { garantirBucketMidiaSocial } from "@/lib/video-approval/publisher";
import { BUCKET_MIDIA_SOCIAL, MAX_SOCIAL_VIDEO_BYTES } from "@/lib/video-approval/types";

export const dynamic = "force-dynamic";

const UUID_ZERO = "00000000-0000-0000-0000-000000000000";

const privacyLevelSchema = z.enum([
  "PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY",
]);
const youtubeVisibilitySchema = z.enum(["public", "unlisted", "private"]);

const tiktokTargetOptionsSchema = z
  .object({
    privacyLevel: privacyLevelSchema.optional(),
    privacy_level: privacyLevelSchema.optional(),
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
    youtube: z.object({
      title: z.string().trim().max(100).optional(),
      privacyStatus: youtubeVisibilitySchema.optional(),
      madeForKids: z.boolean().optional(),
    }).optional(),
    youtubeVisibility: youtubeVisibilitySchema.optional(),
    youtube_visibility: youtubeVisibilitySchema.optional(),
    instagram: z.object({ contentType: z.enum(["feed", "reel", "reels", "story"]).optional() }).optional(),
    telegram: z.object({ chatId: z.string().trim().max(200).optional() }).optional(),
    chatId: z.string().trim().max(200).optional(),
    chat_id: z.string().trim().max(200).optional(),
    privacyLevel: privacyLevelSchema.optional(),
    privacy_level: privacyLevelSchema.optional(),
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
    media_url: z.never().optional(),
    mediaUrl: z.never().optional(),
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

const extensoesMidia: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp",
  "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov",
};

async function lerMidiaLimitada(resposta: Response, limite: number): Promise<Buffer | null> {
  if (!resposta.body) return null;
  const leitor = resposta.body.getReader();
  const blocos: Uint8Array[] = [];
  let tamanho = 0;
  try {
    if (Number(resposta.headers.get("content-length")) > limite) {
      await leitor.cancel();
      return null;
    }
    while (true) {
      const { done, value } = await leitor.read();
      if (done) break;
      tamanho += value.byteLength;
      if (tamanho > limite) {
        await leitor.cancel();
        return null;
      }
      blocos.push(value);
    }
    return tamanho ? Buffer.concat(blocos, tamanho) : null;
  } finally {
    leitor.releaseLock();
  }
}

function opcoesIncompativeis(alvo: z.infer<typeof targetSchema>) {
  const tt = alvo.tiktok;
  return Boolean(
    alvo.youtube?.madeForKids ||
    alvo.telegram?.chatId || alvo.chat_id || alvo.chatId ||
    tt?.videoMadeWithAi || tt?.video_made_with_ai ||
    [tt?.allowComment, tt?.allowDuet, tt?.allowStitch, tt?.allow_comment, tt?.allow_duet, tt?.allow_stitch]
      .includes(false) ||
    new Set([alvo.account_id, alvo.accountId].filter(Boolean)).size > 1 ||
    new Set([alvo.youtube?.privacyStatus, alvo.youtubeVisibility, alvo.youtube_visibility].filter(Boolean)).size > 1 ||
    new Set([tt?.privacyLevel, tt?.privacy_level, alvo.privacyLevel, alvo.privacy_level].filter(Boolean)).size > 1
  );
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
  if (erro instanceof MarketingServiceError) {
    return fail(erro.code, erro.message, erro.httpStatus, { requestId });
  }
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

type AdminEstudio = ReturnType<typeof createAdminClient>;
type PapelSocial = "agent" | "manager" | "admin";

function papelValido(papel: unknown): papel is PapelSocial {
  return papel === "agent" || papel === "manager" || papel === "admin";
}

async function papelAtualDoProxy(admin: AdminEstudio, orgId: string, userId: string) {
  if (userId === UUID_ZERO || !z.string().uuid().safeParse(userId).success) return null;
  const [empresa, membro] = await Promise.all([
    admin.from("organizations").select("status").eq("id", orgId).maybeSingle(),
    admin.from("user_organizations")
      .select("role, revoked_at")
      .eq("organization_id", orgId)
      .eq("user_id", userId)
      .is("revoked_at", null)
      .maybeSingle(),
  ]);
  if (empresa.error || membro.error) {
    throw new SocialError("Não foi possível confirmar o acesso ao Estúdio.", 503);
  }
  if (!ehOperante(empresa.data?.status) || !membro.data || membro.data.revoked_at !== null) return null;
  return papelValido(membro.data.role) ? membro.data.role : null;
}

function acessoNegado(requestId: string) {
  return fail("forbidden_role", "Confirme seu acesso ao Estúdio nesta empresa.", 403, { requestId });
}

type Destino = Awaited<ReturnType<typeof listAuthorizedDestinationsForOrg>>[number];

function destinoUnico(destinos: Destino[], orgId: string, plataforma: string, conta: string): Destino | null {
  const permitidos = destinos.filter((d) =>
    d.organizationId === orgId && d.network === plataforma &&
    [d.remoteDestinationId, d.grantId, d.id].includes(conta),
  );
  const alvo = permitidos[0];
  return permitidos.length === 1 && alvo?.grantEnabled && alvo.connectionEnabled ? alvo : null;
}

async function contasAutorizadas(admin: AdminEstudio, orgId: string, userId: string, userRole: PapelSocial) {
  const destinos = await listAuthorizedDestinationsForOrg(orgId, { db: admin, userId, userRole });
  const contas = await listarContasPublicacaoCrm(admin, orgId);
  const accounts = contas.accounts.filter((conta) =>
    destinoUnico(destinos, orgId, conta.platform, conta.accountId)?.remoteDestinationId === conta.accountId,
  );
  return { ...contas, accounts };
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
    const papel = interna ? await papelAtualDoProxy(admin, orgId, userId) : role;
    if (!papelValido(papel) || userId === UUID_ZERO) return acessoNegado(requestId);
    const contas = await contasAutorizadas(admin, orgId, userId, papel);
    // O snapshot do Estúdio pede só a lista. Voltar ao snapshot aqui criaria recursão.
    const studio = req.nextUrl.searchParams.get("accounts") === "1"
      ? null
      : await obterResumoAtivosEstudio({ orgId, userId, role: papel });

    return ok(
      {
        configured: contas.configured,
        profile_id: contas.profileId,
        profileId: contas.profileId,
        networks: contas.networks,
        accounts: contas.accounts,
        canOpenMarketing: papel === "admin" || papel === "manager",
        ...(studio ? { studio: {
          online: studio.online,
          mode: studio.mode,
          ready_assets_count: studio.readyAssetsCount,
        } } : {}),
      },
      { requestId },
    );
  } catch (erro) {
    return responderErroSocial(erro, requestId);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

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
    if (exigeAdmin && interna.role !== "admin") return acessoNegado(requestId);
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
    if (exigeAdmin && authz.user.support) {
      return fail("forbidden", "A vinculação de contas sociais não é permitida durante o acompanhamento.", 403, { requestId });
    }
    userId = authz.user.id;
    role = authz.org.role;
    temUsuarioReal = true;
  }

  const supportDenied = await requireSupportWrite(orgId);
  if (supportDenied) return supportDenied;
  const admin = createAdminClient();

  try {
    // O agendador legado consulta recibos sem usuário. Jamais recebe contas nem grava.
    if (payload.action === "post_status" && interna && !temUsuarioReal) {
      const postId = (payload.post_id ?? payload.postId ?? "").trim();
      return ok(await consultarStatusPostCrm(admin, orgId, postId), { requestId });
    }
    const papel = interna ? await papelAtualDoProxy(admin, orgId, userId) : role;
    if (!temUsuarioReal || !papelValido(papel) || (exigeAdmin && papel !== "admin")) return acessoNegado(requestId);
    if (payload.action === "accounts") {
      const contas = await contasAutorizadas(admin, orgId, userId, papel);
      return ok(
        {
          configured: contas.configured,
          profile_id: contas.profileId,
          profileId: contas.profileId,
          networks: contas.networks,
          accounts: contas.accounts,
          canOpenMarketing: papel === "admin" || papel === "manager",
        },
        { requestId },
      );
    }

    if (payload.action === "authorize") {
      const [{ data: orgRow }, marca] = await Promise.all([
        admin.from("organizations").select("display_name").eq("id", orgId).maybeSingle(),
        marcaDaSaida(orgId),
      ]);
      const nomeOrg =
        typeof orgRow?.display_name === "string" && orgRow.display_name.trim()
          ? orgRow.display_name.trim()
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
    if (await isMarketingDriveMode(admin, orgId)) {
      return fail("validation_failed", DRIVE_ONLY_MESSAGE, 422, { requestId });
    }
    if (
      !assetId || (payload.assetId && payload.assetId !== assetId) ||
      payload.media_items?.length || payload.mediaItems?.length
    ) {
      return fail("validation_failed", "Selecione uma única exportação do Estúdio desta empresa.", 422, { requestId });
    }
    if (payload.targets.some(opcoesIncompativeis)) {
      return fail("validation_failed",
        "O Marketing não suporta todas as restrições desse destino. Revise as opções da conta antes de continuar.",
        422, { requestId });
    }
    const alvosNormalizados = payload.targets.map((t) => ({
      platform: t.platform,
      accountId: (t.account_id ?? t.accountId ?? "").trim(),
      youtubeTitle: t.youtube_title ?? t.youtubeTitle ?? t.youtube?.title,
      youtubeVisibility: t.youtube_visibility ?? t.youtubeVisibility ?? t.youtube?.privacyStatus,
      instagramContentType: t.instagram_content_type ?? t.instagramContentType ?? t.instagram?.contentType,
      privacyLevel: t.tiktok?.privacyLevel ?? t.tiktok?.privacy_level ?? t.privacyLevel ?? t.privacy_level,
    }));
    const scheduledFor = payload.scheduled_for ?? payload.scheduledFor ?? null;
    const captionsByPlatform = payload.captions_by_platform ?? payload.captionsByPlatform;
    // Confirme o ator e todos os destinos antes de buscar ou copiar quaisquer bytes.
    const destinos = await listAuthorizedDestinationsForOrg(orgId, { db: admin, userId, userRole: papel });
    const marcas = new Set<string>();
    const concessoes = new Set<string>();
    for (const t of alvosNormalizados) {
      const destino = destinoUnico(destinos, orgId, t.platform, t.accountId);
      if (!destino || concessoes.has(destino.grantId)) {
        return fail("marketing_destino_nao_autorizado",
          "Conecte e autorize um destino único em Marketing → Contas antes de publicar pelo Estúdio.", 403, { requestId });
      }
      concessoes.add(destino.grantId);
      if (destino.brandId) marcas.add(destino.brandId);
    }
    if (marcas.size > 1) {
      return fail("validation_failed", "Separe os destinos de marcas diferentes em solicitações de revisão distintas.", 422, { requestId });
    }
    const existente = await findExistingEstudioMarketingAsset(admin, orgId, assetId);
    let storagePath: string;
    let storageBucket: typeof BUCKET_MIDIA_SOCIAL | "whatsapp-media";
    let mediaKind: "image" | "video";
    let mimeType: string;
    let sizeBytes: number | null = null;
    if (existente) {
      ({ storagePath, storageBucket, mediaKind, mimeType } = existente);
      if (
        !storagePath.startsWith(`${orgId}/`) || ![BUCKET_MIDIA_SOCIAL, "whatsapp-media"].includes(storageBucket) ||
        !mimeType.startsWith(`${mediaKind}/`)
      ) {
        return fail("not_found", "Ativo de mídia não encontrado no Estúdio desta empresa.", 404, { requestId });
      }
    } else {
      const servico = await garantirEstudioRodando();
      if (!servico.online) {
        return fail("upstream_unavailable", "O motor do Estúdio não está respondendo no momento.", 502, { requestId });
      }
      const marca = await marcaDaSaida(orgId);
      const headers = cabecalhosAssinadosDoEstudio({
        orgId, userId, role: papel, orgName: marca.nome, accentHex: marca.accent, logoUrl: marca.logoUrl ?? undefined,
      });
      const resposta = await fetch(
        `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace/assets?id=${encodeURIComponent(assetId)}`,
        { method: "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000), headers },
      );
      if (resposta.status !== 200) {
        if (resposta.status === 404) {
          return fail("not_found", "Ativo de mídia não encontrado no Estúdio desta empresa.", 404, { requestId });
        }
        return fail("upstream_unavailable", "O motor do Estúdio não está respondendo no momento.", 502, { requestId });
      }
      const bucketAlvo = await garantirBucketMidiaSocial(admin);
      if (bucketAlvo !== BUCKET_MIDIA_SOCIAL && bucketAlvo !== "whatsapp-media") {
        return fail("internal_error", "Não foi possível preparar a mídia para publicação nas redes.", 500, { requestId });
      }
      storageBucket = bucketAlvo;
      const limite = storageBucket === BUCKET_MIDIA_SOCIAL ? MAX_SOCIAL_VIDEO_BYTES : MAX_MEDIA_BYTES;
      const bytes = await lerMidiaLimitada(resposta, limite);
      if (!bytes) {
        return fail("payload_too_large", "O arquivo de mídia está vazio ou excede o limite de armazenamento.", 413, { requestId });
      }
      const declaredMimeType = resposta.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      let midia;
      try {
        midia = inspectMediaBuffer(bytes, { declaredMimeType });
      } catch (error) {
        if (!(error instanceof MediaInspectionError)) throw error;
        return fail("validation_failed", "Selecione uma imagem ou vídeo compatível com o Marketing.", 422, { requestId });
      }
      const ext = extensoesMidia[midia.mimeType];
      if (midia.mediaType === "document" || !ext ||
          (declaredMimeType && declaredMimeType !== "application/octet-stream" &&
           declaredMimeType.replace(/^image\/jpg$/, "image/jpeg") !== midia.mimeType)) {
        return fail("validation_failed", "Selecione uma imagem ou vídeo compatível com o Marketing.", 422, { requestId });
      }
      mediaKind = midia.mediaType;
      mimeType = midia.mimeType;
      sizeBytes = midia.sizeBytes;
      const identidade = estudioMarketingAssetIdentity(orgId, assetId);
      storagePath = `${orgId}/marketing/estudio/${identidade.objectKey}.${ext}`;
      const { error: upErr } = await admin.storage.from(storageBucket).upload(storagePath, bytes, {
        contentType: mimeType, upsert: false,
      });
      if (!upErr) {
        await registerEstudioMarketingAsset(admin, {
          organizationId: orgId, actorUserId: temUsuarioReal ? userId : null, assetId,
          storageBucket, storagePath, mediaKind, mimeType, sizeBytes,
        });
      } else if (("statusCode" in upErr && String(upErr.statusCode) === "409") ||
                 ("status" in upErr && String(upErr.status) === "409")) {
        // Uma colisão de Storage sozinha não comprova a procedência da exportação.
        const paralelo = await findExistingEstudioMarketingAsset(admin, orgId, assetId);
        if (!paralelo || paralelo.id !== identidade.id || paralelo.storageBucket !== storageBucket ||
            paralelo.storagePath !== storagePath || paralelo.mediaKind !== mediaKind || paralelo.mimeType !== mimeType) {
          return fail("conflict", "Não foi possível confirmar esta exportação. Confira a biblioteca de Marketing.", 409, { requestId });
        }
      } else {
        logger.error("estudio.social: falha ao subir mídia para storage", { requestId, organizationId: orgId });
        return fail("internal_error", "Não foi possível preparar a mídia para publicação nas redes.", 500, { requestId });
      }
    }

    const { data: signedData, error: signErr } = await admin.storage.from(storageBucket).createSignedUrl(storagePath, 7200);
    if (signErr || !signedData?.signedUrl) {
      return fail("internal_error", "Não foi possível gerar o endereço seguro da mídia para publicação.", 500, { requestId });
    }
    const resultado = await queueEstudioMarketingPublication({
      organizationId: orgId, actorUserId: temUsuarioReal ? userId : null, actorRole: papel, db: admin, requestId,
    }, {
      assetId, storagePath, mimeType, sizeBytes, mediaKind, content: payload.content,
      captionsByPlatform, mediaItems: [{ type: mediaKind, url: signedData.signedUrl }],
      targets: alvosNormalizados, scheduledFor, timezone: payload.timezone ?? null,
    });

    const postId = resultado?.postId;
    if (
      typeof postId !== "string" || !z.string().uuid().safeParse(postId).success ||
      resultado.post_id !== postId || resultado.queued !== false ||
      !((resultado.ok === true && resultado.action === "review" && resultado.status === "review") ||
        (resultado.ok === false && resultado.action === "draft" && resultado.status === "draft"))
    ) {
      return fail("channel_unavailable", "Solicitação não confirmada. Confira as postagens no Marketing antes de repetir.", 502, { requestId });
    }
    void audit({
      action: "channel.social_configured",
      organizationId: orgId,
      ...(temUsuarioReal ? { actorUserId: userId } : {}),
      resourceType: "estudio_social_post",
      resourceId: postId,
      requestId,
      metadata: {
        operation: "estudio_review",
        status: resultado.status,
        ok: resultado.ok,
        scheduled: false,
        suggested_schedule: Boolean(scheduledFor),
        platforms: alvosNormalizados.map((a) => a.platform),
        targets_count: alvosNormalizados.length,
      },
    });
    return ok(resultado, { requestId });
  } catch (erro) {
    return responderErroSocial(erro, requestId);
  }
}
