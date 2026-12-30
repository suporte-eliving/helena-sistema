import { randomBytes, randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { origemLocalDosCabecalhos } from "@/lib/agenda/google/config";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { validarDestinoDoWebhook } from "@/lib/financeiro/conta-do-webhook";
import { upsertPaymentWebhookSchema } from "@/lib/financeiro/payment-webhooks";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

export const dynamic = "force-dynamic";

const PUBLIC_ENDPOINT_COLS =
  "id, name, gateway_provider, path_token, account_id, account_plan_id, pipeline_id, won_stage_id, send_welcome_whatsapp, welcome_template, is_active, events_processed, last_event_at, created_at, updated_at";

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("manager", {
    requestId,
    resource: "payment_webhook_endpoints",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const baseUrl = (
    origemLocalDosCabecalhos(req.headers) ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");

  const admin = createAdminClient();
  const [endpointsRes, receiptsRes, accountsRes, pipelinesRes, stagesRes] = await Promise.all([
    admin
      .from("payment_webhook_endpoints")
      .select(`${PUBLIC_ENDPOINT_COLS}, secret_encrypted, confirmados:payment_webhook_receipts(count)`)
      .eq("confirmados.organization_id", authz.org.orgId)
      .not("confirmados.financial_entry_id", "is", null)
      .eq("organization_id", authz.org.orgId)
      .order("created_at", { ascending: false }),
    admin
      .from("payment_webhook_receipts")
      .select(
        "id, endpoint_id, gateway_provider, external_charge_id, amount_cents, currency, financial_entry_id, lead_id, welcome_sent, processed_at",
      )
      .eq("organization_id", authz.org.orgId)
      .order("processed_at", { ascending: false })
      .limit(20),
    admin
      .from("financial_accounts")
      .select("id, name, kind, currency, is_active")
      .eq("organization_id", authz.org.orgId)
      .eq("is_active", true)
      .order("name", { ascending: true }),
    admin
      .from("crm_pipelines")
      .select("id, name, is_default")
      .eq("organization_id", authz.org.orgId)
      .eq("is_archived", false)
      .order("created_at", { ascending: true }),
    admin
      .from("crm_stages")
      .select("id, pipeline_id, name, is_won")
      .eq("organization_id", authz.org.orgId)
      .eq("is_archived", false)
      .eq("is_won", true),
  ]);

  // Uma falha parcial não pode virar lista vazia ou sugerir outra conta.
  const consultas = [endpointsRes, receiptsRes, accountsRes, pipelinesRes, stagesRes];
  if (consultas.some(({ error, data }) => error || !Array.isArray(data))) {
    return fail("internal_error", "Não foi possível carregar os webhooks financeiros.", 500, {
      requestId,
    });
  }

  // O total vem de todo o histórico vinculado ao caixa, não só dos 20 avisos recentes.
  const endpoints = [];
  for (const row of (endpointsRes.data ?? []) as Array<Record<string, unknown>>) {
    const hasSecret = Boolean(row.secret_encrypted);
    const token = String(row.path_token ?? "");
    const { secret_encrypted: _omit, confirmados, ...rest } = row;
    void _omit;
    const total = Array.isArray(confirmados) && confirmados.length === 1 ? confirmados[0]?.count : null;
    if (!Number.isSafeInteger(total) || total < 0) {
      return fail("internal_error", "Não foi possível carregar os webhooks financeiros.", 500, { requestId });
    }
    endpoints.push({
      ...rest,
      // Um recibo antigo pode ter saído da janela de retenção. O histórico
      // acumulado do gateway nunca regride por esse motivo.
      events_processed: Math.max(total, typeof row.events_processed === "number" ? row.events_processed : 0),
      has_secret: hasSecret,
      webhook_url: `${baseUrl}/api/v1/webhooks/payment/${token}`,
    });
  }

  // A ocorrência é histórica. Não se deduz o estado atual do negócio pela
  // falta de uma auditoria antiga, nem pela ausência de lead_id no recibo.
  const recibos = receiptsRes.data ?? [];
  const entradas = recibos.flatMap(({ financial_entry_id: id }) =>
    typeof id === "string" && id ? [id] : [],
  );
  const pendencias = new Set<string>();
  let crmReviewUnavailable = false;
  if (entradas.length > 0) {
    // O evento de baixa tem como recurso o lançamento, não o contato. Ler
    // só os identificadores das ocorrências da empresa entre os 20 recibos.
    try {
      const avisos = await admin.from("api_audit_log")
        .select("resource_id", { count: "exact" })
        .eq("organization_id", authz.org.orgId)
        .eq("resource_type", "financial_entry")
        .eq("action", "financeiro.payment_webhook_settled")
        .eq("metadata->>crm_status", "conferir")
        .in("resource_id", entradas)
        .limit(entradas.length);
      if (avisos.error || !Array.isArray(avisos.data) ||
          avisos.count !== avisos.data.length ||
          avisos.data.some((aviso) =>
            !aviso?.resource_id || entradas.filter((id) => id === aviso.resource_id).length !== 1,
          )) {
        crmReviewUnavailable = true;
      } else {
        for (const aviso of avisos.data) pendencias.add(aviso.resource_id);
      }
    } catch {
      crmReviewUnavailable = true;
    }
  }

  return ok(
    {
      endpoints,
      recentReceipts: recibos.map((recibo) => pendencias.has(recibo.financial_entry_id)
        ? { ...recibo, crm_status: "conferir" }
        : recibo),
      ...(crmReviewUnavailable ? { crmReviewUnavailable: true } : {}),
      accounts: accountsRes.data ?? [],
      pipelines: pipelinesRes.data ?? [],
      wonStages: stagesRes.data ?? [],
    },
    { requestId },
  );
}

export async function POST(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("manager", {
    requestId,
    resource: "payment_webhook_endpoints",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const body = await req.json().catch(() => null);
  const parsed = upsertPaymentWebhookSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Configuração de webhook de pagamento inválida.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const input = parsed.data;
  const admin = createAdminClient();
  const orgId = authz.org.orgId;

  // A edição é parcial. Se só um lado da configuração do funil mudar,
  // a etapa deve pertencer ao funil que continuará gravado.
  let pipelineId = input.pipelineId;
  let wonStageId = input.wonStageId;
  let atualizadoEm: string | null = null;
  let provedor: string = input.gatewayProvider;
  let planoId = input.accountPlanId;
  let pausandoCadastroAnterior = false;
  if (input.id) {
    const { data: anterior, error } = await admin
      .from("payment_webhook_endpoints")
      .select("pipeline_id, won_stage_id, updated_at, account_id, account_plan_id, gateway_provider")
      .eq("organization_id", orgId)
      .eq("id", input.id)
      .maybeSingle();
    if (error || !anterior?.updated_at) {
      return fail("internal_error", "Não foi possível atualizar o webhook financeiro.", 500, { requestId });
    }
    atualizadoEm = anterior.updated_at;
    if (!Object.hasOwn(body, "gatewayProvider")) provedor = anterior.gateway_provider;
    if (planoId === undefined) planoId = anterior.account_plan_id;
    pausandoCadastroAnterior = input.isActive === false && input.accountId === anterior.account_id
      && planoId === anterior.account_plan_id && provedor === anterior.gateway_provider;
    if (pipelineId === undefined) pipelineId = anterior.pipeline_id;
    if (wonStageId === undefined) wonStageId = anterior.won_stage_id;
  }

  const recusa = await validarDestinoDoWebhook(
    admin, orgId, input.accountId, planoId, provedor, pausandoCadastroAnterior,
  );
  if (recusa) return fail(recusa.code, recusa.message, recusa.status, { requestId });

  const [pipelineRes, stageRes] = await Promise.all([
    pipelineId
      ? admin
          .from("crm_pipelines")
          .select("id")
          .eq("organization_id", orgId)
          .eq("id", pipelineId)
          .maybeSingle()
      : Promise.resolve({ data: { id: "skipped" }, error: null }),
    wonStageId
      ? admin
          .from("crm_stages")
          .select("id, pipeline_id")
          .eq("organization_id", orgId)
          .eq("id", wonStageId)
          .maybeSingle()
      : Promise.resolve({ data: { id: "skipped", pipeline_id: null }, error: null }),
  ]);

  if (pipelineId && !pipelineRes.data) {
    return fail("validation_failed", "Funil inválido para esta organização.", 422, {
      requestId,
    });
  }
  if (wonStageId) {
    const stage = stageRes.data as { id: string; pipeline_id: string | null } | null;
    if (!stage) {
      return fail("validation_failed", "Etapa de ganho inválida para esta organização.", 422, {
        requestId,
      });
    }
    if (pipelineId && stage.pipeline_id !== pipelineId) {
      return fail(
        "validation_failed",
        "Etapa de ganho não pertence ao funil selecionado.",
        422,
        { requestId },
      );
    }
  }

  let secretEncrypted: string | null | undefined;
  if (input.secret !== undefined) {
    const trimmed = input.secret.trim();
    if (trimmed) {
      const encrypted = await encryptWebhookSecret(admin, trimmed);
      if (!encrypted) {
        return fail(
          "encryption_unavailable",
          "Não foi possível criptografar o segredo do webhook. Configure a chave de criptografia antes de salvar.",
          422,
          { requestId },
        );
      }
      secretEncrypted = encrypted;
    } else {
      secretEncrypted = null;
    }
  }

  const nowIso = new Date().toISOString();
  const baseUrl = (
    origemLocalDosCabecalhos(req.headers) ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "http://localhost:3000"
  ).replace(/\/+$/, "");

  if (input.id) {
    const patch: Record<string, unknown> = {
      name: input.name,
      account_id: input.accountId,
      updated_at: nowIso,
    };
    // Só aplicar padrões na criação. null explícito continua limpando uma referência.
    if (input.accountPlanId !== undefined) patch.account_plan_id = input.accountPlanId;
    if (input.pipelineId !== undefined) patch.pipeline_id = input.pipelineId;
    if (input.wonStageId !== undefined) patch.won_stage_id = input.wonStageId;
    if (Object.hasOwn(body, "gatewayProvider")) patch.gateway_provider = input.gatewayProvider;
    if (Object.hasOwn(body, "sendWelcomeWhatsapp")) patch.send_welcome_whatsapp = input.sendWelcomeWhatsapp;
    if (Object.hasOwn(body, "welcomeTemplate")) patch.welcome_template = input.welcomeTemplate;
    if (Object.hasOwn(body, "isActive")) patch.is_active = input.isActive;
    if (secretEncrypted !== undefined) {
      patch.secret_encrypted = secretEncrypted || null;
    }

    const gravar = admin
      .from("payment_webhook_endpoints")
      .update(patch)
      .eq("organization_id", orgId)
      .eq("id", input.id);
    if (atualizadoEm) gravar.eq("updated_at", atualizadoEm);
    const { data: updated, error } = await gravar
      .select(PUBLIC_ENDPOINT_COLS)
      .maybeSingle();

    if (error || !updated) {
      return fail("internal_error", "Não foi possível atualizar o webhook financeiro.", 500, {
        requestId,
      });
    }

    const updatedId = String((updated as { id: string }).id);
    await audit({
      action: "financeiro.payment_webhook_saved",
      actorUserId: authz.user.id,
      organizationId: orgId,
      resourceType: "payment_webhook_endpoints",
      resourceId: updatedId,
      requestId,
      metadata: {
        gateway_provider: updated.gateway_provider,
        account_id: input.accountId,
        is_active: updated.is_active,
      },
    });

    return ok(
      {
        endpoint: {
          ...updated,
          webhook_url: `${baseUrl}/api/v1/webhooks/payment/${String((updated as { path_token: string }).path_token)}`,
        },
      },
      { requestId },
    );
  }

  const prefix = input.gatewayProvider.slice(0, 2);
  const pathToken = `${prefix}_${randomBytes(18).toString("hex")}`;

  const { data: created, error } = await admin
    .from("payment_webhook_endpoints")
    .insert({
      organization_id: orgId,
      name: input.name,
      gateway_provider: input.gatewayProvider,
      path_token: pathToken,
      secret_encrypted: secretEncrypted || null,
      account_id: input.accountId,
      account_plan_id: input.accountPlanId ?? null,
      pipeline_id: input.pipelineId ?? null,
      won_stage_id: input.wonStageId ?? null,
      send_welcome_whatsapp: input.sendWelcomeWhatsapp,
      welcome_template: input.welcomeTemplate,
      is_active: input.isActive,
      updated_at: nowIso,
    })
    .select(PUBLIC_ENDPOINT_COLS)
    .single();

  if (error || !created) {
    return fail("internal_error", "Não foi possível criar o webhook financeiro.", 500, {
      requestId,
    });
  }

  const createdId = String((created as { id: string }).id);
  await audit({
    action: "financeiro.payment_webhook_saved",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "payment_webhook_endpoints",
    resourceId: createdId,
    requestId,
    metadata: {
      gateway_provider: input.gatewayProvider,
      account_id: input.accountId,
      is_active: input.isActive,
    },
  });

  return ok(
    {
      endpoint: {
        ...created,
        webhook_url: `${baseUrl}/api/v1/webhooks/payment/${pathToken}`,
      },
    },
    { requestId },
  );
}

const trocarEstado = z.object({
  id: z.string().uuid(),
  isActive: z.boolean(),
  updatedAt: z.string().datetime({ offset: true }),
}).strict();

export async function PATCH(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("manager", {
    requestId,
    resource: "payment_webhook_endpoints",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const parsed = trocarEstado.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Configuração de webhook de pagamento inválida.", 422, { requestId });
  }
  const { id, isActive, updatedAt } = parsed.data;
  const admin = createAdminClient();
  const orgId = authz.org.orgId;
  const conflito = () => fail("conflict", "O gateway mudou. Confira o cadastro atualizado.", 409, { requestId });
  const falha = () => fail("internal_error", "Não foi possível atualizar o webhook financeiro.", 500, { requestId });
  const { data: atual, error } = await admin.from("payment_webhook_endpoints")
    .select("id, gateway_provider, account_id, account_plan_id, is_active")
    .eq("organization_id", orgId).eq("id", id).eq("updated_at", updatedAt).maybeSingle();
  if (error) return falha();
  if (!atual || atual.is_active === isActive) return conflito();
  if (isActive) {
    const recusa = await validarDestinoDoWebhook(
      admin, orgId, atual.account_id, atual.account_plan_id, atual.gateway_provider,
    );
    if (recusa) return fail(recusa.code, recusa.message, recusa.status, { requestId });
  }

  // A versão é conferida também na escrita. Nunca repor o cadastro da aba antiga.
  const gravado = await admin.from("payment_webhook_endpoints")
    .update({ is_active: isActive, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId).eq("id", id).eq("updated_at", updatedAt)
    .eq("is_active", !isActive)
    .select("id, is_active").maybeSingle();
  if (gravado.error) return falha();
  if (!gravado.data || gravado.data.id !== id || gravado.data.is_active !== isActive) return conflito();
  await audit({
    action: "financeiro.payment_webhook_saved",
    actorUserId: authz.user.id,
    organizationId: orgId,
    resourceType: "payment_webhook_endpoints",
    resourceId: id,
    requestId,
    metadata: { gateway_provider: atual.gateway_provider, account_id: atual.account_id, is_active: isActive },
  });
  return ok({ id, is_active: isActive }, { requestId });
}

export async function DELETE(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("manager", {
    requestId,
    resource: "payment_webhook_endpoints",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const endpointId = new URL(req.url).searchParams.get("id")?.trim() ?? "";
  if (!z.string().uuid().safeParse(endpointId).success) {
    return fail("validation_failed", "ID do webhook inválido.", 400, { requestId });
  }

  const admin = createAdminClient();
  const { data: removido, error } = await admin
    .from("payment_webhook_endpoints")
    .delete()
    .eq("organization_id", authz.org.orgId)
    .eq("id", endpointId)
    .select("id")
    .maybeSingle();

  if (error) {
    return fail("internal_error", "Não foi possível remover o webhook financeiro.", 500, {
      requestId,
    });
  }

  if (removido?.id !== endpointId) {
    return fail("not_found", "Gateway não encontrado. Confira a lista atualizada.", 404, { requestId });
  }

  await audit({
    action: "financeiro.payment_webhook_deleted",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "payment_webhook_endpoints",
    resourceId: endpointId,
    requestId,
    metadata: { deleted: true },
  });

  return ok({ deleted: true, id: endpointId }, { requestId });
}
