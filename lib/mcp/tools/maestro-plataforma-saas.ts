/**
 * Maestro — Administração Global da Plataforma e Operação SaaS (4 capacidades).
 *
 * Regras inegociáveis cumpridas neste módulo:
 * 1. Todas as tools exigem `requiresRole: "admin"` E validam explicitamente em
 *    tempo real na tabela `platform_admins` se `ctx.actor.type === "user"` e se
 *    `ctx.actor.id` possui registro ativo (`revoked_at is null`). Para escritas,
 *    bloqueia também escopo somente leitura (`support_readonly`).
 * 2. Todas as tools de leitura (`category: "read"`) vêm no topo do arquivo,
 *    sem qualquer chamada de escrita em seus blocos.
 * 3. Nenhuma coluna criptografada (`*_encrypted`, `*_iv`, `*_tag`) é lida ou devolvida.
 * 4. Todas as mutações emitem registro em `audit()` com `actingAsPlatformAdmin: true`.
 */
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { invalidarOrg, invalidarUsuario } from "@/lib/auth/cache-curto";
import { issueInvite } from "@/lib/auth/issue-invite";
import { lerPlano } from "@/lib/cobranca/dono";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { ehOperante, type TipoDeSuspensao } from "@/lib/organizacao/operante";
import {
  COLUNAS_DO_PLANO,
  edicaoDoPlanoSchema,
  novoPlanoSchema,
} from "@/lib/schemas/cobranca-plano";
import { createTenantSchema } from "@/lib/schemas/tenant-creation";
import type { McpContext, McpToolDefinition } from "../types";

const MENSAGEM_PROIBIDO_PLATFORM_ADMIN =
  "Apenas administradores da plataforma podem executar esta operação.";

async function exigirPlatformAdminAtivo(
  ctx: McpContext,
  exigirEscrita: boolean,
): Promise<{ userId: string; scope: string }> {
  if (ctx.actor.type !== "user" || !ctx.actor.id) {
    throw new ApiError(
      403,
      "forbidden",
      undefined,
      ctx.requestId,
      MENSAGEM_PROIBIDO_PLATFORM_ADMIN,
    );
  }

  const { data: pa, error } = await ctx.supabase
    .from("platform_admins")
    .select("user_id, scope, revoked_at")
    .eq("user_id", ctx.actor.id)
    .is("revoked_at", null)
    .maybeSingle();

  if (error || !pa) {
    throw new ApiError(
      403,
      "forbidden",
      undefined,
      ctx.requestId,
      MENSAGEM_PROIBIDO_PLATFORM_ADMIN,
    );
  }

  if (exigirEscrita && pa.scope === "support_readonly") {
    throw new ApiError(
      403,
      "forbidden",
      undefined,
      ctx.requestId,
      "Seu perfil de suporte somente leitura na plataforma não permite executar alterações.",
    );
  }

  return { userId: pa.user_id, scope: pa.scope };
}

// ===========================================================================
// LEITURAS (`category: "read"`) — NENHUMA MUTAÇÃO ABAIXO ATÉ A SEÇÃO DE ESCRITA
// ===========================================================================

// ---------------------------------------------------------------------------
// 1. platform_get_global_kpis_and_health (read, role admin + platform_admin)
// ---------------------------------------------------------------------------

const globalKpisShape = {
  limite_incidentes_recentes: z.number().int().min(1).max(50).optional().default(15),
};

