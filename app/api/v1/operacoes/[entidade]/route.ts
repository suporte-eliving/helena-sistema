import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { moedaConfirmadaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { lerConjunto } from "@/lib/operacoes/paginas";
import { ENTIDADES_OPERACOES, ehEntidadeOperacoes } from "@/lib/operacoes/schemas";
import { createClient } from "@/lib/supabase/server";

import {
  MENSAGEM_MODULO_DESLIGADO,
  erroTabelaModuloAusente,
  exigirModuloOperacoesAtivo,
  validarVinculosDaOrganizacao,
} from "../_shared";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ entidade: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const bloqueioModulo = await exigirModuloOperacoesAtivo(requestId);
  if (bloqueioModulo) return bloqueioModulo;

  const { entidade } = await ctx.params;
  if (!ehEntidadeOperacoes(entidade)) {
    return fail("not_found", "Entidade operacional não encontrada.", 404, { requestId });
  }
  const config = ENTIDADES_OPERACOES[entidade];

  const authz = await requireRole("viewer", { requestId, resource: config.tabela });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const statusFiltro = url.searchParams.get("status");
  const somenteAtivos = url.searchParams.get("ativos") === "true";

  const supabase = await createClient();
  const { data, error } = await lerConjunto((inicio, fim) => {
    let query = supabase
      .from(config.tabela)
      .select("*", { count: "exact" })
      .eq("organization_id", authz.org.orgId)
      .order(config.ordenarPor, { ascending: config.ordenarAsc })
      .order("id");

    if (statusFiltro) {
      query = query.eq("status", statusFiltro);
    }
    if (somenteAtivos && (entidade === "fornecedores" || entidade === "socios")) {
      query = query.eq("is_active", true);
    }

    return query.range(inicio, fim);
  });
  if (error) {
    if (error.code === "LIMITE") {
      return fail("validation_failed", "O conjunto ultrapassa 10.000 registros. Nenhum total parcial foi exibido.", 422, { requestId });
    }
    if (erroTabelaModuloAusente(error)) {
      return fail("module_not_installed", MENSAGEM_MODULO_DESLIGADO, 409, { requestId });
    }
    return fail("internal_error", "Não foi possível carregar os registros operacionais.", 500, {
      requestId,
    });
  }

  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const bloqueioModulo = await exigirModuloOperacoesAtivo(requestId);
  if (bloqueioModulo) return bloqueioModulo;

  const { entidade } = await ctx.params;
  if (!ehEntidadeOperacoes(entidade)) {
    return fail("not_found", "Entidade operacional não encontrada.", 404, { requestId });
  }
  const config = ENTIDADES_OPERACOES[entidade];

  const authz = await requireRole(config.minRoleWrite, { requestId, resource: config.tabela });
  if (!authz.ok) return authz.response;

  const parsed = config.createSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return fail("validation_failed", parsed.error.issues[0]?.message ?? "Dados inválidos.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const erroVinculo = await validarVinculosDaOrganizacao(
    supabase,
    authz.org.orgId,
    parsed.data,
    requestId,
  );
  if (erroVinculo) return erroVinculo;

  const insertPayload: Record<string, unknown> = {
    ...parsed.data,
    organization_id: authz.org.orgId,
  };

  if (config.temMoeda) {
    const moeda = await moedaConfirmadaDaOrganizacao(supabase, authz.org.orgId);
    if (!moeda) {
      return fail("internal_error", "Não foi possível confirmar a moeda da organização.", 500, { requestId });
    }
    insertPayload.currency = moeda;
  }

  const { data, error } = await supabase
    .from(config.tabela)
    .insert(insertPayload as never)
    .select("*")
    .single();

  if (error) {
    if (erroTabelaModuloAusente(error)) {
      return fail("module_not_installed", MENSAGEM_MODULO_DESLIGADO, 409, { requestId });
    }
    if (error.code === "23505") {
      return fail("conflict", "Já existe um registro com este código nesta empresa.", 409, {
        requestId,
      });
    }
    return fail("internal_error", "Não foi possível salvar o registro operacional.", 500, {
      requestId,
    });
  }

  const criado = data as { id: string };
  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: config.auditSaved,
    resourceType: config.tabela,
    resourceId: criado.id,
    requestId,
    metadata: { entidade, operacao: "create" },
  });

  return ok(data, { requestId });
}
