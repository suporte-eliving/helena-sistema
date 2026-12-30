/**
 * Uma comanda: ler, dar desconto, cancelar.
 *
 * ⚠️ CANCELAR É STATUS, NUNCA DELETE. Uma comanda cancelada continua contando o
 * que aconteceu — quem abriu, quando, e o que chegou a ser lançado nela. É o
 * invariante 1 do módulo, e o schema o sustenta: `sale_items` cascateia por
 * `sale_id`, o que só é seguro porque a comanda não é apagada.
 *
 * ⚠️ COMANDA FINALIZADA NÃO ACEITA DESCONTO. Depois de finalizada ela já virou
 * lançamento no financeiro e, se houver, comissão e ponto de fidelidade. Mudar
 * o desconto ali deixaria os quatro números discordando em silêncio. O caminho
 * de desfazer é o ESTORNO, que faz contra-lançamento.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { alterarComandaSchema } from "@/lib/financeiro/comanda";
import { recusaDoProduto } from "@/lib/financeiro/produto-da-comanda";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  // #1907 item 4 — comanda é MÓDULO DE TABELA: sem `modulos_instalados` a
  // linha ativa as cinco tabelas não existem e a rota não existe. 404,
  // mesmo molde da cobrança desligada (falha fechada, dois lados).
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "financeiro"))) return fail("not_found", "Not found", 404, { requestId });
  const authz = await requireRole("viewer", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const { id } = await ctx.params;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("sales")
    // Literal único — ver a nota em `comandas/route.ts`.
    .select(
      "id, number, status, contact_id, attendant_user_id, appointment_id, discount_cents, total_cents, currency, payment_method_id, notes, finalized_at, cancelled_at, cancel_reason, reversed_at, reverse_reason, stock_returned, created_at, sale_items(id, product_id, product_controls_stock, description, quantity, unit_price_cents, discount_cents, total_cents, commission_percent, attendant_user_id, event_type_id, created_at)",
    )
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();

  if (error) return fail("internal_error", "Não foi possível consultar a comanda.", 500, { requestId });
  if (!data) return fail("not_found", "Comanda não encontrada.", 404, { requestId });

  const itens = (data.sale_items ?? []) as Array<{ total_cents: number }>;
  const soma = itens.reduce((acc, i) => acc + Number(i.total_cents), 0);
  return ok(
    {
      ...data,
      items_total_cents: soma,
      total_cents:
        data.status === "open"
          ? Math.max(soma - Number(data.discount_cents ?? 0), 0)
          : data.total_cents,
    },
    { requestId },
  );
}

// Um erro no nome de "cancel" não pode virar uma edição parcial com sucesso.
// Zero e null são comandos válidos para retirar desconto ou limpar a observação.
const alteracaoDeComandaAberta = alterarComandaSchema.strict().refine(
  (v) => v.cancel === true || v.discount_cents !== undefined || v.notes !== undefined,
  { message: "Informe cancelamento, desconto ou observação para alterar a comanda." },
);

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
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

  const corpo = await req.json().catch(() => null);
  const lido = alteracaoDeComandaAberta.safeParse(corpo);
  if (!lido.success) {
    const causa = lido.error.issues[0];
    const mensagem = corpo === null || causa?.code === "unrecognized_keys"
      ? "Envie apenas cancelamento, desconto ou observação da comanda."
      : causa?.message ?? "Corpo inválido.";
    return fail("validation_failed", mensagem, 422, { requestId });
  }

  const { id } = await ctx.params;
  const supabase = await createClient();

  const { data: atual, error: erroLeitura } = await supabase
    .from("sales")
    .select("id, status, number")
    .eq("id", id)
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();
  if (erroLeitura) return fail("internal_error", "Não foi possível consultar a comanda.", 500, { requestId });
  if (!atual) return fail("not_found", "Comanda não encontrada.", 404, { requestId });

  if (atual.status !== "open") {
    return fail(
      "conflict",
      atual.status === "finalized"
        ? "Comanda já finalizada. Para desfazer, use o estorno."
        : "Comanda cancelada não aceita alteração.",
      409,
      { requestId },
    );
  }

  const mudanca: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (lido.data.discount_cents !== undefined) mudanca.discount_cents = lido.data.discount_cents;
  if (lido.data.notes !== undefined) mudanca.notes = lido.data.notes;
  if (lido.data.cancel) {
    mudanca.status = "cancelled";
    mudanca.cancelled_at = new Date().toISOString();
  }

  // O caixa pode finalizar em outra sessão entre a leitura e este comando.
  const { data: gravada, error } = await supabase.from("sales")
    .update(mudanca)
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .eq("status", "open")
    .select("id, status")
    .maybeSingle();
  const recusa = error && recusaDoProduto(error.message);
  if (recusa) return fail(recusa.code, recusa.texto, recusa.status, { requestId });
  if (error) return fail("internal_error", "Não foi possível confirmar a alteração da comanda.", 500, { requestId });
  const esperado = lido.data.cancel ? "cancelled" : "open";
  if (gravada?.id !== id || gravada.status !== esperado) {
    return fail("conflict", "A comanda mudou. Confira a situação atual antes de continuar.", 409, { requestId });
  }

  // ⚠️ NUNCA espalhe o corpo lido aqui. `lib/audit` grava `metadata` CRU em
  // `api_audit_log`, sem sanitizador, com retenção de anos — e a cascata de
  // anonimização da LGPD NÃO alcança essa tabela: nenhum papel tem GRANT de
  // UPDATE/DELETE nela, nem `service_role`. O que entra fica para sempre, e o
  // spread carregava `notes`, que é texto livre que a equipe escreve SOBRE A
  // PESSOA ("cliente reclamou do resultado"). Um titular que peça anonimização
  // teria a comanda redigida e a frase intacta no audit, fora de alcance.
  //
  // O que o audit precisa saber é O QUE MUDOU, não o que foi escrito: campos
  // derivados respondem "quem alterou a observação da comanda 42?" sem gravar
  // a observação. Este é o padrão que o POST de abertura já segue.
  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: lido.data.cancel ? "comanda.cancelada" : "comanda.alterada",
    resourceType: "sale",
    resourceId: id,
    requestId,
    metadata: {
      number: atual.number,
      alterou_notes: lido.data.notes !== undefined,
      discount_cents: lido.data.discount_cents ?? null,
      cancelada: lido.data.cancel === true,
    },
  });

  return ok({ id, status: gravada.status }, { requestId });
}
