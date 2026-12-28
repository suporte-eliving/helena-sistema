// lib/propostas/moeda.test.ts
import { describe, expect, it } from "vitest";

import { formatarMoeda, formatarSubtotalDoItem } from "./moeda";

describe("formatarMoeda", () => {
  it("formata centavos em real", () => {
    expect(formatarMoeda(150000, "BRL")).toBe(
      (150000 / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }),
    );
  });

  it("formata centavos em outra moeda (D11 — moeda da organização)", () => {
    expect(formatarMoeda(150000, "USD")).toBe(
      (150000 / 100).toLocaleString("pt-BR", { style: "currency", currency: "USD" }),
    );
  });
});

describe("formatarSubtotalDoItem", () => {
  it.each(["BRL", "USD"])("arredonda antes do desconto e não permite subtotal negativo em %s", (moeda) => {
    const item = { quantidade: 0.29, precoUnitarioCents: 50, descontoCents: 5 };
    expect(formatarSubtotalDoItem(item, moeda)).toBe(formatarMoeda(10, moeda));
    expect(formatarSubtotalDoItem({ ...item, descontoCents: 25 }, moeda)).toBe(formatarMoeda(0, moeda));
  });

  it("não transforma um preço por definir em item gratuito", () => {
    expect(formatarSubtotalDoItem({ quantidade: 2, precoUnitarioCents: null, descontoCents: 0 }, "BRL")).toBe("[a definir]");
  });
});
