import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const { mockGenerateObject, mockGenerateText, mockStreamObject, mockStreamText, mockCreateAdminClient } =
  vi.hoisted(() => ({
    mockGenerateObject: vi.fn(),
    mockGenerateText: vi.fn(),
    mockStreamObject: vi.fn(),
    mockStreamText: vi.fn(),
    mockCreateAdminClient: vi.fn(),
  }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mockCreateAdminClient,
}));

vi.mock("@/lib/audit", () => ({
  audit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("ai", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    generateObject: mockGenerateObject,
    generateText: mockGenerateText,
    streamObject: mockStreamObject,
    streamText: mockStreamText,
  };
});

import type { SupabaseClient } from "@supabase/supabase-js";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import {
  buildMaestroCallProviderOptions,
  buildMaestroFastProviderOptions,
  provisionMaestroSquad,
  runMaestroGenerateObject,
  runMaestroGenerateText,
  temperaturaCompativelMaestro,
  verificarPlatformAdmin,
} from "./provision-squad";
import { selectPublishableToolIdsForSpecialist } from "./specialists";

describe("provision-squad — compatibilidade SIWC (openai-assinatura)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("omite temperature e força store:false em buildMaestroCallProviderOptions para openai-assinatura", () => {
    expect(temperaturaCompativelMaestro("gpt-4.1", PROVEDOR_POR_ASSINATURA)).toBeUndefined();
    expect(temperaturaCompativelMaestro("gpt-4.1", "openai")).toBe(0.1);
    expect(temperaturaCompativelMaestro("gpt-6.1-sol", "openai")).toBeUndefined();

    expect(buildMaestroCallProviderOptions(PROVEDOR_POR_ASSINATURA, "gpt-6.1-sol")).toEqual({
      openai: { store: false },
    });
    expect(buildMaestroCallProviderOptions("openai", "gpt-6.1-sol")).toEqual({
      openai: { reasoningEffort: "low" },
    });
    // Contrato legado preservado
    expect(buildMaestroFastProviderOptions(PROVEDOR_POR_ASSINATURA, "gpt-6.1-sol")).toEqual({
      openai: { reasoningEffort: "low" },
    });
  });

  it("usa streamObject com store:false e sem temperature em runMaestroGenerateObject para openai-assinatura", async () => {
    const schema = z.object({ ok: z.boolean() });
    mockStreamObject.mockReturnValue({
      object: Promise.resolve({ ok: true }),
      usage: Promise.resolve({ inputTokens: 25, outputTokens: 10 }),
    });

    const res = await runMaestroGenerateObject({
      model: { modelId: "gpt-5" } as never,
      provider: PROVEDOR_POR_ASSINATURA,
      modelId: "gpt-5",
      schema,
      system: "sys",
      prompt: "prompt",
    });

    expect(res.object).toEqual({ ok: true });
    expect(res.usage).toEqual({ inputTokens: 25, outputTokens: 10 });
    expect(mockGenerateObject).not.toHaveBeenCalled();
    expect(mockStreamObject).toHaveBeenCalledTimes(1);
    const args = mockStreamObject.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args.providerOptions).toEqual({ openai: { store: false } });
    expect(args).not.toHaveProperty("temperature");
  });

  it("preserva erro original de onError quando streamObject/streamText falha no SIWC", async () => {
    const erroOriginal = Object.assign(new Error("HTTP 429 usage limit"), { statusCode: 429 });
    mockStreamText.mockImplementation((opts: { onError?: (e: { error: unknown }) => void }) => {
      opts.onError?.({ error: erroOriginal });
      return {
        text: Promise.reject(new Error("NoOutputGeneratedError")),
        totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0 }),
        steps: Promise.resolve([]),
      };
    });

    await expect(
      runMaestroGenerateText({
        model: { modelId: "gpt-5" } as never,
        provider: PROVEDOR_POR_ASSINATURA,
        modelId: "gpt-5",
        system: "sys",
        prompt: "prompt",
      }),
    ).rejects.toBe(erroOriginal);
    expect(mockGenerateText).not.toHaveBeenCalled();
  });

  it("usa streamText com store:false e sem temperature em runMaestroGenerateText para openai-assinatura", async () => {
    mockStreamText.mockReturnValue({
      text: Promise.resolve("Resposta streaming SIWC"),
      totalUsage: Promise.resolve({ inputTokens: 50, outputTokens: 20 }),
      steps: Promise.resolve([{ usage: { inputTokens: 50, outputTokens: 20 } }]),
    });

    const res = await runMaestroGenerateText({
      model: { modelId: "gpt-4.1" } as never,
      provider: PROVEDOR_POR_ASSINATURA,
      modelId: "gpt-4.1",
      system: "sys",
      prompt: "prompt",
    });

    expect(res.text).toBe("Resposta streaming SIWC");
    expect(mockGenerateText).not.toHaveBeenCalled();
    const args = mockStreamText.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(args.providerOptions).toEqual({ openai: { store: false } });
    expect(args).not.toHaveProperty("temperature");
  });

  it("verificarPlatformAdmin exige scope='full' e bloqueia support_readonly", async () => {
    const eqCalls: Array<[string, unknown]> = [];
    const makeFakeAdmin = (rows: Array<{ user_id: string; scope: string; revoked_at: string | null }>) =>
      ({
        from: () => {
          const filters: Array<(r: Record<string, unknown>) => boolean> = [];
          const b: Record<string, unknown> = {
            select: () => b,
            eq: (col: string, val: unknown) => {
              eqCalls.push([col, val]);
              filters.push((r) => r[col] === val);
              return b;
            },
            is: (col: string, val: unknown) => {
              filters.push((r) => (r[col] ?? null) === val);
              return b;
            },
            maybeSingle: async () => ({
              data: rows.find((r) => filters.every((f) => f(r as unknown as Record<string, unknown>))) ?? null,
              error: null,
            }),
          };
          return b;
        },
      }) as unknown as SupabaseClient;

    const readonlyDb = makeFakeAdmin([
      { user_id: "u-ro", scope: "support_readonly", revoked_at: null },
    ]);
    expect(await verificarPlatformAdmin(readonlyDb, "u-ro")).toBe(false);
    expect(eqCalls).toContainEqual(["scope", "full"]);

    const fullDb = makeFakeAdmin([
      { user_id: "u-full", scope: "full", revoked_at: null },
    ]);
    expect(await verificarPlatformAdmin(fullDb, "u-full")).toBe(true);
  });

  it("provisionMaestroSquad preserva ferramentas removidas pelo admin (e lista vazia []) ao sincronizar esquadrão", async () => {
    const orgId = "11111111-1111-4111-8111-111111111111";
    const userId = "22222222-2222-4222-8222-222222222222";
    const agentComercialId = "33333333-3333-4333-8333-333333333333";
    const verComercialId = "44444444-4444-4444-8444-444444444444";
    const defaultComercial = selectPublishableToolIdsForSpecialist("esp_comercial", 27);
    const removidaPeloAdmin = defaultComercial[0]!;
    const customToolsAdmin = defaultComercial.slice(1); // 26 tools (admin removeu 1)

    const insertedVersions: Array<Record<string, unknown>> = [];
    const agentUpdates: Array<Record<string, unknown>> = [];

    const existingAgents: Array<Record<string, unknown>> = [
      {
        id: agentComercialId,
        name: "Victor — Vendas, Contatos & Funil Comercial",
        config: {
          maestro_role: "specialist",
          maestro_specialist_key: "esp_comercial",
          specialist_code: "esp_comercial",
          aceita_comandos_celular: true,
        },
        published_version_id: verComercialId,
        archived_at: null,
      },
    ];

    const existingVersions: Array<Record<string, unknown>> = [
      {
        id: verComercialId,
        agent_id: agentComercialId,
        organization_id: orgId,
        version_number: 1,
        status: "published",
        provider: "openai",
        model: "gpt-4.1", // força republicação por mudança de modelo para provar preservação
        credential_id: null,
        system_prompt: "Prompt antigo",
        pipeline_ids: [],
        knowledge_source_ids: [],
        tool_ids: customToolsAdmin,
        skill_names: null,
        operator_enabled: true,
        operator_tool_ids: customToolsAdmin,
        handoff_tool_enabled: true,
        cases_enabled: true,
        voz_enabled: true,
        image_vision_enabled: true,
        proposal_ai_draft_enabled: true,
        multimodal_input: true,
        followup: { enabled: true, flow_pointer_ids: [] },
      },
    ];

    let idSeq = 0;
    const fakeAdmin = {
      from: (table: string) => {
        let op: "select" | "insert" | "update" | "upsert" = "select";
        let payload: Record<string, unknown> = {};
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];

        const b: Record<string, unknown> = {
          select: () => b,
          insert: (p: Record<string, unknown>) => {
            op = "insert";
            payload = p;
            return b;
          },
          update: (p: Record<string, unknown>) => {
            op = "update";
            payload = p;
            return b;
          },
          upsert: (p: Record<string, unknown>) => {
            op = "upsert";
            payload = p;
            return b;
          },
          eq: (col: string, val: unknown) => {
            filters.push((r) => r[col] === val);
            return b;
          },
          is: () => b,
          or: () => b,
          order: () => b,
          limit: () => b,
          maybeSingle: async () => {
            if (table === "organizations") {
              return { data: { settings: { llm: { provider: "openai", default_model: "gpt-6.1-sol" } } }, error: null };
            }
            if (table === "ai_agent_versions") {
              const found = existingVersions.find((v) => filters.every((f) => f(v))) ?? null;
              return { data: found, error: null };
            }
            if (table === "ai_purpose_bindings") {
              return { data: { id: "bind-1" }, error: null };
            }
            return { data: null, error: null };
          },
          single: async () => {
            idSeq += 1;
            const id = `99999999-9999-4999-8999-${String(idSeq).padStart(12, "0")}`;
            if (table === "ai_agent_versions") {
              insertedVersions.push({ id, ...payload });
              return { data: { id }, error: null };
            }
            return { data: { id, published_version_id: null }, error: null };
          },
          then: (resolve: (v: unknown) => unknown) => {
            if (table === "ai_agents" && op === "select") {
              return Promise.resolve({ data: existingAgents, error: null }).then(resolve);
            }
            if (table === "ai_agents" && op === "update") {
              agentUpdates.push({ ...payload });
              return Promise.resolve({ data: [], error: null }).then(resolve);
            }
            if (table === "ai_agent_versions" && op === "select") {
              const matched = existingVersions.filter((v) => filters.every((f) => f(v)));
              return Promise.resolve({ data: matched, error: null }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return b;
      },
    };
    mockCreateAdminClient.mockReturnValue(fakeAdmin);

    await provisionMaestroSquad({
      organizationId: orgId,
      userId,
      isPlatformAdmin: false,
      preferredProvider: "openai",
      preferredModel: "gpt-6.1-sol",
    });

    const novaVerComercial = insertedVersions.find((v) => v.agent_id === agentComercialId);
    expect(novaVerComercial).toBeDefined();
    expect(novaVerComercial?.tool_ids).not.toContain(removidaPeloAdmin);
    expect(novaVerComercial?.operator_tool_ids).not.toContain(removidaPeloAdmin);
    expect((novaVerComercial?.tool_ids as string[]).length).toBe(customToolsAdmin.length);

    // Config do agente comercial registrou a remoção feita pelo admin
    const updateComConfig = agentUpdates.find(
      (u) => u.config && typeof u.config === "object" && "maestro_disabled_tool_ids" in (u.config as object),
    );
    expect((updateComConfig?.config as Record<string, unknown>)?.maestro_disabled_tool_ids).toContain(
      removidaPeloAdmin,
    );
  });
});
