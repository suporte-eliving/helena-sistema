import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();
const postMock = vi.fn();
const startRecordingMock = vi.fn().mockResolvedValue(true);
let ditar: (texto: string) => void;

vi.mock("next/navigation", () => ({
  usePathname: () => "/app/kanban",
}));

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
  },
}));

vi.mock("@/hooks/useVoiceCapture", () => ({
  useVoiceCapture: ({ onTranscribed }: { onTranscribed: typeof ditar }) => {
    ditar = onTranscribed;
    return {
      startRecording: startRecordingMock,
      stopRecording: vi.fn().mockResolvedValue(null),
      cancelRecording: vi.fn(),
      isRecording: false,
      elapsedSeconds: 0,
      isTranscribing: false,
      audioLevel: 0,
    };
  },
}));

vi.mock("@/components/feedback/ApiErrorToast", () => ({
  showApiError: vi.fn(),
}));

import { MaestroFloatingBubble } from "@/components/shell/MaestroFloatingBubble";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";

describe("MaestroFloatingBubble — Balão Flutuante Global do Orquestrador", () => {
  beforeEach(() => {
    getMock.mockReset().mockResolvedValue({ data: { missions: [] } });
    postMock.mockReset();
    startRecordingMock.mockClear();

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

  it("respeita o modo de texto ao ditar um pedido", async () => {
    render(<IdiomaProvider locale="pt-BR"><MaestroFloatingBubble /></IdiomaProvider>);
    fireEvent.click(await screen.findByTestId("maestro-floating-open"));
    await screen.findByText("Só texto");
    await act(async () => ditar("Liste meus negócios de hoje"));
    expect(postMock.mock.calls[0]?.[1]).toMatchObject({
      input_mode: "audio",
      reply_with_voice: false,
    });
  });

  it("descarta áudio tardio mesmo quando a voz é religada", async () => {
    const arquivoDeAudio = vi.fn(() => "blob:audio-de-teste");
    class UrlDeTeste extends URL {
      static override createObjectURL = arquivoDeAudio;
    }
    vi.stubGlobal("URL", UrlDeTeste);
    try {
      let entregar!: (valor: unknown) => void;
      postMock.mockReturnValueOnce(new Promise((resolve) => { entregar = resolve; }));
      render(<IdiomaProvider locale="pt-BR"><MaestroFloatingBubble /></IdiomaProvider>);
      fireEvent.click(await screen.findByTestId("maestro-floating-open"));
      fireEvent.click(await screen.findByText("Só texto"));
      const campo = screen.getByPlaceholderText("Peça qualquer coisa ao Maestro... (Enter envia)");
      fireEvent.change(campo, { target: { value: "Liste os contatos" } });
      fireEvent.submit(campo.closest("form")!);
      expect(postMock.mock.calls[0]?.[1]).toMatchObject({ reply_with_voice: true });
      fireEvent.click(screen.getByText("Voz ligada"));
      fireEvent.click(screen.getByText("Só texto"));
      await act(async () => entregar({ data: {
        mission: {
          id: "33333333-3333-4333-8333-333333333333",
          status: "completed",
          raw_text: "Liste os contatos",
          final_summary: "Resposta tardia.",
          created_at: new Date().toISOString(),
          steps: [],
        },
        voice_audio_base64: "SUQz",
      } }));
      expect(await screen.findByText("Resposta tardia.")).toBeTruthy();
      expect(arquivoDeAudio).not.toHaveBeenCalled();
      expect(startRecordingMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fala sob demanda, ignora a preferência antiga e reabre em texto", async () => {
    getMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/voice-config")) {
        return { data: { voice_name: "Kore", always_speak: true } };
      }
      return { data: { missions: [] } };
    });
    render(
      <IdiomaProvider locale="pt-BR">
        <MaestroFloatingBubble />
      </IdiomaProvider>,
    );
    fireEvent.click(await screen.findByTestId("maestro-floating-open"));
    await waitFor(() => expect(getMock).toHaveBeenCalledWith("/api/v1/ai/maestro/missions?limit=12"));
    expect(await screen.findByText("Só texto")).toBeTruthy();
    expect(startRecordingMock).not.toHaveBeenCalled();
    const enviar = (texto: string) => {
      const campo = screen.getByPlaceholderText("Peça qualquer coisa ao Maestro... (Enter envia)");
      fireEvent.change(campo, { target: { value: texto } });
      fireEvent.submit(campo.closest("form")!);
    };
    enviar("Liste meus negócios de hoje");
    await screen.findByText("Você tem 4 negócios ativos hoje no funil Comercial.");
    expect(postMock.mock.calls[0]?.[1]).toMatchObject({ reply_with_voice: false });
    fireEvent.click(screen.getByText("Só texto"));
    expect(screen.getByText("Voz ligada")).toBeTruthy();
    enviar("Liste as tarefas");
    await waitFor(() => expect(postMock.mock.calls[1]?.[1]).toMatchObject({ reply_with_voice: true }));
    fireEvent.click(screen.getByLabelText("Minimizar assistente"));
    fireEvent.click(await screen.findByTestId("maestro-floating-open"));
    expect(await screen.findByText("Só texto")).toBeTruthy();
    expect(startRecordingMock).not.toHaveBeenCalled();
  });
});
