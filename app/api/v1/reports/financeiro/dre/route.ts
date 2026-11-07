/**
 * DRE Gerencial (Competência ou Caixa, separado por moeda).
 * Toda agregação acontece em `fn_dre_gerencial` (INVOKER).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { dreQuerySchema } from "@/lib/financeiro/gerencial";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const hoje = new Date().toISOString().slice(0, 10);
  const primeiroDoMes = `${hoje.slice(0, 7)}-01`;

  const lido = dreQuerySchema.safeParse({
    de: url.searchParams.get("de") ?? primeiroDoMes,
    ate: url.searchParams.get("ate") ?? hoje,
    regime: url.searchParams.get("regime") ?? "competencia",
  });
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Período inválido.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("fn_dre_gerencial", {
    p_org: authz.org.orgId,
    p_de: lido.data.de,
    p_ate: lido.data.ate,
    p_regime: lido.data.regime,
  });

  if (error) return fail("internal_error", error.message, 500, { requestId });
  return ok(data, { requestId });
}

