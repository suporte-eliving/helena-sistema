import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import {
  verificarSaudeProativaCredenciaisDaOrg,
  type CredencialAtivaRow,
} from "@/lib/ai/credenciais/saude-proativa";
import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest) {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const [orgsParadasList, { data: credsData, error }] = await Promise.all([
    idsDeOrgsParadas(admin),
    admin
      .from("ai_provider_credentials")
      .select(
        "id, organization_id, provider, label, is_active, validated_at, validation_error, updated_at",
      )
      .eq("is_active", true)
      .limit(1000),
  ]);

  if (error) {
    logger.error("cron.ai_credentials_health: falha ao consultar credenciais", {
      requestId,
      error: error.message,
    });
    return fail("internal_error", "Falha ao verificar credenciais de IA.", 500, { requestId });
  }

  const orgsParadas = new Set(orgsParadasList);
  const porOrg = new Map<string, CredencialAtivaRow[]>();
  for (const row of (credsData ?? []) as CredencialAtivaRow[]) {
    if (orgsParadas.has(row.organization_id)) continue;
    const lista = porOrg.get(row.organization_id) ?? [];
    lista.push(row);
    porOrg.set(row.organization_id, lista);
  }

  let orgsInspecionadas = 0;
  let renovacoesTentadas = 0;
  let alertasEmitidos = 0;

  for (const [orgId, lista] of porOrg.entries()) {
    const res = await verificarSaudeProativaCredenciaisDaOrg(admin, orgId, lista);
    orgsInspecionadas += 1;
    renovacoesTentadas += res.renovacoesTentadas;
    alertasEmitidos += res.alertasEmitidos;
  }

  if (alertasEmitidos > 0) {
    await audit({
      action: "ai.credentials_health_alert_sent",
      actorUserId: null,
      bypassedRls: true,
      resourceType: "ai_provider_credentials",
      requestId,
      metadata: {
        orgs_inspecionadas: orgsInspecionadas,
        renovacoes_tentadas: renovacoesTentadas,
        alertas_emitidos: alertasEmitidos,
      },
    });
  }

  return ok(
    {
      orgsInspecionadas,
      renovacoesTentadas,
      alertasEmitidos,
    },
    { requestId },
  );
}

export const GET = handle;
export const POST = handle;
