import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { McpToolDefinition } from "@/lib/mcp/types";

const {
  mockCreateAdminClient,
  mockLoadBlueprint,
  mockLoadUnifiedMemory,
  mockConsolidateMemory,
  mockResolveEntities,
  mockPlanDag,
  mockInspectMission,
  mockResolveModelForOrg,
  mockResolveCandidates,
  mockRunGenerateText,
  mockRegistrarChamada,
} = vi.hoisted(() => ({
  mockCreateAdminClient: vi.fn(),
  mockLoadBlueprint: vi.fn(),
  mockLoadUnifiedMemory: vi.fn(),
  mockConsolidateMemory: vi.fn().mockResolvedValue(undefined),
  mockResolveEntities: vi.fn(),
  mockPlanDag: vi.fn(),
  mockInspectMission: vi.fn(),
  mockResolveModelForOrg: vi.fn(),
  mockResolveCandidates: vi.fn(),
  mockRunGenerateText: vi.fn(),
  mockRegistrarChamada: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mockCreateAdminClient,
}));

vi.mock("@/lib/audit", () => ({
  audit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/mcp/audit", () => ({
  auditMcpToolCall: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/mcp/tools", () => ({
  allTools: [],
}));

vi.mock("@/lib/mcp/tools/maestro-governanca-modulos", () => ({
  autoAtivarModuloECapacidadeDaTool: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/ai/runtime/cost", () => ({
  computeCostCents: vi.fn().mockResolvedValue(1),
}));

vi.mock("@/lib/ai/usage/registrar-chamada", () => ({
  registrarChamadaDeIa: mockRegistrarChamada,
}));

vi.mock("./blueprint", () => ({
  loadTenantOperationalBlueprint: mockLoadBlueprint,
}));

vi.mock("./memory", () => ({
  loadMaestroUnifiedMemory: mockLoadUnifiedMemory,
  consolidateMissionIntoContinuousMemory: mockConsolidateMemory,
  formatUnifiedMemoryForPrompt: () => "",
}));

vi.mock("./entity-resolver", () => ({
  resolveEntitiesForCommand: mockResolveEntities,
}));

vi.mock("./dag-planner", () => ({
  planMissionDag: mockPlanDag,
}));

vi.mock("./inspector", () => ({
  inspectMissionExecution: mockInspectMission,
}));

vi.mock("./provision-squad", () => ({
  ehErroDeCredencialOuIndisponibilidadeLlm: (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    return /429|503|401|timeout/i.test(msg);
  },
  resolveMaestroModelForOrg: mockResolveModelForOrg,
  resolveMaestroModelCandidatesForOrg: mockResolveCandidates,
  runMaestroGenerateText: mockRunGenerateText,
  verificarPlatformAdmin: vi.fn().mockResolvedValue(false),
}));

import {
  claimAndRunPendingMaestroMissions,
  confirmMaestroStep,
  executeMaestroMission,
  extractIdsFromToolResult,
  extractStepOutputIds,
  filtrarToolsElegiveisPorVersaoPublicada,
  formatCompletedParentsContext,
  toolBloqueadaSemConfirmacaoCritica,
  undoMaestroStep,
} from "./executor";
import type { MaestroMissionRow, MaestroMissionStepRow } from "./types";

const ORG_ID = "00000000-0000-4000-8000-000000000099";
const MISSION_ID = "11111111-1111-4111-8111-111111111111";
const STEP_1_ID = "22222222-2222-4222-8222-222222222222";
const STEP_2_ID = "33333333-3333-4333-8333-333333333333";
const USER_ID = "44444444-4444-4444-8444-444444444444";

function baseBlueprint() {
  return {
    organizationId: ORG_ID,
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
    enabledModules: ["financeiro", "propostas"],
    enabledCapabilities: [],
  };
}

