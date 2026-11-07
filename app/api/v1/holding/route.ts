/**
 * Visão Consolidada da Holding Multi-Empresa (`/api/v1/holding`).
 *
 * Segurança dupla:
 * - Client de sessão (`createClient()`): a RLS e `fn_holding_consolidado` (SECURITY INVOKER)
 *   exigem que o usuário autenticado seja `manager+` em cada empresa consolidada.
 * - Para vincular ou desvincular uma empresa (`POST`/`DELETE`), exige dupla posse:
 *   o usuário deve ser `admin` na própria organização vinculada E titular (`owner_user_id`)
 *   do grupo de Holding (verificado na rota e revalidado pela policy RLS no banco).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin, roleAtLeast } from "@/lib/auth/types";
import {
  criarHoldingSchema,
  desvincularEmpresaHoldingSchema,
  holdingConsolidadoQuerySchema,
  vincularEmpresaHoldingSchema,
} from "@/lib/holding/consolidado";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

function slugDaHolding(nome: string): string {
  const base = nome
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${base || "holding"}-${randomUUID().slice(0, 8)}`;
}

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "holding" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const hoje = new Date().toISOString().slice(0, 10);
  const primeiroMes = `${hoje.slice(0, 7)}-01`;

  const lido = holdingConsolidadoQuerySchema.safeParse({
    holding_id: url.searchParams.get("holding_id") || undefined,
    de: url.searchParams.get("de") ?? primeiroMes,
    ate: url.searchParams.get("ate") ?? hoje,
  });
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Período inválido.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const { data: grupos, error: erroGrupos } = await supabase
    .from("holding_groups")
    .select("id, name, slug, owner_user_id, created_at")
    .order("created_at", { ascending: true });

  if (erroGrupos) return fail("internal_error", erroGrupos.message, 500, { requestId });

  const listaGrupos = grupos ?? [];
  const holdingIdEscolhido = lido.data.holding_id ?? listaGrupos[0]?.id ?? null;

  if (!holdingIdEscolhido) {
    return ok(
      {
        groups: [],
        active_holding_id: null,
        links: [],
        consolidado: null,
      },
      { requestId },
    );
  }

  const [linksRes, consolidadoRes] = await Promise.all([
    supabase
      .from("holding_group_organizations")
      .select(
        "holding_id, organization_id, unit_code, unit_label, theme_hex, display_order, is_personal_context",
      )
      .eq("holding_id", holdingIdEscolhido)
      .order("display_order", { ascending: true }),
    supabase.rpc("fn_holding_consolidado", {
      p_holding_id: holdingIdEscolhido,
      p_de: lido.data.de,
      p_ate: lido.data.ate,
    }),
  ]);

  if (linksRes.error) return fail("internal_error", linksRes.error.message, 500, { requestId });
  if (consolidadoRes.error) {
    return fail("internal_error", consolidadoRes.error.message, 500, { requestId });
  }

  return ok(
    {
      groups: listaGrupos,
      active_holding_id: holdingIdEscolhido,
      links: linksRes.data ?? [],
      consolidado: consolidadoRes.data,
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "holding" });
  if (!authz.ok) return authz.response;

  const raw = await req.json().catch(() => ({}));
  const supabase = await createClient();

  // Caso 1: vincular/atualizar empresa na Holding
  if (raw && typeof raw === "object" && "holding_id" in raw && "organization_id" in raw) {
    const lido = vincularEmpresaHoldingSchema.safeParse(raw);
    if (!lido.success) {
      return fail("validation_failed", lido.error.issues[0]?.message ?? "Dados inválidos.", 422, {
        requestId,
      });
    }

    const membroAlvo = authz.user.organizations.find(
      (o) => o.organization_id === lido.data.organization_id,
    );
    const ehPlatformAdminFull = escreveComoPlatformAdmin(authz.user) && !authz.user.support;
    const ehAdminAlvo =
      ehPlatformAdminFull || (membroAlvo !== undefined && roleAtLeast(membroAlvo.role, "admin"));
    if (!ehAdminAlvo) {
      return fail(
        "forbidden",
        "Você precisa ser administrador na organização vinculada para adicioná-la à Holding.",
        403,
        { requestId },
      );
    }

    const { data: grupoAlvo, error: erroGrupoAlvo } = await supabase
      .from("holding_groups")
      .select("id, owner_user_id")
      .eq("id", lido.data.holding_id)
      .maybeSingle();
    if (erroGrupoAlvo) return fail("internal_error", erroGrupoAlvo.message, 500, { requestId });
    if (!grupoAlvo) {
      return fail("not_found", "Grupo de Holding não encontrado.", 404, { requestId });
    }
    if (!ehPlatformAdminFull && grupoAlvo.owner_user_id !== authz.user.id) {
      return fail("forbidden", "Apenas o titular da Holding pode gerenciar suas unidades.", 403, {
        requestId,
      });
    }

    const { data, error } = await supabase
      .from("holding_group_organizations")
      .upsert(
        {
          holding_id: lido.data.holding_id,
          organization_id: lido.data.organization_id,
          unit_code: lido.data.unit_code.toUpperCase(),
          unit_label: lido.data.unit_label,
          theme_hex: lido.data.theme_hex,
          display_order: lido.data.display_order,
          is_personal_context: lido.data.is_personal_context,
        },
        { onConflict: "holding_id,organization_id" },
      )
      .select("*")
      .single();

    if (error) {
      if (error.code === "23503") {
        return fail("validation_failed", "Holding ou organização inválida.", 422, { requestId });
      }
      return fail("internal_error", error.message, 500, { requestId });
    }

    audit({
      organizationId: lido.data.organization_id,
      actorUserId: authz.user.id,
      action: "holding.organization_linked",
      resourceType: "holding_group_organizations",
      resourceId: lido.data.holding_id,
      requestId,
      metadata: {
        unit_code: data.unit_code,
        is_personal_context: data.is_personal_context,
      },
    });

    return ok(data, { status: 201, requestId });
  }

  // Caso 2: criar novo grupo de Holding
  const lidoGrupo = criarHoldingSchema.safeParse(raw);
  if (!lidoGrupo.success) {
    return fail(
      "validation_failed",
      lidoGrupo.error.issues[0]?.message ?? "Informe o nome da Holding.",
      422,
      { requestId },
    );
  }

  const { data: grupo, error } = await supabase
    .from("holding_groups")
    .insert({
      name: lidoGrupo.data.name,
      slug: slugDaHolding(lidoGrupo.data.name),
      owner_user_id: authz.user.id,
    })
    .select("*")
    .single();

  if (error) return fail("internal_error", error.message, 500, { requestId });

  audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "holding.group_saved",
    resourceType: "holding_groups",
    resourceId: grupo.id,
    requestId,
  });

  return ok(grupo, { status: 201, requestId });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "holding" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const lido = desvincularEmpresaHoldingSchema.safeParse({
    holding_id: url.searchParams.get("holding_id"),
    organization_id: url.searchParams.get("organization_id"),
  });
  if (!lido.success) {
    return fail("validation_failed", "Parâmetros inválidos.", 422, { requestId });
  }

  const membroAlvo = authz.user.organizations.find(
    (o) => o.organization_id === lido.data.organization_id,
  );
  const ehPlatformAdminFull = escreveComoPlatformAdmin(authz.user) && !authz.user.support;
  const ehAdminAlvo =
    ehPlatformAdminFull || (membroAlvo !== undefined && roleAtLeast(membroAlvo.role, "admin"));
  if (!ehAdminAlvo) {
    return fail("forbidden", "Permissão insuficiente na organização alvo.", 403, { requestId });
  }

  const supabase = await createClient();
  const { data: grupoAlvo, error: erroGrupoAlvo } = await supabase
    .from("holding_groups")
    .select("id, owner_user_id")
    .eq("id", lido.data.holding_id)
    .maybeSingle();
  if (erroGrupoAlvo) return fail("internal_error", erroGrupoAlvo.message, 500, { requestId });
  if (!grupoAlvo) {
    return fail("not_found", "Grupo de Holding não encontrado.", 404, { requestId });
  }
  if (!ehPlatformAdminFull && grupoAlvo.owner_user_id !== authz.user.id) {
    return fail("forbidden", "Apenas o titular da Holding pode gerenciar suas unidades.", 403, {
      requestId,
    });
  }

  const { error } = await supabase
    .from("holding_group_organizations")
    .delete()
    .eq("holding_id", lido.data.holding_id)
    .eq("organization_id", lido.data.organization_id);

  if (error) return fail("internal_error", error.message, 500, { requestId });

  audit({
    organizationId: lido.data.organization_id,
    actorUserId: authz.user.id,
    action: "holding.organization_unlinked",
    resourceType: "holding_group_organizations",
    resourceId: lido.data.holding_id,
    requestId,
  });

  return ok({ deleted: true }, { requestId });
}
