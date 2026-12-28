import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";

const state = vi.hoisted(() => ({ data: { current_version: "1.2.0", latest_version: "v1.3.0", is_owner: true, update_available: true } }));
vi.mock("@/hooks/system/useSystemVersion", () => ({ useSystemVersion: () => state }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
import { VersionFooter } from "./VersionFooter";

afterEach(() => { cleanup(); state.data.update_available = true; });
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

  it("não quebra texto longo no rail colapsado quando a versão está vazia", () => {
    const original = state.data;
    state.data = {
      current_version: "",
      latest_version: "",
      is_owner: false,
      update_available: false,
      identity: { status: "unconfirmed", customized: false },
    } as typeof state.data;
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
