/**
 * O relatório do faturamento.
 *
 * ⚠️ A ROTA NÃO SOMA NADA. Quem agrega é `fn_relatorio_financeiro`, no banco, e a
 * razão está escrita no cabeçalho da migration 0244: o PostgREST corta em 1000
 * linhas sem avisar, e somar aqui devolveria um número menor que o verdadeiro,
 * com cara de certo. Nesta mesma base a primeira medição do saldo deu
 * R$ 141.436,00 em vez de R$ 641.103,60.
 *
 * Se um dia alguém quiser "só mais um total", ele entra na função — não num
 * `reduce` deste arquivo.
 *
 * A função é INVOKER, então a RLS continua decidindo o que cada pessoa vê; esta
 * rota resolve a organização do lado confiável (a sessão) e nunca do corpo.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { erroDoPeriodo } from "@/lib/financeiro/gerencial";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Quantos dias um período pode cobrir. */
export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "reports" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const hoje = new Date().toISOString().slice(0, 10);
  const primeiroDoMes = `${hoje.slice(0, 7)}-01`;

  const de = url.searchParams.get("de") ?? primeiroDoMes;
  const ate = url.searchParams.get("ate") ?? hoje;
  const erro = erroDoPeriodo(de, ate);
  if (erro) return fail("validation_failed", erro, 422, { requestId });

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("fn_relatorio_financeiro", {
    p_org: authz.org.orgId,
    p_de: de,
    p_ate: ate,
  });

  if (error) return fail("internal_error", error.message, 500, { requestId });

  // O topo legado é uma soma sem unidade. Antes da 9243, uma instalação
  // sem comandas podia devolver caixa movimentado sem separar as moedas.
  // Mesmo saldo zero pode esconder entradas e saídas em moedas diferentes.
  const blocos = data?.por_moeda;
  const semBlocos = !blocos || typeof blocos !== "object" ||
    Array.isArray(blocos) || Object.keys(blocos).length === 0;
  if (semBlocos && (
    data?.entradas_cents !== 0 || data?.saidas_cents !== 0 || data?.saldo_cents !== 0 ||
    data?.comandas_finalizadas !== 0 || data?.comandas_estornadas !== 0 || data?.faturado_cents !== 0
  )) {
    return fail("internal_error", "Não foi possível separar o faturamento por moeda.", 500, { requestId });
  }

  return ok(data, { requestId });
}
