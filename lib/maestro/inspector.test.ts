import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockResolveCandidates, mockRunGenerateObject, mockRegistrarChamada } = vi.hoisted(() => ({
  mockResolveCandidates: vi.fn(),
  mockRunGenerateObject: vi.fn(),
  mockRegistrarChamada: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./provision-squad", () => ({
  ehErroDeCredencialOuIndisponibilidadeLlm: () => false,
  resolveMaestroModelCandidatesForOrg: mockResolveCandidates,
  runMaestroGenerateObject: mockRunGenerateObject,
}));

vi.mock("@/lib/ai/usage/registrar-chamada", () => ({
  registrarChamadaDeIa: mockRegistrarChamada,
}));

vi.mock("@/lib/ai/runtime/cost", () => ({
  computeCostCents: vi.fn().mockResolvedValue(1),
}));

import { inspectMissionExecution, runDeterministicReceiptAudit } from "./inspector";
import type { MaestroMissionStepRow } from "./types";

function criarPasso(overrides: Partial<MaestroMissionStepRow> = {}): MaestroMissionStepRow {
  const agora = new Date().toISOString();
  return {
    id: "11111111-1111-4111-8111-111111111111",
    mission_id: "22222222-2222-4222-8222-222222222222",
    organization_id: "33333333-3333-4333-8333-333333333333",
    step_key: "passo_1",
    wave_index: 0,
    specialist_key: "esp_comercial",
    agent_id: null,
    title: "Mover negócio para Proposta",
    instruction: "Mova o negócio do cliente para a etapa Proposta.",
    depends_on: [],
    risk_level: "atencao",
    status: "completed",
    confirmation_code: null,
    confirmation_preview: null,
    confirmed_by_user_id: null,
    confirmed_at: null,
    tool_calls: [
      {
        tool_name: "crm_get_lead",
        category: "read",
        args: { lead_id: "44444444-4444-4444-8444-444444444444" },
        ok: true,
        result_preview: { id: "44444444-4444-4444-8444-444444444444" },
        duration_ms: 15,
        executed_at: agora,
      },
    ],
    output_data: {},
    before_snapshot: null,
    undo_action: null,
    undo_status: "not_applicable",
    undone_at: null,
    summary: "Negócio atualizado com sucesso.",
    error_message: null,
    created_at: agora,
    updated_at: agora,
    ...overrides,
  };
}

