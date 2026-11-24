import { describe, expect, it, vi } from "vitest";

import { chamarComRetryUnicoEm401 } from "./renovacao-da-assinatura";

describe("chamarComRetryUnicoEm401 — sinalização de aborto (P1 #12)", () => {
  it("não executa 2ª tentativa quando renovarApos401 retorna false", async () => {
    const tentar = vi
      .fn()
      .mockResolvedValueOnce({ status: 401, corpo: "token-expirado" })
      .mockResolvedValueOnce({ status: 200, corpo: "nao-deveria-executar" });
    const renovarApos401 = vi.fn(async () => false);

    const res = await chamarComRetryUnicoEm401({ tentar, renovarApos401 });

    expect(res).toEqual({ status: 401, corpo: "token-expirado", tentativas: 1 });
    expect(tentar).toHaveBeenCalledTimes(1);
    expect(renovarApos401).toHaveBeenCalledTimes(1);
  });

  it("executa a 2ª tentativa quando renovarApos401 retorna true ou undefined", async () => {
    const tentarTrue = vi
      .fn()
      .mockResolvedValueOnce({ status: 401, corpo: "expirado" })
      .mockResolvedValueOnce({ status: 200, corpo: "ok" });
    expect(
      await chamarComRetryUnicoEm401({ tentar: tentarTrue, renovarApos401: async () => true }),
    ).toEqual({ status: 200, corpo: "ok", tentativas: 2 });

    const tentarVoid = vi
      .fn()
      .mockResolvedValueOnce({ status: 401, corpo: "expirado" })
      .mockResolvedValueOnce({ status: 200, corpo: "ok" });
    expect(
      await chamarComRetryUnicoEm401({ tentar: tentarVoid, renovarApos401: async () => undefined }),
    ).toEqual({ status: 200, corpo: "ok", tentativas: 2 });
  });
});
