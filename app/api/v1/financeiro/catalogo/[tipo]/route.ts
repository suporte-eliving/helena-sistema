/**
 * O catálogo financeiro: contas, formas de pagamento e plano de contas.
 *
 * ⚠️ USA O CLIENT DE SESSÃO, nunca o admin. A RLS já diz quem lê (a organização)
 * e quem escreve (manager+), e repetir a regra aqui criaria uma segunda fonte da
 * mesma verdade — a que roda em TypeScript seria a pior das duas. `requireRole`
 * é só a borda de autenticação.
 *
 * ⚠️ DELETE INATIVA, não apaga. Conta com lançamento é história; apagá-la
 * deixaria o lançamento órfão ou o levaria junto. É a mesma decisão de
 * `agenda/tipos`, e a razão é igual: o passado não se reescreve porque alguém
 * parou de usar uma forma de pagamento.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { moedaConfirmadaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import {
  COLUNAS_POR_ENTIDADE,
  ENTIDADES_DO_CATALOGO,
  ROTULO_DA_ENTIDADE,
  SCHEMA_POR_ENTIDADE,
  ehEntidadeDoCatalogo,
  lerAlteracao,
  temColunaDeMoeda,
} from "@/lib/financeiro/catalogo";
import {
  conferirAlteracaoDeRecorrencia,
  conferirContaDoLancamento,
} from "@/lib/financeiro/conta-do-lancamento";
import {
  AVISO_CLASSIFICACAO_ALTERADA,
  conferirPlanoDoCatalogo,
} from "@/lib/financeiro/plano-do-catalogo";
import { grupoDrePadrao } from "@/lib/financeiro/gerencial";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { traduzir } from "@/lib/i18n/dicionario";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ tipo: string }> };

/** Resolve a entidade do path, ou devolve a resposta de recusa. */
async function entidade(ctx: Ctx, requestId: string) {
  const { tipo } = await ctx.params;
  if (!ehEntidadeDoCatalogo(tipo)) {
    return {
      ok: false as const,
      response: fail("not_found", "Catálogo desconhecido.", 404, { requestId }),
    };
  }
  // #1907: `commission_rules` é tabela do módulo `financeiro` (a comanda). Sem ele
  // instalado ela não existe, e este catálogo também não — 404, como as rotas de
  // comandas. As outras entidades são do caixa, que é núcleo.
  if (tipo === "regras_de_comissao" && !(await moduloLigado(createAdminClient(), "financeiro"))) {
    return {
      ok: false as const,
      response: fail("not_found", "Catálogo desconhecido.", 404, { requestId }),
    };
  }
  return { ok: true as const, tipo, tabela: ENTIDADES_DO_CATALOGO[tipo] };
}

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const e = await entidade(ctx, requestId);
  if (!e.ok) return e.response;

  const authz = await requireRole("viewer", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const supabase = await createClient();
  // `inativos=1` para quem precisa ver o que saiu de uso — a tela normal não
  // mostra, mas o histórico existe e alguém vai perguntar por ele.
  const incluirInativos = new URL(req.url).searchParams.get("inativos") === "1";
  let q = supabase
    .from(e.tabela)
    .select(COLUNAS_POR_ENTIDADE[e.tipo])
    .eq("organization_id", authz.org.orgId)
    .order("name", { ascending: true })
    .limit(500);
  if (!incluirInativos) q = q.eq("is_active", true);

  const { data, error } = await q;
  if (error) return fail("internal_error", error.message, 500, { requestId });
  return ok(data ?? [], { requestId });
}

