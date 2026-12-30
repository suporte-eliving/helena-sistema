/**
 * OS LANÇAMENTOS — o dinheiro que não veio de comanda.
 *
 * Até aqui `financial_entries` só nascia de `fn_finalizar_comanda`. Consequência
 * prática: o relatório de faturamento tinha uma linha "Saiu" que era zero para
 * sempre, porque não havia como registrar aluguel, material ou salário. Metade
 * do financeiro existia.
 *
 * ⚠️ SÓ ENTRADA MANUAL, nunca de comanda. `origin` é gravado como `'manual'` e
 * não vem do corpo: deixar quem chama escolher `'sale'` permitiria criar uma
 * entrada que o relatório conta como venda sem existir comanda nenhuma por trás.
 *
 * ⚠️ CLIENT DE SESSÃO. A RLS já diz que escrever exige `agent`, e a rota cobra o
 * mesmo degrau de propósito — pedir `manager` aqui criaria uma segunda régua, e
 * quem chamasse com um token de servidor passaria pela RLS mesmo assim.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { prepararIntencao } from "@/lib/api/intencao-de-escrita";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { moedaConfirmadaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { dreQuerySchema } from "@/lib/financeiro/gerencial";
import { conferirContaDoLancamento } from "@/lib/financeiro/conta-do-lancamento";
import { conferirPlanoDoLancamento } from "@/lib/financeiro/plano-do-lancamento";
import { lancamentosComObrigacao } from "@/lib/financeiro/vinculos-operacoes";
import { lerConjunto } from "@/lib/operacoes/paginas";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const dataIsoSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida.")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "Data inválida.");

const criarSchema = z.object({
  account_id: z.string().uuid(),
  account_plan_id: z.string().uuid().nullish(),
  supplier_id: z.string().uuid().nullish(),
  direction: z.enum(["in", "out"]),
  // O CHECK do banco exige positivo, e quem dá o sinal é `direction`. Recusar
  // zero aqui é o mesmo motivo: um lançamento de R$ 0,00 não é dinheiro, é ruído
  // no extrato.
  amount_cents: z.number().int().min(1).max(1_000_000_000),
  description: z.string().min(1).max(300),
  entry_date: dataIsoSchema,
  competence_date: dataIsoSchema.nullish(),
  due_date: dataIsoSchema.nullish(),
  status: z.enum(["pending", "paid"]).default("pending"),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const de = url.searchParams.get("de");
  const ate = url.searchParams.get("ate");
  const status = url.searchParams.get("status");
  const semPlano = url.searchParams.get("sem_plano") === "1";
  const regime = url.searchParams.get("regime");
  const moeda = url.searchParams.get("moeda");
  // A consulta comum continua aceitando períodos abertos. O recorte da DRE,
  // por sua vez, só existe para uma moeda, um regime e um período completos.
  if (regime !== null || moeda !== null) {
    if (!semPlano || status !== null || !moeda || !/^[A-Z]{3}$/.test(moeda) ||
        !dreQuerySchema.safeParse({ de, ate, regime }).success) {
      return fail("validation_failed", "Filtro de classificação da DRE inválido.", 422, { requestId });
    }
  }

  if (de && !dataIsoSchema.safeParse(de).success) {
    return fail("validation_failed", "Data inicial inválida.", 422, { requestId });
  }
  if (ate && !dataIsoSchema.safeParse(ate).success) {
    return fail("validation_failed", "Data final inválida.", 422, { requestId });
  }

  const supabase = await createClient();
  const { data, error } = await lerConjunto((inicio, fim) => {
    let q = supabase
      .from("financial_entries")
      .select(
        "id, account_id, account_plan_id, supplier_id, sale_id, direction, amount_cents, currency, description, entry_date, competence_date, due_date, status, paid_at, origin, reverses_entry_id, created_at",
        { count: "exact" },
      )
      .eq("organization_id", authz.org.orgId)
      .order("entry_date", { ascending: false })
      .order("id");

    if (regime && moeda && de && ate) {
      // Mesmo recorte de fn_dre_gerencial. São datas civis já validadas.
      // O Postgres aplica o mesmo fuso da sessão a paid_at e ao limite diário.
      const coluna = regime === "caixa" ? "paid_at" : "competence_date";
      const ultimo = regime === "caixa" ? ate + "T23:59:59.999999" : ate;
      q = q.eq("currency", moeda).or(
        `and(${coluna}.gte.${de},${coluna}.lte.${ultimo}),` +
        `and(${coluna}.is.null,entry_date.gte.${de},entry_date.lte.${ate})`,
      );
      q = regime === "caixa" ? q.eq("status", "paid") : q.in("status", ["paid", "pending"]);
    } else {
      if (de) q = q.gte("entry_date", de);
      if (ate) q = q.lte("entry_date", ate);
      if (status === "pending" || status === "paid") q = q.eq("status", status);
    }
    if (semPlano) q = q.is("account_plan_id", null).is("sale_id", null);

    return q.range(inicio, fim);
  });
  if (error) {
    if (error.code === "LIMITE")
      return fail("validation_failed", error.message, 422, { requestId });
    return fail("internal_error", "Não foi possível consultar os lançamentos.", 500, { requestId });
  }
  const ids = data
    .filter((row) => row.origin === "manual" && row.status === "pending")
    .map((row) => row.id);
  const vinculados = await lancamentosComObrigacao(supabase, authz.org.orgId, ids);
  if (!vinculados)
    return fail("internal_error", "Não foi possível verificar a origem dos lançamentos.", 500, {
      requestId,
    });
  return ok(
    data.map((row) => ({ ...row, vinculado_obrigacao: vinculados.has(row.id) })),
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("agent", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const lido = criarSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "corpo inválido", 422, {
      requestId,
    });
  }

  const supabase = await createClient();

  const intencao = await prepararIntencao({
    req, db: supabase, organizationId: authz.org.orgId, actorId: authz.user.id, requestId,
    endpoint: "POST /api/v1/financeiro/lancamentos", corpo: lido.data,
    reler: (registro) => supabase.from("financial_entries").select("id, direction, amount_cents, currency, status, entry_date")
      .eq("organization_id", authz.org.orgId).eq("id", registro)
      .eq("created_by_user_id", authz.user.id).eq("origin", "manual")
      .maybeSingle(),
  });
  if ("resposta" in intencao) return intencao.resposta;

  if (lido.data.supplier_id) {
    const { data: fornecedor, error: erroFornecedor } = await supabase
      .from("erp_suppliers")
      .select("id")
      .eq("id", lido.data.supplier_id)
      .eq("organization_id", authz.org.orgId)
      .maybeSingle();
    if (erroFornecedor || !fornecedor) {
      return fail("validation_failed", "Fornecedor inválido para esta organização.", 422, {
        requestId,
      });
    }
  }

  // A organização define a moeda. O corpo da requisição não pode substituí-la.
  const moeda = await moedaConfirmadaDaOrganizacao(supabase, authz.org.orgId);
  if (!moeda) {
    return fail("internal_error", "Não foi possível confirmar a moeda da organização.", 500, { requestId });
  }
  const recusa = await conferirContaDoLancamento(
    supabase, authz.org.orgId, lido.data.account_id, moeda,
  );
  if (recusa) {
    return fail(recusa.codigo, recusa.mensagem, recusa.codigo === "internal_error" ? 500 : 422, { requestId });
  }

  const plano = await conferirPlanoDoLancamento(
    supabase, authz.org.orgId, lido.data.account_plan_id, lido.data.direction,
  );
  if (plano) {
    return fail(plano.codigo, traduzir(plano.mensagem, authz.user.idioma),
      plano.codigo === "internal_error" ? 500 : 422, { requestId });
  }

  const bloqueio = await intencao.reservar();
  if (bloqueio) return bloqueio;

  const { data, error } = await supabase
    .from("financial_entries")
    .insert({
      organization_id: authz.org.orgId,
      currency: moeda,
      account_id: lido.data.account_id,
      account_plan_id: lido.data.account_plan_id ?? null,
      supplier_id: lido.data.supplier_id ?? null,
      direction: lido.data.direction,
      amount_cents: lido.data.amount_cents,
      description: lido.data.description,
      entry_date: lido.data.entry_date,
      competence_date: lido.data.competence_date ?? lido.data.entry_date,
      due_date: lido.data.due_date ?? lido.data.entry_date,
      status: lido.data.status,
      // Nasce pago só se quem lançou disse que já pagou. `paid_at` acompanha o
      // status e não vem do corpo: uma data de pagamento que não corresponde ao
      // status é a linha que faz o relatório e o extrato contarem histórias
      // diferentes.
      paid_at: lido.data.status === "paid" ? new Date().toISOString() : null,
      origin: "manual",
      created_by_user_id: authz.user.id,
    })
    .select("id, direction, amount_cents, currency, status, entry_date")
    .single();

  if (error) {
    // 23503 = a conta não existe nesta organização. Sem a tradução, chegaria
    // como 500 e a pessoa não saberia que basta escolher outra conta.
    if (error.code === "23503") {
      return fail("validation_failed", "Conta ou plano de contas inválido.", 422, { requestId });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }

  if (!data?.id) {
    return fail("idempotency_in_progress", "Não foi possível confirmar a gravação. Confira os lançamentos antes de repetir.", 409, { requestId });
  }
  await intencao.confirmar(data.id);
  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "financeiro.lancamento_criado",
    resourceType: "financial_entry",
    resourceId: data.id,
    requestId,
    metadata: {
      direction: data.direction,
      amount_cents: data.amount_cents,
      status: data.status,
    },
  });

  return ok(data, { requestId });
}
