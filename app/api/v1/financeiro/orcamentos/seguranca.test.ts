import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST, PUT } from "./route";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(), sessao: vi.fn(), papel: vi.fn(), suporte: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.papel }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.suporte }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.sessao }));

const org = "22222222-2222-4222-8222-222222222222";
const pessoa = "11111111-1111-4111-8111-111111111111";
const plano = "77777777-7777-4777-8777-777777777777";
const meta = { account_plan_id: plano, period_month: "2026-11", budget_cents: 9500 };
const pedido = { from_month: "2026-10", to_month: "2026-11" };
const periodos = { from_month: "2026-10-01", to_month: "2026-11-01" };
const anterior = "Nota sintética para preservar";

function requisicao(method: "POST" | "PUT", corpo: unknown, moeda?: string) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (moeda) headers.set("X-Orcamento-Moeda-Esperada", moeda);
  return new NextRequest("http://localhost/api/v1/financeiro/orcamentos", {
    method, headers, body: JSON.stringify(corpo),
  });
}

function origem(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: "id-" + i,
    account_plan_id: "plano-" + Math.floor(i / 2),
    currency: i % 2 === 0 ? "BRL" : "EUR",
    budget_cents: i + 100,
    notes: anterior,
  }));
}

type Linha = ReturnType<typeof origem>[number];
type Destino = Omit<Linha, "id"> & {
  organization_id: string;
  period_month: string;
  owner_user_id: string;
};

function preparar(dados: Linha[] | null = [], total: number | null = dados?.length ?? null) {
  const leitura = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue({ data: dados, error: null, count: total }),
    upsert: vi.fn(),
  };
  const empresa = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: { currency: "BRL" }, error: null }),
  };
  mocks.sessao.mockResolvedValue({
    from: (tabela: string) => {
      if (tabela === "organizations") return empresa;
      if (tabela === "financial_budgets") return leitura;
      throw new Error("Consulta inesperada");
    },
  });
  return leitura;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.papel.mockResolvedValue({ ok: true, user: { id: pessoa }, org: { orgId: org } });
  mocks.suporte.mockResolvedValue(null);
});

