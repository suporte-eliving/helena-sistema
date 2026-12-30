import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { ENTIDADES_OPERACOES, ehEntidadeOperacoes } from "@/lib/operacoes/schemas";
import { createClient } from "@/lib/supabase/server";

import {
  MENSAGEM_MODULO_DESLIGADO,
  erroTabelaModuloAusente,
  exigirModuloOperacoesAtivo,
  validarVinculosDaOrganizacao,
} from "../../_shared";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ entidade: string; id: string }> };

const idSchema = z.string().uuid("Identificador inválido.");

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const bloqueioModulo = await exigirModuloOperacoesAtivo(requestId);
  if (bloqueioModulo) return bloqueioModulo;

  const { entidade, id } = await ctx.params;
  if (!ehEntidadeOperacoes(entidade)) {
    return fail("not_found", "Entidade operacional não encontrada.", 404, { requestId });
  }
  const idValidado = idSchema.safeParse(id);
  if (!idValidado.success) {
    return fail("validation_failed", "Identificador inválido.", 422, { requestId });
  }
  const recordId = idValidado.data;

  const config = ENTIDADES_OPERACOES[entidade];
  const authz = await requireRole(config.minRoleWrite, { requestId, resource: config.tabela });
  if (!authz.ok) return authz.response;

  const corpo = await req.json().catch(() => null);
  const parsed = config.patchSchema.safeParse(corpo);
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

  const updatePayload: Record<string, unknown> = {
    ...Object.fromEntries(Object.entries(parsed.data).filter(([key]) => Object.hasOwn(corpo, key))),
    updated_at: new Date().toISOString(),
  };

  let edicao = supabase
    .from(config.tabela)
    .update(updatePayload as never)
    .eq("id", idValidado.data)
    .eq("organization_id", authz.org.orgId);
  if (entidade === "obrigacoes") {
    edicao = edicao.is("financial_entry_id", null).in("status", ["pendente", "cancelada"]);
  }
  const { data, error } = await edicao.select("*").maybeSingle();

  if (error) {
    if (erroTabelaModuloAusente(error)) {
      return fail("module_not_installed", MENSAGEM_MODULO_DESLIGADO, 409, { requestId });
    }
    if (error.code === "23505") {
      return fail("conflict", "Já existe um registro com este código nesta empresa.", 409, {
        requestId,
      });
    }
    return fail("internal_error", "Não foi possível atualizar o registro operacional.", 500, {
      requestId,
    });
  }

  if (!data && entidade === "obrigacoes") {
    return fail(
      "conflict",
      "Obrigação indisponível ou já vinculada ao caixa. Atualize a lista.",
      409,
      { requestId },
    );
  }
  if (!data) {
    return fail("not_found", "Registro operacional não encontrado.", 404, { requestId });
  }

  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: config.auditSaved,
    resourceType: config.tabela,
    resourceId: recordId,
    requestId,
    metadata: { entidade, operacao: "update" },
  });

  return ok(data, { requestId });
}

export async function DELETE(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const bloqueioModulo = await exigirModuloOperacoesAtivo(requestId);
  if (bloqueioModulo) return bloqueioModulo;

  const { entidade, id } = await ctx.params;
  if (!ehEntidadeOperacoes(entidade)) {
    return fail("not_found", "Entidade operacional não encontrada.", 404, { requestId });
  }
  const idValidado = idSchema.safeParse(id);
  if (!idValidado.success) {
    return fail("validation_failed", "Identificador inválido.", 422, { requestId });
  }
  const recordId = idValidado.data;

  const config = ENTIDADES_OPERACOES[entidade];
  const authz = await requireRole(config.minRoleWrite, { requestId, resource: config.tabela });
  if (!authz.ok) return authz.response;

  const supabase = await createClient();

  // Mesmo filtro na escrita: uma provisão concorrente não pode deixar o caixa órfão.
  let exclusao = supabase
    .from(config.tabela)
    .delete()
    .eq("id", idValidado.data)
    .eq("organization_id", authz.org.orgId);
  if (entidade === "obrigacoes") {
    exclusao = exclusao.is("financial_entry_id", null).in("status", ["pendente", "cancelada"]);
  }
  const { data: removido, error } = await exclusao.select("id").maybeSingle();

  if (error) {
    if (erroTabelaModuloAusente(error)) {
      return fail("module_not_installed", MENSAGEM_MODULO_DESLIGADO, 409, { requestId });
    }
    return fail("internal_error", "Não foi possível remover o registro operacional.", 500, {
      requestId,
    });
  }

  if (!removido) {
    return entidade === "obrigacoes"
      ? fail(
          "conflict",
          "Obrigação indisponível ou já vinculada ao caixa. Atualize a lista.",
          409,
          { requestId },
        )
      : fail("not_found", "Registro operacional não encontrado.", 404, { requestId });
  }

  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: config.auditDeleted,
    resourceType: config.tabela,
    resourceId: recordId,
    requestId,
    metadata: { entidade },
  });

  return ok({ deleted: true, id: idValidado.data }, { requestId });
}
