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

const VERSAO = "2026-10-10T12:00:00.123Z";

const h = vi.hoisted(() => ({
  encryptWebhookSecret: vi.fn(),
  falhaNaLista: "",
  acessoNegado: false,
  recibos: [] as Record<string, unknown>[],
  avisos: [] as Record<string, unknown>[],
  contagemAusente: false,
  consultaDeAvisos: vi.fn(),
  excluido: false,
  destino: { ativo: true, moeda: "BRL", plano: "in" },
  endpointAtivo: true,
  versaoNaEscrita: "",
  total: 9 as number | null,
  contador: 7,
  audit: vi.fn(async () => undefined),
  writes: [] as Array<{ op: "insert" | "update"; payload: Record<string, unknown> }>,
}));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: async () => null,
}));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => h.acessoNegado
    ? { ok: false, response: new Response(null, { status: 403 }) }
    : {
        ok: true,
        user: { id: USER_ID },
        org: { orgId: ORG_A, role: "manager" },
      },
}));
vi.mock("@/lib/webhooks/secrets", () => ({
  encryptWebhookSecret: h.encryptWebhookSecret,
}));
vi.mock("@/lib/audit", () => ({
  audit: h.audit,
}));

const ROWS: Record<string, Array<Record<string, unknown>>> = {
  payment_webhook_endpoints: [
    {
      id: ENDPOINT_A, organization_id: ORG_A, pipeline_id: PIPE_A, won_stage_id: STAGE_A,
      account_id: ACCOUNT_A, account_plan_id: PLAN_A, gateway_provider: "asaas", updated_at: VERSAO,
      is_active: true, events_processed: 7,
    },
    { id: PLAN_B, organization_id: ORG_B },
  ],
  financial_accounts: [{ id: ACCOUNT_A, organization_id: ORG_A, currency: "BRL", is_active: true }],
  account_plans: [
    { id: PLAN_A, organization_id: ORG_A, is_active: true, direction: "in" },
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
      let op: "select" | "insert" | "update" | "delete" = "select";
      let colunas = "";
      let excluirPendentes = false;
      const registros = table === "payment_webhook_receipts" ? h.recibos
        : table === "api_audit_log" ? h.avisos : ROWS[table] ?? [];
      let escopo: { campo: string; ids: string[] } | null = null;
      let limite: number | undefined;
      let exato = false;
      const elegiveis = () => registros.map((row) => {
        if (table === "financial_accounts") return { ...row, currency: h.destino.moeda, is_active: h.destino.ativo };
        if (table === "account_plans") return { ...row, direction: h.destino.plano, is_active: h.destino.plano !== "inativo" };
        if (table !== "payment_webhook_endpoints") return row;
        return {
          ...row, is_active: h.endpointAtivo, events_processed: h.contador,
          updated_at: op === "update" && h.versaoNaEscrita ? h.versaoNaEscrita : VERSAO,
          confirmados: colunas.includes("confirmados:payment_webhook_receipts(count)") && excluirPendentes &&
            filters.some(([k, v]) => k === "confirmados.organization_id" && v === ORG_A)
            ? [{ count: h.total }] : undefined,
        };
      }).filter((row: Record<string, unknown>) =>
        !(table === "payment_webhook_endpoints" && h.excluido) &&
        (!escopo || escopo.ids.includes(String(row[escopo.campo]))) &&
        filters.every(([k, v]) => k === "confirmados.organization_id" || row[k] === v),
      );
      let payload: Record<string, unknown> | null = null;

      const exec = () => {
        if (op === "insert" && payload) {
          h.writes.push({ op: "insert", payload });
          return {
            data: { id: ENDPOINT_A, path_token: String(payload.path_token ?? "ps_abc"), ...payload },
            error: null,
          };
        }
        const item = elegiveis()[0];
        if (op === "delete") {
          if (item && colunas === "id") h.excluido = true;
          return { data: h.excluido ? item ?? null : null, error: null };
        }
        if (op === "update" && payload && item) {
          h.writes.push({ op: "update", payload });
          return {
            data: { id: ENDPOINT_A, path_token: "ps_existing", ...payload },
            error: null,
          };
        }
        return { data: item ?? null, error: null };
      };

      const builder: Record<string, unknown> = {
        select: (campos: string, opts?: { count?: string }) => {
          colunas = campos;
          exato = opts?.count === "exact";
          return builder;
        },
        in: (campo: string, ids: string[]) => {
          escopo = { campo, ids };
          return builder;
        },
        delete: () => { op = "delete"; return builder; },
        not: (k: string, operador: string, valor: unknown) => {
          excluirPendentes = k === "confirmados.financial_entry_id" && operador === "is" && valor === null;
          return builder;
        },
        order: () => builder,
        limit: (n: number) => { limite = n; return builder; },
        then: (resolve: (value: unknown) => unknown) => {
          if (table === "api_audit_log") {
            h.consultaDeAvisos({ colunas, exato, escopo, limite, filters });
          }
          const linhas = elegiveis();
          return resolve(h.falhaNaLista === table
            ? { data: null, error: { message: "Falha simulada" } }
            : {
                data: linhas.slice(0, limite),
                count: exato && !h.contagemAusente ? linhas.length : null,
                error: null,
              });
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

import { DELETE, GET, PATCH, POST } from "@/app/api/v1/financeiro/payment-webhooks/route";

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
  h.falhaNaLista = "";
  h.acessoNegado = false;
  h.recibos = [];
  h.avisos = [];
  h.contagemAusente = false;
  h.consultaDeAvisos.mockReset();
  h.destino = { ativo: true, moeda: "BRL", plano: "in" };
  h.excluido = false;
  h.endpointAtivo = true;
  h.versaoNaEscrita = "";
  h.total = 9;
  h.contador = 7;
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

describe("edição parcial pelo cliente de pagamento", () => {
  const editar = { id: ENDPOINT_A, name: "Exemplo", accountId: ACCOUNT_A };
  it("preserva campos omitidos em uma pausa", async () => {
    expect((await postReq({ ...editar, isActive: false })).status).toBe(200);
    expect(h.writes[0]?.payload).toEqual({
      name: editar.name, account_id: ACCOUNT_A, is_active: false, updated_at: expect.any(String),
    });
  });
  it("limpa vínculos apenas se o cliente pedir", async () => {
    expect((await postReq({
      ...editar, accountPlanId: null, pipelineId: null, wonStageId: null, welcomeTemplate: "",
    })).status).toBe(200);
    expect(h.writes[0]?.payload).toMatchObject({
      account_plan_id: null, pipeline_id: null, won_stage_id: null, welcome_template: "",
    });
    expect(h.writes[0]?.payload).not.toHaveProperty("is_active");
  });
  it.each([{ pipelineId: PIPE_A2 }, { wonStageId: STAGE_A_OTHER_PIPE }])(
    "recusa referência incompatível com o campo preservado %j", async (parcial) => {
      expect((await postReq({ ...editar, ...parcial })).status).toBe(422);
      expect(h.writes).toHaveLength(0);
    },
  );
});

describe("listagem de pagamentos", () => {
  const ler = () => GET(new NextRequest("http://localhost/api/v1/financeiro/payment-webhooks"));
  it.each(["payment_webhook_receipts", "financial_accounts", "crm_pipelines", "crm_stages"])(
    "não anuncia lista vazia se falhar %s", async (tabela) => {
      h.falhaNaLista = tabela;
      expect((await ler()).status).toBe(500);
      expect(h.writes).toHaveLength(0);
    },
  );
  it("mantém a resposta sem recibos quando a consulta está disponível", async () => {
    const res = await ler();
    expect(res.status).toBe(200);
    expect((await res.json()).data.recentReceipts).toEqual([]);
    expect(h.writes).toHaveLength(0);
  });
});

describe("avisos históricos do vínculo ao receber", () => {
  const ler = () => GET(new NextRequest("http://localhost/api/v1/financeiro/payment-webhooks"));
  const ENTRADA_1 = "a1111111-1111-4111-8111-111111111111";
  const ENTRADA_2 = "a2222222-2222-4222-8222-222222222222";
  const ENTRADA_FORA = "b1111111-1111-4111-8111-111111111111";
  const recibo = { id: "r1", organization_id: ORG_A, financial_entry_id: ENTRADA_1, currency: "USD" };
  const aviso = {
    resource_id: ENTRADA_1, action: "financeiro.payment_webhook_settled",
    resource_type: "financial_entry", organization_id: ORG_A,
    "metadata->>crm_status": "conferir", metadata: { nota: "texto que não deve sair" },
  };

  it("só sinaliza a baixa desta empresa, sem carregar metadados ou alterar a moeda", async () => {
    h.recibos = [
      recibo, { ...recibo, id: "r2", financial_entry_id: ENTRADA_2 },
      { ...recibo, id: "r3", financial_entry_id: null },
      { ...recibo, id: "r4", organization_id: ORG_B, financial_entry_id: ENTRADA_FORA },
    ];
    const outro = { ...aviso, resource_id: ENTRADA_2 };
    h.avisos = [
      aviso, { ...outro, organization_id: ORG_B }, { ...outro, action: "outra" },
      { ...outro, resource_type: "outro" }, { ...outro, "metadata->>crm_status": "ganho" },
      { ...outro, resource_id: ENTRADA_FORA },
    ];
    const res = await ler();
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(h.consultaDeAvisos).toHaveBeenCalledWith(expect.objectContaining({
      colunas: "resource_id", exato: true, limite: 2,
      escopo: { campo: "resource_id", ids: [ENTRADA_1, ENTRADA_2] },
    }));
    expect(data.recentReceipts).toEqual([
      { ...recibo, crm_status: "conferir" }, h.recibos[1], h.recibos[2],
    ]);
    expect(JSON.stringify(data)).not.toContain("texto que não deve sair");
    expect(data).not.toHaveProperty("crmReviewUnavailable");
    expect(h.writes).toHaveLength(0);
  });

  it.each(["erro", "sem total", "parcial", "duplicado"])(
    "mantém os recibos e avisa sobre falta de confirmação em caso de %s", async (cenario) => {
      h.recibos = [recibo];
      h.avisos = [aviso];
      if (cenario === "erro") h.falhaNaLista = "api_audit_log";
      if (cenario === "sem total") h.contagemAusente = true;
      if (cenario === "parcial") h.avisos.push(aviso);
      if (cenario === "duplicado") h.recibos.push({ ...recibo, id: "outro" });
      const res = await ler();
      expect(res.status).toBe(200);
      expect((await res.json()).data).toMatchObject({
        recentReceipts: h.recibos, crmReviewUnavailable: true,
      });
      expect(h.writes).toHaveLength(0);
    },
  );

  it("sem evidência não inventa um desfecho para recibos legados", async () => {
    h.recibos = [recibo];
    const { data } = await (await ler()).json();
    expect(data.recentReceipts).toEqual([recibo]);
    expect(data).not.toHaveProperty("crmReviewUnavailable");
  });

  it("não consulta auditoria sem lançamento vinculado ou com acesso recusado", async () => {
    h.recibos = [{ ...recibo, financial_entry_id: null }];
    expect((await ler()).status).toBe(200);
    h.recibos = [recibo];
    h.acessoNegado = true;
    expect((await ler()).status).toBe(403);
    expect(h.consultaDeAvisos).not.toHaveBeenCalled();
  });
});

it("aceita cadastro sem mensagem quando o cliente envia a string vazia do formulário", async () => {
  const res = await postReq({
    name: "Teste", gatewayProvider: "generic", accountId: ACCOUNT_A,
    sendWelcomeWhatsapp: false, welcomeTemplate: "",
  });
  expect(res.status).toBe(200);
  expect(h.writes[0]?.payload).toMatchObject({
    gateway_provider: "generic", send_welcome_whatsapp: false, welcome_template: "",
  });
});

describe("conta e categoria de recebimento", () => {
  const cadastro = { name: "Simulação", accountId: ACCOUNT_A, accountPlanId: PLAN_A };

  it.each(["asaas", "pagseguro"])("recusa conta USD em %s", async (gatewayProvider) => {
    h.destino.moeda = "USD";
    expect((await postReq({ ...cadastro, gatewayProvider })).status).toBe(422);
    expect(h.writes).toHaveLength(0);
  });

  it.each(["generic", "mercadopago", "stripe"])("preserva conta USD em %s", async (gatewayProvider) => {
    h.destino.moeda = "USD";
    expect((await postReq({ ...cadastro, gatewayProvider })).status).toBe(200);
    expect(h.writes[0]?.payload.account_id).toBe(ACCOUNT_A);
  });

  it.each([
    { ativo: false }, { moeda: "XYZ" }, { plano: "out" }, { plano: "inativo" },
  ])("não aceita um destino inválido %j na criação ou reativação", async (alteracao) => {
    Object.assign(h.destino, alteracao);
    expect((await postReq(cadastro)).status).toBe(422);
    // A etapa e o plano omitidos continuam sendo os do cadastro.
    expect((await postReq({ name: "Simulação", id: ENDPOINT_A, accountId: ACCOUNT_A, isActive: true })).status).toBe(422);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("ativação por versão", () => {
  const alterar = (extras: Record<string, unknown> = {}) => PATCH(
    new NextRequest("http://localhost/api/v1/financeiro/payment-webhooks", {
      method: "PATCH",
      body: JSON.stringify({ id: ENDPOINT_A, isActive: false, updatedAt: VERSAO, ...extras }),
    }),
  );

  it("pausa mesmo sem conta ativa, preservando plano, conta, mensagens e funil", async () => {
    h.destino.ativo = false;
    h.destino.plano = "out";
    const pausa = await alterar();
    expect(pausa.status).toBe(200);
    expect((await pausa.json()).data).toEqual({ id: ENDPOINT_A, is_active: false });
    expect(h.writes).toEqual([{ op: "update", payload: { is_active: false, updated_at: expect.any(String) } }]);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      actorUserId: USER_ID, organizationId: ORG_A, resourceId: ENDPOINT_A,
      metadata: { gateway_provider: "asaas", account_id: ACCOUNT_A, is_active: false },
    }));
  });

  it("recusa cadastro extra no comando de pausa", async () => {
    expect((await alterar({ accountId: ACCOUNT_A })).status).toBe(422);
    expect(h.writes).toHaveLength(0);
  });

  it("recusa a aba desatualizada antes da leitura ou em disputa durante a escrita", async () => {
    const anterior = "2026-10-10T10:00:00.000Z";
    expect((await alterar({ updatedAt: anterior })).status).toBe(409);
    h.versaoNaEscrita = anterior;
    expect((await alterar()).status).toBe(409);
    expect(h.writes).toHaveLength(0);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("só reativa uma conta compatível na empresa", async () => {
    h.endpointAtivo = false;
    h.destino.moeda = "USD";
    expect((await alterar({ isActive: true })).status).toBe(422);
    h.destino.moeda = "BRL";
    expect((await alterar({ isActive: true })).status).toBe(200);
    expect(h.writes).toHaveLength(1);
  });
});

describe("recibo da exclusão", () => {
  const remover = (id: string) => DELETE(new NextRequest(
    "http://localhost/api/v1/financeiro/payment-webhooks?id=" + id, { method: "DELETE" },
  ));

  it("confirma uma única vez e oculta a distinção entre ID de fora e inexistente", async () => {
    const fora = await remover(PLAN_B);
    expect(fora.status).toBe(404);
    expect(h.audit).not.toHaveBeenCalled();
    const primeira = await remover(ENDPOINT_A);
    expect((await primeira.json()).data).toEqual({ id: ENDPOINT_A, deleted: true });
    const segunda = await remover(ENDPOINT_A);
    expect(segunda.status).toBe(404);
    expect((await segunda.json()).error.code).toBe((await fora.json()).error.code);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "financeiro.payment_webhook_deleted",
      actorUserId: USER_ID, organizationId: ORG_A, resourceId: ENDPOINT_A,
      metadata: { deleted: true },
    }));
  });
});

describe("contagem completa do caixa", () => {
  const ler = () => GET(new NextRequest("http://localhost/api/v1/financeiro/payment-webhooks"));

  it.each([[7, 39, 39], [50, 4, 50], [0, 0, 0]])(
    "mostra o histórico sem limitar aos últimos 20 nem reduzir o legado (%i, %i)", async (anterior, total, esperado) => {
      h.contador = anterior;
      h.total = total;
      const res = await ler();
      expect(res.status).toBe(200);
      const { data } = await res.json();
      expect(data.endpoints[0].events_processed).toBe(esperado);
      expect(data.endpoints[0]).not.toHaveProperty("confirmados");
      expect(data.recentReceipts).toEqual([]);
    },
  );

  it("contagem ausente não vira zero", async () => {
    h.total = null;
    expect((await ler()).status).toBe(500);
  });
});
