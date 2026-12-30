import { limitarAcessoEditorial } from "@/lib/marketing/limite-publico";
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { inspectExternalReportToken } from "@/lib/marketing/external-links";

const tokenParamsSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/, "Token de relatório inválido."),
});

type RouteContext = { params: Promise<{ token: string }> };

export async function GET(req: NextRequest, ctx: RouteContext) {
  const bloqueio = await limitarAcessoEditorial(req, "leitura");
  if (bloqueio) return bloqueio;
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const paramsParsed = tokenParamsSchema.safeParse(await ctx.params);
  if (!paramsParsed.success) {
    return fail("marketing_link_relatorio_invalido", "Link de relatório inválido.", 404, {
      requestId,
    });
  }

  try {
    const res = await inspectExternalReportToken(paramsParsed.data.token);
    if (!res.ok) {
      return fail(res.code, res.message, res.status, { requestId });
    }
    return ok(res.data, { requestId });
  } catch {
    return fail("internal_error", "Não foi possível carregar o relatório compartilhado.", 500, {
      requestId,
    });
  }
}
