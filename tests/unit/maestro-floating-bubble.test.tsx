import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();
const postMock = vi.fn();
const startRecordingMock = vi.fn().mockResolvedValue(true);
let rotaAtual = "/app/kanban";

vi.mock("next/navigation", () => ({
  usePathname: () => rotaAtual,
}));

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
  },
}));

vi.mock("@/hooks/useVoiceCapture", () => ({
  useVoiceCapture: () => ({
    startRecording: startRecordingMock,
    stopRecording: vi.fn().mockResolvedValue(null),
    cancelRecording: vi.fn(),
    isRecording: false,
    elapsedSeconds: 0,
    isTranscribing: false,
    audioLevel: 0,
  }),
}));

vi.mock("@/components/feedback/ApiErrorToast", () => ({
  showApiError: vi.fn(),
}));

import {
  MaestroFloatingBubble,
  desembrulharEnvelopeApi,
  ehConsultaRapidaNoCliente,
} from "@/components/shell/MaestroFloatingBubble";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

describe("MaestroFloatingBubble — Balão Flutuante Global do Orquestrador", () => {
  beforeEach(() => {
    rotaAtual = "/app/kanban";
    getMock.mockReset();
    postMock.mockReset();
    startRecordingMock.mockClear();

    getMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/ai/maestro/memory")) {
        return {
          data: { active_session: { id: "11111111-1111-4111-8111-111111111111" } },
        };
      }
      if (url.startsWith("/api/v1/ai/maestro/voice-config")) {
        return {
          data: { voice_name: "Kore", always_speak: false },
        };
      }
      return { data: { missions: [] } };
    });

    postMock.mockResolvedValue({
      data: {
        session_id: "11111111-1111-4111-8111-111111111111",
        mission: {
          id: "22222222-2222-4222-8222-222222222222",
          raw_text: "Liste meus negócios de hoje",
          status: "completed",
          final_summary: "Você tem 4 negócios ativos hoje no funil Comercial.",
          error_message: null,
          created_at: new Date().toISOString(),
          steps: [],
        },
      },
    });
  });

  it("desembrulha envelopes { data: ... } da API ok() e mantém objetos planos intactos", () => {
    expect(desembrulharEnvelopeApi({ data: { valor: 42 } })).toEqual({ valor: 42 });
    expect(desembrulharEnvelopeApi({ valor: 99 })).toEqual({ valor: 99 });
  });

  it("classifica perguntas interrogativas como consulta rápida e ordens imperativas como mutação", () => {
    expect(ehConsultaRapidaNoCliente("Quais contas tenho para pagar hoje?")).toBe(true);
    expect(ehConsultaRapidaNoCliente("Como está o financeiro desta semana?")).toBe(true);
    expect(ehConsultaRapidaNoCliente("Quem está aguardando resposta?")).toBe(true);
    expect(ehConsultaRapidaNoCliente("Bom Dia tudo bem?")).toBe(true);

    expect(ehConsultaRapidaNoCliente("Crie uma tarefa para ligar amanhã")).toBe(false);
    expect(ehConsultaRapidaNoCliente("Agende uma reunião com Maria às 15h")).toBe(false);
    expect(ehConsultaRapidaNoCliente("Pague a conta de energia agora")).toBe(false);
  });

  it("renderiza o balão flutuante fora do console, abre ao clicar e envia pedido mantendo a sessão", async () => {
    render(
      <IdiomaProvider locale="pt-BR">
        <MaestroFloatingBubble />
      </IdiomaProvider>,
    );

    const botaoAbrir = await screen.findByTestId("maestro-floating-open");
    expect(botaoAbrir).toBeTruthy();

    fireEvent.click(botaoAbrir);

    const painel = await screen.findByTestId("maestro-floating-panel");
    expect(painel.textContent).toContain("Maestro — Orquestrador Geral");

    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        "/api/v1/ai/maestro/missions?limit=12&session_id=11111111-1111-4111-8111-111111111111",
      );
    });

    const campo = screen.getByPlaceholderText("Peça qualquer coisa ao Maestro... (Enter envia)");
    fireEvent.change(campo, { target: { value: "Liste meus negócios de hoje" } });
    fireEvent.submit(campo.closest("form")!);

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        "/api/v1/ai/maestro/missions",
        expect.objectContaining({
          raw_text: "Liste meus negócios de hoje",
          session_id: "11111111-1111-4111-8111-111111111111",
        }),
        expect.objectContaining({ timeoutMs: 65_000 }),
      );
    });

    expect(
      await screen.findByText("Você tem 4 negócios ativos hoje no funil Comercial."),
    ).toBeTruthy();
  });

  it("desembrulha { data: { mission, ... } } para 'Como está o financeiro desta semana?' e 'Bom Dia tudo bem?' sem congelar em estado de consulta", async () => {
    postMock.mockImplementation(async (_url: string, body: { raw_text: string }) => {
      if (body.raw_text === "Como está o financeiro desta semana?") {
        return {
          data: {
            session_id: "11111111-1111-4111-8111-111111111111",
            mission: {
              id: "44444444-4444-4444-8444-444444444444",
              raw_text: "Como está o financeiro desta semana?",
              status: "completed",
              final_summary: "Entradas de R$ 18.200,00 e saídas de R$ 5.800,00 nesta semana.",
              error_message: null,
              created_at: new Date().toISOString(),
              steps: [],
            },
          },
        };
      }
      return {
        data: {
          session_id: "11111111-1111-4111-8111-111111111111",
          mission: {
            id: "55555555-5555-4555-8555-555555555555",
            raw_text: "Bom Dia tudo bem?",
            status: "completed",
            final_summary: "Bom dia! Tudo ótimo e pronto para ajudar na operação de hoje.",
            error_message: null,
            created_at: new Date().toISOString(),
            steps: [],
          },
        },
      };
    });

    render(
      <IdiomaProvider locale="pt-BR">
        <MaestroFloatingBubble />
      </IdiomaProvider>,
    );

    fireEvent.click(await screen.findByTestId("maestro-floating-open"));
    await waitFor(() => expect(getMock).toHaveBeenCalled());

    const campo = screen.getByPlaceholderText("Peça qualquer coisa ao Maestro... (Enter envia)");

    fireEvent.change(campo, { target: { value: "Como está o financeiro desta semana?" } });
    fireEvent.submit(campo.closest("form")!);

    expect(
      await screen.findByText("Entradas de R$ 18.200,00 e saídas de R$ 5.800,00 nesta semana."),
    ).toBeTruthy();
    expect(screen.queryByText("Consultando dados agora...")).toBeNull();
    expect(screen.queryByText("Acionando especialistas...")).toBeNull();

    fireEvent.change(campo, { target: { value: "Bom Dia tudo bem?" } });
    fireEvent.submit(campo.closest("form")!);

    expect(
      await screen.findByText("Bom dia! Tudo ótimo e pronto para ajudar na operação de hoje."),
    ).toBeTruthy();
    expect(screen.queryByText("Consultando dados agora...")).toBeNull();
    expect(screen.queryByText("Acionando especialistas...")).toBeNull();
  });

  it("permite clicar direto no microfone do balão fechado e se oculta na tela /app/ai/maestro", async () => {
    const { rerender } = render(
      <IdiomaProvider locale="pt-BR">
        <MaestroFloatingBubble />
      </IdiomaProvider>,
    );

    const botaoMic = await screen.findByTestId("maestro-floating-mic");
    fireEvent.click(botaoMic);

    await waitFor(() => {
      expect(startRecordingMock).toHaveBeenCalledWith({ autoStopOnSilence: true });
    });

    rotaAtual = "/app/ai/maestro";
    rerender(
      <IdiomaProvider locale="pt-BR">
        <MaestroFloatingBubble />
      </IdiomaProvider>,
    );

    expect(screen.queryByTestId("maestro-floating-panel")).toBeNull();
    expect(screen.queryByTestId("maestro-floating-open")).toBeNull();
  });

  it("atualiza automaticamente por polling uma missão em execução e evita o canto extremo inferior direito", async () => {
    let contadorPoll = 0;
    getMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/ai/maestro/memory")) {
        return {
          data: { active_session: { id: "11111111-1111-4111-8111-111111111111" } },
        };
      }
      if (url.startsWith("/api/v1/ai/maestro/voice-config")) {
        return {
          data: { voice_name: "Kore", always_speak: false },
        };
      }
      contadorPoll += 1;
      if (contadorPoll === 1) {
        return {
          data: {
            missions: [
              {
                id: "33333333-3333-4333-8333-333333333333",
                raw_text: "Como está o financeiro desta semana?",
                status: "running",
                final_summary: null,
                error_message: null,
                created_at: new Date().toISOString(),
                steps: [],
              },
            ],
          },
        };
      }
      return {
        data: {
          missions: [
            {
              id: "33333333-3333-4333-8333-333333333333",
              raw_text: "Como está o financeiro desta semana?",
              status: "completed",
              final_summary: "Saldo positivo de R$ 12.400,00 nesta semana na conta PagSeguro.",
              error_message: null,
              created_at: new Date().toISOString(),
              steps: [],
            },
          ],
        },
      };
    });

    render(
      <IdiomaProvider locale="pt-BR">
        <MaestroFloatingBubble />
      </IdiomaProvider>,
    );

    const gatilhoGrupo = await screen.findByTestId("maestro-floating-trigger-group");
    expect(gatilhoGrupo.className).toContain("sm:right-20");

    fireEvent.click(await screen.findByTestId("maestro-floating-open"));

    const painel = await screen.findByTestId("maestro-floating-panel");
    expect(painel.className).toContain("sm:right-20");

    expect(await screen.findByText("Consultando dados agora...")).toBeTruthy();

    expect(
      await screen.findByText(
        "Saldo positivo de R$ 12.400,00 nesta semana na conta PagSeguro.",
        {},
        { timeout: 4500 },
      ),
    ).toBeTruthy();
  });

  it("reconcilia item temp-* via polling resiliente enquanto o POST ainda está em voo", async () => {
    let resolverPost!: (val: unknown) => void;
    postMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolverPost = resolve;
        }),
    );

    let pollMissoes = 0;
    getMock.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/v1/ai/maestro/memory")) {
        return {
          data: { active_session: { id: "11111111-1111-4111-8111-111111111111" } },
        };
      }
      if (url.startsWith("/api/v1/ai/maestro/voice-config")) {
        return {
          data: { voice_name: "Kore", always_speak: false },
        };
      }
      pollMissoes += 1;
      if (pollMissoes === 1) {
        return { data: { missions: [] } };
      }
      return {
        data: {
          missions: [
            {
              id: "66666666-6666-4666-8666-666666666666",
              request_text: "Quais contas tenho para pagar hoje?",
              status: "completed",
              final_summary: "Há 2 boletos vencendo hoje no total de R$ 940,00.",
              error_message: null,
              created_at: new Date().toISOString(),
              steps: [],
            },
          ],
        },
      };
    });

    render(
      <IdiomaProvider locale="pt-BR">
        <MaestroFloatingBubble />
      </IdiomaProvider>,
    );

    fireEvent.click(await screen.findByTestId("maestro-floating-open"));
    await waitFor(() => expect(pollMissoes).toBe(1));

    const campo = screen.getByPlaceholderText("Peça qualquer coisa ao Maestro... (Enter envia)");
    fireEvent.change(campo, { target: { value: "Quais contas tenho para pagar hoje?" } });
    fireEvent.submit(campo.closest("form")!);

    expect(await screen.findByText("Consultando dados agora...")).toBeTruthy();

    expect(
      await screen.findByText(
        "Há 2 boletos vencendo hoje no total de R$ 940,00.",
        {},
        { timeout: 4500 },
      ),
    ).toBeTruthy();

    await act(async () => {
      resolverPost({
        data: {
          session_id: "11111111-1111-4111-8111-111111111111",
          mission: {
            id: "66666666-6666-4666-8666-666666666666",
            raw_text: "Quais contas tenho para pagar hoje?",
            status: "completed",
            final_summary: "Há 2 boletos vencendo hoje no total de R$ 940,00.",
            error_message: null,
            created_at: new Date().toISOString(),
            steps: [],
          },
        },
      });
    });
  });
});

