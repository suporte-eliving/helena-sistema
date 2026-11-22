/* eslint-disable @typescript-eslint/no-explicit-any */
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { z } from "zod";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(),
}));

vi.mock("@/lib/ai/agents/publish", () => ({
  publishAgentVersion: vi.fn(),
}));

vi.mock("@/lib/ai/agents/router-members-http", () => ({
  replaceRouterMembersHttp: vi.fn(),
}));

vi.mock("@/lib/ai/budget/check", () => ({
  getBudgetStatus: vi.fn(),
}));

vi.mock("@/lib/ai/agents/escopo", () => ({
  validarEscopoDaVersao: vi.fn(async () => ({ ok: true as const })),
  codigoDoEscopo: vi.fn(() => "validation_failed"),
  mensagemDoEscopo: vi.fn(() => "escopo inválido"),
}));

vi.mock("@/lib/instalacao/ambiente", () => ({
  lerAmbiente: vi.fn(() => ({
    chavesDeProvedor: {
      openai: true,
      anthropic: true,
      google: false,
    },
  })),
}));

import {
  ESQUEMA_SEM_PADRAO_PADRAO,
  esquemaParaOProvedor,
} from "@/lib/agent-engine/edge/llm/stable-prefix";
import type { McpContext } from "../types";
import { crmSaveOrgMemory } from "./evolucao";
import { crmCreateOrUpdateAiAgentDraft } from "./maestro-arquitetura-ia";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const AGENT_ID = "33333333-3333-4333-8333-333333333333";
const PUB_VERSION_ID = "44444444-4444-4444-8444-444444444444";
const DRAFT_VERSION_ID = "55555555-5555-4555-8555-555555555555";
const CRED_ID = "66666666-6666-4666-8666-666666666666";
const CHANNEL_ID = "77777777-7777-4777-8777-777777777777";
const PIPELINE_ID = "88888888-8888-4888-8888-888888888888";
const KS_ID = "99999999-9999-4999-8999-999999999999";
const FLOW_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const PUBLISHED_VERSION_ROW = {
  id: PUB_VERSION_ID,
  organization_id: ORG_ID,
  agent_id: AGENT_ID,
  version_number: 3,
  status: "published",
  provider: "openai",
  model: "gpt-4o",
  credential_id: CRED_ID,
  system_prompt: "Prompt original publicado do consultor comercial.",
  tool_ids: ["crm_search_contacts", "crm_draft_proposal"],
  operator_enabled: true,
  operator_model: "gpt-4o-mini",
  operator_tool_ids: ["crm_move_lead_stage", "crm_update_lead"],
  pipeline_ids: [PIPELINE_ID],
  knowledge_source_ids: [KS_ID],
  skill_names: ["caio-calculo-tres-cenarios"],
  channel_session_id: CHANNEL_ID,
  handoff_keywords: ["supervisor", "gerente"],
  handoff_tool_enabled: false,
  handoff_legal_enabled: false,
  proposal_ai_draft_enabled: false,
  cases_enabled: true,
  split_messages: true,
  split_max_chars: 320,
  max_steps: 15,
  token_budget: 80000,
  cost_budget_cents: 200,
  history_message_window: 30,
  history_token_window: 12000,
  image_vision_enabled: false,
  inbound_debounce_ms: 4500,
  reply_min_interval_ms: 1500,
  multimodal_input: false,
  video_frames_enabled: true,
  voz_enabled: true,
  voz_quando: "sempre",
  provisioning_origin: "onboarding",
  followup: {
    enabled: true,
    flow_pointer_ids: [FLOW_ID],
    send_window: { start: "08:00", end: "18:00", weekdays: [1, 2, 3, 4, 5] },
    callback_enabled: true,
    quando_ha_compromisso: "adiar",
  },
  trigger_config: {
    events: ["message"],
    filters: {
      ignore_groups: false,
      ignore_self: true,
      keyword_regex: "orcamento",
      business_hours: {
        timezone: "America/Sao_Paulo",
        start: "09:00",
        end: "18:00",
        weekdays: [1, 2, 3, 4, 5],
        notice: "Voltamos no próximo dia útil.",
      },
      include_tags: ["vip"],
      exclude_tags: ["bloqueado"],
      include_pipeline_ids: [PIPELINE_ID],
      exclude_pipeline_ids: [],
      include_sources: ["instagram"],
      exclude_sources: ["spam"],
    },
    concurrency: "one_per_contact",
  },
};

interface MockState {
  agentRow: Record<string, unknown> | null;
  versionRows: Array<Record<string, unknown>>;
  insertedVersion: Record<string, unknown> | null;
  updatedVersion: Record<string, unknown> | null;
  insertedAgent: Record<string, unknown> | null;
}

