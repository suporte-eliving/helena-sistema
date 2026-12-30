// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AvisoDeAtualizacao } from "@/app/app/pipelines/[id]/AvisoDeAtualizacao";
import { useRefetchDeSeguranca } from "@/hooks/realtime/useRefetchDeSeguranca";

const { get, empresa } = vi.hoisted(() => ({ get: vi.fn(), empresa: { atual: "teste-a" } }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get } }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/auth/org-da-aba", () => ({
  orgDaAba: () => ({ orgId: empresa.atual }),
  HEADER_ORG_DA_ABA: "X-Org-Da-Aba",
}));

const hora = "2026-12-28T09:00:00.000000+00:00";
const cartoes = Array.from({ length: 20 }, (_, i) => ({
  id: "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"),
  updated_at: hora,
}));
const tela = {
  canal: "subscribed", empresa: "teste-a", funil: "quadro-a", visiveis: cartoes,
  pedido: null, atualizadoEm: 1, lendo: false, divergencia: null, atualizar: vi.fn(),
};
const relogio = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const aviso = () => screen.queryByTestId("aviso-atualizacao-funil");
const motivo = () => aviso()?.getAttribute("data-motivo");

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  empresa.atual = tela.empresa;
  get.mockReset();
  tela.atualizar.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("aviso no quadro ativo", () => {
  it("uma assinatura saudável em repouso não gera alerta nem consulta periódica", async () => {
    get.mockResolvedValue({ data: { mudou: false } });
    const pagina = render(<AvisoDeAtualizacao {...tela} />);
    await relogio(8000);
    pagina.rerender(<AvisoDeAtualizacao {...tela} visiveis={[...cartoes]} />);
    expect(get).not.toHaveBeenCalled();
    await relogio(1000);
    expect(get).toHaveBeenCalledTimes(1);
    const [rota, opcoes] = get.mock.calls[0]!;
    expect(rota).toBe("/api/v1/pipelines/quadro-a/board");
    expect(opcoes.headers["X-Org-Da-Aba"]).toBe(tela.empresa);
    const cab = opcoes.headers["X-Revisao-Quadro"];
    expect(cab.length).toBeLessThanOrEqual(1536);
    expect(JSON.parse(cab).itens).toEqual(cartoes.slice(0, 16).map(x => [x.id, hora]));
    await relogio(90000);
    expect(get).toHaveBeenCalledTimes(1);
    expect(aviso()).toBeNull();
  });

  it("o canal segue assinado, o novo título não chega e o usuário vê a perda antes dos 45 s", async () => {
    const qc = new QueryClient();
    const chave = ["board", tela.funil];
    const ultimaEntrega = { current: null };
    let servidor = 1;
    qc.setQueryData(chave, 1);
    const reler = vi.spyOn(qc, "refetchQueries").mockImplementation(async () => {
      qc.setQueryData(chave, servidor);
    });
    get.mockImplementation(async () => ({ data: { mudou: servidor !== qc.getQueryData(chave) } }));
    function Quadro() {
      const seguranca = useRefetchDeSeguranca<number>({
        queryKey: chave, ultimaEntrega, assinatura: (v) => String(v),
      });
      return (
        <AvisoDeAtualizacao
          {...tela}
          atualizadoEm={qc.getQueryData<number>(chave)!}
          divergencia={seguranca.ultimaDivergencia}
        />
      );
    }
    const pagina = render(<QueryClientProvider client={qc}><Quadro /></QueryClientProvider>);
    await relogio(4000);
    servidor = 2;
    await relogio(12000);
    expect(ultimaEntrega.current).toBeNull();
    expect(motivo()).toBe("mudanca");
    expect(screen.getByRole("status").textContent).toMatch(/quadro está desatualizado/);
    expect(qc.getQueryData(chave)).toBe(1);
    await relogio(28999);
    expect(reler).not.toHaveBeenCalled();
    await relogio(1);
    expect(reler).toHaveBeenCalledExactlyOnceWith({ queryKey: chave, exact: true });
    expect(qc.getQueryData(chave)).toBe(2);
    expect(motivo()).toBe("recuperado");
    await relogio(6000);
    expect(aviso()).toBeNull();
    pagina.unmount();
    qc.clear();
  });

  it("distingue uma conferência sem resposta da mudança confirmada", async () => {
    get.mockRejectedValue(new Error("indisponível"));
    const pagina = render(<AvisoDeAtualizacao {...tela} />);
    await relogio(9000);
    expect(motivo()).toBe("indisponivel");
    fireEvent.click(screen.getByRole("button", { name: "Atualizar agora" }));
    expect(tela.atualizar).toHaveBeenCalledTimes(1);
    pagina.rerender(<AvisoDeAtualizacao {...tela} atualizadoEm={2} />);
    expect(aviso()).toBeNull();
  });

  it("limita a verificação pendente e trata o prazo como ausência de confirmação", async () => {
    get.mockReturnValue(new Promise(() => {}));
    render(<AvisoDeAtualizacao {...tela} />);
    await relogio(12499);
    expect(aviso()).toBeNull();
    await relogio(1);
    expect(get.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(motivo()).toBe("indisponivel");
  });

  it("não trata resposta inválida como estado atualizado", async () => {
    get.mockResolvedValue({ data: {} });
    render(<AvisoDeAtualizacao {...tela} />);
    await relogio(9000);
    expect(motivo()).toBe("indisponivel");
  });

  it("um erro de assinatura avisa imediatamente e a retomada confere uma única vez", async () => {
    get.mockResolvedValue({ data: { mudou: false } });
    const pagina = render(<AvisoDeAtualizacao {...tela} />);
    await relogio(9000);
    pagina.rerender(<AvisoDeAtualizacao {...tela} canal="channel_error" />);
    expect(motivo()).toBe("indisponivel");
    await relogio(20000);
    expect(get).toHaveBeenCalledTimes(1);
    pagina.rerender(<AvisoDeAtualizacao {...tela} />);
    await relogio(20000);
    expect(get).toHaveBeenCalledTimes(2);
    expect(aviso()).toBeNull();
  });

  it.each(["empresa", "funil", "edicao", "oculta", "desmontagem"])(
    "descarta resposta antiga após %s",
    async (mudanca) => {
      let responder!: () => void;
      get.mockReturnValue(new Promise(resolve => { responder = () => resolve({ data: { mudou: true } }); }));
      const pagina = render(<AvisoDeAtualizacao {...tela} />);
      await relogio(9000);
      const sinal: AbortSignal = get.mock.calls[0]![1].signal;
      expect(sinal.aborted).toBe(false);
      if (mudanca === "empresa") {
        empresa.atual = "teste-b";
        pagina.rerender(<AvisoDeAtualizacao {...tela} empresa={empresa.atual} />);
      } else if (mudanca === "funil") {
        pagina.rerender(<AvisoDeAtualizacao {...tela} funil="quadro-b" />);
      } else if (mudanca === "edicao") {
        pagina.rerender(<AvisoDeAtualizacao {...tela} atualizadoEm={2} />);
      } else if (mudanca === "oculta") {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      } else {
        pagina.unmount();
      }
      expect(sinal.aborted).toBe(true);
      await act(async () => { responder(); });
      expect(aviso()).toBeNull();
    },
  );

  it("não consulta a aba oculta ou o quadro vazio", async () => {
    const pagina = render(<AvisoDeAtualizacao {...tela} visiveis={[]} />);
    await relogio(9000);
    pagina.unmount();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    render(<AvisoDeAtualizacao {...tela} />);
    await relogio(9000);
    expect(get).not.toHaveBeenCalled();
  });
});
