import { beforeEach } from "vitest";

// Uma identidade sintética por caso. Remontar a tela no mesmo caso mantém a
// identidade e a reserva, da mesma forma que uma recarga na aba de trabalho.
let sequencia = 0;
export const contexto = { empresa: 0 };
beforeEach(() => { contexto.empresa = ++sequencia; });

export function useAuth() {
  const orgId = "11111111-1111-4111-8111-" + String(contexto.empresa).padStart(12, "0");
  return {
    user: { id: "22222222-2222-4222-8222-222222222222" },
    activeOrg: contexto.empresa ? { orgId } : null,
  };
}

export function useMoedaDaOrgAtiva() {
  return null;
}
