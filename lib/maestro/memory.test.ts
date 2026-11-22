import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const { mockResolveModel, mockRunGenerateObject, mockRegistrarChamada } = vi.hoisted(() => ({
  mockResolveModel: vi.fn(),
  mockRunGenerateObject: vi.fn(),
  mockRegistrarChamada: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("./provision-squad", () => ({
  resolveMaestroModelForOrg: mockResolveModel,
  runMaestroGenerateObject: mockRunGenerateObject,
}));

vi.mock("@/lib/ai/usage/registrar-chamada", () => ({
  registrarChamadaDeIa: mockRegistrarChamada,
}));

vi.mock("@/lib/ai/runtime/cost", () => ({
  computeCostCents: vi.fn().mockResolvedValue(1),
}));

import { consolidateMissionIntoContinuousMemory } from "./memory";
import type { MaestroMissionWithSteps } from "./types";

function criarMissaoBase(overrides: Partial<MaestroMissionWithSteps> = {}): MaestroMissionWithSteps {
  const agora = new Date().toISOString();
  return {
    id: "11111111-1111-4111-8111-111111111111",
    organization_id: "22222222-2222-4222-8222-222222222222",
    session_id: null,
    requested_by_user_id: "33333333-3333-4333-8333-333333333333",
    requested_by_role: "manager",
    origin_channel: "web",
    input_mode: "text",
    raw_text: "Salve como política da empresa: desconto máximo à vista é 10%",
    audio_storage_path: null,
    reply_with_voice: false,
    active_context: {},
    resolved_entities: {},
    dag_plan: [],
    status: "completed",
    inspector_verdict: {},
    final_summary: "Regra registrada.",
    final_voice_path: null,
    error_message: null,
    cost_cents: 0,
    tokens_in: 0,
    tokens_out: 0,
    attempts: 1,
    locked_by: null,
    locked_at: null,
    created_at: agora,
    updated_at: agora,
    completed_at: agora,
    steps: [],
    ...overrides,
  };
}

describe("memory — preservação e autoria confiável de org_memory_entries.source", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveModel.mockResolvedValue({
      model: { modelId: "mock" },
      provider: "openai",
      modelId: "gpt-6.1-terra",
      agentId: null,
      systemPromptOverride: null,
      publishedToolIds: null,
      operatorToolIds: null,
      skillNames: null,
      pipelineIds: null,
      maxSteps: 12,
    });
  });

  it("grava source='manual' em novas regras de gestor/admin e nunca rebaixa 'manual' nem 'flywheel' para 'agent'", async () => {
    const updatesOrgMemory: Array<Record<string, unknown>> = [];
    const insertsOrgMemory: Array<Record<string, unknown>> = [];

    const existentes = [
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "Desconto à vista", source: "manual" },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", title: "Prazo de entrega", source: "flywheel" },
    ];

    const criarMockSupabase = (): SupabaseClient =>
      ({
        from: (tabela: string) => {
          if (tabela === "org_memory_entries") {
            return {
              select: () => ({
                eq: () => ({
                  eq: () => Promise.resolve({ data: existentes, error: null }),
                }),
              }),
              update: (payload: Record<string, unknown>) => {
                updatesOrgMemory.push(payload);
                return {
                  eq: () => ({
                    eq: () => Promise.resolve({ data: null, error: null }),
                  }),
                };
              },
              insert: (payload: Record<string, unknown>) => {
                insertsOrgMemory.push(payload);
                return {
                  select: () => ({
                    maybeSingle: () =>
                      Promise.resolve({
                        data: { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
                        error: null,
                      }),
                  }),
                };
              },
            };
          }
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => Promise.resolve({ data: [], error: null }),
                }),
              }),
            }),
          };
        },
      }) as unknown as SupabaseClient;

    mockRunGenerateObject.mockResolvedValue({
      object: {
        updated_rolling_summary: "Regras comerciais atualizadas.",
        learned_operator_memories: [],
        learned_org_memories: [
          { title: "Desconto à vista", body: "Até 10% no PIX." },
          { title: "Prazo de entrega", body: "Até 5 dias úteis." },
          { title: "Frete grátis", body: "Acima de R$ 299,00." },
        ],
      },
      usage: { inputTokens: 80, outputTokens: 40 },
    });

    // Mesmo se requested_by_user_id for inválido, updates em 'manual'/'flywheel' jamais rebaixam!
    await consolidateMissionIntoContinuousMemory(criarMockSupabase(), {
      organizationId: "22222222-2222-4222-8222-222222222222",
      mission: criarMissaoBase({ requested_by_user_id: "33333333-3333-4333-8333-333333333333" }),
      userRole: "manager",
    });

    expect(updatesOrgMemory).toHaveLength(2);
    expect(updatesOrgMemory[0]?.source).toBe("manual");
    expect(updatesOrgMemory[1]?.source).toBe("flywheel");

    expect(insertsOrgMemory).toHaveLength(1);
    expect(insertsOrgMemory[0]?.source).toBe("manual");
    expect(insertsOrgMemory[0]?.created_by).toBe("33333333-3333-4333-8333-333333333333");

    // Teste extra: sem UUID humano válido, ainda NÃO rebaixa 'manual' nem 'flywheel' existentes
    updatesOrgMemory.length = 0;
    insertsOrgMemory.length = 0;
    await consolidateMissionIntoContinuousMemory(criarMockSupabase(), {
      organizationId: "22222222-2222-4222-8222-222222222222",
      mission: criarMissaoBase({ requested_by_user_id: "sistema" }),
      userRole: "admin",
    });

    expect(updatesOrgMemory[0]?.source).toBe("manual");
    expect(updatesOrgMemory[1]?.source).toBe("flywheel");
    expect(insertsOrgMemory[0]?.source).toBe("agent");
  });
});
