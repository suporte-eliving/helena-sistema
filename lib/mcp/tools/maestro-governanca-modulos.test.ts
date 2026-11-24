/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(),
}));

vi.mock("@/lib/instalacao/modulos", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    esquecerMemoDosModulos: vi.fn(),
    gravarModulo: vi.fn(async () => undefined),
    moduloLigado: vi.fn(async () => true),
  };
});

import { FORA_DO_OPERADOR_CLIENT_SAFE } from "@/lib/maestro/specialists";
import type { McpContext } from "../types";
import {
  autoAtivarModuloECapacidadeDaTool,
  crmToggleSystemFunction,
} from "./maestro-governanca-modulos";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const AGENT_ID = "33333333-3333-4333-8333-333333333333";
const V1_ID = "44444444-4444-4444-8444-444444444441";
const V2_DRAFT_ID = "44444444-4444-4444-8444-444444444442";
const V3_NEW_ID = "44444444-4444-4444-8444-444444444443";

function makeBaseVersion(overrides: Record<string, unknown> = {}) {
  return {
    id: V1_ID,
    organization_id: ORG_ID,
    agent_id: AGENT_ID,
    version_number: 1,
    status: "published",
    provider: "openai",
    model: "gpt-4.1",
    credential_id: null,
    system_prompt: "Prompt de atendimento comercial padrão.",
    tool_ids: ["crm_list_leads"],
    operator_enabled: true,
    operator_model: null,
    operator_tool_ids: ["crm_list_leads"],
    pipeline_ids: [],
    knowledge_source_ids: [],
    skill_names: null,
    channel_session_id: null,
    trigger_config: { events: ["message"], filters: {}, concurrency: "one_per_conversation" },
    max_steps: 10,
    token_budget: 50000,
    cost_budget_cents: 50,
    history_message_window: 20,
    history_token_window: 8000,
    handoff_keywords: ["humano"],
    handoff_tool_enabled: true,
    handoff_legal_enabled: true,
    image_vision_enabled: true,
    proposal_ai_draft_enabled: true,
    cases_enabled: false,
    split_messages: false,
    split_max_chars: 600,
    inbound_debounce_ms: null,
    reply_min_interval_ms: null,
    followup: { enabled: false, flow_pointer_ids: [], send_window: null },
    voz_enabled: false,
    voz_quando: "espelhar",
    multimodal_input: true,
    video_frames_enabled: false,
    provisioning_origin: null,
    created_by: USER_ID,
    published_at: "2026-11-20T00:00:00.000Z",
    superseded_at: null,
    ...overrides,
  };
}

