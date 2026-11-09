import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  org: null as { id: string; settings: Record<string, unknown> } | null,
  tokens: null as { access_token: string; email: string } | null,
  apiModels: [] as string[],
  subscriptionModels: [] as string[],
  conflict: false,
  filters: [] as { table: string; key: string; value: unknown }[],
  orgWrites: 0,
}));
const mocks = vi.hoisted(() => ({
  load: vi.fn(), validate: vi.fn(), subscription: vi.fn(), audit: vi.fn(),
  generate: vi.fn(), stream: vi.fn(), apiFactory: vi.fn(), subscriptionFactory: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const filters: { key: string; value: unknown }[] = [];
      let update: Record<string, unknown> | null = null;
      const matches = (row: Record<string, unknown>) => filters.every(({ key, value }) =>
        key === "settings" ? JSON.stringify(row.settings) === value : row[key] === value,
      );
      const result = () => {
        if (table === "organizations") {
          if (!state.org || !matches(state.org) || (update && state.conflict)) return { data: null, error: null };
          if (update) { state.orgWrites++; Object.assign(state.org, update); }
          return { data: state.org, error: null };
        }
        const rows = state.rows.filter(matches);
        if (update) for (const row of rows) Object.assign(row, update);
        return { data: rows, error: null };
      };
      const query = {
        select: () => query,
        order: () => query,
        in: () => query,
        update: (value: Record<string, unknown>) => { update = value; return query; },
        eq: (key: string, value: unknown) => { filters.push({ key, value }); state.filters.push({ table, key, value }); return query; },
        is: (key: string, value: unknown) => { filters.push({ key, value }); return query; },
        maybeSingle: async () => {
          const value = result();
          return { ...value, data: Array.isArray(value.data) ? value.data[0] ?? null : value.data };
        },
        then: (resolve: (value: ReturnType<typeof result>) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return query;
    },
  }),
}));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true, gravarModulo: vi.fn() }));
vi.mock("@/lib/estudio/elevenlabs", () => ({ diagnosticarElevenLabsEstudio: async () => ({ connected: false }) }));
vi.mock("@/lib/ai/credenciais/login-codex", () => ({
  lerLoginCodex: async () => state.tokens,
  lerLoginCodexRenovandoSeProxima: async () => state.tokens,
  guardarLoginCodex: vi.fn(), desconectarLoginCodex: vi.fn(),
}));
vi.mock("@/lib/ai/catalogo/modelos-da-assinatura", () => ({
  listarModelosDaAssinatura: mocks.subscription,
  FalhaAoListarModelosDaAssinatura: class extends Error {},
}));
vi.mock("@/lib/ai/credentials", () => ({ loadCredential: mocks.load, CredentialUnavailableError: class extends Error {} }));
vi.mock("@/lib/ai/provider-validators", () => ({ validateProviderKey: mocks.validate }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/env")>();
  return {
    ...real,
    env: {
      ...real.env,
      ESTUDIO_PROXY_SECRET: "synthetic-test-proxy-secret-at-least-32-characters",
      ESTUDIO_INTERNAL_URL: "http://estudio.invalid",
    },
  };
});
vi.mock("@/lib/agent-engine/edge/llm/providers", () => ({
  createDefaultRegistry: () => ({ openai: mocks.apiFactory, "openai-assinatura": mocks.subscriptionFactory }),
}));
vi.mock("ai", () => ({ generateText: mocks.generate, streamText: mocks.stream,
  jsonSchema: (value: unknown) => value, tool: (value: unknown) => value, stepCountIs: () => () => true,
}));

import {
  atualizarModelosOpenAiEditorEstudio,
  cancelarAgenteEditorNaVps,
  diagnosticarContasIaDoEstudio,
  dispararAgenteEditorNaVps,
  salvarPreferenciaOpenAiEditorEstudio,
} from "@/lib/estudio/contas-ia";
import {
  modelosOpenAiCompativeisComEditor,
  resolverSelecaoOpenAiEditor,
} from "@/lib/estudio/preferencias-openai-editor";

const ORG = "11111111-2222-4333-8444-555555555555";
const OTHER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const USER = "99999999-8888-4777-8666-555555555555";
const SUB_ID = "11111111-1111-4111-8111-111111111111";
const API_ID = "22222222-2222-4222-8222-222222222222";
const models = ["gpt-6-astra", "gpt-6.1-sol"];

