import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), erro: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("sonner", () => ({ toast: { error: api.erro, success: vi.fn() } }));

import { ApiError } from "@/lib/api/types";
import { definirOrgDaAba, orgDaAba } from "@/lib/auth/org-da-aba";
import { CanalVozClient } from "@/components/connections/CanalVozClient";

vi.mock("@/hooks/auth/AuthProvider", () => ({ useActiveOrg: () => orgDaAba() }));

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
function empresa(orgId: string | null) {
  definirOrgDaAba(orgId ? { orgId, nome: "Nome da empresa", idioma: "pt-BR" } : null);
}

class Eventos {
  static abertos: Eventos[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((evento: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly url: string) {
    Eventos.abertos.push(this);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  empresa(A);
  Eventos.abertos = [];
  vi.stubGlobal("EventSource", Eventos);
  api.get.mockImplementation(async (url: string) => ({
    data: url.endsWith("opt-in") ? { ligada: true } : { paired: false },
  }));
  api.post.mockResolvedValue({ data: {} });
});
afterEach(() => {
  empresa(null);
  vi.unstubAllGlobals();
});

describe("primeiro pareamento da voz", () => {
  it("abre os eventos primeiro e só então pede o pareamento — um POST, sem 'preparar'", async () => {
    render(<CanalVozClient wacallsConfigured />);
    fireEvent.click(await screen.findByRole("button", { name: "Parear chamada de voz" }));
    // A stream nasce ANTES de qualquer POST: o QR sai no instante em que a
    // sessão é criada, e quem não está ouvindo o perde.
    await waitFor(() => expect(Eventos.abertos).toHaveLength(1));
    expect(Eventos.abertos[0]!.url).toBe("/api/v1/voice/events?org_da_aba=" + A);
    expect(api.post).not.toHaveBeenCalled();
    await act(async () => Eventos.abertos[0]!.onopen?.());
    expect(api.post).toHaveBeenCalledExactlyOnceWith("/api/v1/voice/sessions/pair", {});
    await act(async () =>
      Eventos.abertos[0]!.onmessage?.({
        data: JSON.stringify({ type: "qr", dataUrl: "data:image/png;base64,cXI=" }),
      }),
    );
    expect(screen.getByAltText("QR Code para parear chamada de voz")).toBeVisible();
    // O `onopen` pode disparar de novo numa reconexão do EventSource; o
    // pareamento não pode ser pedido duas vezes por isso.
    await act(async () => Eventos.abertos[0]!.onopen?.());
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("QR vencido some da tela, avisa, e o botão volta — em vez de deixar um código morto", async () => {
    render(<CanalVozClient wacallsConfigured />);
    fireEvent.click(await screen.findByRole("button", { name: "Parear chamada de voz" }));
    await waitFor(() => expect(Eventos.abertos).toHaveLength(1));
    await act(async () => Eventos.abertos[0]!.onopen?.());
    await act(async () =>
      Eventos.abertos[0]!.onmessage?.({
        data: JSON.stringify({ type: "qr", dataUrl: "data:image/png;base64,cXI=" }),
      }),
    );
    expect(screen.getByAltText("QR Code para parear chamada de voz")).toBeVisible();
    await act(async () => Eventos.abertos[0]!.onmessage?.({ data: JSON.stringify({ type: "expired" }) }));
    expect(screen.queryByAltText("QR Code para parear chamada de voz")).toBeNull();
    expect(api.erro).toHaveBeenCalledWith("O código de pareamento venceu. Clique em parear para gerar outro.");
    expect(Eventos.abertos[0]!.close).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Parear chamada de voz" })).toBeEnabled();
  });

  it("409 'já pareada' relê o estado da tela — a rota acabou de corrigir o banco", async () => {
    api.post.mockRejectedValueOnce(new Error("voice_already_paired"));
    render(<CanalVozClient wacallsConfigured />);
    fireEvent.click(await screen.findByRole("button", { name: "Parear chamada de voz" }));
    await waitFor(() => expect(Eventos.abertos).toHaveLength(1));
    const leiturasAntes = api.get.mock.calls.filter((c) => String(c[0]).endsWith("/status")).length;
    await act(async () => Eventos.abertos[0]!.onopen?.());
    await waitFor(() =>
      expect(api.get.mock.calls.filter((c) => String(c[0]).endsWith("/status")).length).toBe(leiturasAntes + 1),
    );
  });

  it("queda da conexão com o QR na tela tira o código morto e devolve o botão", async () => {
    render(<CanalVozClient wacallsConfigured />);
    fireEvent.click(await screen.findByRole("button", { name: "Parear chamada de voz" }));
    await waitFor(() => expect(Eventos.abertos).toHaveLength(1));
    await act(async () => Eventos.abertos[0]!.onopen?.());
    await act(async () =>
      Eventos.abertos[0]!.onmessage?.({
        data: JSON.stringify({ type: "qr", dataUrl: "data:image/png;base64,cXI=" }),
      }),
    );
    act(() => Eventos.abertos[0]!.onerror?.());
    expect(screen.queryByAltText("QR Code para parear chamada de voz")).toBeNull();
    expect(screen.getByRole("button", { name: "Parear chamada de voz" })).toBeEnabled();
  });

  it("falha da conexão avisa a pessoa e permite tentar de novo", async () => {
    render(<CanalVozClient wacallsConfigured />);
    fireEvent.click(await screen.findByRole("button", { name: "Parear chamada de voz" }));
    await waitFor(() => expect(Eventos.abertos).toHaveLength(1));
    act(() => Eventos.abertos[0]!.onerror?.());
    expect(api.erro).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Parear chamada de voz" })).toBeEnabled();
  });
});

describe("isolamento dos eventos de voz por empresa", () => {
  const qr = { data: JSON.stringify({ type: "qr", dataUrl: "data:image/png;base64,cXI=" }) };
  const abrir = () => fireEvent.click(screen.getByRole("button", { name: "Parear chamada de voz" }));

  it.each([null, "nome-invalido"])("não envia valores fora do contrato na URL (%s)", async (orgId) => {
    empresa(orgId);
    render(<CanalVozClient wacallsConfigured />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sem organização ativa.");
    expect(api.get).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    expect(Eventos.abertos).toHaveLength(0);
  });

  it("não dispara o POST se a empresa mudar entre a abertura e o primeiro evento", async () => {
    render(<CanalVozClient wacallsConfigured />);
    abrir();
    const antigo = Eventos.abertos[0]!;
    empresa(B);
    await act(async () => antigo.onopen?.());
    act(() => antigo.onmessage?.(qr));
    expect(antigo.close).toHaveBeenCalledOnce();
    expect(api.post).not.toHaveBeenCalled();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("organização diferente");
  });

  it("na troca e na saída fecha a stream, retira o QR e ignora eventos anteriores", async () => {
    const tela = render(<CanalVozClient wacallsConfigured />);
    abrir();
    const antigo = Eventos.abertos[0]!;
    await act(async () => antigo.onopen?.());
    act(() => antigo.onmessage?.(qr));
    expect(screen.getByRole("img")).toBeVisible();
    empresa(B);
    tela.rerender(<CanalVozClient wacallsConfigured />);
    expect(antigo.close).toHaveBeenCalledOnce();
    expect(screen.queryByRole("img")).toBeNull();
    abrir();
    const novo = Eventos.abertos[1]!;
    expect(novo.url).toBe("/api/v1/voice/events?org_da_aba=" + B);
    act(() => antigo.onmessage?.(qr));
    expect(screen.queryByRole("img")).toBeNull();
    empresa(null);
    tela.rerender(<CanalVozClient wacallsConfigured />);
    expect(novo.close).toHaveBeenCalledOnce();
    await act(async () => novo.onopen?.());
    act(() => novo.onmessage?.(qr));
    expect(screen.queryByRole("img")).toBeNull();
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("uma queda seguida de troca no cookie recusa novo pareamento até recarregar", async () => {
    render(<CanalVozClient wacallsConfigured />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    abrir();
    api.get.mockRejectedValueOnce(new ApiError(409, "org_divergente", undefined, "teste"));
    await act(async () => Eventos.abertos[0]!.onerror?.());
    expect(await screen.findByRole("alert")).toHaveTextContent("organização diferente");
    expect(screen.getByRole("button", { name: "Recarregar a página" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Parear chamada de voz" })).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("a recusa de outra empresa no POST cancela o QR sem repetir ou reler a nova sessão", async () => {
    render(<CanalVozClient wacallsConfigured />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    abrir();
    const es = Eventos.abertos[0]!;
    api.post.mockRejectedValueOnce(new ApiError(409, "org_divergente", undefined, "teste"));
    await act(async () => {
      es.onopen?.();
      es.onmessage?.(qr);
    });
    act(() => es.onopen?.());
    expect(await screen.findByRole("alert")).toHaveTextContent("organização diferente");
    expect(screen.queryByRole("img")).toBeNull();
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(api.post).toHaveBeenCalledOnce();
    expect(es.close).toHaveBeenCalledOnce();
  });

  it("não permite que a resposta tardia de uma tentativa encerrada retire o QR novo", async () => {
    let recusar!: (erro: Error) => void;
    api.post.mockReturnValueOnce(new Promise((_, reject) => { recusar = reject; }));
    render(<CanalVozClient wacallsConfigured />);
    abrir();
    const primeiro = Eventos.abertos[0]!;
    await act(async () => primeiro.onopen?.());
    await act(async () => primeiro.onerror?.());
    abrir();
    const segundo = Eventos.abertos[1]!;
    await act(async () => segundo.onopen?.());
    act(() => segundo.onmessage?.(qr));
    await act(async () => recusar(new Error("falha anterior")));
    expect(screen.getByRole("img")).toBeVisible();
    expect(segundo.close).not.toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledTimes(2);
  });

  it("cancela a leitura no fechamento e não consulta o opt-in depois da saída", async () => {
    let resolver!: (valor: unknown) => void;
    api.get.mockReturnValueOnce(new Promise((resolve) => { resolver = resolve; }));
    const { unmount } = render(<CanalVozClient wacallsConfigured />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    const sinal = api.get.mock.calls[0]?.[1]?.signal as AbortSignal;
    unmount();
    expect(sinal.aborted).toBe(true);
    await act(async () => resolver({ data: { paired: false } }));
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("descarta a leitura da primeira empresa após a troca sem consultar a segunda duas vezes", async () => {
    let resolver!: (valor: unknown) => void;
    api.get.mockReturnValueOnce(new Promise((resolve) => { resolver = resolve; }));
    const { rerender } = render(<CanalVozClient wacallsConfigured />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    const sinal = api.get.mock.calls[0]?.[1]?.signal as AbortSignal;
    empresa(B);
    rerender(<CanalVozClient wacallsConfigured />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(3));
    expect(sinal.aborted).toBe(true);
    await act(async () => resolver({ data: { paired: true, jid: "anterior" } }));
    expect(screen.queryByText("anterior")).toBeNull();
    expect(screen.getByRole("button", { name: "Parear chamada de voz" })).toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(3);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("um opt-in antigo não substitui o estado recarregado pelo evento de pareamento", async () => {
    let resolver!: (valor: unknown) => void;
    api.get
      .mockResolvedValueOnce({ data: { paired: false } })
      .mockReturnValueOnce(new Promise((resolve) => { resolver = resolve; }))
      .mockResolvedValueOnce({ data: { paired: true, jid: "novo aparelho" } })
      .mockResolvedValueOnce({ data: { ligada: true } });
    render(<CanalVozClient wacallsConfigured />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    const sinal = api.get.mock.calls[1]?.[1]?.signal as AbortSignal;
    fireEvent.click(screen.getByRole("button", { name: "Parear chamada de voz" }));
    await act(async () => Eventos.abertos[0]!.onmessage?.({ data: JSON.stringify({ type: "paired" }) }));
    expect(await screen.findByText("novo aparelho")).toBeTruthy();
    expect(sinal.aborted).toBe(true);
    await act(async () => resolver({ data: { ligada: false } }));
    expect(screen.getByText("novo aparelho")).toBeTruthy();
    expect(api.get).toHaveBeenCalledTimes(4);
    expect(api.post).not.toHaveBeenCalled();
  });
});
