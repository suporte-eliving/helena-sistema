// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const ACCOUNT_A = "44444444-4444-4444-8444-444444444444";
const PLAN_A = "55555555-5555-4555-8555-555555555555";
const PLAN_B = "55555555-5555-4555-8555-55555555555b";
const PIPE_A = "66666666-6666-4666-8666-666666666666";
const PIPE_A2 = "66666666-6666-4666-8666-666666666662";
const PIPE_B = "66666666-6666-4666-8666-66666666666b";
const STAGE_A = "77777777-7777-4777-8777-777777777777";
const STAGE_A_OTHER_PIPE = "77777777-7777-4777-8777-777777777772";
const STAGE_B = "77777777-7777-4777-8777-77777777777b";
const ENDPOINT_A = "88888888-8888-4888-8888-888888888888";

const h = vi.hoisted(() => ({
  encryptWebhookSecret: vi.fn(),
  audit: vi.fn(async () => undefined),
  writes: [] as Array<{ op: "insert" | "update"; payload: Record<string, unknown> }>,
}));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: async () => null,
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: USER_ID },
    org: { orgId: ORG_A, role: "manager" },
  }),
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: h.encryptWebhookSecret,
}));
vi.mock("@/lib/audit", () => ({
  audit: h.audit,
}));

const ROWS: Record<string, Array<Record<string, unknown>>> = {
  financial_accounts: [{ id: ACCOUNT_A, organization_id: ORG_A }],
  account_plans: [
    { id: PLAN_A, organization_id: ORG_A },
    { id: PLAN_B, organization_id: ORG_B },
  ],
  crm_pipelines: [
    { id: PIPE_A, organization_id: ORG_A },
    { id: PIPE_A2, organization_id: ORG_A },
    { id: PIPE_B, organization_id: ORG_B },
  ],
  crm_stages: [
    { id: STAGE_A, organization_id: ORG_A, pipeline_id: PIPE_A },
    { id: STAGE_A_OTHER_PIPE, organization_id: ORG_A, pipeline_id: PIPE_A2 },
    { id: STAGE_B, organization_id: ORG_B, pipeline_id: PIPE_B },
  ],
};

function makeFakeAdmin() {
  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let op: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> | null = null;

      const exec = () => {
        if (op === "insert" && payload) {
          h.writes.push({ op: "insert", payload });
          return {
            data: { id: ENDPOINT_A, path_token: String(payload.path_token ?? "ps_abc"), ...payload },
            error: null,
          };
        }
        if (op === "update" && payload) {
          h.writes.push({ op: "update", payload });
          return {
            data: { id: ENDPOINT_A, path_token: "ps_existing", ...payload },
            error: null,
          };
        }
        const rows = (ROWS[table] ?? []).filter((r) =>
          filters.every(([k, v]) => r[k] === v),
        );
        return { data: rows[0] ?? null, error: null };
      };

      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: (k: string, v: unknown) => {
          filters.push([k, v]);
          return builder;
        },
        insert: (p: Record<string, unknown>) => {
          op = "insert";
          payload = p;
          return builder;
        },
        update: (p: Record<string, unknown>) => {
          op = "update";
          payload = p;
          return builder;
        },
        maybeSingle: () => Promise.resolve(exec()),
        single: () => Promise.resolve(exec()),
      };
      return builder;
    },
  };
}

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => makeFakeAdmin(),
}));

import { POST } from "@/app/api/v1/financeiro/payment-webhooks/route";

function postReq(body: Record<string, unknown>) {
  return POST(
    new NextRequest("http://localhost/api/v1/financeiro/payment-webhooks", {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
  );
}

beforeEach(() => {
  h.writes.length = 0;
  h.encryptWebhookSecret.mockReset().mockResolvedValue("\\xdeadbeef");
  h.audit.mockClear();
});

describe("POST /api/v1/financeiro/payment-webhooks — fail-closed no encrypt e anti-IDOR", () => {
  it("retorna 422 e NÃO grava quando secret não vazio falha em encryptWebhookSecret (create)", async () => {
    h.encryptWebhookSecret.mockResolvedValueOnce(null);

    const res = await postReq({
      name: "PagSeguro",
      gatewayProvider: "pagseguro",
      accountId: ACCOUNT_A,
      secret: "segredo-do-cliente",
    });

    expect(res.status).toBe(422);
    expect(h.writes).toHaveLength(0);
  });

  it("retorna 422 e NÃO atualiza quando secret não vazio falha em encryptWebhookSecret (update)", async () => {
    h.encryptWebhookSecret.mockResolvedValueOnce(null);

    const res = await postReq({
      id: ENDPOINT_A,
      name: "PagSeguro",
      gatewayProvider: "pagseguro",
      accountId: ACCOUNT_A,
      secret: "novo-segredo-do-cliente",
    });

    expect(res.status).toBe(422);
    expect(h.writes).toHaveLength(0);
  });

  it("rejeita com 422 accountPlanId de outra organização (anti-IDOR)", async () => {
    const res = await postReq({
      name: "PagSeguro",
      gatewayProvider: "pagseguro",
      accountId: ACCOUNT_A,
      accountPlanId: PLAN_B,
    });

    expect(res.status).toBe(422);
    expect(h.writes).toHaveLength(0);
  });

  it("rejeita com 422 pipelineId de outra organização (anti-IDOR)", async () => {
    const res = await postReq({
      name: "PagSeguro",
      gatewayProvider: "pagseguro",
      accountId: ACCOUNT_A,
      pipelineId: PIPE_B,
    });

    expect(res.status).toBe(422);
    expect(h.writes).toHaveLength(0);
  });

  it("rejeita com 422 wonStageId de outra organização (anti-IDOR)", async () => {
    const res = await postReq({
      name: "PagSeguro",
      gatewayProvider: "pagseguro",
      accountId: ACCOUNT_A,
      pipelineId: PIPE_A,
      wonStageId: STAGE_B,
    });

    expect(res.status).toBe(422);
    expect(h.writes).toHaveLength(0);
  });

  it("rejeita com 422 wonStageId que pertence a outro funil da mesma organização", async () => {
    const res = await postReq({
      name: "PagSeguro",
      gatewayProvider: "pagseguro",
      accountId: ACCOUNT_A,
      pipelineId: PIPE_A,
      wonStageId: STAGE_A_OTHER_PIPE,
    });

    expect(res.status).toBe(422);
    expect(h.writes).toHaveLength(0);
  });

  it("controle positivo: IDs da própria organização e cifra ok salvam com sucesso (200)", async () => {
    const res = await postReq({
      name: "PagSeguro Produção",
      gatewayProvider: "pagseguro",
      accountId: ACCOUNT_A,
      accountPlanId: PLAN_A,
      pipelineId: PIPE_A,
      wonStageId: STAGE_A,
      secret: "meu-segredo-valido",
    });

    expect(res.status).toBe(200);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]?.payload.secret_encrypted).toBe("\\xdeadbeef");
  });
});
