import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estadoBanco = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  org: null as { id: string; settings: Record<string, unknown> } | null,
  tokens: null as { access_token: string; email: string } | null,
  apiModels: [] as string[],
  subscriptionModels: [] as string[],
}));

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  validate: vi.fn(),
  subscription: vi.fn(),
  audit: vi.fn(),
  generate: vi.fn(),
  stream: vi.fn(),
  apiFactory: vi.fn(),
  subscriptionFactory: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const filters: { key: string; value: unknown }[] = [];
      const matches = (row: Record<string, unknown>) =>
        filters.every(({ key, value }) => row[key] === value);
      const result = () => {
        if (table === "organizations") {
          if (!estadoBanco.org || !matches(estadoBanco.org)) {
            return { data: null, error: null };
          }
          return { data: estadoBanco.org, error: null };
        }
        return { data: estadoBanco.rows.filter(matches), error: null };
      };
      const query = {
        select: () => query,
        order: () => query,
        in: () => query,
        update: () => query,
        eq: (key: string, value: unknown) => {
          filters.push({ key, value });
          return query;
        },
        maybeSingle: async () => {
          const val = result();
          return {
            ...val,
            data: Array.isArray(val.data) ? (val.data[0] ?? null) : val.data,
          };
        },
        then: (resolve: (value: ReturnType<typeof result>) => unknown) =>
          Promise.resolve(result()).then(resolve),
      };
      return query;
    },
  }),
}));

vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: async () => true,
  gravarModulo: vi.fn(),
}));

vi.mock("@/lib/estudio/elevenlabs", () => ({
  diagnosticarElevenLabsEstudio: async () => ({ connected: false }),
}));

vi.mock("@/lib/ai/credenciais/login-codex", () => ({
  lerLoginCodex: async () => estadoBanco.tokens,
  lerLoginCodexRenovandoSeProxima: async () => estadoBanco.tokens,
  guardarLoginCodex: vi.fn(),
  desconectarLoginCodex: vi.fn(),
}));

vi.mock("@/lib/ai/catalogo/modelos-da-assinatura", () => ({
  listarModelosDaAssinatura: mocks.subscription,
  FalhaAoListarModelosDaAssinatura: class extends Error {},
}));

vi.mock("@/lib/ai/credentials", () => ({
  loadCredential: mocks.load,
  CredentialUnavailableError: class extends Error {},
}));

vi.mock("@/lib/ai/provider-validators", () => ({
  validateProviderKey: mocks.validate,
}));

vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));

// Exercise real HMAC signing with a deterministic test secret. This suite must
// not depend on a developer's .env to send the mocked workspace notification.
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

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: mocks.warn,
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("@/lib/agent-engine/edge/llm/providers", () => ({
  createDefaultRegistry: () => ({
    openai: mocks.apiFactory,
    "openai-assinatura": mocks.subscriptionFactory,
  }),
}));

vi.mock("ai", () => ({
  generateText: mocks.generate,
  streamText: mocks.stream,
  jsonSchema: (value: unknown) => value,
  tool: (value: unknown) => value,
  stepCountIs: () => () => true,
}));

import {
  segredoDoProxyEstudio,
  verificarCabecalhosProxyEstudio,
} from "@/lib/estudio/assinatura-proxy";
import {
  cancelarAgenteEditorNaVps,
  dispararAgenteEditorNaVps,
  ehErroFatalDeSessaoMcp,
  notificarFalhaOrfaNoWorkspaceEstudio,
} from "@/lib/estudio/contas-ia";

const ORG_ID = "11111111-2222-4333-8444-555555555555";
const SUB_CRED_ID = "11111111-1111-4111-8111-111111111111";
const API_CRED_ID = "22222222-2222-4222-8222-222222222222";
const MODELOS = ["gpt-6-astra", "gpt-5"];