describe("inspector — auditoria determinística endurecida e restrição do Fast-Path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveCandidates.mockResolvedValue([
      {
        model: { modelId: "mock-judge" },
        provider: "openai",
        modelId: "gpt-6.1-terra",
        agentId: null,
        systemPromptOverride: null,
        publishedToolIds: null,
        operatorToolIds: null,
        skillNames: null,
        pipelineIds: null,
        maxSteps: 12,
      },
    ]);
    mockRunGenerateObject.mockResolvedValue({
      object: {
        approved: true,
        score: 96,
        discrepancies: [],
        executive_summary: "Revisão semântica concluída com todas as ações verificadas.",
      },
      usage: { inputTokens: 120, outputTokens: 45 },
    });
  });

  it("reprova passo claramente mutante mesmo se o planejador o rotulou como risk_level='seguro'", () => {
    const passoRotuladoErrado = criarPasso({
      step_key: "criar_tarefa_mislabeled",
      risk_level: "seguro",
      title: "Criar tarefa de retorno para amanhã",
      instruction: "Crie a tarefa de retorno usando crm_create_task.",
      summary: "Tarefa criada com sucesso para amanhã.",
    });

    const audit = runDeterministicReceiptAudit([passoRotuladoErrado]);
    expect(audit.deterministicPassed).toBe(false);
    expect(audit.missingReceiptSteps).toContain("criar_tarefa_mislabeled");
  });

  it("mantém passos puramente de leitura (risk_level='seguro') aprovados sem recibo de escrita", () => {
    const passoLeitura = criarPasso({
      step_key: "consultar_contas",
      risk_level: "seguro",
      title: "Consultar contas a pagar e agendamentos cancelados",
      instruction: "Liste as contas vencidas da semana e os compromissos cancelados.",
      summary: "Consultei as contas a pagar e os agendamentos cancelados desta semana.",
    });

    const audit = runDeterministicReceiptAudit([passoLeitura]);
    expect(audit.deterministicPassed).toBe(true);
    expect(audit.missingReceiptSteps).toEqual([]);
  });

  it("bloqueia falsos impedimentos amplos ('já foi movido/atualizado/enviado', 'foram encontrados N') mas preserva impedimentos legítimos", () => {
    const falsosImpedimentos = [
      "O negócio já foi movido para a etapa solicitada.",
      "O cadastro já foi atualizado anteriormente.",
      "A mensagem já foi enviada ao cliente.",
      "Foram encontrados 5 leads abertos no funil principal.",
    ];
    for (const summary of falsosImpedimentos) {
      const res = runDeterministicReceiptAudit([criarPasso({ summary })]);
      expect(res.deterministicPassed, `Não deveria passar: "${summary}"`).toBe(false);
      expect(res.missingReceiptSteps).toContain("passo_1");
    }

    const impedimentosLegitimos = [
      "O registro já existe na base; nenhuma alteração adicional necessária.",
      "O título já foi pago anteriormente.",
      "Encontrei homônimos para João Silva; especifique qual deles antes de alterar.",
      "Nenhum contato foi encontrado com esse telefone.",
      "Contato bloqueado por opt-out; não pude enviar a mensagem.",
    ];
    for (const summary of impedimentosLegitimos) {
      const res = runDeterministicReceiptAudit([criarPasso({ summary })]);
      expect(res.deterministicPassed, `Deveria passar: "${summary}"`).toBe(true);
    }
  });

  it("aplica Fast-Path apenas em missão simples de 1 passo sem instrução composta e aciona LLM em pedidos compostos ou multi-passo", async () => {
    const passoComEscrita = criarPasso({
      tool_calls: [
        {
          tool_name: "crm_create_financial_entry",
          category: "write",
          args: { amount_cents: 10000 },
          ok: true,
          result_preview: { id: "55555555-5555-4555-8555-555555555555" },
          duration_ms: 20,
          executed_at: new Date().toISOString(),
        },
      ],
      summary: "Despesa de R$ 100,00 registrada com sucesso na conta padrão.",
    });

    // 1) Simples, 1 passo -> Fast-Path (0 tokens, sem LLM)
    const resSimples = await inspectMissionExecution({
      organizationId: "33333333-3333-4333-8333-333333333333",
      rawText: "Lance despesa de 100 reais com IA",
      steps: [passoComEscrita],
      supabase: {} as never,
    });
    expect(resSimples.verdict.approved).toBe(true);
    expect(resSimples.verdict.score).toBe(100);
    expect(resSimples.tokensIn).toBe(0);
    expect(mockRunGenerateObject).not.toHaveBeenCalled();

    // 2) 1 passo mas rawText composto ("e ", ";", "depois", "também") -> DEVE chamar LLM!
    const pedidosCompostos = [
      "Lance despesa de 100 reais e crie tarefa de conferência",
      "Lance despesa de 100 reais; crie tarefa",
      "Lance despesa de 100 reais, depois avise a Marina",
      "Lance despesa de 100 reais, também atualize o orçamento",
    ];
    for (const rawText of pedidosCompostos) {
      mockRunGenerateObject.mockClear();
      const resComposto = await inspectMissionExecution({
        organizationId: "33333333-3333-4333-8333-333333333333",
        rawText,
        steps: [passoComEscrita],
        supabase: {} as never,
      });
      expect(mockRunGenerateObject, `Deveria acionar LLM para: "${rawText}"`).toHaveBeenCalledTimes(1);
      expect(resComposto.verdict.score).toBe(96);
    }

    // 3) Multi-passo (2 passos) -> DEVE chamar LLM!
    mockRunGenerateObject.mockClear();
    const passo2 = criarPasso({
      id: "66666666-6666-4666-8666-666666666666",
      step_key: "passo_2",
      tool_calls: passoComEscrita.tool_calls,
      summary: "Segunda etapa executada com recibo confirmado.",
    });
    const resMulti = await inspectMissionExecution({
      organizationId: "33333333-3333-4333-8333-333333333333",
      rawText: "Execute o fechamento completo",
      steps: [passoComEscrita, passo2],
      supabase: {} as never,
    });
    expect(mockRunGenerateObject).toHaveBeenCalledTimes(1);
    expect(resMulti.verdict.score).toBe(96);
  });

  it("exige leitura bem-sucedida (category='read' && ok=true) na Camada 1 para aceitar impedimento sem escrita", () => {
    const passoComEscritaFalha = criarPasso({
      step_key: "escrita_falhou_sem_leitura",
      tool_calls: [
        {
          tool_name: "crm_update_lead",
          category: "write",
          args: { lead_id: "44444444-4444-4444-8444-444444444444" },
          ok: false,
          result_preview: null,
          error_message: "Erro de validação",
          duration_ms: 12,
          executed_at: new Date().toISOString(),
        },
      ],
      summary: "Não pude executar a alteração solicitada devido a um impedimento.",
    });

    const auditEscritaFalha = runDeterministicReceiptAudit([passoComEscritaFalha]);
    expect(auditEscritaFalha.deterministicPassed).toBe(false);
    expect(auditEscritaFalha.missingReceiptSteps).toContain("escrita_falhou_sem_leitura");

    const passoComLeituraFalha = criarPasso({
      step_key: "leitura_falhou",
      tool_calls: [
        {
          tool_name: "crm_get_lead",
          category: "read",
          args: { lead_id: "44444444-4444-4444-8444-444444444444" },
          ok: false,
          result_preview: null,
          error_message: "Timeout",
          duration_ms: 12,
          executed_at: new Date().toISOString(),
        },
      ],
      summary: "O registro já existe na base; nenhuma alteração adicional necessária.",
    });

    const auditLeituraFalha = runDeterministicReceiptAudit([passoComLeituraFalha]);
    expect(auditLeituraFalha.deterministicPassed).toBe(false);
    expect(auditLeituraFalha.missingReceiptSteps).toContain("leitura_falhou");
  });

  it("bloqueia Fast-Path quando passo mutante teve 0 escritas (forçando Camada 2) e detecta composições com vírgula, listas, além disso e em seguida", async () => {
    // 1) Passo mutante com 1 leitura ok:true e 0 escritas alegando impedimento -> NÃO pode passar pelo Fast-Path!
    const passoImpedimentoSemEscrita = criarPasso({
      summary: "O registro já existe na base; nenhuma alteração adicional necessária.",
    });

    const resImpedimento = await inspectMissionExecution({
      organizationId: "33333333-3333-4333-8333-333333333333",
      rawText: "Cadastre o cliente João",
      steps: [passoImpedimentoSemEscrita],
      supabase: {} as never,
    });
    expect(mockRunGenerateObject).toHaveBeenCalledTimes(1);
    expect(resImpedimento.verdict.score).toBe(96);

    // 2) Composições adicionais: vírgula entre ações, lista numerada, bullets, além disso, em seguida
    const passoComEscrita = criarPasso({
      tool_calls: [
        {
          tool_name: "crm_create_contact",
          category: "write",
          args: { name: "João" },
          ok: true,
          result_preview: { id: "55555555-5555-4555-8555-555555555555" },
          duration_ms: 18,
          executed_at: new Date().toISOString(),
        },
      ],
      summary: "Contato João cadastrado com sucesso na organização.",
    });

    const compostosExtras = [
      "Cadastre o contato João, agende reunião amanhã",
      "1. Cadastre o contato João\n2. Envie a proposta",
      "- Cadastre o contato João\n- Crie a tarefa de retorno",
      "Cadastre o contato João. Além disso atualize o funil",
      "Cadastre o contato João. Em seguida envie o orçamento",
    ];
    for (const rawText of compostosExtras) {
      mockRunGenerateObject.mockClear();
      await inspectMissionExecution({
        organizationId: "33333333-3333-4333-8333-333333333333",
        rawText,
        steps: [passoComEscrita],
        supabase: {} as never,
      });
      expect(mockRunGenerateObject, `Deveria acionar Camada 2 para: "${rawText}"`).toHaveBeenCalledTimes(1);
    }

    // 3) Vírgula decimal em valor monetário (R$ 100,00) NÃO bloqueia Fast-Path de ação simples
    mockRunGenerateObject.mockClear();
    const resDecimal = await inspectMissionExecution({
      organizationId: "33333333-3333-4333-8333-333333333333",
      rawText: "Lance despesa de R$ 100,00 de internet",
      steps: [passoComEscrita],
      supabase: {} as never,
    });
    expect(mockRunGenerateObject).not.toHaveBeenCalled();
    expect(resDecimal.verdict.score).toBe(100);
  });
});
