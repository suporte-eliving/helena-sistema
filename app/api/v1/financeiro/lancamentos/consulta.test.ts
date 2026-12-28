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
