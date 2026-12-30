import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PainelDeMarcacao } from "@/components/agenda/PainelDeMarcacao";
import { useHorariosLivres } from "@/hooks/agenda/useHorariosLivres";
import { ApiError } from "@/lib/api/types";

const { get, aviso } = vi.hoisted(() => ({ get: vi.fn(), aviso: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: aviso }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function provedor() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return function Provedor({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

const mes = { de: "2027-03-01T03:00:00Z", ate: "2027-04-01T03:00:00Z" };
const motivo = "A disponibilidade deste responsável ainda não foi configurada.";
const resposta = {
  slots: [{ inicio: "2027-03-22T12:00:00Z", fim: "2027-03-22T12:30:00Z" }],
  fuso_da_regra: "America/Sao_Paulo",
  publicou_horarios: true,
  fuso_suposto: false,
};
const painel = {
  agora: new Date(2027, 2, 21, 10),
  ancora: new Date(2027, 2, 21, 10),
  responsavel: { id: "a", nome: "Ana", trilha: 1 as const },
  tipo: "Consulta",
  duracaoMin: 30,
  fuso: "America/Sao_Paulo",
  permiteEncaixe: true,
  horariosPorDia: { "2027-03-22": [{ instante: "2027-03-22T12:00:00Z", rotulo: "09:00" }] },
};

describe("disponibilidade da agenda acompanha a escolha do tipo", () => {
  it("a grade e o painel recebem o motivo da jornada sem disparar dois avisos globais", async () => {
    get.mockRejectedValue(new ApiError(422, "validation_failed", undefined, "id", motivo));
    const { result, rerender } = renderHook(({ tipo }) => ({
      grade: useHorariosLivres({ ...mes, event_type_id: tipo, ate: "2027-03-08T03:00:00Z" }),
      painel: useHorariosLivres({ ...mes, event_type_id: tipo, duracao_minutos: 30 }),
    }), { wrapper: provedor(), initialProps: { tipo: "a" } });
    await waitFor(() => {
      expect(result.current.grade.error?.message).toBe(motivo);
      expect(result.current.painel.error?.message).toBe(motivo);
    });
    expect(get).toHaveBeenCalledTimes(2);
    expect(aviso).not.toHaveBeenCalled();
    get.mockResolvedValue({ data: resposta });
    rerender({ tipo: "b" });
    await waitFor(() => {
      expect(result.current.grade.data).toEqual(resposta);
      expect(result.current.painel.data).toEqual(resposta);
    });
    expect(result.current.grade.error).toBeNull();
    expect(result.current.painel.error).toBeNull();
  });

  it("descarta uma falha tardia da consulta trocada sem ocultar erros do tipo atual", async () => {
    let recusar!: (err: Error) => void;
    get.mockImplementationOnce(() => new Promise((_, reject) => { recusar = reject; }));
    get.mockResolvedValueOnce({ data: resposta });
    const { result, rerender } = renderHook(
      ({ tipo }) => useHorariosLivres({ ...mes, event_type_id: tipo }),
      { wrapper: provedor(), initialProps: { tipo: "a" } },
    );
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    const signal = get.mock.calls[0]?.[1]?.signal as AbortSignal | undefined;
    rerender({ tipo: "b" });
    await waitFor(() => expect(result.current.data).toEqual(resposta));
    await act(async () => { recusar(new Error("falha antiga")); });
    expect(aviso).not.toHaveBeenCalled();
    expect(signal?.aborted).toBe(true);
    const falha = new ApiError(500, "internal_error", undefined, "id");
    get.mockRejectedValueOnce(falha);
    rerender({ tipo: "c" });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(aviso).toHaveBeenCalledExactlyOnceWith(falha);
  });

  it("exibe a recusa no próprio painel e a retira ao escolher um tipo com vaga", () => {
    const { rerender } = render(
      <PainelDeMarcacao {...painel} tipoId="a" horariosPorDia={{}} erroAoCarregar motivoDaConsulta={motivo} />,
    );
    expect(screen.getByTestId("motivo-do-bloqueio")).toHaveTextContent(motivo);
    rerender(<PainelDeMarcacao {...painel} tipoId="b" horariosPorDia={{}} fuso={undefined} mesCarregado={null} />);
    expect(screen.queryByTestId("motivo-do-bloqueio")).toBeNull();
    rerender(<PainelDeMarcacao {...painel} tipoId="b" />);
    expect(screen.queryByText(motivo)).toBeNull();
    expect(screen.getByTestId("dia-2027-03-22")).toBeEnabled();
  });

  it("mesmo nome e duração padrão não transferem a escolha ou encaixe para a outra agenda", () => {
    const { rerender } = render(<PainelDeMarcacao {...painel} tipoId="a" />);
    fireEvent.change(screen.getByTestId("duracao-do-atendimento"), { target: { value: "90" } });
    fireEvent.click(screen.getByTestId("dia-2027-03-22"));
    fireEvent.click(screen.getByTestId("abrir-encaixe"));
    fireEvent.change(screen.getByTestId("hora-do-encaixe"), { target: { value: "10:05" } });
    fireEvent.click(screen.getByTestId("horario-09:00"));
    expect(screen.getByTestId("confirmacao")).toBeVisible();
    rerender(<PainelDeMarcacao {...painel} tipoId="b" responsavel={{ id: "b", nome: "Bia", trilha: 1 }} />);
    expect(screen.queryByTestId("confirmacao")).toBeNull();
    expect(screen.getByTestId("coluna-de-horarios")).toHaveAttribute("data-aberta", "false");
    expect(screen.getByTestId("duracao-do-atendimento")).toHaveValue(30);
    fireEvent.click(screen.getByTestId("dia-2027-03-22"));
    fireEvent.click(screen.getByTestId("abrir-encaixe"));
    expect(screen.getByTestId("hora-do-encaixe")).toHaveValue("");
  });
});
