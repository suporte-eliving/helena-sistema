import { describe, expect, it } from "vitest";
import { lerConjunto } from "./paginas";

describe("Consultas que precisam de todas as páginas", () => {
  it("lê até o fim mesmo se o servidor impõe limites inferiores ao lote", async () => {
    const linhas = Array.from({ length: 501 }, (_, i) => ({ id: String(i) }));
    const resultado = await lerConjunto(async (inicio, fim) => ({
      data: linhas.slice(inicio, Math.min(fim + 1, inicio + 100)),
      count: 501,
      error: null,
    }));
    expect(resultado.data).toEqual(linhas);
    expect(resultado.error).toBeNull();
  });
  it("descarta a consulta parcial se um lote falha", async () => {
    const resultado = await lerConjunto(async (inicio) =>
      inicio === 0
        ? { data: [{ id: "a" }], count: 2, error: null }
        : { data: null, count: null, error: { code: "ERRO", message: "falha" } },
    );
    expect(resultado.data).toEqual([]);
    expect(resultado.error?.code).toBe("ERRO");
  });
  it("falha explicitamente se o total mudar ou houver repetição", async () => {
    for (const total of [2, 3]) {
      const resultado = await lerConjunto(async (inicio) => ({
        data: [{ id: "a" }],
        count: inicio === 0 ? 2 : total,
        error: null,
      }));
      expect(resultado.data).toEqual([]);
      expect(resultado.error).toBeTruthy();
    }
  });
  it("não apresenta um conjunto excessivo como se fosse completo", async () => {
    const res = await lerConjunto(async () => ({ data: [{ id: "a" }], count: 10001, error: null }));
    expect(res.error?.code).toBe("LIMITE");
  });
});
