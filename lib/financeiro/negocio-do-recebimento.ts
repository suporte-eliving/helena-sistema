import type { SupabaseClient } from "@supabase/supabase-js";

import { phoneLookupVariants, samePhone } from "@/lib/channels/phone-variants";
import { semComandaDoGanho, settingsParaGanhoPorPagamento } from "@/lib/financeiro/funil-do-recebimento";
import type { NormalizedPaymentChargeEvent } from "@/lib/financeiro/payment-webhooks";
import { validaCamposExigidos } from "@/lib/leads/campos-exigidos";
import { encerraDemanda } from "@/lib/leads/encerramento";

type Configuracao = {
  id: string;
  organization_id: string;
  gateway_provider: string;
  pipeline_id: string | null;
  won_stage_id: string | null;
};

type Vinculo = {
  contactId: string | null;
  leadId: string | null;
  estado: "sem_referencia" | "contato" | "ganho" | "ja_ganho" | "conferir";
};

const conferir: Vinculo = { contactId: null, leadId: null, estado: "conferir" };
const camposDoContato =
  "id, organization_id, phone_number, email_normalized, is_blocked, is_anonymized, blocked_at, is_merged_into";
const camposDoNegocio =
  "id, organization_id, contact_id, pipeline_id, status, value_cents, currency, updated_at";

interface Negocio {
  id: string;
  organization_id: string;
  contact_id: string | null;
  pipeline_id: string;
  status: string;
  value_cents: number | null;
  currency: string;
  updated_at: string;
}

// Nunca interpretar página parcial, falha de leitura ou mais de um resultado
// como ausência. A baixa já ocorreu, por isso o chamador registra a pendência.
function unico<T>(res: { data: T[] | null; count: number | null; error: unknown }): T | null {
  if (res.error || !res.data || res.count !== res.data.length || res.count > 1) {
    throw new Error("vinculo_inconclusivo");
  }
  return res.data[0] ?? null;
}

async function contatoDoPagamento(
  db: SupabaseClient,
  orgId: string,
  evento: NormalizedPaymentChargeEvent,
  idDireto: string | null,
): Promise<string | null> {
  const email = evento.customerEmail?.trim().toLowerCase();
  const fone = evento.customerPhoneE164;
  const buscar = () => db.from("contacts")
    .select(camposDoContato, { count: "exact" })
    .eq("organization_id", orgId)
    .is("is_merged_into", null);
  const telefones = fone ? phoneLookupVariants(fone).flatMap((v) => [v, v.slice(1)]) : [];
  const porFone = fone ? unico(await buscar().in("phone_number", telefones).limit(2)) : null;
  // email_normalized é a projeção indexada de lower(trim(email)). '%' e '_'
  // fazem parte do endereço, sem o significado de curingas do ILIKE.
  const porEmail = email ? unico(await buscar().eq("email_normalized", email).limit(2)) : null;
  if (porFone && porEmail && porFone.id !== porEmail.id) return null;

  const id = idDireto ?? porFone?.id ?? porEmail?.id;
  if ((porFone && porFone.id !== id) || (porEmail && porEmail.id !== id)) return null;
  const resultado = id
    ? await db.from("contacts").select(camposDoContato)
        .eq("organization_id", orgId).eq("id", id).maybeSingle()
    : await db.from("contacts").insert({
        organization_id: orgId,
        name: evento.customerName ?? evento.customerEmail ?? "Cliente Pagamento Confirmado",
        phone_number: fone,
        email: evento.customerEmail,
        source: "webhook",
      }).select(camposDoContato).maybeSingle();
  const c = resultado.data;
  if (resultado.error || !c?.id || c.organization_id !== orgId || (id && c.id !== id) ||
      c.is_blocked !== false || c.is_anonymized !== false ||
      c.blocked_at !== null || c.is_merged_into !== null ||
      (fone && (!c.phone_number || !samePhone(c.phone_number, fone))) ||
      (email && c.email_normalized !== email)) return null;
  return c.id;
}

/** Reconciliação de CRM de uma baixa confirmada. Nunca concede um ganho por
 * recência, nem usa um contato alternativo se a referência explícita falhar. */
