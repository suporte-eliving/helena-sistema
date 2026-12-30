import { safeNext } from "@/lib/auth/safe-next";

/** Mantém a tela de origem durante o desafio e após uma sessão expirada. */
export function destinoDoMfa(next?: string) {
  const interno = typeof next === "string" ? safeNext(next, "") : "";
  // O próprio desafio como destino criaria um ciclo quando já não há fator.
  const caminho = new URL(interno || "/", "https://app.invalid").pathname;
  const destino = /^\/login\/mfa\/*$/.test(caminho) ? "" : interno;
  const retomarLogin = destino ? "/login?" + new URLSearchParams({ next: destino }) : "/login";
  return { destino, retomarLogin };
}
