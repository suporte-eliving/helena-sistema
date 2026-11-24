// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

const ACCOUNT_A = "44444444-4444-4444-8444-444444444441";
const ACCOUNT_B = "44444444-4444-4444-8444-44444444444b";
const PLAN_A = "55555555-5555-4555-8555-555555555551";
const PLAN_B = "55555555-5555-4555-8555-55555555555b";
const PIPE_A = "66666666-6666-4666-8666-666666666661";
const PIPE_A2 = "66666666-6666-4666-8666-666666666662";
const PIPE_B = "66666666-6666-4666-8666-66666666666b";
const STAGE_A = "77777777-7777-4777-8777-777777777771";
const STAGE_A2 = "77777777-7777-4777-8777-777777777772";
const STAGE_B = "77777777-7777-4777-8777-77777777777b";
const ENDPOINT_A = "88888888-8888-4888-8888-888888888881";

const h = vi.hoisted(() => ({
  audit: vi.fn(async () => undefined),
  encryptWebhookSecret: vi.fn(),
  writes: [] as Array<{ op: "insert" | "update"; payload: Record<string, unknown> }>,
}));

vi.mock("@/lib/audit", () => ({
  audit: h.audit,
}));

vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: h.encryptWebhookSecret,
}));

import type { McpContext } from "@/lib/mcp/types";
import { crmManageFinancialAccountsAndBudgets } from "./maestro-receita-financeiro";