function row(provider: string, id: string) {
  return { id, organization_id: ORG, provider, label: provider, api_key_last4: "1234", is_active: true,
    validated_at: "2026-11-07T00:00:00Z", validation_error: null, models_available: [...models], updated_at: "2026-11-07T00:00:00Z" };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.rows = [row("openai-assinatura", SUB_ID), row("openai", API_ID)];
  state.org = { id: ORG, settings: { branding: { color: "#123456" }, voz: { voice_id: "saved-voice" } } };
  state.tokens = { access_token: "subscription-test-token", email: "test@example.invalid" };
  state.apiModels = [...models]; state.subscriptionModels = [...models];
  state.orgWrites = 0; state.conflict = false; state.filters = [];
  mocks.load.mockResolvedValue({ apiKey: "api-test-key", provider: "openai", label: "API" });
  mocks.validate.mockImplementation(async () => ({ ok: true, models: state.apiModels }));
  mocks.subscription.mockImplementation(async () => state.subscriptionModels.map((model_id) => ({ model_id })));
  mocks.audit.mockResolvedValue(undefined);
  mocks.apiFactory.mockReturnValue({ provider: "test-api" });
  mocks.subscriptionFactory.mockReturnValue({ provider: "test-subscription" });
  mocks.generate.mockResolvedValue({ text: "Teste sem geração real", steps: [] });
  mocks.stream.mockReturnValue({ text: Promise.resolve("Teste sem geração real"), steps: Promise.resolve([]) });
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.action === "snapshot") return Response.json({ tasks: [{ id: "selection-test", prompt: "Ajustar vídeo." }], assets: [] });
    return Response.json(body.action === "list" ? { tools: [{ name: "get_edit_request", inputSchema: { type: "object", properties: {} } }] } : { ok: true, data: {} });
  }));
});
afterEach(() => {
  cancelarAgenteEditorNaVps({ orgId: ORG, taskId: "selection-test" });
  vi.unstubAllGlobals();
});

