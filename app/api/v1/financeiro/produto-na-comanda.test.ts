// @vitest-environment node
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as abrir } from "@/app/api/v1/financeiro/comandas/route";
import { PATCH as alterar } from "@/app/api/v1/financeiro/comandas/[id]/route";
import { DELETE as remover } from "@/app/api/v1/financeiro/comandas/[id]/itens/[itemId]/route";
import { POST as estornar } from "@/app/api/v1/financeiro/comandas/[id]/estornar/route";
import { POST as finalizar } from "@/app/api/v1/financeiro/comandas/[id]/finalizar/route";
import { POST as incluir } from "@/app/api/v1/financeiro/comandas/[id]/itens/route";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";

const h = vi.hoisted(() => ({
  rpc: vi.fn(), audit: vi.fn(), inserir: vi.fn(), reservar: vi.fn(), confirmar: vi.fn(),
  from: vi.fn(), role: vi.fn(), preparar: vi.fn(),
}));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaConfirmadaDaOrganizacao: async () => "BRL" }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: h.from, rpc: h.rpc }) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: h.role }));
vi.mock("@/lib/api/intencao-de-escrita", () => ({ prepararIntencao: h.preparar }));
vi.mock("@/lib/financeiro/comissao-do-item", () => ({ percentualDoItem: async () => 10 }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (s: string) => s }));

const id = randomUUID(), org = randomUUID(), item = randomUUID(), gestor = randomUUID();
const codigo = randomUUID(), forma = randomUUID();
const ctx = { params: Promise.resolve({ id }) };
const sessao = { ok: true, org: { orgId: org }, user: { id: gestor } };
const produto = {
  id: codigo, codigo: "QA", nome: "Produto fictício", origem: "manual", ativo: true, moeda: "BRL",
  preco_cents: 900, controla_estoque: true, quantidade: 2,
};
const pedido = {
  product_id: codigo, product_controls_stock: true, description: produto.nome, quantity: 2, unit_price_cents: 900,
};
const pagar = { payment_method_id: forma };
const devolver = { reason: "Teste de devolução", return_stock: true };
const req = (data: unknown, aba: string | null = org) => new Request("https://teste.invalid/", {
  method: "POST", headers: aba ? { [HEADER_ORG_DA_ABA]: aba } : {}, body: JSON.stringify(data),
}) as NextRequest;
const sucesso = (data: unknown) => ({ data, error: null });
type Linha = Record<string, unknown>;
const consultas: { tabela: string; filtros: Linha }[] = [];
let lido: { data: unknown; error: unknown };

beforeEach(() => {
  vi.resetAllMocks();
  consultas.length = 0;
  h.role.mockResolvedValue(sessao);
  h.preparar.mockResolvedValue({ reservar: h.reservar, confirmar: h.confirmar });
  lido = sucesso(produto);
  h.from.mockImplementation((tabela: string) => {
    const filtros: Linha = {};
    consultas.push({ tabela, filtros });
    let dados: Linha = {};
    return {
      select() { return this; },
      eq(k: string, valor: unknown) { filtros[k] = valor; return this; },
      update() { return this; },
      delete() { return this; },
      insert(corpo: Linha) { h.inserir(corpo); dados = corpo; return this; },
      maybeSingle: async () => tabela === "sales"
        ? sucesso({ id, status: "open", currency: "BRL", number: 5 })
        : tabela === "sale_items" ? sucesso({ id: item }) : lido,
      single: async () => tabela === "sales" ? sucesso({ id, status: "open", ...dados }) : sucesso({ id: item, ...dados }),
    };
  });
});

