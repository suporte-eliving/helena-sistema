import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  reserva: vi.fn(), login: vi.fn(), plataforma: vi.fn(), assinatura: vi.fn(), modelo: vi.fn(),
}));
vi.mock("@/lib/ai/credenciais/compartilhamento", () => ({ resolverConexaoCompartilhada: m.reserva }));
vi.mock("@/lib/ai/credenciais/login-codex", () => ({ lerLoginCodexRenovandoSeProxima: m.login }));
vi.mock("@/lib/ai/credenciais/fetch-da-assinatura", () => ({ criarModeloDaAssinatura: m.assinatura }));
vi.mock("@/lib/ai/runtime/agent", () => ({ chaveDePlataforma: m.plataforma, buildModel: m.modelo }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

import { resolveMaestroModelForOrg } from "@/lib/maestro/provision-squad";

function resolver(binding: Record<string, unknown> | null = null) {
  const admin = {
    from: (tabela: string) => {
      if (tabela !== "ai_purpose_bindings" && tabela !== "ai_provider_credentials") {
        throw new Error("Consulta imprevista");
      }
      const q = {
        select: () => q, eq: () => q, order: () => q,
        maybeSingle: async () => ({ data: binding }),
        then: (resolve: (v: unknown) => void) => resolve({ data: [] }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
  return resolveMaestroModelForOrg({ admin, organizationId: "empresa-b", pointId: "maestro_inspetor" });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.login.mockResolvedValue(null);
  m.plataforma.mockReturnValue(null);
  m.modelo.mockReturnValue({ modelId: "modelo-local" });
  m.assinatura.mockReturnValue({ modelId: "modelo-local" });
  m.reserva.mockResolvedValue(null);
});

describe("reserva explícita no Maestro", () => {
  it("sem conexão própria ou autorização recusa a execução", async () => {
    await expect(resolver()).rejects.toThrow("Nenhuma credencial de IA ativa");
    expect(m.modelo).not.toHaveBeenCalled();
    expect(m.assinatura).not.toHaveBeenCalled();
  });

  it("preserva a assinatura própria quando existe", async () => {
    m.login.mockResolvedValue({ access_token: "local" });
    expect((await resolver()).provider).toBe("openai-assinatura");
    expect(m.reserva).not.toHaveBeenCalled();
    expect(m.assinatura).toHaveBeenCalledOnce();
  });

  it("resolve a autorização na empresa solicitante sem carregar o endereço do binding", async () => {
    m.reserva.mockResolvedValue({ provider: "openai", apiKey: "simulado" });
    const r = await resolver({
      is_enabled: true, provider: "openai", model_id: "gpt-4.1",
      credential_id: null, base_url: "https://destino.invalid",
    });
    expect(r.provider).toBe("openai");
    expect(m.reserva).toHaveBeenCalledWith(expect.anything(), "empresa-b", undefined);
    expect(m.modelo).toHaveBeenCalledWith("openai", "simulado", expect.any(String), null);
    expect(JSON.stringify(r)).not.toContain("simulado");
  });
});
