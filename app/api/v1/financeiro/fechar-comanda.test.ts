// @vitest-environment node
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as fechar } from "@/app/api/v1/financeiro/comandas/[id]/finalizar/route";
import { POST as estornar } from "@/app/api/v1/financeiro/comandas/[id]/estornar/route";
import { POST as incluir } from "@/app/api/v1/financeiro/comandas/[id]/itens/route";
import { DELETE as remover } from "@/app/api/v1/financeiro/comandas/[id]/itens/[itemId]/route";
import { GET, PATCH } from "@/app/api/v1/financeiro/comandas/[id]/route";
import { GET as pendentes } from "@/app/api/v1/financeiro/comandas/pendentes/route";
import { POST as faturar } from "@/app/api/v1/financeiro/comandas/faturar-lote/route";
import { crmManageComanda } from "@/lib/mcp/tools/maestro-erp-holding";
import type { McpContext } from "@/lib/mcp/types";

type Linha = Record<string, unknown>;
const h = vi.hoisted(() => ({
  moeda: vi.fn(), rpc: vi.fn(), audit: vi.fn(), erro: vi.fn(), org: "", usuario: "",
  db: {} as unknown, acesso: true, ligado: true,
}));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: h.erro } }));
vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "ficticio-apenas-neste-teste" } }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => h.db }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => h.ligado }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => h.acesso
    ? { ok: true, org: { orgId: h.org }, user: { id: h.usuario } }
    : { ok: false, response: new Response(null, { status: 403 }) },
}));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaConfirmadaDaOrganizacao: h.moeda, moedaDaOrganizacao: async () => "BRL" }));
vi.mock("@/lib/financeiro/comissao-do-item", () => ({ percentualDoItem: async () => 10 }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (s: string) => s }));

const id = randomUUID(), itemId = randomUUID(), forma = randomUUID(), agenda = randomUUID();
const rota = { params: Promise.resolve({ id, itemId }) };
const pagamento = { payment_method_id: forma, loyalty_points: 4 };
const corpo = (valor: Linha = {}) => new Request("https://teste.invalid/", {
  method: "POST", body: JSON.stringify(valor),
}) as NextRequest;
const recibo = {
  sale_id: id, total_cents: 2250, number: 8, currency: "BRL", entry_id: randomUUID(),
  commissions_created: 1, ja_finalizada: false,
};
const opcoes = { action: "finalize", sale_id: id, ...pagamento } as const;
const sucesso = (data: unknown) => ({ data, error: null });
const falha = (message: string) => ({ data: null, error: { message, code: "22023" } });
const consultas: { tabela: string; acao: string; filtros: Linha }[] = [];
const estado = {
  fechamentoConcorrente: false, itemFechado: false, preco: 2250, semNumero: false, semVenda: false,
  erroNaLeitura: false, colisao: "",
};
function banco(tabela: string) {
  const q = { tabela, acao: "ler", filtros: {} as Linha };
  consultas.push(q);
  function resultado() {
    if (tabela === "sales") {
      if (q.acao === "ler" && estado.erroNaLeitura) return falha("texto privado de infraestrutura");
      if (q.acao === "editar" && estado.fechamentoConcorrente) return sucesso(null);
      if (q.acao === "criar" && estado.colisao) return { data: null, error: { code: "23505", message: "conflito" } };
      if (q.acao === "ler" && estado.colisao) return sucesso(estado.colisao === "numero" ? null : { status: estado.colisao });
      if (q.acao === "criar" && estado.semVenda) return sucesso(null);
      return sucesso({ id, status: "open", number: 8, total_cents: 2250, currency: "BRL", sale_items: [] });
    }
    if (tabela === "sale_items") return estado.itemFechado ? falha("comanda_fechada") : sucesso({ id: itemId });
    if (tabela === "calendar_appointments") return sucesso([{
      id: agenda, contact_id: null, status: "confirmed", title: "Consulta",
      calendar_event_types: { default_price_cents: estado.preco, name: "Consulta" },
    }]);
    return sucesso(null);
  }
  return {
    select() { return this; },
    lt(k: string, v: unknown) { q.filtros[k] = v; return this; },
    gte() { return this; }, order() { return this; }, limit() { return this; }, neq() { return this; },
    eq(k: string, v: unknown) { q.filtros[k] = v; return this; },
    in(k: string, v: unknown) { q.filtros[k] = v; return this; },
    update() { q.acao = "editar"; return this; },
    insert() { q.acao = "criar"; return this; },
    delete() { q.acao = "apagar"; return this; },
    single: async () => resultado(), maybeSingle: async () => resultado(),
    then: (ok: (v: unknown) => unknown) => Promise.resolve(resultado()).then(ok),
  };
}

