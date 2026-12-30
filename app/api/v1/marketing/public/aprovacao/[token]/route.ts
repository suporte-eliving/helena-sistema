import { limitarAcessoEditorial } from "@/lib/marketing/limite-publico";
import { randomUUID } from "node:crypto";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import {
  decideExternalApprovalToken,
  inspectExternalApprovalToken,
} from "@/lib/marketing/external-links";

const tokenParamsSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/, "Token de aprovação inválido."),
});

const decisionBodySchema = z.object({
  decision: z.enum(["approve", "request_changes"]),
  note: z.string().trim().max(2000).optional(),
});

type RouteContext = { params: Promise<{ token: string }> };

export async function GET(req: NextRequest, ctx: RouteContext) {
  const bloqueio = await limitarAcessoEditorial(req, "leitura");
  if (bloqueio) return bloqueio;
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const paramsParsed = tokenParamsSchema.safeParse(await ctx.params);
  if (!paramsParsed.success) {
    return fail("marketing_link_aprovacao_invalido", "Link de aprovação inválido.", 404, {
      requestId,
    });
  }

  try {
    const res = await inspectExternalApprovalToken(paramsParsed.data.token);
    if (!res.ok) {
      return fail(res.code, res.message, res.status, { requestId });
    }
    return ok(res.data, { requestId });
  } catch {
    return fail("internal_error", "Não foi possível validar o link de aprovação.", 500, {
      requestId,
    });
  }
}

export async function POST(req: NextRequest, ctx: RouteContext) {
  const bloqueio = await limitarAcessoEditorial(req, "decisao");
  if (bloqueio) return bloqueio;
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const paramsParsed = tokenParamsSchema.safeParse(await ctx.params);
  if (!paramsParsed.success) {
    return fail("marketing_link_aprovacao_invalido", "Link de aprovação inválido.", 404, {
      requestId,
    });
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = decisionBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Decisão inválida.",
      422,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const clientIp = ipDoCliente(req.headers);
  const userAgent = req.headers.get("user-agent");

  try {
    const result = await decideExternalApprovalToken({
      token: paramsParsed.data.token,
      decision: parsed.data.decision,
      note: parsed.data.note ?? null,
      ip: clientIp,
      userAgent,
      requestId,
    });

    if (!result.ok) {
      return fail(result.code, result.message, result.status, { requestId });
    }

    return ok(result, { requestId });
  } catch {
    return fail("internal_error", "Erro ao registrar a decisão de aprovação.", 500, {
      requestId,
    });
  }
}
