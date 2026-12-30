import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { aplicarMudancas, mudancaSchema, type EstadoDaProposta } from "@/lib/propostas/assistente";
import { gravarRascunho } from "@/lib/propostas/gravar-rascunho";
import { resolverItensDaProposta } from "@/lib/propostas/itens";
import { propostaItemSchema } from "@/lib/schemas/propostas";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { sePropostasDesligadas } from "@/lib/propostas/porta";

export const dynamic = "force-dynamic";
const itensRevisados = z.array(propostaItemSchema.omit({ id: true }));
const bodySchema = z.object({
  revision: z.number().int().positive(),
  mudancas: z.array(mudancaSchema),
});
type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_proposals" });
  if (!authz.ok) return authz.response;
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);
  const { id } = await ctx.params;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("validation_failed", t("Campos inválidos."), 422, { requestId });
  if (parsed.data.mudancas.length === 0) {
    return fail("validation_failed", t("Nenhuma mudança para aplicar."), 422, { requestId });
  }

  const supabase = await createClient();
  // Consolidado numa unica query (o texto original consultava crm_proposals
  // duas vezes) — ja traz lead_id/contact_id que so seriam usados depois.
  const { data: proposta, error: erroProposta } = await supabase
    .from("crm_proposals")
    .select("lead_id, contact_id, titulo, condicoes, valid_until, briefing_json, status, revision, moeda")
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .maybeSingle();
  if (erroProposta || (proposta && !/^[A-Z]{3}$/.test(proposta.moeda))) {
    return fail("internal_error", t("Não foi possível carregar os dados do documento agora."), 500, { requestId });
  }
  if (!proposta) return fail("not_found", t("Proposta não encontrada."), 404, { requestId });
  const conflito = () => fail(
    "proposal_context_stale",
    t("A proposta mudou desde que você gerou as sugestões — gere de novo."),
    409,
    { requestId },
  );
  if (proposta.status !== "rascunho" || proposta.revision !== parsed.data.revision) {
    return conflito();
  }

  const { data: itens, error: erroItens, count: totalItens } = await supabase
    .from("crm_proposal_items")
    .select("id, product_id, descricao, quantidade, preco_unitario_cents, desconto_cents, position", { count: "exact" })
    .eq("organization_id", authz.org.orgId)
    .eq("proposal_id", id)
    .order("position");
  if (erroItens || !Array.isArray(itens) || totalItens !== itens.length) {
    return fail("internal_error", t("Não foi possível carregar os dados do documento agora."), 500, { requestId });
  }

  const briefing =
    proposta.briefing_json && typeof proposta.briefing_json === "object" && !Array.isArray(proposta.briefing_json)
      ? (proposta.briefing_json as Record<string, unknown>)
      : {};

  const estadoAntes: EstadoDaProposta = {
    titulo: proposta.titulo,
    moeda: proposta.moeda,
    condicoes: proposta.condicoes,
    valid_until: proposta.valid_until,
    briefing,
    itens,
  };
  const estadoDepois = aplicarMudancas(estadoAntes, parsed.data.mudancas);
  if (!estadoDepois) return conflito();
  const validados = itensRevisados.safeParse(estadoDepois.itens);
  if (!validados.success) return fail("validation_failed", t("Campos inválidos."), 422, { requestId });

  // C3 (revisão) — o assistente é mais um caminho que escreve item de
  // proposta, e o preço de item de catálogo nunca pode vir de fora do
  // servidor: sem isto, uma mudança "editar_item"/"preco_unitario_cents"
  // gravava o valor sugerido pela IA (ou mandado no corpo) direto num item
  // com product_id, furando a mesma regra que a criação/edição já cumprem.
  const resolvido = await resolverItensDaProposta(
    supabase,
    authz.org.orgId,
    validados.data,
    estadoAntes.moeda,
  );
  if (!resolvido.ok) {
    return fail("validation_failed", t(resolvido.motivo), 422, { requestId });
  }

  const salvo = await gravarRascunho(
    supabase,
    authz.org.orgId,
    { id, revision: parsed.data.revision },
    {
      titulo: estadoDepois.titulo,
      condicoes: estadoDepois.condicoes,
      valid_until: estadoDepois.valid_until,
      briefing_json: estadoDepois.briefing,
      total_cents: resolvido.totalCents,
      pricing_status: resolvido.pricingStatus,
    },
    resolvido.itens,
  );
  if (!salvo.ok) {
    if (!salvo.conflito) return fail("internal_error", t("Falha ao editar a proposta."), 500, { requestId });
    return conflito();
  }

  // D10: proposta órfã (negócio apagado, `lead_id` nulo) segue editável pelo
  // assistente — só não há negócio para registrar atividade nele.
  if (proposta.lead_id) {
    await emitLeadActivity(supabase, {
      organizationId: authz.org.orgId,
      leadId: proposta.lead_id,
      contactId: proposta.contact_id,
      type: "proposal_drafted",
      sourceModule: "proposals",
      sourceId: id,
      actor: { type: "user", id: authz.user.id },
      reason: `Proposta ajustada pelo assistente (${parsed.data.mudancas.length} mudança(s))`,
    });
  }

  void audit({
    action: "proposal.assistant_applied",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "crm_proposals",
    resourceId: id,
    requestId,
    metadata: { quantidade_de_mudancas: parsed.data.mudancas.length },
  });

  return ok({ id, revision: salvo.proposta.revision, total_cents: salvo.proposta.total_cents }, { requestId });
}