function baseMission(overrides: Partial<MaestroMissionRow> = {}): MaestroMissionRow {
  const agora = new Date().toISOString();
  return {
    id: MISSION_ID,
    organization_id: ORG_ID,
    session_id: null,
    requested_by_user_id: USER_ID,
    requested_by_role: "manager",
    origin_channel: "web",
    input_mode: "text",
    raw_text: "Execute a tarefa solicitada",
    audio_storage_path: null,
    reply_with_voice: false,
    active_context: {},
    resolved_entities: {},
    dag_plan: [],
    status: "queued",
    inspector_verdict: {},
    final_summary: null,
    final_voice_path: null,
    error_message: null,
    cost_cents: 0,
    tokens_in: 0,
    tokens_out: 0,
    attempts: 0,
    locked_by: null,
    locked_at: null,
    created_at: agora,
    updated_at: agora,
    completed_at: null,
    ...overrides,
  };
}

function baseStep(overrides: Partial<MaestroMissionStepRow> = {}): MaestroMissionStepRow {
  const agora = new Date().toISOString();
  return {
    id: STEP_1_ID,
    mission_id: MISSION_ID,
    organization_id: ORG_ID,
    step_key: "passo_1",
    wave_index: 0,
    specialist_key: "esp_comercial",
    agent_id: null,
    title: "Executar etapa",
    instruction: "Execute a ação.",
    depends_on: [],
    risk_level: "atencao",
    status: "pending",
    confirmation_code: null,
    confirmation_preview: null,
    confirmed_by_user_id: null,
    confirmed_at: null,
    tool_calls: [],
    output_data: {},
    before_snapshot: null,
    undo_action: null,
    undo_status: "not_applicable",
    undone_at: null,
    summary: null,
    error_message: null,
    created_at: agora,
    updated_at: agora,
    ...overrides,
  };
}

function fakeTool(
  name: string,
  category: "read" | "write" | "handoff",
  handler: McpToolDefinition["handler"],
  requiresRole: McpToolDefinition["requiresRole"] = "agent",
): McpToolDefinition {
  return {
    name,
    description: `Mock ${name}`,
    category,
    requiresRole,
    requiresScope: category === "read" ? "mcp:read" : "mcp:write",
    inputSchema: { note: z.string().optional() },
    handler,
  };
}