import { AgentCard } from "@/app/app/ai/agents/_components/AgentCard";
import { bloqueioDePublicacao } from "@/lib/ai/agents/bloqueio-de-publicacao";
import { publishAgentVersion } from "@/lib/ai/agents/publish";

describe("Esquadrão Maestro — Publicação sem número externo e Cartão de Ligação", () => {
  it("bloqueioDePublicacao libera membroDoMaestro sem número conectado, mas barra número quebrado ou falta de credencial", () => {
    expect(
      bloqueioDePublicacao({
        temRascunhoVigente: true,
        formularioValido: true,
        alteracoesNaoSalvas: false,
        provedor: "openai",
        chave: {
          daInstalacao: false,
          instalacaoTemChaveDoProvedor: false,
          estadoDaCredencialDaOrg: "validated",
        },
        numero: { estado: null },
        membroDoMaestro: true,
      }),
    ).toBeNull();

    expect(
      bloqueioDePublicacao({
        temRascunhoVigente: true,
        formularioValido: true,
        alteracoesNaoSalvas: false,
        provedor: "openai",
        chave: {
          daInstalacao: false,
          instalacaoTemChaveDoProvedor: false,
          estadoDaCredencialDaOrg: null,
        },
        numero: { estado: null },
        membroDoMaestro: true,
      }),
    ).toEqual({ codigo: "sem_chave", provedor: "openai" });

    expect(
      bloqueioDePublicacao({
        temRascunhoVigente: true,
        formularioValido: true,
        alteracoesNaoSalvas: false,
        provedor: "openai",
        chave: {
          daInstalacao: false,
          instalacaoTemChaveDoProvedor: false,
          estadoDaCredencialDaOrg: "validated",
        },
        numero: { estado: "STOPPED" },
        membroDoMaestro: true,
      }),
    ).toEqual({ codigo: "numero_desconectado", estado: "STOPPED" });
  });

  it("publishAgentVersion publica diretamente membro do Maestro sem channel_session_id filtrando organization_id", async () => {
    const filtrosOrg: Array<{ tabela: string; campo: string; valor: unknown }> = [];
    const updatesRealizados: Array<{ tabela: string; payload: Record<string, unknown> }> = [];
    const rpcSpy = vi.fn();

    const adminMock = {
      rpc: rpcSpy,
      from: (tabela: string) => {
        let operacao: "select" | "update" = "select";
        const eqs: Record<string, unknown> = {};

        const chain = {
          select: () => {
            operacao = "select";
            return chain;
          },
          update: (payload: Record<string, unknown>) => {
            operacao = "update";
            updatesRealizados.push({ tabela, payload });
            return chain;
          },
          eq: (campo: string, valor: unknown) => {
            eqs[campo] = valor;
            filtrosOrg.push({ tabela, campo, valor });
            return chain;
          },
          neq: () => chain,
          maybeSingle: async () => {
            if (tabela === "ai_agent_versions" && eqs.id === "ver-nova") {
              return {
                data: {
                  id: "ver-nova",
                  agent_id: "ag-maestro",
                  status: "draft",
                  credential_id: "cred-valida",
                  provider: "openai",
                  channel_session_id: null,
                  handoff_legal_enabled: true,
                },
                error: null,
              };
            }
            if (tabela === "ai_agents") {
              return {
                data: {
                  id: "ag-maestro",
                  config: { maestro_role: "orchestrator" },
                  published_version_id: "ver-antiga",
                  archived_at: null,
                },
                error: null,
              };
            }
            if (tabela === "ai_provider_credentials") {
              return {
                data: {
                  id: "cred-valida",
                  provider: "openai",
                  is_active: true,
                  validated_at: "2026-11-01T10:00:00Z",
                },
                error: null,
              };
            }
            return { data: { handoff_legal_enabled: true }, error: null };
          },
          then: (resolve: (v: { error: null }) => unknown) => {
            if (operacao === "update") {
              return Promise.resolve(resolve({ error: null }));
            }
            return Promise.resolve(resolve({ error: null }));
          },
        };
        return chain;
      },
    };

    const res = await publishAgentVersion(adminMock as never, {
      orgId: "org-123",
      agentId: "ag-maestro",
      versionId: "ver-nova",
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.agent_id).toBe("ag-maestro");
      expect(res.version_id).toBe("ver-nova");
      expect(res.previous_version_id).toBe("ver-antiga");
    }
    expect(rpcSpy).not.toHaveBeenCalled();
    expect(updatesRealizados).toHaveLength(3);
    expect(
      filtrosOrg.filter((f) => f.campo === "organization_id" && f.valor === "org-123").length,
    ).toBeGreaterThanOrEqual(6);
  });

  it("AgentCard exibe selo amigável para agentes do Esquadrão Maestro", () => {
    render(
      <IdiomaProvider locale="pt-BR">
        <AgentCard
          canWrite={false}
          agent={{
            id: "ag-1",
            organization_id: "org-1",
            name: "Maestro — Orquestrador Geral",
            description: "Coordena o esquadrão",
            kind: "mcp_agent",
            model: "gpt-4.1",
            system_prompt: "Você é o Maestro.",
            guardrails: {},
            active_kb_version_id: null,
            is_active: true,
            is_default: false,
            priority: 100,
            published_version_id: "v-1",
            archived_at: null,
            paused_at: null,
            config: { maestro_role: "orchestrator" },
            created_at: "2026-11-01T00:00:00Z",
            updated_at: "2026-11-01T00:00:00Z",
            versao_publicada: { provider: "openai", model: "gpt-4.1" },
          }}
        />
      </IdiomaProvider>,
    );

    expect(screen.getByText("Canal executivo interno + Voz")).toBeTruthy();
  });
});
