import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  requireAuth: vi.fn(),
  resolveActiveOrg: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: mocks.requireAuth,
  resolveActiveOrg: mocks.resolveActiveOrg,
}));

vi.mock("./_client", () => ({
  AprovacaoVideosClient: () => null,
}));

import AprovacaoVideosPage from "./page";

describe("app/app/aprovacao-videos/page — gate SSR por papel (minRole agent)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redireciona viewer comum para /403", async () => {
    mocks.requireAuth.mockResolvedValue({ id: "u-viewer", is_platform_admin: false });
    mocks.resolveActiveOrg.mockResolvedValue({ orgId: "org-1", role: "viewer" });

    await expect(AprovacaoVideosPage()).rejects.toThrow("NEXT_REDIRECT:/403");
    expect(mocks.redirect).toHaveBeenCalledWith("/403");
  });

  it("permite agent renderizar a página normalmente", async () => {
    mocks.requireAuth.mockResolvedValue({ id: "u-agent", is_platform_admin: false });
    mocks.resolveActiveOrg.mockResolvedValue({ orgId: "org-1", role: "agent" });

    const el = await AprovacaoVideosPage();
    expect(el).toBeTruthy();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("permite platform_admin mesmo se papel local for viewer", async () => {
    mocks.requireAuth.mockResolvedValue({ id: "u-root", is_platform_admin: true });
    mocks.resolveActiveOrg.mockResolvedValue({ orgId: "org-1", role: "viewer" });

    const el = await AprovacaoVideosPage();
    expect(el).toBeTruthy();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
