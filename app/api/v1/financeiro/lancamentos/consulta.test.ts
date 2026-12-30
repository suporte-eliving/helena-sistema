// @vitest-environment node
import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: mocks.from }) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({ ok: true, org: { orgId: "org-a" } }),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: async () => "BRL" }));
import { GET } from "./route";

it("inclui o 501º lançamento e identifica o vínculo no período sem misturar empresas", async () => {
  const dados = Array.from({ length: 501 }, (_, i) => ({
    id: String(i),
    status: "pending",
    origin: "manual",
    entry_date: "2026-12-27",
  }));
  const ordens: string[] = [];
  mocks.from.mockImplementation((table: string) => {
    const query = {
      select: () => query,
      eq: (key: string, value: string) => {
        expect([key, value]).toEqual(["organization_id", "org-a"]);
        return query;
      },
      order: (chave: string) => {
        ordens.push(chave);
        return query;
      },
      range: async (inicio: number, fim: number) => {
        expect(table).toBe("financial_entries");
        return { data: dados.slice(inicio, fim + 1), error: null, count: 501 };
      },
      in: async (chave: string, ids: string[]) => {
        expect(table).toBe("erp_tax_obligations");
        expect(chave).toBe("financial_entry_id");
        return { data: ids.includes("500") ? [{ financial_entry_id: "500" }] : [], error: null };
      },
    };
    return query;
  });
  const resposta = await GET(new NextRequest("http://localhost/api/v1/financeiro/lancamentos"));
  const { data } = await resposta.json();
  expect(resposta.status).toBe(200);
  expect(data).toHaveLength(501);
  expect(data[0].vinculado_obrigacao).toBe(false);
  expect(data[500].vinculado_obrigacao).toBe(true);
  expect(ordens).toEqual(["entry_date", "id", "entry_date", "id"]);
});

const inicio = "http://localhost/api/v1/financeiro/lancamentos?";
const intervalo = "de=2026-11-01&ate=2026-11-30";

it.each(["caixa", "competencia"])("reproduz o filtro da DRE por %s e moeda", async (regime) => {
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    range: vi.fn().mockResolvedValue({ data: [], count: 0, error: null }),
  };
  mocks.from.mockReturnValue(q);
  const res = await GET(new NextRequest(inicio + intervalo + "&sem_plano=1&moeda=EUR&regime=" + regime));
  expect(res.status).toBe(200);
  expect(q.eq).toHaveBeenCalledWith("organization_id", "org-a");
  expect(q.eq).toHaveBeenCalledWith("currency", "EUR");
  expect(q.is).toHaveBeenCalledWith("account_plan_id", null);
  expect(q.is).toHaveBeenCalledWith("sale_id", null);
  if (regime === "caixa") {
    expect(q.eq).toHaveBeenCalledWith("status", "paid");
    expect(q.or).toHaveBeenCalledWith(
      "and(paid_at.gte.2026-11-01,paid_at.lte.2026-11-30T23:59:59.999999)," +
      "and(paid_at.is.null,entry_date.gte.2026-11-01,entry_date.lte.2026-11-30)",
    );
    expect(q.in).not.toHaveBeenCalled();
  } else {
    expect(q.in).toHaveBeenCalledWith("status", ["paid", "pending"]);
    expect(q.or).toHaveBeenCalledWith(
      "and(competence_date.gte.2026-11-01,competence_date.lte.2026-11-30)," +
      "and(competence_date.is.null,entry_date.gte.2026-11-01,entry_date.lte.2026-11-30)",
    );
  }
});

it.each([
  "moeda=EUR&regime=caixa",
  "sem_plano=1&moeda=eur&regime=caixa",
  "sem_plano=1&moeda=EUR",
  "sem_plano=1&regime=competencia",
  "sem_plano=1&moeda=BRL&regime=inexistente",
  "sem_plano=1&moeda=EUR&regime=caixa&status=pending",
])("rejeita recorte incompleto ou incompatível antes de consultar (%s)", async (filtros) => {
  mocks.from.mockClear();
  const res = await GET(new NextRequest(inicio + intervalo + "&" + filtros));
  expect(res.status).toBe(422);
  expect(mocks.from).not.toHaveBeenCalled();
});
