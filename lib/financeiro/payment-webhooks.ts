import { createHmac, timingSafeEqual } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import {
  lerNumerosDeTeste,
  numeroPodeTestar,
  preGoLiveAtivo,
} from "@/lib/ai/elegibilidade/pre-go-live";
import { audit } from "@/lib/audit";
import { ensureConversation, escolherSessaoParaEnvio } from "@/lib/automation/start-conversation";
import { PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";
import { canalDesativado, DISABLED_KEY } from "@/lib/channels/desativado";
import { samePhone } from "@/lib/channels/phone-variants";
import { vincularPagamentoAoCrm } from "@/lib/financeiro/negocio-do-recebimento";
import { logger } from "@/lib/logger";
import { MOEDAS_SERVIDAS } from "@/lib/money";
import { ehOperante } from "@/lib/organizacao/operante";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

export const PAYMENT_GATEWAY_PROVIDERS = [
  "pagseguro",
  "asaas",
  "stripe",
  "mercadopago",
  "generic",
] as const;

export type PaymentGatewayProvider = (typeof PAYMENT_GATEWAY_PROVIDERS)[number];

export const upsertPaymentWebhookSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(2).max(120),
  gatewayProvider: z.enum(PAYMENT_GATEWAY_PROVIDERS).default("pagseguro"),
  accountId: z.string().uuid(),
  accountPlanId: z.string().uuid().nullable().optional(),
  pipelineId: z.string().uuid().nullable().optional(),
  wonStageId: z.string().uuid().nullable().optional(),
  secret: z.string().trim().max(500).optional(),
  sendWelcomeWhatsapp: z.boolean().default(true),
  welcomeTemplate: z.string().trim().max(1500).default(""),
  isActive: z.boolean().default(true),
});

export interface NormalizedPaymentChargeEvent {
  isPaid: boolean;
  externalChargeId: string;
  amountCents: number;
  customerName: string | null;
  customerEmail: string | null;
  customerPhoneE164: string | null;
  leadIdHint: string | null;
  referenceId: string | null;
  description: string;
}

interface PagamentoParaConferencia extends NormalizedPaymentChargeEvent {
  /** Uma confirmação do pagador pode preceder o crédito. */
  aguardandoCredito?: boolean;
  currency?: string;
}

function asObj(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function asStr(val: unknown): string | null {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function normalizarTelefoneE164Flexivel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) return null;
  if (digits.length === 10 || digits.length === 11) {
    return `+55${digits}`;
  }
  return `+${digits}`;
}