export async function vincularPagamentoAoCrm(
  db: SupabaseClient,
  config: Configuracao,
  evento: NormalizedPaymentChargeEvent,
  moeda: string,
  requestId: string,
  baixa: { reciboId: string; lancamentoId: string },
): Promise<Vinculo> {
  const orgId = config.organization_id;
  const idDireto = evento.leadIdHint;
  if (!idDireto && !evento.customerPhoneE164 && !evento.customerEmail) {
    return { ...conferir, estado: "sem_referencia" };
  }
  // As integrações antigas também aceitam um UUID dentro de um prefixo.
  // Duas referências na mesma cobrança não identificam um negócio único.
  if (idDireto && evento.referenceId &&
      (evento.referenceId.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi)?.length !== 1)) {
    return conferir;
  }
  let funil = config.pipeline_id;
  if (config.won_stage_id) {
    const etapa = await db.from("crm_stages").select("id, pipeline_id")
      .eq("id", config.won_stage_id).eq("organization_id", orgId)
      .eq("is_archived", false).eq("is_won", true).eq("is_lost", false).maybeSingle();
    if (etapa.error || !etapa.data?.pipeline_id ||
        (funil && funil !== etapa.data.pipeline_id)) return conferir;
    funil = etapa.data.pipeline_id;
  }

  let negocio: Negocio | null = null;
  if (idDireto) {
    const direto = await db.from("crm_leads").select(camposDoNegocio)
      .eq("organization_id", orgId).eq("id", idDireto).maybeSingle();
    if (direto.error || !direto.data?.contact_id ||
        (funil && direto.data.pipeline_id !== funil)) return conferir;
    negocio = direto.data;
  }
  // Se a referência já identifica o funil, decidir antes mesmo de criar
  // o contato ou um novo cartão. Sem referência, conferir o funil encontrado.
  const funilPrevisto = negocio?.pipeline_id ?? (config.won_stage_id ? funil : null);
  const settings = funilPrevisto
    ? await settingsParaGanhoPorPagamento(db, orgId, funilPrevisto)
    : null;
  if (funilPrevisto && !settings) return conferir;

  const contactId = await contatoDoPagamento(db, orgId, evento, negocio?.contact_id ?? null);
  if (!contactId) return conferir;

  if (!negocio) {
    let consulta = db.from("crm_leads").select(camposDoNegocio, { count: "exact" })
      .eq("organization_id", orgId).eq("contact_id", contactId).eq("status", "open");
    if (funil) consulta = consulta.eq("pipeline_id", funil);
    negocio = unico(await consulta.limit(2));
    if (!negocio) {
      if (!funil || !config.won_stage_id) return { contactId, leadId: null, estado: "contato" };
      if (!settings) return conferir;
      // Inserir na etapa de ganho já fecharia a oportunidade pelo trigger,
      // antes da validação de campos, anexos e motivos em encerraDemanda.
      const inicio = await db.from("crm_stages").select("id")
        .eq("organization_id", orgId).eq("pipeline_id", funil)
        .eq("is_archived", false).eq("is_won", false).eq("is_lost", false)
        .order("position", { ascending: true }).order("id", { ascending: true }).limit(1).maybeSingle();
      if (inicio.error || !inicio.data?.id) return conferir;
      const novo = {
        organization_id: orgId, contact_id: contactId, pipeline_id: funil,
        stage_id: inicio.data.id, value_cents: evento.amountCents, currency: moeda,
        title: evento.customerName ?? "Assinatura Confirmada", source: "webhook",
      };
      if (validaCamposExigidos({
        lead: novo, settingsDoFunil: settings, destino: { stageId: inicio.data.id },
        semAnexosAinda: true,
      }).faltando.length) return conferir;
      const criado = await db.from("crm_leads").insert(novo).select(camposDoNegocio).maybeSingle();
      if (criado.error || !criado.data) return conferir;
      negocio = criado.data;
    }
  }

  if (!negocio?.id || !negocio.updated_at || !negocio.pipeline_id ||
      negocio.organization_id !== orgId || negocio.contact_id !== contactId ||
      (idDireto && negocio.id !== idDireto) || (funil && negocio.pipeline_id !== funil) ||
      negocio.currency !== moeda || (negocio.value_cents !== null &&
        negocio.value_cents !== 0 && negocio.value_cents !== evento.amountCents)) return conferir;
  const leadId = negocio.id;
  if (!funilPrevisto && !(await settingsParaGanhoPorPagamento(db, orgId, negocio.pipeline_id))) {
    return conferir;
  }
  if (!(await semComandaDoGanho(db, orgId, leadId))) return conferir;
  if (idDireto && negocio.status === "won" && negocio.value_cents === evento.amountCents) {
    return { contactId, leadId, estado: "ja_ganho" };
  }
  if (negocio.status !== "open") return conferir;
  try {
    await encerraDemanda(db, {
      organization_id: orgId, actor: { type: "webhook_source", id: config.id }, requestId,
    }, {
      leadId, desfecho: "won", motivo: "Pagamento confirmado automaticamente",
      razaoNaTimeline: "Pagamento confirmado (" + config.gateway_provider + ")",
      conferenciaPagamento: {
        ...baixa,
        contatoId: contactId, funilId: negocio.pipeline_id, etapaId: config.won_stage_id,
        versao: negocio.updated_at, valor: evento.amountCents, moeda,
      },
    });
  } catch {
    // Só a chamada dona da reserva recém-criada chega aqui, antes das boas-vindas.
    // Em caso de resposta perdida não fechar de novo. Requerer a prova exata
    // da transação, inclusive o evento emitido para este mesmo negócio.
    const salvo = await db.from("payment_webhook_receipts").select("id, lead_won_event_id")
      .eq("organization_id", orgId).eq("endpoint_id", config.id).eq("id", baixa.reciboId)
      .eq("financial_entry_id", baixa.lancamentoId).eq("contact_id", contactId).eq("lead_id", leadId)
      .eq("currency", moeda).eq("amount_cents", evento.amountCents)
      .eq("lead_won_pending", true).eq("welcome_sent", false)
      .maybeSingle();
    if (salvo.error || salvo.data?.id !== baixa.reciboId || !salvo.data?.lead_won_event_id) return conferir;
  }
  return { contactId, leadId, estado: "ganho" };
}