function createFakeSupabase() {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    financial_accounts: [
      { id: ACCOUNT_A, organization_id: ORG_A, name: "Conta Principal" },
      { id: ACCOUNT_B, organization_id: ORG_B, name: "Conta Outra Org" },
    ],
    account_plans: [
      { id: PLAN_A, organization_id: ORG_A, name: "Receita Vendas" },
      { id: PLAN_B, organization_id: ORG_B, name: "Plano Outra Org" },
    ],
    crm_pipelines: [
      { id: PIPE_A, organization_id: ORG_A, name: "Funil Comercial" },
      { id: PIPE_A2, organization_id: ORG_A, name: "Funil Pós-Venda" },
      { id: PIPE_B, organization_id: ORG_B, name: "Funil Outra Org" },
    ],
    crm_stages: [
      { id: STAGE_A, organization_id: ORG_A, pipeline_id: PIPE_A, is_won: true },
      { id: STAGE_A2, organization_id: ORG_A, pipeline_id: PIPE_A2, is_won: true },
      { id: STAGE_B, organization_id: ORG_B, pipeline_id: PIPE_B, is_won: true },
    ],
    payment_webhook_endpoints: [
      {
        id: ENDPOINT_A,
        organization_id: ORG_A,
        name: "PagSeguro Principal",
        gateway_provider: "pagseguro",
        path_token: "pa_existing_token",
        account_id: ACCOUNT_A,
        account_plan_id: PLAN_A,
        pipeline_id: PIPE_A,
        won_stage_id: STAGE_A,
        is_active: true,
      },
    ],
  };

  return {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      let op: "select" | "insert" | "update" = "select";
      let payload: Record<string, unknown> | null = null;

      const exec = () => {
        const rows = (tables[table] ?? []).filter((r) =>
          filters.every(([k, v]) => r[k] === v),
        );
        if (op === "insert" && payload) {
          h.writes.push({ op: "insert", payload });
          const created = {
            id: "99999999-9999-4999-8999-999999999999",
            ...payload,
          };
          tables[table]?.push(created);
          return { data: created, error: null };
        }
        if (op === "update" && payload) {
          const target = rows[0];
          if (!target) return { data: null, error: null };
          h.writes.push({ op: "update", payload });
          Object.assign(target, payload);
          return { data: { ...target }, error: null };
        }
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

function makeCtx(supabase: unknown): McpContext {
  return {
    supabase: supabase as McpContext["supabase"],
    organizationId: ORG_A,
    role: "manager",
    actor: { type: "user", id: USER_ID },
    requestId: "req-mcp-webhook-test",
  } as McpContext;
}

beforeEach(() => {
  h.writes.length = 0;
  h.audit.mockClear();
  h.encryptWebhookSecret.mockReset().mockResolvedValue("\\xcafebabe");
});

describe("crm_manage_financial_accounts_and_budgets (entity: 'payment_webhook') — anti-IDOR e fail-closed", () => {
  it("create: rejeita account_id de outra organização sem gravar", async () => {
    const ctx = makeCtx(createFakeSupabase());
    const res = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        name: "Hook Inválido",
        gateway_provider: "pagseguro",
        account_id: ACCOUNT_B,
      },
      ctx,
    )) as Record<string, unknown>;

    expect(res.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
  });

  it("create: rejeita account_plan_id de outra organização sem gravar", async () => {
    const ctx = makeCtx(createFakeSupabase());
    const res = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        name: "Hook Inválido",
        gateway_provider: "pagseguro",
        account_id: ACCOUNT_A,
        account_plan_id: PLAN_B,
      },
      ctx,
    )) as Record<string, unknown>;

    expect(res.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
  });

  it("create: rejeita pipeline_id de outra organização sem gravar", async () => {
    const ctx = makeCtx(createFakeSupabase());
    const res = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        name: "Hook Inválido",
        gateway_provider: "pagseguro",
        account_id: ACCOUNT_A,
        pipeline_id: PIPE_B,
      },
      ctx,
    )) as Record<string, unknown>;

    expect(res.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
  });

  it("create: rejeita won_stage_id de outra organização e won_stage_id de outro funil", async () => {
    const ctx = makeCtx(createFakeSupabase());

    const resCrossOrg = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        name: "Hook Inválido",
        gateway_provider: "pagseguro",
        account_id: ACCOUNT_A,
        pipeline_id: PIPE_A,
        won_stage_id: STAGE_B,
      },
      ctx,
    )) as Record<string, unknown>;
    expect(resCrossOrg.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);

    const resWrongPipe = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        name: "Hook Inválido",
        gateway_provider: "pagseguro",
        account_id: ACCOUNT_A,
        pipeline_id: PIPE_A,
        won_stage_id: STAGE_A2,
      },
      ctx,
    )) as Record<string, unknown>;
    expect(resWrongPipe.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
  });

  it("update: rejeita account_id, account_plan_id, pipeline_id e won_stage_id de outra org sem atualizar", async () => {
    const ctx = makeCtx(createFakeSupabase());

    for (const override of [
      { account_id: ACCOUNT_B },
      { account_plan_id: PLAN_B },
      { pipeline_id: PIPE_B },
      { won_stage_id: STAGE_B },
    ]) {
      const res = (await crmManageFinancialAccountsAndBudgets.handler(
        {
          entity: "payment_webhook",
          id: ENDPOINT_A,
          ...override,
        },
        ctx,
      )) as Record<string, unknown>;
      expect(res.error, `deveria bloquear ${JSON.stringify(override)}`).toBeTruthy();
      expect(h.writes).toHaveLength(0);
    }
  });

  it("update: valida vínculo stage.pipeline_id === pipelineIdEfetivo contra estado efetivo do endpoint", async () => {
    const ctx = makeCtx(createFakeSupabase());

    // Endpoint atual tem pipeline_id = PIPE_A e won_stage_id = STAGE_A.
    // 1) Trocar apenas won_stage_id para STAGE_A2 (que pertence a PIPE_A2) deve falhar.
    const resStageMismatch = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        id: ENDPOINT_A,
        won_stage_id: STAGE_A2,
      },
      ctx,
    )) as Record<string, unknown>;
    expect(resStageMismatch.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);

    // 2) Trocar apenas pipeline_id para PIPE_A2 mantendo won_stage_id = STAGE_A (de PIPE_A) deve falhar.
    const resPipeMismatch = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        id: ENDPOINT_A,
        pipeline_id: PIPE_A2,
      },
      ctx,
    )) as Record<string, unknown>;
    expect(resPipeMismatch.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
  });

  it("fail-closed: recusa criar ou atualizar quando secret fornecido não pode ser criptografado", async () => {
    const ctx = makeCtx(createFakeSupabase());

    h.encryptWebhookSecret.mockResolvedValueOnce(null);
    const resCreate = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        name: "Hook Com Segredo",
        gateway_provider: "stripe",
        account_id: ACCOUNT_A,
        secret: "whsec_segredo_cliente",
      } as Parameters<typeof crmManageFinancialAccountsAndBudgets.handler>[0],
      ctx,
    )) as Record<string, unknown>;
    expect(resCreate.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);

    h.encryptWebhookSecret.mockResolvedValueOnce(null);
    const resUpdate = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        id: ENDPOINT_A,
        secret: "whsec_novo_segredo",
      } as Parameters<typeof crmManageFinancialAccountsAndBudgets.handler>[0],
      ctx,
    )) as Record<string, unknown>;
    expect(resUpdate.error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
  });

  it("controle positivo: cria e atualiza com sucesso quando todas as FKs pertencem à organização e cifra ok", async () => {
    const ctx = makeCtx(createFakeSupabase());

    const created = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        name: "Stripe Produção",
        gateway_provider: "stripe",
        account_id: ACCOUNT_A,
        account_plan_id: PLAN_A,
        pipeline_id: PIPE_A,
        won_stage_id: STAGE_A,
        secret: "whsec_ok",
      } as Parameters<typeof crmManageFinancialAccountsAndBudgets.handler>[0],
      ctx,
    )) as Record<string, unknown>;

    expect(created.error).toBeUndefined();
    expect(created.action).toBe("created");
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]?.payload.secret_encrypted).toBe("\\xcafebabe");

    const updated = (await crmManageFinancialAccountsAndBudgets.handler(
      {
        entity: "payment_webhook",
        id: ENDPOINT_A,
        pipeline_id: PIPE_A2,
        won_stage_id: STAGE_A2,
      },
      ctx,
    )) as Record<string, unknown>;

    expect(updated.error).toBeUndefined();
    expect(updated.action).toBe("updated");
    expect(h.writes).toHaveLength(2);
  });
});
