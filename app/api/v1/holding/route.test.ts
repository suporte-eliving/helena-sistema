import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireRoleMock = vi.fn();
const requireSupportWriteMock = vi.fn();
const createClientMock = vi.fn();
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

vi.mock("@/lib/audit", () => ({
  audit: (...args: unknown[]) => auditMock(...args),
}));

import { DELETE, GET, POST } from "./route";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const HOLDING_ID = "33333333-3333-4333-8333-333333333333";

describe("/api/v1/holding", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireSupportWriteMock.mockResolvedValue(null);
  });

  it("GET retorna grupos, vínculos e consolidado da holding ativa", async () => {
    requireRoleMock.mockResolvedValue({
      ok: true,
      user: {
        id: "user-1",
        is_platform_admin: false,
        support: null,
        organizations: [{ organization_id: ORG_A, organization_name: "eLiving", role: "manager" }],
      },
      org: { orgId: ORG_A, role: "manager" },
    });

    createClientMock.mockResolvedValue({
      from: (table: string) => {
        if (table === "holding_groups") {
          return {
            select: () => ({
              order: async () => ({
                data: [{ id: HOLDING_ID, name: "Grupo eLiving", slug: "grupo-eliving" }],
                error: null,
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [
                  {
                    holding_id: HOLDING_ID,
                    organization_id: ORG_A,
                    unit_code: "BIZ-004",
                    unit_label: "eLiving",
                    theme_hex: "#0EA5E9",
                    display_order: 1,
                    is_personal_context: false,
                  },
                ],
                error: null,
              }),
            }),
          }),
        };
      },
      rpc: async () => ({
        data: {
          holding_id: HOLDING_ID,
          de: "2026-11-01",
          ate: "2026-11-06",
          excluidas_pessoais: 0,
          ia_total_usd_cents: 450,
          por_moeda: {
            BRL: {
              saldo_contas_cents: 100000,
              entradas_cents: 50000,
              saidas_cents: 20000,
              resultado_cents: 30000,
              faturado_comandas_cents: 0,
              empresas_count: 1,
            },
          },
          empresas: [],
        },
        error: null,
      }),
    });

    const res = await GET(
      new NextRequest("http://localhost/api/v1/holding?de=2026-11-01&ate=2026-11-06"),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.active_holding_id).toBe(HOLDING_ID);
    expect(body.data.consolidado.por_moeda.BRL.resultado_cents).toBe(30000);
  });

  it("POST barra vínculo quando o usuário não é admin na organização alvo (dupla chave)", async () => {
    requireRoleMock.mockResolvedValue({
      ok: true,
      user: {
        id: "user-1",
        is_platform_admin: false,
        support: null,
        organizations: [
          { organization_id: ORG_A, organization_name: "eLiving", role: "admin" },
          { organization_id: ORG_B, organization_name: "eLiving Filial", role: "viewer" },
        ],
      },
      org: { orgId: ORG_A, role: "admin" },
    });

    createClientMock.mockResolvedValue({});

    const res = await POST(
      new NextRequest("http://localhost/api/v1/holding", {
        method: "POST",
        body: JSON.stringify({
          holding_id: HOLDING_ID,
          organization_id: ORG_B,
          unit_code: "BIZ-004",
          unit_label: "eLiving",
        }),
      }),
    );

    expect(res.status).toBe(403);
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("POST barra vínculo quando o usuário é admin na organização alvo mas não é titular da Holding", async () => {
    requireRoleMock.mockResolvedValue({
      ok: true,
      user: {
        id: "user-1",
        is_platform_admin: false,
        support: null,
        organizations: [{ organization_id: ORG_A, organization_name: "eLiving", role: "admin" }],
      },
      org: { orgId: ORG_A, role: "admin" },
    });

    const upsertSpy = vi.fn();
    createClientMock.mockResolvedValue({
      from: (table: string) => {
        if (table === "holding_groups") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: HOLDING_ID, owner_user_id: "outro-titular" },
                  error: null,
                }),
              }),
            }),
          };
        }
        return { upsert: upsertSpy };
      },
    });

    const res = await POST(
      new NextRequest("http://localhost/api/v1/holding", {
        method: "POST",
        body: JSON.stringify({
          holding_id: HOLDING_ID,
          organization_id: ORG_A,
          unit_code: "BIZ-004",
          unit_label: "eLiving",
        }),
      }),
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("forbidden");
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(auditMock).not.toHaveBeenCalled();
  });

  it("DELETE remove vínculo quando usuário é admin na organização alvo e titular da Holding e registra auditoria", async () => {
    requireRoleMock.mockResolvedValue({
      ok: true,
      user: {
        id: "user-1",
        is_platform_admin: false,
        support: null,
        organizations: [{ organization_id: ORG_A, organization_name: "eLiving", role: "admin" }],
      },
      org: { orgId: ORG_A, role: "admin" },
    });

    createClientMock.mockResolvedValue({
      from: (table: string) => {
        if (table === "holding_groups") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: HOLDING_ID, owner_user_id: "user-1" },
                  error: null,
                }),
              }),
            }),
          };
        }
        return {
          delete: () => ({
            eq: () => ({
              eq: async () => ({ error: null }),
            }),
          }),
        };
      },
    });

    const res = await DELETE(
      new NextRequest(
        `http://localhost/api/v1/holding?holding_id=${HOLDING_ID}&organization_id=${ORG_A}`,
        { method: "DELETE" },
      ),
    );

    expect(res.status).toBe(200);
    expect(auditMock).toHaveBeenCalledTimes(1);
  });

  it("DELETE barra desvinculação quando o usuário não é titular da Holding", async () => {
    requireRoleMock.mockResolvedValue({
      ok: true,
      user: {
        id: "user-1",
        is_platform_admin: false,
        support: null,
        organizations: [{ organization_id: ORG_A, organization_name: "eLiving", role: "admin" }],
      },
      org: { orgId: ORG_A, role: "admin" },
    });

    const deleteSpy = vi.fn();
    createClientMock.mockResolvedValue({
      from: (table: string) => {
        if (table === "holding_groups") {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: HOLDING_ID, owner_user_id: "outro-titular" },
                  error: null,
                }),
              }),
            }),
          };
        }
        return { delete: deleteSpy };
      },
    });

    const res = await DELETE(
      new NextRequest(
        `http://localhost/api/v1/holding?holding_id=${HOLDING_ID}&organization_id=${ORG_A}`,
        { method: "DELETE" },
      ),
    );

    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe("forbidden");
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(auditMock).not.toHaveBeenCalled();
  });
});