function contexto(opcoes: Partial<McpContext> = {}): McpContext {
  return { actor: { type: "user", id: h.usuario }, role: "manager", apiTokenId: "", requestId: randomUUID(),
    organizationId: h.org, supabase: h.db as McpContext["supabase"], ...opcoes };
}
const lote = (ids = [agenda]) => faturar(corpo({ payment_method_id: forma, appointment_ids: ids }));
beforeEach(() => {
  vi.resetAllMocks();
  consultas.length = 0;
  Object.assign(estado, { fechamentoConcorrente: false, itemFechado: false, preco: 2250,
    semNumero: false, semVenda: false, erroNaLeitura: false });
  estado.colisao = "";
  h.moeda.mockResolvedValue("BRL");
  h.org = randomUUID();
  h.usuario = randomUUID();
  h.acesso = h.ligado = true;
  h.db = { from: banco, rpc: h.rpc };
  h.rpc.mockImplementation(async (fn: string) =>
    sucesso(fn === "fn_proximo_numero_de_comanda" ? (estado.semNumero ? null : 8) : recibo));
});

describe("fechamento pela sessão", () => {
  it("não consulta o banco com módulo ausente ou papel recusado", async () => {
    h.ligado = false;
    expect((await fechar(corpo(pagamento), rota)).status).toBe(404);
    h.ligado = true;
    h.acesso = false;
    expect((await fechar(corpo(pagamento), rota)).status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });
  it.each(["comanda_sem_valor", "conta_inativa_ou_invalida", "moeda_da_conta_divergente"])(
    "explica %s sem devolver texto interno do banco", async (motivo) => {
      h.rpc.mockResolvedValue(falha(motivo));
      const resposta = await fechar(corpo(pagamento), rota);
      expect(resposta.status).toBe(422);
      expect((await resposta.json()).error.message).not.toContain(motivo);
      expect(h.audit).not.toHaveBeenCalled();
    },
  );
  it.each([null, {}, { sale_id: id }, { ...recibo, sale_id: randomUUID() }, { ...recibo, total_cents: 0 }])(
    "não anuncia venda nem audita quando a resposta não a confirma (%#)", async (data) => {
      h.rpc.mockResolvedValue(sucesso(data));
      expect((await fechar(corpo(pagamento), rota)).status).toBe(503);
      expect(h.audit).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["appointment_human_confirmation_required", "Confirme o atendimento na agenda com sua conta"],
    ["appointment_not_started", "O horário do atendimento ainda não chegou"],
  ])("orienta a conferir a agenda quando recebe %s", async (motivo, trecho) => {
    h.rpc.mockResolvedValue(falha(motivo));
    const resposta = await fechar(corpo(pagamento), rota);
    expect(resposta.status).toBe(422);
    const { error } = await resposta.json();
    expect(error.message).toContain(trecho);
    expect(await crmManageComanda.handler(opcoes, contexto())).toMatchObject({ error: error.message });
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.rpc).toHaveBeenCalledTimes(2);
    expect(consultas.every(c => c.acao === "ler")).toBe(true);
  });
  it("a venda já estornada não retorna como receita confirmada", async () => {
    h.rpc.mockResolvedValue(falha("comanda_estornada"));
    expect((await fechar(corpo(pagamento), rota)).status).toBe(409);
    expect(await crmManageComanda.handler(opcoes, contexto())).toMatchObject({
      error: expect.stringMatching(/estornada/),
    });
    expect(h.audit).not.toHaveBeenCalled();
  });
  it("confirma a venda do próprio operador e reconhece repetição", async () => {
    expect((await fechar(corpo(pagamento), rota)).status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("fn_finalizar_comanda", {
      p_org: h.org, p_sale: id, p_payment_method: forma, p_loyalty_points: 4,
    });
    h.rpc.mockResolvedValue(sucesso({ sale_id: id, ja_finalizada: true }));
    expect((await fechar(corpo(pagamento), rota)).status).toBe(200);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: h.org, actorUserId: h.usuario, action: "comanda.finalizada", resourceId: id,
    }));
  });
  it("mantém a falha desconhecida fora do corpo público", async () => {
    h.rpc.mockResolvedValue(falha("texto privado de infraestrutura"));
    const resposta = await fechar(corpo(pagamento), rota);
    expect(resposta.status).toBe(500);
    expect(await resposta.text()).not.toContain("texto privado");
    expect(h.audit).not.toHaveBeenCalled();
  });
  it("exige prova de estorno da mesma venda e preserva o sigilo do motivo", async () => {
    const pedido = () => estornar(corpo({ reason: "observação particular" }), rota);
    for (const valor of [null, { sale_id: id }, { sale_id: randomUUID(), estornada: true }]) {
      h.rpc.mockResolvedValue(sucesso(valor));
      expect((await pedido()).status).toBe(503);
    }
    h.rpc.mockResolvedValue(sucesso({ sale_id: id, estornada: true }));
    expect((await pedido()).status).toBe(200);
    h.rpc.mockResolvedValue(sucesso({ sale_id: id, ja_estornada: true }));
    expect((await pedido()).status).toBe(200);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("observação particular");
  });
  it("uma finalização entre leitura e edição impede o cancelamento e a auditoria", async () => {
    estado.fechamentoConcorrente = true;
    expect((await PATCH(corpo({ cancel: true }), rota)).status).toBe(409);
    expect(consultas[1]?.filtros).toMatchObject({ organization_id: h.org, id, status: "open" });
    expect(h.audit).not.toHaveBeenCalled();
  });
  it("filtra detalhe, edição e remoção pela organização ativa", async () => {
    expect((await GET(corpo(), rota)).status).toBe(200);
    expect((await PATCH(corpo({ notes: "texto particular" }), rota)).status).toBe(200);
    expect((await remover(corpo(), rota)).status).toBe(200);
    expect(consultas).toHaveLength(5);
    for (const c of consultas) expect(c.filtros).toMatchObject({ organization_id: h.org });
    expect(consultas.at(-1)?.filtros).toMatchObject({ id: itemId, sale_id: id });
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain("texto particular");
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: h.org, actorUserId: h.usuario, action: "comanda.item_removido", resourceId: id,
    }));
  });
  it("distingue ausência e falha de consulta", async () => {
    estado.erroNaLeitura = true;
    expect((await PATCH(corpo({ cancel: true }), rota)).status).toBe(500);
    expect((await incluir(corpo({ description: "Item", unit_price_cents: 1200 }), rota)).status).toBe(500);
    expect((await remover(corpo(), rota)).status).toBe(500);
    expect(h.audit).not.toHaveBeenCalled();
  });
  it("explica o conflito na inclusão e remoção sem registrar um efeito falso", async () => {
    estado.itemFechado = true;
    expect((await incluir(corpo({ description: "Item", unit_price_cents: 1200 }), rota)).status).toBe(409);
    expect((await remover(corpo(), rota)).status).toBe(409);
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("comandas na ferramenta do Maestro", () => {
  it.each(["user", "api_token"] as const)("usa só uma transação e preserva a autoria %s", async (tipo) => {
    const ator = { type: tipo, id: randomUUID() };
    const resposta = await crmManageComanda.handler(opcoes, contexto({ actor: ator }));
    expect(resposta).toMatchObject({ action: "finalized", sale_id: id, total_cents: 2250,
      financial_entry_id: recibo.entry_id, commissions_created: 1 });
    expect(h.rpc).toHaveBeenCalledExactlyOnceWith("fn_finalizar_comanda_servico", {
      p_org: h.org, p_sale: id, p_payment_method: forma,
      p_loyalty_points: 4, p_actor_user_id: tipo === "user" ? ator.id : null,
    });
    expect(consultas).toEqual([{
      tabela: "sales", acao: "ler", filtros: { id, organization_id: h.org },
    }]);
    expect(h.audit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      actorUserId: tipo === "user" ? ator.id : null, actorApiTokenId: tipo === "api_token" ? ator.id : undefined,
      organizationId: h.org, resourceId: id, action: "comanda.finalizada",
    }));
  });
  it("recusa ator de IA e papel abaixo de gestor, inclusive na chamada direta", async () => {
    for (const ctx of [contexto({ role: "agent" }),
      contexto({ actor: { type: "ai_agent", id: randomUUID(), role: "manager" } })]) {
      expect(await crmManageComanda.handler(opcoes, ctx)).toHaveProperty("error");
    }
    expect(h.rpc).not.toHaveBeenCalled();
    expect(consultas).toHaveLength(0);
  });
  it("abertura pelo Maestro exige moeda confirmada antes de pedir o número", async () => {
    h.moeda.mockResolvedValue(null);
    expect(await crmManageComanda.handler({ action: "open" }, contexto())).toHaveProperty("error");
    expect(h.rpc).not.toHaveBeenCalled();
    expect(consultas).toHaveLength(0);
  });
  it("recusa numeração ou recibo de abertura indisponível", async () => {
    estado.semNumero = true;
    expect(await crmManageComanda.handler({ action: "open" }, contexto())).toHaveProperty("error");
    expect(consultas).toHaveLength(0);
    estado.semNumero = false;
    estado.semVenda = true;
    expect(await crmManageComanda.handler({ action: "open" }, contexto())).toHaveProperty("error");
    expect(h.audit).not.toHaveBeenCalled();
  });
  it("uma segunda chamada não repete auditoria", async () => {
    h.rpc.mockResolvedValue(sucesso({ ...recibo, ja_finalizada: true }));
    expect(await crmManageComanda.handler(opcoes, contexto())).toMatchObject({ sale_id: id, ja_finalizada: true });
    expect(h.audit).not.toHaveBeenCalled();
  });
  it.each([sucesso(null), sucesso({ ...recibo, sale_id: randomUUID() }), falha("comanda_sem_valor"),
    falha("moeda_da_conta_divergente"), falha("infraestrutura privada")])(
    "não confirma nem tenta um lançamento paralelo (%#)", async (retorno) => {
      h.rpc.mockResolvedValue(retorno);
      const resposta = await crmManageComanda.handler(opcoes, contexto());
      expect(resposta).toHaveProperty("error");
      expect(JSON.stringify(resposta)).not.toContain("infraestrutura privada");
      expect(h.rpc).toHaveBeenCalledTimes(1);
      expect(h.audit).not.toHaveBeenCalled();
      expect(consultas.every(c => c.acao === "ler")).toBe(true);
    },
  );
});