function criarMockSupabase(state: MockState) {
  const supabase: any = {
    from(table: string) {
      if (table === "ai_models") {
        const b: any = {
          select: () => b,
          eq: () => Promise.resolve({ count: 0, data: [], error: null }),
        };
        return b;
      }

      if (table === "ai_agents") {
        let mode: "select" | "insert" | "update" | "delete" = "select";
        let payload: Record<string, unknown> | null = null;
        const b: any = {
          select() {
            return b;
          },
          insert(row: Record<string, unknown>) {
            mode = "insert";
            payload = row;
            state.insertedAgent = row;
            return b;
          },
          update(patch: Record<string, unknown>) {
            mode = "update";
            payload = patch;
            return b;
          },
          delete() {
            mode = "delete";
            return b;
          },
          eq() {
            if (mode === "update" || mode === "delete") {
              return {
                eq: () => Promise.resolve({ error: null }),
              };
            }
            return b;
          },
          maybeSingle() {
            return Promise.resolve({ data: state.agentRow, error: null });
          },
          single() {
            return Promise.resolve({
              data: { id: AGENT_ID, ...(payload ?? {}) },
              error: null,
            });
          },
        };
        return b;
      }

      if (table === "ai_agent_versions") {
        let mode: "select" | "insert" | "update" = "select";
        let selectCols = "*";
        const filters: Record<string, unknown> = {};
        let insertPayload: Record<string, unknown> | null = null;
        let updatePayload: Record<string, unknown> | null = null;

        const matchingRows = () =>
          state.versionRows
            .filter((row) =>
              Object.entries(filters).every(([k, v]) => row[k] === v),
            )
            .sort((a, b) => Number(b.version_number ?? 0) - Number(a.version_number ?? 0));

        const b: any = {
          select(cols: string) {
            selectCols = cols;
            return b;
          },
          insert(row: Record<string, unknown>) {
            mode = "insert";
            insertPayload = row;
            state.insertedVersion = row;
            return b;
          },
          update(patch: Record<string, unknown>) {
            mode = "update";
            updatePayload = patch;
            state.updatedVersion = patch;
            return b;
          },
          eq(col: string, val: unknown) {
            filters[col] = val;
            return b;
          },
          order() {
            return b;
          },
          limit() {
            return b;
          },
          maybeSingle() {
            const found = matchingRows()[0] ?? null;
            if (selectCols === "version_number") {
              return Promise.resolve({
                data: found ? { version_number: found.version_number } : null,
                error: null,
              });
            }
            return Promise.resolve({ data: found, error: null });
          },
          single() {
            if (mode === "insert") {
              return Promise.resolve({
                data: { id: "new-draft-id", ...(insertPayload ?? {}) },
                error: null,
              });
            }
            if (mode === "update") {
              const found = matchingRows()[0] ?? {};
              return Promise.resolve({
                data: { ...found, ...(updatePayload ?? {}) },
                error: null,
              });
            }
            return Promise.resolve({ data: matchingRows()[0] ?? null, error: null });
          },
        };
        return b;
      }

      throw new Error(`tabela não mockada: ${table}`);
    },
  };

  const ctx: McpContext = {
    organizationId: ORG_ID,
    role: "admin",
    actor: { type: "user", id: USER_ID, role: "admin" },
    apiTokenId: "tok-test",
    requestId: "req-test",
    supabase,
  };

  return { ctx };
}

