import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SystemVersion } from "@/hooks/system/useSystemVersion";

const state = vi.hoisted((): { data: SystemVersion } => ({ data: { current_version: "1.2.0", latest_version: "v1.3.0", is_owner: true, update_available: true } }));
vi.mock("@/hooks/system/useSystemVersion", () => ({ useSystemVersion: () => state }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
import { VersionFooter } from "./VersionFooter";

afterEach(() => { cleanup(); vi.unstubAllEnvs(); state.data.update_available = true; });
describe("installed version remains visible beside the update notice", () => {
  it("shows the reported installed version and the newer release separately", () => {
    render(<VersionFooter collapsed={false} />);
    expect(screen.getByText(/1\.2\.0/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /1\.3\.0/ })).toBeTruthy();
  });

  it("still shows the installed version when no update is offered", () => {
    state.data.update_available = false;
    render(<VersionFooter collapsed={false} />);
    expect(screen.getByText(/1\.2\.0/)).toBeTruthy();
  });

  it("identifica a cópia de teste local sem confirmar uma versão oficial", () => {
    const original = state.data;
    state.data = { ...original, current_version: "", update_available: false };
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://127.0.0.1:3000");
    vi.stubEnv("NEXT_PUBLIC_HELENA_TEST_BUILD", "R17-ef392d10");
    try {
      const view = render(<VersionFooter collapsed={false} />);
      expect(screen.getByText("Homologação local · R17")).toBeTruthy();
      expect(screen.getByText("Pacote ef392d10")).toBeTruthy();
      const completo = "Homologação local · R17 — Pacote ef392d10 — Este código identifica o pacote usado na compilação. Falta confirmar se todos os serviços executam a mesma versão.";
      expect(screen.getByRole("status", { name: completo }).getAttribute("title")).toBe(completo);
      expect(screen.queryByRole("link")).toBeNull();
      view.rerender(<VersionFooter collapsed />);
      expect(screen.getByText("R17")).toBeTruthy();
      expect(screen.getByRole("status", { name: completo }).getAttribute("title")).toBe(completo);
      expect(screen.queryByText("Pacote ef392d10")).toBeNull();
    } finally {
      state.data = original;
    }
  });

  it.each(["legacy", "unknown", "partial", "divergent"] as const)(
    "distingue o pacote local da leitura dos serviços (%s) na barra aberta e recolhida",
    (status) => {
      const original = state.data;
      state.data = {
        ...original,
        current_version: "",
        is_owner: false,
        update_available: false,
        identity: { status, base_version: null, revision: null, customized: null, confirmed_at: null },
      };
      vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://127.0.0.1:3158");
      vi.stubEnv("NEXT_PUBLIC_HELENA_TEST_BUILD", "R14b-41b13057");
      try {
        const estado = status === "divergent"
          ? "Este código identifica o pacote usado na compilação. Os serviços informaram versões ou revisões diferentes."
          : "Este código identifica o pacote usado na compilação. Falta confirmar se todos os serviços executam a mesma versão.";
        const nome = `Homologação local · R14b — Pacote 41b13057 — ${estado}`;
        const view = render(<VersionFooter collapsed={false} />);
        expect(screen.getByText("Homologação local · R14b")).toBeTruthy();
        expect(screen.getByText("Pacote 41b13057")).toBeTruthy();
        expect(screen.getByRole("status", { name: nome }).getAttribute("title")).toBe(nome);
        expect(screen.queryByRole("link")).toBeNull();
        view.rerender(<VersionFooter collapsed />);
        expect(screen.getByText("R14b")).toBeTruthy();
        expect(screen.getByRole("status", { name: nome }).getAttribute("title")).toBe(nome);
        expect(screen.queryByText(/Versão ainda não confirmada|Execução não confirmada/)).toBeNull();
      } finally {
        state.data = original;
      }
    },
  );

  it.each([
    ["https://localhost.example.org", "R17-ef392d10"],
    ["https://empresa.example", "R17-ef392d10"],
    ["http://localhost", "teste"],
  ])("ignora identificador alheio ou inválido (%s)", (origem, pacote) => {
    const original = state.data;
    state.data = { ...original, current_version: "", update_available: false };
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origem);
    vi.stubEnv("NEXT_PUBLIC_HELENA_TEST_BUILD", pacote);
    try {
      render(<VersionFooter collapsed={false} />);
      expect(screen.getByText("Versão ainda não confirmada")).toBeTruthy();
      expect(screen.queryByText(/Homologação local/)).toBeNull();
    } finally {
      state.data = original;
    }
  });

  it("um identificador de teste nunca encobre a versão instalada e a atualização", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("NEXT_PUBLIC_HELENA_TEST_BUILD", "R17-ef392d10");
    render(<VersionFooter collapsed={false} />);
    expect(screen.getByText(/1\.2\.0/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /1\.3\.0/ })).toBeTruthy();
    expect(screen.queryByText(/Homologação local/)).toBeNull();
  });

  it("não quebra texto longo no rail colapsado quando a versão está vazia", () => {
    const original = state.data;
    state.data = {
      current_version: "",
      latest_version: "",
      is_owner: false,
      update_available: false,
      identity: { status: "unknown", base_version: null, revision: null, customized: null, confirmed_at: null },
    };
    try {
      render(<VersionFooter collapsed />);
      expect(screen.getByText("—")).toBeTruthy();
      expect(screen.getByRole("status", { name: /Versão ainda não confirmada.*Execução não confirmada/ })).toBeTruthy();
      expect(screen.queryByText(/Versão ainda não confirmada/)).toBeNull();
      expect(screen.queryByText(/Execução não confirmada/)).toBeNull();
    } finally {
      state.data = original;
    }
  });
});