export const platformGetGlobalKpisAndHealth: McpToolDefinition<typeof globalKpisShape> = {
  name: "platform_get_global_kpis_and_health",
  description:
    "Retorna indicadores globais e saúde da instalação para o administrador da plataforma: contagem de empresas (`organizations`), resumo de assinaturas (`cobranca_assinaturas`), incidentes abertos (`incidents`) e módulos instalados (`modulos_instalados`).",
  inputSchema: globalKpisShape,
  category: "read",
  requiresRole: "admin",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    await exigirPlatformAdminAtivo(ctx, false);

    const [
      orgsRowsRes,
      assinaturasRes,
      incidentesAbertosCountRes,
      incidentesRecentesRes,
      modulosRes,
    ] = await Promise.all([
      ctx.supabase.from("organizations").select("id, status"),
      ctx.supabase
        .from("cobranca_assinaturas")
        .select("organization_id, estado, modo, provedor, plano_id"),
      ctx.supabase
        .from("incidents")
        .select("id", { count: "exact", head: true })
        .neq("status", "resolved"),
      ctx.supabase
        .from("incidents")
        .select(
          "id, organization_id, type, severity, status, acknowledged_at, created_at, updated_at",
        )
        .neq("status", "resolved")
        .order("created_at", { ascending: false })
        .limit(input.limite_incidentes_recentes),
      ctx.supabase
        .from("modulos_instalados")
        .select("modulo, estado, instalado_em, reaplicado_em, motivo_suspensao")
        .order("modulo", { ascending: true }),
    ]);

    for (const r of [
      orgsRowsRes,
      assinaturasRes,
      incidentesAbertosCountRes,
      incidentesRecentesRes,
      modulosRes,
    ]) {
      if (r.error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, r.error.message);
      }
    }

    const listaOrgsStatus = (orgsRowsRes.data ?? []) as Array<{ status: string | null }>;
    const totalAtivas = listaOrgsStatus.filter((o) => ehOperante(o.status)).length;
    const totalParadas = listaOrgsStatus.length - totalAtivas;

    const assinaturasPorEstado: Record<string, number> = {};
    const listaAssinaturas = (assinaturasRes.data ?? []) as Array<{ estado: string }>;
    for (const a of listaAssinaturas) {
      const chave = a.estado || "desconhecido";
      assinaturasPorEstado[chave] = (assinaturasPorEstado[chave] ?? 0) + 1;
    }

    return {
      empresas: {
        total: listaOrgsStatus.length,
        ativas: totalAtivas,
        suspensas: totalParadas,
      },
      assinaturas: {
        total: listaAssinaturas.length,
        por_estado: assinaturasPorEstado,
      },
      incidentes: {
        abertos_total: incidentesAbertosCountRes.count ?? 0,
        abertos_recentes: incidentesRecentesRes.data ?? [],
      },
      modulos_instalados: modulosRes.data ?? [],
    };
  },
};

// ---------------------------------------------------------------------------
// 2. platform_list_and_inspect_tenants (read, role admin + platform_admin)
// ---------------------------------------------------------------------------

const ORG_SAFE_COLS =
  "id, slug, legal_name, display_name, cnpj, country, currency, locale, timezone, status, suspended_at, suspended_kind, suspended_reason, onboarded_at, created_at, updated_at";

const listAndInspectTenantsShape = {
  tenant_id: z.string().uuid().optional().describe("Inspeciona uma empresa específica."),
  busca: z.string().trim().min(1).max(120).optional(),
  status: z.enum(["active", "suspended", "redacted"]).optional(),
  limite: z.number().int().min(1).max(100).optional().default(30),
};

export const platformListAndInspectTenants: McpToolDefinition<
  typeof listAndInspectTenantsShape
