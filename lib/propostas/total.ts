// lib/propostas/total.ts
import type { ProposalItemInput } from "./tipos";

/** A quantidade segue a representação decimal enviada ao banco, inclusive com expoente. */
function valorBruto(quantidade: number, centavos: number): number {
  if (!Number.isFinite(quantidade) || quantidade <= 0 || !Number.isSafeInteger(centavos) || centavos <= 0) {
    return 0;
  }
  if (Number.isInteger(quantidade)) return quantidade * centavos;
  const [mantissa, expoente = "0"] = String(quantidade).split("e");
  const [inteira, fracao = ""] = (mantissa ?? "0").split(".");
  const escala = fracao.length - Number(expoente);
  const produto = BigInt((inteira ?? "0") + fracao) * BigInt(centavos);
  if (escala <= 0) return Number(produto * 10n ** BigInt(-escala));
  const divisor = 10n ** BigInt(escala);
  // Para grandezas positivas, metade de um centavo arredonda para cima como round(numeric).
  return Number((produto + divisor / 2n) / divisor);
}

export function subtotalDoItem(
  item: Pick<ProposalItemInput, "preco_unitario_cents" | "quantidade" | "desconto_cents">,
): number | null {
  if (item.preco_unitario_cents === null) return null;
  return Math.max(0, valorBruto(item.quantidade, item.preco_unitario_cents) - item.desconto_cents);
}

/**
 * Total em centavos. Item sem preço (§5.2, "a definir") não entra na soma —
 * nem ele, nem o desconto dele. Cada item com preço trava em ZERO se o
 * desconto exceder o subtotal — nunca deixa um item negativo puxar o total
 * pra baixo do que os outros itens somam sozinhos.
 */
export function calcularTotal(itens: readonly ProposalItemInput[]): number {
  return itens.reduce((total, item) => total + (subtotalDoItem(item) ?? 0), 0);
}