function createInMemorySupabase(initial: {
  missions: MaestroMissionRow[];
  steps: MaestroMissionStepRow[];
  tables?: Record<string, Array<Record<string, unknown>>>;
}) {
  const state = {
    missions: initial.missions.map((m) => ({ ...m })),
    steps: initial.steps.map((s) => ({ ...s })),
    tables: initial.tables ?? {},
    missionUpdates: [] as Array<Record<string, unknown>>,
    stepUpdates: [] as Array<Record<string, unknown>>,
    tableDeletes: [] as Array<{ table: string; filters: Record<string, unknown> }>,
    tableRestores: [] as Array<{ table: string; payload: Record<string, unknown> }>,
  };

  const getRows = (table: string): Array<Record<string, unknown>> => {
    if (table === "maestro_missions") return state.missions as unknown as Array<Record<string, unknown>>;
    if (table === "maestro_mission_steps") return state.steps as unknown as Array<Record<string, unknown>>;
    if (!state.tables[table]) state.tables[table] = [];
    return state.tables[table]!;
  };

  const makeBuilder = (table: string) => {
    let op: "select" | "update" | "delete" | "insert" = "select";
    let payload: Record<string, unknown> = {};
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const eqMap: Record<string, unknown> = {};

    const applyFilters = (rows: Array<Record<string, unknown>>) =>
      rows.filter((r) => filters.every((fn) => fn(r)));

    const execute = () => {
      const rows = getRows(table);
      if (op === "select") {
        return { data: applyFilters(rows), error: null };
      }
      if (op === "update") {
        const matched = applyFilters(rows);
        for (const r of matched) {
          Object.assign(r, payload);
        }
        if (table === "maestro_missions" && matched.length > 0) {
          state.missionUpdates.push({ ...payload });
        }
        if (table === "maestro_mission_steps" && matched.length > 0) {
          state.stepUpdates.push({ ...payload });
        }
        return { data: matched, error: null };
      }
      if (op === "delete") {
        state.tableDeletes.push({ table, filters: { ...eqMap } });
        const matched = applyFilters(rows);
        const remaining = rows.filter((r) => !matched.includes(r));
        rows.splice(0, rows.length, ...remaining);
        return { data: matched, error: null };
      }
      return { data: [], error: null };
    };

    const builder: Record<string, unknown> = {
      select: () => builder,
      update: (p: Record<string, unknown>) => {
        op = "update";
        payload = p;
        if (table !== "maestro_missions" && table !== "maestro_mission_steps") {
          state.tableRestores.push({ table, payload: { ...p } });
        }
        return builder;
      },
      delete: () => {
        op = "delete";
        return builder;
      },
      insert: (p: Record<string, unknown>) => {
        op = "insert";
        getRows(table).push({ ...p });
        return builder;
      },
      eq: (col: string, val: unknown) => {
        eqMap[col] = val;
        filters.push((r) => r[col] === val);
        return builder;
      },
      in: (col: string, vals: unknown[]) => {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      lt: (col: string, val: number | string) => {
        filters.push((r) => (r[col] as number | string) < val);
        return builder;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      or: () => builder,
      not: () => builder,
      contains: () => builder,
      order: () => builder,
      limit: () => builder,
      maybeSingle: () => {
        const { data, error } = execute();
        return Promise.resolve({ data: data[0] ?? null, error });
      },
      single: () => {
        const { data, error } = execute();
        return Promise.resolve({
          data: data[0] ?? null,
          error: data[0] ? error : { message: "not found" },
        });
      },
      then: (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve(execute()).then(resolve),
    };
    return builder;
  };

  return {
    state,
    client: {
      from: (table: string) => makeBuilder(table),
    },
  };
}

describe("executor — hardening de obediência, atomicidade, failover e propagação de IDs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadBlueprint.mockResolvedValue(baseBlueprint());
    mockLoadUnifiedMemory.mockResolvedValue({
      session: null,
      recentTurns: [],
      orgPolicyDocument: null,
      orgPolicyVersionNumber: null,
      orgMemoryEntries: [],
      operatorMemories: [],
    });
    mockResolveEntities.mockResolvedValue({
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
    });
    mockInspectMission.mockResolvedValue({
      verdict: {
        approved: true,
        score: 100,
        deterministic_passed: true,
        discrepancies: [],
        missing_receipt_steps: [],
        executive_summary: "Missão concluída com recibos.",
        inspected_at: new Date().toISOString(),
      },
      tokensIn: 0,
      tokensOut: 0,
      costCents: 0,
    });
  });

  it("extrai UUIDs de resultados >2400B ANTES do truncamento e propaga para a Onda 1+", async () => {
    const leadUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const contactUuid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const bigPayload = {
      items: [
        {
          id: leadUuid,
          contact_id: contactUuid,
          name: "Lead Enterprise Grande",
          blob: "x".repeat(3500),
        },
      ],
    };

    const idsDiretos = extractIdsFromToolResult(bigPayload, "crm_list_leads");
    expect(idsDiretos.some((i) => i.id === leadUuid)).toBe(true);
    expect(idsDiretos.some((i) => i.id === contactUuid)).toBe(true);

    // Simula execução de 2 ondas: Wave 0 retorna payload >2400B, Wave 1 recebe extracted_ids no prompt
    const wave0 = baseStep({
      id: STEP_1_ID,
      step_key: "buscar_leads",
      wave_index: 0,
      risk_level: "seguro",
      status: "pending",
    });
    const wave1 = baseStep({
      id: STEP_2_ID,
      step_key: "atualizar_lead",
      wave_index: 1,
      depends_on: ["buscar_leads"],
      risk_level: "atencao",
      status: "pending",
    });

    const db = createInMemorySupabase({
      missions: [baseMission({ status: "running" })],
      steps: [wave0, wave1],
    });
    mockCreateAdminClient.mockReturnValue(db.client);
    mockResolveModelForOrg.mockResolvedValue({
      model: { modelId: "mock" },
      provider: "openai",
      modelId: "gpt-6.1-terra",
      agentId: null,
      systemPromptOverride: null,
      publishedToolIds: null,
      operatorToolIds: null,
      skillNames: null,
      pipelineIds: null,
      maxSteps: 6,
    });

    let wave1Prompt = "";
    let callCount = 0;
    mockRunGenerateText.mockImplementation(
      async (params: { prompt: string; tools?: Record<string, { execute: (a: unknown) => Promise<unknown> }> }) => {
        callCount += 1;
        if (callCount === 1) {
          await params.tools?.crm_list_leads?.execute({});
          return { text: "Leads listados.", totalUsage: { inputTokens: 10, outputTokens: 5 }, steps: [] };
        }
        wave1Prompt = params.prompt;
        await params.tools?.crm_update_lead?.execute({});
        return { text: "Lead atualizado.", totalUsage: { inputTokens: 10, outputTokens: 5 }, steps: [] };
      },
    );

    const toolsMock = [
      fakeTool("crm_list_leads", "read", async () => bigPayload),
      fakeTool("crm_update_lead", "write", async () => ({ ok: true, id: leadUuid })),
    ];

    await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: toolsMock,
    });

    // result_preview do passo 0 foi truncado para o banco, mas output_data.extracted_ids preservou os UUIDs
    const savedWave0 = db.state.steps.find((s) => s.step_key === "buscar_leads")!;
    expect(savedWave0.tool_calls[0]?.result_preview).toHaveProperty("resumo_truncado");
    const extractedWave0 = extractStepOutputIds(savedWave0);
    expect(extractedWave0.some((i) => i.id === leadUuid)).toBe(true);
    expect(extractedWave0.some((i) => i.id === contactUuid)).toBe(true);

    const ctxText = formatCompletedParentsContext([savedWave0]);
    expect(ctxText).toContain(leadUuid);
    expect(wave1Prompt).toContain(leadUuid);
    expect(wave1Prompt).toContain(contactUuid);
  });

  it("respeita allowlist publicada (operator_tool_ids / tool_ids) omitindo tools desativadas pelo admin e preservando leituras universais e harness", () => {
    const toolsDisponiveis = [
      fakeTool("crm_list_leads", "read", async () => ({})),
      fakeTool("crm_create_lead", "write", async () => ({})),
      fakeTool("crm_update_lead", "write", async () => ({})),
      fakeTool("crm_search_contacts", "read", async () => ({})),
      fakeTool("crm_send_whatsapp_message", "write", async () => ({})),
    ];

    const filtradas = filtrarToolsElegiveisPorVersaoPublicada({
      specialistKey: "esp_comercial",
      toolsElegiveis: toolsDisponiveis,
      publishedToolIds: ["crm_list_leads", "crm_create_lead"],
      operatorToolIds: ["crm_list_leads"],
    });
    const nomes = filtradas.map((t) => t.name);
    expect(nomes).toContain("crm_list_leads");
    expect(nomes).not.toContain("crm_create_lead"); // omitida em operator_tool_ids
    expect(nomes).not.toContain("crm_update_lead"); // omitida em ambas
    expect(nomes).toContain("crm_search_contacts"); // universal support read preservada
    expect(nomes).toContain("crm_send_whatsapp_message"); // harness tool preservada
  });

  it("aplica trava rígida para ferramentas risco='critico' quando step.confirmed_at === null", async () => {
    expect(toolBloqueadaSemConfirmacaoCritica("crm_send_whatsapp_message", null)).toBe(true);
    expect(toolBloqueadaSemConfirmacaoCritica("crm_delete_financial_entry", null)).toBe(true);
    expect(
      toolBloqueadaSemConfirmacaoCritica("crm_send_whatsapp_message", "2026-11-22T12:00:00Z"),
    ).toBe(false);
    expect(toolBloqueadaSemConfirmacaoCritica("crm_create_task", null)).toBe(false);

    // Passo rotulado erroneamente como `atencao` com `confirmed_at: null` não recebe tool `critico`
    const stepNaoConfirmado = baseStep({
      specialist_key: "esp_atendimento",
      risk_level: "atencao",
      confirmed_at: null,
    });
    const db = createInMemorySupabase({
      missions: [baseMission({ status: "running" })],
      steps: [stepNaoConfirmado],
    });
    mockCreateAdminClient.mockReturnValue(db.client);
    mockResolveModelForOrg.mockResolvedValue({
      model: { modelId: "mock" },
      provider: "openai",
      modelId: "gpt-6.1-terra",
      agentId: null,
      systemPromptOverride: null,
      publishedToolIds: null,
      operatorToolIds: null,
      skillNames: null,
      pipelineIds: null,
      maxSteps: 6,
    });

    let offeredToolNames: string[] = [];
    mockRunGenerateText.mockImplementation(async (params: { tools?: Record<string, unknown> }) => {
      offeredToolNames = Object.keys(params.tools ?? {});
      return { text: "Concluído sem envio crítico.", totalUsage: { inputTokens: 5, outputTokens: 5 }, steps: [] };
    });

    const criticalHandler = vi.fn(async () => ({ ok: true }));
    await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: [
        fakeTool("crm_list_conversations", "read", async () => ({ items: [] })),
        fakeTool("crm_send_whatsapp_message", "write", criticalHandler),
      ],
    });

    expect(offeredToolNames).toContain("crm_list_conversations");
    expect(offeredToolNames).not.toContain("crm_send_whatsapp_message");
    expect(criticalHandler).not.toHaveBeenCalled();
  });

  it("não reexecuta fallback LLM após uma escrita bem-sucedida já ocorrida no mesmo passo", async () => {
    const db = createInMemorySupabase({
      missions: [baseMission({ status: "running" })],
      steps: [baseStep()],
    });
    mockCreateAdminClient.mockReturnValue(db.client);
    mockResolveModelForOrg.mockResolvedValue({
      model: { modelId: "primary" },
      provider: "openai",
      modelId: "gpt-6.1-terra",
      agentId: null,
      systemPromptOverride: null,
      publishedToolIds: null,
      operatorToolIds: null,
      skillNames: null,
      pipelineIds: null,
      maxSteps: 6,
    });
    mockResolveCandidates.mockResolvedValue([
      {
        model: { modelId: "primary" },
        provider: "openai",
        modelId: "gpt-6.1-terra",
        agentId: null,
        systemPromptOverride: null,
        publishedToolIds: null,
        operatorToolIds: null,
        skillNames: null,
        pipelineIds: null,
        maxSteps: 6,
      },
      {
        model: { modelId: "fallback" },
        provider: "anthropic",
        modelId: "claude-sonnet-4-6",
        agentId: null,
        systemPromptOverride: null,
        publishedToolIds: null,
        operatorToolIds: null,
        skillNames: null,
        pipelineIds: null,
        maxSteps: 6,
      },
    ]);

    const writeHandler = vi.fn(async () => ({
      ok: true,
      lead_id: "77777777-7777-4777-8777-777777777777",
    }));

    mockRunGenerateText.mockImplementation(
      async (params: { tools?: Record<string, { execute: (a: unknown) => Promise<unknown> }> }) => {
        await params.tools?.crm_create_lead?.execute({});
        throw new Error("HTTP 429 rate limit após escrita");
      },
    );

    await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: [fakeTool("crm_create_lead", "write", writeHandler)],
    });

    expect(writeHandler).toHaveBeenCalledTimes(1);
    expect(mockRunGenerateText).toHaveBeenCalledTimes(1);
    expect(mockResolveCandidates).not.toHaveBeenCalled();
  });

  it("executa failover e registra erro em llm_calls no direct_read", async () => {
    const db = createInMemorySupabase({
      missions: [baseMission({ raw_text: "Quais negócios abertos temos hoje?", status: "queued" })],
      steps: [],
    });
    mockCreateAdminClient.mockReturnValue(db.client);
    mockResolveCandidates.mockResolvedValue([
      {
        model: { modelId: "m1" },
        provider: "openai",
        modelId: "gpt-6.1-sol",
        agentId: null,
        systemPromptOverride: null,
        publishedToolIds: null,
        operatorToolIds: null,
        skillNames: null,
        pipelineIds: null,
        maxSteps: 6,
      },
      {
        model: { modelId: "m2" },
        provider: "anthropic",
        modelId: "claude-sonnet-4-6",
        agentId: null,
        systemPromptOverride: null,
        publishedToolIds: null,
        operatorToolIds: null,
        skillNames: null,
        pipelineIds: null,
        maxSteps: 6,
      },
    ]);

    mockRunGenerateText
      .mockRejectedValueOnce(new Error("HTTP 503 unavailable"))
      .mockResolvedValueOnce({
        text: "Você tem 3 negócios abertos hoje.",
        totalUsage: { inputTokens: 30, outputTokens: 15 },
        steps: [],
      });

    const res = await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: [fakeTool("crm_list_leads", "read", async () => ({ items: [] }))],
    });

    expect(mockRunGenerateText).toHaveBeenCalledTimes(2);
    expect(res.mission.status).toBe("completed");
    expect(res.mission.final_summary).toContain("3 negócios abertos");
  });

  it("incrementa attempts quando steps já existem, não reexecuta passo com escrita já concluída e entrega resposta WhatsApp recuperada", async () => {
    const stepJaGravou = baseStep({
      id: STEP_1_ID,
      status: "running",
      tool_calls: [
        {
          tool_name: "crm_create_task",
          category: "write",
          args: { title: "Retornar" },
          ok: true,
          result_preview: { id: "88888888-8888-4888-8888-888888888888" },
          duration_ms: 12,
          executed_at: new Date().toISOString(),
        },
      ],
    });

    const db = createInMemorySupabase({
      missions: [
        baseMission({
          origin_channel: "whatsapp",
          status: "running",
          attempts: 1,
          locked_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        }),
      ],
      steps: [stepJaGravou],
    });
    mockCreateAdminClient.mockReturnValue(db.client);

    const whatsappDelivered = vi.fn().mockResolvedValue(undefined);
    const workerRes = await claimAndRunPendingMaestroMissions({
      limit: 5,
      workerId: "worker-test",
      onWhatsappMissionRecovered: whatsappDelivered,
    });

    expect(workerRes.claimed).toBe(1);
    expect(workerRes.completed).toBe(1);
    // attempts incrementou de 1 -> 2 mesmo com steps.length > 0!
    expect(db.state.missions[0]?.attempts).toBe(2);
    // Passo com escrita prévia NÃO chamou LLM de novo!
    expect(mockRunGenerateText).not.toHaveBeenCalled();
    // Resposta WhatsApp da missão recuperada foi entregue!
    expect(whatsappDelivered).toHaveBeenCalledTimes(1);
  });

  it("torna confirmMaestroStep atômico impedindo dupla execução concorrente", async () => {
    const stepCritico = baseStep({
      risk_level: "critico",
      status: "awaiting_confirmation",
      confirmation_code: "SIM",
      confirmed_at: null,
    });
    const db = createInMemorySupabase({
      missions: [baseMission({ status: "awaiting_confirmation" })],
      steps: [stepCritico],
    });
    mockCreateAdminClient.mockReturnValue(db.client);

    // Simula corrida onde outro worker já tirou o passo de awaiting_confirmation entre leitura e update
    const origFrom = db.client.from;
    let firstLoadDone = false;
    db.client.from = (table: string) => {
      const builder = origFrom(table);
      if (table === "maestro_mission_steps") {
        const origUpdate = builder.update as (p: Record<string, unknown>) => unknown;
        builder.update = (p: Record<string, unknown>) => {
          if (firstLoadDone) {
            db.state.steps[0]!.status = "running";
          }
          return origUpdate(p);
        };
      }
      firstLoadDone = true;
      return builder;
    };

    await expect(
      confirmMaestroStep({
        organizationId: ORG_ID,
        missionId: MISSION_ID,
        stepId: STEP_1_ID,
        userId: USER_ID,
        userRole: "manager",
        confirmationCode: "SIM",
      }),
    ).rejects.toThrow(/já foi confirmado|concorrente/i);
    expect(mockRunGenerateText).not.toHaveBeenCalled();
  });

  it("torna undoMaestroStep atômico e não marca missão como undone se outro passo ainda aguarda confirmação", async () => {
    const stepConcluido = baseStep({
      id: STEP_1_ID,
      step_key: "passo_criar_tarefa",
      status: "completed",
      undo_status: "available",
      undo_action: {
        operations: [
          {
            kind: "delete_row",
            table: "crm_tasks",
            record_id: "99999999-9999-4999-8999-999999999999",
            description: "Remover tarefa criada",
          },
        ],
      },
    });
    const stepAguardando = baseStep({
      id: STEP_2_ID,
      step_key: "passo_critico_pendente",
      risk_level: "critico",
      status: "awaiting_confirmation",
      undo_status: "not_applicable",
    });

    const db = createInMemorySupabase({
      missions: [baseMission({ status: "awaiting_confirmation" })],
      steps: [stepConcluido, stepAguardando],
      tables: {
        crm_tasks: [{ id: "99999999-9999-4999-8999-999999999999", organization_id: ORG_ID }],
      },
    });
    mockCreateAdminClient.mockReturnValue(db.client);

    const res1 = await undoMaestroStep({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      stepId: STEP_1_ID,
      userId: USER_ID,
      userRole: "manager",
    });

    expect(res1.revertedOperations).toBe(1);
    // Passo 2 ainda aguarda confirmação -> missão NÃO vira "undone"!
    expect(res1.missionStatus).toBe("awaiting_confirmation");
    expect(db.state.missions[0]?.status).toBe("awaiting_confirmation");

    // Segunda chamada não reverte novamente (idempotente / atômica)
    const res2 = await undoMaestroStep({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      stepId: STEP_1_ID,
      userId: USER_ID,
      userRole: "manager",
    });
    expect(res2.revertedOperations).toBe(0);
    expect(db.state.tableDeletes).toHaveLength(1);
  });

  it("registra erro em llm_calls quando direct_read esgota candidatos e aplica failover + log em maestro_consult_peer_specialist", async () => {
    // 1) direct_read falhando em todos os candidatos -> registra erro em llm_calls
    const dbDirectFail = createInMemorySupabase({
      missions: [baseMission({ raw_text: "Qual o saldo de hoje?", status: "queued" })],
      steps: [],
    });
    mockCreateAdminClient.mockReturnValue(dbDirectFail.client);
    mockResolveCandidates.mockResolvedValue([
      {
        model: { modelId: "m1" },
        provider: "openai",
        modelId: "gpt-6.1-sol",
        agentId: null,
        systemPromptOverride: null,
        publishedToolIds: null,
        operatorToolIds: null,
        skillNames: null,
        pipelineIds: null,
        maxSteps: 6,
      },
    ]);
    mockRunGenerateText.mockRejectedValueOnce(new Error("HTTP 503 overload"));

    const resFail = await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: [],
    });
    expect(resFail.mission.status).toBe("failed");
    expect(mockRegistrarChamada).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        purpose: "maestro_planejador",
        erro: expect.objectContaining({ message: expect.stringContaining("503") }),
      }),
    );

    // 2) maestro_consult_peer_specialist faz failover do candidato 1 (429) para o candidato 2
    vi.clearAllMocks();
    mockLoadBlueprint.mockResolvedValue(baseBlueprint());
    mockLoadUnifiedMemory.mockResolvedValue({
      session: null,
      recentTurns: [],
      orgPolicyDocument: null,
      orgPolicyVersionNumber: null,
      orgMemoryEntries: [],
      operatorMemories: [],
    });
    mockInspectMission.mockResolvedValue({
      verdict: {
        approved: true,
        score: 100,
        deterministic_passed: true,
        discrepancies: [],
        missing_receipt_steps: [],
        executive_summary: "Concluído com colega.",
        inspected_at: new Date().toISOString(),
      },
      tokensIn: 0,
      tokensOut: 0,
      costCents: 0,
    });

    const dbPeer = createInMemorySupabase({
      missions: [baseMission({ status: "running" })],
      steps: [baseStep({ specialist_key: "esp_comercial", risk_level: "seguro" })],
    });
    mockCreateAdminClient.mockReturnValue(dbPeer.client);
    mockResolveModelForOrg.mockResolvedValue({
      model: { modelId: "primary-spec" },
      provider: "openai",
      modelId: "gpt-6.1-terra",
      agentId: null,
      systemPromptOverride: null,
      publishedToolIds: null,
      operatorToolIds: null,
      skillNames: null,
      pipelineIds: null,
      maxSteps: 6,
    });
    mockResolveCandidates.mockResolvedValue([
      {
        model: { modelId: "peer-1" },
        provider: "openai",
        modelId: "gpt-6.1-terra",
        agentId: null,
        systemPromptOverride: null,
        publishedToolIds: null,
        operatorToolIds: null,
        skillNames: null,
        pipelineIds: null,
        maxSteps: 6,
      },
      {
        model: { modelId: "peer-2" },
        provider: "anthropic",
        modelId: "claude-sonnet-4-6",
        agentId: null,
        systemPromptOverride: null,
        publishedToolIds: null,
        operatorToolIds: null,
        skillNames: null,
        pipelineIds: null,
        maxSteps: 6,
      },
    ]);

    let peerResult: Record<string, unknown> | null = null;
    let callIdx = 0;
    mockRunGenerateText.mockImplementation(
      async (params: {
        model: { modelId: string };
        tools?: Record<string, { execute: (a: unknown) => Promise<unknown> }>;
      }) => {
        callIdx += 1;
        if (callIdx === 1) {
          peerResult = (await params.tools?.maestro_consult_peer_specialist?.execute({
            target_specialist: "esp_receita_erp",
            message: "Consulte o saldo das contas financeiras",
            allow_safe_writes: false,
          })) as Record<string, unknown>;
          return { text: "Consulta ao colega concluída.", totalUsage: { inputTokens: 10, outputTokens: 5 }, steps: [] };
        }
        if (params.model.modelId === "peer-1") {
          throw new Error("HTTP 429 rate limit no colega");
        }
        return { text: "Saldo verificado via fallback.", totalUsage: { inputTokens: 12, outputTokens: 8 }, steps: [] };
      },
    );

    await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: [],
    });

    expect(peerResult).toMatchObject({
      ok: true,
      peer_specialist: "esp_receita_erp",
      response: "Saldo verificado via fallback.",
    });
    expect(mockRunGenerateText).toHaveBeenCalledTimes(3);
  });
});
