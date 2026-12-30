import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AVISO,
  OrganizationTransitionProvider,
  useOrganizacaoEmTransicao,
  useOrganizationTransition,
} from "@/components/shell/OrganizationTransitionProvider";
import { useSinalDePresenca } from "@/hooks/atendimento/useSinalDePresenca";
import { INTERVALO_DO_SINAL_SEGUNDOS } from "@/lib/atendimento/presenca";
import { definirOrgDaAba } from "@/lib/auth/org-da-aba";

vi.mock("@/lib/supabase/browser", () => ({ resetRealtimeAuthentication: vi.fn() }));

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const intervalo = INTERVALO_DO_SINAL_SEGUNDOS * 1000;
const enviar = vi.fn<typeof fetch>();

function selecionar(orgId: string) {
  definirOrgDaAba({ orgId, nome: null, idioma: null });
}

function Controles() {
  const { begin, cancel } = useOrganizationTransition();
  return (
    <>
      <button type="button" onClick={() => begin("Trocando empresa")}>Trocar</button>
      <button type="button" onClick={cancel}>Cancelar</button>
    </>
  );
}

function Emissor({ ativo }: { ativo: boolean }) {
  const trocando = useOrganizacaoEmTransicao();
  useSinalDePresenca(ativo);
  return <span data-testid="situacao">{trocando ? "pausado" : "estável"}</span>;
}

function Tela({ ativo = true }: { ativo?: boolean }) {
  return (
    <OrganizationTransitionProvider>
      <Controles />
      <OrganizationTransitionProvider>
        <Emissor ativo={ativo} />
      </OrganizationTransitionProvider>
    </OrganizationTransitionProvider>
  );
}

function avancar(ms: number) {
  act(() => { vi.advanceTimersByTime(ms); });
}

function voltarAposSuspensao() {
  // O relógio anda, sem executar os intervalos da aba suspensa.
  vi.setSystemTime(Date.now() + intervalo);
  fireEvent(document, new Event("visibilitychange"));
}

function conferir(...empresas: string[]) {
  expect(enviar).toHaveBeenCalledTimes(empresas.length);
  enviar.mock.calls.forEach(([url, opcoes], indice) => {
    expect(url).toBe("/api/v1/attendants/presence");
    expect(opcoes).toMatchObject({ method: "POST", credentials: "include", body: "{}" });
    const headers = new Headers(opcoes?.headers);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("X-Org-Da-Aba")).toBe(empresas[indice]);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-30T12:00:00.000Z"));
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  localStorage.removeItem(AVISO);
  sessionStorage.removeItem(AVISO);
  enviar.mockReset().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", enviar);
  selecionar(A);
});

afterEach(() => {
  cleanup();
  definirOrgDaAba(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("presença durante a troca de empresa", () => {
  it("fixa a empresa da montagem no POST inicial, no intervalo e na volta da aba", () => {
    const tela = render(<Tela />);
    conferir(A);
    tela.rerender(<Tela />);
    avancar(intervalo - 1);
    conferir(A);
    avancar(1);
    conferir(A, A);
    voltarAposSuspensao();
    conferir(A, A, A);
    selecionar(B);
    tela.rerender(<Tela />);
    avancar(intervalo);
    voltarAposSuspensao();
    conferir(A, A, A);
    tela.unmount();
    avancar(intervalo);
    voltarAposSuspensao();
    conferir(A, A, A);
    render(<Tela />);
    conferir(A, A, A, B);
  });

  it("não envia sem organização nem adota uma empresa que surgiu depois da montagem", () => {
    definirOrgDaAba(null);
    render(<Tela />);
    selecionar(B);
    avancar(intervalo * 2);
    voltarAposSuspensao();
    conferir();
  });

  it("respeita o minuto original após uma troca cancelada em dois segundos", () => {
    render(<Tela />);
    conferir(A);
    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    avancar(2000);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    conferir(A);
    avancar(intervalo - 2001);
    conferir(A);
    avancar(1);
    conferir(A, A);
    avancar(intervalo);
    conferir(A, A, A);
  });

  it("pausa pelos provedores aninhados e retoma uma única vez ao cancelar", () => {
    render(<Tela />);
    conferir(A);
    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    expect(screen.getByTestId("situacao").textContent).toBe("pausado");
    expect(screen.getByTestId("organization-transition").textContent).toBe("Trocando empresa");
    avancar(intervalo * 2);
    voltarAposSuspensao();
    conferir(A);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByTestId("situacao").textContent).toBe("estável");
    expect(screen.queryByTestId("organization-transition")).toBeNull();
    conferir(A, A);
    avancar(intervalo);
    conferir(A, A, A);
  });

  it("mantém viewer silencioso inclusive ao cancelar e remove o emissor ao perder acesso", () => {
    const tela = render(<Tela ativo={false} />);
    avancar(intervalo);
    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    voltarAposSuspensao();
    conferir();
    tela.rerender(<Tela />);
    conferir(A);
    tela.rerender(<Tela ativo={false} />);
    avancar(intervalo * 2);
    voltarAposSuspensao();
    conferir(A);
  });

  it("não inicia um emissor ativado enquanto a transição está pendente", () => {
    const tela = render(<Tela ativo={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Trocar" }));
    tela.rerender(<Tela />);
    avancar(intervalo);
    voltarAposSuspensao();
    conferir();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    conferir(A);
  });
});
