import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://sem-envio.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-teste");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-teste");
  vi.stubEnv("IMPERSONATE_COOKIE_SECRET", "x".repeat(32));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("a publicação exige uma fila escolhida na instalação", () => {
  it.each([undefined, "", " ", "ambas", "EDITORIAL", "off"])(
    "mantém as duas filas pausadas com %s",
    async (opcao) => {
      vi.stubEnv("MARKETING_PUBLICATION_FLOW", opcao);
      const { env } = await import("@/lib/env");
      expect(env.MARKETING_PUBLICATION_FLOW).toBe("off");
    },
  );
  it.each(["editorial", "videos"])("permite escolher somente a fila %s", async (opcao) => {
    vi.stubEnv("MARKETING_PUBLICATION_FLOW", opcao);
    const { env } = await import("@/lib/env");
    expect(env.MARKETING_PUBLICATION_FLOW).toBe(opcao);
  });
});
