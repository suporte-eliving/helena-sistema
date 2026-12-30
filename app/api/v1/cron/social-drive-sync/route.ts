import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  sincronizarPastaDrive,
  temDriveConectadoViaMaton,
} from "@/lib/video-approval/google-drive";

export const dynamic = "force-dynamic";

async function handle(req: NextRequest) {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }
  if (env.MARKETING_PUBLICATION_FLOW !== "videos") {
    return ok({ skipped: true, reason: "inactive_publication_flow" }, { requestId });
  }

  const admin = createAdminClient();
  const [orgsParadasList, { data: sources, error }] = await Promise.all([
    idsDeOrgsParadas(admin),
    admin
      .from("social_drive_sources")
      .select("organization_id, status")
      .not("root_folder_id", "is", null),
  ]);
  const orgsParadas = new Set(orgsParadasList);

  if (error) {
    logger.error("cron.social_drive_sync: falha ao listar origens conectadas", {
      requestId,
      error: error.message,
    });
    return fail("internal_error", "Falha ao listar origens do Google Drive.", 500, { requestId });
  }

  let orgsProcessadas = 0;
  let totalEncontrados = 0;
  let totalInseridos = 0;
  let totalAtualizados = 0;
  let falhas = 0;

  for (const row of (sources ?? []) as Array<{ organization_id: string; status: string }>) {
    if (orgsParadas.has(row.organization_id)) continue;
    const elegivel =
      row.status === "connected" ||
      (await temDriveConectadoViaMaton(admin, row.organization_id));
    if (!elegivel) continue;

    try {
      const resumo = await sincronizarPastaDrive(admin, row.organization_id);
      orgsProcessadas += 1;
      totalEncontrados += resumo.encontrados;
      totalInseridos += resumo.inseridos;
      totalAtualizados += resumo.atualizados;
    } catch (err) {
      falhas += 1;
      logger.warn("cron.social_drive_sync: falha ao sincronizar organizacao", {
        requestId,
        organizationId: row.organization_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (totalInseridos > 0) {
    await audit({
      action: "video_approval.drive_synced",
      actorUserId: null,
      bypassedRls: true,
      resourceType: "social_video_queue",
      requestId,
      metadata: {
        orgs_processadas: orgsProcessadas,
        encontrados: totalEncontrados,
        inseridos: totalInseridos,
        atualizados: totalAtualizados,
        falhas,
      },
    });
  }

  return ok(
    {
      orgsProcessadas,
      encontrados: totalEncontrados,
      inseridos: totalInseridos,
      atualizados: totalAtualizados,
      falhas,
    },
    { requestId },
  );
}

export const GET = handle;
export const POST = handle;