function criarLinhaCredencial(provider: string, id: string) {
  return {
    id,
    organization_id: ORG_ID,
    provider,
    label: provider,
    api_key_last4: "9876",
    is_active: true,
    validated_at: "2026-11-07T00:00:00Z",
    validation_error: null,
    models_available: [...MODELOS],
    updated_at: "2026-11-07T00:00:00Z",
  };
}

describe("Blindagem do Agente Editor do Estúdio na VPS", () => {
  const tasksUsadas: string[] = [];

  const registrarTask = (taskId: string) => {
    tasksUsadas.push(taskId);
    return taskId;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    estadoBanco.rows = [
      criarLinhaCredencial("openai-assinatura", SUB_CRED_ID),
      criarLinhaCredencial("openai", API_CRED_ID),
    ];
    estadoBanco.org = {
      id: ORG_ID,
      settings: {
        estudio_openai_editor: {
          auth_kind: "subscription",
          model: "gpt-6-astra",
        },
      },
    };
    estadoBanco.tokens = {
      access_token: "token-assinatura-valido",
      email: "editor@empresa.invalid",
    };
    estadoBanco.apiModels = [...MODELOS];
    estadoBanco.subscriptionModels = [...MODELOS];

    mocks.load.mockResolvedValue({
      apiKey: "chave-api-valida",
      provider: "openai",
      label: "OpenAI",
    });
    mocks.validate.mockImplementation(async () => ({
      ok: true,
      models: estadoBanco.apiModels,
    }));
    mocks.subscription.mockImplementation(async () =>
      estadoBanco.subscriptionModels.map((model_id) => ({ model_id })),
    );
    mocks.audit.mockResolvedValue(undefined);
    mocks.apiFactory.mockReturnValue({ provider: "mock-api" });
    mocks.subscriptionFactory.mockReturnValue({ provider: "mock-subscription" });
  });

  afterEach(() => {
    for (const taskId of tasksUsadas.splice(0)) {
      cancelarAgenteEditorNaVps({ orgId: ORG_ID, taskId });
    }
    vi.unstubAllGlobals();
  });

  it("notificarFalhaOrfaNoWorkspaceEstudio envia cabeçalhos HMAC válidos + x-opencut-client e trata falhas de rede sem lançar exceção", async () => {
    let urlRecebida = "";
    let initRecebido: RequestInit | undefined;

    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      urlRecebida = String(url);
      initRecebido = init;
      return Response.json({ ok: true }, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const mensagemLonga = "Erro crítico: ".padEnd(4200, "x");
    const ok = await notificarFalhaOrfaNoWorkspaceEstudio({
      orgId: ORG_ID,
      taskId: "task-orfa-01",
      message: mensagemLonga,
    });

    expect(ok).toBe(true);
    expect(urlRecebida).toMatch(/\/api\/v1\/estudio\/ui\/api\/workspace$/);
    expect(initRecebido?.method).toBe("POST");
    expect(initRecebido?.cache).toBe("no-store");

    const headers = new Headers(initRecebido?.headers);
    expect(headers.get("x-opencut-client")).toBe("integrations");
    expect(headers.get("content-type")).toBe("application/json");

    const verificado = verificarCabecalhosProxyEstudio(
      headers,
      segredoDoProxyEstudio(),
    );
    expect(verificado).toMatchObject({
      ok: true,
      context: {
        orgId: ORG_ID,
        userId: "00000000-0000-4000-8000-000000000000",
        role: "admin",
      },
    });

    const payload = JSON.parse(String(initRecebido?.body ?? "{}"));
    expect(payload.action).toBe("fail_orphan_edit");
    expect(payload.input.taskId).toBe("task-orfa-01");
    expect(payload.input.message).toHaveLength(3800);

    // Quando a rede falha ou o servidor responde HTTP 500, nunca lança exceção e retorna false:
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: "indisponível" }, { status: 500 }),
    );
    await expect(
      notificarFalhaOrfaNoWorkspaceEstudio({
        orgId: ORG_ID,
        taskId: "task-orfa-02",
        message: "Falha HTTP",
      }),
    ).resolves.toBe(false);

    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(
      notificarFalhaOrfaNoWorkspaceEstudio({
        orgId: ORG_ID,
        taskId: "task-orfa-03",
        message: "Queda de rede",
      }),
    ).resolves.toBe(false);
  });

  it("detecta sessão MCP perdida imediatamente, aborta o loop sem gastar novos passos e aciona fail_orphan_edit no workspace", async () => {
    expect(ehErroFatalDeSessaoMcp("Integration session disconnected.")).toBe(true);
    expect(ehErroFatalDeSessaoMcp("Ponte MCP respondeu HTTP 401.")).toBe(true);
    expect(ehErroFatalDeSessaoMcp("The editor is offline. Keep its browser tab open.")).toBe(true);
    expect(ehErroFatalDeSessaoMcp("Token MCP inválido.")).toBe(true);
    expect(ehErroFatalDeSessaoMcp("Elemento 42 não encontrado na faixa.")).toBe(false);

    const chamadasMcp: Array<{ action: string; name?: string }> = [];
    const chamadasWorkspace: Array<Record<string, unknown>> = [];
    let passosDeFerramentaExecutados = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const urlStr = String(url);
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (urlStr.endsWith("/api/v1/estudio/ui/api/workspace")) {
          if (body.action === "snapshot") {
            return Response.json({
              ok: true,
              tasks: [
                { id: "task-sessao-perdida", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-erro-stream-assinatura", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-sem-finish-reprovada", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-cancelamento-usuario", prompt: "Apenas corte o elemento, sem efeitos." },
              ],
              assets: [],
            });
          }
          chamadasWorkspace.push(body);
          return Response.json({ ok: true });
        }
        chamadasMcp.push({ action: body.action, name: body.name });
        if (body.action === "list") {
          return Response.json({
            tools: [
              {
                name: "get_edit_request",
                description: "Lê pedido",
                inputSchema: { type: "object", properties: {} },
              },
              {
                name: "split_element",
                description: "Corta clipe",
                inputSchema: { type: "object", properties: {} },
              },
              {
                name: "finish_edit_request",
                description: "Finaliza pedido",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          });
        }
        if (body.name === "get_edit_request") {
          return Response.json({
            ok: false,
            error: "Integration session disconnected.",
          });
        }
        return Response.json({ ok: true, data: {} });
      }),
    );

    estadoBanco.org!.settings.estudio_openai_editor = {
      auth_kind: "api_key",
      model: "gpt-6-astra",
    };

    mocks.generate.mockImplementation(
      async (opts: {
        tools: Record<string, { execute: (args: Record<string, unknown>) => Promise<unknown> }>;
        abortSignal?: AbortSignal;
      }) => {
        // Passo 1: chama get_edit_request, que retorna desconexão da sessão MCP e aborta na hora
        passosDeFerramentaExecutados += 1;
        await opts.tools["get_edit_request"]!.execute({});
        // Se não tivesse abortado e lançado, tentaria executar mais passos na sessão morta:
        if (!opts.abortSignal?.aborted) {
          passosDeFerramentaExecutados += 1;
          await opts.tools["split_element"]!.execute({});
        }
        return { text: "", steps: [] };
      },
    );

    const taskId = registrarTask("task-sessao-perdida");
    const disparo = await dispararAgenteEditorNaVps({
      orgId: ORG_ID,
      taskId,
      projectId: "proj-01",
      mcpToken: "token-mcp-teste",
      providerChoice: "openai",
    });

    expect(disparo).toMatchObject({ ok: true, started: true });

    await vi.waitFor(() => {
      expect(chamadasWorkspace).toHaveLength(1);
    });

    expect(passosDeFerramentaExecutados).toBe(1);
    expect(
      chamadasMcp.some((c) => c.name === "finish_edit_request"),
    ).toBe(false);
    expect(chamadasWorkspace[0]).toMatchObject({
      action: "fail_orphan_edit",
      input: {
        taskId,
        message: "Integration session disconnected.",
      },
    });
  });

  it("preserva o erro real capturado em onError do streamText (modo assinatura) e omite reasoning.encrypted_content em providerOptions", async () => {
    const chamadasMcp: Array<Record<string, unknown>> = [];
    const chamadasWorkspace: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const urlStr = String(url);
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (urlStr.endsWith("/api/v1/estudio/ui/api/workspace")) {
          if (body.action === "snapshot") {
            return Response.json({
              ok: true,
              tasks: [
                { id: "task-sessao-perdida", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-erro-stream-assinatura", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-sem-finish-reprovada", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-cancelamento-usuario", prompt: "Apenas corte o elemento, sem efeitos." },
              ],
              assets: [],
            });
          }
          chamadasWorkspace.push(body);
          return Response.json({ ok: true });
        }
        chamadasMcp.push(body);
        if (body.action === "list") {
          return Response.json({
            tools: [
              {
                name: "get_edit_request",
                description: "Lê pedido",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          });
        }
        if (body.name === "finish_edit_request") {
          // Simula ponte recusando para validar também o repasse da causa real ao workspace
          return Response.json({ error: "Sessão indisponível" }, { status: 502 });
        }
        return Response.json({ ok: true, data: {} });
      }),
    );

    let providerOptionsRecebido: unknown = null;
    const erroRealApi = new Error(
      "Codex SIWC 400: Unsupported include value reasoning.encrypted_content",
    );

    mocks.stream.mockImplementation(
      (opts: {
        providerOptions?: unknown;
        onError?: (ev: { error: unknown }) => void;
      }) => {
        providerOptionsRecebido = opts.providerOptions;
        opts.onError?.({ error: erroRealApi });
        const noOutputError = new Error("No output generated.");
        noOutputError.name = "AI_NoOutputGeneratedError";
        const rejeitadaTexto = Promise.reject(noOutputError);
        const rejeitadaSteps = Promise.reject(noOutputError);
        rejeitadaTexto.catch(() => null);
        rejeitadaSteps.catch(() => null);
        return {
          text: rejeitadaTexto,
          steps: rejeitadaSteps,
        };
      },
    );

    const taskId = registrarTask("task-erro-stream-assinatura");
    const disparo = await dispararAgenteEditorNaVps({
      orgId: ORG_ID,
      taskId,
      projectId: "proj-02",
      mcpToken: "token-mcp-assinatura",
      providerChoice: "openai",
    });

    expect(disparo).toMatchObject({ ok: true, started: true });

    await vi.waitFor(() => {
      expect(chamadasWorkspace).toHaveLength(1);
    });

    expect(providerOptionsRecebido).toEqual({
      openai: {
        store: false,
      },
    });
    expect(mocks.warn).toHaveBeenCalledWith(
      "[estudio.ai] execução do agente editor na VPS falhou",
      expect.objectContaining({
        taskId,
        detalhe:
          "Codex SIWC 400: Unsupported include value reasoning.encrypted_content",
      }),
    );
    expect(chamadasWorkspace[0]).toMatchObject({
      action: "fail_orphan_edit",
      input: {
        taskId,
        message: expect.stringContaining(
          "Codex SIWC 400: Unsupported include value reasoning.encrypted_content",
        ),
      },
    });
  });

  it("exige verify_timeline antes de fechar quando modelo muta sem chamar finish_edit_request e marca blocked se a conferência reprovar", async () => {
    const chamadasMcp: Array<Record<string, unknown>> = [];
    const chamadasWorkspace: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const urlStr = String(url);
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (urlStr.endsWith("/api/v1/estudio/ui/api/workspace")) {
          if (body.action === "snapshot") {
            return Response.json({
              ok: true,
              tasks: [
                { id: "task-sessao-perdida", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-erro-stream-assinatura", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-sem-finish-reprovada", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-cancelamento-usuario", prompt: "Apenas corte o elemento, sem efeitos." },
              ],
              assets: [],
            });
          }
          chamadasWorkspace.push(body);
          return Response.json({ ok: true });
        }
        chamadasMcp.push(body);
        if (body.action === "list") {
          return Response.json({
            tools: [
              {
                name: "get_edit_request",
                description: "Lê pedido",
                inputSchema: { type: "object", properties: {} },
              },
              {
                name: "get_editor_state",
                description: "Lê timeline",
                inputSchema: { type: "object", properties: {} },
              },
              {
                name: "split_element",
                description: "Corta clipe",
                inputSchema: { type: "object", properties: {} },
              },
              {
                name: "verify_timeline",
                description: "Confere timeline",
                inputSchema: { type: "object", properties: {} },
              },
              {
                name: "finish_edit_request",
                description: "Finaliza",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          });
        }
        if (body.name === "get_editor_state") {
          return Response.json({
            ok: true,
            data: {
              nextOffset: null,
              durationSeconds: 30,
              project: { id: "proj-03", canvas: { width: 720, height: 1280 } },
              tracks: [
                {
                  id: "main",
                  elements: [
                    {
                      id: "el-1",
                      type: "video",
                      mediaId: "m-1",
                      startSeconds: 0,
                      durationSeconds: 30,
                    },
                  ],
                },
              ],
            },
          });
        }
        if (body.name === "verify_timeline") {
          return Response.json({
            ok: true,
            data: {
              ok: false,
              warnings: ["1 text(s) outside the safe zone"],
            },
          });
        }
        if (body.name === "finish_edit_request") {
          return Response.json({ ok: false, error: "Janela fechada" });
        }
        return Response.json({ ok: true, data: {} });
      }),
    );

    estadoBanco.org!.settings.estudio_openai_editor = {
      auth_kind: "api_key",
      model: "gpt-6-astra",
    };

    mocks.generate.mockImplementation(
      async (opts: {
        tools: Record<string, { execute: (args: Record<string, unknown>) => Promise<unknown> }>;
      }) => {
        await opts.tools["get_edit_request"]!.execute({});
        await opts.tools["submit_editorial_plan"]!.execute({
          version: "2026-11-09.1",
          mode: "simple",
          preservation: { fullDuration: false, originalFraming: true, originalAudio: false },
          beats: [
            {
              id: "cut",
              purpose: "requested_change",
              startSeconds: 0,
              endSeconds: 5,
              features: [],
              tool: "split_element",
              resourceId: "",
            },
          ],
        });
        await opts.tools["split_element"]!.execute({ elementId: "el-1" });
        return { text: "Corte parcial aplicado.", steps: [{}] };
      },
    );

    const taskId = registrarTask("task-sem-finish-reprovada");
    await dispararAgenteEditorNaVps({
      orgId: ORG_ID,
      taskId,
      projectId: "proj-03",
      mcpToken: "token-mcp-03",
      providerChoice: "openai",
    });

    await vi.waitFor(() => {
      expect(chamadasWorkspace).toHaveLength(1);
    });

    const chamadaVerify = chamadasMcp.find((c) => c.name === "verify_timeline");
    const chamadaFinish = chamadasMcp.find((c) => c.name === "finish_edit_request");
    expect(chamadaVerify).toBeDefined();
    expect(chamadaFinish).toMatchObject({
      name: "finish_edit_request",
      arguments: {
        result: "blocked",
        summary: expect.stringContaining("outside the safe zone"),
      },
    });
    expect(chamadasWorkspace[0]).toMatchObject({
      action: "fail_orphan_edit",
      input: {
        taskId,
      },
    });
  });

  it("limpa entradas órfãs (>10 min) em execucoesAgenteVps, notifica workspace quando conta está desconectada e ignora cancelamento legítimo", async () => {
    const mapaExecucoes = (
      globalThis as typeof globalThis & {
        __estudioVpsEditorRuns?: Map<
          string,
          {
            runId: string;
            orgId: string;
            taskId: string;
            provider: "openai" | "claude";
            startedAt: number;
            abortController: AbortController;
          }
        >;
      }
    ).__estudioVpsEditorRuns!;

    const taskOrfa = registrarTask("task-orfa-antiga");
    const ctrlOrfao = new AbortController();
    mapaExecucoes.set(`${ORG_ID}:${taskOrfa}`, {
      runId: "run-antigo",
      orgId: ORG_ID,
      taskId: taskOrfa,
      provider: "claude",
      startedAt: Date.now() - 11 * 60_000,
      abortController: ctrlOrfao,
    });

    const chamadasWorkspace: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const urlStr = String(url);
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (urlStr.endsWith("/api/v1/estudio/ui/api/workspace")) {
          if (body.action === "snapshot") {
            return Response.json({
              ok: true,
              tasks: [
                { id: "task-sessao-perdida", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-erro-stream-assinatura", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-sem-finish-reprovada", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-cancelamento-usuario", prompt: "Apenas corte o elemento, sem efeitos." },
              ],
              assets: [],
            });
          }
          chamadasWorkspace.push(body);
          return Response.json({ ok: true });
        }
        // Ponte MCP fora do ar durante retorno antecipado de conta Claude desconectada:
        return Response.json({ error: "Ponte indisponível" }, { status: 503 });
      }),
    );

    const resultadoDesconectada = await dispararAgenteEditorNaVps({
      orgId: ORG_ID,
      taskId: taskOrfa,
      projectId: "proj-04",
      mcpToken: "token-mcp-04",
      providerChoice: "claude",
    });

    expect(ctrlOrfao.signal.aborted).toBe(true);
    expect(resultadoDesconectada).toMatchObject({
      ok: false,
      error: expect.stringContaining("Claude"),
    });
    expect(chamadasWorkspace).toHaveLength(1);
    expect(chamadasWorkspace[0]).toMatchObject({
      action: "fail_orphan_edit",
      input: {
        taskId: taskOrfa,
        message: expect.stringContaining("Claude"),
      },
    });

    // Cancelamento legítimo pelo usuário não deve disparar fail_orphan_edit:
    chamadasWorkspace.length = 0;
    estadoBanco.org!.settings.estudio_openai_editor = {
      auth_kind: "api_key",
      model: "gpt-6-astra",
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        const urlStr = String(url);
        const body = JSON.parse(String(init?.body ?? "{}"));
        if (urlStr.endsWith("/api/v1/estudio/ui/api/workspace")) {
          if (body.action === "snapshot") {
            return Response.json({
              ok: true,
              tasks: [
                { id: "task-sessao-perdida", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-erro-stream-assinatura", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-sem-finish-reprovada", prompt: "Apenas corte o elemento, sem efeitos." },
                { id: "task-cancelamento-usuario", prompt: "Apenas corte o elemento, sem efeitos." },
              ],
              assets: [],
            });
          }
          chamadasWorkspace.push(body);
          return Response.json({ ok: true });
        }
        if (body.action === "list") {
          return Response.json({
            tools: [
              {
                name: "get_edit_request",
                description: "Lê pedido",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          });
        }
        return Response.json({ ok: true, data: {} });
      }),
    );

    const taskCancelada = registrarTask("task-cancelamento-usuario");
    mocks.generate.mockImplementation(
      async (opts: { abortSignal?: AbortSignal }) => {
        cancelarAgenteEditorNaVps({ orgId: ORG_ID, taskId: taskCancelada });
        expect(opts.abortSignal?.aborted).toBe(true);
        throw new Error("Execução cancelada");
      },
    );

    const iniciada = await dispararAgenteEditorNaVps({
      orgId: ORG_ID,
      taskId: taskCancelada,
      projectId: "proj-05",
      mcpToken: "token-mcp-05",
      providerChoice: "openai",
    });
    expect(iniciada).toMatchObject({ ok: true, started: true });

    await new Promise((r) => setTimeout(r, 40));
    expect(chamadasWorkspace).toHaveLength(0);
  });
});
