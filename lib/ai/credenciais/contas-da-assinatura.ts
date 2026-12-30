import type { TokensDoCodex } from "@/lib/ai/pontos/pkce-da-assinatura";

/** Apenas o cofre cifrado contém este conjunto. A UI recebe somente identidade. */
export function chaveDaConta(conta: TokensDoCodex): string {
  return JSON.stringify([conta.subject, conta.client_id]);
}

export function contaSemReservas(tokens: TokensDoCodex): TokensDoCodex {
  const { contasSalvas: _reservas, ...conta } = tokens;
  return conta;
}

export function adicionarContaDaAssinatura(
  atual: TokensDoCodex | null,
  nova: TokensDoCodex,
): TokensDoCodex {
  const contas = atual ? [contaSemReservas(atual), ...(atual.contasSalvas ?? [])] : [];
  const vistas = new Set<string>();
  const reservas = contas.filter((conta) => {
    if (!conta.subject || chaveDaConta(conta) === chaveDaConta(nova) || vistas.has(chaveDaConta(conta))) return false;
    vistas.add(chaveDaConta(conta));
    return true;
  }).map(contaSemReservas);
  return { ...contaSemReservas(nova), contasSalvas: reservas };
}

export function selecionarContaDaAssinatura(atual: TokensDoCodex, subject: string): TokensDoCodex | null {
  if (chaveDaConta(atual) === subject) return atual;
  const conta = atual.contasSalvas?.find((item) => chaveDaConta(item) === subject);
  return conta ? adicionarContaDaAssinatura(atual, conta) : null;
}

export function resumoDasContas(atual: TokensDoCodex | null, semNome = "Conta ChatGPT", legado = "anterior") {
  if (!atual) return [];
  return [atual, ...(atual.contasSalvas ?? [])].map((conta, index) => ({
    subject: chaveDaConta(conta),
    nome: `${conta.email ?? semNome} (${conta.client_id?.slice(-6) ?? legado})`,
    principal: index === 0,
  }));
}
