import { describe, expect, it } from "vitest";
import { calcularTotal } from "./total";
import type { ProposalItemInput } from "./tipos";

function item(over: Partial<ProposalItemInput> = {}): ProposalItemInput {
  return {
    product_id: null, descricao: "item", quantidade: 1,
    preco_unitario_cents: 1000, desconto_cents: 0, position: 1000, ...over,
  };
}

describe("calcularTotal", () => {
  it("soma quantidade x preco menos desconto, por item", () => {
    const total = calcularTotal([
      item({ quantidade: 2, preco_unitario_cents: 1000, desconto_cents: 0 }), // 2000
      item({ quantidade: 1, preco_unitario_cents: 5000, desconto_cents: 500 }), // 4500
    ]);
    expect(total).toBe(6500);
  });

  it.each([
    [1.005, 100, 101],
    [0.29, 50, 15],
    [0.2899999999999999, 50, 14],
    [2.5e-7, 2_000_000, 1],
    [1.999, 1000, 1999],
  ])("arredonda %s × %s com a mesma precisão decimal da proposta no banco", (quantidade, preco, esperado) => {
    expect(calcularTotal([item({ quantidade, preco_unitario_cents: preco })])).toBe(esperado);
  });

  it("lista vazia soma zero", () => {
    expect(calcularTotal([])).toBe(0);
  });

  it("quantidade fracionária arredonda o item para baixo (centavos são inteiros)", () => {
    const total = calcularTotal([item({ quantidade: 1.5, preco_unitario_cents: 1000, desconto_cents: 0 })]);
    expect(total).toBe(1500);
    expect(Number.isInteger(total)).toBe(true);
  });

  it("nunca devolve negativo — desconto maior que o item trava em zero NO ITEM", () => {
    const total = calcularTotal([item({ quantidade: 1, preco_unitario_cents: 1000, desconto_cents: 5000 })]);
    expect(total).toBe(0);
  });

  it("item sem preço (null) NÃO entra na soma, mesmo com desconto (§5.2)", () => {
    expect(
      calcularTotal([
        item({ preco_unitario_cents: 1000 }),
        item({ preco_unitario_cents: null, desconto_cents: 500 }),
      ]),
    ).toBe(1000);
  });

  it("todos os itens sem preço: total zero, sem lançar", () => {
    expect(calcularTotal([item({ preco_unitario_cents: null })])).toBe(0);
  });
});
