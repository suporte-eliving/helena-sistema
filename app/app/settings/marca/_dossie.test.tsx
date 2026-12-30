import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getMock, putMock, toastSuccessMock, showApiErrorMock } = vi.hoisted(() => ({
  getMock: vi.fn(),
  putMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  showApiErrorMock: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: getMock,
    put: putMock,
  },
}));

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (texto: string) => texto,
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    error: vi.fn(),
  },
}));

vi.mock("@/components/feedback/ApiErrorToast", () => ({
  showApiError: showApiErrorMock,
}));

import { AbaDossieDaMarca } from "./_dossie";

function renderDossie() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={qc}>
      <AbaDossieDaMarca orgId="org-1" />
    </QueryClientProvider>,
  );
}

describe("AbaDossieDaMarca — proteção contra overwrite destrutivo", () => {
  beforeEach(() => {
    getMock.mockReset();
    putMock.mockReset();
    toastSuccessMock.mockReset();
    showApiErrorMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("exibe skeleton de carregamento enquanto consulta está pendente e não expõe ações de salvar", () => {
    getMock.mockReturnValue(new Promise(() => {}));

    renderDossie();

    const container = screen.getByTestId("aba-dossie-marca");
    expect(container.getAttribute("aria-busy")).toBe("true");
    expect(document.querySelectorAll("[data-esqueleto]").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Salvar rascunho" })).toBeNull();
    expect(screen.queryByTestId("btn-aprovar-dossie")).toBeNull();
    expect(putMock).not.toHaveBeenCalled();
  });

  it("exibe alerta com botão Tentar novamente quando o GET falha, impede PUT e hidrata após retry bem-sucedido", async () => {
    getMock
      .mockRejectedValueOnce(new Error("Falha de rede no servidor"))
      .mockResolvedValueOnce({
        data: {
          dossie: {
            purpose: "Transformar energia limpa em autonomia",
            positioning: "Consultoria premium",
            brand_promise: null,
            target_audience: null,
            archetype: "Sábio",
            tone_of_voice: "Claro e objetivo",
            recommended_vocabulary: null,
            forbidden_words: null,
            key_differentials: null,
            common_objections: null,
            social_proof: null,
            flagship_offer: null,
            default_cta: "Falar no WhatsApp",
            palette_json: null,
            typography_json: null,
          },
          prontidao: {
            preenchidos: 5,
            total: 16,
            aprovado: false,
            faltantes: ["brand_promise"],
          },
        },
      });
    putMock.mockResolvedValue({ data: {} });

    renderDossie();

    const alerta = await screen.findByRole("alert");
    expect(alerta.textContent).toContain("Não foi possível carregar o dossiê da marca");
    expect(alerta.textContent).toContain("Falha de rede no servidor");
    expect(screen.queryByRole("button", { name: "Salvar rascunho" })).toBeNull();
    expect(putMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));

    expect(await screen.findByDisplayValue("Transformar energia limpa em autonomia")).toBeTruthy();
    expect(screen.getByDisplayValue("Falar no WhatsApp")).toBeTruthy();

    const btnSalvar = screen.getByRole("button", { name: "Salvar rascunho" });
    await waitFor(() => {
      expect((btnSalvar as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(btnSalvar);

    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    expect(putMock).toHaveBeenCalledWith(
      "/api/v1/marca/dossie",
      expect.objectContaining({
        purpose: "Transformar energia limpa em autonomia",
        default_cta: "Falar no WhatsApp",
      }),
    );
  });

  it("permite salvar normalmente quando o GET retorna dossie: null (organização sem dossiê ainda)", async () => {
    getMock.mockResolvedValueOnce({
      data: {
        dossie: null,
        prontidao: {
          preenchidos: 0,
          total: 16,
          aprovado: false,
          faltantes: ["purpose"],
        },
      },
    });
    putMock.mockResolvedValue({ data: {} });

    renderDossie();

    const btnSalvar = await screen.findByRole("button", { name: "Salvar rascunho" });
    await waitFor(() => {
      expect((btnSalvar as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(btnSalvar);

    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
  });

  it("preserva o rascunho no cancelamento e exige salvar após preencher o exemplo", async () => {
    getMock.mockResolvedValue({
      data: { dossie: null, prontidao: { preenchidos: 0, total: 16, aprovado: false, faltantes: [] } },
    });
    renderDossie();
    const campo = await screen.findByLabelText(/Propósito da marca/);
    fireEvent.change(campo, { target: { value: "Minha proposta" } });
    const exemplo = screen.getByTestId("btn-preset-eliving");
    fireEvent.click(exemplo);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
    expect((campo as HTMLTextAreaElement).value).toBe("Minha proposta");
    fireEvent.click(exemplo);
    fireEvent.click(await screen.findByRole("button", { name: "Preencher formulário" }));
    expect((campo as HTMLTextAreaElement).value).not.toBe("Minha proposta");
    expect((campo as HTMLTextAreaElement).value.length).toBeGreaterThan(10);
    expect(putMock).not.toHaveBeenCalled();
  });

  it("avisa antes de substituir uma versão aprovada por um rascunho", async () => {
    getMock.mockResolvedValue({ data: {
      dossie: { purpose: "Original", approved_at: "2026-12-01" },
      prontidao: { preenchidos: 2, total: 16, aprovado: true, faltantes: [] },
    } });
    putMock.mockResolvedValue({ data: {} });
    renderDossie();
    fireEvent.change(await screen.findByDisplayValue("Original"), { target: { value: "Novo texto" } });
    fireEvent.click(screen.getByText("Salvar rascunho"));
    fireEvent.click(await screen.findByText("Cancelar"));
    expect(putMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Salvar rascunho"));
    fireEvent.click(await screen.findByText("Salvar e pausar"));
    await waitFor(() => expect(putMock).toHaveBeenCalledWith("/api/v1/marca/dossie",
      expect.objectContaining({ purpose: "Novo texto", approve: false })));
  });

  it("mantém botões de salvar bloqueados e ignora clique enquanto !hidratado (resposta sem payload)", async () => {
    getMock.mockResolvedValueOnce({ data: null });

    renderDossie();

    const btnSalvar = (await screen.findByRole("button", {
      name: "Salvar rascunho",
    })) as HTMLButtonElement;
    const btnAprovar = screen.getByTestId("btn-aprovar-dossie") as HTMLButtonElement;
    const btnPreset = screen.getByTestId("btn-preset-eliving") as HTMLButtonElement;

    expect(btnSalvar.disabled).toBe(true);
    expect(btnAprovar.disabled).toBe(true);
    expect(btnPreset.disabled).toBe(true);
    expect(btnPreset.textContent).toBe("Ver dossiê de exemplo");

    fireEvent.click(btnSalvar);
    fireEvent.click(btnAprovar);
    expect(putMock).not.toHaveBeenCalled();
  });
});