export async function POST(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const e = await entidade(ctx, requestId);
  if (!e.ok) return e.response;

  const authz = await requireRole("manager", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const lido = SCHEMA_POR_ENTIDADE[e.tipo].safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", t(lido.error.issues[0]?.message ?? "corpo inválido"), 422, {
      requestId,
    });
  }

  const supabase = await createClient();

  // ─── A MOEDA É DA ORGANIZAÇÃO, NUNCA DO CORPO (#3379) ──────────────────
  //
  // `financial_accounts.currency` e `recurring_entries.currency` têm
  // `default 'BRL'` no banco, e nenhum dos dois schemas declara o campo: sem
  // esta linha a conta e o molde de uma organização em dólar nasciam em real —
  // e o cron da recorrência copiava essa moeda para cada lançamento do mês, para
  // sempre. Se a consulta da moeda falhar, preserve os dados e permita uma nova tentativa.
  const linha: Record<string, unknown> = {
    ...lido.data,
    organization_id: authz.org.orgId,
  };
  if (e.tipo === "planos_de_conta" && !linha.dre_group) {
    linha.dre_group = grupoDrePadrao(linha.direction === "in" ? "in" : "out");
  }
  if (e.tipo === "recorrencias" && typeof linha.supplier_id === "string") {
    const { data: fornecedor, error: erroFornecedor } = await supabase
      .from("erp_suppliers")
      .select("id")
      .eq("id", linha.supplier_id)
      .eq("organization_id", authz.org.orgId)
      .maybeSingle();
    if (erroFornecedor || !fornecedor) {
      return fail("validation_failed", t("Fornecedor inválido para esta organização."), 422, {
        requestId,
      });
    }
  }
  const plano = await conferirPlanoDoCatalogo(supabase, authz.org.orgId, e.tipo, linha, undefined);
  if (!plano.ok) {
    const status = { validation_failed: 422, conflict: 409, not_found: 404, internal_error: 500 } as const;
    return fail(plano.codigo, t(plano.mensagem), status[plano.codigo], { requestId });
  }
  if (temColunaDeMoeda(e.tipo)) {
    const moeda = await moedaConfirmadaDaOrganizacao(supabase, authz.org.orgId);
    if (!moeda) {
      return fail("internal_error", t("Não foi possível confirmar a moeda da organização."), 500, {
        requestId,
      });
    }
    linha.currency = moeda;
    if (e.tipo === "recorrencias") {
      const recusa = await conferirContaDoLancamento(
        supabase,
        authz.org.orgId,
        typeof linha.account_id === "string" ? linha.account_id : null,
        moeda,
      );
      if (recusa) {
        return fail(recusa.codigo, t(recusa.mensagem), recusa.codigo === "internal_error" ? 500 : 422, {
          requestId,
        });
      }
    }
  }

  const { data, error } = await supabase
    .from(e.tabela)
    .insert(linha)
    .select(COLUNAS_POR_ENTIDADE[e.tipo])
    .single();

  if (error) {
    // 23505 é o nome repetido entre os ATIVOS — recusa esperada, não erro.
    if (error.code === "23505") {
      return fail("conflict", `${t(ROTULO_DA_ENTIDADE[e.tipo])}: ${t("esse nome já existe.")}`, 409, {
        requestId,
      });
    }
    // 23503 é a FK: forma de pagamento apontando para conta que não é da
    // organização, ou que não existe.
    if (error.code === "23503") {
      return fail("validation_failed", t("A conta informada não existe nesta organização."), 422, {
        requestId,
      });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }

  void audit({
    action: "financeiro.catalogo_criado",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: e.tabela,
    // ⚠️ Cast por `unknown`: `lib/database.types.ts` ainda não conhece estas
    // três tabelas, porque ele é gerado a partir de um banco que já tem a
    // migration aplicada — e ela nasce neste mesmo PR. Regenerar os tipos é o
    // passo seguinte ao merge, e aí estes casts saem. Registrado aqui para não
    // virar `any` esquecido.
    resourceId: (data as unknown as { id: string }).id,
    requestId,
    metadata: { tipo: e.tipo, nome: lido.data.name },
  });

  return ok(data, { requestId, status: 201 });
}

