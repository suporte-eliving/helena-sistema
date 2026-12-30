import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireRoleMock = vi.fn();
const requireSupportWriteMock = vi.fn();
const createClientMock = vi.fn();
const createAdminClientMock = vi.fn();
const moduloLigadoMock = vi.fn();
const moedaDaOrganizacaoMock = vi.fn();
const auditMock = vi.fn();

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: (...args: unknown[]) => requireRoleMock(...args),
}));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: () => requireSupportWriteMock(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => createClientMock(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => createAdminClientMock(),
}));

vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: (...args: unknown[]) => moduloLigadoMock(...args),
}));

vi.mock("@/lib/catalogo/moeda-da-org", () => ({
  moedaDaOrganizacao: (...args: unknown[]) => moedaDaOrganizacaoMock(...args),
  moedaConfirmadaDaOrganizacao: (...args: unknown[]) => moedaDaOrganizacaoMock(...args),
}));

vi.mock("@/lib/audit", () => ({
  audit: (...args: unknown[]) => auditMock(...args),
}));

import { GET as getEntidade, POST as postEntidade } from "./[entidade]/route";
import { POST as postLancarObrigacao } from "./obrigacoes/[id]/lancar/route";
import { GET as getResumo } from "./resumo/route";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const CONTA_ID = "22222222-2222-4222-8222-222222222222";
const OBRIGACAO_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "44444444-4444-4444-8444-444444444444";

describe("Rotas REST /api/v1/operacoes/**", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSupportWriteMock.mockResolvedValue(null);
    createAdminClientMock.mockReturnValue({});
    moduloLigadoMock.mockResolvedValue(true);
    moedaDaOrganizacaoMock.mockResolvedValue("BRL");
  });

  it("retorna 404 quando o módulo erp_operacoes está desligado na instalação", async () => {
    moduloLigadoMock.mockResolvedValue(false);

    const res = await getEntidade(
      new NextRequest("http://localhost/api/v1/operacoes/fornecedores"),
      {
        params: Promise.resolve({ entidade: "fornecedores" }),
      },
    );

    expect(res.status).toBe(404);
  });

  it("exige papel admin para criar sócio no quadro societário e injeta moeda da organização", async () => {
    requireRoleMock.mockImplementation(async (role: string) => {
      if (role === "admin") {
        return {
          ok: true,
          user: { id: "user-admin" },
          org: { orgId: ORG_ID, role: "admin" },
        };
      }
      return {
        ok: false,
        response: new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
      };
    });

    let payloadInserido: Record<string, unknown> | null = null;
    createClientMock.mockResolvedValue({
      from: () => ({
        insert: (row: Record<string, unknown>) => {
          payloadInserido = row;
          return {
            select: () => ({
              single: async () => ({
                data: { id: "socio-1", ...row },
                error: null,
              }),
            }),
          };
        },
      }),
    });

    const res = await postEntidade(
      new NextRequest("http://localhost/api/v1/operacoes/socios", {
        method: "POST",
        body: JSON.stringify({
          full_name: "Rafael Melga",
          partner_role: "socio_administrador",
          equity_percent: 60,
          pro_labore_cents: 500000,
        }),
      }),
      { params: Promise.resolve({ entidade: "socios" }) },
    );

    expect(res.status).toBe(200);
    expect(requireRoleMock).toHaveBeenCalledWith(
      "admin",
      expect.objectContaining({ resource: "erp_corporate_partners" }),
    );
    expect(payloadInserido).toMatchObject({
      organization_id: ORG_ID,
      currency: "BRL",
      equity_percent: 60,
    });
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID, actorUserId: "user-admin",
        action: "operacoes.corporate_partner_saved",
        resourceId: "socio-1",
      }),
    );
  });

  it("não grava valores em BRL quando a moeda da empresa não foi confirmada", async () => {
    moedaDaOrganizacaoMock.mockResolvedValue(null);
    requireRoleMock.mockResolvedValue({
      ok: true,
      org: { orgId: ORG_ID, role: "admin" },
      user: { id: "user-admin" },
    });
    const from = vi.fn();
    createClientMock.mockResolvedValue({ from });
    const res = await postEntidade(
      new NextRequest("http://localhost/api/v1/operacoes/socios", {
        method: "POST",
        body: JSON.stringify({
          full_name: "Pessoa de teste",
          partner_role: "socio_administrador",
          equity_percent: 60,
          pro_labore_cents: 500000,
          currency: "BRL",
        }),
      }),
      { params: Promise.resolve({ entidade: "socios" }) },
    );
    expect(res.status).toBe(500);
    expect(from).not.toHaveBeenCalled();
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("provisiona ou paga obrigação fiscal no caixa via RPC atômica fn_erp_obrigacao_provisionar_ou_pagar", async () => {
    requireRoleMock.mockResolvedValue({
      ok: true,
      user: { id: "user-mgr" },
      org: { orgId: ORG_ID, role: "manager" },
    });

    const rpcMock = vi.fn().mockResolvedValue({
      data: {
        obligation_id: OBRIGACAO_ID,
        financial_entry_id: ENTRY_ID,
        status: "paga",
      },
      error: null,
    });

    createClientMock.mockResolvedValue({ rpc: rpcMock });

    const res = await postLancarObrigacao(
      new NextRequest(`http://localhost/api/v1/operacoes/obrigacoes/${OBRIGACAO_ID}/lancar`, {
        method: "POST",
        body: JSON.stringify({
          account_id: CONTA_ID,
          pagar_agora: true,
        }),
      }),
      { params: Promise.resolve({ id: OBRIGACAO_ID }) },
    );

    expect(res.status).toBe(200);
    expect(rpcMock).toHaveBeenCalledWith("fn_erp_obrigacao_provisionar_ou_pagar", {
      p_org: ORG_ID,
      p_obligation_id: OBRIGACAO_ID,
      p_account_id: CONTA_ID,
      p_pagar_agora: true,
    });
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID, actorUserId: "user-mgr",
        action: "operacoes.tax_obligation_settled",
        resourceId: OBRIGACAO_ID,
      }),
    );
  });

  it("retorna resumo operacional com faixa de atenção imediata e contas financeiras ativas", async () => {
    requireRoleMock.mockResolvedValue({
      ok: true,
      user: { id: "user-viewer" },
      org: { orgId: ORG_ID, role: "viewer" },
    });

    createClientMock.mockResolvedValue({
      from: (table: string) => {
        const dados =
          table === "erp_tax_obligations"
            ? [
                ...Array.from({ length: 500 }, (_, i) => ({ id: String(i), status: "paga" })),
                {
                  id: OBRIGACAO_ID,
                  title: "DAS Simples Nacional",
                  due_date: "2020-01-10",
                  amount_cents: 120000,
                  currency: "BRL",
                  status: "pendente",
                },
              ]
            : [];
        const query = {
          select: () => query,
          eq: () => query,
          order: () => query,
          range: async (inicio: number, fim: number) => ({
            data: dados.slice(inicio, fim + 1),
            count: dados.length,
            error: null,
          }),
        };
        return query;
      },
    });

    const res = await getResumo(new NextRequest("http://localhost/api/v1/operacoes/resumo"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.atencao.obrigacoes_vencidas).toBe(1);
    expect(body.data.atencao.total_alertas).toBe(1);
  });
});