> = {
  name: "platform_list_and_inspect_tenants",
  description:
    "Lista e inspeciona empresas cadastradas em `organizations` com situação operacional, assinatura/plano vigente e contagem de integrantes ativos (exclusiva para `platform_admin`).",
  inputSchema: listAndInspectTenantsShape,
  category: "read",
  requiresRole: "admin",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    await exigirPlatformAdminAtivo(ctx, false);

    let orgQuery = ctx.supabase
      .from("organizations")
      .select(ORG_SAFE_COLS)
      .order("created_at", { ascending: false })
      .limit(input.limite);

    if (input.tenant_id) {
      orgQuery = orgQuery.eq("id", input.tenant_id);
    }
    if (input.status) {
      orgQuery = orgQuery.eq("status", input.status);
    }
    if (input.busca) {
      const termoSeguro = input.busca.replace(/[,%()]/g, "").trim();
      if (termoSeguro) {
        orgQuery = orgQuery.or(
          `display_name.ilike.%${termoSeguro}%,slug.ilike.%${termoSeguro}%,cnpj.ilike.%${termoSeguro}%`,
        );
      }
    }

    const { data: orgs, error: oErr } = await orgQuery;
    if (oErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, oErr.message);
    }

    const listaOrgs = (orgs ?? []) as Array<Record<string, unknown> & { id: string }>;
    if (listaOrgs.length === 0) {
      return { empresas: [] };
    }

    const ids = listaOrgs.map((o) => o.id);

    const [membrosRes, assinaturasRes, planosRes] = await Promise.all([
      ctx.supabase
        .from("user_organizations")
        .select("organization_id")
        .in("organization_id", ids)
        .is("revoked_at", null),
      ctx.supabase
        .from("cobranca_assinaturas")
        .select(
          "organization_id, plano_id, estado, modo, provedor, proximo_vencimento, trial_ate, prazo_extra_ate, vencida_desde",
        )
        .in("organization_id", ids),
      ctx.supabase.from("cobranca_planos").select("id, nome, preco_cents, moeda, intervalo"),
    ]);

    if (membrosRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, membrosRes.error.message);
    }
    if (assinaturasRes.error) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        assinaturasRes.error.message,
      );
    }
    if (planosRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, planosRes.error.message);
    }

    const contagemMembros = new Map<string, number>();
    for (const m of (membrosRes.data ?? []) as Array<{ organization_id: string }>) {
      contagemMembros.set(m.organization_id, (contagemMembros.get(m.organization_id) ?? 0) + 1);
    }

    const planosMap = new Map<string, Record<string, unknown>>();
    for (const p of (planosRes.data ?? []) as Array<Record<string, unknown> & { id: string }>) {
      planosMap.set(p.id, p);
    }

    const assinaturaPorOrg = new Map<string, Record<string, unknown>>();
    for (const a of (assinaturasRes.data ?? []) as Array<
      Record<string, unknown> & { organization_id: string; plano_id: string | null }
    >) {
      assinaturaPorOrg.set(a.organization_id, {
        ...a,
        plano: a.plano_id ? (planosMap.get(a.plano_id) ?? null) : null,
      });
    }

    return {
      empresas: listaOrgs.map((org) => ({
        ...org,
        membros_ativos_count: contagemMembros.get(org.id) ?? 0,
        assinatura: assinaturaPorOrg.get(org.id) ?? null,
      })),
    };
  },
};

// ===========================================================================
// ESCRITAS (`category: "write"`)
// ===========================================================================

// ---------------------------------------------------------------------------
// 3. platform_suspend_or_reactivate_tenant (write, role admin + platform_admin)
// ---------------------------------------------------------------------------

const TIPO_SUSPENSAO_ADMIN: TipoDeSuspensao = "administrativa";
const TIPO_SUSPENSAO_COBRANCA: TipoDeSuspensao = "cobranca";

const suspendOrReactivateTenantShape = {
  tenant_id: z.string().uuid(),
  acao: z.enum(["suspender", "reativar"]),
  motivo: z
    .string()
    .trim()
    .min(10, "O motivo deve ter ao menos 10 caracteres.")
    .max(500, "O motivo deve ter no máximo 500 caracteres."),
};

export const platformSuspendOrReactivateTenant: McpToolDefinition<
  typeof suspendOrReactivateTenantShape
