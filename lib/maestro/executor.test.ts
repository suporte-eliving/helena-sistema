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
  mockChannelSend,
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
  mockChannelSend: vi.fn().mockResolvedValue({ externalId: "ext-msg-1" }),
}));

vi.mock("@/lib/channels", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    getAdapter: vi.fn(() => ({
      isConfigured: () => true,
      resolveRecipient: ({ phoneNumber }: { phoneNumber?: string | null }) => phoneNumber ?? null,
      send: mockChannelSend,
    })),
    resolveSessionRef: vi.fn((s: { id: string }) => ({ sessionId: s.id })),
  };
});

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

import { PROVIDERS_DE_MENSAGEM, PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";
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
import {
  UNIVERSAL_SUPPORT_READ_TOOLS,
  resolveSpecialistDomainToolNames,
  selectPublishableToolIdsForSpecialist,
} from "./specialists";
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
  const defaultMemberships =
    initial.tables && "user_organizations" in initial.tables
      ? initial.tables.user_organizations
      : initial.missions.map((m) => ({
          organization_id: m.organization_id,
          user_id: m.requested_by_user_id,
          role: m.requested_by_role,
          revoked_at: null,
          whatsapp_e164: "+5511999998888",
        }));
  const state = {
    missions: initial.missions.map((m) => ({ ...m })),
    steps: initial.steps.map((s) => ({ ...s })),
    tables: {
      ...(initial.tables ?? {}),
      user_organizations: defaultMemberships ?? [],
    } as Record<string, Array<Record<string, unknown>>>,
    missionUpdates: [] as Array<Record<string, unknown>>,
    stepUpdates: [] as Array<Record<string, unknown>>,
    tableDeletes: [] as Array<{ table: string; filters: Record<string, unknown> }>,
    tableRestores: [] as Array<{ table: string; payload: Record<string, unknown> }>,
    tableInserts: [] as Array<{ table: string; payload: Record<string, unknown> }>,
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
        const row = { id: `ins-${getRows(table).length + 1}`, ...p };
        getRows(table).push(row);
        state.tableInserts.push({ table, payload: { ...row } });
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
      ilike: (col: string, pattern: string) => {
        const needle = pattern.replace(/%/g, "").toLowerCase();
        filters.push((r) => String(r[col] ?? "").toLowerCase().includes(needle));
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
      not: (col: string, operator: string, val: unknown) => {
        if (operator === "is" && val === null) {
          filters.push((r) => r[col] !== null && r[col] !== undefined);
        }
        return builder;
      },
      contains: (col: string, val: Record<string, unknown>) => {
        filters.push((r) => {
          const obj = r[col];
          if (!obj || typeof obj !== "object") return false;
          return Object.entries(val).every(([k, v]) => (obj as Record<string, unknown>)[k] === v);
        });
        return builder;
      },
      order: () => builder,
      limit: () => builder,
      maybeSingle: () => {
        if (op === "insert") {
          const rows = getRows(table);
          return Promise.resolve({ data: rows[rows.length - 1] ?? null, error: null });
        }
        const { data, error } = execute();
        return Promise.resolve({ data: data[0] ?? null, error });
      },
      single: () => {
        if (op === "insert") {
          const rows = getRows(table);
          return Promise.resolve({ data: rows[rows.length - 1] ?? null, error: null });
        }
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

  it("aborta execução duplicada de passo quando CAS .eq('status','pending') em executarPassoDoEspecialista perde corrida", async () => {
    const db = createInMemorySupabase({
      missions: [baseMission({ status: "running" })],
      steps: [baseStep({ id: STEP_1_ID, status: "pending" })],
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

    // Simula outro processo reivindicando o passo exatamente antes do UPDATE para running
    const origFrom = db.client.from;
    db.client.from = (table: string) => {
      const builder = origFrom(table);
      if (table === "maestro_mission_steps") {
        const origUpdate = builder.update as (p: Record<string, unknown>) => unknown;
        builder.update = (p: Record<string, unknown>) => {
          if (p.status === "running") {
            db.state.steps[0]!.status = "running";
          }
          return origUpdate(p);
        };
      }
      return builder;
    };

    const writeHandler = vi.fn(async () => ({ ok: true }));
    await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: [fakeTool("crm_create_lead", "write", writeHandler)],
    });

    expect(mockRunGenerateText).not.toHaveBeenCalled();
    expect(writeHandler).not.toHaveBeenCalled();
    expect(mockInspectMission).not.toHaveBeenCalled();
  });

  it("impede execução dupla em confirmações simultâneas de passos distintos e faz rollback em lote parcial no confirmMaestroStep", async () => {
    const step1 = baseStep({
      id: STEP_1_ID,
      step_key: "passo_critico_1",
      risk_level: "critico",
      status: "awaiting_confirmation",
      confirmation_code: "SIM",
      confirmed_at: null,
    });
    const step2 = baseStep({
      id: STEP_2_ID,
      step_key: "passo_critico_2",
      risk_level: "critico",
      status: "awaiting_confirmation",
      confirmation_code: "SIM",
      confirmed_at: null,
    });

    // 1) Se a missão já está travada por outra confirmação concorrente, rejeita sem mutar steps
    const dbLocked = createInMemorySupabase({
      missions: [
        baseMission({
          status: "running",
          locked_by: "confirm:outro-user",
          locked_at: new Date().toISOString(),
        }),
      ],
      steps: [step1, step2],
    });
    mockCreateAdminClient.mockReturnValue(dbLocked.client);

    await expect(
      confirmMaestroStep({
        organizationId: ORG_ID,
        missionId: MISSION_ID,
        stepId: STEP_2_ID,
        userId: USER_ID,
        userRole: "manager",
        confirmationCode: "SIM",
      }),
    ).rejects.toThrow(/concorrente|retomada|confirmad/i);
    expect(dbLocked.state.steps[1]?.status).toBe("awaiting_confirmation");
    expect(mockRunGenerateText).not.toHaveBeenCalled();

    // 2) Confirmação em lote (step1 + step2) faz rollback completo quando um dos steps já saiu de awaiting_confirmation na corrida
    const dbPartial = createInMemorySupabase({
      missions: [baseMission({ status: "awaiting_confirmation", locked_by: null, locked_at: null })],
      steps: [
        { ...step1 },
        { ...step2 },
      ],
    });
    mockCreateAdminClient.mockReturnValue(dbPartial.client);
    const origFrom = dbPartial.client.from;
    let mutouNaCorrida = false;
    dbPartial.client.from = (table: string) => {
      const builder = origFrom(table);
      if (table === "maestro_mission_steps") {
        const origUpdate = builder.update as (p: Record<string, unknown>) => unknown;
        builder.update = (p: Record<string, unknown>) => {
          if (!mutouNaCorrida && p.status === "pending") {
            mutouNaCorrida = true;
            // Simula STEP_2 já tendo sido alterado concorrentemente antes do batch update
            dbPartial.state.steps[1]!.status = "running";
          }
          return origUpdate(p);
        };
      }
      return builder;
    };

    await expect(
      confirmMaestroStep({
        organizationId: ORG_ID,
        missionId: MISSION_ID,
        stepId: STEP_2_ID,
        additionalStepIds: [STEP_1_ID],
        userId: USER_ID,
        userRole: "manager",
        confirmationCode: "SIM",
      } as Parameters<typeof confirmMaestroStep>[0]),
    ).rejects.toThrow(/já foi confirmado|concorrente/i);

    // Rollback garante que STEP_1 voltou para awaiting_confirmation e a missão voltou para awaiting_confirmation sem lock
    expect(dbPartial.state.steps[0]?.status).toBe("awaiting_confirmation");
    expect(dbPartial.state.steps[0]?.confirmed_at).toBeNull();
    expect(dbPartial.state.missions[0]?.status).toBe("awaiting_confirmation");
    expect(dbPartial.state.missions[0]?.locked_at).toBeNull();
    expect(mockRunGenerateText).not.toHaveBeenCalled();
  });

  it("revalida papel vivo em user_organizations: rebaixa requested_by_role forjado e falha quando vínculo foi revogado", async () => {
    // 1) Missão forjada com requested_by_role='admin', mas usuário vivo é 'agent'
    const dbRebaixado = createInMemorySupabase({
      missions: [baseMission({ requested_by_role: "admin", status: "running" })],
      steps: [baseStep({ specialist_key: "esp_governanca_dados", risk_level: "seguro" })],
      tables: {
        user_organizations: [
          {
            organization_id: ORG_ID,
            user_id: USER_ID,
            role: "agent",
            revoked_at: null,
          },
        ],
      },
    });
    mockCreateAdminClient.mockReturnValue(dbRebaixado.client);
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

    let offeredTools: string[] = [];
    mockRunGenerateText.mockImplementation(async (params: { tools?: Record<string, unknown> }) => {
      offeredTools = Object.keys(params.tools ?? {});
      return { text: "Consulta ok.", totalUsage: { inputTokens: 5, outputTokens: 5 }, steps: [] };
    });

    await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: [
        fakeTool("crm_list_tasks", "read", async () => ({ items: [] }), "agent"),
        fakeTool("crm_toggle_system_function", "write", async () => ({ ok: true }), "admin"),
      ],
    });

    expect(offeredTools).not.toContain("crm_toggle_system_function");

    // 2) Vínculo revogado (revoked_at preenchido) -> falha missão e limpa lock sem chamar LLM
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
    const dbRevogado = createInMemorySupabase({
      missions: [
        baseMission({
          requested_by_role: "admin",
          status: "queued",
          locked_by: "web:1",
          locked_at: new Date().toISOString(),
        }),
      ],
      steps: [],
      tables: {
        user_organizations: [
          {
            organization_id: ORG_ID,
            user_id: USER_ID,
            role: "admin",
            revoked_at: new Date().toISOString(),
          },
        ],
      },
    });
    mockCreateAdminClient.mockReturnValue(dbRevogado.client);

    const resRevogado = await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      availableToolsOverride: [],
    });

    expect(resRevogado.mission.status).toBe("failed");
    expect(resRevogado.mission.error_message).toMatch(/revogad|permissão|vínculo/i);
    expect(dbRevogado.state.missions[0]?.locked_at).toBeNull();
    expect(mockRunGenerateText).not.toHaveBeenCalled();
  });

  it("reivindica missões travadas em status='reviewing' no claimAndRunPendingMaestroMissions", async () => {
    const stepConcluido = baseStep({
      id: STEP_1_ID,
      status: "completed",
      summary: "Etapa executada antes da queda.",
      tool_calls: [
        {
          tool_name: "crm_create_task",
          category: "write",
          args: { title: "Follow-up" },
          ok: true,
          result_preview: { id: "88888888-8888-4888-8888-888888888888" },
          duration_ms: 10,
          executed_at: new Date().toISOString(),
        },
      ],
    });

    const db = createInMemorySupabase({
      missions: [
        baseMission({
          status: "reviewing",
          attempts: 1,
          locked_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        }),
      ],
      steps: [stepConcluido],
    });
    mockCreateAdminClient.mockReturnValue(db.client);

    const workerRes = await claimAndRunPendingMaestroMissions({
      limit: 5,
      workerId: "worker-reviewing",
    });

    expect(workerRes.claimed).toBe(1);
    expect(workerRes.completed).toBe(1);
    expect(db.state.missions[0]?.status).toBe("completed");
    expect(mockInspectMission).toHaveBeenCalledTimes(1);
    expect(mockRunGenerateText).not.toHaveBeenCalled();
  });

  it("preserva lista vazia [] (não reabre tools), preserva overflow ao remover 1 tool (27->26) e bloqueia tools/módulos desligados no direct_read", async () => {
    // 1) publishedToolIds: [] -> ZERO tools liberadas (nunca reabrir todas!)
    const toolsBasicas = [
      fakeTool("crm_list_leads", "read", async () => ({})),
      fakeTool("crm_create_lead", "write", async () => ({})),
      fakeTool("crm_search_contacts", "read", async () => ({})),
    ];
    expect(
      filtrarToolsElegiveisPorVersaoPublicada({
        specialistKey: "esp_comercial",
        toolsElegiveis: toolsBasicas,
        publishedToolIds: [],
        operatorToolIds: [],
      }),
    ).toEqual([]);

    // 2) Remover 1 tool de esp_comercial (27 -> 26) NÃO derruba tools de overflow do domínio
    const default27 = selectPublishableToolIdsForSpecialist("esp_comercial", 27);
    const todasDominio = resolveSpecialistDomainToolNames("esp_comercial");
    const overflowTool = todasDominio.find((t) => !default27.includes(t));
    expect(overflowTool).toBeDefined();
    const universalSet = new Set<string>(UNIVERSAL_SUPPORT_READ_TOOLS);
    const removida = default27.find((t) => !universalSet.has(t))!;
    expect(removida).toBeDefined();
    const vinteSeis = default27.filter((t) => t !== removida);
    const mantida = vinteSeis.find((t) => !universalSet.has(t))!;

    const filtradas26 = filtrarToolsElegiveisPorVersaoPublicada({
      specialistKey: "esp_comercial",
      toolsElegiveis: [
        fakeTool(removida, "write", async () => ({})),
        fakeTool(mantida, "read", async () => ({})),
        fakeTool(overflowTool!, "read", async () => ({})),
      ],
      publishedToolIds: vinteSeis,
      operatorToolIds: vinteSeis,
    }).map((t) => t.name);

    expect(filtradas26).not.toContain(removida);
    expect(filtradas26).toContain(mantida);
    expect(filtradas26).toContain(overflowTool!);

    // Se o admin desabilitou explicitamente uma tool (inclusive universal ou overflow) em disabledToolIds, ela é bloqueada
    const filtradasComDisabled = filtrarToolsElegiveisPorVersaoPublicada({
      specialistKey: "esp_comercial",
      toolsElegiveis: [
        fakeTool("crm_search_contacts", "read", async () => ({})),
        fakeTool(overflowTool!, "read", async () => ({})),
        fakeTool(mantida, "read", async () => ({})),
      ],
      publishedToolIds: vinteSeis,
      operatorToolIds: vinteSeis,
      disabledToolIds: ["crm_search_contacts", overflowTool!],
    }).map((t) => t.name);
    expect(filtradasComDisabled).not.toContain("crm_search_contacts");
    expect(filtradasComDisabled).not.toContain(overflowTool!);
    expect(filtradasComDisabled).toContain(mantida);

    // 3) direct_read aplica filtrarToolsElegiveisPorVersaoPublicada E bloqueia módulo desligado mesmo para manager/admin não-platform-admin
    const dbDirect = createInMemorySupabase({
      missions: [
        baseMission({
          raw_text: "Qual o status dos leads e do estúdio hoje?",
          requested_by_role: "admin",
          status: "queued",
        }),
      ],
      steps: [],
    });
    mockCreateAdminClient.mockReturnValue(dbDirect.client);
    mockResolveCandidates.mockResolvedValue([
      {
        model: { modelId: "m1" },
        provider: "openai",
        modelId: "gpt-6.1-sol",
        agentId: "agent-orq",
        systemPromptOverride: null,
        // Admin manteve crm_list_leads, mas desabilitou crm_get_pipeline_forecast
        publishedToolIds: ["crm_list_leads", "crm_get_estudio_status_and_assets"],
        operatorToolIds: ["crm_list_leads", "crm_get_estudio_status_and_assets"],
        skillNames: null,
        pipelineIds: null,
        maxSteps: 6,
      },
    ]);

    let directToolsOffered: string[] = [];
    mockRunGenerateText.mockImplementation(async (params: { tools?: Record<string, unknown> }) => {
      directToolsOffered = Object.keys(params.tools ?? {});
      return { text: "Resumo pronto.", totalUsage: { inputTokens: 10, outputTokens: 5 }, steps: [] };
    });

    await executeMaestroMission({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      isPlatformAdmin: false,
      availableToolsOverride: [
        fakeTool("crm_list_leads", "read", async () => ({ items: [] })),
        fakeTool("crm_get_pipeline_forecast", "read", async () => ({})),
        fakeTool("crm_get_estudio_status_and_assets", "read", async () => ({})),
      ],
    });

    expect(directToolsOffered).toContain("crm_list_leads");
    // Desabilitada pelo admin na versão publicada do orquestrador -> bloqueada!
    expect(directToolsOffered).not.toContain("crm_get_pipeline_forecast");
    // Módulo `estudio_conteudo` desligado no blueprint -> bloqueada para admin não-platform-admin!
    expect(directToolsOffered).not.toContain("crm_get_estudio_status_and_assets");
  });

  it("entrega resposta WhatsApp recuperada filtrando contato por telefone (>200 contatos), sessão telefônica e idempotência sem criar contato/conversa sintética", async () => {
    const providerTelefone = PROVIDERS_DE_TELEFONE[0]!;
    const providerNaoTelefone = PROVIDERS_DE_MENSAGEM.find(
      (p) => !(PROVIDERS_DE_TELEFONE as readonly string[]).includes(p),
    )!;
    const muitosContatos = Array.from({ length: 220 }, (_, i) => ({
      id: `contact-noise-${i}`,
      organization_id: ORG_ID,
      phone_number: `+551188880${String(i).padStart(4, "0")}`,
      wa_identity: null,
      wa_lid: null,
    }));
    const contatoAlvo = {
      id: "contact-member-221",
      organization_id: ORG_ID,
      phone_number: "11999998888", // 11 dígitos sem 55, além do 200º registro!
      wa_identity: null,
      wa_lid: null,
    };

    const stepConcluido = baseStep({
      id: STEP_1_ID,
      status: "completed",
      summary: "Missão finalizada.",
      tool_calls: [
        {
          tool_name: "crm_create_task",
          category: "write",
          args: {},
          ok: true,
          result_preview: { id: "88888888-8888-4888-8888-888888888888" },
          duration_ms: 10,
          executed_at: new Date().toISOString(),
        },
      ],
    });

    const wrapWithLimit = (db: ReturnType<typeof createInMemorySupabase>) => {
      const origFrom = db.client.from;
      db.client.from = (table: string) => {
        const b = origFrom(table);
        let lim: number | null = null;
        b.limit = (n: number) => {
          lim = n;
          return b;
        };
        const origThen = b.then as (
          r: (v: { data: unknown[]; error: null }) => unknown,
        ) => Promise<unknown>;
        b.then = (resolve: (v: { data: unknown[]; error: null }) => unknown) =>
          origThen((res) =>
            resolve({
              data: lim !== null && Array.isArray(res.data) ? res.data.slice(0, lim) : res.data,
              error: res.error,
            }),
          );
        return b;
      };
    };

    // 1) Com conversa prévia ligada ao contato >200: grava em messages, usa sessão telefônica e não cria contato/conversa sintética
    const dbComConv = createInMemorySupabase({
      missions: [
        baseMission({
          origin_channel: "whatsapp",
          status: "reviewing",
          attempts: 1,
          locked_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        }),
      ],
      steps: [stepConcluido],
      tables: {
        contacts: [...muitosContatos, contatoAlvo],
        conversations: [
          {
            id: "conv-existing-221",
            organization_id: ORG_ID,
            contact_id: contatoAlvo.id,
            channel_session_id: "sess-social", // conversa anterior em canal não-telefônico -> deve cair para sess-phone!
            is_group: false,
            group_chat_id: null,
            provider_conversation_id: null,
            last_message_at: "2026-11-23T11:00:00Z",
          },
        ],
        messages: [],
        channel_sessions: [
          {
            id: "sess-social",
            organization_id: ORG_ID,
            provider: providerNaoTelefone,
            status: "connected",
            updated_at: "2026-11-23T12:00:00Z",
          },
          {
            id: "sess-phone",
            organization_id: ORG_ID,
            provider: providerTelefone,
            status: "connected",
            updated_at: "2026-11-23T11:00:00Z",
          },
        ],
      },
    });
    wrapWithLimit(dbComConv);
    mockCreateAdminClient.mockReturnValue(dbComConv.client);

    await claimAndRunPendingMaestroMissions({
      limit: 5,
      workerId: "worker-wa-recover-1",
    });

    expect(mockChannelSend).toHaveBeenCalledTimes(1);
    expect(mockChannelSend).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionRef: { sessionId: "sess-phone" },
      }),
    );
    expect(dbComConv.state.tableInserts.filter((i) => i.table === "contacts")).toHaveLength(0);
    expect(dbComConv.state.tableInserts.filter((i) => i.table === "conversations")).toHaveLength(0);
    const msgInserts = dbComConv.state.tableInserts.filter((i) => i.table === "messages");
    expect(msgInserts).toHaveLength(1);
    expect(msgInserts[0]?.payload).toMatchObject({
      conversation_id: "conv-existing-221",
      metadata: { maestro_mission_id: MISSION_ID },
    });
    expect(
      (dbComConv.state.missions[0]?.inspector_verdict as Record<string, unknown>)
        ?.whatsapp_recovered_delivered_at,
    ).toEqual(expect.any(String));

    // 2) Sem conversa prévia: NÃO cria contato nem conversa na Inbox (evita trg_conversation_routing_requested) e trava idempotência via inspector_verdict
    mockChannelSend.mockClear();
    const dbSemConv = createInMemorySupabase({
      missions: [
        baseMission({
          origin_channel: "whatsapp",
          status: "reviewing",
          attempts: 1,
          locked_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        }),
      ],
      steps: [stepConcluido],
      tables: {
        contacts: [...muitosContatos],
        conversations: [],
        messages: [],
        channel_sessions: [
          {
            id: "sess-social",
            organization_id: ORG_ID,
            provider: providerNaoTelefone,
            status: "connected",
            updated_at: "2026-11-23T12:00:00Z",
          },
          {
            id: "sess-phone",
            organization_id: ORG_ID,
            provider: providerTelefone,
            status: "connected",
            updated_at: "2026-11-23T11:00:00Z",
          },
        ],
      },
    });
    wrapWithLimit(dbSemConv);
    mockCreateAdminClient.mockReturnValue(dbSemConv.client);

    await claimAndRunPendingMaestroMissions({
      limit: 5,
      workerId: "worker-wa-recover-2",
    });

    expect(mockChannelSend).toHaveBeenCalledTimes(1);
    expect(dbSemConv.state.tableInserts.filter((i) => i.table === "contacts")).toHaveLength(0);
    expect(dbSemConv.state.tableInserts.filter((i) => i.table === "conversations")).toHaveLength(0);
    expect(dbSemConv.state.tableInserts.filter((i) => i.table === "messages")).toHaveLength(0);
    const carimboEntrega = (
      dbSemConv.state.missions[0]?.inspector_verdict as Record<string, unknown>
    )?.whatsapp_recovered_delivered_at;
    expect(typeof carimboEntrega).toBe("string");

    // Reexecução de recuperação da mesma missão NÃO envia segunda vez (idempotência por whatsapp_recovered_delivered_at)
    dbSemConv.state.missions[0]!.status = "reviewing";
    dbSemConv.state.missions[0]!.attempts = 1;
    dbSemConv.state.missions[0]!.locked_at = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    await claimAndRunPendingMaestroMissions({
      limit: 5,
      workerId: "worker-wa-recover-3",
    });
    expect(mockChannelSend).toHaveBeenCalledTimes(1);
  });

  it("pula step paralelo já failed sem falso claimedByOther ao confirmar step crítico ou recuperar missão running", async () => {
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

    // 1) confirmMaestroStep quando outro ramo independente já está `failed`
    const stepFalhoRamoA = baseStep({
      id: STEP_1_ID,
      step_key: "ramo_a_falho",
      wave_index: 0,
      risk_level: "seguro",
      status: "failed",
      error_message: "Falha anterior no ramo A",
    });
    const stepCriticoRamoB = baseStep({
      id: STEP_2_ID,
      step_key: "ramo_b_critico",
      wave_index: 1,
      depends_on: [],
      specialist_key: "esp_atendimento",
      risk_level: "critico",
      status: "awaiting_confirmation",
      confirmation_code: "SIM",
      confirmed_at: null,
    });

    const dbConfirm = createInMemorySupabase({
      missions: [baseMission({ status: "awaiting_confirmation", locked_by: null, locked_at: null })],
      steps: [stepFalhoRamoA, stepCriticoRamoB],
    });
    mockCreateAdminClient.mockReturnValue(dbConfirm.client);

    mockRunGenerateText.mockResolvedValueOnce({
      text: "Ramo B executado após confirmação.",
      totalUsage: { inputTokens: 10, outputTokens: 5 },
      steps: [],
    });

    const confirmRes = await confirmMaestroStep({
      organizationId: ORG_ID,
      missionId: MISSION_ID,
      stepId: STEP_2_ID,
      userId: USER_ID,
      userRole: "manager",
      confirmationCode: "SIM",
    });

    expect(mockRunGenerateText).toHaveBeenCalledTimes(1);
    expect(mockInspectMission).toHaveBeenCalledTimes(1);
    expect(confirmRes.mission.status).toBe("partial");
    expect(confirmRes.mission.locked_at).toBeNull();
    expect(dbConfirm.state.steps.find((s) => s.id === STEP_1_ID)?.status).toBe("failed");
    expect(dbConfirm.state.steps.find((s) => s.id === STEP_2_ID)?.status).toBe("completed");

    // 2) claimAndRunPendingMaestroMissions recuperando missão `running` com um step `failed` e outro `running` sem escrita
    mockInspectMission.mockClear();
    mockRunGenerateText.mockClear();
    mockRunGenerateText.mockResolvedValueOnce({
      text: "Ramo B recuperado com sucesso.",
      totalUsage: { inputTokens: 8, outputTokens: 4 },
      steps: [],
    });

    const dbRecover = createInMemorySupabase({
      missions: [
        baseMission({
          status: "running",
          attempts: 1,
          locked_by: "worker-antigo",
          locked_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
        }),
      ],
      steps: [
        baseStep({
          id: STEP_1_ID,
          step_key: "ramo_a_falho",
          wave_index: 0,
          risk_level: "seguro",
          status: "failed",
          error_message: "Erro prévio",
        }),
        baseStep({
          id: STEP_2_ID,
          step_key: "ramo_b_travado",
          wave_index: 0,
          risk_level: "seguro",
          status: "running",
          tool_calls: [],
        }),
      ],
    });
    mockCreateAdminClient.mockReturnValue(dbRecover.client);

    const recoverRes = await claimAndRunPendingMaestroMissions({
      limit: 5,
      workerId: "worker-recover-failed-sibling",
    });

    expect(recoverRes.claimed).toBe(1);
    expect(recoverRes.completed).toBe(1);
    expect(mockRunGenerateText).toHaveBeenCalledTimes(1);
    expect(mockInspectMission).toHaveBeenCalledTimes(1);
    expect(dbRecover.state.missions[0]?.status).toBe("partial");
    expect(dbRecover.state.missions[0]?.locked_at).toBeNull();
    expect(dbRecover.state.steps.find((s) => s.id === STEP_1_ID)?.status).toBe("failed");
    expect(dbRecover.state.steps.find((s) => s.id === STEP_2_ID)?.status).toBe("completed");
  });
});
