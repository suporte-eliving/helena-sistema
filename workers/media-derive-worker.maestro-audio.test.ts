import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  download: vi.fn(),
  reagirAConclusaoDeDerivacao: vi.fn(async () => ({ acao: "nada", porque: "sem_marca" })),
  avaliarPedidosFalados: vi.fn(async () => undefined),
  tentarComandoMaestroPorAudioTranscrito: vi.fn(async () => false),
  retomarAudioAdiadoDeMembroSemTranscricao: vi.fn(async () => true),
  lerPessoalDaConversa: vi.fn(async () => ({ pessoal: false, erro: null })),
  deriveMediaText: vi.fn(async () => "Maestro aprova 5 vídeos"),
  decidirTranscricao: vi.fn(),
  updatePatch: vi.fn(),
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
      const linha =
        table === "messages"
          ? messageRow
          : table === "ai_agent_versions"
            ? { id: "ver-1" }
            : table === "user_organizations"
              ? { whatsapp_e164: "+5511999999999" }
              : null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const terminais: any = {
        maybeSingle: async () => ({ data: linha, error: null }),
        single: async () => ({ data: linha, error: null }),
        insert: async () => ({ error: null }),
        update: (patch: Record<string, unknown>) => {
          mocks.updatePatch(patch);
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
  retomarAudioAdiadoDeMembroSemTranscricao: mocks.retomarAudioAdiadoDeMembroSemTranscricao,
}));
vi.mock("@/lib/messaging/media/escada-de-transcricao", () => ({
  decidirTranscricao: mocks.decidirTranscricao,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { TranscriptionTooLargeError } from "@/lib/messaging/media/transcription";
import { deriveMessageMedia, MARCADOR_NAO_LIDA } from "./media-derive-worker";

function criarEvento(attempts = 0) {
  return {
    id: "ev-audio-1",
    organization_id: "org-1",
    event_type: "media.derive_requested",
    entity_kind: "message",
    entity_id: "msg-audio-1",
    payload: { message_id: "msg-audio-1" },
    metadata: {},
    consumed_by: [],
    attempts,
  };
}

describe("workers/media-derive-worker — anti-dupla-execução de comando de voz do Maestro", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    messageRow.type = "audio";
    messageRow.media_mime = "audio/ogg";
    messageRow.media_storage_path = "org-1/conv-1/msg-audio-1.ogg";
    messageRow.media_derived_status = null;
    messageRow.direction = "inbound";
    messageRow.sent_via = null;
    mocks.download.mockResolvedValue({
      data: new Blob([new Uint8Array([1, 2, 3, 4])]),
      error: null,
    });
    mocks.deriveMediaText.mockResolvedValue("Maestro aprova 5 vídeos");
    mocks.lerPessoalDaConversa.mockResolvedValue({ pessoal: false, erro: null });
    mocks.decidirTranscricao.mockResolvedValue({
      origem: "openai_da_organizacao",
      motivo: "ok",
      anuncio: { provider: "openai", modelId: "whisper-1" },
      transcriber: { transcribe: vi.fn(async () => "texto") },
    });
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

  it("retoma áudio adiado de membro quando não há transcriber disponível (ex.: org sem chave de transcrição)", async () => {
    mocks.decidirTranscricao.mockResolvedValue({
      origem: "nada",
      motivo: "nenhum provedor de transcrição configurado",
      anuncio: { provider: "nenhum", modelId: null },
      transcriber: null,
    });

    const res = await deriveMessageMedia(criarEvento());

    expect(res).toEqual({
      consumer_key: "media_derive_v1",
      status: "ok",
      detail: "transcricao_indisponivel: nada",
    });
    expect(mocks.retomarAudioAdiadoDeMembroSemTranscricao).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        organizationId: "org-1",
        conversationId: "conv-1",
        messageId: "msg-audio-1",
        motivo: "transcricao_indisponivel",
      }),
    );
  });

  it("retoma áudio adiado de membro quando a transcrição volta vazia (inclusive com sent_via external_device)", async () => {
    messageRow.sent_via = "external_device";
    mocks.deriveMediaText.mockResolvedValue("   ");

    const res = await deriveMessageMedia(criarEvento());

    expect(res).toEqual({
      consumer_key: "media_derive_v1",
      status: "ok",
      detail: "transcricao_vazia",
    });
    expect(mocks.retomarAudioAdiadoDeMembroSemTranscricao).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        organizationId: "org-1",
        conversationId: "conv-1",
        messageId: "msg-audio-1",
        motivo: "transcricao_vazia",
      }),
    );
  });

  it("retoma áudio adiado de membro quando o arquivo excede 25 MB (TranscriptionTooLargeError)", async () => {
    mocks.deriveMediaText.mockRejectedValue(new TranscriptionTooLargeError(25 * 1024 * 1024));

    const res = await deriveMessageMedia(criarEvento());

    expect(res).toEqual({
      consumer_key: "media_derive_v1",
      status: "skipped",
      detail: "transcription_audio_too_large",
    });
    expect(mocks.retomarAudioAdiadoDeMembroSemTranscricao).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        motivo: "transcription_audio_too_large",
      }),
    );
  });

  it("retoma áudio adiado de membro na falha definitiva (último attempt), mas não em retry intermediário", async () => {
    mocks.deriveMediaText.mockRejectedValue(new Error("provider_503"));

    const retry = await deriveMessageMedia(criarEvento(0));
    expect(retry.status).toBe("error");
    expect(mocks.retomarAudioAdiadoDeMembroSemTranscricao).not.toHaveBeenCalled();

    const terminal = await deriveMessageMedia(criarEvento(4));
    expect(terminal.status).toBe("error");
    expect(mocks.retomarAudioAdiadoDeMembroSemTranscricao).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        motivo: "derivacao_falhou_definitivamente",
      }),
    );
  });

  it("marca vídeo com derivação vazia como failed + marcador (nunca ready vazio)", async () => {
    messageRow.type = "video";
    messageRow.media_mime = "video/mp4";
    messageRow.media_storage_path = "org-1/conv-1/msg-video-1.mp4";
    mocks.deriveMediaText.mockResolvedValue("");

    const res = await deriveMessageMedia(criarEvento());

    expect(res).toEqual({
      consumer_key: "media_derive_v1",
      status: "ok",
      detail: "video_derivacao_vazia",
    });
    expect(mocks.updatePatch).toHaveBeenCalledWith(
      expect.objectContaining({
        media_derived_status: "failed",
        media_derived_text: MARCADOR_NAO_LIDA,
      }),
    );
    expect(mocks.updatePatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ media_derived_status: "ready" }),
    );
    expect(mocks.retomarAudioAdiadoDeMembroSemTranscricao).not.toHaveBeenCalled();
  });

  it("aciona tentarComandoMaestroPorAudioTranscrito para áudio inbound com sent_via='external_device', sem acionar avaliarPedidosFalados", async () => {
    messageRow.sent_via = "external_device";

    // 1) Quando é comando de voz do Maestro: trata e retorna cedo
    mocks.tentarComandoMaestroPorAudioTranscrito.mockResolvedValueOnce(true);
    const resComando = await deriveMessageMedia(criarEvento());

    expect(resComando).toEqual({ consumer_key: "media_derive_v1", status: "ok" });
    expect(mocks.tentarComandoMaestroPorAudioTranscrito).toHaveBeenCalledTimes(1);
    expect(mocks.tentarComandoMaestroPorAudioTranscrito).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        organizationId: "org-1",
        conversationId: "conv-1",
        messageId: "msg-audio-1",
        transcricao: "Maestro aprova 5 vídeos",
      }),
    );
    expect(mocks.reagirAConclusaoDeDerivacao).not.toHaveBeenCalled();
    expect(mocks.avaliarPedidosFalados).not.toHaveBeenCalled();

    // 2) Quando NÃO é comando do Maestro (retorna false, ex.: retomando áudio adiado de membro):
    // segue para reagirAConclusaoDeDerivacao, mas mantém avaliarPedidosFalados bloqueado para external_device
    vi.clearAllMocks();
    messageRow.media_derived_status = null;
    messageRow.sent_via = "external_device";
    mocks.download.mockResolvedValue({
      data: new Blob([new Uint8Array([1, 2, 3, 4])]),
      error: null,
    });
    mocks.deriveMediaText.mockResolvedValue("não quero mais receber mensagem nenhuma de vocês");
    mocks.lerPessoalDaConversa.mockResolvedValue({ pessoal: false, erro: null });
    mocks.decidirTranscricao.mockResolvedValue({
      origem: "openai_da_organizacao",
      motivo: "ok",
      anuncio: { provider: "openai", modelId: "whisper-1" },
      transcriber: { transcribe: vi.fn(async () => "texto") },
    });
    mocks.tentarComandoMaestroPorAudioTranscrito.mockResolvedValueOnce(false);

    const resNormal = await deriveMessageMedia(criarEvento());

    expect(resNormal).toEqual({ consumer_key: "media_derive_v1", status: "ok" });
    expect(mocks.tentarComandoMaestroPorAudioTranscrito).toHaveBeenCalledTimes(1);
    expect(mocks.reagirAConclusaoDeDerivacao).toHaveBeenCalledTimes(1);
    expect(mocks.avaliarPedidosFalados).not.toHaveBeenCalled();

    // 3) Controle: áudio enviado pelo painel (sent_via='user') não aciona nem Maestro nem pedidos falados
    vi.clearAllMocks();
    messageRow.media_derived_status = null;
    messageRow.sent_via = "user";
    mocks.download.mockResolvedValue({
      data: new Blob([new Uint8Array([1, 2, 3, 4])]),
      error: null,
    });
    mocks.deriveMediaText.mockResolvedValue("Maestro aprova 5 vídeos");
    mocks.lerPessoalDaConversa.mockResolvedValue({ pessoal: false, erro: null });
    mocks.decidirTranscricao.mockResolvedValue({
      origem: "openai_da_organizacao",
      motivo: "ok",
      anuncio: { provider: "openai", modelId: "whisper-1" },
      transcriber: { transcribe: vi.fn(async () => "texto") },
    });

    const resPainel = await deriveMessageMedia(criarEvento());

    expect(resPainel).toEqual({ consumer_key: "media_derive_v1", status: "ok" });
    expect(mocks.tentarComandoMaestroPorAudioTranscrito).not.toHaveBeenCalled();
    expect(mocks.avaliarPedidosFalados).not.toHaveBeenCalled();
  });
});