> = {
  name: "platform_suspend_or_reactivate_tenant",
  description:
    "Suspende administrativamente (`fn_suspender_organizacao`) ou reativa (`fn_reativar_organizacao`) uma empresa cliente em `organizations`, invalidando o cache de sessão e gravando trilha de auditoria.",
  inputSchema: suspendOrReactivateTenantShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const adminActor = await exigirPlatformAdminAtivo(ctx, true);

    const { data: org, error: orgErr } = await ctx.supabase
      .from("organizations")
      .select("id, slug, status, suspended_kind")
      .eq("id", input.tenant_id)
      .maybeSingle();

    if (orgErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, orgErr.message);
    }
    if (!org) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Empresa cliente não encontrada na instalação.",
      );
    }

    const resultadoRpcSchema = z.object({
      changed: z.boolean(),
      motivo: z.string().optional(),
    });

    if (input.acao === "suspender") {
      const { data, error } = await ctx.supabase.rpc("fn_suspender_organizacao", {
        p_org: input.tenant_id,
        p_kind: TIPO_SUSPENSAO_ADMIN,
        p_motivo: input.motivo,
        p_ator: adminActor.userId,
      });

      if (error?.code === "40001") {
        throw new ApiError(
          409,
          "retry_later",
          undefined,
          ctx.requestId,
          "Outra operação concorrente está em andamento para esta empresa. Tente novamente em instantes.",
        );
      }
      const parsed = resultadoRpcSchema.safeParse(data);
      if (error || !parsed.success) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          error?.message ?? "Falha ao suspender empresa.",
        );
      }

      if (parsed.data.changed) {
        void audit({
          action: "tenant.suspended",
          actorUserId: adminActor.userId,
          actingAsPlatformAdmin: true,
          bypassedRls: true,
          organizationId: input.tenant_id,
          resourceType: "organization",
          resourceId: input.tenant_id,
          requestId: ctx.requestId,
          metadata: {
            tenant_id: input.tenant_id,
            tenant_slug: org.slug,
            suspended_by: adminActor.userId,
            reason: input.motivo,
            kind: TIPO_SUSPENSAO_ADMIN,
          },
        });
      }

      invalidarOrg(input.tenant_id);
      return { acao: "suspensa", tenant_id: input.tenant_id, ...parsed.data };
    }

    if (!ehOperante(org.status) && org.suspended_kind === TIPO_SUSPENSAO_COBRANCA) {
      throw new ApiError(
        409,
        "suspensao_de_cobranca",
        undefined,
        ctx.requestId,
        "Esta empresa está suspensa por cobrança. Conceda prazo ou altere a isenção no fluxo de cobrança.",
      );
    }

    const { data, error } = await ctx.supabase.rpc("fn_reativar_organizacao", {
      p_org: input.tenant_id,
      p_kind_exigido: TIPO_SUSPENSAO_ADMIN,
      p_ator: adminActor.userId,
    });

    if (error?.code === "40001") {
      throw new ApiError(
        409,
        "retry_later",
        undefined,
        ctx.requestId,
        "Outra operação concorrente está em andamento para esta empresa. Tente novamente em instantes.",
      );
    }
    const parsed = resultadoRpcSchema.safeParse(data);
    if (error || !parsed.success) {
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        error?.message ?? "Falha ao reativar empresa.",
      );
    }

    if (parsed.data.changed) {
      void audit({
        action: "tenant.reactivated",
        actorUserId: adminActor.userId,
        actingAsPlatformAdmin: true,
        bypassedRls: true,
        organizationId: input.tenant_id,
        resourceType: "organization",
        resourceId: input.tenant_id,
        requestId: ctx.requestId,
        metadata: {
          tenant_id: input.tenant_id,
          tenant_slug: org.slug,
          reactivated_by: adminActor.userId,
          reason: input.motivo,
        },
      });
    }

    invalidarOrg(input.tenant_id);
    return { acao: "reativada", tenant_id: input.tenant_id, ...parsed.data };
  },
};

// ---------------------------------------------------------------------------
// 4. platform_manage_saas_plans_and_incidents (write, role admin + platform_admin)
// ---------------------------------------------------------------------------

