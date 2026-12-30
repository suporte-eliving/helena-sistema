import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { requireRole, type RoleCheck } from "@/lib/auth/require-role";
import { marcaDaSaida } from "@/lib/branding/saida";
import {
  cabecalhosAssinadosDoEstudio,
  urlInternaDoEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const segmentosSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(200)
      .refine((s) => s !== ".." && s !== ".", "Segmento inválido"),
  )
  .max(20)
  .default([]);

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-encoding",
]);

interface RouteCtx {
  params: Promise<{ path?: string[] }>;
}

async function encaminharParaEstudio(
  req: NextRequest,
  ctx: RouteCtx,
  authz: Extract<RoleCheck, { ok: true }>,
  requestId: string,
): Promise<Response> {
  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const { path: segmentosBrutos } = await ctx.params;
  const parsed = segmentosSchema.safeParse(segmentosBrutos ?? []);
  if (!parsed.success) {
    return fail("validation_failed", "Caminho inválido.", 422, { requestId });
  }

  // O segundo salto para a API social não conserva o cookie de acompanhamento.
  // Decida no proxy autenticado, antes de assinar e encaminhar a ação.
  if (authz.user.support && req.method === "POST" && parsed.data.join("/") === "api/workspace") {
    const corpo = await req.clone().json().catch(() => null);
    if (!corpo || typeof corpo.action !== "string") {
      return fail("validation_failed", "Solicitação inválida do Estúdio.", 422, { requestId });
    }
    if (corpo.action === "social_connect_link" || corpo.action === "social_disconnect") {
      return fail("forbidden", "A vinculação de contas sociais não é permitida durante o acompanhamento.", 403, { requestId });
    }
  }

  const servico = await garantirEstudioRodando();
  if (!servico.online) {
    return fail(
      "upstream_unavailable",
      "O motor do Estúdio ainda não respondeu.",
      502,
      { requestId },
    );
  }

  const marca = await marcaDaSaida(authz.org.orgId);
  const assinatura = cabecalhosAssinadosDoEstudio({
    orgId: authz.org.orgId,
    userId: authz.user.id,
    role: authz.org.role,
    orgName: marca.nome,
    accentHex: marca.accent,
    logoUrl: marca.logoUrl ?? undefined,
  });

  const subcaminho = parsed.data.map(encodeURIComponent).join("/");
  const sufixo = subcaminho ? `/${subcaminho}` : "";
  const urlOriginal = new URL(req.url);
  const destino = `${urlInternaDoEstudio()}/api/v1/estudio/ui${sufixo}${urlOriginal.search}`;

  const temCorpo = !["GET", "HEAD"].includes(req.method);
  const headersEnvio = new Headers();
  req.headers.forEach((valor, chave) => {
    const lower = chave.toLowerCase();
    if (HOP_BY_HOP.has(lower)) return;
    if (lower.startsWith("x-estudio-")) return;
    if (lower === "cookie" || lower === "authorization") return;
    // Ao fazer streaming duplex:"half" pelo undici, omitir Content-Length evita
    // UND_ERR_REQ_CONTENT_LENGTH_MISMATCH e usa Transfer-Encoding: chunked limpo.
    if (temCorpo && lower === "content-length") return;
    headersEnvio.set(chave, valor);
  });
  headersEnvio.set("accept-encoding", "identity");
  for (const [chave, valor] of Object.entries(assinatura)) {
    headersEnvio.set(chave, valor);
  }

  const init: RequestInit & { duplex?: "half" } = {
    method: req.method,
    headers: headersEnvio,
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(300_000),
    ...(temCorpo && req.body ? { body: req.body, duplex: "half" } : {}),
  };

  const upstream = await fetch(destino, init).catch((erro: unknown) => {
    logger.error("estudio.proxy_upstream_failed", {
      request_id: requestId,
      org_id: authz.org.orgId,
      method: req.method,
      path: sufixo || "/",
      error: erro instanceof Error ? erro.message : "unknown_fetch_error",
      cause:
        erro instanceof Error && erro.cause instanceof Error
          ? erro.cause.message
          : undefined,
    });
    return null;
  });
  if (!upstream) {
    return fail(
      "upstream_unavailable",
      "Não foi possível conectar ao serviço interno do Estúdio.",
      502,
      { requestId },
    );
  }

  const headersResposta = new Headers();
  upstream.headers.forEach((valor, chave) => {
    const lower = chave.toLowerCase();
    if (HOP_BY_HOP.has(lower)) return;
    if (lower === "x-frame-options") return;
    headersResposta.set(chave, valor);
  });
  headersResposta.set("X-Frame-Options", "SAMEORIGIN");
  headersResposta.set("X-Request-Id", requestId);

  return new Response(req.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: headersResposta,
  });
}

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio_ui",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;
  return encaminharParaEstudio(req, ctx, authz, requestId);
}

export async function HEAD(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio_ui",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  return encaminharParaEstudio(req, ctx, authz, requestId);
}

export async function POST(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio_ui",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  return encaminharParaEstudio(req, ctx, authz, requestId);
}

export async function PUT(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio_ui",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  return encaminharParaEstudio(req, ctx, authz, requestId);
}

export async function PATCH(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio_ui",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  return encaminharParaEstudio(req, ctx, authz, requestId);
}

export async function DELETE(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio_ui",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  return encaminharParaEstudio(req, ctx, authz, requestId);
}

