// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

const ACCOUNT_A = "44444444-4444-4444-8444-444444444441";
const ACCOUNT_EXTRA = "44444444-4444-4444-8444-444444444442";
const METHOD_A = "44444444-4444-4444-8444-444444444443";
const ACCOUNT_B = "44444444-4444-4444-8444-44444444444b";
const PLAN_A = "55555555-5555-4555-8555-555555555551";
const PLAN_B = "55555555-5555-4555-8555-55555555555b";
const MOLD = "55555555-5555-4555-8555-55555555555c";
const PIPE_A = "66666666-6666-4666-8666-666666666661";
const PIPE_A2 = "66666666-6666-4666-8666-666666666662";
const PIPE_B = "66666666-6666-4666-8666-66666666666b";
const STAGE_A = "77777777-7777-4777-8777-777777777771";
const STAGE_A2 = "77777777-7777-4777-8777-777777777772";
const STAGE_B = "77777777-7777-4777-8777-77777777777b";
const ENDPOINT_A = "88888888-8888-4888-8888-888888888881";

const h = vi.hoisted(() => ({
  audit: vi.fn(async () => undefined),
  numerar: vi.fn(async () => ({ numero: 12, ano: 2026 })),
  montar: vi.fn(async () => ({ camposFaltando: [], modelo: {}, secoes: [], pendencias: [] })),
  aviso: vi.fn(async () => undefined),
  encryptWebhookSecret: vi.fn(),
  upsert: vi.fn(),
  writes: [] as Array<{ op: "insert" | "update" | "delete"; payload: Record<string, unknown> }>,
}));

vi.mock("@/lib/audit", () => ({
  audit: h.audit,
}));

vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: h.encryptWebhookSecret,
}));

vi.mock("@/lib/organizacao/capacidades", () => ({ capacidadesDaOrganizacao: async () => ["propostas"] }));
vi.mock("@/lib/propostas/documento/documento-da-proposta", () => ({ montarDocumentoDaProposta: h.montar }));
vi.mock("@/lib/propostas/numeracao", () => ({ alocarNumero: h.numerar }));
vi.mock("@/lib/propostas/aviso-de-revisao", () => ({ resolverAvisoDeRevisaoSeProntaOuEncerrada: h.aviso }));

import type { McpContext } from "@/lib/mcp/types";
import {
  crmCreateFinancialEntry,
  crmDecideProposalStatus,
  crmDeleteFinancialEntry,
  crmGetFinancialExecutiveSummary,
  crmListAndGetProposals,
  crmManageFinancialAccountsAndBudgets,
  crmUpdateOrSettleFinancialEntry,
} from "./maestro-receita-financeiro";

