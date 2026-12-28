/**
 * GET  /api/v1/proposals — lista as propostas da organização ativa.
 * POST /api/v1/proposals — cria um RASCUNHO. numero/ano nascem NULL (spec
 * §5.3): só são alocados no envio (Tarefa 14), para rascunho descartado não
 * queimar número.
 */
import { requireSupportWrite } from "@/lib/impersonate/support";
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { prepararIntencao } from "@/lib/api/intencao-de-escrita";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { emitLeadActivity } from "@/lib/leads/activity-emitter";
import { resolverItensDaProposta } from "@/lib/propostas/itens";
import { moedaConfirmadaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { resolverPadroesDaProposta } from "@/lib/propostas/padroes-da-organizacao";
import { propostaCreateSchema } from "@/lib/schemas/propostas";
import { gravarRascunho } from "@/lib/propostas/gravar-rascunho";
import { createClient } from "@/lib/supabase/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { fusoDaOrganizacao, somarDiasNoFuso } from "@/lib/propostas/data-no-fuso";
import { sePropostasDesligadas } from "@/lib/propostas/porta";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "crm_proposals" });
  if (!authz.ok) return authz.response;
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;

  const supabase = await createClient();
  const status = req.nextUrl.searchParams.get("status");
  const leadId = req.nextUrl.searchParams.get("lead_id");
  // Clientes antigos do Kanban continuam recebendo a lista sem metadados.
  // O painel pede contagem exata e um intervalo estável em cada leitura.
  const deslocamento = req.nextUrl.searchParams.get("offset");
  const paginado = deslocamento !== null;
  const limite = 500;
  const inicio = Number(deslocamento ?? 0);
  if (paginado && (!/^(0|[1-9][0-9]{0,9})$/.test(deslocamento) || inicio > 2_147_483_647 - limite)) {
    return fail("validation_failed", traduzir("Campos inválidos.", authz.user.idioma), 422, { requestId });
  }
  const orgDaTela = req.nextUrl.searchParams.get("organization_id");
  if (orgDaTela !== null && orgDaTela !== authz.org.orgId) {
    return fail("conflict", traduzir("Falha ao listar propostas.", authz.user.idioma), 409, { requestId });
  }

  let q = supabase
    .from("crm_proposals")
    .select(
      "id, lead_id, titulo, status, total_cents, moeda, numero, ano, versao, valid_until, created_at, drafted_by_agent_id",
      paginado ? { count: "exact" } : {},
    )
    .eq("organization_id", authz.org.orgId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  q = paginado ? q.range(inicio, inicio + limite - 1) : q.limit(limite);
  if (status) q = q.eq("status", status);
  // D10: a tela de excluir negócio consulta este filtro para avisar quando
  // há proposta enviada antes de apagar (KanbanCardActions / BulkActionBar).
  if (leadId) q = q.eq("lead_id", leadId);

  const { data, error, count } = await q;
  if (error) return fail("internal_error", "Falha ao listar propostas.", 500, { requestId });
  if (!paginado) return ok(data ?? [], { requestId });

  const proximo = inicio + (data?.length ?? 0);
  if (count == null || !Number.isSafeInteger(count) || !data || proximo > count || (!data.length && proximo < count)) {
    return fail("internal_error", traduzir("Falha ao listar propostas.", authz.user.idioma), 500, { requestId });
  }
  return ok(data, {
    requestId,
    meta: { total: count, has_more: proximo < count, cursor: proximo < count ? String(proximo) : null },
  });
}

