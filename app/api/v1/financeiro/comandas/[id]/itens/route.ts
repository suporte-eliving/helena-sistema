/**
 * Os itens da comanda.
 *
 * ⚠️ A COMISSÃO É RESOLVIDA AQUI, NA INCLUSÃO, e gravada na linha.
 * `fn_finalizar_comanda` não consulta `commission_rules` de propósito: mudar a
 * regra amanhã não pode mexer no que foi combinado ontem. Se este cálculo
 * deixasse de acontecer, o item entraria com 0% e ninguém veria — a comanda
 * fecha, o dinheiro entra, e só falta a comissão de quem atendeu.
 *
 * ⚠️ SÓ COMANDA ABERTA RECEBE ITEM. Depois de finalizada, acrescentar item
 * deixaria o total da venda, o lançamento do financeiro e a comissão já gerada
 * discordando entre si, sem nada reclamar.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { prepararIntencao } from "@/lib/api/intencao-de-escrita";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { requireRole } from "@/lib/auth/require-role";
import { itemSchema, totalDoItem } from "@/lib/financeiro/comanda";
import { percentualDoItem } from "@/lib/financeiro/comissao-do-item";
import { produtoLocal, recusaDoProduto } from "@/lib/financeiro/produto-da-comanda";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  // #1907 item 4 — comanda é MÓDULO DE TABELA: sem `modulos_instalados` a
  // linha ativa as cinco tabelas não existem e a rota não existe. 404,
  // mesmo molde da cobrança desligada (falha fechada, dois lados).
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "financeiro"))) return fail("not_found", "Not found", 404, { requestId });
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("agent", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const lido = itemSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "corpo inválido", 422, {
      requestId,
    });
  }

  const produtoId = lido.data.product_id;
  if (produtoId) {
    const gestor = await requireRole("manager", { requestId, resource: "catalog_products", allowPlatformAdmin: false });
    if (!gestor.ok) return gestor.response;
    if (gestor.user.support || gestor.user.id !== authz.user.id) {
      return fail("forbidden", "Entre como gestor desta empresa para operar produtos na comanda.", 403, { requestId });
    }
    if (gestor.org.orgId !== authz.org.orgId || req.headers.get(HEADER_ORG_DA_ABA) !== gestor.org.orgId) {
      return fail("org_divergente", "Esta aba está numa organização diferente da sessão. Recarregar?", 409, { requestId });
    }
  }
  const { id } = await ctx.params;
  const supabase = await createClient();
  const org = authz.org.orgId;

  const { data: comanda, error: erroLeitura } = await supabase
    .from("sales")
    .select("id, status, number, currency, attendant_user_id, calendar_appointments(owner_user_id)")
    .eq("id", id)
    .eq("organization_id", org)
    .maybeSingle();
  if (erroLeitura) return fail("internal_error", "Não foi possível consultar a comanda.", 500, { requestId });
  if (!comanda) return fail("not_found", "Comanda não encontrada.", 404, { requestId });
  if (comanda.status !== "open") {
    return fail("conflict", "Só comanda aberta recebe item.", 409, { requestId });
  }

  // Sem atendente no corpo, vale o dono do agendamento da comanda e, sem ele, o
  // da comanda (quem a abriu). Item sem atendente não gera comissão em
  // `fn_finalizar_comanda`, e a tela do balcão não o manda. O dono vem antes de
  // quem abriu porque a recepção abre a comanda do serviço que outro prestou.
  const intencao = await prepararIntencao({
    req, db: supabase, organizationId: authz.org.orgId, actorId: authz.user.id, requestId,
    endpoint: "POST /api/v1/financeiro/comandas/[id]/itens", corpo: lido.data, alvo: id,
    reler: (registro) => supabase.from("sale_items").select("id, product_id, product_controls_stock, description, quantity, unit_price_cents, discount_cents, total_cents, commission_percent")
      .eq("organization_id", authz.org.orgId).eq("id", registro)
      .eq("sale_id", id)
      .maybeSingle(),
  });
  if ("resposta" in intencao) return intencao.resposta;

  // A confirmação de uma intenção antiga pode ser relida mesmo após a venda
  // da última unidade. Uma inclusão nova deve validar a seleção antes de reservar.
  if (produtoId) {
    const { data: produto, error: falha } = await supabase.from("catalog_products")
      .select("id, codigo, nome, ativo, origem, preco_cents, moeda, controla_estoque, quantidade")
      .eq("organization_id", org).eq("id", produtoId).maybeSingle();
    if (falha) return fail("internal_error", "Não foi possível consultar o catálogo.", 500, { requestId });
    const erro = !produto || produto.id !== produtoId ? "produto_invalido"
      : produto.moeda !== comanda.currency ? "produto_moeda_divergente"
      : !produtoLocal(produto, comanda.currency) ? "produto_invalido"
      : produto.preco_cents !== lido.data.unit_price_cents || produto.nome !== lido.data.description ||
        produto.controla_estoque !== lido.data.product_controls_stock ? "produto_desatualizado"
      : produto.controla_estoque && produto.quantidade < lido.data.quantity ? "produto_sem_estoque" : null;
    if (erro) {
      const recusa = recusaDoProduto(erro)!;
      return fail(recusa.code, recusa.texto, recusa.status, { requestId });
    }
  }

  const agendamento = Array.isArray(comanda.calendar_appointments)
    ? comanda.calendar_appointments[0]
    : comanda.calendar_appointments;
  const atendente =
    lido.data.attendant_user_id ?? agendamento?.owner_user_id ?? comanda.attendant_user_id ?? null;

  const percent = await percentualDoItem(supabase, org, {
    attendantUserId: atendente,
    eventTypeId: lido.data.event_type_id ?? null,
  });

  const total = totalDoItem({
    quantidade: lido.data.quantity,
    precoUnitarioCents: lido.data.unit_price_cents,
    descontoCents: lido.data.discount_cents,
  });

  const bloqueio = await intencao.reservar();
  if (bloqueio) return bloqueio;

  const { data, error } = await supabase
    .from("sale_items")
    .insert({
      organization_id: org,
      sale_id: id,
      ...(produtoId ? { product_id: produtoId, product_controls_stock: lido.data.product_controls_stock } : {}),
      event_type_id: lido.data.event_type_id ?? null,
      description: lido.data.description,
      attendant_user_id: atendente,
      quantity: lido.data.quantity,
      unit_price_cents: lido.data.unit_price_cents,
      discount_cents: lido.data.discount_cents,
      total_cents: total,
      commission_percent: percent,
    })
    .select("id, product_id, product_controls_stock, description, quantity, unit_price_cents, discount_cents, total_cents, commission_percent")
    .single();

  const recusa = error && recusaDoProduto(error.message);
  if (recusa) return fail(recusa.code, recusa.texto, recusa.status, { requestId });
  if (error?.message === "comanda_fechada") {
    return fail("conflict", "A comanda já foi fechada e não aceita alterações nos itens.", 409, { requestId });
  }
  if (error) return fail("internal_error", "Não foi possível confirmar a alteração do item.", 500, { requestId });

  if (!data?.id || (produtoId && (data.product_id !== produtoId ||
      data.product_controls_stock !== lido.data.product_controls_stock ||
      data.quantity !== lido.data.quantity || data.total_cents !== total))) {
    return fail("idempotency_in_progress", "Não foi possível confirmar a inclusão. Confira os itens da comanda antes de repetir.", 409, { requestId });
  }
  await intencao.confirmar(data.id);
  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "comanda.item_incluido",
    resourceType: "sale",
    resourceId: id,
    requestId,
    metadata: {
      number: comanda.number, item_id: data.id, total_cents: total, commission_percent: percent,
      ...(produtoId ? { product_id: produtoId, quantity: lido.data.quantity } : {}),
    },
  });

  return ok(data, { requestId });
}
