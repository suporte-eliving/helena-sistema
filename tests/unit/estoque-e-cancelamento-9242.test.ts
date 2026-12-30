/**
 * Os dublês conferem o corpo e os filtros construídos pelas rotas.
 * A disputa entre duas transações reais fica para a bancada PostgreSQL.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PATCH as comanda } from "@/app/api/v1/financeiro/comandas/[id]/route";
import { PATCH as produto } from "@/app/api/v1/products/[id]/route";
import { corpoDaEdicao, rascunhoDaEdicao } from "@/lib/catalogo/edicao-do-produto";
import { produtoCreateSchema, produtoPatchSchema, type Produto } from "@/lib/schemas/produtos";

const d = vi.hoisted(() => ({
  servidor: vi.fn(), auditoria: vi.fn(), apagar: vi.fn(), guardar: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: d.servidor }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/audit", () => ({ audit: d.auditoria }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("@/lib/catalogo/fotos-no-bucket", () => ({ apagarDoBucket: d.apagar }));
vi.mock("@/lib/catalogo/fotos-por-url", () => ({ guardarFotosPorUrl: d.guardar }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (s: string) => s }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, user: { id: autor, idioma: "pt-BR" }, org: { orgId: empresa } }),
}));

const empresa = "92420000-0000-4000-8000-000000000001";
const autor = "92420000-0000-4000-8000-000000000002";
const id = "92420000-0000-4000-8000-000000000003";
const versao = "2026-12-28T10:00:00.123456+00:00";
const base: Produto = {
  id, codigo: "P1", nome: "Produto fictício", descricao: null, marca: null, categoria: null,
  preco_cents: 3745, moeda: "BRL", custo_cents: null, controla_estoque: true, quantidade: 5,
  ativo: false, origem: "manual", imagem_url: null, fotos: [], updated_at: versao,
};
const esperado = { quantidade: 5, controla_estoque: true, updated_at: versao };
const enviar = (rota: typeof produto, corpo: unknown) =>
  rota(new NextRequest("https://bancada.invalid/", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  }), { params: Promise.resolve({ id }) });

type Linha = Record<string, unknown>;
function montar(
  tabela: "sales" | "catalog_products",
  inicial: Linha,
  antes?: (linha: Linha) => void,
  recibo?: Linha,
) {
  const linha: Linha = { id, organization_id: empresa, ...inicial };
  const consultas: Array<{ filtro: Linha; gravar?: Linha }> = [];
  const from = (nome: string) => {
    expect(nome).toBe(tabela);
    const op: { filtro: Linha; gravar?: Linha } = { filtro: {} };
    consultas.push(op);
    return {
      select() { return this; },
      update(campos: Linha) { op.gravar = campos; return this; },
      eq(campo: string, valor: unknown) { op.filtro[campo] = valor; return this; },
      async maybeSingle() {
        if (op.gravar) antes?.(linha);
        const casa = Object.entries(op.filtro).every(([k, v]) => linha[k] === v);
        if (!casa) return { data: null, error: null };
        if (op.gravar) Object.assign(linha, op.gravar);
        return { data: { ...linha, ...(op.gravar ? recibo : {}) }, error: null };
      },
    };
  };
  d.servidor.mockResolvedValue({ from });
  return { linha, consultas };
}

beforeEach(() => {
  vi.clearAllMocks();
  d.servidor.mockReset();
  d.guardar.mockResolvedValue({ ok: true, caminhos: ["nova"] });
});

describe("9242 · edição parcial do produto", () => {
  it("separa os padrões da criação dos campos opcionais da edição", () => {
    expect(produtoCreateSchema.parse({ codigo: "P1", nome: base.nome, preco_cents: 1 })).toMatchObject({
      ativo: true, controla_estoque: true, quantidade: 0,
    });
    expect(produtoPatchSchema.parse({})).toStrictEqual({});
  });

  it.each([{ preco_cents: 100 }, { ativo: false }, { quantidade: 0 }, { controla_estoque: false }])(
    "preserva o PATCH legado sem acrescentar campos em %j",
    async (patch) => {
      const { consultas } = montar("catalog_products", { ...base });
      expect((await enviar(produto, patch)).status).toBe(200);
      expect(consultas).toStrictEqual([{ filtro: { organization_id: empresa, id }, gravar: patch }]);
    },
  );

  it.each(["", " ", "1,5", "3.7", "-1", "1e2", "abc", "2147483648"])(
    "o formulário recusa a quantidade %j sem enviar parte da edição",
    (quantidade) => {
      const r = corpoDaEdicao({ ...rascunhoDaEdicao(base), nome: "Novo nome", quantidade }, base, (s) => s);
      expect(r.corpo).toStrictEqual({});
      expect(r.erro).toBeTruthy();
    },
  );

  it.each([
    {}, { somente: true }, { quantidade: 1.5 }, { quantidade: 2147483648 },
    { estoque_esperado: esperado, preco_cents: 500 },
    { quantidade: 7, estoque_esperado: { quantidade: 5 } },
    { quantidade: 7, estoque_esperado: { ...esperado, updated_at: "invalido" } },
    { quantidade: 7, estoque_esperado: { ...esperado, organization_id: "outra" } },
  ])("recusa PATCH inválido antes de gravar ou baixar arquivos %j", async (patch) => {
    expect((await enviar(produto, patch)).status).toBe(422);
    expect(d.servidor).not.toHaveBeenCalled();
    expect(d.guardar).not.toHaveBeenCalled();
    expect(d.auditoria).not.toHaveBeenCalled();
  });

  it("o editor envia a versão em mudança de controle e preserva zero e falso", async () => {
    const rascunho = { ...rascunhoDaEdicao(base), controla_estoque: false };
    expect(corpoDaEdicao(rascunho, base, (s) => s).corpo).toStrictEqual({
      controla_estoque: false, estoque_esperado: esperado,
    });
    const { corpo } = corpoDaEdicao({ ...rascunho, quantidade: "0" }, base, (s) => s);
    const { linha, consultas } = montar("catalog_products", { ...base });
    expect((await enviar(produto, corpo)).status).toBe(200);
    expect(consultas).toStrictEqual([{
      filtro: { organization_id: empresa, id, ...esperado },
      gravar: { quantidade: 0, controla_estoque: false },
    }]);
    expect(linha).toMatchObject({ quantidade: 0, controla_estoque: false, ativo: false });
    expect(d.auditoria).toHaveBeenCalledOnce();
  });

  it.each([
    { quantidade: 3 }, { controla_estoque: false }, { updated_at: "2026-12-28T10:00:00.123457+00:00" },
  ])("recusa o ajuste antigo após mudança de %j e não repete a escrita", async (mudanca) => {
    const { corpo } = corpoDaEdicao({ ...rascunhoDaEdicao(base), quantidade: "7" }, base, (s) => s);
    const { linha, consultas } = montar("catalog_products", { ...base, fotos: ["antiga"] },
      (atual) => Object.assign(atual, mudanca));
    const res = await enviar(produto, { ...corpo, fotos: ["https://imagens.invalid/nova.jpg"], nome: "Novo" });
    expect(res.status).toBe(409);
    expect(consultas.filter((q) => q.gravar)).toHaveLength(1);
    expect(consultas.every((q) => q.filtro.organization_id === empresa && q.filtro.id === id)).toBe(true);
    expect(linha).toMatchObject({ ...base, fotos: ["antiga"], ...mudanca });
    expect(d.apagar.mock.calls).toStrictEqual([[empresa, id, ["nova"], expect.any(String)]]);
    expect(d.auditoria).not.toHaveBeenCalled();
  });

  it("sinaliza divergência depois da escrita sem apagar a gravação ou repetir o ajuste", async () => {
    const { linha, consultas } = montar("catalog_products", { ...base }, undefined, { quantidade: 4 });
    const res = await enviar(produto, { quantidade: 7, estoque_esperado: esperado });
    expect(res.status).toBe(500);
    expect((await res.json()).error.message).toContain("foi alterado");
    expect(linha.quantidade).toBe(7);
    expect(consultas.filter((q) => q.gravar)).toHaveLength(1);
    expect(d.auditoria).toHaveBeenCalledOnce();
  });

  it("mantém invisível o produto fora da empresa inclusive na leitura do conflito", async () => {
    const { linha } = montar("catalog_products", { ...base, organization_id: "outra" });
    expect((await enviar(produto, { quantidade: 7, estoque_esperado: esperado })).status).toBe(404);
    expect(linha.quantidade).toBe(5);
    expect(d.auditoria).not.toHaveBeenCalled();
  });
});

describe("9242 · cancelamento de comanda aberta", () => {
  it.each([
    "", '{"cancel":true', null, {}, { cancelled: true }, { cancel: false }, { cancel: "true" },
    { cancelled: true, notes: "Teste" }, { cancel: true, quantity: 1 }, { cancel: true, return_stock: true },
  ])("recusa o pedido inválido ou ambíguo %j sem escrita nem auditoria", async (pedido) => {
    expect((await enviar(comanda, pedido)).status).toBe(422);
    expect(d.servidor).not.toHaveBeenCalled();
    expect(d.auditoria).not.toHaveBeenCalled();
  });

  it.each([{ discount_cents: 0 }, { notes: null }])("permite limpar o campo %j", async (pedido) => {
    const { linha } = montar("sales", { status: "open", number: 1 });
    expect((await enviar(comanda, pedido)).status).toBe(200);
    expect(linha).toMatchObject({ ...pedido, status: "open" });
    expect(d.auditoria).toHaveBeenCalledWith(expect.objectContaining({ action: "comanda.alterada" }));
  });

  it("grava apenas o cancelamento, audita uma vez e recusa a repetição", async () => {
    const { consultas } = montar("sales", { status: "open", number: 1 });
    const res = await enviar(comanda, { cancel: true });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toStrictEqual({ id, status: "cancelled" });
    expect((await enviar(comanda, { cancel: true })).status).toBe(409);
    expect(consultas.filter((q) => q.gravar)).toStrictEqual([{
      filtro: { organization_id: empresa, id, status: "open" },
      gravar: { status: "cancelled", cancelled_at: expect.any(String), updated_at: expect.any(String) },
    }]);
    expect(d.auditoria).toHaveBeenCalledOnce();
    expect(d.auditoria).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: empresa, actorUserId: autor, resourceId: id, action: "comanda.cancelada",
    }));
  });

  it("não confirma o cancelamento quando o caixa finalizou entre leitura e gravação", async () => {
    const { linha } = montar("sales", { status: "open", number: 1 }, (atual) => {
      atual.status = "finalized";
    });
    expect((await enviar(comanda, { cancel: true })).status).toBe(409);
    expect(linha.status).toBe("finalized");
    expect(linha.cancelled_at).toBeUndefined();
    expect(d.auditoria).not.toHaveBeenCalled();
  });

  it("mantém a comanda de outra empresa invisível", async () => {
    const { consultas } = montar("sales", { status: "open", organization_id: "outra", number: 1 });
    expect((await enviar(comanda, { cancel: true })).status).toBe(404);
    expect(consultas.some((q) => q.gravar)).toBe(false);
    expect(d.auditoria).not.toHaveBeenCalled();
  });
});
