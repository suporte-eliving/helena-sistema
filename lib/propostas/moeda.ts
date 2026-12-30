import { subtotalDoItem } from "./total";

// lib/propostas/moeda.ts
export function formatarMoeda(cents: number, iso: string): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: iso });
}

/** Mesma regra do editor e do banco, inclusive para quantidades fracionadas. */
export function formatarSubtotalDoItem(
  item: { quantidade: number; precoUnitarioCents: number | null; descontoCents: number },
  iso: string,
): string {
  const centavos = subtotalDoItem({
    quantidade: item.quantidade,
    preco_unitario_cents: item.precoUnitarioCents,
    desconto_cents: item.descontoCents,
  });
  return centavos === null ? "[a definir]" : formatarMoeda(centavos, iso);
}