describe("Produto selecionado na comanda", () => {
  it("usa a empresa da sessão, calcula o total e confirma uma única linha de venda sem baixar no catálogo", async () => {
    const resposta = await incluir(req({ ...pedido, organization_id: randomUUID(), total_cents: 2 }), ctx);
    expect(resposta.status).toBe(200);
    expect(h.role).toHaveBeenCalledWith("manager", expect.objectContaining({
      allowPlatformAdmin: false, resource: "catalog_products",
    }));
    expect(consultas).toEqual([
      { tabela: "sales", filtros: { id, organization_id: org } },
      { tabela: "catalog_products", filtros: { id: codigo, organization_id: org } },
      { tabela: "sale_items", filtros: {} },
    ]);
    expect(h.reservar).toHaveBeenCalledOnce();
    expect(h.inserir).toHaveBeenCalledWith(expect.objectContaining({
      ...pedido, sale_id: id, organization_id: org, total_cents: 1800, commission_percent: 10,
    }));
    expect(h.confirmar).toHaveBeenCalledWith(item);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ product_id: codigo, quantity: 2, total_cents: 1800 }),
    }));
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(produto.nome);
  });

  it("não reserva outra intenção ao reconhecer o recibo de uma venda da última unidade", async () => {
    h.preparar.mockResolvedValue({ resposta: Response.json({ data: { id: item, ...pedido } }) });
    lido = sucesso({ ...produto, quantidade: 0 });
    expect((await incluir(req(pedido), ctx)).status).toBe(200);
    expect(h.from).toHaveBeenCalledTimes(1);
    expect(h.reservar).not.toHaveBeenCalled();
    expect(h.inserir).not.toHaveBeenCalled();
  });

  it.each([null, randomUUID()])("recusa cabeçalho ausente ou divergente antes de gravar (%s)", async aba => {
    expect((await incluir(req(pedido, aba), ctx)).status).toBe(409);
    expect((await estornar(req(devolver, aba), ctx)).status).toBe(409);
    expect(h.from).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
    expect(h.reservar).not.toHaveBeenCalled();
  });

  it("a permissão de lançar serviço não libera produto ou acesso de suporte", async () => {
    h.role.mockResolvedValueOnce(sessao).mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await incluir(req(pedido), ctx)).status).toBe(403);
    h.role.mockResolvedValue({ ...sessao, user: { id: gestor, support: { scope: "full" } } });
    expect((await incluir(req(pedido), ctx)).status).toBe(403);
    expect((await estornar(req(devolver), ctx)).status).toBe(403);
    expect(h.from).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it.each([{ event_type_id: randomUUID() }, { attendant_user_id: gestor }, { product_controls_stock: undefined },
    { quantity: 1.5 }, { quantity: 0 }, { quantity: 1000 }, { discount_cents: 1 }, { unit_price_cents: 0 }])(
    "recusa mistura de serviço ou alteração de dados %j", async mudanca => {
      expect((await incluir(req({ ...pedido, ...mudanca }), ctx)).status).toBe(422);
      expect(h.from).not.toHaveBeenCalled();
    },
  );

  it.each([
    [null, 422], [{ ativo: false }, 422], [{ origem: "erp" }, 422], [{ moeda: "USD" }, 422],
    [{ quantidade: 1 }, 409], [{ preco_cents: 901 }, 409], [{ nome: "Novo" }, 409], [{ controla_estoque: false }, 409],
  ] as const)("consulta o produto atual e recusa %j sem reservar", async (mudanca, status) => {
    lido = sucesso(mudanca ? { ...produto, ...mudanca } : null);
    expect((await incluir(req(pedido), ctx)).status).toBe(status);
    expect(h.reservar).not.toHaveBeenCalled();
    expect(h.inserir).not.toHaveBeenCalled();
  });

  it("distingue catálogo indisponível de produto inexistente", async () => {
    lido = { data: null, error: { code: "erro" } };
    expect((await incluir(req(pedido), ctx)).status).toBe(500);
    expect(h.reservar).not.toHaveBeenCalled();
  });
});