function createFakeSupabase(opts: {
  versions: Array<Record<string, unknown>>;
  agentConfig?: Record<string, unknown>;
  forceInsertError?: { code?: string; message: string } | null;
  platformAdminRow?: { user_id: string; scope: string; revoked_at: string | null } | null;
}) {
  const state = {
    agent: {
      id: AGENT_ID,
      organization_id: ORG_ID,
      name: "Assistente Comercial",
      config: opts.agentConfig ?? {},
      is_default: true,
      published_version_id: V1_ID,
      archived_at: null,
    },
    versions: opts.versions.map((v) => ({ ...v })),
    insertedPayloads: [] as Array<Record<string, unknown>>,
    modulosUpserts: [] as Array<Record<string, unknown>>,
  };

  let seq = 0;

  const client = {
    from(table: string) {
      if (table === "platform_admins") {
        const b: any = {
          select: () => b,
          eq: () => b,
          is: () => b,
          maybeSingle: async () => ({
            data: opts.platformAdminRow ?? null,
            error: null,
          }),
        };
        return b;
      }

      if (table === "modulos_instalados") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
          upsert: async (payload: Record<string, unknown>) => {
            state.modulosUpserts.push(payload);
            return { data: payload, error: null };
          },
        };
      }

      if (table === "ai_agents") {
        let op: "select" | "update" = "select";
        let patch: Record<string, unknown> = {};
        const b: any = {
          select: () => {
            op = "select";
            return b;
          },
          update: (p: Record<string, unknown>) => {
            op = "update";
            patch = p;
            return b;
          },
          eq: () => b,
          is: () => b,
          order: () => b,
          then: (resolve: (v: unknown) => unknown) => {
            if (op === "update") {
              Object.assign(state.agent, patch);
              return Promise.resolve({ data: [state.agent], error: null }).then(resolve);
            }
            return Promise.resolve({ data: [state.agent], error: null }).then(resolve);
          },
        };
        return b;
      }

      if (table === "ai_agent_versions") {
        let op: "select" | "update" | "insert" = "select";
        let patch: Record<string, unknown> = {};
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        let orderCol: string | null = null;
        let orderAsc = true;
        let limitN: number | null = null;

        const runSelect = () => {
          let rows = state.versions.filter((r) => filters.every((f) => f(r)));
          if (orderCol) {
            const col = orderCol;
            rows = [...rows].sort((a, b) => {
              const av = Number(a[col] ?? 0);
              const bv = Number(b[col] ?? 0);
              return orderAsc ? av - bv : bv - av;
            });
          }
          if (limitN !== null) rows = rows.slice(0, limitN);
          return rows;
        };

        const runUpdate = () => {
          const matched = state.versions.filter((r) => filters.every((f) => f(r)));
          for (const row of matched) {
            const isContentPatch = Object.keys(patch).some(
              (k) => k !== "status" && k !== "superseded_at" && k !== "published_at",
            );
            // Simula trigger trg_ai_agent_versions_content_immutable
            if (row.status === "published" && isContentPatch) {
              return { data: null, error: { message: "published version content is immutable" } };
            }
            Object.assign(row, patch);
          }
          return { data: matched, error: null };
        };

        const runInsert = () => {
          state.insertedPayloads.push({ ...patch });
          if (opts.forceInsertError) {
            return { data: null, error: opts.forceInsertError };
          }
          const collision = state.versions.some(
            (v) => v.agent_id === patch.agent_id && v.version_number === patch.version_number,
          );
          if (collision) {
            return {
              data: null,
              error: {
                code: "23505",
                message: 'duplicate key value violates unique constraint "ai_agent_versions_unique_number"',
              },
            };
          }
          seq += 1;
          const id = seq === 1 ? V3_NEW_ID : `44444444-4444-4444-8444-44444444449${seq}`;
          const created = { id, ...patch };
          state.versions.push(created);
          return { data: created, error: null };
        };

        const b: any = {
          select: () => b,
          update: (p: Record<string, unknown>) => {
            op = "update";
            patch = p;
            return b;
          },
          insert: (p: Record<string, unknown>) => {
            op = "insert";
            patch = p;
            return b;
          },
          eq: (col: string, val: unknown) => {
            filters.push((r) => r[col] === val);
            return b;
          },
          neq: (col: string, val: unknown) => {
            filters.push((r) => r[col] !== val);
            return b;
          },
          order: (col: string, cfg?: { ascending?: boolean }) => {
            orderCol = col;
            orderAsc = cfg?.ascending !== false;
            return b;
          },
          limit: (n: number) => {
            limitN = n;
            return b;
          },
          maybeSingle: async () => {
            if (op === "select") {
              const rows = runSelect();
              return { data: rows[0] ?? null, error: null };
            }
            if (op === "update") {
              const res = runUpdate();
              return { data: Array.isArray(res.data) ? (res.data[0] ?? null) : null, error: res.error };
            }
            return runInsert();
          },
          single: async () => {
            if (op === "insert") return runInsert();
            const rows = runSelect();
            return { data: rows[0] ?? null, error: rows[0] ? null : { message: "not found" } };
          },
          then: (resolve: (v: unknown) => unknown) => {
            if (op === "update") return Promise.resolve(runUpdate()).then(resolve);
            if (op === "insert") return Promise.resolve(runInsert()).then(resolve);
            return Promise.resolve({ data: runSelect(), error: null }).then(resolve);
          },
        };
        return b;
      }

      throw new Error(`Unexpected table: ${table}`);
    },
  };

  return { state, client };
}

