import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const acesso = vi.hoisted(() => ({ caminho: "/app", suporte: false }));
vi.mock("next/navigation", () => ({ usePathname: () => acesso.caminho }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useUser: () => ({
    organizations: [
      { organization_id: "a", organization_name: "Oficina" },
      { organization_id: "b", organization_name: "Loja" },
    ],
    is_platform_admin: false,
    support: acesso.suporte,
  }),
  useActiveOrg: () => ({ orgId: "a", name: "Oficina" }),
}));
vi.mock("./OrganizationTransitionProvider", () => ({
  useOrganizationTransition: () => ({ begin: vi.fn(), cancel: vi.fn() }),
}));
vi.mock("@/app/actions/shell/setActiveOrg", () => ({ setActiveOrg: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));

import { TenantSwitcher } from "./TenantSwitcher";

afterEach(() => {
  cleanup();
  acesso.caminho = "/app";
  acesso.suporte = false;
});

describe("seletor durante a abertura de uma aba", () => {
  it("o HTML inicial não oferece o botão sem o menu interativo", () => {
    acesso.caminho = "/app/agenda";
    const html = document.createElement("div");
    html.innerHTML = renderToString(<TenantSwitcher />);
    const botao = html.querySelector("button");
    expect(botao?.disabled).toBe(true);
    expect(botao?.getAttribute("aria-busy")).toBe("true");
  });

  it.each(["/app", "/app/"])("aguarda o redirecionamento de %s para liberar a escolha", (caminho) => {
    acesso.caminho = caminho;
    const { rerender } = render(<TenantSwitcher />);
    const botao = screen.getByTestId("tenant-switcher") as HTMLButtonElement;
    expect(botao.disabled).toBe(true);
    acesso.caminho = "/app/settings/profile";
    rerender(<TenantSwitcher />);
    expect(botao.disabled).toBe(false);
    expect(botao.getAttribute("aria-busy")).toBeNull();
    acesso.suporte = true;
    rerender(<TenantSwitcher />);
    expect(botao.disabled).toBe(true);
  });

  it("abre pelo teclado sem travar a rolagem que mantém o seletor visível", async () => {
    acesso.caminho = "/app/marketing/postagens";
    render(<TenantSwitcher />);
    const gatilho = screen.getByTestId("tenant-switcher");
    gatilho.focus();
    fireEvent.keyDown(gatilho, { key: "ArrowDown" });
    const menu = await screen.findByRole("menu");
    expect(screen.getByTestId("tenant-switcher-item-b").textContent).toContain("Loja");
    expect(gatilho.getAttribute("aria-expanded")).toBe("true");
    expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
    expect(document.body.style.pointerEvents).not.toBe("none");

    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(gatilho.getAttribute("aria-expanded")).toBe("false"));
    await waitFor(() => expect(document.activeElement).toBe(gatilho));
  });
});