describe("Confirmações da baixa e da devolução", () => {
  it("o fechamento só audita a baixa confirmada pela função de finalizar", async () => {
    h.rpc.mockResolvedValue(sucesso({ sale_id: id, total_cents: 1800, number: 5, entry_id: randomUUID(), stock_debited: 2 }));
    const resposta = await finalizar(req(pagar), ctx);
    expect(h.rpc).toHaveBeenCalledWith("fn_finalizar_comanda", expect.objectContaining({ p_sale: id, p_org: org }));
    expect(resposta.status).toBe(200);
    expect((await resposta.json()).data.stock_debited).toBe(2);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "comanda.finalizada", metadata: expect.objectContaining({ stock_debited: 2 }),
    }));
  });

  it("conflito de estoque não vira erro de infraestrutura nem nova tentativa", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: "produto_sem_estoque" } });
    expect((await finalizar(req(pagar), ctx)).status).toBe(409);
    expect(h.rpc).toHaveBeenCalledOnce();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("não confirma um fechamento sem lançamento", async () => {
    h.rpc.mockResolvedValue(sucesso({ sale_id: id, total_cents: 1800, number: 5, stock_debited: 2 }));
    expect((await finalizar(req(pagar), ctx)).status).toBe(503);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("estorno financeiro mantém a função original sem solicitar a reposição", async () => {
    h.rpc.mockResolvedValue(sucesso({ sale_id: id, estornada: true }));
    expect((await estornar(req({ reason: devolver.reason }, null), ctx)).status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("fn_estornar_comanda", { p_org: org, p_sale: id, p_motivo: devolver.reason });
    expect(h.rpc).toHaveBeenCalledOnce();
  });

  it("reposição explícita usa a função específica e a repetição não duplica o registro de auditoria", async () => {
    h.rpc.mockResolvedValueOnce(sucesso({ sale_id: id, estornada: true, stock_returned: true, stock_units_returned: 2 }))
      .mockResolvedValueOnce(sucesso({ sale_id: id, ja_estornada: true, stock_returned: true }));
    expect((await estornar(req(devolver), ctx)).status).toBe(200);
    expect((await estornar(req(devolver), ctx)).status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("fn_estornar_comanda_com_reposicao", {
      p_org: org, p_sale: id, p_motivo: devolver.reason,
    });
    expect(h.audit).toHaveBeenCalledOnce();
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ stock_units_returned: 2 }),
    }));
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(devolver.reason);
  });

  it.each([{ estornada: true }, { estornada: true, stock_returned: true },
    { stock_returned: true, stock_units_returned: 2 }, { estornada: true, stock_returned: true, stock_units_returned: 0 }])(
    "não confirma recibo incompleto de reposição %j", async recibo => {
      h.rpc.mockResolvedValue(sucesso({ sale_id: id, ...recibo }));
      expect((await estornar(req(devolver), ctx)).status).toBe(503);
      expect(h.audit).not.toHaveBeenCalled();
    },
  );
});

describe("Atribuição da auditoria por empresa", () => {
  it("recusa empresa e autor fornecidos na alteração de notas antes de gravar", async () => {
    const falso = { organization_id: randomUUID(), actor_user_id: randomUUID() };
    expect((await alterar(req({ ...falso, notes: "Nota de teste" }), ctx)).status).toBe(422);
    expect(h.from).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("identifica o gestor e a empresa da sessão nas seis escritas sem transportar texto livre", async () => {
    const falso = { organization_id: randomUUID(), actor_user_id: randomUUID() };
    const notes = "Anotação fictícia do cliente";
    h.rpc.mockResolvedValueOnce(sucesso(5));
    expect((await abrir(req({ ...falso, notes }))).status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("fn_proximo_numero_de_comanda", { p_org: org });
    expect((await alterar(req({ notes }), ctx)).status).toBe(200);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "comanda.alterada",
      metadata: expect.objectContaining({ alterou_notes: true }),
    }));
    expect((await incluir(req({ ...falso, ...pedido }), ctx)).status).toBe(200);
    expect((await remover(req(falso), { params: Promise.resolve({ id, itemId: item }) })).status).toBe(200);
    // Repor a linha removida para fechar uma venda com produto.
    expect((await incluir(req({ ...pedido }), ctx)).status).toBe(200);
    h.rpc.mockResolvedValueOnce(sucesso({ sale_id: id, total_cents: 1800, number: 5, entry_id: randomUUID(), stock_debited: 2 }));
    expect((await finalizar(req({ ...falso, ...pagar }), ctx)).status).toBe(200);
    h.rpc.mockResolvedValueOnce(sucesso({ sale_id: id, estornada: true, stock_returned: true, stock_units_returned: 2 }));
    expect((await estornar(req({ ...falso, ...devolver }), ctx)).status).toBe(200);
    const eventos = h.audit.mock.calls.map(([evento]) => evento);
    expect(eventos).toEqual(["aberta", "alterada", "item_incluido", "item_removido", "item_incluido", "finalizada", "estornada"]
      .map(acao => expect.objectContaining({
        action: "comanda." + acao, organizationId: org, actorUserId: gestor, resourceType: "sale", resourceId: id,
      })));
    for (const dado of [notes, produto.nome, devolver.reason, falso.organization_id, falso.actor_user_id]) {
      expect(JSON.stringify(eventos)).not.toContain(dado);
    }
  });
});
