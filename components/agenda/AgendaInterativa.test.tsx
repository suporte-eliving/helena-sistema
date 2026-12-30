import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgendaInterativa } from "./AgendaInterativa";
import type { Agendamento } from "./tipos";

const remarcar = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock("@/hooks/agenda/useRemarcarAgendamento", () => ({
  useRemarcarAgendamento: () => remarcar,
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useLocaleDeData: () => undefined }));
vi.mock("@/hooks/agenda/useHorariosLivres", () => ({
  useHorariosLivres: () => ({
    data: { publicou_horarios: true, slots: [{ inicio: A }, { inicio: B }] },
  }),
}));

const A = "2026-09-16T03:30:00.000Z";
const B = "2026-09-16T04:30:00.000Z";

type Grade = {
  agendamentos: Agendamento[];
  interacao: { onArrastarPara: (opcao: { instante: string; id: string }) => void };
};

vi.mock("./GradeDaAgenda", () => ({
  GradeDaAgenda: ({ agendamentos, interacao }: Grade) => (
    <div>
      <output data-testid="inicio">{agendamentos[0]?.comeca}</output>
      <button onClick={() => interacao.onArrastarPara({ instante: A, id: "atendimento" })}>Mover A</button>
      <button onClick={() => interacao.onArrastarPara({ instante: B, id: "atendimento" })}>Mover B</button>
    </div>
  ),
}));

const original: Agendamento = {
  id: "atendimento",
  titulo: "Consulta",
  responsavelId: "pessoa",
  comeca: "2026-09-16T03:00:00.000Z",
  termina: "2026-09-16T03:30:00.000Z",
  origem: "ui",
  situacao: "confirmed",
};

function grade(item: Agendamento = original, fuso = "America/Sao_Paulo") {
  return (
    <AgendaInterativa
      visao="semana"
      ancora={new Date(original.comeca)}
      agora={new Date("2026-09-15T12:00:00Z")}
      fuso={fuso}
      pessoas={[{ id: "pessoa", nome: "Responsável", trilha: 1 }]}
      agendamentos={[item]}
      recorte={{ de: "2026-09-13", ate: "2026-09-20" }}
      tipo={{ id: "tipo", duracaoMin: 30 }}
      tipos={[{ id: "tipo", nome: "Consulta", duracaoMin: 30 }]}
      onEscolherTipo={vi.fn()}
      onMarcarEm={vi.fn()}
    />
  );
}

function mover(opcao: "A" | "B") {
  fireEvent.click(screen.getByRole("button", { name: "Mover " + opcao }));
  fireEvent.click(screen.getByTestId("confirmar-remarcacao-botao"));
}

beforeEach(() => {
  remarcar.mutateAsync.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("remarcação na agenda", () => {
  it("mantém a posição na virada do dia local até a consulta confirmar o instante equivalente", () => {
    const { rerender } = render(grade());
    mover("A");
    expect(remarcar.mutateAsync).toHaveBeenCalledWith({ id: original.id, starts_at: A });
    rerender(grade(original, "America/Manaus"));
    expect(screen.getByTestId("inicio").textContent).toBe(A);
    const confirmado = {
      ...original,
      comeca: "2026-09-15T23:30:00-04:00",
      termina: "2026-09-16T00:00:00-04:00",
    };
    rerender(grade(confirmado, "America/Manaus"));
    expect(screen.getByTestId("inicio").textContent).toBe(confirmado.comeca);
    rerender(grade());
    expect(screen.getByTestId("inicio").textContent).toBe(original.comeca);
    expect(remarcar.mutateAsync).toHaveBeenCalledTimes(1);
  });

  it("a recusa tardia de um gesto não desfaz a remarcação seguinte", async () => {
    let recusar!: (erro: Error) => void;
    remarcar.mutateAsync.mockReturnValueOnce(new Promise((_, reject) => { recusar = reject; }));
    render(grade());
    mover("A");
    mover("B");
    await act(async () => recusar(new Error("primeira tentativa")));
    expect(screen.getByTestId("inicio").textContent).toBe(B);
    expect(screen.queryByTestId("remarcacao-recusada")).toBeNull();
    expect(remarcar.mutateAsync).toHaveBeenCalledTimes(2);
  });

  it("a recusa da remarcação atual restaura o horário real e avisa", async () => {
    remarcar.mutateAsync.mockRejectedValueOnce(new Error("ocupado"));
    render(grade());
    mover("A");
    expect(await screen.findByTestId("remarcacao-recusada")).toBeTruthy();
    expect(screen.getByTestId("inicio").textContent).toBe(original.comeca);
    expect(remarcar.mutateAsync).toHaveBeenCalledTimes(1);
  });
});
