/**
 * Um lançamento: pagar, ou apagar enquanto ainda não é dinheiro.
 *
 * ⚠️ PAGO É IMUTÁVEL, e quem garante isso é o TRIGGER
 * `fn_lancamento_pago_e_imutavel`, não esta rota. As checagens aqui existem para
 * a recusa chegar com nome e em português; se alguém contornar a rota, o banco
 * continua recusando.
 *
 * ⚠️ DELETE SÓ DE PENDENTE, e é o mesmo raciocínio do item de comanda aberta: um
 * lançamento pendente ainda não é dinheiro que passou. Depois de pago ele é
 * história, e o caminho de desfazer é um contra-lançamento — nunca o delete.
 *
 * A exclusão avulsa é restrita a pendências manuais sem obrigação vinculada.
 * Vendas, estornos e recorrências conservam o vínculo com a origem.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { conferirContaDoLancamento } from "@/lib/financeiro/conta-do-lancamento";
import { conferirPlanoDoLancamento } from "@/lib/financeiro/plano-do-lancamento";
import { AVISO_OBRIGACAO, lancamentosComObrigacao } from "@/lib/financeiro/vinculos-operacoes";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const CAMPOS_LANCAMENTO = "id, status, origin, amount_cents, direction, account_id, currency, updated_at";

function conflitoDeVersao(requestId: string) {
  return fail(
    "conflict",
    "O lançamento mudou ou não está mais disponível. Confira o caixa antes de continuar.",
    409,
    { requestId },
  );
}

const dataIsoSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida.")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Data inválida.");

const pagarSchema = z.object({
  /** O único caminho de mudança de status: pendente vira pago. Nunca o contrário. */
  pay: z.literal(true),
});

const classificarSchema = z.object({
  account_plan_id: z.string().uuid().nullable().optional(),
  competence_date: dataIsoSchema.nullable().optional(),
  due_date: dataIsoSchema.nullable().optional(),
  supplier_id: z.string().uuid().nullable().optional(),
});

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("agent", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const corpo = await req.json().catch(() => ({}));
  const corpoObj = (typeof corpo === "object" && corpo !== null ? corpo : {}) as Record<
    string,
    unknown
  >;

  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  }
  const supabase = await createClient();

  const { data: atual, error: erroLeitura } = await supabase
    .from("financial_entries")
    .select(CAMPOS_LANCAMENTO)
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();
  if (erroLeitura) {
    return fail("internal_error", "Não foi possível consultar o lançamento.", 500, { requestId });
  }
  if (!atual) return fail("not_found", "Lançamento não encontrado.", 404, { requestId });
  if (atual.origin === "manual" && atual.status !== "paid") {
    const vinculos = await lancamentosComObrigacao(supabase, authz.org.orgId, [id]);
    if (!vinculos)
      return fail("internal_error", "Não foi possível verificar a origem do lançamento.", 500, {
        requestId,
      });
    if (vinculos.has(id)) return fail("conflict", AVISO_OBRIGACAO, 409, { requestId });
  }

  // Esta rota classifica ou dá baixa. A direção vem do lançamento persistido.
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  if ("direction" in corpoObj && corpoObj.direction !== atual.direction) {
    return fail("validation_failed", t("Não é possível trocar a direção de um lançamento."), 422, { requestId });
  }
  if ("pay" in corpoObj && "account_plan_id" in corpoObj) {
    return fail("validation_failed", t("Classifique o lançamento e confirme a baixa em etapas separadas."), 422, { requestId });
  }

  if ("pay" in corpoObj) {
    const lidoPay = pagarSchema.safeParse(corpoObj);
    if (!lidoPay.success) {
      return fail("validation_failed", "Só é possível marcar como pago.", 422, { requestId });
    }
    if (atual.status === "paid") {
      return ok({ id, status: "paid", ja_pago: true }, { requestId });
    }

    if (atual.status !== "pending") return conflitoDeVersao(requestId);

    // Inclusive a recorrência mantém a unidade original após uma mudança de moeda da empresa.
    const recusa = await conferirContaDoLancamento(
      supabase,
      authz.org.orgId,
      atual.account_id,
      atual.currency,
    );
    if (recusa) {
      return fail(recusa.codigo, recusa.mensagem, recusa.codigo === "internal_error" ? 500 : 422, {
        requestId,
      });
    }

    // Só a requisição que efetivamente mudou a pendência deve auditar a baixa.
    const agora = new Date().toISOString();
    const { data: gravado, error } = await supabase
      .from("financial_entries")
      .update({ status: "paid", paid_at: agora, updated_at: agora })
      .eq("id", id)
      .eq("organization_id", authz.org.orgId)
      .eq("status", "pending")
      .eq("origin", atual.origin)
      .eq("account_id", atual.account_id)
      .eq("currency", atual.currency)
      .eq("amount_cents", atual.amount_cents)
      .eq("direction", atual.direction)
      .eq("updated_at", atual.updated_at)
      .select("id")
      .maybeSingle();
    if (error) {
      return fail("internal_error", "Não foi possível pagar o lançamento.", 500, { requestId });
    }
    if (!gravado) {
      const { data: pago, error: erroReleitura } = await supabase
        .from("financial_entries")
        .select("id")
        .eq("id", id)
        .eq("organization_id", authz.org.orgId)
        .eq("status", "paid")
        .eq("origin", atual.origin)
        .eq("account_id", atual.account_id)
        .eq("currency", atual.currency)
        .eq("amount_cents", atual.amount_cents)
        .eq("direction", atual.direction)
        .maybeSingle();
      if (erroReleitura) {
        return fail("internal_error", "Não foi possível confirmar a baixa.", 500, { requestId });
      }
      if (pago) return ok({ id, status: "paid", ja_pago: true }, { requestId });
      return conflitoDeVersao(requestId);
    }

    await audit({
      organizationId: authz.org.orgId,
      actorUserId: authz.user.id,
      action: "financeiro.lancamento_pago",
      resourceType: "financial_entry",
      resourceId: id,
      requestId,
      metadata: { amount_cents: atual.amount_cents, direction: atual.direction },
    });

    return ok({ id, status: "paid" }, { requestId });
  }

  const lidoClassificacao = classificarSchema.safeParse(corpoObj);
  if (!lidoClassificacao.success) {
    return fail(
      "validation_failed",
      lidoClassificacao.error.issues[0]?.message ?? "Dados de classificação inválidos.",
      422,
      { requestId },
    );
  }

  const camposPermitidos = [
    "account_plan_id",
    "competence_date",
    "due_date",
    "supplier_id",
  ] as const;
  const mudancas: Record<string, unknown> = {};
  for (const chave of camposPermitidos) {
    if (chave in corpoObj) {
      mudancas[chave] = lidoClassificacao.data[chave] ?? null;
    }
  }
  if (Object.keys(mudancas).length === 0) {
    return fail("validation_failed", "Informe ao menos um campo de classificação.", 422, {
      requestId,
    });
  }

  const plano = await conferirPlanoDoLancamento(
    supabase, authz.org.orgId, lidoClassificacao.data.account_plan_id, atual.direction,
  );
  if (plano) {
    return fail(plano.codigo, t(plano.mensagem), plano.codigo === "internal_error" ? 500 : 422, { requestId });
  }

  if (typeof mudancas.supplier_id === "string") {
    const { data: fornecedor, error: erroFornecedor } = await supabase
      .from("erp_suppliers")
      .select("id")
      .eq("id", mudancas.supplier_id)
      .eq("organization_id", authz.org.orgId)
      .maybeSingle();
    if (erroFornecedor || !fornecedor) {
      return fail("validation_failed", "Fornecedor inválido para esta organização.", 422, {
        requestId,
      });
    }
  }

  const { data: classificado, error } = await supabase
    .from("financial_entries")
    .update({ ...mudancas, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("direction", atual.direction)
    .eq("organization_id", authz.org.orgId)
    .eq("origin", atual.origin)
    .eq("status", atual.status)
    .eq("updated_at", atual.updated_at)
    .select("id")
    .maybeSingle();
  if (error) {
    if (error.code === "23503") {
      return fail("validation_failed", "Plano de contas ou fornecedor inválido.", 422, {
        requestId,
      });
    }
    return fail("internal_error", "Não foi possível classificar o lançamento.", 500, { requestId });
  }
  if (!classificado) return conflitoDeVersao(requestId);

  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "financeiro.lancamento_classificado",
    resourceType: "financial_entry",
    resourceId: id,
    requestId,
    metadata: {
      campos: Object.keys(mudancas),
      account_plan_id: mudancas.account_plan_id ?? undefined,
    },
  });

  return ok({ id, ...mudancas }, { requestId });
}

