/**
 * Testes de contrato e segurança das rotas do Financeiro Gerencial:
 * - `/api/v1/financeiro/orcamentos` (moeda da org + audit sem texto livre + trava de suporte)
 * - `/api/v1/financeiro/lancamentos/[id]` (pagamento + classificação gerencial de plano/competência)
 * - `/api/v1/reports/financeiro/{dre,orcamento,fluxo-projetado}` (agregação 100% via RPC INVOKER)
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

interface EventoAudit {
  action: string;
  metadata?: Record<string, unknown>;
}

const auditSpy = vi.fn(async (_e: EventoAudit) => undefined);

vi.mock("@/lib/audit", () => ({ audit: auditSpy }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const ORG_INVASORA = "99999999-9999-4999-8999-999999999999";
const USER = "11111111-1111-4111-8111-111111111111";
const PLANO = "77777777-7777-4777-8777-777777777777";
const LANCAMENTO = "44444444-4444-4444-8444-444444444444";

let upserts: Record<string, Array<Record<string, unknown>>> = {};
let updates: Record<string, Array<Record<string, unknown>>> = {};
let chamadasRpc: Array<{ fn: string; args: Record<string, unknown> }> = [];

function montarSessao(
  moedaOrg = "USD",
  lancamentoAtual?: Record<string, unknown>,
  planoAtual?: Record<string, unknown>,
) {
  upserts = {};
  updates = {};
  chamadasRpc = [];

  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: {
      id: USER,
      email: "gestor@eliving.test",
      full_name: "Gestor",
      avatar_url: null,
      is_platform_admin: false,
      idioma: "pt-BR",
      organizations: [{ organization_id: ORG, organization_name: "eLiving", role: "manager" }],
    },
    org: { orgId: ORG, name: "eLiving", role: "manager" },
  } as never);

  const from = (tabela: string) => {
    const cadeia: Record<string, unknown> = {};
    cadeia.select = () => cadeia;
    cadeia.eq = () => cadeia;
    cadeia.is = () => cadeia;
    cadeia.order = () => cadeia;
    cadeia.limit = () => cadeia;

    cadeia.upsert = (payload: Record<string, unknown>) => {
      (upserts[tabela] ??= []).push(payload);
      const gravado = { id: "orc-1", ...payload };
      return {
        select: () => ({
          single: async () => ({ data: gravado, error: null }),
        }),
      };
    };

    cadeia.update = (payload: Record<string, unknown>) => {
      (updates[tabela] ??= []).push(payload);
      const elo: Record<string, unknown> = {
        eq: () => elo,
        select: () => elo,
        maybeSingle: async () => ({ data: { id: LANCAMENTO, ...payload }, error: null }),
      };
      elo.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
      return elo;
    };

    cadeia.maybeSingle = async () => {
      if (tabela === "organizations") return { data: { currency: moedaOrg }, error: null };
      if (tabela === "account_plans") return { data: planoAtual ?? null, error: null };
      if (tabela === "financial_entries") return { data: lancamentoAtual ?? null, error: null };
      return { data: null, error: null };
    };

    return cadeia;
  };

  const rpc = async (fn: string, args: Record<string, unknown>) => {
    chamadasRpc.push({ fn, args });
    return { data: { ok_rpc: fn, por_moeda: {} }, error: null };
  };

  vi.mocked(createClient).mockResolvedValue({ from, rpc } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/v1/financeiro/orcamentos", () => {
  it("não define uma meta com moeda não confirmada", async () => {
    montarSessao("???");
    const { POST } = await import("./route");
    const res = await POST(
      new NextRequest("http://localhost/api/v1/financeiro/orcamentos", {
        method: "POST",
        body: JSON.stringify({ account_plan_id: PLANO, period_month: "2026-11", budget_cents: 250000 }),
      }),
    );
    expect(res.status).toBe(500);
    expect(upserts.financial_budgets).toBeUndefined();
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it("grava na moeda da organização, ignora org/moeda do corpo e sanitiza texto livre no audit", async () => {
    montarSessao("USD");
    const notaSensivel = "meta reservada para acordo confidencial com socio fulano";
    const { POST } = await import("./route");

    const res = await POST(
      new NextRequest("http://localhost/api/v1/financeiro/orcamentos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          account_plan_id: PLANO,
          period_month: "2026-11",
          budget_cents: 250000,
          notes: notaSensivel,
          currency: "EUR",
          organization_id: ORG_INVASORA,
        }),
      }),
    );

    expect(res.status).toBe(200);
    expect(upserts.financial_budgets?.[0]).toMatchObject({
      organization_id: ORG,
      account_plan_id: PLANO,
      period_month: "2026-11-01",
      currency: "USD",
      budget_cents: 250000,
      notes: notaSensivel,
    });

    const auditCall = auditSpy.mock.calls.find(([e]) => e.action === "financeiro.orcamento_definido")?.[0];
    expect(auditCall).toBeDefined();
    expect(JSON.stringify(auditCall)).not.toContain(notaSensivel);
    expect(auditCall?.metadata).toMatchObject({
      account_plan_id: PLANO,
      period_month: "2026-11-01",
      budget_cents: 250000,
      notes_informado: true,
      notes_chars: notaSensivel.length,
    });
  });
});

describe("PATCH /api/v1/financeiro/lancamentos/[id]", () => {
  const pago = {
    id: LANCAMENTO,
    updated_at: "2026-11-02T14:30:10.000Z",
    status: "paid",
    origin: "sale",
    amount_cents: 90000,
    direction: "in",
  };
  const plano = { id: PLANO, organization_id: ORG, direction: "in", is_active: true };

  it.each([
    ["de outra empresa", { ...plano, organization_id: ORG_INVASORA }],
    ["inativo", { ...plano, is_active: false }],
    ["de saída para uma entrada", { ...plano, direction: "out" }],
    ["inexistente", undefined],
  ] as const)("recusa plano %s sem alterar o lançamento pago", async (_, invalido) => {
    montarSessao("BRL", pago, invalido);
    const { PATCH } = await import("@/app/api/v1/financeiro/lancamentos/[id]/route");
    const res = await PATCH(
      new NextRequest(`http://localhost/api/v1/financeiro/lancamentos/${LANCAMENTO}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account_plan_id: PLANO, competence_date: "2026-11-01" }),
      }),
      { params: Promise.resolve({ id: LANCAMENTO }) },
    );
    expect(res.status).toBe(422);
    expect(updates.financial_entries).toBeUndefined();
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it("permite classificar plano de contas e competência mesmo em lançamento já pago", async () => {
    montarSessao("BRL", pago, plano);
    const { PATCH } = await import("@/app/api/v1/financeiro/lancamentos/[id]/route");

    const res = await PATCH(
      new NextRequest(`http://localhost/api/v1/financeiro/lancamentos/${LANCAMENTO}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          account_plan_id: PLANO,
          competence_date: "2026-11-01",
        }),
      }),
      { params: Promise.resolve({ id: LANCAMENTO }) },
    );

    expect(res.status).toBe(200);
    expect(updates.financial_entries?.[0]).toMatchObject({
      account_plan_id: PLANO,
      competence_date: "2026-11-01",
    });
    expect(updates.financial_entries?.[0]).not.toHaveProperty("amount_cents");
    expect(updates.financial_entries?.[0]).not.toHaveProperty("status");
  });
});

describe("Relatórios gerenciais (DRE, Orçamento e Fluxo Projetado)", () => {
  it("delega DRE, Orçado × Realizado e Fluxo Projetado às respectivas RPCs com p_org da sessão", async () => {
    montarSessao("BRL");
    const dre = await import("@/app/api/v1/reports/financeiro/dre/route");
    const orc = await import("@/app/api/v1/reports/financeiro/orcamento/route");
    const fluxo = await import("@/app/api/v1/reports/financeiro/fluxo-projetado/route");

    const r1 = await dre.GET(
      new NextRequest("http://localhost/api/v1/reports/financeiro/dre?de=2026-11-01&ate=2026-11-30&regime=competencia"),
    );
    expect(r1.status).toBe(200);

    const r2 = await orc.GET(
      new NextRequest("http://localhost/api/v1/reports/financeiro/orcamento?mes=2026-11"),
    );
    expect(r2.status).toBe(200);

    const r3 = await fluxo.GET(
      new NextRequest("http://localhost/api/v1/reports/financeiro/fluxo-projetado?dias=90"),
    );
    expect(r3.status).toBe(200);

    const rInvalido = await fluxo.GET(
      new NextRequest("http://localhost/api/v1/reports/financeiro/fluxo-projetado?dias=45"),
    );
    expect(rInvalido.status).toBe(422);

    expect(chamadasRpc).toEqual([
      {
        fn: "fn_dre_gerencial",
        args: { p_org: ORG, p_de: "2026-11-01", p_ate: "2026-11-30", p_regime: "competencia" },
      },
      {
        fn: "fn_orcado_vs_realizado",
        args: { p_org: ORG, p_mes: "2026-11-01" },
      },
      {
        fn: "fn_fluxo_caixa_projetado",
        args: { p_org: ORG, p_dias: 90 },
      },
    ]);
  });
});

