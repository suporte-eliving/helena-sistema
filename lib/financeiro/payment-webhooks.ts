import { createHmac, timingSafeEqual } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { audit } from "@/lib/audit";
import { ensureConversation, escolherSessaoParaEnvio } from "@/lib/automation/start-conversation";
import { moedaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { logger } from "@/lib/logger";
import { buildNormalizedPhoneVariants } from "@/lib/maestro/whatsapp-command";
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

export function normalizePaymentGatewayPayload(
  provider: PaymentGatewayProvider,
  rawPayload: unknown,
): NormalizedPaymentChargeEvent | null {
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
      statusRaw === "AUTHORIZED" ||
      statusRaw === "3" ||
      statusRaw === "4" ||
      statusRaw === "AVAILABLE";

    const amountObj = asObj(firstCharge.amount) ?? asObj(root.amount);
    const amountCents = extrairCentavos(
      amountObj?.value ?? firstCharge.amount_cents ?? root.amount_cents,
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
      isPaid,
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
    const isPaid =
      event === "PAYMENT_RECEIVED" ||
      event === "PAYMENT_CONFIRMED" ||
      payStatus === "RECEIVED" ||
      payStatus === "CONFIRMED" ||
      payStatus === "RECEIVED_IN_CASH";

    const externalChargeId = asStr(payment.id) ?? asStr(root.id) ?? "";
    if (!externalChargeId) return null;

    const amountCents = extrairCentavos(
      payment.valueCents ?? payment.amount_cents,
      payment.value ?? payment.netValue,
    );
    const externalRef = asStr(payment.externalReference) ?? asStr(root.externalReference);

    return {
      isPaid,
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
    const isPaid =
      eventType === "checkout.session.completed" ||
      eventType === "invoice.paid" ||
      eventType === "payment_intent.succeeded" ||
      statusObj === "paid" ||
      statusObj === "succeeded";

    const externalChargeId = asStr(obj.id) ?? asStr(root.id) ?? "";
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
  const statusGen = (asStr(root.status) ?? asStr(root.event) ?? "paid").toLowerCase();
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
    events_processed: number;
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

  const normalized = normalizePaymentGatewayPayload(endpoint.gateway_provider, parsedBody);
  if (!normalized) {
    return { status: 422, body: { ok: false, reason: "unrecognized_payload" } };
  }

  if (!normalized.isPaid || normalized.amountCents <= 0) {
    return {
      status: 200,
      body: { ok: true, ignored: true, reason: "event_not_paid_or_zero_amount" },
    };
  }

  // Idempotência estrita por organização + gateway + identificador da cobrança
  const { data: reciboExistente } = await admin
    .from("payment_webhook_receipts")
    .select("id, financial_entry_id, lead_id, welcome_sent")
    .eq("organization_id", orgId)
    .eq("gateway_provider", endpoint.gateway_provider)
    .eq("external_charge_id", normalized.externalChargeId)
    .maybeSingle();

  if (reciboExistente) {
    return {
      status: 200,
      body: {
        ok: true,
        duplicate: true,
        financialEntryId: (reciboExistente as { financial_entry_id: string | null }).financial_entry_id,
        leadId: (reciboExistente as { lead_id: string | null }).lead_id,
        welcomeSent: Boolean((reciboExistente as { welcome_sent: boolean }).welcome_sent),
      },
    };
  }

  // Resolve conta financeira e moeda da organização no servidor
  const { data: conta } = await admin
    .from("financial_accounts")
    .select("id, currency, is_active")
    .eq("organization_id", orgId)
    .eq("id", endpoint.account_id)
    .maybeSingle();

  const moedaOrg = await moedaDaOrganizacao(admin, orgId);
  const currency =
    conta && typeof conta.currency === "string" && conta.currency.length === 3
      ? conta.currency
      : moedaOrg;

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
      external_charge_id: normalized.externalChargeId,
      amount_cents: normalized.amountCents,
      currency,
    })
    .select("id")
    .maybeSingle();

  if (reciboErr || !reciboCriado) {
    if (reciboErr?.code === "23505") {
      return { status: 200, body: { ok: true, duplicate: true } };
    }
    throw new Error(`Falha ao registrar recibo do webhook financeiro: ${reciboErr?.message ?? "sem_id"}`);
  }

  const receiptId = (reciboCriado as { id: string }).id;

  // 1. Baixa automática em `financial_entries` na conta configurada (ex.: PagSeguro)
  const { data: lancamento, error: entryErr } = await admin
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
    .select("id")
    .single();

  if (entryErr || !lancamento) {
    await admin
      .from("payment_webhook_receipts")
      .delete()
      .eq("organization_id", orgId)
      .eq("id", receiptId);
    throw new Error(`Falha ao lançar entrada financeira paga: ${entryErr?.message ?? "sem_id"}`);
  }

  const financialEntryId = (lancamento as { id: string }).id;

  // 2. Localiza contato e negócio no funil e move para Ganho (`Fechou negócio`)
  let contactId: string | null = null;
  let leadId: string | null = null;

  if (normalized.leadIdHint) {
    const { data: leadDireto } = await admin
      .from("crm_leads")
      .select("id, contact_id, value_cents")
      .eq("organization_id", orgId)
      .eq("id", normalized.leadIdHint)
      .maybeSingle();
    if (leadDireto) {
      leadId = (leadDireto as { id: string }).id;
      contactId = (leadDireto as { contact_id: string | null }).contact_id;
    }
  }

  if (!contactId && normalized.customerPhoneE164) {
    const variantes = [...buildNormalizedPhoneVariants(normalized.customerPhoneE164)];
    const candidatosTel = [
      normalized.customerPhoneE164,
      ...variantes.map((v) => `+${v}`),
      ...variantes,
    ];
    const { data: contatosTel } = await admin
      .from("contacts")
      .select("id")
      .eq("organization_id", orgId)
      .in("phone_number", candidatosTel)
      .limit(1);
    if (contatosTel && contatosTel[0]) {
      contactId = (contatosTel[0] as { id: string }).id;
    }
  }

  if (!contactId && normalized.customerEmail) {
    const { data: contatosEmail } = await admin
      .from("contacts")
      .select("id")
      .eq("organization_id", orgId)
      .ilike("email", normalized.customerEmail)
      .limit(1);
    if (contatosEmail && contatosEmail[0]) {
      contactId = (contatosEmail[0] as { id: string }).id;
    }
  }

  if (!contactId && (normalized.customerPhoneE164 || normalized.customerEmail)) {
    const { data: novoContato } = await admin
      .from("contacts")
      .insert({
        organization_id: orgId,
        name: normalized.customerName ?? normalized.customerEmail ?? "Cliente Pagamento Confirmado",
        phone_number: normalized.customerPhoneE164,
        email: normalized.customerEmail,
        source: "webhook",
      })
      .select("id")
      .maybeSingle();
    if (novoContato) {
      contactId = (novoContato as { id: string }).id;
    }
  }

  if (!leadId && contactId) {
    const { data: leadAberto } = await admin
      .from("crm_leads")
      .select("id, value_cents")
      .eq("organization_id", orgId)
      .eq("contact_id", contactId)
      .eq("status", "open")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (leadAberto) {
      leadId = (leadAberto as { id: string }).id;
    } else if (endpoint.pipeline_id && endpoint.won_stage_id) {
      const { data: leadCriado } = await admin
        .from("crm_leads")
        .insert({
          organization_id: orgId,
          pipeline_id: endpoint.pipeline_id,
          stage_id: endpoint.won_stage_id,
          contact_id: contactId,
          title: normalized.customerName ?? "Assinatura Confirmada",
          value_cents: normalized.amountCents,
          currency,
          source: "webhook",
        })
        .select("id")
        .maybeSingle();
      if (leadCriado) {
        leadId = (leadCriado as { id: string }).id;
      }
    }
  }

  if (leadId) {
    await admin
      .from("crm_leads")
      .update({
        value_cents: normalized.amountCents,
        currency,
        updated_at: agoraIso,
      })
      .eq("organization_id", orgId)
      .eq("id", leadId)
      .or("value_cents.is.null,value_cents.eq.0");

    try {
      await encerraDemanda(
        admin,
        {
          organization_id: orgId,
          actor: { type: "webhook_source", id: endpoint.id },
          requestId,
        },
        {
          leadId,
          desfecho: "won",
          motivo: "Pagamento confirmado automaticamente",
          razaoNaTimeline: `Pagamento confirmado (${endpoint.gateway_provider})`,
        },
      );
    } catch (winErr) {
      // Se o funil tiver campo customizado obrigatório que impediu o fecho padrão, move direto para a etapa Ganho configurada
      if (endpoint.won_stage_id) {
        await admin
          .from("crm_leads")
          .update({
            stage_id: endpoint.won_stage_id,
            updated_at: agoraIso,
          })
          .eq("organization_id", orgId)
          .eq("id", leadId);
      } else {
        logger.warn("[payment-webhook] nao foi possivel encerrar lead automaticamente", {
          orgId,
          leadId,
          error: winErr instanceof Error ? winErr.message : String(winErr),
        });
      }
    }
  }

  // 3. Mensagem de boas-vindas no WhatsApp (respeitando a trava pre_go_live da sessão!)
  let welcomeSent = false;
  if (
    endpoint.send_welcome_whatsapp &&
    endpoint.welcome_template.trim().length > 0 &&
    contactId &&
    normalized.customerPhoneE164
  ) {
    try {
      const sessao = await escolherSessaoParaEnvio(admin, orgId, { preferirTelefone: true });
      if (sessao?.id) {
        const sessaoId = sessao.id;
        const { data: sessaoMetaRow } = await admin
          .from("channel_sessions")
          .select("metadata")
          .eq("organization_id", orgId)
          .eq("id", sessaoId)
          .maybeSingle();

        const meta = asObj((sessaoMetaRow as { metadata?: unknown } | null)?.metadata);
        const emAllowlistPreGoLive =
          meta?.ai_gate === "allowlist" || meta?.ai_gate_mode === "pre_go_live";
        const numerosTeste = Array.isArray(meta?.ai_test_phone_numbers)
          ? (meta.ai_test_phone_numbers as unknown[]).filter((x): x is string => typeof x === "string")
          : [];

        let liberadoParaEnviar = !emAllowlistPreGoLive;
        if (emAllowlistPreGoLive && numerosTeste.length > 0) {
          const varsCliente = buildNormalizedPhoneVariants(normalized.customerPhoneE164);
          liberadoParaEnviar = numerosTeste.some((num) => {
            for (const v of buildNormalizedPhoneVariants(num)) {
              if (varsCliente.has(v)) return true;
            }
            return false;
          });
        }

        if (liberadoParaEnviar) {
          const convId = await ensureConversation(admin, orgId, contactId, sessaoId);
          if (convId) {
            const primeiroNome = normalized.customerName?.split(/\s+/)[0] || "cliente";
            const bodyWelcome = endpoint.welcome_template
              .replaceAll("{{nome}}", primeiroNome)
              .trim();

            await sendMessageHandler(
              admin,
              {
                organization_id: orgId,
                actor: { type: "webhook_source", id: endpoint.id },
                requestId,
              },
              {
                conversation_id: convId,
                type: "text",
                body: bodyWelcome,
              },
            );
            welcomeSent = true;
          }
        }
      }
    } catch (waErr) {
      logger.warn("[payment-webhook] falha best-effort nas boas-vindas de WhatsApp", {
        orgId,
        contactId,
        error: waErr instanceof Error ? waErr.message : String(waErr),
      });
    }
  }

  await Promise.all([
    admin
      .from("payment_webhook_receipts")
      .update({
        financial_entry_id: financialEntryId,
        contact_id: contactId,
        lead_id: leadId,
        welcome_sent: welcomeSent,
      })
      .eq("organization_id", orgId)
      .eq("id", receiptId),
    admin
      .from("payment_webhook_endpoints")
      .update({
        events_processed: (endpoint.events_processed ?? 0) + 1,
        last_event_at: agoraIso,
        updated_at: agoraIso,
      })
      .eq("organization_id", orgId)
      .eq("id", endpoint.id),
  ]);

  // Audit estritamente sem texto livre sobre a pessoa (`audit-financeiro-nao-guarda-texto-livre`)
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
      gateway_provider: endpoint.gateway_provider,
      amount_cents: normalized.amountCents,
      direction: "in",
      status: "paid",
      welcome_sent: welcomeSent,
    },
  });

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