describe("Definição de meta mensal", () => {
  it("preserva a nota anterior omitindo a coluna no upsert do valor", async () => {
    const db = preparar();
    const anteriorNoBanco = { id: "meta-anterior", notes: anterior };
    let atualizada = anteriorNoBanco;
    db.upsert.mockImplementation((dados: typeof meta) => {
      atualizada = { ...anteriorNoBanco, ...dados };
      const { notes, ...recibo } = atualizada;
      expect(notes).toBe(anterior);
      return { select: () => ({ single: async () => ({ data: recibo, error: null }) }) };
    });
    const res = await POST(requisicao("POST", meta, "BRL"));
    expect(res.status).toBe(200);
    expect(db.upsert.mock.calls[0]?.[0]).not.toHaveProperty("notes");
    expect(atualizada.notes).toBe(anterior);
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(anterior);
    expect(await res.json()).toMatchObject({
      data: { currency: "BRL", account_plan_id: plano, budget_cents: 9500, period_month: periodos.to_month },
    });
  });

  it.each([null, 4, "x".repeat(301)])("recusa uma nota inválida sem apagar a anterior (%#)", async (notes) => {
    const db = preparar();
    const res = await POST(requisicao("POST", { ...meta, notes }));
    expect(res.status).toBe(422);
    expect(db.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("recusa a edição se a moeda vista não for mais a moeda da empresa", async () => {
    const db = preparar();
    const res = await POST(requisicao("POST", meta, "EUR"));
    expect(res.status).toBe(409);
    expect(db.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("recusa data que não seja uma competência mensal", async () => {
    const db = preparar();
    const res = await POST(requisicao("POST", { ...meta, period_month: "2026-11-12" }));
    expect(res.status).toBe(422);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it.each([
    { id: "" }, { currency: "EUR" }, { account_plan_id: "outro" },
    { period_month: "2026-09-01" }, { budget_cents: 0 },
  ])("não audita sucesso se o recibo divergir em %j", async (mudar) => {
    const db = preparar();
    db.upsert.mockImplementation((dados: typeof meta) => ({
      select: () => ({ single: async () => ({ data: { id: "meta", ...dados, ...mudar }, error: null }) }),
    }));
    const res = await POST(requisicao("POST", meta));
    expect(res.status).toBe(500);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe("Cópia mensal integral", () => {
  it("confere 501 metas, preserva a existente e não duplica na segunda chamada", async () => {
    const db = preparar(origem(501));
    const destino = new Map<string, number>([["plano-0:BRL", 67890]]);
    db.upsert.mockImplementation((linhas: Destino[]) => ({
      select: async () => {
        const inseridas = [];
        for (const item of linhas) {
          const chave = item.account_plan_id + ":" + item.currency;
          if (destino.has(chave)) continue;
          destino.set(chave, item.budget_cents);
          inseridas.push({ ...item, id: "nova-" + chave });
        }
        return { data: inseridas, count: inseridas.length, error: null };
      },
    }));
    const primeira = await PUT(requisicao("PUT", pedido));
    expect(primeira.status).toBe(200);
    expect(await primeira.json()).toMatchObject({ data: { ...periodos, copiados: 500, total_origem: 501 } });
    expect(db.select).toHaveBeenCalledWith(expect.any(String), { count: "exact" });
    expect(db.eq).toHaveBeenCalledWith("organization_id", org);
    expect(db.eq).toHaveBeenCalledWith("period_month", periodos.from_month);
    expect(db.order).toHaveBeenCalledWith("id");
    expect(db.limit).toHaveBeenCalledWith(1000);
    expect(db.upsert).toHaveBeenCalledTimes(1);
    expect(db.upsert.mock.calls[0]?.[1]).toMatchObject({
      ignoreDuplicates: true, count: "exact", onConflict: "organization_id,account_plan_id,period_month,currency",
    });
    expect(db.upsert.mock.calls[0]?.[0]).toHaveLength(501);
    expect(db.upsert.mock.calls[0]?.[0][1]).toMatchObject({
      organization_id: org, owner_user_id: pessoa, account_plan_id: "plano-0", currency: "EUR",
      notes: anterior, budget_cents: 101, period_month: periodos.to_month,
    });
    expect(destino.get("plano-0:BRL")).toBe(67890);
    expect(destino.get("plano-0:EUR")).toBe(101);
    expect(destino.size).toBe(501);
    const segunda = await PUT(requisicao("PUT", pedido));
    expect(segunda.status).toBe(200);
    expect(await segunda.json()).toMatchObject({ data: { ...periodos, copiados: 0, total_origem: 501 } });
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(anterior);
  });

  it("permite exatamente 1.000 metas quando a leitura vem completa", async () => {
    const db = preparar(origem(1000));
    db.upsert.mockImplementation((linhas: Destino[]) => ({
      select: async () => ({
        data: linhas.map((linha, indice) => ({ ...linha, id: "nova-" + indice })),
        count: linhas.length,
        error: null,
      }),
    }));
    const res = await PUT(requisicao("PUT", pedido));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { ...periodos, copiados: 1000, total_origem: 1000 } });
    expect(db.upsert).toHaveBeenCalledTimes(1);
  });

  it("diferencia a origem vazia de uma leitura sem confirmação", async () => {
    const db = preparar([], 0);
    const res = await PUT(requisicao("PUT", pedido));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { ...periodos, copiados: 0, total_origem: 0 } });
    expect(db.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each([
    { recebidas: 1000, total: 1001, status: 422 },
    { recebidas: 500, total: 501, status: 500 },
    { recebidas: 1, total: null, status: 500 },
    { recebidas: null, total: 0, status: 500 },
  ])("recusa a leitura parcial antes da escrita em %j", async ({ recebidas, total, status }) => {
    const db = preparar(recebidas === null ? null : origem(recebidas), total);
    const res = await PUT(requisicao("PUT", pedido));
    expect(res.status).toBe(status);
    expect(db.upsert).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("recusa origem repetida mesmo com contagem exata", async () => {
    const primeira = origem(1)[0]!;
    const db = preparar([primeira, { ...primeira, id: "outra" }]);
    const res = await PUT(requisicao("PUT", pedido));
    expect(res.status).toBe(500);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it.each([
    { from_month: "", to_month: "2026-12" },
    { from_month: "2026-11", to_month: "2026-11-01" },
  ])("rejeita competências inválidas ou equivalentes em %j", async (mensal) => {
    const db = preparar(origem(1));
    const res = await PUT(requisicao("PUT", mensal));
    expect(res.status).toBe(422);
    expect(db.select).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it.each([
    { count: 1, data: null }, { count: 1, data: [] }, { count: null, data: [] },
    { count: 1, data: [{ currency: "EUR" }] }, { count: 1, data: [{ budget_cents: 3 }] },
    { count: 1, data: [{ organization_id: "outra" }] }, { count: 1, data: [{ period_month: "2026-01-01" }] },
    { count: 2, data: [{}, { id: "outro" }] },
  ])("não audita sucesso com retorno incompleto ou divergente em %j", async ({ count, data }) => {
    const db = preparar(origem(2));
    db.upsert.mockImplementation((linhas: Destino[]) => ({
      select: async () => ({
        error: null, count,
        data: data?.map((alteracao) => ({ id: "nova", ...linhas[0], ...alteracao })) ?? null,
      }),
    }));
    const res = await PUT(requisicao("PUT", pedido));
    expect(res.status).toBe(500);
    expect(db.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
