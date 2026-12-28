/**
 * Tools MCP — Maestro: Comandas, Honorários Advocatícios, Operações ERP e Holding (7 tools).
 *
 * Operadas exclusivamente por gestores e administradores humanos (`requiresRole: "manager"` ou `"admin"`,
 * `apenasHumano: true` no catálogo). Toda leitura e escrita respeita o isolamento multi-tenant
 * (`organization_id = ctx.organizationId`), checa módulos opcionais e grava auditoria estruturada.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { totalDoItem } from "@/lib/financeiro/comanda";
import { percentualDoItem } from "@/lib/financeiro/comissao-do-item";
import {
  consolidarEmpresasHolding,
  type EmpresaConsolidadaItem,
} from "@/lib/holding/consolidado";
import { moduloLigado } from "@/lib/instalacao/modulos";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";
import {
  ENTIDADES_OPERACOES,
  calcularFaixaDeAtencaoOperacional,
} from "@/lib/operacoes/schemas";

const DATA_ISO_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function dataIsoValida(valor: string): boolean {
  if (!DATA_ISO_REGEX.test(valor)) return false;
  const dt = new Date(`${valor}T00:00:00.000Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === valor;
}

function hojeIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function primeiroDiaDoMesUtc(): string {
  return `${hojeIsoUtc().slice(0, 7)}-01`;
}

function atorDoContexto(ctx: McpContext): {
  actorUserId: string | null;
  actorApiTokenId: string | undefined;
} {
  return {
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    actorApiTokenId:
      (ctx.apiTokenId || (ctx.actor.type === "api_token" ? ctx.actor.id : undefined)) || undefined,
  };
}

function erroTabelaModuloAusente(error: { code?: string } | null): boolean {
  return (
    error?.code === "42P01" ||
    error?.code === "PGRST205" ||
    error?.code === "42883" ||
    error?.code === "PGRST202"
  );
}

function slugDaHolding(nome: string): string {
  const base = nome
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${base || "holding"}-${randomUUID().slice(0, 8)}`;
}

// ─── 1. crm_list_comandas_and_orders ─────────────────────────────────────────

const listComandasAndOrdersShape = {
  sale_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID de uma comanda específica para consultar itens e detalhes."),
  status: z
    .enum(["open", "finalized", "cancelled"])
    .optional()
    .describe("Filtra comandas pelo status ('open', 'finalized' ou 'cancelled')."),
  contact_id: z
    .string()
    .uuid()
    .optional()
    .describe("Filtra comandas e pedidos vinculados a um cliente específico."),
  from_date: z
    .string()
    .regex(DATA_ISO_REGEX, "Use YYYY-MM-DD.")
    .optional()
    .describe("Filtra comandas/pedidos a partir desta data inicial (YYYY-MM-DD)."),
  to_date: z
    .string()
    .regex(DATA_ISO_REGEX, "Use YYYY-MM-DD.")
    .optional()
    .describe("Filtra comandas/pedidos até esta data final (YYYY-MM-DD)."),
  limit: z.number().int().min(1).max(200).default(50).describe("Máximo de comandas retornadas."),
};

export const crmListComandasAndOrders: McpToolDefinition<typeof listComandasAndOrdersShape> = {
  name: "crm_list_comandas_and_orders",
  description:
    "Consulta comandas/pedidos internos da organização (sales + sale_items) e pedidos sincronizados de e-commerce (orders), filtrando por status, cliente, período ou comanda específica.",
  inputSchema: listComandasAndOrdersShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    if (input.from_date && !dataIsoValida(input.from_date)) {
      throw new ApiError(422, "validation_failed", { field: "from_date" }, ctx.requestId, "from_date inválido. Use YYYY-MM-DD.");
    }
    if (input.to_date && !dataIsoValida(input.to_date)) {
      throw new ApiError(422, "validation_failed", { field: "to_date" }, ctx.requestId, "to_date inválido. Use YYYY-MM-DD.");
    }

    let comandasHabilitadas = await moduloLigado(ctx.supabase, "financeiro");
    let comandas: Array<Record<string, unknown>> = [];

    if (comandasHabilitadas) {
      let queryComandas = ctx.supabase
        .from("sales")
        .select(
          "id, number, status, contact_id, attendant_user_id, appointment_id, discount_cents, total_cents, currency, payment_method_id, notes, finalized_at, cancelled_at, reversed_at, created_at, sale_items!sale_items_sale_id_fkey(id, description, quantity, unit_price_cents, discount_cents, total_cents, commission_percent, attendant_user_id, event_type_id)",
        )
        .eq("organization_id", ctx.organizationId)
        .order("number", { ascending: false })
        .limit(input.limit);

      if (input.sale_id) queryComandas = queryComandas.eq("id", input.sale_id);
      if (input.status) queryComandas = queryComandas.eq("status", input.status);
      if (input.contact_id) queryComandas = queryComandas.eq("contact_id", input.contact_id);
      if (input.from_date) queryComandas = queryComandas.gte("created_at", `${input.from_date}T00:00:00.000Z`);
      if (input.to_date) queryComandas = queryComandas.lte("created_at", `${input.to_date}T23:59:59.999Z`);

      const { data: vendas, error } = await queryComandas;
      if (error) {
        if (erroTabelaModuloAusente(error)) {
          comandasHabilitadas = false;
        } else {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
        }
      } else {
        comandas = (vendas ?? []).map((c) => {
          const itens = (c.sale_items ?? []) as Array<{ total_cents: number }>;
          const soma = itens.reduce((acc, i) => acc + Number(i.total_cents), 0);
          return {
            ...c,
            total_cents:
              c.status === "open" ? Math.max(soma - Number(c.discount_cents ?? 0), 0) : c.total_cents,
          };
        });
      }
    }

    let ecommerceOrders: unknown[] = [];
    if (!input.sale_id) {
      let qOrders = ctx.supabase
        .from("orders")
        .select(
          "id, contact_id, external_id, external_provider, status, fulfillment_status, currency, total_cents, payment_method, tracking_code, ordered_at, created_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("is_anonymized", false)
        .order("ordered_at", { ascending: false })
        .limit(Math.min(input.limit, 50));

      if (input.contact_id) qOrders = qOrders.eq("contact_id", input.contact_id);
      if (input.from_date) qOrders = qOrders.gte("ordered_at", `${input.from_date}T00:00:00.000Z`);
      if (input.to_date) qOrders = qOrders.lte("ordered_at", `${input.to_date}T23:59:59.999Z`);

      const ordersRes = await qOrders;
      if (ordersRes.error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, ordersRes.error.message);
      }
      ecommerceOrders = ordersRes.data ?? [];
    }

    return {
      comandas_module_enabled: comandasHabilitadas,
      comandas,
      total_comandas: comandas.length,
      ecommerce_orders: ecommerceOrders,
    };
  },
};

// ─── 2. crm_manage_comanda ───────────────────────────────────────────────────

const manageComandaShape = {
  action: z
    .enum(["open", "add_item", "remove_item", "update", "cancel", "finalize"])
    .describe("Operação na comanda: abrir, incluir item, remover item, atualizar desconto/notas, cancelar ou finalizar."),
  sale_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da comanda (obrigatório em todas as ações exceto 'open')."),
  item_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do item da comanda (obrigatório em 'remove_item')."),
  contact_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID do cliente da comanda (em 'open')."),
  appointment_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID do agendamento vinculado à comanda (em 'open')."),
  notes: z.string().max(2000).nullable().optional().describe("Observações da comanda."),
  discount_cents: z
    .number()
    .int()
    .min(0)
    .max(100_000_000)
    .optional()
    .describe("Desconto em centavos (no item em 'add_item', ou na comanda inteira em 'update')."),
  description: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Descrição do item/serviço (obrigatório em 'add_item')."),
  quantity: z
    .number()
    .int()
    .min(1)
    .max(999)
    .optional()
    .describe("Quantidade do item em 'add_item' (padrão 1)."),
  unit_price_cents: z
    .number()
    .int()
    .min(0)
    .max(100_000_000)
    .optional()
    .describe("Preço unitário em centavos em 'add_item'."),
  event_type_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Tipo de serviço da agenda associado ao item em 'add_item'."),
  attendant_user_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Usuário atendente responsável pelo item em 'add_item'."),
  payment_method_id: z
    .string()
    .uuid()
    .optional()
    .describe("Forma de pagamento ativa com conta vinculada (obrigatório em 'finalize')."),
  loyalty_points: z
    .number()
    .int()
    .min(0)
    .max(10_000)
    .optional()
    .describe("Pontos de fidelidade opcionais concedidos na finalização."),
};

export const crmManageComanda: McpToolDefinition<typeof manageComandaShape> = {
  name: "crm_manage_comanda",
  description:
    "Abre comanda em sales, adiciona ou remove itens em sale_items (calculando comissão), altera desconto/notas, cancela ou finaliza comanda gerando entrada no caixa e comissões.",
  inputSchema: manageComandaShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (!(await moduloLigado(ctx.supabase, "financeiro"))) {
      return { error: "O módulo financeiro (comandas) não está instalado ou habilitado." };
    }

    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (input.action === "open") {
      if (input.contact_id) {
        const { data: contato } = await ctx.supabase
          .from("contacts")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.contact_id)
          .maybeSingle();
        if (!contato) return { error: "Contato não encontrado nesta organização." };
      }

      if (input.appointment_id) {
        const { data: ag } = await ctx.supabase
          .from("calendar_appointments")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.appointment_id)
          .maybeSingle();
        if (!ag) return { error: "Agendamento não encontrado nesta organização." };

        const { data: existente } = await ctx.supabase
          .from("sales")
          .select("id, number, status, currency")
          .eq("organization_id", ctx.organizationId)
          .eq("appointment_id", input.appointment_id)
          .neq("status", "cancelled")
          .maybeSingle();
        if (existente) {
          return { action: "already_open", comanda: existente };
        }
      }

      const { data: numero, error: erroNumero } = await ctx.supabase.rpc(
        "fn_proximo_numero_de_comanda",
        { p_org: ctx.organizationId },
      );
      if (erroNumero) {
        if (erroTabelaModuloAusente(erroNumero)) {
          return { error: "As tabelas/funções de comanda não estão instaladas." };
        }
        throw new Error(`crm_manage_comanda (seq): ${erroNumero.message}`);
      }

      const moeda = await moedaDaOrganizacao(ctx.supabase, ctx.organizationId);
      const { data: aberta, error } = await ctx.supabase
        .from("sales")
        .insert({
          organization_id: ctx.organizationId,
          number: numero as number,
          contact_id: input.contact_id ?? null,
          appointment_id: input.appointment_id ?? null,
          attendant_user_id: actorUserId,
          created_by_user_id: actorUserId,
          notes: input.notes ?? null,
          currency: moeda,
        })
        .select("id, number, status, currency, contact_id, appointment_id, created_at")
        .single();

      if (error) {
        if (error.code === "23505") return { error: "Esta comanda já foi aberta." };
        throw new Error(`crm_manage_comanda (open): ${error.message}`);
      }

      void audit({
        action: "comanda.aberta",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "sale",
        resourceId: aberta.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { number: aberta.number, appointment_id: aberta.appointment_id },
      });

      return { action: "opened", comanda: aberta };
    }

    if (!input.sale_id) {
      return { error: "Informe sale_id para operar numa comanda existente." };
    }

    const { data: comanda, error: erroComanda } = await ctx.supabase
      .from("sales")
      .select(
        "id, number, status, contact_id, attendant_user_id, appointment_id, discount_cents, total_cents, currency, calendar_appointments!sales_appointment_id_fkey(owner_user_id)",
      )
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.sale_id)
      .maybeSingle();

    if (erroComanda) throw new Error(`crm_manage_comanda: ${erroComanda.message}`);
    if (!comanda) return { error: "Comanda não encontrada nesta organização." };

    if (input.action === "add_item") {
      if (comanda.status !== "open") {
        return { error: "Só comanda aberta pode receber novos itens." };
      }
      if (!input.description || input.unit_price_cents === undefined) {
        return { error: "Para incluir item, informe description e unit_price_cents." };
      }

      const ag = Array.isArray(comanda.calendar_appointments)
        ? comanda.calendar_appointments[0]
        : comanda.calendar_appointments;
      const atendente =
        input.attendant_user_id ?? ag?.owner_user_id ?? comanda.attendant_user_id ?? null;
      const quantidade = input.quantity ?? 1;
      const descontoItem = input.discount_cents ?? 0;

      const percent = await percentualDoItem(ctx.supabase, ctx.organizationId, {
        attendantUserId: atendente,
        eventTypeId: input.event_type_id ?? null,
      });

      const total = totalDoItem({
        quantidade,
        precoUnitarioCents: input.unit_price_cents,
        descontoCents: descontoItem,
      });

      const { data: itemCriado, error } = await ctx.supabase
        .from("sale_items")
        .insert({
          organization_id: ctx.organizationId,
          sale_id: comanda.id,
          event_type_id: input.event_type_id ?? null,
          description: input.description,
          attendant_user_id: atendente,
          quantity: quantidade,
          unit_price_cents: input.unit_price_cents,
          discount_cents: descontoItem,
          total_cents: total,
          commission_percent: percent,
        })
        .select(
          "id, description, quantity, unit_price_cents, discount_cents, total_cents, commission_percent",
        )
        .single();

      if (error) throw new Error(`crm_manage_comanda (add_item): ${error.message}`);

      void audit({
        action: "comanda.item_incluido",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "sale",
        resourceId: comanda.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: {
          number: comanda.number,
          item_id: itemCriado.id,
          total_cents: total,
          commission_percent: percent,
        },
      });

      return { action: "item_added", sale_id: comanda.id, item: itemCriado };
    }

    if (input.action === "remove_item") {
      if (comanda.status !== "open") {
        return { error: "Só é possível remover itens de uma comanda aberta." };
      }
      if (!input.item_id) {
        return { error: "Informe item_id para remover um item da comanda." };
      }

      const { data: removido, error } = await ctx.supabase
        .from("sale_items")
        .delete()
        .eq("organization_id", ctx.organizationId)
        .eq("sale_id", comanda.id)
        .eq("id", input.item_id)
        .select("id, description, total_cents")
        .maybeSingle();

      if (error) throw new Error(`crm_manage_comanda (remove_item): ${error.message}`);
      if (!removido) return { error: "Item não encontrado nesta comanda." };

      void audit({
        action: "comanda.item_removido",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "sale",
        resourceId: comanda.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { number: comanda.number, item_id: removido.id },
      });

      return { action: "item_removed", sale_id: comanda.id, removed_item: removido };
    }

    if (input.action === "update" || input.action === "cancel") {
      if (comanda.status !== "open") {
        return { error: "Só comanda aberta pode ser alterada ou cancelada." };
      }

      if (input.action === "cancel") {
        const agoraIso = new Date().toISOString();
        const { data: cancelada, error } = await ctx.supabase
          .from("sales")
          .update({ status: "cancelled", cancelled_at: agoraIso, updated_at: agoraIso })
          .eq("organization_id", ctx.organizationId)
          .eq("id", comanda.id)
          .eq("status", "open")
          .select("id, number, status, cancelled_at")
          .maybeSingle();

        if (error) throw new Error(`crm_manage_comanda (cancel): ${error.message}`);
        if (!cancelada) return { error: "Comanda não pôde ser cancelada (estado alterado)." };

        void audit({
          action: "comanda.cancelada",
          actorUserId,
          actorApiTokenId,
          organizationId: ctx.organizationId,
          resourceType: "sale",
          resourceId: comanda.id,
          requestId: ctx.requestId,
          bypassedRls: true,
          metadata: { number: comanda.number },
        });

        return { action: "cancelled", comanda: cancelada };
      }

      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (input.discount_cents !== undefined) patch.discount_cents = input.discount_cents;
      if (input.notes !== undefined) patch.notes = input.notes;

      const { data: alterada, error } = await ctx.supabase
        .from("sales")
        .update(patch)
        .eq("organization_id", ctx.organizationId)
        .eq("id", comanda.id)
        .eq("status", "open")
        .select("id, number, status, discount_cents, notes")
        .maybeSingle();

      if (error) throw new Error(`crm_manage_comanda (update): ${error.message}`);
      if (!alterada) return { error: "Comanda não está mais aberta." };

      void audit({
        action: "comanda.alterada",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "sale",
        resourceId: comanda.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { number: comanda.number, discount_cents: alterada.discount_cents },
      });

      return { action: "updated", comanda: alterada };
    }

    // finalize (espelha fielmente fn_finalizar_comanda para execução com service role filtrada por org)
    if (comanda.status === "finalized") {
      return {
        action: "finalized",
        sale_id: comanda.id,
        total_cents: comanda.total_cents,
        ja_finalizada: true,
      };
    }
    if (comanda.status === "cancelled") {
      return { error: "Comanda cancelada não pode ser finalizada." };
    }
    if (!input.payment_method_id) {
      return { error: "Informe payment_method_id para finalizar a comanda." };
    }

    const { data: forma } = await ctx.supabase
      .from("payment_methods")
      .select("id, account_id, is_active")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.payment_method_id)
      .maybeSingle();

    if (!forma || !forma.is_active) {
      return { error: "Forma de pagamento inválida ou inativa nesta organização." };
    }
    if (!forma.account_id) {
      return {
        error: "A forma de pagamento escolhida não possui conta financeira vinculada.",
      };
    }

    const { data: itensDaComanda, error: erroItens } = await ctx.supabase
      .from("sale_items")
      .select("id, total_cents, attendant_user_id, commission_percent")
      .eq("organization_id", ctx.organizationId)
      .eq("sale_id", comanda.id);

    if (erroItens) throw new Error(`crm_manage_comanda (items): ${erroItens.message}`);
    const listaItens = itensDaComanda ?? [];
    if (listaItens.length === 0) {
      return { error: "Adicione pelo menos um item antes de finalizar a comanda." };
    }

    const somaItens = listaItens.reduce((acc, it) => acc + Number(it.total_cents ?? 0), 0);
    const totalLiquido = Math.max(somaItens - Number(comanda.discount_cents ?? 0), 0);
    const agoraIso = new Date().toISOString();
    const hoje = agoraIso.slice(0, 10);

    const { data: travada, error: erroTrava } = await ctx.supabase
      .from("sales")
      .update({
        status: "finalized",
        finalized_at: agoraIso,
        payment_method_id: forma.id,
        total_cents: totalLiquido,
        updated_at: agoraIso,
      })
      .eq("organization_id", ctx.organizationId)
      .eq("id", comanda.id)
      .eq("status", "open")
      .select("id, number, total_cents, currency")
      .maybeSingle();

    if (erroTrava) throw new Error(`crm_manage_comanda (finalize): ${erroTrava.message}`);
    if (!travada) {
      return { error: "O estado da comanda mudou durante a finalização." };
    }

    const comissoes = listaItens
      .filter((it) => it.attendant_user_id !== null)
      .map((it) => ({
        organization_id: ctx.organizationId,
        sale_item_id: it.id,
        attendant_user_id: it.attendant_user_id as string,
        percent: Number(it.commission_percent ?? 0),
        amount_cents: Math.floor(
          (Number(it.total_cents ?? 0) * Number(it.commission_percent ?? 0)) / 100,
        ),
      }));

    if (comissoes.length > 0) {
      await ctx.supabase
        .from("commissions")
        .upsert(comissoes, { onConflict: "sale_item_id", ignoreDuplicates: true });
    }

    let entryId: string | null = null;
    if (totalLiquido > 0) {
      const { data: planoPadrao } = await ctx.supabase
        .from("account_plans")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("direction", "in")
        .eq("is_active", true)
        .order("code", { ascending: true })
        .limit(1)
        .maybeSingle();

      const { data: lancamento, error: erroLanc } = await ctx.supabase
        .from("financial_entries")
        .insert({
          organization_id: ctx.organizationId,
          account_id: forma.account_id,
          account_plan_id: planoPadrao?.id ?? null,
          sale_id: comanda.id,
          direction: "in",
          amount_cents: totalLiquido,
          currency: comanda.currency,
          description: `Comanda #${comanda.number}`,
          entry_date: hoje,
          competence_date: hoje,
          due_date: hoje,
          status: "paid",
          paid_at: agoraIso,
          origin: "sale",
          created_by_user_id: actorUserId,
        })
        .select("id")
        .single();

      if (erroLanc) {
        throw new Error(`crm_manage_comanda (financial_entry): ${erroLanc.message}`);
      }
      entryId = lancamento.id;
    }

    const pontos = input.loyalty_points ?? 0;
    if (pontos > 0 && comanda.contact_id) {
      await ctx.supabase.from("loyalty_ledger").upsert(
        {
          organization_id: ctx.organizationId,
          contact_id: comanda.contact_id,
          sale_id: comanda.id,
          points_delta: pontos,
          reason: `Comanda #${comanda.number}`,
          idempotency_key: `sale:${comanda.id}:earn`,
          created_by_user_id: actorUserId,
        },
        { onConflict: "organization_id,idempotency_key", ignoreDuplicates: true },
      );
    }

    if (comanda.appointment_id) {
      await ctx.supabase
        .from("calendar_appointments")
        .update({ status: "completed", outcome_recorded_at: agoraIso })
        .eq("organization_id", ctx.organizationId)
        .eq("id", comanda.appointment_id)
        .not("status", "in", "(cancelled,no_show)");
    }

    void audit({
      action: "comanda.finalizada",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "sale",
      resourceId: comanda.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        number: comanda.number,
        total_cents: totalLiquido,
        financial_entry_id: entryId,
        loyalty_points: pontos,
      },
    });

    return {
      action: "finalized",
      sale_id: comanda.id,
      number: comanda.number,
      total_cents: totalLiquido,
      currency: comanda.currency,
      financial_entry_id: entryId,
      commissions_created: comissoes.length,
    };
  },
};

// ─── 3. crm_manage_honorarios ────────────────────────────────────────────────

const manageHonorariosShape = {
  action: z
    .enum(["create_contract", "create_installment", "settle_installment"])
    .describe("Operação: criar contrato ('create_contract'), cadastrar parcela ('create_installment') ou dar baixa em parcela ('settle_installment')."),
  lead_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID do negócio/caso no funil (opcional em 'create_contract')."),
  modelo: z
    .enum(["fixo", "exito", "misto"])
    .optional()
    .describe("Modelo de honorários em 'create_contract' ('fixo', 'exito' ou 'misto')."),
  valor_fixo_cents: z
    .number()
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe("Valor fixo contratado em centavos (obrigatório em modelos 'fixo' e 'misto')."),
  percentual_exito: z
    .number()
    .min(0.01)
    .max(100)
    .nullable()
    .optional()
    .describe("Percentual de êxito contratado (obrigatório em modelos 'exito' e 'misto')."),
  repasse_advogado_pct: z
    .number()
    .min(0)
    .max(100)
    .nullable()
    .optional()
    .describe("Percentual opcional de repasse interno ao advogado."),
  contrato_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do contrato de honorários (obrigatório em 'create_installment')."),
  numero: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Número sequencial da parcela no contrato (em 'create_installment')."),
  vencimento: z
    .string()
    .regex(DATA_ISO_REGEX, "Use YYYY-MM-DD.")
    .optional()
    .describe("Data de vencimento da parcela YYYY-MM-DD (em 'create_installment')."),
  valor_cents: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Valor da parcela em centavos (em 'create_installment')."),
  parcela_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da parcela de honorários a liquidar (obrigatório em 'settle_installment')."),
  account_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da conta financeira onde o pagamento entrou (obrigatório em 'settle_installment')."),
  account_plan_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID opcional do plano de contas de receita em 'settle_installment'."),
};

export const crmManageHonorarios: McpToolDefinition<typeof manageHonorariosShape> = {
  name: "crm_manage_honorarios",
  description:
    "Cria contrato de honorários advocatícios (honorarios_contratos), cadastra parcela (honorarios_parcelas) ou dá baixa em parcela gerando entrada correspondente em financial_entries.",
  inputSchema: manageHonorariosShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (!(await moduloLigado(ctx.supabase, "honorarios"))) {
      return { error: "O módulo de honorários não está instalado nesta instalação." };
    }

    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (input.action === "create_contract") {
      if (!input.modelo) {
        return { error: "Informe o modelo do contrato ('fixo', 'exito' ou 'misto')." };
      }
      const valido =
        (input.modelo === "fixo" && input.valor_fixo_cents != null) ||
        (input.modelo === "exito" && input.percentual_exito != null) ||
        (input.modelo === "misto" &&
          input.valor_fixo_cents != null &&
          input.percentual_exito != null);
      if (!valido) {
        return {
          error:
            "O modelo escolhido exige valor_fixo_cents (fixo/misto) e/ou percentual_exito (exito/misto).",
        };
      }

      if (input.lead_id) {
        const { data: lead } = await ctx.supabase
          .from("crm_leads")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.lead_id)
          .maybeSingle();
        if (!lead) return { error: "Negócio (lead_id) não encontrado nesta organização." };
      }

      const { data: contrato, error } = await ctx.supabase
        .from("honorarios_contratos")
        .insert({
          organization_id: ctx.organizationId,
          lead_id: input.lead_id ?? null,
          modelo: input.modelo,
          valor_fixo_cents: input.valor_fixo_cents ?? null,
          percentual_exito: input.percentual_exito ?? null,
          repasse_advogado_pct: input.repasse_advogado_pct ?? null,
        })
        .select("id, lead_id, modelo, valor_fixo_cents, percentual_exito, repasse_advogado_pct")
        .single();

      if (error) {
        if (erroTabelaModuloAusente(error)) {
          return { error: "As tabelas do módulo de honorários não estão instaladas." };
        }
        throw new Error(`crm_manage_honorarios (create_contract): ${error.message}`);
      }

      void audit({
        action: "honorarios.contrato_criado",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "honorarios_contrato",
        resourceId: contrato.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { modelo: contrato.modelo, lead_id: contrato.lead_id },
      });

      return { action: "contract_created", contract: contrato };
    }

    if (input.action === "create_installment") {
      if (
        !input.contrato_id ||
        input.numero === undefined ||
        !input.vencimento ||
        input.valor_cents === undefined
      ) {
        return {
          error:
            "Para cadastrar parcela, informe contrato_id, numero, vencimento (YYYY-MM-DD) e valor_cents.",
        };
      }
      if (!dataIsoValida(input.vencimento)) {
        return { error: "vencimento inválido. Use uma data real no formato YYYY-MM-DD." };
      }

      const { data: contrato } = await ctx.supabase
        .from("honorarios_contratos")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.contrato_id)
        .maybeSingle();
      if (!contrato) return { error: "Contrato de honorários não encontrado nesta organização." };

      const moeda = await moedaDaOrganizacao(ctx.supabase, ctx.organizationId);
      const { data: parcela, error } = await ctx.supabase
        .from("honorarios_parcelas")
        .insert({
          organization_id: ctx.organizationId,
          contrato_id: input.contrato_id,
          numero: input.numero,
          vencimento: input.vencimento,
          valor_cents: input.valor_cents,
          currency: moeda,
        })
        .select("id, contrato_id, numero, vencimento, valor_cents, currency, status")
        .single();

      if (error) {
        if (error.code === "23505") {
          return { error: "Já existe uma parcela com este número neste contrato." };
        }
        throw new Error(`crm_manage_honorarios (create_installment): ${error.message}`);
      }

      void audit({
        action: "honorarios.parcela_criada",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "honorarios_parcela",
        resourceId: parcela.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: {
          contrato_id: parcela.contrato_id,
          numero: parcela.numero,
          valor_cents: parcela.valor_cents,
        },
      });

      return { action: "installment_created", installment: parcela };
    }

    // settle_installment (execução direta filtrada por org, pois fn_honorarios_parcela_pagar exige auth.uid())
    if (!input.parcela_id || !input.account_id) {
      return {
        error: "Para dar baixa numa parcela, informe parcela_id e account_id.",
      };
    }

    const { data: parcela, error: erroParcela } = await ctx.supabase
      .from("honorarios_parcelas")
      .select("id, contrato_id, numero, valor_cents, currency, status, financial_entry_id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.parcela_id)
      .maybeSingle();

    if (erroParcela) throw new Error(`crm_manage_honorarios (parcela): ${erroParcela.message}`);
    if (!parcela) return { error: "Parcela de honorários não encontrada nesta organização." };
    if (parcela.status === "pago") {
      return {
        action: "already_settled",
        parcela_id: parcela.id,
        financial_entry_id: parcela.financial_entry_id,
      };
    }

    const { data: conta } = await ctx.supabase
      .from("financial_accounts")
      .select("id, currency, is_active")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.account_id)
      .maybeSingle();
    if (!conta || !conta.is_active) {
      return { error: "Conta financeira inválida ou inativa nesta organização." };
    }

    if (input.account_plan_id) {
      const { data: plano } = await ctx.supabase
        .from("account_plans")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.account_plan_id)
        .maybeSingle();
      if (!plano) return { error: "Plano de contas inválido para esta organização." };
    }

    const agoraIso = new Date().toISOString();
    const hoje = agoraIso.slice(0, 10);

    const { data: lancamento, error: erroLanc } = await ctx.supabase
      .from("financial_entries")
      .insert({
        organization_id: ctx.organizationId,
        account_id: conta.id,
        account_plan_id: input.account_plan_id ?? null,
        direction: "in",
        amount_cents: parcela.valor_cents,
        currency: parcela.currency || conta.currency,
        description: `Parcela #${parcela.numero} de honorários`,
        entry_date: hoje,
        competence_date: hoje,
        due_date: hoje,
        status: "paid",
        paid_at: agoraIso,
        origin: "manual",
        created_by_user_id: actorUserId,
      })
      .select("id")
      .single();

    if (erroLanc) {
      throw new Error(`crm_manage_honorarios (financial_entry): ${erroLanc.message}`);
    }

    const { data: parcelaPaga, error: erroBaixa } = await ctx.supabase
      .from("honorarios_parcelas")
      .update({
        status: "pago",
        financial_entry_id: lancamento.id,
      })
      .eq("organization_id", ctx.organizationId)
      .eq("id", parcela.id)
      .neq("status", "pago")
      .select("id, contrato_id, numero, valor_cents, currency, status, financial_entry_id")
      .maybeSingle();

    if (erroBaixa) throw new Error(`crm_manage_honorarios (settle): ${erroBaixa.message}`);

    void audit({
      action: "honorarios.parcela_paga",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "honorarios_parcela",
      resourceId: parcela.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        contrato_id: parcela.contrato_id,
        numero: parcela.numero,
        valor_cents: parcela.valor_cents,
        financial_entry_id: lancamento.id,
      },
    });

    return {
      action: "installment_settled",
      installment: parcelaPaga,
      financial_entry_id: lancamento.id,
    };
  },
};

// ─── 4. crm_get_erp_operations_summary ───────────────────────────────────────

const getErpOperationsSummaryShape = {
  entity: z
    .enum(["all", "suppliers", "tax_obligations", "contracts", "assets", "deliveries", "partners"])
    .default("all")
    .describe("Filtra uma entidade específica de retaguarda ou 'all' para trazer o panorama completo."),
  limit_per_entity: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(30)
    .describe("Máximo de registros listados por entidade."),
};

export const crmGetErpOperationsSummary: McpToolDefinition<typeof getErpOperationsSummaryShape> = {
  name: "crm_get_erp_operations_summary",
  description:
    "Consulta fornecedores (erp_suppliers), obrigações fiscais (erp_tax_obligations), contratos (erp_contracts), ativos (erp_assets), entregas (erp_deliveries), sócios (erp_corporate_partners) e alertas críticos da organização.",
  inputSchema: getErpOperationsSummaryShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    if (!(await moduloLigado(ctx.supabase, "erp_operacoes"))) {
      return { error: "O módulo de Operações (erp_operacoes) não está instalado nesta instalação." };
    }

    const lim = input.limit_per_entity;
    const todos = input.entity === "all";

    const [fornecedoresRes, obrigacoesRes, contratosRes, ativosRes, entregasRes, sociosRes] =
      await Promise.all([
        todos || input.entity === "suppliers"
          ? ctx.supabase
              .from("erp_suppliers")
              .select(
                "id, legal_name, trade_name, tax_id, category, email, phone, is_active, contact_id, updated_at",
              )
              .eq("organization_id", ctx.organizationId)
              .order("legal_name", { ascending: true })
              .limit(lim)
          : Promise.resolve({ data: [], error: null }),
        todos || input.entity === "tax_obligations"
          ? ctx.supabase
              .from("erp_tax_obligations")
              .select(
                "id, title, obligation_type, competence_month, due_date, amount_cents, currency, status, supplier_id, financial_entry_id, paid_at",
              )
              .eq("organization_id", ctx.organizationId)
              .order("due_date", { ascending: true })
              .limit(lim)
          : Promise.resolve({ data: [], error: null }),
        todos || input.entity === "contracts"
          ? ctx.supabase
              .from("erp_contracts")
              .select(
                "id, title, contract_type, counterparty_name, start_date, end_date, renewal_notice_days, auto_renew, amount_cents, currency, billing_cycle, status, supplier_id, contact_id",
              )
              .eq("organization_id", ctx.organizationId)
              .order("end_date", { ascending: true })
              .limit(lim)
          : Promise.resolve({ data: [], error: null }),
        todos || input.entity === "assets"
          ? ctx.supabase
              .from("erp_assets")
              .select(
                "id, name, asset_kind, identifier_code, assigned_to_name, acquisition_date, renewal_date, cost_cents, currency, billing_cycle, status, supplier_id",
              )
              .eq("organization_id", ctx.organizationId)
              .order("renewal_date", { ascending: true })
              .limit(lim)
          : Promise.resolve({ data: [], error: null }),
        todos || input.entity === "deliveries"
          ? ctx.supabase
              .from("erp_deliveries")
              .select(
                "id, title, status, priority, due_date, delivered_at, responsible_name, tracking_code, contact_id, lead_id, supplier_id",
              )
              .eq("organization_id", ctx.organizationId)
              .order("due_date", { ascending: true })
              .limit(lim)
          : Promise.resolve({ data: [], error: null }),
        todos || input.entity === "partners"
          ? ctx.supabase
              .from("erp_corporate_partners")
              .select(
                "id, full_name, partner_role, equity_percent, voting_rights, pro_labore_cents, currency, is_active, joined_at, exited_at",
              )
              .eq("organization_id", ctx.organizationId)
              .order("equity_percent", { ascending: false })
              .limit(lim)
          : Promise.resolve({ data: [], error: null }),
      ]);

    for (const r of [
      fornecedoresRes,
      obrigacoesRes,
      contratosRes,
      ativosRes,
      entregasRes,
      sociosRes,
    ]) {
      if (r.error) {
        if (erroTabelaModuloAusente(r.error)) {
          return { error: "As tabelas do módulo erp_operacoes ainda não estão instaladas." };
        }
        throw new Error(`crm_get_erp_operations_summary: ${r.error.message}`);
      }
    }

    const obrigacoes = obrigacoesRes.data ?? [];
    const contratos = contratosRes.data ?? [];
    const ativos = ativosRes.data ?? [];
    const entregas = entregasRes.data ?? [];

    const atencao = calcularFaixaDeAtencaoOperacional({
      hoje: hojeIsoUtc(),
      obrigacoes,
      contratos,
      ativos,
      entregas,
    });

    return {
      attention_summary: atencao,
      suppliers: fornecedoresRes.data ?? [],
      tax_obligations: obrigacoes,
      contracts: contratos,
      assets: ativos,
      deliveries: entregas,
      corporate_partners: sociosRes.data ?? [],
    };
  },
};

// ─── 5. crm_manage_erp_entity ────────────────────────────────────────────────

const MAPA_ENTIDADE_ERP = {
  supplier: "fornecedores",
  tax_obligation: "obrigacoes",
  contract: "contratos",
  asset: "ativos",
  delivery: "entregas",
} as const;

const manageErpEntityShape = {
  entity: z
    .enum(["supplier", "tax_obligation", "contract", "asset", "delivery"])
    .describe("Qual cadastro de operações criar ou atualizar."),
  id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do registro existente para atualizar; omita para criar novo."),
  data: z
    .record(z.string(), z.unknown())
    .describe("Campos da entidade conforme schema oficial (ex.: legal_name em supplier; title, competence_month, due_date, amount_cents em tax_obligation; title, counterparty_name, start_date em contract; name em asset; title em delivery)."),
};

export const crmManageErpEntity: McpToolDefinition<typeof manageErpEntityShape> = {
  name: "crm_manage_erp_entity",
  description:
    "Cria ou atualiza registro em erp_suppliers, erp_tax_obligations, erp_contracts, erp_assets ou erp_deliveries validando os campos oficiais da organização.",
  inputSchema: manageErpEntityShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (!(await moduloLigado(ctx.supabase, "erp_operacoes"))) {
      return { error: "O módulo de Operações (erp_operacoes) não está instalado nesta instalação." };
    }

    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);
    const slug = MAPA_ENTIDADE_ERP[input.entity];
    const config = ENTIDADES_OPERACOES[slug];

    // Garante que nem organization_id nem currency venham do input
    const dadosLimpos: Record<string, unknown> = { ...input.data };
    delete dadosLimpos.organization_id;
    delete dadosLimpos.currency;
    delete dadosLimpos.id;

    // Validação cruzada de referências tenant-aware quando presentes
    if (typeof dadosLimpos.supplier_id === "string") {
      const { data: f } = await ctx.supabase
        .from("erp_suppliers")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", dadosLimpos.supplier_id)
        .maybeSingle();
      if (!f) return { error: "Fornecedor referenciado não pertence a esta organização." };
    }
    if (typeof dadosLimpos.contact_id === "string") {
      const { data: c } = await ctx.supabase
        .from("contacts")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", dadosLimpos.contact_id)
        .maybeSingle();
      if (!c) return { error: "Contato referenciado não pertence a esta organização." };
    }
    if (typeof dadosLimpos.lead_id === "string") {
      const { data: l } = await ctx.supabase
        .from("crm_leads")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", dadosLimpos.lead_id)
        .maybeSingle();
      if (!l) return { error: "Negócio referenciado não pertence a esta organização." };
    }
    if (typeof dadosLimpos.account_plan_id === "string") {
      const { data: p } = await ctx.supabase
        .from("account_plans")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", dadosLimpos.account_plan_id)
        .maybeSingle();
      if (!p) return { error: "Plano de contas referenciado não pertence a esta organização." };
    }

    if (input.id) {
      if (Object.keys(dadosLimpos).length === 0) {
        return { error: "Informe ao menos um campo em data para atualizar o registro." };
      }

      const validado = config.patchSchema.safeParse(dadosLimpos);
      if (!validado.success) {
        return {
          error: validado.error.issues[0]?.message ?? "Campos inválidos para atualização.",
        };
      }

      const camposPresentes = Object.fromEntries(
        Object.entries(validado.data).filter(([k]) => k in dadosLimpos),
      );
      camposPresentes.updated_at = new Date().toISOString();

      let edicao = ctx.supabase
        .from(config.tabela)
        .update(camposPresentes)
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.id);
      if (slug === "obrigacoes") {
        edicao = edicao.is("financial_entry_id", null).in("status", ["pendente", "cancelada"]);
      }
      const { data: atualizado, error } = await edicao.select("*").maybeSingle();

      if (error) {
        if (erroTabelaModuloAusente(error)) {
          return { error: "As tabelas do módulo erp_operacoes não estão instaladas." };
        }
        throw new Error(`crm_manage_erp_entity (update): ${error.message}`);
      }
      if (!atualizado) return { error: "Registro não encontrado nesta organização." };

      void audit({
        action: config.auditSaved,
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: config.tabela,
        resourceId: input.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { modo: "update", campos: Object.keys(camposPresentes) },
      });

      return { action: "updated", entity: input.entity, record: atualizado };
    }

    const validadoCriacao = config.createSchema.safeParse(dadosLimpos);
    if (!validadoCriacao.success) {
      return {
        error: validadoCriacao.error.issues[0]?.message ?? "Dados obrigatórios ausentes ou inválidos.",
      };
    }

    const payloadInsercao: Record<string, unknown> = {
      ...validadoCriacao.data,
      organization_id: ctx.organizationId,
    };
    if (config.temMoeda) {
      payloadInsercao.currency = await moedaDaOrganizacao(ctx.supabase, ctx.organizationId);
    }

    const { data: criado, error } = await ctx.supabase
      .from(config.tabela)
      .insert(payloadInsercao)
      .select("*")
      .single();

    if (error) {
      if (erroTabelaModuloAusente(error)) {
        return { error: "As tabelas do módulo erp_operacoes não estão instaladas." };
      }
      throw new Error(`crm_manage_erp_entity (insert): ${error.message}`);
    }

    const reg = criado as unknown as { id: string };
    void audit({
      action: config.auditSaved,
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: config.tabela,
      resourceId: reg.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: { modo: "create" },
    });

    return { action: "created", entity: input.entity, record: criado };
  },
};

// ─── 6. crm_get_holding_summary ──────────────────────────────────────────────

const getHoldingSummaryShape = {
  holding_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do grupo de Holding (se omitido, usa o primeiro grupo autorizado)."),
  from_date: z
    .string()
    .regex(DATA_ISO_REGEX, "Use YYYY-MM-DD.")
    .optional()
    .describe("Data inicial da consolidação (YYYY-MM-DD; padrão início do mês)."),
  to_date: z
    .string()
    .regex(DATA_ISO_REGEX, "Use YYYY-MM-DD.")
    .optional()
    .describe("Data final da consolidação (YYYY-MM-DD; padrão hoje)."),
};

export const crmGetHoldingSummary: McpToolDefinition<typeof getHoldingSummaryShape> = {
  name: "crm_get_holding_summary",
  description:
    "Consulta grupos empresariais em holding_groups e consolida saldos, entradas, saídas, faturamento de comandas e consumo de IA das empresas vinculadas em holding_group_organizations nos quais o usuário possui papel manager+.",
  inputSchema: getHoldingSummaryShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const de = input.from_date ?? primeiroDiaDoMesUtc();
    const ate = input.to_date ?? hojeIsoUtc();
    if (!dataIsoValida(de) || !dataIsoValida(ate) || de > ate) {
      return { error: "Período inválido. Verifique from_date e to_date (YYYY-MM-DD)." };
    }

    const orgsAutorizadas = new Set<string>([ctx.organizationId]);
    const userId = ctx.actor.type === "user" ? ctx.actor.id : null;

    if (userId) {
      const { data: vinculosUsuario } = await ctx.supabase
        .from("user_organizations")
        .select("organization_id, role")
        .eq("user_id", userId)
        .is("revoked_at", null);

      for (const v of vinculosUsuario ?? []) {
        if (roleAtLeast(v.role as Role, "manager")) {
          orgsAutorizadas.add(v.organization_id);
        }
      }
    }

    const { data: linksDaOrgAtual } = await ctx.supabase
      .from("holding_group_organizations")
      .select("holding_id")
      .eq("organization_id", ctx.organizationId);

    const holdingIdsPorMembro = (linksDaOrgAtual ?? []).map((l) => l.holding_id);

    const gruposMap = new Map<
      string,
      { id: string; name: string; slug: string; owner_user_id: string; created_at: string }
    >();

    if (userId) {
      const { data: doTitular } = await ctx.supabase
        .from("holding_groups")
        .select("id, name, slug, owner_user_id, created_at")
        .eq("owner_user_id", userId)
        .order("created_at", { ascending: true });
      for (const g of doTitular ?? []) gruposMap.set(g.id, g);
    }

    if (holdingIdsPorMembro.length > 0) {
      const { data: porVinculo } = await ctx.supabase
        .from("holding_groups")
        .select("id, name, slug, owner_user_id, created_at")
        .in("id", holdingIdsPorMembro)
        .order("created_at", { ascending: true });
      for (const g of porVinculo ?? []) gruposMap.set(g.id, g);
    }

    const groups = [...gruposMap.values()];
    const activeHoldingId = input.holding_id ?? groups[0]?.id ?? null;

    if (!activeHoldingId || !gruposMap.has(activeHoldingId)) {
      return {
        groups,
        active_holding_id: null,
        links: [],
        consolidado: null,
      };
    }

    const { data: todosLinks, error: erroLinks } = await ctx.supabase
      .from("holding_group_organizations")
      .select(
        "holding_id, organization_id, unit_code, unit_label, theme_hex, display_order, is_personal_context",
      )
      .eq("holding_id", activeHoldingId)
      .order("display_order", { ascending: true });

    if (erroLinks) throw new Error(`crm_get_holding_summary: ${erroLinks.message}`);

    const linksVisiveis = (todosLinks ?? []).filter((l) =>
      orgsAutorizadas.has(l.organization_id),
    );

    const itensConsolidados: EmpresaConsolidadaItem[] = [];
    const financeiroAtivo = await moduloLigado(ctx.supabase, "financeiro");

    for (const link of linksVisiveis) {
      const orgId = link.organization_id;
      const { data: orgLinha } = await ctx.supabase
        .from("organizations")
        .select("id, display_name, legal_name, currency")
        .eq("id", orgId)
        .maybeSingle();

      const moedaOrg = (orgLinha?.currency || "BRL").toUpperCase();
      let saldoContas = 0;
      let entradasPeriodo = 0;
      let saidasPeriodo = 0;
      let faturadoComandas = 0;

      if (financeiroAtivo && !link.is_personal_context) {
        const [contasRes, lancRes, comandasRes] = await Promise.all([
          ctx.supabase
            .from("financial_accounts")
            .select("opening_balance_cents")
            .eq("organization_id", orgId)
            .eq("is_active", true),
          ctx.supabase
            .from("financial_entries")
            .select("direction, amount_cents, status, paid_at, entry_date")
            .eq("organization_id", orgId)
            .eq("status", "paid")
            .limit(5000),
          ctx.supabase
            .from("sales")
            .select("total_cents, finalized_at")
            .eq("organization_id", orgId)
            .eq("status", "finalized")
            .gte("finalized_at", `${de}T00:00:00.000Z`)
            .lte("finalized_at", `${ate}T23:59:59.999Z`),
        ]);

        const abertura = (contasRes.data ?? []).reduce(
          (acc, c) => acc + Number(c.opening_balance_cents ?? 0),
          0,
        );
        let movLiquidaTotal = 0;
        for (const l of lancRes.data ?? []) {
          const val = Number(l.amount_cents ?? 0);
          if (l.direction === "in") movLiquidaTotal += val;
          else movLiquidaTotal -= val;

          const dtPago = l.paid_at ? String(l.paid_at).slice(0, 10) : l.entry_date;
          if (dtPago >= de && dtPago <= ate) {
            if (l.direction === "in") entradasPeriodo += val;
            else saidasPeriodo += val;
          }
        }
        saldoContas = abertura + movLiquidaTotal;
        faturadoComandas = (comandasRes.data ?? []).reduce(
          (acc, s) => acc + Number(s.total_cents ?? 0),
          0,
        );
      }

      const { data: usoIa, error: erroUsoIa } = await ctx.supabase
        .from("llm_calls")
        .select("cost_cents")
        .eq("organization_id", orgId)
        .gte("created_at", `${de}T00:00:00.000Z`)
        .lte("created_at", `${ate}T23:59:59.999Z`);

      if (erroUsoIa) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroUsoIa.message);
      }

      const iaCostUsdCents = Math.round(
        (usoIa ?? []).reduce(
          (acc, u) => acc + Number((u as { cost_cents?: number | null }).cost_cents ?? 0),
          0,
        ),
      );

      itensConsolidados.push({
        organization_id: orgId,
        organization_name: orgLinha?.display_name || orgLinha?.legal_name || link.unit_label,
        unit_code: link.unit_code,
        unit_label: link.unit_label,
        theme_hex: link.theme_hex,
        display_order: link.display_order,
        is_personal_context: link.is_personal_context,
        currency: moedaOrg,
        saldo_contas_cents: saldoContas,
        entradas_cents: entradasPeriodo,
        saidas_cents: saidasPeriodo,
        resultado_cents: entradasPeriodo - saidasPeriodo,
        faturado_comandas_cents: faturadoComandas,
        ia_cost_usd_cents: iaCostUsdCents,
      });
    }

    return {
      period: { from_date: de, to_date: ate },
      groups,
      active_holding_id: activeHoldingId,
      links: linksVisiveis,
      consolidado: consolidarEmpresasHolding(itensConsolidados),
    };
  },
};

// ─── 7. crm_manage_holding_group (ÚLTIMA TOOL = WRITE, ADMIN) ────────────────

const manageHoldingGroupShape = {
  action: z
    .enum(["create_group", "link_organization", "unlink_organization"])
    .describe("Operação: criar grupo de Holding, vincular/atualizar unidade ou desvincular unidade."),
  name: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .optional()
    .describe("Nome do grupo de Holding (obrigatório em 'create_group')."),
  holding_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do grupo de Holding (obrigatório em 'link_organization' e 'unlink_organization')."),
  target_organization_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da organização a vincular/desvincular (padrão: organização atual; exige que o usuário seja admin nela)."),
  unit_code: z
    .string()
    .trim()
    .min(2)
    .max(24)
    .optional()
    .describe("Código curto da unidade no grupo, ex.: 'BIZ-001' (obrigatório em 'link_organization')."),
  unit_label: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .optional()
    .describe("Nome de exibição da unidade na Holding (obrigatório em 'link_organization')."),
  theme_hex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, "Informe cor hexadecimal #RRGGBB.")
    .optional()
    .describe("Cor hexadecimal da unidade no painel (ex.: '#0EA5E9')."),
  display_order: z
    .number()
    .int()
    .min(1)
    .max(999)
    .optional()
    .describe("Ordem de exibição da unidade na visão consolidada."),
  is_personal_context: z
    .boolean()
    .optional()
    .describe("Se verdadeiro, marca como carteira pessoal e exclui da soma executiva."),
};

export const crmManageHoldingGroup: McpToolDefinition<typeof manageHoldingGroupShape> = {
  name: "crm_manage_holding_group",
  description:
    "Cria um grupo de Holding em holding_groups ou vincula/desvincula uma organização em holding_group_organizations da qual o usuário autenticado também é administrador.",
  inputSchema: manageHoldingGroupShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (ctx.actor.type !== "user") {
      return {
        error:
          "A gestão de grupos de Holding exige um administrador humano autenticado para comprovar titularidade entre empresas.",
      };
    }

    const userId = ctx.actor.id;
    const { actorApiTokenId } = atorDoContexto(ctx);

    if (input.action === "create_group") {
      if (!input.name) {
        return { error: "Informe o nome (name) para criar o grupo de Holding." };
      }

      const { data: grupo, error } = await ctx.supabase
        .from("holding_groups")
        .insert({
          name: input.name,
          slug: slugDaHolding(input.name),
          owner_user_id: userId,
        })
        .select("id, name, slug, owner_user_id, created_at")
        .single();

      if (error) throw new Error(`crm_manage_holding_group (create): ${error.message}`);

      void audit({
        action: "holding.group_saved",
        actorUserId: userId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "holding_groups",
        resourceId: grupo.id,
        requestId: ctx.requestId,
        bypassedRls: true,
      });

      return { action: "group_created", group: grupo };
    }

    if (!input.holding_id) {
      return { error: "Informe holding_id para vincular ou desvincular uma organização." };
    }

    const { data: grupoAlvo, error: erroGrupo } = await ctx.supabase
      .from("holding_groups")
      .select("id, owner_user_id")
      .eq("id", input.holding_id)
      .maybeSingle();

    if (erroGrupo) throw new Error(`crm_manage_holding_group: ${erroGrupo.message}`);
    if (!grupoAlvo) return { error: "Grupo de Holding não encontrado." };
    if (grupoAlvo.owner_user_id !== userId) {
      return { error: "Apenas o titular do grupo de Holding pode vincular ou desvincular unidades." };
    }

    const orgAlvo = input.target_organization_id ?? ctx.organizationId;
    if (orgAlvo !== ctx.organizationId) {
      const { data: vinculoAdmin } = await ctx.supabase
        .from("user_organizations")
        .select("role")
        .eq("user_id", userId)
        .eq("organization_id", orgAlvo)
        .is("revoked_at", null)
        .maybeSingle();

      if (!vinculoAdmin || !roleAtLeast(vinculoAdmin.role as Role, "admin")) {
        return {
          error:
            "Você precisa ser administrador ativo na organização alvo para vinculá-la ou desvinculá-la da Holding.",
        };
      }
    }

    if (input.action === "unlink_organization") {
      const { error } = await ctx.supabase
        .from("holding_group_organizations")
        .delete()
        .eq("holding_id", input.holding_id)
        .eq("organization_id", orgAlvo);

      if (error) throw new Error(`crm_manage_holding_group (unlink): ${error.message}`);

      void audit({
        action: "holding.organization_unlinked",
        actorUserId: userId,
        actorApiTokenId,
        organizationId: orgAlvo,
        resourceType: "holding_group_organizations",
        resourceId: input.holding_id,
        requestId: ctx.requestId,
        bypassedRls: true,
      });

      return {
        action: "organization_unlinked",
        holding_id: input.holding_id,
        organization_id: orgAlvo,
      };
    }

    // link_organization
    if (!input.unit_code || !input.unit_label) {
      return {
        error: "Para vincular uma organização, informe unit_code e unit_label.",
      };
    }

    const { data: vinculo, error: erroUpsert } = await ctx.supabase
      .from("holding_group_organizations")
      .upsert(
        {
          holding_id: input.holding_id,
          organization_id: orgAlvo,
          unit_code: input.unit_code.toUpperCase(),
          unit_label: input.unit_label,
          theme_hex: input.theme_hex ?? "#0EA5E9",
          display_order: input.display_order ?? 1,
          is_personal_context: input.is_personal_context ?? false,
        },
        { onConflict: "holding_id,organization_id" },
      )
      .select("*")
      .single();

    if (erroUpsert) throw new Error(`crm_manage_holding_group (link): ${erroUpsert.message}`);

    void audit({
      action: "holding.organization_linked",
      actorUserId: userId,
      actorApiTokenId,
      organizationId: orgAlvo,
      resourceType: "holding_group_organizations",
      resourceId: input.holding_id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        unit_code: vinculo.unit_code,
        is_personal_context: vinculo.is_personal_context,
      },
    });

    return { action: "organization_linked", link: vinculo };
  },
};

export const TOOLS_HANDLER_MAESTRO_ERP_HOLDING = [
  crmListComandasAndOrders,
  crmManageComanda,
  crmManageHonorarios,
  crmGetErpOperationsSummary,
  crmManageErpEntity,
  crmGetHoldingSummary,
  crmManageHoldingGroup,
];
