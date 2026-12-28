import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MaestroFloatingBubble } from "./MaestroFloatingBubble";
import { SearchTrigger } from "./SearchTrigger";

vi.mock("next/navigation", () => ({
  usePathname: () => "/app/operacoes",
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({
    user: { is_platform_admin: false },
    activeOrg: { orgId: "org-1", name: "Org", role: "admin" },
  }),
}));
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: async () => ({ data: { missions: [] } }),
  },
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/hooks/useVoiceCapture", () => ({
  useVoiceCapture: () => ({
    startRecording: async () => true,
    isRecording: false,
    isTranscribing: false,
  }),
}));

afterEach(cleanup);

function montar() {
  render(
    <>
      <input aria-label="Razão social" />
      <SearchTrigger />
      <MaestroFloatingBubble />
    </>,
  );
  return screen.getByRole("textbox", { name: "Razão social" });
}

describe("Foco dos atalhos globais", () => {
  it("Ctrl+K e Escape devolvem o foco e mantêm a seleção do campo de origem", async () => {
    const user = userEvent.setup();
    const campo = montar() as HTMLInputElement;
    await user.type(campo, "Oficina");
    campo.setSelectionRange(2, 5);
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByRole("combobox")).toBe(document.activeElement);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(campo));
    expect([campo.selectionStart, campo.selectionEnd]).toEqual([2, 5]);
  });

  it("a busca aberta pela lupa devolve o foco ao botão ao fechar", async () => {
    const user = userEvent.setup();
    montar();
    const lupa = screen.getByRole("button", { name: /Buscar/ });
    await user.click(lupa);
    await user.click(await screen.findByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(document.activeElement).toBe(lupa));
  });

  it("o primeiro Escape fecha a busca sobre o Maestro e o segundo minimiza o balão", async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByTestId("maestro-floating-open"));
    const pedido = await screen.findByRole("textbox", { name: "Falar com o Maestro" });
    expect(document.activeElement).toBe(pedido);
    await user.type(pedido, "rascunho");
    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByRole("combobox")).toBe(document.activeElement);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(pedido));
    await user.keyboard("{Escape}");
    expect(await screen.findByTestId("maestro-floating-open")).toBe(document.activeElement);
    await user.keyboard("{Enter}");
    expect(screen.getByDisplayValue("rascunho")).toBe(document.activeElement);
  });

  it("Alt+M volta ao campo externo e respeita Escape já consumido ou em composição", async () => {
    const user = userEvent.setup();
    const campo = montar();
    await user.click(campo);
    await user.keyboard("{Alt>}m{/Alt}");
    const pedido = await screen.findByRole("textbox", { name: "Falar com o Maestro" });
    fireEvent.keyDown(pedido, { key: "Escape", isComposing: true });
    pedido.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
    fireEvent.keyDown(pedido, { key: "Escape" });
    expect(screen.getByTestId("maestro-floating-panel")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Minimizar assistente" }));
    expect(document.activeElement).toBe(campo);
  });

  it("o atalho de voz volta ao microfone e não abre o teclado de texto", async () => {
    const user = userEvent.setup();
    montar();
    await user.click(await screen.findByTestId("maestro-floating-mic"));
    const minimizar = await screen.findByRole("button", { name: "Minimizar assistente" });
    expect(document.activeElement).toBe(minimizar);
    await user.click(minimizar);
    expect(await screen.findByTestId("maestro-floating-mic")).toBe(document.activeElement);
  });
});
