// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
}));

vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_APP_URL: "https://crm.exemplo",
    NEXT_PUBLIC_SUPABASE_URL: "https://supabase.exemplo",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-de-teste",
  },
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: h.getUser },
  }),
}));

import { config, proxy } from "@/proxy";

beforeEach(() => {
  h.getUser.mockClear();
});

describe("proxy — Sentry tunnelRoute (/monitoring)", () => {
  it("config.matcher exclui exatamente /monitoring e mantém /monitoring/* e /app/* sob proteção", () => {
    const pattern = config.matcher[0];
    expect(pattern).toBeDefined();
    // Converte o padrão Next.js `/((?!...).*)` em RegExp ancorada no pathname.
    const regex = new RegExp(`^${pattern}$`);

    expect(regex.test("/monitoring")).toBe(false);
    expect(regex.test("/monitoring/extra")).toBe(true);
    expect(regex.test("/monitoring-painel")).toBe(true);
    expect(regex.test("/app/inbox")).toBe(true);
    expect(regex.test("/api/v1/contacts")).toBe(true);
  });

  it("POST /monitoring?o=...&p=... passa sem chamar Supabase Auth e sem redirecionar para /login", async () => {
    const req = new NextRequest(
      "https://crm.exemplo/monitoring?o=4509908078559232&p=4509908083212288",
      { method: "POST", body: "{}" },
    );
    const res = await proxy(req);

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(h.getUser).not.toHaveBeenCalled();
  });

  it("controle: /monitoring/subpath sem sessão continua sendo redirecionado para /login", async () => {
    const req = new NextRequest("https://crm.exemplo/monitoring/subpath");
    const res = await proxy(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
    expect(h.getUser).toHaveBeenCalledTimes(1);
  });
});