const inputSchemaObject = z.object(crmCreateOrUpdateAiAgentDraft.inputSchema);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("crm_create_or_update_ai_agent_draft — clonagem não-destrutiva", () => {
  it("clona todos os campos da versão publicada quando edita agente sem draft_version_id", async () => {
    const state: MockState = {
      agentRow: {
        id: AGENT_ID,
        archived_at: null,
        published_version_id: PUB_VERSION_ID,
      },
      versionRows: [PUBLISHED_VERSION_ROW],
      insertedVersion: null,
      updatedVersion: null,
      insertedAgent: null,
    };
    const { ctx } = criarMockSupabase(state);

    // Passa pelo Zod schema real para garantir que `.default(...)` não apague campos omitidos.
    const parsedInput = inputSchemaObject.parse({
      agent_id: AGENT_ID,
      system_prompt: "Novo prompt atualizado para atendimento consultivo.",
    });

    const resultado = (await crmCreateOrUpdateAiAgentDraft.handler(parsedInput, ctx)) as {
      acao: string;
      agent_id: string;
      version: Record<string, unknown>;
    };

    expect(resultado.acao).toBe("rascunho_criado");
    expect(state.insertedVersion).not.toBeNull();
    expect(state.insertedVersion).toMatchObject({
      organization_id: ORG_ID,
      agent_id: AGENT_ID,
      version_number: 4,
      status: "draft",
      created_by: USER_ID,
      system_prompt: "Novo prompt atualizado para atendimento consultivo.",
      provider: "openai",
      model: "gpt-4o",
      credential_id: CRED_ID,
      channel_session_id: CHANNEL_ID,
      tool_ids: ["crm_search_contacts", "crm_draft_proposal"],
      operator_enabled: true,
      operator_model: "gpt-4o-mini",
      operator_tool_ids: ["crm_move_lead_stage", "crm_update_lead"],
      pipeline_ids: [PIPELINE_ID],
      knowledge_source_ids: [KS_ID],
      skill_names: ["caio-calculo-tres-cenarios"],
      cases_enabled: true,
      voz_enabled: true,
      voz_quando: "sempre",
      followup: PUBLISHED_VERSION_ROW.followup,
      trigger_config: PUBLISHED_VERSION_ROW.trigger_config,
      handoff_keywords: ["supervisor", "gerente"],
      handoff_tool_enabled: false,
      handoff_legal_enabled: false,
      proposal_ai_draft_enabled: false,
      image_vision_enabled: false,
      split_messages: true,
      split_max_chars: 320,
      max_steps: 15,
      token_budget: 80000,
      cost_budget_cents: 200,
      history_message_window: 30,
      history_token_window: 12000,
      inbound_debounce_ms: 4500,
      reply_min_interval_ms: 1500,
      multimodal_input: false,
      video_frames_enabled: true,
    });
    // `provisioning_origin` não deve ser clonado para rascunho editado por humano.
    expect(state.insertedVersion).not.toHaveProperty("provisioning_origin");
    // Clonagem profunda: objetos JSONB não compartilham referência com a linha publicada.
    expect(state.insertedVersion?.trigger_config).not.toBe(PUBLISHED_VERSION_ROW.trigger_config);
    expect(state.insertedVersion?.followup).not.toBe(PUBLISHED_VERSION_ROW.followup);
  });

  it("sobrescreve apenas campos explícitos (inclusive null e arrays) mantendo o restante da versão publicada", async () => {
    const state: MockState = {
      agentRow: {
        id: AGENT_ID,
        archived_at: null,
        published_version_id: PUB_VERSION_ID,
      },
      versionRows: [PUBLISHED_VERSION_ROW],
      insertedVersion: null,
      updatedVersion: null,
      insertedAgent: null,
    };
    const { ctx } = criarMockSupabase(state);

    const parsedInput = inputSchemaObject.parse({
      agent_id: AGENT_ID,
      channel_session_id: null,
      skill_names: null,
      tool_ids: ["crm_get_contact"],
    });

    await crmCreateOrUpdateAiAgentDraft.handler(parsedInput, ctx);

    expect(state.insertedVersion).toMatchObject({
      system_prompt: PUBLISHED_VERSION_ROW.system_prompt,
      channel_session_id: null,
      skill_names: null,
      tool_ids: ["crm_get_contact"],
      // Campos omitidos preservados intactos:
      cases_enabled: true,
      voz_enabled: true,
      voz_quando: "sempre",
      followup: PUBLISHED_VERSION_ROW.followup,
      trigger_config: PUBLISHED_VERSION_ROW.trigger_config,
      credential_id: CRED_ID,
      pipeline_ids: [PIPELINE_ID],
      knowledge_source_ids: [KS_ID],
      operator_enabled: true,
      operator_tool_ids: ["crm_move_lead_stage", "crm_update_lead"],
    });
  });

  it("ao atualizar draft existente (draft_version_id), envia UPDATE apenas nos campos informados", async () => {
    const existingDraft = {
      ...PUBLISHED_VERSION_ROW,
      id: DRAFT_VERSION_ID,
      version_number: 4,
      status: "draft",
    };
    const state: MockState = {
      agentRow: {
        id: AGENT_ID,
        archived_at: null,
        published_version_id: PUB_VERSION_ID,
      },
      versionRows: [PUBLISHED_VERSION_ROW, existingDraft],
      insertedVersion: null,
      updatedVersion: null,
      insertedAgent: null,
    };
    const { ctx } = criarMockSupabase(state);

    const parsedInput = inputSchemaObject.parse({
      agent_id: AGENT_ID,
      draft_version_id: DRAFT_VERSION_ID,
      system_prompt: "Ajuste cirúrgico somente no prompt do rascunho.",
    });

    const resultado = (await crmCreateOrUpdateAiAgentDraft.handler(parsedInput, ctx)) as {
      acao: string;
    };

    expect(resultado.acao).toBe("rascunho_atualizado");
    expect(state.insertedVersion).toBeNull();
    expect(state.updatedVersion).toEqual({
      system_prompt: "Ajuste cirúrgico somente no prompt do rascunho.",
    });
  });

  it("clona versão mais recente quando agente ainda não tem published_version_id", async () => {
    const draftV1 = {
      ...PUBLISHED_VERSION_ROW,
      id: DRAFT_VERSION_ID,
      version_number: 1,
      status: "draft",
    };
    const state: MockState = {
      agentRow: {
        id: AGENT_ID,
        archived_at: null,
        published_version_id: null,
      },
      versionRows: [draftV1],
      insertedVersion: null,
      updatedVersion: null,
      insertedAgent: null,
    };
    const { ctx } = criarMockSupabase(state);

    const parsedInput = inputSchemaObject.parse({
      agent_id: AGENT_ID,
      max_steps: 20,
    });

    await crmCreateOrUpdateAiAgentDraft.handler(parsedInput, ctx);

    expect(state.insertedVersion).toMatchObject({
      version_number: 2,
      max_steps: 20,
      cases_enabled: true,
      voz_enabled: true,
      followup: draftV1.followup,
      trigger_config: draftV1.trigger_config,
      channel_session_id: CHANNEL_ID,
      tool_ids: draftV1.tool_ids,
    });
  });

  it("cria novo assistente com defaults seguros quando agent_id é omitido", async () => {
    const state: MockState = {
      agentRow: null,
      versionRows: [],
      insertedVersion: null,
      updatedVersion: null,
      insertedAgent: null,
    };
    const { ctx } = criarMockSupabase(state);

    const parsedInput = inputSchemaObject.parse({
      name: "Consultor Novo",
      provider: "openai",
      model: "gpt-4o",
      system_prompt: "Você é um consultor comercial focado em qualificação.",
    });

    const resultado = (await crmCreateOrUpdateAiAgentDraft.handler(parsedInput, ctx)) as {
      acao: string;
    };

    expect(resultado.acao).toBe("agente_e_rascunho_criados");
    expect(state.insertedAgent).toMatchObject({
      name: "Consultor Novo",
      model: "gpt-4o",
    });
    expect(state.insertedVersion).toMatchObject({
      version_number: 1,
      status: "draft",
      provider: "openai",
      model: "gpt-4o",
      tool_ids: [],
      pipeline_ids: [],
      knowledge_source_ids: [],
      operator_enabled: false,
      operator_tool_ids: [],
      cases_enabled: false,
      voz_enabled: false,
      voz_quando: "espelhar",
      handoff_tool_enabled: true,
      handoff_legal_enabled: true,
    });
  });

  it("recusa draft_version_id sem agent_id e criação sem provider/model/system_prompt", async () => {
    const state: MockState = {
      agentRow: null,
      versionRows: [],
      insertedVersion: null,
      updatedVersion: null,
      insertedAgent: null,
    };
    const { ctx } = criarMockSupabase(state);

    await expect(
      crmCreateOrUpdateAiAgentDraft.handler(
        inputSchemaObject.parse({ draft_version_id: DRAFT_VERSION_ID }),
        ctx,
      ),
    ).rejects.toMatchObject({ status: 422, code: "validation_failed" });

    await expect(
      crmCreateOrUpdateAiAgentDraft.handler(
        inputSchemaObject.parse({ name: "Sem Modelo" }),
        ctx,
      ),
    ).rejects.toMatchObject({ status: 422, code: "validation_failed" });
  });

  it("mantém peso em tokens dentro da faixa da cerca (peso-das-ferramentas)", async () => {
    const medir = async (tool: { name: string; description: string; inputSchema: Record<string, z.ZodTypeAny> }) => {
      const parameters = await esquemaParaOProvedor(z.object(tool.inputSchema), {
        semPadrao: ESQUEMA_SEM_PADRAO_PADRAO,
      });
      return countTokens(JSON.stringify({ name: tool.name, description: tool.description, parameters }));
    };

    const draftTokens = await medir(crmCreateOrUpdateAiAgentDraft);
    const saveMemoryTokens = await medir(crmSaveOrgMemory);

    expect(draftTokens, `crm_create_or_update_ai_agent_draft=${draftTokens}`).toBeLessThanOrEqual(1262);
    expect(draftTokens, `crm_create_or_update_ai_agent_draft=${draftTokens}`).toBeGreaterThanOrEqual(
      Math.ceil(0.9 * 1262),
    );
    expect(saveMemoryTokens, `crm_save_org_memory=${saveMemoryTokens}`).toBeLessThanOrEqual(285);
    expect(saveMemoryTokens, `crm_save_org_memory=${saveMemoryTokens}`).toBeGreaterThanOrEqual(
      Math.ceil(0.9 * 285),
    );
  });
});