function extrairCentavos(centsRaw: unknown, decimalRaw: unknown): number {
  if (typeof centsRaw === "number" && Number.isFinite(centsRaw) && centsRaw > 0) {
    return Math.round(centsRaw);
  }
  if (typeof centsRaw === "string" && /^\d+$/.test(centsRaw.trim())) {
    const n = Number(centsRaw.trim());
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  if (typeof decimalRaw === "number" && Number.isFinite(decimalRaw) && decimalRaw > 0) {
    return Math.round(decimalRaw * 100);
  }
  if (typeof decimalRaw === "string" && decimalRaw.trim().length > 0) {
    const norm = decimalRaw.trim().replace(",", ".");
    const n = Number(norm);
    if (Number.isFinite(n) && n > 0) return Math.round(n * 100);
  }
  return 0;
}

function extrairUuidSeValido(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  return m ? m[0].toLowerCase() : null;
}

/** Se o documento trouxer moedas em conflito, nenhuma unidade pode ser presumida. */
function moedaInformada(...campos: unknown[]): string | undefined {
  const codigos = campos.filter((v) => v !== undefined).map((v) => asStr(v)?.toUpperCase() ?? "");
  return new Set(codigos).size > 1 ? "" : codigos[0];
}

function idStripe(valor: unknown): string | null {
  return asStr(asObj(valor)?.id) ?? asStr(valor);
}

/** O mesmo recebimento pode ser notificado como sessão, fatura e PaymentIntent.
 * Só usamos as referências explícitas do provedor. IDs históricos não são reescritos. */
function referenciasStripe(payload: unknown, evento: PagamentoParaConferencia) {
  const root = asObj(payload);
  const obj = asObj(asObj(root?.data)?.object) ?? root;
  const id = evento.externalChargeId;
  const referencias = new Set([id]);
  const direto = id.startsWith("pi_");
  let origem = direto ? obj : obj?.payment_intent;
  const pagamentos = asObj(obj?.payments);
  if (pagamentos) {
    // Uma fatura pode conter pagamentos parciais, e uma intenção pode atender
    // a várias faturas. Sem expansão, só é seguro reler um recibo já registrado.
    const unico = Array.isArray(pagamentos.data) && pagamentos.data.length === 1
      ? asObj(pagamentos.data[0]) : null;
    const pagamento = asObj(unico?.payment);
    const vinculo = idStripe(pagamento?.payment_intent);
    if (pagamentos.has_more !== false || unico?.status !== "paid" ||
        unico.amount_paid !== evento.amountCents ||
        moedaInformada(unico.currency) !== evento.currency ||
        pagamento?.type !== "payment_intent" || (origem && idStripe(origem) !== vinculo)) {
      return null;
    }
    origem = pagamento.payment_intent;
  }
  const intent = idStripe(origem);
  if (intent && !/^pi_[A-Za-z0-9_]+$/.test(intent)) return null;
  const expandido = asObj(origem);
  if (expandido && (
    (expandido.status !== undefined && expandido.status !== "succeeded") ||
    (expandido.amount_received !== undefined && expandido.amount_received !== evento.amountCents) ||
    (expandido.currency !== undefined && moedaInformada(expandido.currency) !== evento.currency)
  )) return null;
  if (intent) referencias.add(intent);
  for (const antigo of [obj?.invoice, obj?.latest_charge, obj?.charge, expandido?.latest_charge]) {
    const relacionado = idStripe(antigo);
    if (relacionado && /^(in|ch)_[A-Za-z0-9_]+$/.test(relacionado)) referencias.add(relacionado);
  }
  const totalConferido = !pagamentos || (expandido?.status === "succeeded" &&
    expandido.amount_received === evento.amountCents &&
    moedaInformada(expandido.currency) === evento.currency);
  return { intent: totalConferido ? intent : null, referencias: Array.from(referencias) };
}

export function normalizePaymentGatewayPayload(
  provider: PaymentGatewayProvider,
  rawPayload: unknown,
): NormalizedPaymentChargeEvent | null {
  const normalizado = normalizarParaConferencia(provider, rawPayload);
  if (!normalizado) return null;
  // Os consumidores do normalizador público recebem o formato original.
  const { currency, aguardandoCredito, ...evento } = normalizado;
  void currency;
  void aguardandoCredito;
  return evento;
}

function normalizarParaConferencia(
  provider: PaymentGatewayProvider,
  rawPayload: unknown,
): PagamentoParaConferencia | null {
  const root = asObj(rawPayload);
  if (!root) return null;

  // 1. PagSeguro / PagBank (API v4 charges[] ou notificações clássicas)
  if (provider === "pagseguro") {
    const charges = Array.isArray(root.charges) ? root.charges : [];
    const firstCharge = asObj(charges[0]) ?? root;
    const statusRaw = (
      asStr(firstCharge.status) ??
      asStr(root.status) ??
      String(root.status ?? "")
    ).toUpperCase();
    const isPaid =
      statusRaw === "PAID" ||
      statusRaw === "3" ||
      statusRaw === "4" ||
      statusRaw === "AVAILABLE";

    const amountObj = asObj(firstCharge.amount) ?? asObj(root.amount);
    const resumo = asObj(amountObj?.summary);
    const amountCents = extrairCentavos(
      resumo?.paid ?? amountObj?.value ?? firstCharge.amount_cents ?? root.amount_cents,
      root.grossAmount ?? firstCharge.grossAmount ?? root.amount,
    );

    const customer = asObj(root.customer) ?? asObj(root.sender) ?? asObj(firstCharge.customer);
    const phones = Array.isArray(customer?.phones) ? customer.phones : [];
    const firstPhone = asObj(phones[0]) ?? asObj(customer?.phone);
    const phoneJoined = firstPhone
      ? `${asStr(firstPhone.country) ?? "55"}${asStr(firstPhone.area) ?? asStr(firstPhone.areaCode) ?? ""}${asStr(firstPhone.number) ?? ""}`
      : asStr(customer?.phone);

    const referenceId =
      asStr(root.reference_id) ??
      asStr(firstCharge.reference_id) ??
      asStr(root.reference) ??
      null;

    const externalChargeId =
      asStr(firstCharge.id) ??
      asStr(root.id) ??
      asStr(root.code) ??
      referenceId ??
      "";

    if (!externalChargeId) return null;

    return {
      isPaid: isPaid && !(Number(resumo?.refunded) > 0),
      currency: moedaInformada("BRL", amountObj?.currency, firstCharge.currency, root.currency),
      externalChargeId,
      amountCents,
      customerName: asStr(customer?.name),
      customerEmail: asStr(customer?.email),
      customerPhoneE164: normalizarTelefoneE164Flexivel(phoneJoined),
      leadIdHint: extrairUuidSeValido(referenceId),
      referenceId,
      description:
        asStr(firstCharge.description) ??
        asStr(root.description) ??
        "Recebimento via PagSeguro",
    };
  }

  // 2. Asaas (`event: PAYMENT_RECEIVED | PAYMENT_CONFIRMED`, `payment: {...}`)
  if (provider === "asaas") {
    const event = (asStr(root.event) ?? "").toUpperCase();
    const payment = asObj(root.payment) ?? root;
    const payStatus = (asStr(payment.status) ?? "").toUpperCase();
    const pago = payStatus === "RECEIVED" || payStatus === "CONFIRMED";
    const isPaid = payStatus ? pago : ["PAYMENT_RECEIVED", "PAYMENT_CONFIRMED"].includes(event);
    const credito = (!event || event === "PAYMENT_RECEIVED") &&
      (!payStatus || payStatus === "RECEIVED") &&
      asStr(payment.billingType)?.toUpperCase() !== "RECEIVED_IN_CASH";

    const externalChargeId = asStr(payment.id) ?? asStr(root.id) ?? "";
    if (!externalChargeId) return null;

    const amountCents = extrairCentavos(
      payment.valueCents ?? payment.amount_cents,
      payment.value ?? payment.netValue,
    );
    const externalRef = asStr(payment.externalReference) ?? asStr(root.externalReference);

    return {
      isPaid,
      aguardandoCredito: isPaid && !credito,
      currency: moedaInformada("BRL", payment.currency, root.currency),
      externalChargeId,
      amountCents,
      customerName: asStr(payment.customerName) ?? asStr(root.customerName),
      customerEmail: asStr(payment.customerEmail) ?? asStr(root.customerEmail),
      customerPhoneE164: normalizarTelefoneE164Flexivel(
        asStr(payment.mobilePhone) ?? asStr(payment.phone) ?? asStr(root.customerPhone),
      ),
      leadIdHint: extrairUuidSeValido(externalRef),
      referenceId: externalRef,
      description: asStr(payment.description) ?? "Recebimento via Asaas",
    };
  }

  // 3. Stripe (`checkout.session.completed`, `invoice.paid`, `payment_intent.succeeded`)
  if (provider === "stripe") {
    const eventType = (asStr(root.type) ?? "").toLowerCase();
    const dataWrapper = asObj(root.data);
    const obj = asObj(dataWrapper?.object) ?? root;
    const statusObj = (asStr(obj.payment_status) ?? asStr(obj.status) ?? "").toLowerCase();
    // Concluir o checkout não garante pagamento com método assíncrono.
    const pagamento = asStr(obj.payment_status)?.toLowerCase();
    const isPaid =
      (eventType === "checkout.session.completed" && pagamento === "paid") ||
      (eventType === "checkout.session.async_payment_succeeded" &&
        (!pagamento || pagamento === "paid")) ||
      (eventType === "invoice.paid" && obj.paid_out_of_band !== true && obj.paid !== false &&
        (!statusObj || statusObj === "paid")) ||
      (eventType === "payment_intent.succeeded" && (!statusObj || statusObj === "succeeded")) ||
      (!eventType && (statusObj === "paid" || statusObj === "succeeded"));

    // O id do envelope é o do evento, não o do pagamento.
    const externalChargeId = asStr(obj.id) ?? "";
    if (!externalChargeId) return null;

    const amountCents = extrairCentavos(
      obj.amount_total ?? obj.amount_paid ?? obj.amount_received ?? obj.amount,
      undefined,
    );
    const details = asObj(obj.customer_details) ?? asObj(obj.billing_details);
    const metadata = asObj(obj.metadata);
    const refId =
      asStr(obj.client_reference_id) ??
      asStr(metadata?.lead_id) ??
      asStr(metadata?.reference_id);

    return {
      isPaid,
      currency: moedaInformada(obj.currency),
      externalChargeId,
      amountCents,
      customerName: asStr(details?.name) ?? asStr(obj.customer_name),
      customerEmail: asStr(details?.email) ?? asStr(obj.customer_email) ?? asStr(obj.receipt_email),
      customerPhoneE164: normalizarTelefoneE164Flexivel(asStr(details?.phone)),
      leadIdHint: extrairUuidSeValido(refId),
      referenceId: refId,
      description: asStr(obj.description) ?? "Recebimento via Stripe",
    };
  }

  // 4. Mercado Pago
  if (provider === "mercadopago") {
    const dataObj = asObj(root.data) ?? root;
    const statusMp = (asStr(root.status) ?? asStr(dataObj.status) ?? "").toLowerCase();
    const isPaid = statusMp === "approved" || statusMp === "accredited";
    const externalChargeId =
      asStr(dataObj.id) ??
      (typeof dataObj.id === "number" ? String(dataObj.id) : null) ??
      asStr(root.id) ??
      (typeof root.id === "number" ? String(root.id) : null) ??
      "";
    if (!externalChargeId) return null;

    const amountCents = extrairCentavos(
      root.amount_cents ?? dataObj.amount_cents,
      root.transaction_amount ?? dataObj.transaction_amount,
    );
    const payer = asObj(root.payer) ?? asObj(dataObj.payer);
    const payerPhone = asObj(payer?.phone);
    const phoneStr = payerPhone
      ? `${asStr(payerPhone.area_code) ?? ""}${asStr(payerPhone.number) ?? ""}`
      : asStr(payer?.phone);
    const extRef = asStr(root.external_reference) ?? asStr(dataObj.external_reference);

    return {
      isPaid,
      currency: moedaInformada(root.currency_id, dataObj.currency_id),
      externalChargeId,
      amountCents,
      customerName:
        [asStr(payer?.first_name), asStr(payer?.last_name)].filter(Boolean).join(" ").trim() ||
        null,
      customerEmail: asStr(payer?.email),
      customerPhoneE164: normalizarTelefoneE164Flexivel(phoneStr),
      leadIdHint: extrairUuidSeValido(extRef),
      referenceId: extRef,
      description: asStr(root.description) ?? "Recebimento via Mercado Pago",
    };
  }

  // 5. Generic JSON
  const statusGen = (asStr(root.status) ?? asStr(root.event))?.toLowerCase();
  if (!statusGen) return null;
  const isPaid = ["paid", "approved", "confirmed", "succeeded", "pago", "payment.paid"].includes(
    statusGen,
  );
  const externalChargeId =
    asStr(root.external_charge_id) ??
    asStr(root.charge_id) ??
    asStr(root.transaction_id) ??
    asStr(root.id) ??
    "";
  if (!externalChargeId) return null;

  const amountCents = extrairCentavos(
    root.amount_cents ?? root.value_cents,
    root.amount ?? root.value,
  );
  const refGen = asStr(root.lead_id) ?? asStr(root.reference_id) ?? null;

  return {
    isPaid,
    currency: moedaInformada(root.currency, root.currency_id),
    externalChargeId,
    amountCents,
    customerName: asStr(root.customer_name) ?? asStr(root.name),
    customerEmail: asStr(root.customer_email) ?? asStr(root.email),
    customerPhoneE164: normalizarTelefoneE164Flexivel(
      asStr(root.customer_phone) ?? asStr(root.phone) ?? asStr(root.whatsapp),
    ),
    leadIdHint: extrairUuidSeValido(refGen),
    referenceId: refGen,
    description: asStr(root.description) ?? "Recebimento via Webhook de Pagamento",
  };
}

function compararSegredoSeguro(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyPaymentWebhookSignature(params: {
  provider: PaymentGatewayProvider;
  rawBody: string;
  headers: Headers;
  secret: string;
}): boolean {
  const { provider, rawBody, headers, secret } = params;
  if (!secret) return true;

  if (provider === "stripe") {
    const sigHeader = headers.get("stripe-signature")?.trim() ?? "";
    if (!sigHeader) return false;
    const partes = Object.fromEntries(
      sigHeader.split(",").map((p) => {
        const [k, v] = p.trim().split("=");
        return [k ?? "", v ?? ""];
      }),
    );
    const ts = partes.t ?? "";
    const v1 = partes.v1 ?? "";
    if (!ts || !v1) return false;
    const esperadoStripe = createHmac("sha256", secret)
      .update(`${ts}.${rawBody}`, "utf8")
      .digest("hex");
    return compararSegredoSeguro(v1.toLowerCase(), esperadoStripe.toLowerCase());
  }

  if (provider === "asaas") {
    const asaasToken = headers.get("asaas-access-token")?.trim() ?? "";
    if (!asaasToken) return false;
    return compararSegredoSeguro(asaasToken, secret);
  }

  const tokenDireto =
    headers.get("x-webhook-token")?.trim() ||
    headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ||
    "";
  if (tokenDireto && compararSegredoSeguro(tokenDireto, secret)) {
    return true;
  }

  const assinaturaHeader =
    headers.get("x-hub-signature-256")?.trim() ||
    headers.get("x-pagbank-signature")?.trim() ||
    headers.get("x-webhook-signature")?.trim() ||
    "";
  if (!assinaturaHeader) return false;

  const limpo = assinaturaHeader.replace(/^sha256=/i, "");
  const esperadoHex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return compararSegredoSeguro(limpo.toLowerCase(), esperadoHex.toLowerCase());
}

type EstadoDeBoasVindas =
  | "not_requested"
  | "blocked"
  | "unconfirmed"
  | "queued"
  | "sending"
  | "failed"
  | "sent"
  | "delivered"
  | "read";

// A cobrança já gerou uma entrada. Esta etapa opcional não deve reabrir
// conversa sem destino autorizado, nem decidir por uma segunda tentativa.
async function enviarBoasVindasDoPagamento(
  admin: SupabaseClient,
  endpoint: {
    id: string;
    organization_id: string;
    send_welcome_whatsapp: boolean;
    welcome_template: string;
  },
  contatoId: string | null,
  evento: NormalizedPaymentChargeEvent,
  requestId: string,
): Promise<EstadoDeBoasVindas> {
  const modelo = asStr(endpoint.welcome_template);
  if (!endpoint.send_welcome_whatsapp || !modelo) return "not_requested";
  const telefone = evento.customerPhoneE164;
  if (!contatoId || !telefone) return "blocked";
  const orgId = endpoint.organization_id;
  const sessao = await escolherSessaoParaEnvio(admin, orgId, { preferirTelefone: true });
  if (!sessao?.id) return "blocked";

  // O seletor geral também contempla canais sem telefone e sessões fora do ar.
  // O envio de boas-vindas só é válido no canal telefônico disponível agora.
  const { data: canal, error: erroCanal } = await admin
    .from("channel_sessions")
    .select("provider, metadata")
    .eq("organization_id", orgId)
    .eq("id", sessao.id)
    .eq("status", "WORKING")
    .is("archived_at", null)
    .maybeSingle();
  const meta = asObj(canal?.metadata);
  if (erroCanal || !canal || !meta || canalDesativado(meta) ||
      (DISABLED_KEY in meta && typeof meta[DISABLED_KEY] !== "boolean") ||
      !PROVIDERS_DE_TELEFONE.some((provedor) => provedor === canal.provider)) {
    return "blocked";
  }
  // Exigir abertura explícita mesmo em canais legados. Uma configuração
  // ausente, parcial ou contraditória não pode abrir o envio automático.
  const aberto = meta.ai_gate === "open" &&
    (meta.ai_gate_mode === undefined || meta.ai_gate_mode === "open");
  const teste = preGoLiveAtivo(meta) && numeroPodeTestar(telefone, lerNumerosDeTeste(meta));
  if (!aberto && !teste) return "blocked";

  // O contato pode ter sido escolhido pelo negócio ou pelo e-mail. Validar o
  // destinatário efetivo, que pode diferir do telefone informado no pagamento.
  const { data: contato, error: erroContato } = await admin
    .from("contacts")
    .select("phone_number")
    .eq("organization_id", orgId)
    .eq("id", contatoId)
    .eq("is_blocked", false)
    .eq("is_anonymized", false)
    .is("blocked_at", null)
    .is("is_merged_into", null)
    .maybeSingle();
  const destino = asStr(contato?.phone_number);
  if (erroContato || !destino || !samePhone(telefone, destino)) return "blocked";
  if (teste && !numeroPodeTestar(destino, lerNumerosDeTeste(meta))) return "blocked";

  const conversaId = await ensureConversation(admin, orgId, contatoId, sessao.id);
  if (!conversaId) return "blocked";
  const primeiroNome = evento.customerName?.split(/\s+/)[0] || "cliente";
  const mensagem = await sendMessageHandler(
    admin,
    { organization_id: orgId, actor: { type: "webhook_source", id: endpoint.id }, requestId },
    {
      conversation_id: conversaId,
      type: "text",
      body: modelo.replaceAll("{{nome}}", primeiroNome).trim(),
    },
  );
  if (!mensagem?.id || mensagem.organization_id !== orgId ||
      mensagem.channel_session_id !== sessao.id || mensagem.contact_id !== contatoId ||
      mensagem.conversation_id !== conversaId || mensagem.direction !== "outbound" ||
      mensagem.type !== "text") {
    return "unconfirmed";
  }
  // O próprio handler pode persistir "sent" sem external_id em colisão com
  // o eco. O ID local e o estado gravado são o comprovante do envio.
  switch (mensagem.status) {
    case "sent":
    case "delivered":
    case "read":
    case "queued":
    case "sending":
    case "failed":
      return mensagem.status;
    default:
      return "unconfirmed";
  }
}

export interface ProcessPaymentWebhookResult {
  ok: boolean;
  ignored?: boolean;
  duplicate?: boolean;
  reason?: string;
  financialEntryId?: string | null;
  leadId?: string | null;
  welcomeSent?: boolean;
}

export async function processPaymentGatewayWebhook(params: {
  admin: SupabaseClient;
  pathToken: string;
  rawBody: string;
  parsedBody: unknown;
  headers: Headers;
  requestId: string;
}): Promise<{ status: number; body: ProcessPaymentWebhookResult }> {
  const { admin, pathToken, rawBody, parsedBody, headers, requestId } = params;

  const { data: endpointData, error: epErr } = await admin
    .from("payment_webhook_endpoints")
    .select("*")
    .eq("path_token", pathToken)
    .maybeSingle();

  if (epErr || !endpointData) {
    return { status: 404, body: { ok: false, reason: "endpoint_not_found" } };
  }

  const endpoint = endpointData as {
    id: string;
    organization_id: string;
    name: string;
    gateway_provider: PaymentGatewayProvider;
    secret_encrypted: string | null;
    account_id: string;
    account_plan_id: string | null;
    pipeline_id: string | null;
    won_stage_id: string | null;
    send_welcome_whatsapp: boolean;
    welcome_template: string;
    is_active: boolean;
  };

  if (!endpoint.is_active) {
    return { status: 200, body: { ok: true, ignored: true, reason: "endpoint_inactive" } };
  }

  const orgId = endpoint.organization_id;

  if (endpoint.secret_encrypted) {
    const secret = await decryptWebhookSecret(admin, endpoint.secret_encrypted);
    if (!secret) {
      logger.error(
        "[payment-webhook] segredo do endpoint nao decifra — notificacao recusada (fail-closed)",
        {
          organizationId: orgId,
          endpointId: endpoint.id,
          gatewayProvider: endpoint.gateway_provider,
          requestId,
        },
      );
      await audit({
        action: "webhook.inbound_invalid_signature",
        actorUserId: null,
        bypassedRls: true,
        organizationId: orgId,
        resourceType: "payment_webhook_endpoints",
        resourceId: endpoint.id,
        requestId,
        metadata: {
          reason: "secret_decrypt_failed",
          gateway_provider: endpoint.gateway_provider,
        },
      });
      return { status: 401, body: { ok: false, reason: "secret_decrypt_failed" } };
    }
    if (
      !verifyPaymentWebhookSignature({
        provider: endpoint.gateway_provider,
        rawBody,
        headers,
        secret,
      })
    ) {
      await audit({
        action: "webhook.inbound_invalid_signature",
        actorUserId: null,
        bypassedRls: true,
        organizationId: orgId,
        resourceType: "payment_webhook_endpoints",
        resourceId: endpoint.id,
        requestId,
        metadata: {
          reason: "invalid_signature",
          gateway_provider: endpoint.gateway_provider,
        },
      });
      return { status: 401, body: { ok: false, reason: "invalid_signature" } };
    }
  }

  const { data: orgRow, error: orgErr } = await admin
    .from("organizations")
    .select("status")
    .eq("id", orgId)
    .maybeSingle();

  if (orgErr) {
    throw new Error(`Falha ao verificar status da organização: ${orgErr.message}`);
  }
  if (!ehOperante((orgRow as { status?: string | null } | null)?.status)) {
    return {
      status: 403,
      body: { ok: false, ignored: true, reason: "organization_inactive" },
    };
  }

  const normalized = normalizarParaConferencia(endpoint.gateway_provider, parsedBody);
  if (!normalized) {
    return { status: 422, body: { ok: false, reason: "unrecognized_payload" } };
  }

  if (!normalized.isPaid || normalized.amountCents <= 0) {
    return {
      status: 200,
      body: { ok: true, ignored: true, reason: "event_not_paid_or_zero_amount" },
    };
  }

  if (normalized.aguardandoCredito) {
    return { status: 200, body: { ok: true, ignored: true, reason: "payment_not_received" } };
  }
  if (!Number.isSafeInteger(normalized.amountCents) ||
      (normalized.currency === undefined
        ? endpoint.gateway_provider !== "generic"
        : !MOEDAS_SERVIDAS.some((moeda) => moeda === normalized.currency))) {
    return { status: 422, body: { ok: false, reason: "invalid_payment_amount_or_currency" } };
  }
  const stripe = endpoint.gateway_provider === "stripe"
    ? referenciasStripe(parsedBody, normalized) : null;
  const pendente = {
    status: 503, body: { ok: false, reason: "payment_not_confirmed" },
  };
  const conflito = {
    status: 409, body: { ok: false, reason: "payment_receipt_conflict" },
  };
  if (endpoint.gateway_provider === "stripe" && !stripe) return conflito;
  const cobranca = stripe ? stripe.intent : normalized.externalChargeId;
  const referencias = stripe?.referencias ?? [normalized.externalChargeId];
  const mesmoValor = (valor: unknown) =>
    valor === normalized.amountCents || valor === String(normalized.amountCents);

  // Só o lançamento efetivo confirma uma baixa. A reserva pode pertencer a
  // outra requisição ainda em curso ou ter sobrevivido à perda da resposta.
  const camposRecibo =
    "id, financial_entry_id, lead_id, lead_won_pending, welcome_sent, amount_cents, currency";
  const camposEntrada =
    "id, organization_id, account_id, amount_cents, currency, direction, status";

  const entradaConfere = (entrada: Record<string, unknown> | null, moeda: string) =>
    typeof entrada?.id === "string" && entrada.id.length > 0 &&
    entrada.organization_id === orgId && entrada.account_id === endpoint.account_id &&
    entrada.status === "paid" && entrada.direction === "in" &&
    mesmoValor(entrada.amount_cents) && entrada.currency === moeda;

  const conferirRecibo = async () => {
    const leituras = await Promise.all(referencias.map((id) => admin
      .from("payment_webhook_receipts")
      .select(camposRecibo)
      .eq("organization_id", orgId)
      .eq("gateway_provider", endpoint.gateway_provider)
      .eq("external_charge_id", id)
      .maybeSingle()));
    if (leituras.some((r) => r.error)) return pendente;
    const existentes = leituras.flatMap((r) => r.data ? [r.data] : []);
    if (existentes.length > 1) return conflito;
    const recibo = existentes[0];
    if (!recibo) return null;
    if (!mesmoValor(recibo.amount_cents) ||
        (normalized.currency !== undefined && recibo.currency !== normalized.currency)) {
      return conflito;
    }
    if (!recibo.financial_entry_id || !recibo.currency || recibo.lead_won_pending) return pendente;
    const { data: entrada, error: erroBaixa } = await admin
      .from("financial_entries")
      .select(camposEntrada)
      .eq("organization_id", orgId)
      .eq("id", recibo.financial_entry_id)
      .maybeSingle();
    if (erroBaixa || !entrada) return pendente;
    if (entrada.id !== recibo.financial_entry_id || !entradaConfere(entrada, recibo.currency)) {
      return conflito;
    }
    return {
      status: 200,
      body: {
        ok: true,
        duplicate: true,
        financialEntryId: recibo.financial_entry_id,
        leadId: recibo.lead_id,
        welcomeSent: recibo.welcome_sent,
      },
    };
  };

  const anterior = await conferirRecibo();
  if (anterior) return anterior;
  if (!cobranca) return conflito;

  // Uma conta inativada não invalida a baixa histórica, mas impede uma nova.
  const { data: conta, error: erroConta } = await admin
    .from("financial_accounts")
    .select("id, currency, is_active")
    .eq("organization_id", orgId)
    .eq("id", endpoint.account_id)
    .eq("is_active", true)
    .maybeSingle();
  if (erroConta) return pendente;
  if (!conta || conta.id !== endpoint.account_id || conta.is_active !== true ||
      !MOEDAS_SERVIDAS.some((moeda) => moeda === conta.currency) ||
      (normalized.currency !== undefined && conta.currency !== normalized.currency)) {
    return { status: 422, body: { ok: false, reason: "invalid_payment_account" } };
  }
  const currency = conta.currency;
  if (endpoint.account_plan_id) {
    const { data: plano, error: erroPlano } = await admin
      .from("account_plans")
      .select("id")
      .eq("organization_id", orgId)
      .eq("id", endpoint.account_plan_id)
      .eq("direction", "in")
      .eq("is_active", true)
      .maybeSingle();
    if (erroPlano) return pendente;
    if (plano?.id !== endpoint.account_plan_id) {
      return { status: 422, body: { ok: false, reason: "invalid_payment_plan" } };
    }
  }

  const agora = new Date();
  const agoraIso = agora.toISOString();
  const hoje = agoraIso.slice(0, 10);

  // Reserva recibo idempotente antes dos efeitos colaterais (pega corrida simultânea via unique constraint)
  const { data: reciboCriado, error: reciboErr } = await admin
    .from("payment_webhook_receipts")
    .insert({
      organization_id: orgId,
      endpoint_id: endpoint.id,
      gateway_provider: endpoint.gateway_provider,
      external_charge_id: cobranca,
      amount_cents: normalized.amountCents,
      currency,
    })
    .select("id")
    .maybeSingle();

  if (reciboErr || !reciboCriado?.id) {
    if (reciboErr?.code === "23505") return (await conferirRecibo()) ?? pendente;
    return pendente;
  }

  const receiptId = reciboCriado.id;
  let estadoBoasVindas: EstadoDeBoasVindas = "not_requested";
  const registrarPendencia = async (financialEntryId: string | null, liberada = false) => {
    await audit({
      action: "financeiro.payment_webhook_pending",
      actorUserId: null,
      bypassedRls: true,
      organizationId: orgId,
      resourceType: "payment_webhook_receipts",
      resourceId: receiptId,
      requestId,
      metadata: {
        endpoint_id: endpoint.id,
        financial_entry_id: financialEntryId,
        reserva_liberada: liberada,
        welcome_status: estadoBoasVindas,
        gateway_provider: endpoint.gateway_provider,
      },
    });
    return pendente;
  };

  // Nunca apagar a reserva se o banco puder ter confirmado a entrada.
  const baixa = await Promise.resolve(admin
    .from("financial_entries")
    .insert({
      organization_id: orgId,
      account_id: endpoint.account_id,
      account_plan_id: endpoint.account_plan_id,
      direction: "in",
      amount_cents: normalized.amountCents,
      currency,
      description: normalized.description.slice(0, 280),
      entry_date: hoje,
      competence_date: hoje,
      due_date: hoje,
      status: "paid",
      paid_at: agoraIso,
      origin: "manual",
    })
    .select(camposEntrada)
    .single()).catch(() => null);

  // São rejeições explícitas pelo PostgreSQL antes de qualquer efeito. Em
  // timeout, erro genérico, conflito único ou resposta parcial, não se libera.
  const rejeitada = baixa?.error && !baixa.data &&
    ((baixa.status === 409 && baixa.error.code === "23503") ||
     (baixa.status === 400 && ["23502", "23514", "22003"].includes(baixa.error.code)));
  if (rejeitada) {
    const liberar = await Promise.resolve(admin
      .from("payment_webhook_receipts")
      .delete()
      .eq("organization_id", orgId)
      .eq("endpoint_id", endpoint.id)
      .eq("id", receiptId)
      .is("financial_entry_id", null)
      .select("id")
      .maybeSingle()).catch(() => null);
    return registrarPendencia(null, !liberar?.error && liberar?.data?.id === receiptId);
  }
  if (!baixa || baixa.error || !baixa.data || !entradaConfere(baixa.data, currency)) {
    return registrarPendencia(null);
  }
  const financialEntryId = baixa.data.id;

  // A baixa já foi confirmada. Um vínculo inconclusivo exige conferência do
  // CRM, nunca uma nova baixa ou uma mensagem para um destinatário incerto.
  const crm = await vincularPagamentoAoCrm(admin, endpoint, normalized, currency, requestId, {
    reciboId: receiptId, lancamentoId: financialEntryId,
  })
    .catch(() => ({ contactId: null, leadId: null, estado: "conferir" as const }));
  const { contactId, leadId } = crm;
  if (crm.estado === "conferir") {
    logger.warn("[payment-webhook] conferir vínculo do negócio", { orgId, requestId });
  }

  try {
    estadoBoasVindas = await enviarBoasVindasDoPagamento(
      admin, endpoint, crm.estado === "conferir" ? null : contactId, normalized, requestId,
    );
  } catch {
    estadoBoasVindas = "unconfirmed";
    logger.warn("[payment-webhook] boas-vindas sem confirmação", { orgId, requestId });
  }
  const welcomeSent = estadoBoasVindas === "sent" ||
    estadoBoasVindas === "delivered" || estadoBoasVindas === "read";

  // Se este pagamento mudou o negócio para ganho, a RPC já confirmou a baixa e
  // o vínculo. Só falta anotar as boas-vindas. Nunca substituir o vínculo da RPC
  // por nulos se a resposta se perdeu depois do commit.
  const concluir = crm.estado === "ganho" && leadId && contactId
    ? admin.from("payment_webhook_receipts").update({ welcome_sent: welcomeSent, lead_won_pending: false })
        .eq("financial_entry_id", financialEntryId).eq("contact_id", contactId).eq("lead_id", leadId)
        .not("lead_won_event_id", "is", null).eq("lead_won_pending", true).eq("welcome_sent", false)
    : admin.from("payment_webhook_receipts").update({
        financial_entry_id: financialEntryId,
        contact_id: contactId,
        lead_id: leadId,
        welcome_sent: welcomeSent,
      }).is("financial_entry_id", null);
  const vinculo = await Promise.resolve(concluir
    .eq("organization_id", orgId)
    .eq("endpoint_id", endpoint.id)
    .eq("id", receiptId)
    .select(camposRecibo)
    .maybeSingle()).catch(() => null);
  const atualizado = vinculo?.data;
  if (vinculo?.error || !atualizado || atualizado.id !== receiptId ||
      atualizado.financial_entry_id !== financialEntryId || atualizado.lead_won_pending ||
      !mesmoValor(atualizado.amount_cents) || atualizado.currency !== currency ||
      atualizado.lead_id !== leadId || atualizado.welcome_sent !== welcomeSent) {
    // A confirmação pode ter se perdido na rede depois do commit.
    const confirmado = await conferirRecibo().catch(() => pendente);
    if (!confirmado?.body.ok || !("financialEntryId" in confirmado.body) ||
        confirmado.body.financialEntryId !== financialEntryId ||
        confirmado.body.leadId !== leadId || confirmado.body.welcomeSent !== welcomeSent) {
      return registrarPendencia(financialEntryId);
    }
  }

  // Audit estritamente sem texto livre sobre a pessoa (`audit-financeiro-nao-guarda-texto-livre`)
  try {
    await audit({
      action: "financeiro.payment_webhook_settled",
      actorUserId: null,
      bypassedRls: true,
      organizationId: orgId,
      resourceType: "financial_entry",
      resourceId: financialEntryId,
      requestId,
      metadata: {
        endpoint_id: endpoint.id,
        lead_id: leadId,
        crm_status: crm.estado,
        gateway_provider: endpoint.gateway_provider,
        amount_cents: normalized.amountCents,
        direction: "in",
        status: "paid",
        welcome_sent: welcomeSent,
        welcome_status: estadoBoasVindas,
      },
    });
  } catch {
    // A entrada e o recibo já estão confirmados. A indisponibilidade do
    // registro de conferência não deve disparar nova tentativa de cobrança.
    logger.warn("[payment-webhook] auditoria do recebimento indisponível", { orgId, requestId });
  }

  // O contador também alimenta o catálogo. Somar 1 à leitura inicial perde
  // pagamentos simultâneos. Uma contagem antiga nunca pode substituir a nova.
  // A estatística não deve transformar uma baixa confirmada em falha do webhook.
  try {
    const contagem = await admin.from("payment_webhook_receipts")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("endpoint_id", endpoint.id)
      .not("financial_entry_id", "is", null);
    const total = contagem.count;
    if (contagem.error || total === null || !Number.isSafeInteger(total) || total < 1) {
      throw new Error("contagem_indisponivel");
    }
    const registrado = await admin.from("payment_webhook_endpoints")
      .update({ events_processed: total, last_event_at: agoraIso, updated_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .eq("id", endpoint.id)
      .lt("events_processed", total);
    if (registrado.error) throw new Error("contador_indisponivel");
  } catch {
    logger.warn("[payment-webhook] contador indisponível", { orgId, requestId });
  }

  return {
    status: 200,
    body: {
      ok: true,
      financialEntryId,
      leadId,
      welcomeSent,
    },
  };
}