describe("OpenAI direta do Estúdio — autenticação e modelo por organização", () => {
  it("filtra famílias sem ferramentas sem inventar modelos ausentes", () => {
    expect(modelosOpenAiCompativeisComEditor(["text-embedding-3-small", "gpt-image-1", "gpt-4o-audio-preview", "gpt-4o-realtime-preview", "o1-preview", "gpt-6-astra", "gpt-6-astra", "gpt-4.1-mini"])).toEqual(["gpt-6-astra", "gpt-4.1-mini"]);
  });

  it("mostra as duas conexões e respeita a preferência API apesar da assinatura conectada", async () => {
    state.org!.settings.estudio_openai_editor = { auth_kind: "api_key", model: "gpt-6.1-sol" };
    const diag = await diagnosticarContasIaDoEstudio(ORG);
    expect(diag.openai.connections.map((item) => item.authKind)).toEqual(["subscription", "api_key"]);
    expect(diag.openai.connections.every((item) => item.connected)).toBe(true);
    expect(diag.openai).toMatchObject({ authKind: "api_key", preferredModel: "gpt-6.1-sol", selection: { explicit: true, modelAvailable: true } });
  });

  it("não cai na API quando a assinatura escolhida está indisponível ou seu modelo desapareceu", async () => {
    state.org!.settings.estudio_openai_editor = { auth_kind: "subscription", model: "gpt-6-astra" };
    state.tokens = null;
    const unavailable = await diagnosticarContasIaDoEstudio(ORG);
    expect(unavailable.openai).toMatchObject({ authKind: "subscription", connected: false });
    expect(unavailable.openai.connections[1]!.connected).toBe(true);
    state.tokens = { access_token: "subscription-test-token", email: "test@example.invalid" };
    state.rows[0]!.models_available = ["gpt-6.1-sol"];
    const missing = await diagnosticarContasIaDoEstudio(ORG);
    expect(missing.openai).toMatchObject({ authKind: "subscription", preferredModel: "gpt-6-astra", selection: { modelAvailable: false } });
  });

  it("mantém legado API-only e não usa API automaticamente se houve assinatura configurada", async () => {
    state.rows = [row("openai", API_ID)]; state.tokens = null;
    expect((await diagnosticarContasIaDoEstudio(ORG)).openai.authKind).toBe("api_key");
    state.rows.push({ ...row("openai-assinatura", SUB_ID), validation_error: "expired" });
    expect((await diagnosticarContasIaDoEstudio(ORG)).openai).toMatchObject({ authKind: "subscription", connected: false });
  });

  it("a escolha automática pertence ao catálogo real mesmo quando só há modelos novos", async () => {
    state.rows = [{ ...row("openai", API_ID), models_available: ["gpt-6.1-sol"] }];
    state.tokens = null;
    expect((await diagnosticarContasIaDoEstudio(ORG)).openai).toMatchObject({
      authKind: "api_key", preferredModel: "gpt-6.1-sol", selection: { modelAvailable: true },
    });
  });

  it("recusa preferência malformada sem trocar cobrança", () => {
    const result = resolverSelecaoOpenAiEditor({ settings: { estudio_openai_editor: { auth_kind: "other", model: "gpt-6-astra" } }, assinaturaConfigurada: false, apiConfigurada: true,
      connections: [{ authKind: "api_key", models, preferredModel: "gpt-6-astra" }] });
    expect(result.invalidPreference).toBe(true);
    expect(result.selection).toMatchObject({ authKind: "subscription", explicit: true, modelAvailable: false });
  });

  it("atualiza catálogo API sem inferência nem alteração da seleção", async () => {
    state.org!.settings.estudio_openai_editor = { auth_kind: "subscription", model: "gpt-6.1-sol" };
    state.apiModels = ["gpt-6-astra", "gpt-4.1-mini", "text-embedding-3-small"];
    expect(await atualizarModelosOpenAiEditorEstudio({ orgId: ORG, authKind: "api_key" })).toEqual({ ok: true });
    expect(mocks.load).toHaveBeenCalledWith(API_ID, ORG);
    expect(state.rows[1]!.models_available).toEqual(state.apiModels);
    expect(state.org!.settings.estudio_openai_editor).toEqual({ auth_kind: "subscription", model: "gpt-6.1-sol" });
    expect(mocks.generate).not.toHaveBeenCalled(); expect(mocks.stream).not.toHaveBeenCalled();
  });

  it("salva somente modelo do catálogo real escolhido, preserva outras preferências e audita", async () => {
    state.rows[1]!.models_available = ["gpt-6.1-sol"];
    const saved = await salvarPreferenciaOpenAiEditorEstudio({ orgId: ORG, userId: USER, authKind: "api_key", model: "gpt-6-astra" });
    expect(saved).toMatchObject({ ok: true, selection: { authKind: "api_key", model: "gpt-6-astra", explicit: true } });
    expect(state.org!.settings).toEqual({ branding: { color: "#123456" }, voz: { voice_id: "saved-voice" }, estudio_openai_editor: { auth_kind: "api_key", model: "gpt-6-astra" } });
    expect(state.rows).toHaveLength(2); expect(state.rows.every((item) => item.is_active)).toBe(true);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG }));
    expect(mocks.generate).not.toHaveBeenCalled(); expect(mocks.stream).not.toHaveBeenCalled();
  });

  it("não salva modelo de outra conexão ou modalidade sem ferramentas", async () => {
    state.subscriptionModels = ["gpt-6.1-sol", "gpt-image-1"];
    for (const model of ["gpt-6-astra", "gpt-image-1"]) {
      expect(await salvarPreferenciaOpenAiEditorEstudio({ orgId: ORG, userId: USER, authKind: "subscription", model })).toMatchObject({ ok: false, status: 422 });
    }
    expect(state.orgWrites).toBe(0); expect(mocks.load).not.toHaveBeenCalled();
  });

  it("não lê credencial de outra organização e não sobrescreve configurações concorrentes", async () => {
    expect(await salvarPreferenciaOpenAiEditorEstudio({ orgId: OTHER, userId: USER, authKind: "api_key", model: "gpt-6-astra" })).toMatchObject({ ok: false });
    expect(mocks.load).not.toHaveBeenCalled(); expect(state.orgWrites).toBe(0);
    state.conflict = true;
    expect(await salvarPreferenciaOpenAiEditorEstudio({ orgId: ORG, userId: USER, authKind: "api_key", model: "gpt-6-astra" })).toMatchObject({ ok: false, status: 409 });
    expect(state.orgWrites).toBe(0);
  });

  it("bloqueia modelo removido do catálogo antes de executar inferência ou trocar para API", async () => {
    state.org!.settings.estudio_openai_editor = { auth_kind: "subscription", model: "gpt-6-astra" };
    state.subscriptionModels = ["gpt-6.1-sol"];
    const result = await dispararAgenteEditorNaVps({ orgId: ORG, taskId: "selection-test", projectId: "project", mcpToken: "test-mcp-token", providerChoice: "openai" });
    expect(result).toMatchObject({ ok: false });
    expect(mocks.load).not.toHaveBeenCalled(); expect(mocks.generate).not.toHaveBeenCalled(); expect(mocks.stream).not.toHaveBeenCalled();
  });

  it("execução usa exatamente o modo e modelo persistidos mesmo com ambas as contas conectadas", async () => {
    state.org!.settings.estudio_openai_editor = { auth_kind: "api_key", model: "gpt-6.1-sol" };
    const result = await dispararAgenteEditorNaVps({ orgId: ORG, taskId: "selection-test", projectId: "project", mcpToken: "test-mcp-token", providerChoice: "openai" });
    expect(result).toMatchObject({ ok: true, model: "gpt-6.1-sol" });
    await vi.waitFor(() => expect(mocks.apiFactory).toHaveBeenCalledWith("api-test-key", "gpt-6.1-sol"));
    expect(mocks.subscriptionFactory).not.toHaveBeenCalled(); expect(mocks.subscription).not.toHaveBeenCalled();
  });
});
