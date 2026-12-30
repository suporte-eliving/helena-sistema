/**
 * Cron de reconciliação diária de etapas por vencimento do funil integrado ao NewLauncher.
 *
 * Por que existe (Sistema Vivo — anti-morte):
 *  - Quando o relógio vira de dia e um cliente NÃO renova, nenhum webhook chega
 *    do NewLauncher. Sem esta varredura, um card em "Vence Hoje / 3 dias" ficaria
 *    parado lá depois de vencer em vez de passar automaticamente para "Vencido".
 *  - Move os cards abertos do funil configurado conforme `stageSlugPorVencimento`
 *    (respeitando `auto_move_stage !== false`) e abre tarefa de cobrança caso o
 *    card entre em `vence-hoje-3-dias` ou `vencido` sem tarefa pendente.
 *  - Nunca dispara webhook de saída de volta para o NewLauncher (evita ruído/loop).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { autorizaCron } from "@/lib/auth/cron-auth";
import type { Json } from "@/lib/database.types";
import { logger } from "@/lib/logger";
import { registrarAtividadeNewLauncher } from "@/lib/newlauncher/atividade";
import { pilot } from "@/lib/newlauncher/commercial/contract";
import { parseStoredNewLauncherConfig } from "@/lib/newlauncher/config";
import { normalizeDateYmd, stageSlugPorVencimento } from "@/lib/newlauncher/protocol";
import { ehOperante } from "@/lib/organizacao/operante";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const BILLING_TASK_TITLE_RX = /cobr|renov|cr[eé]dit|venc|pagament|pix|mensalidad/i;

interface StageRow {
  id: string;
  slug: string;
  name: string;
  is_won: boolean;
  is_lost: boolean;
  is_archived: boolean;
}

interface LeadDueRow {
  id: string;
  title: string;
  stage_id: string;
  contact_id: string | null;
  expected_close_date: string | null;
  custom_fields: Record<string, unknown> | null;
  tags: string[] | null;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  const admin = createAdminClient();
  const [{ data: orgsWithCfg, error: orgErr }, { data: topflixPipelines, error: pipeErr }] =
    await Promise.all([
      admin
        .from("organizations")
        .select("id, status, settings")
        .not("settings->newlauncher_sync", "is", null),
      admin
        .from("crm_pipelines")
        .select("id, organization_id")
        .eq("slug", "assinaturas-topflix")
        .eq("is_archived", false),
    ]);

  if (orgErr || pipeErr) {
    logger.error("[cron.newlauncher-due-stages] falha ao listar organizações/funis", {
      requestId,
      error: orgErr?.message ?? pipeErr?.message,
    });
    return fail("internal_error", "Erro ao consultar organizações.", 500, { requestId });
  }

  const orgMap = new Map<string, { id: string; status: string | null; settings: unknown }>();
  for (const row of (orgsWithCfg ?? []) as Array<{ id: string; status: string | null; settings: unknown }>) {
    orgMap.set(row.id, row);
  }

  const defaultPipelineByOrg = new Map<string, string>();
  const extraOrgIds: string[] = [];
  for (const pipe of (topflixPipelines ?? []) as Array<{ id: string; organization_id: string }>) {
    defaultPipelineByOrg.set(pipe.organization_id, pipe.id);
    if (!orgMap.has(pipe.organization_id)) {
      extraOrgIds.push(pipe.organization_id);
    }
  }

  if (extraOrgIds.length > 0) {
    const { data: extraOrgs } = await admin
      .from("organizations")
      .select("id, status, settings")
      .in("id", extraOrgIds);
    for (const row of (extraOrgs ?? []) as Array<{ id: string; status: string | null; settings: unknown }>) {
      orgMap.set(row.id, row);
    }
  }

  let orgsChecked = 0;
  let leadsMoved = 0;
  let tasksCreated = 0;
  const now = new Date();

  // A busca pelo funil padrão de TV também encontra empresas sem o conector ativo.
  const empresaPiloto = pilot(process.env.NEWLAUNCHER_SALES_PILOT)?.organization;
  for (const orgRow of orgMap.values()) {
    if (orgRow.id === empresaPiloto) continue;
    if (!ehOperante(orgRow.status)) continue;
    const cfg = parseStoredNewLauncherConfig(orgRow.settings);
    if (!cfg.auto_move_stage) continue;

    const pipelineId = cfg.pipeline_id ?? defaultPipelineByOrg.get(orgRow.id) ?? null;
    if (!pipelineId) continue;
    orgsChecked += 1;

    const { data: stagesData } = await admin
      .from("crm_stages")
      .select("id, slug, name, is_won, is_lost, is_archived")
      .eq("organization_id", orgRow.id)
      .eq("pipeline_id", pipelineId)
      .eq("is_archived", false);

    const stages = (stagesData ?? []) as StageRow[];
    if (stages.length === 0) continue;

    const stageBySlug = new Map(stages.map((s) => [s.slug, s]));
    const stageById = new Map(stages.map((s) => [s.id, s]));

    const { data: leadsData } = await admin
      .from("crm_leads")
      .select("id, title, stage_id, contact_id, expected_close_date, custom_fields, tags")
      .eq("organization_id", orgRow.id)
      .eq("pipeline_id", pipelineId)
      .eq("status", "open");

    for (const lead of (leadsData ?? []) as unknown as LeadDueRow[]) {
      const currentStage = stageById.get(lead.stage_id);
      if (currentStage?.is_lost || currentStage?.is_won) continue;

      const cf =
        lead.custom_fields && typeof lead.custom_fields === "object" && !Array.isArray(lead.custom_fields)
          ? lead.custom_fields
          : {};
      const dueRaw =
        typeof cf.data_vencimento === "string" && cf.data_vencimento.trim()
          ? cf.data_vencimento.trim()
          : lead.expected_close_date;
      const dueYmd = normalizeDateYmd(dueRaw);
      if (!dueYmd) continue;

      const targetSlug = stageSlugPorVencimento("ACTIVE", dueYmd, now);
      if (!targetSlug) continue;
      const targetStage = stageBySlug.get(targetSlug);
      if (!targetStage || targetStage.id === lead.stage_id) continue;

      const nextStatusPainel = targetSlug === "vencido" ? "vencido" : "ativo";
      const { error: updErr } = await admin
        .from("crm_leads")
        .update({
          stage_id: targetStage.id,
          custom_fields: { ...cf, status_painel: nextStatusPainel } as Json,
          updated_at: now.toISOString(),
        })
        .eq("organization_id", orgRow.id)
        .eq("id", lead.id);

      if (updErr) {
        logger.warn("[cron.newlauncher-due-stages] falha ao mover card por vencimento", {
          organizationId: orgRow.id,
          leadId: lead.id,
          error: updErr.message,
        });
        continue;
      }

      leadsMoved += 1;

      await registrarAtividadeNewLauncher(admin, {
        organizationId: orgRow.id,
        leadId: lead.id,
        contactId: lead.contact_id,
        type: "stage_changed",
        sourceModule: "newlauncher",
        sourceId: lead.id,
        actor: { type: "webhook_source", id: "cron-newlauncher-due-stages" },
        reason: `Etapa atualizada automaticamente pelo vencimento (${dueYmd}) para ${targetStage.name}`,
        payload: {
          trigger: "cron-due-stages",
          from_stage_id: lead.stage_id,
          to_stage_id: targetStage.id,
          due_date: dueYmd,
        },
      }, "newlauncher.cron");

      if (targetSlug === "vencido" || targetSlug === "vence-hoje-3-dias") {
        const { data: openTasks } = await admin
          .from("crm_tasks")
          .select("id, title")
          .eq("organization_id", orgRow.id)
          .eq("lead_id", lead.id)
          .in("status", ["pending", "in_progress"]);

        const hasOpenBillingTask = (
          (openTasks ?? []) as Array<{ id: string; title?: string | null }>
        ).some((t) => {
          const title = typeof t.title === "string" ? t.title.trim() : "";
          // Tarefa legada sem título preenchido bloqueia duplicação; tarefas com título
          // só bloqueiam se forem de cobrança/renovação/crédito/vencimento (assim "SOS na TV"
          // pendente não impede de abrir a tarefa de cobrança).
          return !title || BILLING_TASK_TITLE_RX.test(title);
        });

        if (!hasOpenBillingTask) {
          const isOverdue = targetSlug === "vencido";
          const { error: taskErr } = await admin.from("crm_tasks").insert({
            organization_id: orgRow.id,
            lead_id: lead.id,
            contact_id: lead.contact_id,
            title: isOverdue
              ? `Cobrar crédito vencido — ${lead.title}`
              : `Avisar renovação — ${lead.title}`,
            description: `Vencimento em ${dueYmd}. Tarefa aberta automaticamente pela régua diária de assinaturas.`,
            priority: isOverdue ? "urgent" : "high",
            status: "pending",
            due_date: `${dueYmd}T18:00:00-03:00`,
          });
          if (!taskErr) tasksCreated += 1;
        }
      }
    }
  }

  return ok(
    {
      orgs_checked: orgsChecked,
      leads_moved: leadsMoved,
      tasks_created: tasksCreated,
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}
