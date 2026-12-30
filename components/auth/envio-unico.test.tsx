import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TETO_DA_ESPERA_MS, useEnvioComTeto } from "./teto-da-espera";

afterEach(() => { vi.useRealTimers(); });

describe("formulários de autenticação", () => {
  it("mantém uma única chamada mesmo se os envios chegam antes da nova renderização", async () => {
    const { result } = renderHook(() => useEnvioComTeto());
    const acao = vi.fn(async () => "resposta");
    const retorno = vi.fn();
    const enviar = result.current.enviar;
    await act(async () => {
      await Promise.all([enviar(acao, retorno), enviar(acao, retorno)]);
    });
    expect(acao).toHaveBeenCalledTimes(1);
    expect(retorno).toHaveBeenCalledExactlyOnceWith("resposta");
    expect(result.current.pendente).toBe(false);

    await act(() => enviar(acao, retorno));
    expect(acao).toHaveBeenCalledTimes(2);
  });

  it("libera nova tentativa após uma falha e limpa o aviso ao tentar outra vez", async () => {
    const { result } = renderHook(() => useEnvioComTeto());
    const falha = vi.fn();
    const resposta = vi.fn();
    await act(() => result.current.enviar(() => Promise.reject(new Error("indisponível")), resposta, falha));
    expect(falha).toHaveBeenCalledOnce();
    expect(result.current.semResposta).toBe(true);
    expect(result.current.pendente).toBe(false);
    await act(() => result.current.enviar(async () => "segunda", resposta));
    expect(resposta).toHaveBeenCalledExactlyOnceWith("segunda");
    expect(result.current.semResposta).toBe(false);
  });

  it("ignora a resposta tardia e preserva a tentativa iniciada após o teto", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useEnvioComTeto());
    const recebeu = vi.fn();
    let concluir!: (valor: string) => void;
    const primeira = new Promise<string>((resolve) => { concluir = resolve; });
    act(() => { void result.current.enviar(() => primeira, recebeu); });
    await act(async () => { await vi.advanceTimersByTimeAsync(TETO_DA_ESPERA_MS + 1); });
    expect(result.current.pendente).toBe(false);
    expect(result.current.semResposta).toBe(true);

    let confirmar!: (valor: string) => void;
    const segunda = new Promise<string>((resolve) => { confirmar = resolve; });
    act(() => { void result.current.enviar(() => segunda, recebeu); });
    await act(async () => { concluir("velha"); });
    expect(recebeu).not.toHaveBeenCalled();
    expect(result.current.pendente).toBe(true);
    await act(async () => { confirmar("nova"); });
    expect(recebeu).toHaveBeenCalledExactlyOnceWith("nova");
  });

  it("não admite um segundo envio durante o redirecionamento do servidor", async () => {
    const { result } = renderHook(() => useEnvioComTeto());
    const resposta = vi.fn();
    const redirecionar = vi.fn(async () => { throw Object.assign(new Error("redirect"), { digest: "NEXT_REDIRECT;replace;/app;303;" }); });
    await act(() => result.current.enviar(redirecionar, resposta));
    expect(result.current.pendente).toBe(true);
    await act(() => result.current.enviar(redirecionar, resposta));
    expect(redirecionar).toHaveBeenCalledOnce();
    expect(resposta).not.toHaveBeenCalled();
    expect(result.current.semResposta).toBe(false);
  });
});