const alterarSchema = z.object({ id: z.string().uuid() }).passthrough();

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const e = await entidade(ctx, requestId);
  if (!e.ok) return e.response;

  const authz = await requireRole("manager", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const corpo = await req.json().catch(() => ({}));
  const base = alterarSchema.safeParse(corpo);
  if (!base.success) return fail("validation_failed", t("id inválido."), 422, { requestId });

  // Cada campo opcional: alterar um não obriga a reenviar os outros. E só o que
  // veio no corpo é gravado — ver `lerAlteracao`.
  const { id: _id, ...resto } = corpo as Record<string, unknown>;
  const lido = lerAlteracao(e.tipo, resto);
  if (!lido.ok) return fail("validation_failed", t(lido.mensagem), 422, { requestId });
  const campos = lido.campos;
  if (Object.keys(campos).length === 0) {
    return fail("validation_failed", t("Nenhum campo para alterar."), 422, { requestId });
  }

  const supabase = await createClient();
  if (e.tipo === "recorrencias" && typeof campos.account_id === "string") {
    const recusa = await conferirAlteracaoDeRecorrencia(
      supabase,
      authz.org.orgId,
      base.data.id,
      campos.account_id,
    );
    if (recusa) {
      const status = { validation_failed: 422, not_found: 404, internal_error: 500 } as const;
      return fail(recusa.codigo, t(recusa.mensagem), status[recusa.codigo], { requestId });
    }
  }
  if (e.tipo === "recorrencias" && typeof campos.supplier_id === "string") {
    const { data: fornecedor, error: erroFornecedor } = await supabase
      .from("erp_suppliers")
      .select("id")
      .eq("id", campos.supplier_id)
      .eq("organization_id", authz.org.orgId)
      .maybeSingle();
    if (erroFornecedor || !fornecedor) {
      return fail("validation_failed", t("Fornecedor inválido para esta organização."), 422, {
        requestId,
      });
    }
  }
  const plano = await conferirPlanoDoCatalogo(supabase, authz.org.orgId, e.tipo, campos, base.data.id);
  if (!plano.ok) {
    const status = { validation_failed: 422, conflict: 409, not_found: 404, internal_error: 500 } as const;
    return fail(plano.codigo, t(plano.mensagem), status[plano.codigo], { requestId });
  }
  let edicao = supabase
    .from(e.tabela)
    .update(plano.versao ? { ...campos, updated_at: new Date().toISOString() } : campos)
    .eq("id", base.data.id)
    .eq("organization_id", authz.org.orgId);
  if (plano.versao) edicao = edicao.eq("updated_at", plano.versao);
  const { data, error } = await edicao.select(COLUNAS_POR_ENTIDADE[e.tipo]).maybeSingle();

  if (error) {
    if (error.code === "23505") {
      return fail("conflict", `${t(ROTULO_DA_ENTIDADE[e.tipo])}: ${t("esse nome já existe.")}`, 409, {
        requestId,
      });
    }
    // Os mesmos da criação: 23503 é conta de outra organização (ou inexistente),
    // 23514 é a regra de comissão que ficaria sem alvo. Recusa, não erro.
    if (error.code === "23503") {
      return fail("validation_failed", t("A conta informada não existe nesta organização."), 422, {
        requestId,
      });
    }
    if (error.code === "23514") {
      return fail("validation_failed", t("Escolha ao menos uma pessoa ou um serviço."), 422, {
        requestId,
      });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }
  if (!data && plano.versao) return fail("conflict", t(AVISO_CLASSIFICACAO_ALTERADA), 409, { requestId });
  if (!data) return fail("not_found", t("Não encontrado."), 404, { requestId });

  void audit({
    action: "financeiro.catalogo_alterado",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: e.tabela,
    resourceId: base.data.id,
    requestId,
    metadata: { tipo: e.tipo, campos: Object.keys(campos) },
  });

  return ok(data, { requestId });
}

export async function DELETE(req: NextRequest, ctx: Ctx): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const e = await entidade(ctx, requestId);
  if (!e.ok) return e.response;

  const authz = await requireRole("manager", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const lido = z
    .object({ id: z.string().uuid() })
    .safeParse(await req.json().catch(() => ({})));
  if (!lido.success) return fail("validation_failed", t("id inválido."), 422, { requestId });

  // INATIVA. Ver o cabeçalho: o passado não se reescreve.
  const supabase = await createClient();
  const { data, error } = await supabase
    .from(e.tabela)
    .update({ is_active: false })
    .eq("id", lido.data.id)
    .eq("organization_id", authz.org.orgId)
    .select("id")
    .maybeSingle();

  if (error) return fail("internal_error", error.message, 500, { requestId });
  if (!data) return fail("not_found", t("Não encontrado."), 404, { requestId });

  void audit({
    action: "financeiro.catalogo_inativado",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: e.tabela,
    resourceId: lido.data.id,
    requestId,
    metadata: { tipo: e.tipo },
  });

  return ok({ id: lido.data.id, is_active: false }, { requestId });
}
