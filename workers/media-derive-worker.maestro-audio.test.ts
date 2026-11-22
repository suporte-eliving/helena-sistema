import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  download: vi.fn(),
  reagirAConclusaoDeDerivacao: vi.fn(async () => ({ acao: "nada", porque: "sem_marca" })),
  avaliarPedidosFalados: vi.fn(async () => undefined),
  tentarComandoMaestroPorAudioTranscrito: vi.fn(async () => false),
  lerPessoalDaConversa: vi.fn(async () => ({ pessoal: false, erro: null })),
  deriveMediaText: vi.fn(async () => "Maestro aprova 5 vídeos"),
  resolveOrgLlmConfig: vi.fn(async () => ({
    provider: "openai",
    apiKey: "sk-test",
    origemDaChave: "credencial_da_organizacao",
    defaultModel: "gpt-5",
    params: {},
    enabledModels: [],
    orcamento: { modo: "off", tetoCents: 0, efetivoEm: null, limiarPct: 80 },
    orcamentoIndisponivelPorque: null,
    baseUrl: null,
  })),
}));

const messageRow = {
  id: "msg-audio-1",
  organization_id: "org-1",
  conversation_id: "conv-1",
  type: "audio",
  media_mime: "audio/ogg",
  media_storage_path: "org-1/conv-1/msg-audio-1.ogg",
  media_derived_status: null as string | null,
  metadata: {},
  direction: "inbound",
  sent_via: null as string | null,
  created_at: "2026-11-22T12:00:00.000Z",
};

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const linha = table === "messages" ? messageRow : null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const terminais: any = {
        maybeSingle: async () => ({ data: linha, error: null }),
        single: async () => ({ data: linha, error: null }),
        update: () => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const chain: any = new Proxy(
            {
              then: (onFulfilled: (v: unknown) => void) =>
                Promise.resolve({ data: [{ id: messageRow.id }], error: null }).then(onFulfilled),
            },
            { get: (alvo, prop) => (prop in alvo ? alvo[prop as keyof typeof alvo] : () => chain) },
          );
          return chain;
        },
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chain: any = new Proxy(terminais, {
        get: (alvo, prop) => (prop in alvo ? alvo[prop as keyof typeof alvo] : () => chain),
      });
      return chain;
    },
    storage: {
      from: () => ({ download: mocks.download }),
    },
  }),
}));

vi.mock("@/lib/contacts/contato-pessoal", () => ({
  lerPessoalDaConversa: mocks.lerPessoalDaConversa,
}));
vi.mock("@/lib/messaging/media/derive", () => ({
  deriveMediaText: mocks.deriveMediaText,
}));
vi.mock("@/lib/agent-engine/edge/llm/credentials", () => ({
  resolveOrgLlmConfig: mocks.resolveOrgLlmConfig,
}));
vi.mock("@/lib/escalacao/handoff-tecnico", () => ({
  reagirAConclusaoDeDerivacao: mocks.reagirAConclusaoDeDerivacao,
}));
vi.mock("@/workers/media-derive-worker.pedidos", () => ({
  avaliarPedidosFalados: mocks.avaliarPedidosFalados,
}));
vi.mock("@/lib/channels/pos-entrada", () => ({
  tentarComandoMaestroPorAudioTranscrito: mocks.tentarComandoMaestroPorAudioTranscrito,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { deriveMessageMedia } from "./media-derive-worker";

function criarEvento() {
  return {
    id: "ev-audio-1",
    organization_id: "org-1",
    event_type: "media.derive_requested",
    entity_kind: "message",
    entity_id: "msg-audio-1",
    payload: { message_id: "msg-audio-1" },
    metadata: {},
    consumed_by: [],
    attempts: 0,
  };
}

describe("workers/media-derive-worker — anti-dupla-execução de comando de voz do Maestro", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.download.mockResolvedValue({
      data: new Blob([new Uint8Array([1, 2, 3, 4])]),
      error: null,
    });
    mocks.deriveMediaText.mockResolvedValue("Maestro aprova 5 vídeos");
    mocks.lerPessoalDaConversa.mockResolvedValue({ pessoal: false, erro: null });
  });

  it("quando o áudio transcrito é tratado pelo Maestro, NÃO chama reagirAConclusaoDeDerivacao nem avaliarPedidosFalados", async () => {
    mocks.tentarComandoMaestroPorAudioTranscrito.mockResolvedValue(true);

    const res = await deriveMessageMedia(criarEvento());

    expect(res).toEqual({ consumer_key: "media_derive_v1", status: "ok" });
    expect(mocks.tentarComandoMaestroPorAudioTranscrito).toHaveBeenCalledTimes(1);
    expect(mocks.reagirAConclusaoDeDerivacao).not.toHaveBeenCalled();
    expect(mocks.avaliarPedidosFalados).not.toHaveBeenCalled();
  });

  it("quando o áudio NÃO é comando do Maestro, chama Maestro primeiro e depois reagirAConclusaoDeDerivacao e avaliarPedidosFalados", async () => {
    const ordem: string[] = [];
    mocks.tentarComandoMaestroPorAudioTranscrito.mockImplementation(async () => {
      ordem.push("maestro");
      return false;
    });
    mocks.reagirAConclusaoDeDerivacao.mockImplementation(async () => {
      ordem.push("reagir_derivacao");
      return { acao: "nada", porque: "sem_marca" };
    });
    mocks.avaliarPedidosFalados.mockImplementation(async () => {
      ordem.push("pedidos_falados");
    });

    const res = await deriveMessageMedia(criarEvento());

    expect(res).toEqual({ consumer_key: "media_derive_v1", status: "ok" });
    expect(ordem).toEqual(["maestro", "reagir_derivacao", "pedidos_falados"]);
  });
});
