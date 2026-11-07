/**
 * Relatório Orçado × Realizado mensal por plano de contas, separado por moeda.
 * Toda agregação acontece em `fn_orcado_vs_realizado` (INVOKER).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { orcadoVsRealizadoQuerySchema } from "@/lib/financeiro/gerencial";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const mesPadrao = new Date().toISOString().slice(0, 7);

  const lido = orcadoVsRealizadoQuerySchema.safeParse({
    mes: url.searchParams.get("mes") ?? mesPadrao,
  });
  if (!lido.success) {
    return fail(
      "validation_failed",
      lido.error.issues[0]?.message ?? "Competência inválida.",
      422,
      { requestId },
    );
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("fn_orcado_vs_realizado", {
    p_org: authz.org.orgId,
    p_mes: lido.data.mes,
  });

  if (error) return fail("internal_error", error.message, 500, { requestId });
  return ok(data, { requestId });
}

