import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import { urlInternaDoEstudio } from "@/lib/estudio/assinatura-proxy";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";

export const dynamic = "force-dynamic";

const tokenSchema = z
  .string()
  .transform((raw) =>
    raw
      .replace(/\.(mp4|mov|webm|mp3|wav)$/i, "")
      .replace(/\.(png|jpg|jpeg|webp)$/i, ""),
  )
  .pipe(z.string().regex(/^[0-9a-f]{64}$/));

interface RouteCtx {
  params: Promise<{ token: string }>;
}

async function encaminharMidiaTemporaria(
  req: NextRequest,
  ctx: RouteCtx,
  metodo: "GET" | "HEAD",
): Promise<Response> {
  const requestId = randomUUID();
  const { token } = await ctx.params;
  const parsed = tokenSchema.safeParse(token);
  if (!parsed.success) {
    return fail("not_found", "Not found.", 404, { requestId });
  }

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const servico = await garantirEstudioRodando();
  if (!servico.online) {
    return fail("upstream_unavailable", "Estudio offline.", 502, { requestId });
  }

  const range = req.headers.get("range");
  const upstream = await fetch(
    `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/public-media/${parsed.data}`,
    {
      method: metodo,
      cache: "no-store",
      headers: range ? { range } : undefined,
      signal: AbortSignal.timeout(300_000),
    },
  ).catch(() => null);

  if (!upstream) {
    return fail("upstream_unavailable", "Estudio unreachable.", 502, { requestId });
  }
  if (upstream.status === 404) {
    return fail("not_found", "Not found.", 404, { requestId });
  }

  const headers = new Headers();
  for (const chave of [
    "content-type",
    "content-length",
    "content-range",
    "accept-ranges",
    "cache-control",
  ]) {
    const valor = upstream.headers.get(chave);
    if (valor) headers.set(chave, valor);
  }
  headers.set("X-Request-Id", requestId);

  return new Response(metodo === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers,
  });
}

export async function GET(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  return encaminharMidiaTemporaria(req, ctx, "GET");
}

export async function HEAD(req: NextRequest, ctx: RouteCtx): Promise<Response> {
  return encaminharMidiaTemporaria(req, ctx, "HEAD");
}

