/**
 * A COMANDA — abrir e listar.
 *
 * A migration 0240 trouxe as tabelas e as duas funções que movem dinheiro
 * (`fn_finalizar_comanda`, `fn_estornar_comanda`), e ninguém as chamava: o
 * módulo inteiro existia sem porta. Estas rotas são a porta.
 *
 * ⚠️ CLIENT DE SESSÃO, nunca o admin — e aqui não é só doutrina, é requisito.
 * `fn_finalizar_comanda` começa por `auth.uid() is null` e recusa; chamada com a
 * service key ela levanta `comanda_forbidden`. A RLS diz quem lê e quem escreve,
 * e `requireRole` é só a borda de autenticação.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { prepararIntencao } from "@/lib/api/intencao-de-escrita";
import { ok, fail } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { moedaConfirmadaDaOrganizacao } from "@/lib/catalogo/moeda-da-org";
import { abrirComandaSchema } from "@/lib/financeiro/comanda";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const LIMITE_PADRAO = 50;
const LIMITE_MAXIMO = 200;

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  // #1907 item 4 — comanda é MÓDULO DE TABELA: sem `modulos_instalados` a
  // linha ativa as cinco tabelas não existem e a rota não existe. 404,
  // mesmo molde da cobrança desligada (falha fechada, dois lados).
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "financeiro"))) return fail("not_found", "Not found", 404, { requestId });
  const authz = await requireRole("viewer", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const url = new URL(req.url);
  const status = url.searchParams.get("status");
  const pedido = Number(url.searchParams.get("limit"));
  const limite = Number.isSafeInteger(pedido) && pedido > 0 ? Math.min(pedido, LIMITE_MAXIMO) : LIMITE_PADRAO;

  const supabase = await createClient();
  let q = supabase
    .from("sales")
    // Literal ÚNICO, e não concatenação: o supabase-js infere o tipo do
    // resultado a partir do TEXTO do select, e um `+` no meio o reduz a `string`
    // — o embed `sale_items(...)` deixa de existir para o TypeScript.
    .select(
      "id, number, status, contact_id, attendant_user_id, appointment_id, discount_cents, total_cents, currency, payment_method_id, notes, finalized_at, cancelled_at, reversed_at, created_at, sale_items(id, description, quantity, unit_price_cents, discount_cents, total_cents, commission_percent, attendant_user_id, event_type_id)",
    )
    .eq("organization_id", authz.org.orgId)
    .order("number", { ascending: false })
    .limit(limite);

  if (status === "open" || status === "finalized" || status === "cancelled") {
    q = q.eq("status", status);
  }

  const { data, error } = await q;
  if (error) return fail("internal_error", "Não foi possível consultar as comandas.", 500, { requestId });

  // O total de uma comanda ABERTA é derivado dos itens, sempre. `total_cents` só
  // é gravado na finalização, e ler a coluna antes disso mostraria zero numa
  // comanda com itens — o tipo de número errado que o operador acredita.
  const comandas = (data ?? []).map((c) => {
    const itens = (c.sale_items ?? []) as Array<{ total_cents: number }>;
    const soma = itens.reduce((acc, i) => acc + Number(i.total_cents), 0);
    return {
      ...c,
      total_cents:
        c.status === "open" ? Math.max(soma - Number(c.discount_cents ?? 0), 0) : c.total_cents,
    };
  });

  return ok(comandas, { requestId });
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  // #1907 item 4 — comanda é MÓDULO DE TABELA: sem `modulos_instalados` a
  // linha ativa as cinco tabelas não existem e a rota não existe. 404,
  // mesmo molde da cobrança desligada (falha fechada, dois lados).
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "financeiro"))) return fail("not_found", "Not found", 404, { requestId });
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("agent", { requestId, resource: "financeiro" });
  if (!authz.ok) return authz.response;

  const lido = abrirComandaSchema.safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "corpo inválido", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const org = authz.org.orgId;

  // O operador pode pertencer a mais de uma empresa. Um UUID visível
  // pela sessão, sozinho, não confirma o vínculo com a empresa da venda.
  const contato = lido.data.contact_id ?? null;
  const agendamento = lido.data.appointment_id ?? null;
  if (contato) {
    const { data: pessoa, error } = await supabase
      .from("contacts")
      .select("id")
      .eq("organization_id", org)
      .eq("id", contato)
      .maybeSingle();
    if (error) return fail("internal_error", "Não foi possível conferir o contato.", 500, { requestId });
    if (pessoa?.id !== contato) {
      return fail("validation_failed", "Confira o contato da comanda.", 422, { requestId });
    }
  }
  let contatoDaAgenda: string | null = null;
  if (agendamento) {
    const { data: horario, error } = await supabase
      .from("calendar_appointments")
      .select("id, contact_id")
      .eq("organization_id", org)
      .eq("id", agendamento)
      .maybeSingle();
    if (error) return fail("internal_error", "Não foi possível conferir o agendamento.", 500, { requestId });
    if (horario?.id !== agendamento || (contato && horario.contact_id !== contato)) {
      return fail("validation_failed", "Confira o agendamento e o contato da comanda.", 422, { requestId });
    }
    contatoDaAgenda = horario.contact_id ?? null;
  }

  // Não preencher o contato omitido na abertura. Ao recuperar uma venda,
  // porém, um contato já vinculado deve corresponder à agenda consultada.
  function contatoCompativel(vinculo: unknown) {
    if (contato !== null) return vinculo === contato;
    if (agendamento === null) return true;
    return vinculo === null || vinculo === contatoDaAgenda;
  }

  const intencao = await prepararIntencao({
    req, db: supabase, organizationId: authz.org.orgId, actorId: authz.user.id, requestId,
    endpoint: "POST /api/v1/financeiro/comandas", corpo: lido.data, alvo: lido.data.appointment_id ?? undefined,
    reler: async (registro) => {
      let consulta = supabase.from("sales").select("id, number, status, contact_id")
        .eq("organization_id", org).eq("id", registro)
        .eq("created_by_user_id", authz.user.id).eq("status", "open");
      if (contato) consulta = consulta.eq("contact_id", contato);
      if (agendamento) consulta = consulta.eq("appointment_id", agendamento);
      const { data, error } = await consulta.maybeSingle();
      if (error || !data || !contatoCompativel(data.contact_id)) return { data: null, error };
      const { id, number, status } = data;
      return { data: { id, number, status }, error: null };
    },
  });
  if ("resposta" in intencao) return intencao.resposta;

  // IDEMPOTÊNCIA POR AGENDAMENTO, antes de qualquer escrita.
  //
  // O índice único da 0243 é a garantia de verdade (duas requisições simultâneas
  // não passam pelas duas consultas). Este atalho existe para o caso comum, o
  // toque repetido, devolver a comanda que já existe em vez de um 409 que a tela
  // teria de traduzir.
  if (agendamento) {
    const { data: existente, error: erroLeitura } = await supabase
      .from("sales")
      .select("id, number, status, contact_id")
      .eq("organization_id", org)
      .eq("appointment_id", agendamento)
      .neq("status", "cancelled")
      .maybeSingle();
    if (erroLeitura) return fail("internal_error", "Não foi possível consultar a comanda.", 500, { requestId });
    if (existente) {
      if (!contatoCompativel(existente.contact_id)) {
        return fail("conflict", "Confira o contato da comanda vinculada ao agendamento.", 409, { requestId });
      }
      const { id, number, status } = existente;
      return ok({ id, number, status, ja_existia: true }, { requestId });
    }
  }

  // A MOEDA VEM DA ORGANIZAÇÃO, nunca do corpo e nunca do default da coluna.
  // Sem isto a comanda nascia em BRL (default `'BRL'` de `sales.currency`) em
  // toda organização que opera em euro, e a tela mostrava R$ ao lado do € que
  // a própria lista de pendentes exibia — dois números para o mesmo
  // atendimento (#2160). O corpo nem declara `currency`: o Zod descarta.
  const moeda = await moedaConfirmadaDaOrganizacao(supabase, org);
  if (!moeda) {
    return fail("internal_error", "Não foi possível confirmar a moeda da organização.", 500, { requestId });
  }

  const bloqueio = await intencao.reservar();
  if (bloqueio) return bloqueio;

  const { data: numero, error: erroNumero } = await supabase.rpc("fn_proximo_numero_de_comanda", {
    p_org: org,
  });
  if (erroNumero || !Number.isSafeInteger(numero) || numero < 1) {
    return fail("internal_error", "Não foi possível obter o número da comanda.", 500, { requestId });
  }

  const { data, error } = await supabase
    .from("sales")
    .insert({
      organization_id: org,
      number: numero,
      contact_id: contato,
      appointment_id: agendamento,
      attendant_user_id: authz.user.id,
      created_by_user_id: authz.user.id,
      notes: lido.data.notes ?? null,
      currency: moeda,
    })
    .select("id, number, status, organization_id, contact_id, appointment_id, currency")
    .single();

  if (error) {
    // 23505 = a corrida que o índice único pegou: o número foi tomado entre a
    // chamada da sequência e o insert, ou o agendamento já tinha comanda.
    if (error.code === "23505") {
      return fail("conflict", "Esta comanda já foi aberta.", 409, { requestId });
    }
    return fail("internal_error", "Não foi possível confirmar a abertura da comanda.", 500, { requestId });
  }

  if (
    !data?.id || data.number !== numero || data.status !== "open" ||
    data.organization_id !== org || data.currency !== moeda ||
    data.contact_id !== contato || data.appointment_id !== agendamento
  ) {
    return fail("idempotency_in_progress", "Não foi possível confirmar a abertura. Confira a lista de comandas antes de repetir.", 409, { requestId });
  }
  await intencao.confirmar(data.id);
  await audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "comanda.aberta",
    resourceType: "sale",
    resourceId: data.id,
    requestId,
    metadata: { number: data.number, appointment_id: lido.data.appointment_id ?? null },
  });

  return ok({ id: data.id, number: data.number, status: data.status }, { requestId });
}
