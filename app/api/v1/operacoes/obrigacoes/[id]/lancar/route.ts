import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { lancarObrigacaoSchema } from "@/lib/operacoes/schemas";
import { createClient } from "@/lib/supabase/server";

import {
  MENSAGEM_MODULO_DESLIGADO,
  erroTabelaModuloAusente,
  exigirModuloOperacoesAtivo,
} from "../../../_shared";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const idSchema = z.string().uuid("Identificador da obrigação inválido.");

export async function POST(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const bloqueioModulo = await exigirModuloOperacoesAtivo(requestId);
  if (bloqueioModulo) return bloqueioModulo;

  const { id } = await ctx.params;
  const idValidado = idSchema.safeParse(id);
  if (!idValidado.success) {
    return fail("validation_failed", "Identificador da obrigação inválido.", 422, { requestId });
  }
  const obligationId = idValidado.data;

  const authz = await requireRole("manager", { requestId, resource: "erp_tax_obligations" });
  if (!authz.ok) return authz.response;

  const parsed = lancarObrigacaoSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados inválidos para lançamento no caixa.",
      422,
      { requestId },
    );
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("fn_erp_obrigacao_provisionar_ou_pagar", {
    p_org: authz.org.orgId,
    p_obligation_id: idValidado.data,
    p_account_id: parsed.data.account_id,
    p_pagar_agora: parsed.data.pagar_agora,
  });

  if (error) {
    if (erroTabelaModuloAusente(error) || error.message === "modulo_nao_instalado") {
      return fail("module_not_installed", MENSAGEM_MODULO_DESLIGADO, 409, { requestId });
    }
    if (error.message === "moeda_obrigacao_divergente") {
      return fail("validation_failed", "Selecione uma conta na moeda da obrigação.", 422, {
        requestId,
      });
    }
    if (error.message === "vinculo_financeiro_inconsistente") {
      return fail("conflict", "Confira o lançamento vinculado no caixa antes de continuar.", 409, {
        requestId,
      });
    }
    if (error.message === "operacoes_forbidden") {
      return fail("forbidden_role", "Papel insuficiente para lançar no caixa.", 403, {
        requestId,
      });
    }
    if (error.message === "obrigacao_nao_encontrada") {
      return fail("not_found", "Obrigação fiscal não encontrada.", 404, { requestId });
    }
    if (
      error.message === "conta_financeira_invalida" ||
      error.message === "plano_de_contas_invalido" ||
      error.message === "obrigacao_cancelada" ||
      error.message === "valor_obrigacao_invalido"
    ) {
      return fail("validation_failed", "Conta, plano ou obrigação inválida para lançamento.", 422, {
        requestId,
      });
    }
    return fail("internal_error", "Não foi possível lançar a obrigação no caixa.", 500, {
      requestId,
    });
  }

  const resultado = (data ?? {}) as {
    obligation_id?: string;
    financial_entry_id?: string;
    status?: string;
  };

  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "operacoes.tax_obligation_settled",
    resourceType: "erp_tax_obligations",
    resourceId: obligationId,
    requestId,
    metadata: {
      pagar_agora: parsed.data.pagar_agora,
      financial_entry_id: resultado.financial_entry_id ?? null,
      status: resultado.status ?? null,
    },
  });

  return ok(data, { requestId });
}