export async function POST(req: NextRequest): Promise<Response> {
  // Guarda de EFEITO: um acompanhamento de suporte só-leitura (ou já
  // encerrado) não pode criar rascunho na organização do cliente. Mesmo
  // padrão de toda rota de mutação do repo (`app/api/v1/products/route.ts`,
  // `app/api/v1/pipelines/route.ts` e outras 180+).
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("agent", { requestId, resource: "crm_proposals" });
  if (!authz.ok) return authz.response;
  const desligada = await sePropostasDesligadas(authz.org.orgId, requestId);
  if (desligada) return desligada;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const parsed = propostaCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", t("Campos inválidos."), 422, { requestId, details: parsed.error.flatten() });
  }
  const input = parsed.data;
  const supabase = await createClient();

  // O lead_id do body nunca é confiado sozinho: confirma que pertence à
  // organização ativa ANTES de gravar qualquer coisa vinculada a ele
  // (CLAUDE.md — multi-tenancy é inegociável).
  const { data: lead, error: erroLead } = await supabase
    .from("crm_leads")
    .select("id, contact_id")
    .eq("organization_id", authz.org.orgId)
    .eq("id", input.lead_id)
    .maybeSingle();
  if (erroLead) return fail("internal_error", t("Falha ao carregar as propostas."), 500, { requestId });
  if (!lead) return fail("not_found", t("Negócio não encontrado nesta organização."), 404, { requestId });

  // Este fluxo de criação requer um contato associado ao negócio.
  if (!lead.contact_id) {
    return fail(
      "validation_failed",
      t("Este negócio não tem um contato vinculado. Vincule um contato antes de criar a proposta."),
      422,
      { requestId },
    );
  }

  // §5.3 — um rascunho aberto por negócio. Pré-checagem para dar mensagem
  // clara; o índice único (migration 0402) é quem garante de verdade sob
  // corrida (capturado como 23505 logo abaixo).
  const intencao = await prepararIntencao({
    req, db: supabase, organizationId: authz.org.orgId, actorId: authz.user.id, requestId,
    endpoint: "POST /api/v1/proposals", corpo: input, alvo: input.lead_id, status: 201,
    reler: (registro) => supabase.from("crm_proposals").select("id")
      .eq("organization_id", authz.org.orgId).eq("id", registro)
      .eq("lead_id", input.lead_id).eq("contact_id", lead.contact_id)
      .maybeSingle(),
  });
  if ("resposta" in intencao) return intencao.resposta;

  const { data: rascunhoExistente, error: erroRascunho } = await supabase
    .from("crm_proposals")
    .select("id")
    .eq("organization_id", authz.org.orgId)
    .eq("lead_id", input.lead_id)
    .eq("status", "rascunho")
    .maybeSingle();
  if (erroRascunho) return fail("internal_error", t("Falha ao carregar as propostas."), 500, { requestId });
  if (rascunhoExistente) {
    return fail(
      "validation_failed",
      t("Este negócio já tem um rascunho de proposta aberto. Abra-o e continue por lá."),
      409,
      { requestId, details: { rascunho_aberto_id: rascunhoExistente.id } },
    );
  }

  // D11 — a proposta nasce na moeda da organização; item de catálogo em
  // moeda diferente é recusado dentro do resolvedor, nunca convertido.
  const moeda = await moedaConfirmadaDaOrganizacao(supabase, authz.org.orgId);
  if (!moeda) return fail("internal_error", t("Não foi possível confirmar a moeda da organização."), 500, { requestId });
  const resolvido = await resolverItensDaProposta(supabase, authz.org.orgId, input.itens, moeda);
  if (!resolvido.ok) {
    return fail("validation_failed", t(resolvido.motivo), 422, { requestId });
  }

  const { data: org, error: erroPadroes } = await supabase.from("organizations")
    .select("settings").eq("id", authz.org.orgId).single();
  if (erroPadroes || !org) return fail("internal_error", t("Falha ao carregar as propostas."), 500, { requestId });
  const padroes = resolverPadroesDaProposta((org as { settings?: unknown } | null)?.settings);

  let validUntil = input.valid_until;
  if (validUntil === undefined) {
    const fuso = await fusoDaOrganizacao(supabase, authz.org.orgId);
    validUntil = somarDiasNoFuso(new Date(), padroes.defaultValidDays, fuso);
  }
  const condicoes = input.condicoes ?? padroes.defaultConditions;

  const bloqueio = await intencao.reservar();
  if (bloqueio) return bloqueio;

  // O rascunho nasce junto com os itens, sob as permissões da sessão.
  // A transação elimina a exclusão compensatória após uma gravação parcial.
  const salvo = await gravarRascunho(supabase, authz.org.orgId, null, {
    lead_id: input.lead_id,
    contact_id: lead.contact_id,
    titulo: input.titulo,
    condicoes,
    valid_until: validUntil ?? null,
    total_cents: resolvido.totalCents,
    pricing_status: resolvido.pricingStatus,
    moeda,
  }, resolvido.itens);
  const semConfirmacao = () => fail(
    "idempotency_in_progress", t("Não foi possível confirmar a criação. Confira as propostas antes de repetir."), 409, { requestId },
  );
  if (!salvo.ok) {
    if (salvo.incompleto) return semConfirmacao();
    if (salvo.recusa === "unico") {
      return fail("validation_failed", t("Este negócio já tem um rascunho de proposta aberto."), 409, { requestId });
    }
    if (salvo.recusa === "catalogo") {
      return fail("state_conflict", t("O preço do catálogo mudou. Confira os itens antes de criar a proposta."), 409, { requestId });
    }
    return fail("internal_error", t("Falha ao criar a proposta."), 500, { requestId });
  }
  const { proposta } = salvo;
  if (!z.string().uuid().safeParse(proposta.id).success || proposta.revision !== 1 ||
      proposta.status !== "rascunho" || proposta.moeda !== moeda ||
      proposta.total_cents !== resolvido.totalCents || proposta.pricing_status !== resolvido.pricingStatus ||
      salvo.itens.length !== resolvido.itens.length) {
    return semConfirmacao();
  }

  // Vocabulário fechado da timeline (lib/leads/activity-vocabulary.ts) e
  // escritor canônico (lib/leads/activity-emitter.ts) — mesmo caminho que o
  // resto do CRM usa para gravar em crm_lead_activities, nunca um insert cru.
  await intencao.confirmar(proposta.id);
  await emitLeadActivity(supabase, {
    organizationId: authz.org.orgId,
    leadId: input.lead_id,
    contactId: lead.contact_id,
    type: "proposal_drafted",
    sourceModule: "proposals",
    sourceId: proposta.id,
    actor: { type: "user", id: authz.user.id },
    reason: `Rascunho de proposta criado: ${input.titulo}`,
  });

  void audit({
    action: "proposal.drafted",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "crm_proposals",
    resourceId: proposta.id,
    requestId,
  });

  return ok({ id: proposta.id }, { requestId, status: 201 });
}
