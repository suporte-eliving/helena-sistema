import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";

const estado = vi.hoisted(() => ({
  usuario: true,
  ativa: "org-b" as string | null,
  aba: "org-b" as string | null,
  papel: "manager" as string | null,
  suspensa: false,
  recurso: "org-a",
  consultas: [] as { tabela: string; filtros: Record<string, string> }[],
  admin: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(estado.aba ? { [HEADER_ORG_DA_ABA]: estado.aba } : {}),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: async () => estado.usuario ? {
    id: "gestor",
    idioma: "pt-BR",
    is_platform_admin: false,
    organizations: ["org-a", "org-b"].map((organization_id) => ({ organization_id, role: "manager" })),
  } : null,
  orgAtivaSemPortao: async () => estado.ativa ? {
    orgId: estado.ativa, role: "manager", org_status: estado.suspensa ? "suspended" : "active",
  } : null,
  mfaEmDivida: async () => false,
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: estado.admin }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: estado.rpc,
    auth: { getUser: async () => ({ data: { user: estado.usuario ? { id: "gestor" } : null }, error: null }) },
    from(tabela: string) {
      const filtros: Record<string, string> = {};
      estado.consultas.push({ tabela, filtros });
      const consulta = {
        select: () => consulta,
        eq: (campo: string, valor: string) => { filtros[campo] = valor; return consulta; },
        neq: () => consulta,
        is: () => consulta,
        not: () => consulta,
        in: () => consulta,
        order: () => consulta,
        limit: () => consulta,
        or: () => consulta,
        async maybeSingle() {
          // O gestor tem vínculo nas duas. Se o filtro da empresa faltar, o banco devolve o registro.
          const visivel = !filtros.organization_id || filtros.organization_id === estado.recurso;
          return { data: visivel ? { id: "registro", contact_id: "contato", organization_id: estado.recurso } : null, error: null };
        },
        then(resolve: (r: { data: never[]; error: null }) => void) {
          resolve({ data: [], error: null });
        },
      };
      return consulta;
    },
  }),
}));

import { GET as resumo } from "@/app/api/v1/contacts/[id]/crm-summary/route";
import { GET as quadro } from "@/app/api/v1/pipelines/[id]/board/route";
import { GET as historico } from "@/app/api/v1/leads/[id]/timeline/route";

const recursos = [
  { caminho: "contacts/registro/crm-summary", ler: resumo, tabelas: ["contacts"] },
  { caminho: "pipelines/registro/board", ler: quadro, tabelas: ["crm_pipelines", "crm_stages", "crm_leads"] },
  { caminho: "leads/registro/timeline", ler: historico, tabelas: ["crm_leads"] },
];

beforeEach(() => {
  Object.assign(estado, {
    usuario: true, ativa: "org-b", aba: "org-b", papel: "manager", suspensa: false, recurso: "org-a",
  });
  estado.consultas.length = 0;
  estado.admin.mockReset().mockImplementation(() => {
    const candidatos = {
      select: () => candidatos,
      eq: () => candidatos,
      order: () => candidatos,
      limit: () => candidatos,
      maybeSingle: async () => ({ data: null, error: null }),
    };
    return { from: () => candidatos };
  });
  estado.rpc.mockReset().mockImplementation(async () => ({ data: estado.papel, error: null }));
});

describe.each(recursos)("GET $caminho e a empresa da sessão", ({ caminho, ler, tabelas }) => {
  const chamar = () => ler(new NextRequest("http://localhost/api/v1/" + caminho),
    { params: Promise.resolve({ id: "registro" }) });

  it.each(["org-b", null])("recusa a ficha de outra empresa com a indicação de aba %s", async (aba) => {
    estado.aba = aba;
    const r = await chamar();
    expect(r.status).toBe(404);
    expect(estado.rpc).toHaveBeenCalledWith("fn_user_role_in_org", { p_org: "org-b" });
    expect(estado.consultas.map((q) => q.tabela)).toEqual(tabelas);
    for (const q of estado.consultas) expect(q.filtros.organization_id).toBe("org-b");
    expect(estado.admin).not.toHaveBeenCalled();
  });

  it("recusa a aba antiga antes de consultar registros", async () => {
    estado.aba = "org-a";
    const r = await chamar();
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe("org_divergente");
    expect(estado.consultas).toEqual([]);
    expect(estado.admin).not.toHaveBeenCalled();
    expect(estado.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { nome: "sem sessão", alteracao: { usuario: false }, status: 401 },
    { nome: "sem empresa", alteracao: { ativa: null }, status: 403 },
    { nome: "com empresa suspensa", alteracao: { suspensa: true }, status: 403 },
    { nome: "com acesso revogado", alteracao: { papel: null }, status: 403 },
  ])("não consulta dados $nome", async ({ alteracao, status }) => {
    Object.assign(estado, alteracao);
    expect((await chamar()).status).toBe(status);
    expect(estado.consultas).toEqual([]);
    expect(estado.admin).not.toHaveBeenCalled();
  });
});

it("mantém o histórico da empresa ativa ao filtrar por contato e negócio", async () => {
  estado.ativa = estado.aba = estado.recurso;
  estado.papel = "viewer";
  const r = await historico(new NextRequest("http://localhost/api/v1/leads/registro/timeline"),
    { params: Promise.resolve({ id: "registro" }) });
  expect(r.status).toBe(200);
  expect(estado.consultas.map((q) => [q.tabela, q.filtros.organization_id])).toEqual([
    ["crm_leads", "org-a"], ["crm_lead_activities", "org-a"],
  ]);
});