describe("faturamento em lote", () => {
  it("conta cada atendimento uma vez e informa os que deixaram de ser elegíveis", async () => {
    const r = await lote([agenda, agenda, randomUUID()]);
    expect((await r.json()).data).toEqual({ faturados: 1, numeros: [8], pulados: { indisponivel: 1 } });
    expect(consultas[0]?.filtros).toMatchObject({ organization_id: h.org, id: [agenda, expect.any(String)] });
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: h.org, actorUserId: h.usuario, action: "comanda.faturada_em_lote",
    }));
  });
  it.each(["semNumero", "semVenda"] as const)("não anuncia venda com %s", async (propriedade) => {
    estado[propriedade] = true;
    expect((await (await lote()).json()).data).toEqual({ faturados: 0, numeros: [], pulados: { erro_ao_abrir: 1 } });
    expect(h.audit).not.toHaveBeenCalled();
  });
  it("a cobrança do lote depende de o atendimento continuar elegível no banco", async () => {
    h.rpc.mockImplementation(async (fn: string) => fn === "fn_proximo_numero_de_comanda"
      ? sucesso(8) : falha("agendamento_indisponivel"));
    expect((await (await lote()).json()).data.pulados).toEqual({ indisponivel: 1 });
    expect(h.rpc).toHaveBeenCalledWith("fn_finalizar_comanda_lote", {
      p_org: h.org, p_sale: id, p_payment_method: forma, p_appointment: agenda, p_preco_cents: 2250,
    });
    expect(consultas[0]?.filtros.starts_at).toBeDefined();
    expect(h.audit).not.toHaveBeenCalled();
  });
  it.each([["numero", "erro_ao_abrir"], ["open", "ja_aberta"], ["finalized", "ja_faturado"]])(
    "não trata toda disputa de número como faturamento (%s)", async (tipo, motivo) => {
      estado.colisao = tipo;
      const data = (await (await lote()).json()).data;
      expect(data.pulados).toEqual({ [motivo]: 1 });
      expect(data.faturados).toBe(0);
      expect(consultas.at(-1)?.filtros).toMatchObject({ organization_id: h.org, appointment_id: agenda });
      expect(h.audit).not.toHaveBeenCalled();
    },
  );
  it("se não conseguir confirmar vendas, não reapresenta atendimento como pendente", async () => {
    estado.erroNaLeitura = true;
    expect((await pendentes(corpo())).status).toBe(500);
    expect(consultas).toHaveLength(2);
    expect(consultas.every(c => c.filtros.organization_id === h.org)).toBe(true);
  });
  it("ignora preço zero antes de abrir", async () => {
    estado.preco = 0;
    expect((await (await lote()).json()).data.pulados).toEqual({ comanda_sem_valor: 1 });
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
  it.each([[null, "sem_confirmacao"], ["conta_inativa_ou_invalida", "conta_inativa_ou_invalida"],
    ["moeda_da_conta_divergente", "moeda_da_conta_divergente"]])(
    "separa uma falha de uma venda concluída (%#)", async (motivo, resultado) => {
      h.rpc.mockImplementation(async (fn: string) => fn === "fn_proximo_numero_de_comanda"
        ? sucesso(8) : motivo ? falha(motivo) : sucesso(null));
      expect((await (await lote()).json()).data).toEqual({ faturados: 0, numeros: [], pulados: { [String(resultado)]: 1 } });
      expect(h.audit).not.toHaveBeenCalled();
    },
  );
});