function createFakeSupabase({
  moeda = "BRL",
  moedaConta = "BRL",
  moedaMolde = "BRL",
  moldeComPlano = false,
  ativa = true,
  webhookDesatualizado = false,
  planoAtivo = true,
  direcaoPlano = "in",
  falhaListagem = false,
  falhaMoeda = false,
  extra = false,
  falhaBuscaAtivas = false,
  outras = 0,
} = {}) {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    organizations: [{ id: ORG_A, currency: moeda }],
    recurring_entries: [
      {
        id: MOLD, organization_id: ORG_A, account_id: ACCOUNT_A, currency: moedaMolde,
        account_plan_id: moldeComPlano ? PLAN_A : null, direction: "in", updated_at: "2026-12-29T10:00:00Z",
      },
    ],
    financial_entries: [],
    financial_budgets: [],
    payment_methods: [
      { id: METHOD_A, organization_id: ORG_A, account_id: ACCOUNT_A, is_active: true },
    ],
    financial_accounts: [
      { id: ACCOUNT_A, organization_id: ORG_A, name: "Conta Principal", currency: moedaConta, is_active: ativa },
      { id: ACCOUNT_B, organization_id: ORG_B, name: "Conta Outra Org", currency: "BRL", is_active: true },
      ...Array.from({ length: outras }, (_, i) => ({
        id: "outra-" + i, organization_id: ORG_A, name: "Exterior " + i, currency: "USD", is_active: true,
      })),
      ...(extra
        ? [{ id: ACCOUNT_EXTRA, organization_id: ORG_A, name: "Nacional", currency: moeda, is_active: true }]
        : []),
    ],
    account_plans: [
      {
        id: PLAN_A, organization_id: ORG_A, name: "Receita Vendas", direction: direcaoPlano,
        is_active: planoAtivo, updated_at: "2026-12-29T10:00:00Z",
      },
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
        updated_at: "2026-10-10T12:00:00Z",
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
        if (falhaMoeda && table === "organizations") {
          return { data: null, error: { message: "falha de leitura" } };
        }
        if (webhookDesatualizado && table === "payment_webhook_endpoints" && op === "update") {
          const anterior = tables[table]?.[0];
          if (anterior) anterior.updated_at = "2026-10-10T12:01:00Z";
        }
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
        order: () => builder,
        limit: async (n: number) => {
          if (falhaListagem || (falhaBuscaAtivas && !filters.some(([k]) => k === "currency"))) {
            return { data: null, error: { message: "falha de leitura" } };
          }
          const data = (tables[table] ?? []).filter((r) =>
            filters.every(([k, v]) => r[k] === v),
          );
          return { data: data.slice(0, n), error: null };
        },
        eq: (k: string, v: unknown) => {
          filters.push([k, v]);
          return builder;
        },
        insert: (p: Record<string, unknown>) => {
          op = "insert";
          payload = p;
          return builder;
        },
        upsert: (p: Record<string, unknown>, opts?: { onConflict?: string }) => {
          h.upsert(p, opts);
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
  h.upsert.mockClear();
  h.audit.mockClear();
  h.numerar.mockClear();
  h.montar.mockClear();
  h.aviso.mockClear();
  h.encryptWebhookSecret.mockReset().mockResolvedValue("\\xcafebabe");
});

describe("crm_manage_financial_accounts_and_budgets (entity: 'payment_webhook') — anti-IDOR e fail-closed", () => {
  it.each([
    { ativa: false }, { moedaConta: "USD" }, { moedaConta: "XYZ" }, { planoAtivo: false }, { direcaoPlano: "out" },
  ])("confere a combinação efetiva ao cadastrar ou reativar %j", async (opcoes) => {
    const ctx = makeCtx(createFakeSupabase(opcoes));
    const criar = await crmManageFinancialAccountsAndBudgets.handler(
      { entity: "payment_webhook", account_id: ACCOUNT_A, account_plan_id: PLAN_A, gateway_provider: "asaas" },
      ctx,
    );
    const reativar = await crmManageFinancialAccountsAndBudgets.handler(
      { entity: "payment_webhook", id: ENDPOINT_A, is_active: true },
      ctx,
    );
    expect(criar).toHaveProperty("error");
    expect(reativar).toHaveProperty("error");
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("permite desligar um vínculo legado sem alterar a conta ou a categoria", async () => {
    const ctx = makeCtx(createFakeSupabase({ ativa: false, planoAtivo: false }));
    const res = await crmManageFinancialAccountsAndBudgets.handler(
      { entity: "payment_webhook", id: ENDPOINT_A, is_active: false }, ctx,
    );
    expect(res).toHaveProperty("action", "updated");
    expect(h.writes).toEqual([{ op: "update", payload: { updated_at: expect.any(String), is_active: false } }]);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "financeiro.payment_webhook_saved", actorUserId: USER_ID, organizationId: ORG_A,
      resourceId: ENDPOINT_A, metadata: { account_id: ACCOUNT_A, gateway_provider: "pagseguro", is_active: false },
    }));
  });

  it("a exceção de pausa não permite trocar a conta por outra incompatível", async () => {
    const ctx = makeCtx(createFakeSupabase({ moeda: "USD", extra: true }));
    const res = await crmManageFinancialAccountsAndBudgets.handler(
      { entity: "payment_webhook", id: ENDPOINT_A, account_id: ACCOUNT_EXTRA, is_active: false }, ctx,
    );
    expect(res).toHaveProperty("error");
    expect(h.writes).toHaveLength(0);
  });

  it("aceita conta USD com provedor compatível e remoção explícita da categoria", async () => {
    const ctx = makeCtx(createFakeSupabase({ moedaConta: "USD", planoAtivo: false }));
    const res = await crmManageFinancialAccountsAndBudgets.handler(
      { entity: "payment_webhook", id: ENDPOINT_A, gateway_provider: "stripe", account_plan_id: null }, ctx,
    );
    expect(res).toHaveProperty("action", "updated");
    expect(h.writes[0]?.payload).toMatchObject({ gateway_provider: "stripe", account_plan_id: null });
  });

  it("não sobrescreve mudança concorrente entre a validação e a gravação", async () => {
    const ctx = makeCtx(createFakeSupabase({ webhookDesatualizado: true }));
    const res = await crmManageFinancialAccountsAndBudgets.handler(
      { entity: "payment_webhook", id: ENDPOINT_A, is_active: false }, ctx,
    );
    expect(res).toHaveProperty("error", "O gateway mudou. Confira o cadastro atualizado.");
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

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

const LANCAMENTO = "99999999-9999-4999-8999-999999999998";
type Registro = Record<string, unknown>;

const PROPOSTA = "99999999-9999-4999-8999-999999999997";
type Leitura = "completa" | "cortada" | "sem contagem" | "indisponível" | "sem dados" | "vazia";

function propostasDeTeste(leitura: Leitura, preco: number | null = 100, trocarRevisao = false) {
  const proposta = {
    id: PROPOSTA, organization_id: ORG_A, status: "rascunho", revision: 4,
    template_slug: "modelo", pricing_status: "manual", numero: null, ano: null,
  };
  const segunda = { ...proposta, id: "99999999-9999-4999-8999-999999999996" };
  function from(tabela: string) {
    const filtros = new Map<string, unknown>();
    let exata = false;
    let editar: Registro | undefined;
    function ler() {
      expect(filtros.get("organization_id")).toBe(ORG_A);
      if (tabela === "crm_proposals") {
        if (editar) {
          if (trocarRevisao) proposta.revision++;
          if (![...filtros].every(([k, v]) => (proposta as Registro)[k] === v)) {
            return { data: [], error: null };
          }
          h.writes.push({ op: "update", payload: editar });
          Object.assign(proposta, editar);
        }
        return { data: filtros.has("id") ? [{ ...proposta }] : [{ ...proposta }, segunda], error: null };
      }
      expect(tabela).toBe("crm_proposal_items");
      const grupo = Array.isArray(filtros.get("proposal_id"));
      expect(filtros.get("proposal_id")).toEqual(grupo ? [PROPOSTA, segunda.id] : PROPOSTA);
      const n = leitura === "cortada" ? 1001 : leitura === "vazia" ? 0 : 2;
      const data = Array.from({ length: Math.min(n, 1000) }, (_, i) => ({
        id: "item-" + i, proposal_id: grupo && i % 2 ? segunda.id : PROPOSTA,
        preco_unitario_cents: i === 1 ? preco : 100,
      }));
      return {
        data: leitura === "sem dados" ? null : data,
        count: exata && leitura !== "sem contagem" ? n : null,
        error: leitura === "indisponível" ? { message: "detalhe interno" } : null,
      };
    }
    const query = {
      select(_campos: string, opcoes?: { count?: string }) { exata = opcoes?.count === "exact"; return query; },
      eq(k: string, v: unknown) { filtros.set(k, v); return query; },
      in(k: string, v: string[]) { filtros.set(k, v); return query; },
      limit() { return query; },
      order() { return query; },
      update(p: Registro) { editar = p; return query; },
      async maybeSingle() {
        const { data, error } = ler();
        return { data: data?.[0] ?? null, error };
      },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve(ler()).then(resolve); },
    };
    return query;
  }
  const ctx = makeCtx({ from });
  return {
    proposta,
    listar: () => crmListAndGetProposals.handler({ limit: 25 }, ctx),
    marcar: () => crmDecideProposalStatus.handler({ proposal_id: PROPOSTA, status: "enviada" }, ctx),
  };
}

describe("Maestro — leitura de propostas e registro de envio externo", () => {
  it.each(["cortada", "sem contagem", "sem dados", "indisponível"] as const)(
    "não apresenta itens parciais na leitura %s em lote",
    async (leitura) => {
      await expect(propostasDeTeste(leitura).listar()).rejects.toThrow("crm_list_and_get_proposals");
    },
  );

  it("agrupa a lista completa e aceita ausência confirmada de itens", async () => {
    await expect(propostasDeTeste("completa").listar()).resolves.toMatchObject({
      total: 2, proposals: [{ items: [{ id: "item-0" }] }, { items: [{ id: "item-1" }] }],
    });
    await expect(propostasDeTeste("vazia").listar()).resolves.toMatchObject({
      total: 2, proposals: [{ items: [] }, { items: [] }],
    });
  });

  it.each(["cortada", "sem contagem", "sem dados", "indisponível", "vazia"] as const)(
    "preserva o rascunho e a numeração na leitura %s",
    async (leitura) => {
      const ensaio = propostasDeTeste(leitura);
      await expect(ensaio.marcar()).resolves.toMatchObject({
        error: expect.stringMatching(leitura === "vazia" ? /não possui itens/i : /carregar os itens/i),
      });
      expect(ensaio.proposta.status).toBe("rascunho");
      expect(h.writes).toHaveLength(0);
      expect(h.numerar).not.toHaveBeenCalled();
      expect(h.montar).not.toHaveBeenCalled();
      expect(h.aviso).not.toHaveBeenCalled();
      expect(h.audit).not.toHaveBeenCalled();
    },
  );

  it("rejeita preço ausente mesmo se o cabeçalho parecer completo", async () => {
    await expect(propostasDeTeste("completa", null).marcar()).resolves.toMatchObject({
      error: expect.stringMatching(/preço/i),
    });
    expect(h.writes).toHaveLength(0);
    expect(h.numerar).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("registra o envio externo com item gratuito, sem despachar mensagem", async () => {
    await expect(propostasDeTeste("completa", 0).marcar()).resolves.toMatchObject({ status: "enviada" });
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]?.payload).toMatchObject({ status: "enviada", sent_by_user_id: USER_ID });
    expect(h.numerar).toHaveBeenCalledTimes(1);
    expect(h.aviso).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "proposal.sent" }));
  });

  it("não marca outra revisão como enviada após a conferência dos preços", async () => {
    const ensaio = propostasDeTeste("completa", 100, true);
    await expect(ensaio.marcar()).resolves.toHaveProperty("error");
    expect(ensaio.proposta.status).toBe("rascunho");
    expect(h.writes).toHaveLength(0);
    expect(h.aviso).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});

function caixaDeTeste({
  conta,
  lancamento,
  vinculado = false,
  falhaConta = false,
  falhaGravacao = false,
  antesDeGravar,
}: {
  conta?: Registro;
  lancamento?: Registro;
  vinculado?: boolean;
  falhaConta?: boolean;
  falhaGravacao?: boolean;
  antesDeGravar?: (linha: Registro) => void;
} = {}) {
  const linha: Registro = {
    id: LANCAMENTO,
    organization_id: ORG_A,
    account_id: ACCOUNT_A,
    amount_cents: 12593,
    currency: "BRL",
    direction: "out",
    origin: "manual",
    status: "pending",
    description: "Materiais da oficina",
    updated_at: "2026-12-22T08:00:00.000Z",
    paid_at: null,
    ...lancamento,
  };
  const tabelas: Record<string, Registro[]> = {
    financial_entries: [linha],
    account_plans: [
      { id: PLAN_A, organization_id: ORG_A, direction: "out", is_active: true },
      { id: PLAN_B, organization_id: ORG_B, direction: "out", is_active: true },
    ],
    financial_accounts: [
      { id: ACCOUNT_A, organization_id: ORG_A, currency: "BRL", is_active: true, ...conta },
    ],
    erp_tax_obligations: vinculado
      ? [{ organization_id: ORG_A, financial_entry_id: LANCAMENTO }]
      : [],
  };
  function from(tabela: string) {
    const registros = tabelas[tabela];
    if (!registros) throw new Error("Tabela inesperada: " + tabela);
    const filtros: Array<[string, unknown]> = [];
    let campos = "*";
    let mudancas: Registro | undefined;
    let excluir = false;

    // Reavalia os filtros ao gravar. Cada leitura devolve uma cópia, como o PostgREST.
    const executar = () => {
      if ((falhaConta && tabela === "financial_accounts") || (falhaGravacao && (mudancas || excluir))) {
        return { data: null, error: { message: "detalhe privado" } };
      }
      if (mudancas || excluir) antesDeGravar?.(linha);
      const linhas = registros.filter((r) => filtros.every(([campo, valor]) => r[campo] === valor));
      if (mudancas && linhas.length) {
        h.writes.push({ op: "update", payload: mudancas });
        for (const r of linhas) Object.assign(r, mudancas);
      }
      if (excluir && linhas.length) {
        for (const r of linhas) {
          h.writes.push({ op: "delete", payload: { id: r.id } });
          registros.splice(registros.indexOf(r), 1);
        }
      }
      return {
        data: linhas.map((r) =>
          campos === "*"
            ? { ...r }
            : Object.fromEntries(campos.split(",").map((n) => [n.trim(), r[n.trim()]])),
        ),
        error: null,
      };
    };
    const unica = async () => {
      const { data, error } = executar();
      return { data: data?.[0] ?? null, error };
    };
    const consulta = {
      select: (colunas = "*") => {
        campos = colunas;
        return consulta;
      },
      eq: (campo: string, valor: unknown) => {
        filtros.push([campo, valor]);
        return consulta;
      },
      limit: () => consulta,
      update: (valores: Registro) => {
        mudancas = valores;
        return consulta;
      },
      delete: () => {
        excluir = true;
        return consulta;
      },
      maybeSingle: unica,
      single: unica,
      then: (resolver: (r: ReturnType<typeof executar>) => void) => resolver(executar()),
    };
    return consulta;
  }
  const contexto = makeCtx({ from });
  const chamar = async (dados: Registro = { settle: true }) =>
    (await crmUpdateOrSettleFinancialEntry.handler(
      { entry_id: LANCAMENTO, ...dados },
      contexto,
    )) as Registro;
  const apagar = async () =>
    (await crmDeleteFinancialEntry.handler({ entry_id: LANCAMENTO }, contexto)) as Registro;
  return { chamar, apagar, linha };
}

describe("crm_update_or_settle_financial_entry · conta e concorrência", () => {
  it.each([
    { direction: "in", plano: PLAN_A },
    { direction: "out", plano: PLAN_B },
  ])("não baixa nem edita se o plano for incompatível com $direction", async ({ direction, plano }) => {
    const { chamar, linha } = caixaDeTeste({ lancamento: { direction } });
    const antes = { ...linha };
    expect((await chamar({ account_plan_id: plano, settle: true })).error).toBeTruthy();
    expect(linha).toEqual(antes);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([PLAN_A, null])("permite corrigir uma classificação histórica com %s", async plano => {
    const { chamar, linha } = caixaDeTeste({ lancamento: { account_plan_id: PLAN_B } });
    expect((await chamar({ account_plan_id: plano })).error).toBeUndefined();
    expect(linha.account_plan_id).toBe(plano);
    expect(linha.status).toBe("pending");
    expect(h.writes).toHaveLength(1);
  });

  it.each([
    ["moeda divergente", { currency: "USD" }],
    ["conta arquivada", { is_active: false }],
    ["conta de outra organização", { organization_id: ORG_B }],
    ["conta inexistente", { id: ACCOUNT_B }],
  ] as const)("recusa %s sem salvar uma edição parcial", async (_, conta) => {
    const { chamar, linha } = caixaDeTeste({ conta });
    const antes = { ...linha };
    const resposta = await chamar({ settle: true, amount_cents: 3200 });
    expect(resposta.error).toBeTruthy();
    expect(linha).toEqual(antes);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("interrompe a baixa ao falhar a consulta da conta sem expor detalhes", async () => {
    const { chamar } = caixaDeTeste({ falhaConta: true });
    const resposta = await chamar();
    expect(resposta.error).toBeTruthy();
    expect(resposta.error).not.toContain("detalhe privado");
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("preserva a regra que direciona obrigações vinculadas para Operações", async () => {
    const { chamar } = caixaDeTeste({ vinculado: true });
    expect((await chamar()).error).toMatch(/obriga/i);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("não registra sucesso nem alteração parcial quando a gravação falha", async () => {
    const { chamar, linha } = caixaDeTeste({ falhaGravacao: true });
    const antes = { ...linha };
    const resposta = await chamar({ settle: true, description: "Materiais revisados" });
    expect(resposta.error).toBeTruthy();
    expect(resposta.error).not.toContain("detalhe privado");
    expect(linha).toEqual(antes);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("um lançamento de outra empresa não é tratado como lançamento da sessão", async () => {
    const { chamar } = caixaDeTeste({ lancamento: { organization_id: ORG_B } });
    expect((await chamar()).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("usa a moeda histórica da linha e grava edição e baixa em uma só operação", async () => {
    const { chamar, linha } = caixaDeTeste({
      conta: { currency: "USD" },
      lancamento: { currency: "USD" },
    });
    const resposta = await chamar({ settle: true, amount_cents: 4500 });
    expect(resposta).toMatchObject({
      settled: true,
      already_paid: false,
      entry: { id: LANCAMENTO, amount_cents: 4500, currency: "USD", status: "paid" },
    });
    expect(linha.paid_at).toEqual(expect.any(String));
    expect(h.writes).toHaveLength(1);
    expect(h.audit).toHaveBeenCalledTimes(2);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "financeiro.lancamento_pago",
        metadata: { amount_cents: 4500, direction: "out" },
      }),
    );
  });

  it("mantém a primeira baixa em chamadas concorrentes e em repetição posterior", async () => {
    const { chamar, linha } = caixaDeTeste();
    const respostas = await Promise.all([chamar(), chamar()]);
    expect(respostas.filter((r) => r.settled)).toHaveLength(1);
    expect(respostas.some((r) => r.error || r.already_paid)).toBe(true);
    const pagoEm = linha.paid_at;
    expect(await chamar()).toMatchObject({ settled: false, already_paid: true });
    expect(linha.paid_at).toBe(pagoEm);
    expect(h.writes).toHaveLength(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["conta", { account_id: ACCOUNT_B }],
    ["moeda", { currency: "USD" }],
    ["valor", { amount_cents: 9000 }],
    ["direção", { direction: "in" }],
    ["versão", { updated_at: "2026-12-23T00:00:00.000Z" }],
  ] as const)("recusa a baixa após alteração concorrente de %s", async (_, mudanca) => {
    const { chamar, linha } = caixaDeTeste({
      antesDeGravar: (registro) => Object.assign(registro, mudanca),
    });
    const resposta = await chamar();
    expect(resposta.error).toBeTruthy();
    expect(linha.status).toBe("pending");
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("não bloqueia a classificação de um pago com a conta já inativa", async () => {
    const { chamar } = caixaDeTeste({
      conta: { is_active: false },
      lancamento: { status: "paid", paid_at: "2026-12-22T10:00:00.000Z" },
    });
    expect(await chamar({ due_date: "2026-12-29" })).toMatchObject({
      entry: { status: "paid", due_date: "2026-12-29" },
      settled: false,
      already_paid: false,
    });
    expect(h.writes).toHaveLength(1);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("recusa a baixa de um lançamento recorrente com moeda divergente", async () => {
    const { chamar } = caixaDeTeste({
      lancamento: { origin: "recurring" },
      conta: { currency: "USD" },
    });
    expect((await chamar()).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("crm_delete_financial_entry · remoção confirmada", () => {
  it.each([
    ["conta", { account_id: ACCOUNT_B }],
    ["moeda", { currency: "USD" }],
    ["valor", { amount_cents: 9000 }],
    ["direção", { direction: "in" }],
    ["estado", { status: "paid" }],
    ["origem", { origin: "recurring" }],
    ["versão", { updated_at: "2026-12-23T00:00:00.000Z" }],
  ] as const)("preserva o lançamento após mudança concorrente de %s", async (_, mudanca) => {
    const { apagar } = caixaDeTeste({
      antesDeGravar: (registro) => Object.assign(registro, mudanca),
    });
    expect((await apagar()).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("confirma e audita uma única remoção quando duas solicitações chegam juntas", async () => {
    const { apagar } = caixaDeTeste();
    const respostas = await Promise.all([apagar(), apagar()]);
    expect(respostas.filter((r) => r.removed)).toHaveLength(1);
    expect(respostas.filter((r) => r.error)).toHaveLength(1);
    expect(h.writes).toEqual([{ op: "delete", payload: { id: LANCAMENTO } }]);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "financeiro.lancamento_removido",
        resourceId: LANCAMENTO,
        organizationId: ORG_A,
        metadata: { amount_cents: 12593 },
      }),
    );
  });

  it("não remove lançamento vinculado à obrigação", async () => {
    const { apagar } = caixaDeTeste({ vinculado: true });
    expect((await apagar()).error).toMatch(/obriga/i);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("omite a mensagem interna de falha e não confirma nem audita uma remoção frustrada", async () => {
    const { apagar } = caixaDeTeste({ falhaGravacao: true });
    const resposta = await apagar();
    expect(resposta.error).toBeTruthy();
    expect(resposta.error).not.toContain("detalhe privado");
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("Maestro · orçamento mensal no resumo executivo", () => {
  const planoDespesa = "55555555-5555-4555-8555-555555555553";
  const julho = "2027-07-01";
  const agosto = "2027-08-01";
  const meta = (id: string, currency: string, period_month = julho, account_plan_id = PLAN_A) => ({
    id, organization_id: ORG_A, account_plan_id, period_month, currency, budget_cents: 10000,
  });
  const pago = {
    organization_id: ORG_A, account_plan_id: PLAN_A, currency: "BRL",
    entry_date: "2027-07-10", direction: "in", status: "paid",
  };
  type Linha = Record<string, unknown>;
  type Opcoes = {
    contas?: Linha[];
    planos?: Linha[];
    metas?: Linha[];
    movimentos?: Linha[];
    incompleta?: string;
    semContagem?: boolean;
    pagina?: number;
    regime?: "competencia" | "caixa";
    de?: string;
    ate?: string;
  };

  async function resumo(opcoes: Opcoes = {}) {
    const tabelas: Record<string, Linha[]> = {
      financial_accounts: opcoes.contas ?? [],
      account_plans: opcoes.planos ?? [
        { organization_id: ORG_A, id: PLAN_A, direction: "in" },
        { organization_id: ORG_A, id: planoDespesa, direction: "out" },
      ],
      financial_entries: opcoes.movimentos ?? [{ ...pago, id: "entrada", amount_cents: 13500 }],
      financial_budgets: opcoes.metas ?? [meta("julho", "BRL")],
    };
    const banco = {
      rpc: async () => ({ data: null, error: null }),
      from(tabela: string) {
        let linhas = tabelas[tabela] ?? [];
        let exata = false;
        const ler = (dados: Linha[]) => ({
          data: dados, error: null,
          count: !exata || opcoes.semContagem ? null : linhas.length + Number(opcoes.incompleta === tabela),
        });
        return {
          select(_campos: string, opts?: { count?: string }) { exata = opts?.count === "exact"; return this; },
          eq(k: string, v: string) { linhas = linhas.filter((l) => l[k] === v); return this; },
          gte(k: string, v: string) { linhas = linhas.filter((l) => String(l[k]) >= v); return this; },
          lte(k: string, v: string) { linhas = linhas.filter((l) => String(l[k]) <= v); return this; },
          order(k: string) { expect(k).toBe("id"); return this; },
          range(inicio: number, fim: number) {
            return Promise.resolve(ler(linhas.slice(inicio, Math.min(fim + 1, inicio + (opcoes.pagina ?? 500)))));
          },
          limit(n: number) { return Promise.resolve(ler(linhas.slice(0, n))); },
          then(resolve: (valor: unknown) => void) { resolve(ler(linhas)); },
        };
      },
    };
    return crmGetFinancialExecutiveSummary.handler({
      from_date: opcoes.de ?? julho, to_date: opcoes.ate ?? "2027-07-31", regime: opcoes.regime ?? "competencia",
    }, makeCtx(banco));
  }

  const contaBRL = {
    id: ACCOUNT_A, organization_id: ORG_A, is_active: true, currency: "BRL", opening_balance_cents: 0,
  };

  it("mantém a baixa histórica de US$ 10 em dólar sem somá-la ao saldo em reais", async () => {
    const resultado = await resumo({
      contas: [contaBRL],
      movimentos: [{ ...pago, id: "legado", account_id: ACCOUNT_A, currency: "USD", amount_cents: 1000 }],
      metas: [meta("julho-usd", "USD")],
    });
    expect(resultado).toMatchObject({
      accounts: [{ id: ACCOUNT_A, currency: "BRL", current_balance_cents: 0 }],
      by_currency: { USD: { receitas_realizadas_cents: 1000, saldo_liquido_realizado_cents: 1000 } },
      budget_execution: [{ currency: "USD", realized_cents: 1000 }],
    });
    expect(h.writes).toHaveLength(0);
  });

  it("soma ao saldo inicial só as baixas da própria conta e moeda, inclusive anteriores ao período", async () => {
    const resultado = await resumo({
      pagina: 1,
      contas: [
        { ...contaBRL, opening_balance_cents: 300 },
        { ...contaBRL, id: ACCOUNT_EXTRA, currency: "USD", opening_balance_cents: 500 },
        { ...contaBRL, id: ACCOUNT_B, organization_id: ORG_B },
      ],
      movimentos: [
        { ...pago, id: "1", account_id: ACCOUNT_A, entry_date: "2027-06-30", amount_cents: 750 },
        { ...pago, id: "2", account_id: ACCOUNT_A, direction: "out", amount_cents: 50 },
        { ...pago, id: "3", account_id: ACCOUNT_EXTRA, currency: "USD", amount_cents: 1200 },
        { ...pago, id: "4", account_id: ACCOUNT_EXTRA, direction: "out", amount_cents: 700 },
        { ...pago, id: "5", account_id: ACCOUNT_A, status: "pending", amount_cents: 1500 },
        { ...pago, id: "6", account_id: ACCOUNT_A, organization_id: ORG_B, amount_cents: 9000 },
      ],
    });
    expect(resultado).toMatchObject({
      accounts: [
        { id: ACCOUNT_A, currency: "BRL", current_balance_cents: 1000 },
        { id: ACCOUNT_EXTRA, currency: "USD", current_balance_cents: 1700 },
      ],
      by_currency: {
        BRL: { despesas_pagas_cents: 750, a_receber_cents: 1500, receitas_realizadas_cents: 0 },
        USD: { receitas_realizadas_cents: 1200 },
      },
    });
  });

  it("não presume reais quando falta a moeda da conta ou da baixa sem plano", async () => {
    expect(await resumo({ contas: [{ ...contaBRL, currency: null }] }))
      .toMatchObject({ error: expect.stringMatching(/moeda/i) });
    expect(await resumo({
      contas: [contaBRL],
      movimentos: [{ ...pago, id: "1", account_id: ACCOUNT_A, amount_cents: 100, currency: null, account_plan_id: null }],
    })).toMatchObject({ error: expect.stringMatching(/moeda/i) });
  });

  it("separa moedas, planos e empresas mesmo com páginas de uma linha", async () => {
    const resultado = await resumo({
      pagina: 1,
      movimentos: [
        { ...pago, id: "1", amount_cents: 8500 },
        { ...pago, id: "2", amount_cents: 3500 },
        { ...pago, id: "3", amount_cents: 4100, currency: "USD" },
        { ...pago, id: "4", amount_cents: 9100, direction: "out", account_plan_id: planoDespesa },
        { ...pago, id: "5", amount_cents: 1200, organization_id: ORG_B },
      ],
      metas: [
        meta("A", "BRL"), meta("B", "USD"), meta("C", "EUR"),
        meta("D", "BRL", julho, planoDespesa), { ...meta("E", "BRL"), organization_id: ORG_B },
      ],
    });
    expect(resultado).toMatchObject({
      budget_execution: [
        { currency: "BRL", realized_cents: 12000, execucao: { percentual: 120, diferenca_cents: 2000, faixa: "meta_batida" } },
        { currency: "USD", realized_cents: 4100, execucao: { percentual: 41, diferenca_cents: -5900, faixa: "abaixo_da_meta" } },
        { currency: "EUR", realized_cents: 0, execucao: { faixa: "abaixo_da_meta" } },
        { account_plan_id: planoDespesa, realized_cents: 9100, execucao: { faixa: "atencao", diferenca_cents: 900 } },
      ],
    });
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each(["caixa", "competencia"] as const)("respeita as competências parciais sem mudar o regime %s da DRE", async (regime) => {
    const resultado = await resumo({
      de: "2027-07-15", ate: "2027-08-05", regime,
      metas: [meta("A", "BRL"), meta("B", "BRL", agosto), meta("C", "BRL", "2027-09-01")],
      movimentos: [
        { ...pago, id: "1", amount_cents: 3100, competence_date: "2027-07-15", paid_at: "2027-08-12T12:00:00Z" },
        { ...pago, id: "2", amount_cents: 700, competence_date: "2027-07-31", status: "pending" },
        { ...pago, id: "3", amount_cents: 1200, entry_date: "2027-08-05" },
        { ...pago, id: "4", amount_cents: 1000, competence_date: "2027-08-06" },
        { ...pago, id: "5", amount_cents: 3000, competence_date: "2027-07-14" },
      ],
    });
    expect(resultado).toMatchObject({
      period: { regime },
      budget_execution: [
        { period_month: julho, realized_cents: 3800 },
        { period_month: agosto, realized_cents: 1200 },
      ],
      by_currency: { BRL: { dre_por_grupo: [{ total_cents: regime === "caixa" ? 1200 : 5000 }] } },
    });
  });

  it.each([
    { caso: "plano ausente", planos: [] },
    { caso: "sem direção", planos: [{ organization_id: ORG_A, id: PLAN_A }] },
    { caso: "direção desconhecida", planos: [{ organization_id: ORG_A, id: PLAN_A, direction: "desconhecida" }] },
  ])("não presume despesa diante de $caso", async ({ planos }) => {
    expect(await resumo({ planos })).toMatchObject({ error: expect.stringMatching(/plano/i) });
  });

  it("não compara moedas desconhecidas como se fossem reais", async () => {
    expect(await resumo({ metas: [{ ...meta("A", "USD"), currency: null }] }))
      .toMatchObject({ error: expect.stringMatching(/moeda/i) });
    expect(await resumo({ movimentos: [{ ...pago, id: "entrada", amount_cents: 4100, currency: null }] }))
      .toMatchObject({ error: expect.stringMatching(/moeda/i) });
  });

  it.each(["financial_entries", "financial_budgets", "financial_accounts", "account_plans"])(
    "não divulga totais parciais se a consulta de %s está incompleta", async (incompleta) => {
      expect(await resumo({ incompleta })).toMatchObject({ error: expect.any(String) });
    },
  );

  it("recusa contagem ausente, mas permite todos os conjuntos vazios confirmados", async () => {
    expect(await resumo({ semContagem: true })).toMatchObject({ error: expect.any(String) });
    expect(await resumo({ movimentos: [], planos: [], metas: [] })).toMatchObject({
      budget_execution: [], by_currency: {}, accounts: [],
    });
  });
});

describe("Maestro · moeda de recorrências, orçamento e caixa", () => {
  const modelo = {
    entity: "recurring_entry",
    name: "Serviço mensal",
    direction: "out",
    account_id: ACCOUNT_A,
    amount_cents: 3500,
    day_of_month: 8,
  } as const;
  const meta = {
    entity: "budget",
    period_month: "2026-12",
    account_plan_id: PLAN_A,
    budget_cents: 17000,
  } as const;
  type Opcoes = Parameters<typeof createFakeSupabase>[0];
  const catalogo = async (
    dados: Parameters<typeof crmManageFinancialAccountsAndBudgets.handler>[0],
    opcoes?: Opcoes,
  ) =>
    (await crmManageFinancialAccountsAndBudgets.handler(
      dados,
      makeCtx(createFakeSupabase(opcoes)),
    )) as Registro;
  const avulso = async (opcoes: Opcoes, account_id?: string, payment_method_id?: string, paid = false) =>
    (await crmCreateFinancialEntry.handler(
      { type: "out", amount_cents: 1030, description: "Material", paid, account_id, payment_method_id },
      makeCtx(createFakeSupabase(opcoes)),
    )) as Registro;

  const comPlano = async (opcoes: Opcoes, plano = PLAN_A) =>
    (await crmCreateFinancialEntry.handler(
      { type: "out", amount_cents: 1030, description: "Material", paid: false, account_plan_id: plano },
      makeCtx(createFakeSupabase(opcoes)),
    )) as Registro;

  it.each([
    { dados: { direcaoPlano: "in" }, plano: PLAN_A },
    { dados: { direcaoPlano: "out", planoAtivo: false }, plano: PLAN_A },
    { dados: { direcaoPlano: "out" }, plano: PLAN_B },
  ])("plano inválido não cria nem conta automática nem lançamento ou molde", async ({ dados, plano }) => {
    expect((await comPlano({ ...dados, ativa: false }, plano)).error).toBeTruthy();
    expect((await catalogo({ ...modelo, account_plan_id: plano }, dados)).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("classifica uma saída com plano de saída da empresa", async () => {
    expect((await comPlano({ direcaoPlano: "out" })).error).toBeUndefined();
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]?.payload).toMatchObject({ direction: "out", account_plan_id: PLAN_A, amount_cents: 1030 });
  });

  it("não inverte a direção do molde nem o reativa com plano incompatível", async () => {
    const dados = { entity: "recurring_entry", id: MOLD } as const;
    expect((await catalogo({ ...dados, direction: "out" }, { moldeComPlano: true })).error).toBeTruthy();
    expect((await catalogo({ ...dados, is_active: true }, { moldeComPlano: true, planoAtivo: false })).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
    expect((await catalogo({ ...dados, direction: "out", account_plan_id: null }, { moldeComPlano: true })).action).toBe("updated");
    expect(h.writes[0]?.payload).toMatchObject({ direction: "out", account_plan_id: null });
  });

  it("protege a direção do plano já referenciado pelo gateway", async () => {
    const resposta = await catalogo({ entity: "account_plan", id: PLAN_A, direction: "out" });
    expect(resposta.error).toMatch(/já está em uso/);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("grava a moeda e a autoria do molde válido", async () => {
    expect(await catalogo(modelo, { moeda: "USD", moedaConta: "USD" })).toMatchObject({
      action: "created",
      item: { currency: "USD", account_id: ACCOUNT_A, created_by_user_id: USER_ID },
    });
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "financeiro.catalogo_criado",
        organizationId: ORG_A,
        metadata: { tipo: "recorrencias" },
      }),
    );
  });

  it.each([
    ["inativa", { ativa: false }],
    ["de outra moeda", { moedaConta: "USD" }],
  ] as const)("recusa novo molde com conta %s", async (_, opcoes) => {
    expect((await catalogo(modelo, opcoes)).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([
    ["reativação", { is_active: true }],
    ["troca da conta", { account_id: ACCOUNT_A }],
  ] as const)("a %s respeita a moeda original do molde", async (_, dados) => {
    const pedido = { entity: "recurring_entry", id: MOLD, ...dados } as const;
    expect((await catalogo(pedido, { moedaMolde: "USD" })).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
    expect((await catalogo(pedido, { moeda: "USD" })).action).toBe("updated");
    expect(h.writes[0]?.payload).not.toHaveProperty("currency");
  });

  it("permite pausar um molde legado com conta incompatível", async () => {
    const pausa = { entity: "recurring_entry", id: MOLD, is_active: false } as const;
    expect((await catalogo(pausa, { ativa: false })).action).toBe("updated");
    expect(h.writes[0]?.payload.is_active).toBe(false);
  });

  it.each([modelo, meta, { entity: "account", name: "Reserva" }] as const)(
    "sem confirmação da moeda não grava $entity",
    async (dados) => {
      expect((await catalogo(dados, { falhaMoeda: true })).error).toBeTruthy();
      expect(h.writes).toHaveLength(0);
      expect(h.audit).not.toHaveBeenCalled();
    },
  );

  it("mantém a moeda confirmada no orçamento e o registro de auditoria", async () => {
    expect(await catalogo(meta, { moeda: "USD" })).toMatchObject({
      action: "upserted",
      budget: { currency: "USD", budget_cents: meta.budget_cents },
    });
    expect(h.upsert).toHaveBeenCalledTimes(1);
    expect(h.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        organization_id: ORG_A,
        account_plan_id: PLAN_A,
        period_month: "2026-12-01",
        currency: "USD",
      }),
      { onConflict: "organization_id,account_plan_id,period_month,currency" },
    );
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "financeiro.orcamento_definido" }),
    );
  });

  it.each([
    ["falha na consulta das contas", { falhaListagem: true }],
    ["moeda não confirmada", { ativa: false, falhaMoeda: true }],
  ] as const)("não cria caixa automático com %s", async (_, opcoes) => {
    expect((await avulso(opcoes)).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("a primeira conta automática e o lançamento recebem a mesma moeda confirmada", async () => {
    expect(await avulso({ moeda: "USD", ativa: false })).toMatchObject({
      entry: { currency: "USD", amount_cents: 1030 },
    });
    expect(h.writes.map((w) => w.payload.currency)).toEqual(["USD", "USD"]);
  });

  it.each([
    ["conta explícita", ACCOUNT_A, undefined],
    ["forma de pagamento", undefined, METHOD_A],
    ["conta escolhida automaticamente", undefined, undefined],
  ] as const)("não cria uma baixa em outra moeda com %s", async (_, conta, forma) => {
    expect((await avulso({ moedaConta: "USD" }, conta, forma, true)).error).toMatch(/moeda/i);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("não ignora forma de pagamento vinculada a outra conta quando a conta é explícita", async () => {
    const opcoes = { moedaConta: "USD", extra: true };
    expect((await avulso(opcoes, ACCOUNT_EXTRA, METHOD_A)).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("não cria pendência se a moeda da organização não pode ser confirmada", async () => {
    expect((await avulso({ falhaMoeda: true }, ACCOUNT_A)).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("não cria caixa automático se a verificação de outras contas ativas falha", async () => {
    expect((await avulso({ ativa: false, falhaBuscaAtivas: true })).error).toBeTruthy();
    expect(h.writes).toHaveLength(0);
  });

  it("busca na moeda da organização antes de limitar a lista de contas", async () => {
    expect(await avulso({ moedaConta: "USD", extra: true, outras: 10 })).toMatchObject({
      entry: { currency: "BRL", account_id: ACCOUNT_EXTRA, status: "pending" },
    });
    expect(h.writes).toHaveLength(1);
  });

  it.each([
    ["conta explícita", ACCOUNT_A, undefined],
    ["forma de pagamento", undefined, METHOD_A],
  ] as const)("cria na moeda confirmada com %s", async (_, conta, forma) => {
    expect(await avulso({ moeda: "USD", moedaConta: "USD" }, conta, forma)).toMatchObject({
      entry: { currency: "USD", account_id: ACCOUNT_A, status: "pending" },
    });
    expect(h.writes).toHaveLength(1);
  });
});
