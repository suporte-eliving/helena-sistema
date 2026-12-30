// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { loadOverviewData } from "@/app/app/marketing/_lib/queries";
import type { MarketingWorkspaceContext } from "@/app/app/marketing/_lib/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { MarketingOverviewView } from "./MarketingOverviewView";

const m = vi.hoisted(() => ({ atualizar: vi.fn(), espanhol: false }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: m.atualizar }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => m.espanhol ? traduzir(texto, "es") : texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => m.espanhol ? "es" : "pt-BR" }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/plataformas-de-anuncio/credenciais-de-leitura", () => ({ existeConexaoDeLeitura: () => false }));
vi.mock("@/lib/marketing/previa-da-midia", () => ({ urlPublicaDaMidia: () => null, caminhoDaMidia: () => null }));
vi.mock("@/app/app/marketing/_lib/context", () => ({
  loadTeamMembers: async () => [],
  loadConnectionsAndDestinations: async () => ({ authorizedDestinations: [] }),
}));

type Linha = Record<string, unknown>;
type Falha = "postagens" | "entregas" | "contagem" | "truncado";
const empresa = "11111111-1111-4111-8111-111111111111";
const marca = "22222222-2222-4222-8222-222222222222";
const org = { id: empresa, displayName: "Empresa de teste", timezone: "UTC" };
const ctx = {
  activeOrg: org, eligibleOrgs: [org], estudioEnabled: false,
  selectedBrandId: marca, brands: [{ id: marca, name: "Marca de teste" }],
  operationalHealth: { issues: [] },
} as unknown as MarketingWorkspaceContext;

// A primeira página está em ordem de atualização decrescente. A postagem 251 aguarda aprovação.
function consulta(quantidade: number, falha?: Falha) {
  const paginas: string[] = [];
  const ordem: string[] = [];
  const base = { organization_id: empresa, brand_id: marca, revision: 1, entry_kind: "post", status: "draft" };
  const posts = Array.from({ length: quantidade }, (_, i) => ({
    ...base, id: "p" + i, status: i === 250 ? "review" : "draft",
    updated_at: new Date(Date.UTC(2026, 11, 30) - i * 1000).toISOString(),
  }));
  const tabelas: Record<string, Linha[]> = {
    marketing_posts: [
      { ...base, id: "outra-empresa", organization_id: "outra" },
      { ...base, id: "outra-marca", brand_id: null },
      ...posts,
    ],
    marketing_deliveries: [],
  };
  function from(nome: string) {
    let rows = [...(tabelas[nome] ?? [])];
    let exata = false;
    return {
      select(_: string, op?: { count?: string }) { exata = op?.count === "exact"; return this; },
      order(k: string, op?: { ascending?: boolean }) {
        if (nome === "marketing_posts") ordem.push(k + ":" + String(op?.ascending));
        return this;
      },
      in(k: string, ids: string[]) { rows = rows.filter((r) => ids.includes(String(r[k]))); return this; },
      eq(k: string, value: unknown) { rows = rows.filter((r) => r[k] === value); return this; },
      range(de: number, ate: number) {
        const principal = nome === "marketing_posts";
        paginas.push(nome + "/" + de + "/" + ate);
        const count = !exata || (principal && falha === "contagem") ? null :
          !principal && falha === "entregas" ? 1 : rows.length;
        const data = principal && falha === "truncado" ? [] : rows.slice(de, ate + 1);
        const error = principal && falha === "postagens" ? { message: "indisponível" } : null;
        return Promise.resolve({ count, data, error });
      },
      then(resolve: (v: unknown) => void) { resolve({ data: rows, error: null }); },
    };
  }
  const db = { from } as unknown as Parameters<typeof loadOverviewData>[0];
  return { ler: () => loadOverviewData(db, ctx, [empresa]), paginas, ordem };
}

afterEach(() => {
  cleanup();
  m.espanhol = false;
  m.atualizar.mockClear();
});

describe("Resumo da operação de Marketing", () => {
  it.each(["postagens", "entregas", "contagem", "truncado"] as const)(
    "não transforma leitura incompleta em zero quando falha %s",
    async (falha) => {
      const resumo = await consulta(1, falha).ler();
      expect(resumo.unavailable).toBe(true);
      expect(resumo).not.toHaveProperty("kpis");
      render(<MarketingOverviewView ctx={ctx} overview={resumo} />);
      expect(screen.getByRole("alert").textContent).toContain("O resumo está indisponível.");
      expect(screen.queryByLabelText("Indicadores reais de publicação")).toBeNull();
      expect(screen.queryByText(/Fila editorial saudável|Nenhuma publicação agendada|Nenhuma conta social/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
      expect(m.atualizar).toHaveBeenCalledTimes(1);
    },
  );

  it("oferece nova leitura em espanhol sem anunciar ausência de publicações", async () => {
    m.espanhol = true;
    render(<MarketingOverviewView ctx={ctx} overview={await consulta(1, "entregas").ler()} />);
    expect(screen.queryByRole("alert")?.textContent ?? "").toContain("El resumen no está disponible.");
    fireEvent.click(screen.getByRole("button", { name: "Intentar de nuevo" }));
    expect(m.atualizar).toHaveBeenCalledTimes(1);
  });

  it("informa o recorte e não generaliza as listas vazias para as postagens antigas", async () => {
    const c = consulta(251);
    const resumo = await c.ler();
    render(<MarketingOverviewView ctx={ctx} overview={resumo} />);
    expect(screen.queryByRole("status")?.textContent ?? "").toContain("250 de 251");
    expect(screen.getByText("Resumo parcial")).toBeTruthy();
    expect(screen.getByText("Nenhuma aprovação pendente neste recorte.")).toBeTruthy();
    expect(screen.getByText("Nenhuma publicação agendada neste recorte.")).toBeTruthy();
    expect(screen.queryByText("Nenhuma peça aguardando aprovação no momento")).toBeNull();
    expect(within(screen.getByLabelText("Indicadores reais de publicação")).getByText("250")).toBeTruthy();
    expect(c.ordem).toEqual(["updated_at:false", "id:false"]);
    expect(c.paginas.filter((f) => f.startsWith("marketing_posts"))).toEqual(["marketing_posts/0/249"]);
    expect(c.paginas.filter((f) => f.startsWith("marketing_deliveries"))).toHaveLength(4);
  });

  it("delimita o recorte em espanhol", async () => {
    m.espanhol = true;
    render(<MarketingOverviewView ctx={ctx} overview={await consulta(251).ler()} />);
    expect(screen.queryByRole("status")?.textContent ?? "").toContain("Resumen parcial");
    expect(screen.getByText("No hay aprobaciones pendientes en esta selección.")).toBeTruthy();
    expect(screen.getByText("No hay publicaciones programadas en esta selección.")).toBeTruthy();
  });

  it("mantém os zeros quando o filtro realmente não tem publicações", async () => {
    const c = consulta(0);
    render(<MarketingOverviewView ctx={ctx} overview={await c.ler()} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(within(screen.getByLabelText("Indicadores reais de publicação")).getAllByText("0")).toHaveLength(5);
    expect(screen.getByText("Nenhuma peça aguardando aprovação no momento")).toBeTruthy();
    expect(c.paginas).toEqual(["marketing_posts/0/249"]);
  });

  it("não anuncia corte quando a página contém exatamente as 250 postagens", async () => {
    render(<MarketingOverviewView ctx={ctx} overview={await consulta(250).ler()} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(within(screen.getByLabelText("Indicadores reais de publicação")).getByText("250")).toBeTruthy();
  });
});