export async function DELETE(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("agent", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  }
  const supabase = await createClient();

  const { data: atual, error: erroLeitura } = await supabase
    .from("financial_entries")
    .select(CAMPOS_LANCAMENTO)
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();
  if (erroLeitura) {
    return fail("internal_error", "Não foi possível consultar o lançamento.", 500, { requestId });
  }
  if (!atual) return fail("not_found", "Lançamento não encontrado.", 404, { requestId });
  if (atual.origin === "manual" && atual.status !== "paid") {
    const vinculos = await lancamentosComObrigacao(supabase, authz.org.orgId, [id]);
    if (!vinculos)
      return fail("internal_error", "Não foi possível verificar a origem do lançamento.", 500, {
        requestId,
      });
    if (vinculos.has(id)) return fail("conflict", AVISO_OBRIGACAO, 409, { requestId });
  }

  if (atual.status === "paid") {
    return fail(
      "conflict",
      "Lançamento pago não se apaga. Para desfazer, registre um lançamento contrário.",
      409,
      { requestId },
    );
  }
  if (atual.origin !== "manual") {
    return fail(
      "conflict",
      atual.origin === "recurring"
        ? "Este lançamento é recorrente. Para interromper os próximos, desative a recorrência no catálogo financeiro."
        : atual.origin === "sale"
          ? "Este lançamento veio de uma comanda. Para desfazer, estorne a comanda."
          : atual.origin === "reversal"
            ? "Este lançamento é um estorno. Confira a operação de origem."
            : "Somente lançamentos manuais pendentes podem ser excluídos.",
      409,
      { requestId },
    );
  }

  const { data: removido, error } = await supabase
    .from("financial_entries")
    .delete()
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .eq("status", "pending")
    .eq("origin", "manual")
    .eq("account_id", atual.account_id)
    .eq("currency", atual.currency)
    .eq("direction", atual.direction)
    .eq("amount_cents", atual.amount_cents)
    .eq("updated_at", atual.updated_at)
    .select("id")
    .maybeSingle();
  if (error) {
    return fail("internal_error", "Não foi possível remover o lançamento.", 500, { requestId });
  }
  if (!removido) return conflitoDeVersao(requestId);

  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "financeiro.lancamento_removido",
    resourceType: "financial_entry",
    resourceId: id,
    requestId,
    metadata: { amount_cents: atual.amount_cents },
  });

  return ok({ id, removed: true }, { requestId });
}