const manageSaasPlansAndIncidentsShape = {
  operacao: z.enum(["criar_plano", "atualizar_plano", "listar_planos", "resolver_incidente"]),
  plano_id: z.string().uuid().optional().describe("Obrigatório em 'atualizar_plano'."),
  dados_plano: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Campos do plano em 'criar_plano' ou 'atualizar_plano'."),
  incident_id: z.string().uuid().optional().describe("Obrigatório em 'resolver_incidente'."),
  resolution_note: z
    .string()
    .trim()
    .min(10)
    .max(1000)
    .optional()
    .describe("Nota de resolução obrigatória em 'resolver_incidente'."),
};

export const platformManageSaasPlansAndIncidents: McpToolDefinition<
  typeof manageSaasPlansAndIncidentsShape
> = {
  name: "platform_manage_saas_plans_and_incidents",
  description:
    "Cria, lista ou atualiza planos comerciais em `cobranca_planos` e resolve incidentes operacionais abertos em `incidents` (exclusiva para `platform_admin`).",
  inputSchema: manageSaasPlansAndIncidentsShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const adminActor = await exigirPlatformAdminAtivo(ctx, input.operacao !== "listar_planos");

    if (input.operacao === "listar_planos") {
      const { data: planos, error } = await ctx.supabase
        .from("cobranca_planos")
        .select(COLUNAS_DO_PLANO)
        .order("created_at", { ascending: false });

      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }
      return { planos: planos ?? [] };
    }

    if (input.operacao === "criar_plano") {
      if (!(await moduloLigado(ctx.supabase, "cobranca"))) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "O módulo de cobrança está desligado nesta instalação.",
        );
      }

      const validado = novoPlanoSchema.safeParse(input.dados_plano ?? {});
      if (!validado.success) {
        throw new ApiError(
          422,
          "validation_failed",
          validado.error.flatten() as unknown as Record<string, unknown>,
          ctx.requestId,
          "Dados inválidos para criação de plano comercial.",
        );
      }

      const { data: plano, error } = await ctx.supabase
        .from("cobranca_planos")
        .insert({ ...validado.data, updated_by: adminActor.userId })
        .select(COLUNAS_DO_PLANO)
        .single();

      if (error?.code === "23505") {
        throw new ApiError(
          409,
          "state_conflict",
          undefined,
          ctx.requestId,
          "Já existe um plano marcado como padrão no cadastro. Desmarque o atual antes.",
        );
      }
      if (error || !plano) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          error?.message ?? "Falha ao criar plano comercial.",
        );
      }

      void audit({
        action: "cobranca.plano_salvo",
        actorUserId: adminActor.userId,
        actingAsPlatformAdmin: true,
        bypassedRls: true,
        resourceType: "cobranca_plano",
        resourceId: (plano as { id: string }).id,
        requestId: ctx.requestId,
        metadata: { criado: true, ...validado.data },
      });

      return { acao: "plano_criado", plano };
    }

    if (input.operacao === "atualizar_plano") {
      if (!input.plano_id) {
        throw new ApiError(
          422,
          "validation_failed",
          { field: "plano_id" },
          ctx.requestId,
          "Informe 'plano_id' para atualizar o plano comercial.",
        );
      }
      if (!(await moduloLigado(ctx.supabase, "cobranca"))) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "O módulo de cobrança está desligado nesta instalação.",
        );
      }

      const validado = edicaoDoPlanoSchema.safeParse(input.dados_plano ?? {});
      if (!validado.success) {
        throw new ApiError(
          422,
          "validation_failed",
          validado.error.flatten() as unknown as Record<string, unknown>,
          ctx.requestId,
          "Dados inválidos para edição do plano comercial.",
        );
      }

      const { data: atual, error: rErr } = await ctx.supabase
        .from("cobranca_planos")
        .select("id, preco_cents, intervalo, arquivado_em")
        .eq("id", input.plano_id)
        .maybeSingle();

      if (rErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, rErr.message);
      }
      if (!atual) {
        throw new ApiError(
          404,
          "not_found",
          undefined,
          ctx.requestId,
          "Plano comercial não encontrado.",
        );
      }

      const { arquivado, ...campos } = validado.data;
      const mudaCobranca =
        (campos.preco_cents !== undefined && campos.preco_cents !== Number(atual.preco_cents)) ||
        (campos.intervalo !== undefined && campos.intervalo !== atual.intervalo);

      if (mudaCobranca) {
        const { count, error: cErr } = await ctx.supabase
          .from("cobranca_assinaturas")
          .select("organization_id", { count: "exact", head: true })
          .or(`plano_id.eq.${input.plano_id},plano_agendado_id.eq.${input.plano_id}`);

        if (cErr) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, cErr.message);
        }
        if ((count ?? 0) > 0) {
          throw new ApiError(
            409,
            "plano_com_assinantes",
            { assinantes: count },
            ctx.requestId,
            "Este plano possui assinantes ativos: preço e intervalo não podem mudar. Arquive-o e crie um novo plano.",
          );
        }
      }

      const agoraIso = new Date().toISOString();
      const arquivadoEm =
        arquivado === undefined
          ? {}
          : { arquivado_em: arquivado ? (atual.arquivado_em ?? agoraIso) : null };

      const { data: plano, error: uErr } = await ctx.supabase
        .from("cobranca_planos")
        .update({
          ...campos,
          ...arquivadoEm,
          updated_at: agoraIso,
          updated_by: adminActor.userId,
        })
        .eq("id", input.plano_id)
        .select(COLUNAS_DO_PLANO)
        .single();

      if (uErr?.code === "23505") {
        throw new ApiError(
          409,
          "state_conflict",
          undefined,
          ctx.requestId,
          "Já existe outro plano marcado como padrão no cadastro.",
        );
      }
      if (uErr || !plano) {
        throw new ApiError(
          500,
          "internal_error",
          undefined,
          ctx.requestId,
          uErr?.message ?? "Falha ao salvar alterações do plano.",
        );
      }

      const arquivouAgora = arquivado === true && atual.arquivado_em === null;
      void audit({
        action: arquivouAgora ? "cobranca.plano_arquivado" : "cobranca.plano_salvo",
        actorUserId: adminActor.userId,
        actingAsPlatformAdmin: true,
        bypassedRls: true,
        resourceType: "cobranca_plano",
        resourceId: input.plano_id,
        requestId: ctx.requestId,
        metadata: { ...validado.data },
      });

      return { acao: arquivouAgora ? "plano_arquivado" : "plano_atualizado", plano };
    }

    if (!input.incident_id || !input.resolution_note) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe 'incident_id' e 'resolution_note' (mínimo 10 caracteres) para resolver um incidente.",
      );
    }

    const { data: incidente, error: loadErr } = await ctx.supabase
      .from("incidents")
      .select("id, status, organization_id, type, severity")
      .eq("id", input.incident_id)
      .maybeSingle();

    if (loadErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, loadErr.message);
    }
    if (!incidente) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Incidente não encontrado na instalação.",
      );
    }
    if (incidente.status === "resolved") {
      throw new ApiError(
        409,
        "state_conflict",
        undefined,
        ctx.requestId,
        "Este incidente já consta como resolvido.",
      );
    }

    const agoraIso = new Date().toISOString();
    const { error: uErr } = await ctx.supabase
      .from("incidents")
      .update({
        status: "resolved",
        resolved_at: agoraIso,
        resolved_by: adminActor.userId,
        resolution_note: input.resolution_note,
        updated_at: agoraIso,
      })
      .eq("id", input.incident_id);

    if (uErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, uErr.message);
    }

    void audit({
      action: "incident.resolved",
      actorUserId: adminActor.userId,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      organizationId: incidente.organization_id,
      resourceType: "incident",
      resourceId: input.incident_id,
      requestId: ctx.requestId,
      metadata: {
        incident_id: input.incident_id,
        tenant_id: incidente.organization_id,
        incident_type: incidente.type,
        incident_severity: incidente.severity,
        resolution_note: input.resolution_note,
      },
    });

    void ctx.supabase.from("event_log").insert({
      organization_id: incidente.organization_id,
      entity_kind: "incident",
      entity_id: input.incident_id,
      event_type: "incident.resolved",
      payload: {
        incident_id: input.incident_id,
        resolved_by: adminActor.userId,
        tenant_id: incidente.organization_id,
        incident_type: incidente.type,
        incident_severity: incidente.severity,
      },
    });

    return { acao: "incidente_resolvido", id: input.incident_id, status: "resolved" };
  },
};

