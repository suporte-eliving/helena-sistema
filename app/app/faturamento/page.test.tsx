import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import Page from "./page";

const h = vi.hoisted(() => ({ usuario: vi.fn(), organizacao: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ requireAuth: h.usuario, resolveActiveOrg: h.organizacao }));
vi.mock("@/lib/i18n/dicionario", () => ({ traduzir: (s: string) => s }));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({ moedaDaOrganizacao: async () => "BRL" }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: async () => true }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("./_client", () => ({
  Faturamento: (props: { acessoGateways: string | null; orgIdGateways: string }) => (
    <output data-testid="acesso">{props.orgIdGateways} · {props.acessoGateways ?? "sem acesso"}</output>
  ),
}));

it.each([
  ["viewer", null, false, "sem acesso"],
  ["agent", null, false, "sem acesso"],
  ["manager", null, false, "gestao"],
  ["admin", null, false, "gestao"],
  ["agent", "support_readonly", false, "leitura"],
  ["viewer", "full", true, "sem acesso"],
  ["agent", "full", false, "gestao"],
] as const)("Gateways com papel %s, plataforma %s e suporte %s", async (role, escopo, suporte, esperado) => {
  h.usuario.mockResolvedValue({
    idioma: "pt-BR", is_platform_admin: !!escopo, platform_admin_scope: escopo,
    support: suporte ? { access_mode: "read_only" } : null,
  });
  h.organizacao.mockResolvedValue({ role, orgId: "empresa-local" });
  render(await Page());
  expect(screen.getByTestId("acesso").textContent).toBe("empresa-local · " + esperado);
});
