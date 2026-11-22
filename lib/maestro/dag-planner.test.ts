import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockResolveCandidates, mockRunGenerateObject, mockRegistrarChamada } = vi.hoisted(() => ({
  mockResolveCandidates: vi.fn(),
  mockRunGenerateObject: vi.fn(),
  mockRegistrarChamada: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./provision-squad", () => ({
  ehErroDeCredencialOuIndisponibilidadeLlm: (err: unknown) =>
    err instanceof Error && /429|503|401/i.test(err.message),
  resolveMaestroModelCandidatesForOrg: mockResolveCandidates,
  runMaestroGenerateObject: mockRunGenerateObject,
}));

vi.mock("@/lib/ai/usage/registrar-chamada", () => ({
  registrarChamadaDeIa: mockRegistrarChamada,
}));

vi.mock("@/lib/ai/runtime/cost", () => ({
  computeCostCents: vi.fn().mockResolvedValue(1),
}));

import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { planMissionDag } from "./dag-planner";

describe("dag-planner — compatibilidade SIWC e cascata de failover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("delega planejamento ao helper SIWC-safe runMaestroGenerateObject com provider openai-assinatura", async () => {
    mockResolveCandidates.mockResolvedValue([
      {
        model: { modelId: "gpt-5" },
        provider: PROVEDOR_POR_ASSINATURA,
        modelId: "gpt-5",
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
        goal_summary: "Criar tarefa de acompanhamento",
        direct_answer_only: false,
        direct_answer: null,
        steps: [
          {
            step_key: "criar_tarefa",
            specialist_key: "esp_agenda_tarefas",
            title: "Criar tarefa de retorno",
            instruction: "Crie tarefa de retorno para amanhã.",
            depends_on: [],
            risk_level: "atencao",
            requires_confirmation_reason: null,
          },
        ],
      },
      usage: { inputTokens: 100, outputTokens: 50 },
    });

    const plano = await planMissionDag({
      organizationId: "00000000-0000-4000-8000-000000000099",
      rawText: "Crie tarefa de retorno para amanhã",
      requestedByRole: "manager",
      blueprint: {
        organizationId: "00000000-0000-4000-8000-000000000099",
        organizationName: "Empresa Teste",
        legalName: "Empresa Teste Ltda",
        timezone: "America/Sao_Paulo",
        locale: "pt-BR",
        currency: "BRL",
        pipelines: [],
        eventTypes: [],
        topProducts: [],
        teamMembers: [],
        financialAccounts: [],
        orgMemories: [],
        enabledModules: [],
        enabledCapabilities: [],
      },
      resolvedEntities: {
        extractedTerms: [],
        activeContact: null,
        activeLead: null,
        activeConversation: null,
        activePipelineId: null,
        contacts: [],
        ambiguousContacts: [],
        openLeads: [],
        pipelines: [],
        products: [],
        teamMembers: [],
      },
      supabase: {} as never,
    });

    expect(mockRunGenerateObject).toHaveBeenCalledTimes(1);
    const callArgs = mockRunGenerateObject.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(callArgs.provider).toBe(PROVEDOR_POR_ASSINATURA);
    expect(callArgs.modelId).toBe("gpt-5");
    expect(plano.planner_provider).toBe(PROVEDOR_POR_ASSINATURA);
    expect(plano.steps).toHaveLength(1);
  });
});
