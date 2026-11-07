/**
 * Fluxo de Caixa Projetado (30 / 60 / 90 dias), separado por moeda e sem dupla
 * contagem entre recorrências futuras e lançamentos pendentes já materializados.
 * Toda agregação acontece em `fn_fluxo_caixa_projetado` (INVOKER).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { fluxoProjetadoQuerySchema } from "@/lib/financeiro/gerencial";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const lido = fluxoProjetadoQuerySchema.safeParse({
    dias: url.searchParams.get("dias") ?? "30",
  });
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Horizonte inválido.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("fn_fluxo_caixa_projetado", {
    p_org: authz.org.orgId,
    p_dias: lido.data.dias,
  });

  if (error) return fail("internal_error", error.message, 500, { requestId });
  return ok(data, { requestId });
}

