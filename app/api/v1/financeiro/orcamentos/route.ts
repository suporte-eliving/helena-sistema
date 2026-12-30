/**
 * Metas de orçamento mensal por plano de contas (`financial_budgets`).
 *
 * Regras inegociáveis:
 * - Client de sessão (`createClient()`): a RLS garante leitura `viewer+` e escrita `manager+`.
 * - `currency` e `organization_id` NUNCA vêm do corpo (#3379): o servidor resolve ambos.
 * - `audit()` NUNCA grava `notes` em texto livre (`api_audit_log` é imutável/append-only).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { moedaConfirmadaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import {
  copiarOrcamentoSchema,
  orcadoVsRealizadoQuerySchema,
  orcamentoUpsertSchema,
} from "@/lib/financeiro/gerencial";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const hoje = new Date().toISOString().slice(0, 7);
  const lido = orcadoVsRealizadoQuerySchema.safeParse({
    mes: url.searchParams.get("mes") ?? hoje,
  });
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Mês inválido.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("financial_budgets")
    .select(
      "id, account_plan_id, period_month, currency, budget_cents, owner_user_id, notes, created_at, updated_at",
    )
    .eq("organization_id", authz.org.orgId)
    .eq("period_month", lido.data.mes)
    .order("created_at", { ascending: true })
    .limit(500);

  if (error) return fail("internal_error", error.message, 500, { requestId });
  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const lido = orcamentoUpsertSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Dados inválidos.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const moeda = await moedaConfirmadaDaOrganizacao(supabase, authz.org.orgId);
  if (!moeda) {
    return fail("internal_error", "Não foi possível confirmar a moeda da organização.", 500, { requestId });
  }
  // A condição só detecta uma tela desatualizada. Quem define a moeda é a organização.
  const esperada = req.headers.get("X-Orcamento-Moeda-Esperada");
  if (esperada !== null && esperada !== moeda) {
    return fail("conflict", "A moeda da organização mudou. Atualize a página.", 409, { requestId });
  }

  const { data, error } = await supabase
    .from("financial_budgets")
    .upsert(
      {
        organization_id: authz.org.orgId,
        account_plan_id: lido.data.account_plan_id,
        period_month: lido.data.period_month,
        currency: moeda,
        budget_cents: lido.data.budget_cents,
        owner_user_id: authz.user.id,
        // O upsert só atualiza as colunas enviadas. Alterar o valor não deve apagar a nota.
        ...(lido.data.notes === undefined ? {} : { notes: lido.data.notes }),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,account_plan_id,period_month,currency" },
    )
    .select("id, account_plan_id, period_month, currency, budget_cents")
    .single();

  if (error) {
    if (error.code === "23503") {
      return fail("validation_failed", "Plano de contas inválido nesta organização.", 422, {
        requestId,
      });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }
  if (
    typeof data?.id !== "string" ||
    !data.id.trim() ||
    data.account_plan_id !== lido.data.account_plan_id ||
    data.period_month !== lido.data.period_month ||
    data.currency !== moeda ||
    data.budget_cents !== lido.data.budget_cents
  ) {
    return fail("internal_error", "Não foi possível confirmar a meta gravada.", 500, { requestId });
  }

  await audit({
    action: "financeiro.orcamento_definido",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "financial_budget",
    resourceId: data.id,
    requestId,
    metadata: {
      account_plan_id: lido.data.account_plan_id,
      period_month: lido.data.period_month,
      budget_cents: lido.data.budget_cents,
      notes_informado: Boolean(lido.data.notes),
      notes_chars: lido.data.notes?.length ?? 0,
    },
  });

  return ok(data, { requestId });
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const lido = copiarOrcamentoSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Dados inválidos.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  // O servidor local devolve no máximo 1.000 linhas. Só gravar um lote completo,
  // com uma leitura de origem e um único upsert, sem sobrescrever o destino.
  const limite = 1_000;
  const { data: origem, error: erroLeitura, count: total } = await supabase
    .from("financial_budgets")
    .select("id, account_plan_id, currency, budget_cents, notes", { count: "exact" })
    .eq("organization_id", authz.org.orgId)
    .eq("period_month", lido.data.from_month)
    .order("id")
    .limit(limite);

  if (erroLeitura) return fail("internal_error", erroLeitura.message, 500, { requestId });
  if (total !== null && total > limite) {
    return fail("validation_failed", "A cópia aceita até 1.000 metas por mês.", 422, { requestId });
  }
  if (!origem || total == null || origem.length !== total) {
    return fail("internal_error", "Não foi possível conferir todas as metas de origem.", 500, {
      requestId,
    });
  }
  const recibo = { ...lido.data, total_origem: total };
  if (total === 0) return ok({ ...recibo, copiados: 0 }, { requestId });

  const chave = (linha: { account_plan_id: string; currency: string }) =>
    `${linha.account_plan_id}:${linha.currency}`;
  const esperadas = new Map(origem.map((item) => [chave(item), item.budget_cents] as const));
  if (esperadas.size !== total || new Set(origem.map((item) => item.id)).size !== total) {
    return fail("internal_error", "A origem contém metas repetidas.", 500, { requestId });
  }

  const linhas = origem.map((item) => ({
    organization_id: authz.org.orgId,
    account_plan_id: item.account_plan_id,
    period_month: lido.data.to_month,
    currency: item.currency,
    budget_cents: item.budget_cents,
    owner_user_id: authz.user.id,
    notes: item.notes,
  }));

  const { data: inseridas, error: erroEscrita, count: copiados } = await supabase
    .from("financial_budgets")
    .upsert(linhas, {
      onConflict: "organization_id,account_plan_id,period_month,currency",
      ignoreDuplicates: true,
      count: "exact",
    })
    .select("id, organization_id, account_plan_id, period_month, currency, budget_cents");

  if (erroEscrita) return fail("internal_error", erroEscrita.message, 500, { requestId });

  // O retorno só inclui as novas metas. Uma resposta parcial não prova sucesso.
  const ids = new Set<string>();
  if (
    !inseridas ||
    copiados == null ||
    inseridas.length !== copiados ||
    copiados > total ||
    !inseridas.every((item) => {
      const k = chave(item);
      if (
        typeof item.id !== "string" ||
        !item.id.trim() ||
        ids.has(item.id) ||
        item.organization_id !== authz.org.orgId ||
        item.period_month !== lido.data.to_month ||
        !esperadas.has(k) ||
        esperadas.get(k) !== item.budget_cents
      ) return false;
      ids.add(item.id);
      esperadas.delete(k);
      return true;
    })
  ) {
    return fail("internal_error", "Não foi possível confirmar a cópia das metas.", 500, { requestId });
  }

  if (copiados > 0) {
    await audit({
      action: "financeiro.orcamento_copiado",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "financial_budget",
      requestId,
      metadata: {
        from_month: lido.data.from_month,
        to_month: lido.data.to_month,
        copiados,
      },
    });
  }

  return ok({ ...recibo, copiados }, { requestId });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const lido = z
    .object({ id: z.string().uuid() })
    .safeParse(await req.json().catch(() => ({})));
  if (!lido.success) return fail("validation_failed", "id inválido.", 422, { requestId });

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("financial_budgets")
    .delete()
    .eq("id", lido.data.id)
    .eq("organization_id", authz.org.orgId)
    .select("id")
    .maybeSingle();

  if (error) return fail("internal_error", error.message, 500, { requestId });
  if (!data) return fail("not_found", "Orçamento não encontrado.", 404, { requestId });

  await audit({
    action: "financeiro.orcamento_removido",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "financial_budget",
    resourceId: lido.data.id,
    requestId,
    metadata: {},
  });

  return ok({ id: lido.data.id, removed: true }, { requestId });
}

