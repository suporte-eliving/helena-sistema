import { randomBytes, randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { origemLocalDosCabecalhos } from "@/lib/agenda/google/config";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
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
      .select(`${PUBLIC_ENDPOINT_COLS}, secret_encrypted`)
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

  if (endpointsRes.error) {
    return fail("internal_error", "Não foi possível carregar os webhooks financeiros.", 500, {
      requestId,
    });
  }

  const endpoints = ((endpointsRes.data ?? []) as Array<Record<string, unknown>>).map((row) => {
    const hasSecret = Boolean(row.secret_encrypted);
    const token = String(row.path_token ?? "");
    const { secret_encrypted: _omit, ...rest } = row;
    void _omit;
    return {
      ...rest,
      has_secret: hasSecret,
      webhook_url: `${baseUrl}/api/v1/webhooks/payment/${token}`,
    };
  });

  return ok(
    {
      endpoints,
      recentReceipts: receiptsRes.data ?? [],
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

  const [contaRes, planoRes, pipelineRes, stageRes] = await Promise.all([
    admin
      .from("financial_accounts")
      .select("id")
      .eq("organization_id", orgId)
      .eq("id", input.accountId)
      .maybeSingle(),
    input.accountPlanId
      ? admin
          .from("account_plans")
          .select("id")
          .eq("organization_id", orgId)
          .eq("id", input.accountPlanId)
          .maybeSingle()
      : Promise.resolve({ data: { id: "skipped" }, error: null }),
    input.pipelineId
      ? admin
          .from("crm_pipelines")
          .select("id")
          .eq("organization_id", orgId)
          .eq("id", input.pipelineId)
          .maybeSingle()
      : Promise.resolve({ data: { id: "skipped" }, error: null }),
    input.wonStageId
      ? admin
          .from("crm_stages")
          .select("id, pipeline_id")
          .eq("organization_id", orgId)
          .eq("id", input.wonStageId)
          .maybeSingle()
      : Promise.resolve({ data: { id: "skipped", pipeline_id: null }, error: null }),
  ]);

  if (!contaRes.data) {
    return fail("validation_failed", "Conta financeira inválida para esta organização.", 422, {
      requestId,
    });
  }
  if (input.accountPlanId && !planoRes.data) {
    return fail("validation_failed", "Plano de contas inválido para esta organização.", 422, {
      requestId,
    });
  }
  if (input.pipelineId && !pipelineRes.data) {
    return fail("validation_failed", "Funil inválido para esta organização.", 422, {
      requestId,
    });
  }
  if (input.wonStageId) {
    const stage = stageRes.data as { id: string; pipeline_id: string | null } | null;
    if (!stage) {
      return fail("validation_failed", "Etapa de ganho inválida para esta organização.", 422, {
        requestId,
      });
    }
    if (input.pipelineId && stage.pipeline_id !== input.pipelineId) {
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
      gateway_provider: input.gatewayProvider,
      account_id: input.accountId,
      account_plan_id: input.accountPlanId ?? null,
      pipeline_id: input.pipelineId ?? null,
      won_stage_id: input.wonStageId ?? null,
      send_welcome_whatsapp: input.sendWelcomeWhatsapp,
      welcome_template: input.welcomeTemplate,
      is_active: input.isActive,
      updated_at: nowIso,
    };
    if (secretEncrypted !== undefined) {
      patch.secret_encrypted = secretEncrypted || null;
    }

    const { data: updated, error } = await admin
      .from("payment_webhook_endpoints")
      .update(patch)
      .eq("organization_id", orgId)
      .eq("id", input.id)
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
        gateway_provider: input.gatewayProvider,
        account_id: input.accountId,
        is_active: input.isActive,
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
  const { error } = await admin
    .from("payment_webhook_endpoints")
    .delete()
    .eq("organization_id", authz.org.orgId)
    .eq("id", endpointId);

  if (error) {
    return fail("internal_error", "Não foi possível remover o webhook financeiro.", 500, {
      requestId,
    });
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