// ---------------------------------------------------------------------------
// 5. platform_create_tenant (write, role admin + platform_admin)
// ---------------------------------------------------------------------------

function derivarSlugDeEmpresa(nome: string): string {
  const base = nome
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base.length >= 2 ? base : `empresa-${randomUUID().slice(0, 6)}`;
}

const createTenantToolShape = {
  display_name: z.string().trim().min(2).max(120).describe("Nome fantasia da nova empresa."),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .optional()
    .describe("Identificador URL opcional (gerado automaticamente a partir de display_name se omitido)."),
  legal_name: z.string().trim().max(255).optional().describe("Razão social opcional."),
  cnpj: z.string().trim().max(18).optional().describe("CNPJ opcional."),
  plan: z
    .enum(["standard", "pro", "enterprise"])
    .optional()
    .default("standard")
    .describe("Plano padrão quando cobrança automática estiver desligada."),
  plano_id: z.string().uuid().optional().describe("ID do plano de cobrança opcional."),
  owner_email: z
    .string()
    .trim()
    .email()
    .optional()
    .describe("E-mail do administrador dono da empresa (assume o próprio platform_admin se omitido)."),
};

export const platformCreateTenant: McpToolDefinition<typeof createTenantToolShape> = {
  name: "platform_create_tenant",
  description:
    "Cadastra uma nova organização cliente (`organizations`) na instalação via `fn_create_tenant_with_owner`, vinculando o administrador proprietário (exclusiva para `platform_admin`).",
  inputSchema: createTenantToolShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const adminActor = await exigirPlatformAdminAtivo(ctx, true);

    const { data: authUserRes } = await ctx.supabase.auth.admin.getUserById(adminActor.userId);
    const actorEmail = authUserRes?.user?.email?.trim().toLowerCase() ?? null;
    const actorName =
      (authUserRes?.user?.user_metadata?.full_name as string | undefined) ??
      actorEmail ??
      "Administrador";

    const ownerEmail = (input.owner_email?.trim().toLowerCase() || actorEmail || "").trim();
    if (!ownerEmail) {
      throw new ApiError(
        422,
        "validation_failed",
        { field: "owner_email" },
        ctx.requestId,
        "Informe 'owner_email' para vincular o administrador responsável da nova empresa.",
      );
    }

    const slugCandidato = input.slug?.trim() || derivarSlugDeEmpresa(input.display_name);
    const validado = createTenantSchema.safeParse({
      display_name: input.display_name,
      slug: slugCandidato,
      legal_name: input.legal_name,
      cnpj: input.cnpj,
      plan: input.plan,
      plano_id: input.plano_id,
      owner_email: ownerEmail,
    });

    if (!validado.success) {
      throw new ApiError(
        422,
        "validation_failed",
        validado.error.flatten() as unknown as Record<string, unknown>,
        ctx.requestId,
        "Dados inválidos para criação da empresa na plataforma.",
      );
    }

    const cobrancaLigada = await moduloLigado(ctx.supabase, "cobranca");
    if (validado.data.plano_id !== undefined) {
      const plano = cobrancaLigada ? await lerPlano(ctx.supabase, validado.data.plano_id) : null;
      if (plano === "erro") {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, "Não foi possível ler o plano.");
      }
      if (!plano || plano.arquivado_em !== null) {
        throw new ApiError(
          422,
          "plano_invalido",
          undefined,
          ctx.requestId,
          cobrancaLigada ? "Plano não encontrado ou arquivado." : "A cobrança está desligada nesta instalação.",
        );
      }
    }

    const normalizado = { ...validado.data, owner_email: ownerEmail };
    const requestPayload = cobrancaLigada ? { ...normalizado, plan: undefined } : normalizado;
    const idempotencyKey = randomUUID();

    // A criação já vincula o ator, mesmo se o proprietário for assumir depois.
    let gravacao;
    invalidarUsuario(adminActor.userId);
    try {
      gravacao = await ctx.supabase.rpc("fn_create_tenant_with_owner", {
        p_actor: adminActor.userId,
        p_key: idempotencyKey,
        p_request: requestPayload,
        p_hash: createHash("sha256").update(JSON.stringify(requestPayload)).digest("hex"),
      });
    } finally {
      invalidarUsuario(adminActor.userId);
    }
    const { data: org, error } = gravacao;

    if (error) {
      if (error.code === "22023" && /cobranca_desligada|plano_invalido/.test(error.message ?? "")) {
        const desligou = (error.message ?? "").includes("cobranca_desligada");
        throw new ApiError(
          422,
          "plano_invalido",
          undefined,
          ctx.requestId,
          desligou ? "A cobrança está desligada nesta instalação." : "Plano não encontrado ou arquivado.",
        );
      }
      if (error.code === "23505" || error.code === "22023") {
        throw new ApiError(
          409,
          "conflict",
          { slug: slugCandidato },
          ctx.requestId,
          `Já existe uma empresa cadastrada com o slug "${slugCandidato}". Informe outro slug.`,
        );
      }
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    const orgData = org as {
      id: string;
      slug: string;
      display_name: string;
      created: boolean;
      invite_id?: string;
      issued_at?: number;
    };

    if (orgData.created) {
      void audit({
        action: "tenant.created_by_platform_admin",
        actorUserId: adminActor.userId,
        actingAsPlatformAdmin: true,
        bypassedRls: true,
        organizationId: orgData.id,
        resourceType: "organization",
        resourceId: orgData.id,
        requestId: ctx.requestId,
        metadata: {
          slug: orgData.slug,
          display_name: orgData.display_name,
          plan: requestPayload.plan ?? null,
          plano_id: requestPayload.plano_id ?? null,
          creator_role: "admin",
        },
      });
    }

    const ownerInvitation =
      ownerEmail === actorEmail
        ? null
        : await issueInvite({
            email: ownerEmail,
            role: "admin",
            interfaceSettings: requestPayload.owner_interface_settings,
            organizationId: orgData.id,
            orgName: orgData.display_name,
            inviterId: adminActor.userId,
            inviterName: actorName,
            requestId: ctx.requestId,
            inviteId: orgData.invite_id,
            issuedAt: orgData.issued_at,
            dispatch: orgData.created,
          });

    return {
      acao: "empresa_criada",
      id: orgData.id,
      slug: orgData.slug,
      display_name: orgData.display_name,
      owner_email: ownerEmail,
      owner_invitation: ownerInvitation,
    };
  },
};

export const TOOLS_HANDLER_MAESTRO_PLATAFORMA_SAAS: ReadonlyArray<McpToolDefinition> = [
  platformGetGlobalKpisAndHealth,
  platformListAndInspectTenants,
  platformSuspendOrReactivateTenant,
  platformManageSaasPlansAndIncidents,
  platformCreateTenant,
] as unknown as ReadonlyArray<McpToolDefinition>;
