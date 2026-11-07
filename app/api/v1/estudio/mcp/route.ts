import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail } from "@/lib/api/wrappers";
import {
  cabecalhosAssinadosPonteMcpEstudio,
  normalizarOrgIdDoEstudio,
  urlInternaDoEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";
import { requireSupportWrite } from "@/lib/impersonate/support";

export const dynamic = "force-dynamic";

const bearerHeaderSchema = z.string().regex(/^Bearer\s+[0-9a-f]{64}$/i);
const mcpBodySchema = z
  .object({
    action: z.enum(["list", "call"]),
  })
  .passthrough();

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const authHeader = req.headers.get("authorization") ?? "";
  const parsedAuth = bearerHeaderSchema.safeParse(authHeader.trim());
  if (!parsedAuth.success) {
    return fail(
      "unauthorized",
      "Token MCP ausente ou inválido. Ative ou copie novamente em Configurações → Integrações.",
      401,
      { requestId },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }
  const parsedBody = mcpBodySchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return fail("validation_failed", "Pedido MCP inválido.", 400, { requestId });
  }

  const servico = await garantirEstudioRodando();
  if (!servico.online) {
    return fail("upstream_unavailable", servico.detail, 502, { requestId });
  }

  const headersEncaminhados: Record<string, string> = {
    ...cabecalhosAssinadosPonteMcpEstudio(),
    Authorization: parsedAuth.data,
    "Content-Type": "application/json",
  };
  const orgHint = normalizarOrgIdDoEstudio(req.headers.get("x-estudio-org-id") ?? "");
  if (orgHint) headersEncaminhados["x-estudio-org-id"] = orgHint;
  const projectHint = (req.headers.get("x-ai-project") ?? "").trim().slice(0, 120);
  if (projectHint) headersEncaminhados["x-ai-project"] = projectHint;

  const upstream = await fetch(
    `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/integrations/mcp`,
    {
      method: "POST",
      cache: "no-store",
      headers: headersEncaminhados,
      body: JSON.stringify(parsedBody.data),
      signal: AbortSignal.timeout(32_000),
    },
  ).catch(() => null);

  if (!upstream) {
    return fail("upstream_unavailable", "Serviço interno do Estúdio indisponível.", 502, {
      requestId,
    });
  }

  const texto = await upstream.text();
  return new Response(texto, {
    status: upstream.status,
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "application/json",
      "Cache-Control": "no-store",
      "X-Request-Id": requestId,
    },
  });
}