function makeCtx(supabase: any): McpContext {
  return {
    organizationId: ORG_ID,
    role: "admin",
    actor: { type: "user", id: USER_ID, role: "admin" },
    apiTokenId: undefined as unknown as McpContext["apiTokenId"],
    tokenScopes: ["mcp:read", "mcp:write"],
    requestId: "req-test-1",
    supabase,
  };
}

describe("crm_toggle_system_function — segurança contra 23505, rollback e FORA_DO_OPERADOR", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("usa MAX(version_number)+1 quando já existe rascunho v2 e exclui FORA_DO_OPERADOR de operator_tool_ids", async () => {
    const fake = createFakeSupabase({
      versions: [
        makeBaseVersion({ id: V1_ID, version_number: 1, status: "published" }),
        makeBaseVersion({ id: V2_DRAFT_ID, version_number: 2, status: "draft" }),
      ],
    });

    const res = await crmToggleSystemFunction.handler(
      {
        target_kind: "ferramenta_agente",
        target_key: "crm_draft_proposal",
        enabled: true,
        agent_id: AGENT_ID,
      },
      makeCtx(fake.client),
    );

    expect(res).toMatchObject({ ok: true, target_key: "crm_draft_proposal", enabled: true });

    // Nova versão recebeu version_number = 3 (MAX + 1), não colidiu com v2!
    const v3 = fake.state.versions.find((v) => v.version_number === 3);
    expect(v3).toBeDefined();
    expect(v3?.status).toBe("published");
    expect(fake.state.agent.published_version_id).toBe(v3?.id);

    // v1 foi marcada como superseded somente após a nova versão existir
    const v1 = fake.state.versions.find((v) => v.id === V1_ID);
    expect(v1?.status).toBe("superseded");

    // crm_draft_proposal entrou em tool_ids, mas NÃO em operator_tool_ids (FORA_DO_OPERADOR_CLIENT_SAFE)
    expect(v3?.tool_ids).toContain("crm_draft_proposal");
    for (const proibida of FORA_DO_OPERADOR_CLIENT_SAFE) {
      expect(v3?.operator_tool_ids).not.toContain(proibida);
    }
  });

  it("falha explicitamente e preserva versão publicada intacta quando INSERT da nova versão falha", async () => {
    const fake = createFakeSupabase({
      versions: [makeBaseVersion({ id: V1_ID, version_number: 1, status: "published" })],
      forceInsertError: { code: "23505", message: "forced unique failure" },
    });

    await expect(
      crmToggleSystemFunction.handler(
        {
          target_kind: "ferramenta_agente",
          target_key: "crm_create_lead",
          enabled: true,
          agent_id: AGENT_ID,
        },
        makeCtx(fake.client),
      ),
    ).rejects.toThrow(/versão|publicar|forced unique failure/i);

    // Versão v1 NÃO pode ter virado superseded nem published_version_id ter corrompido!
    const v1 = fake.state.versions.find((v) => v.id === V1_ID);
    expect(v1?.status).toBe("published");
    expect(fake.state.agent.published_version_id).toBe(V1_ID);
  });

  it("bloqueia auto-ativação de módulo global para platform_admin support_readonly", async () => {
    const fake = createFakeSupabase({
      versions: [],
      platformAdminRow: {
        user_id: USER_ID,
        scope: "support_readonly",
        revoked_at: null,
      },
    });

    const ativados = await autoAtivarModuloECapacidadeDaTool({
      supabase: fake.client as any,
      organizationId: ORG_ID,
      userId: USER_ID,
      toolName: "crm_list_financial_entries",
      enabledModules: [],
      enabledCapabilities: [],
    });

    expect(ativados).toEqual([]);
    expect(fake.state.modulosUpserts).toHaveLength(0);
  });
});
