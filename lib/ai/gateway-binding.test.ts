import { beforeEach, describe, expect, it, vi } from "vitest";

import { PROVEDOR_POR_ASSINATURA } from "./pontos/provedores";

interface FakeRow {
  id?: string;
  organization_id?: string;
  provider?: string;
  is_active?: boolean;
  validated_at?: string | null;
  created_at?: string;
  api_key_encrypted?: string;
  api_key_iv?: string;
  api_key_tag?: string;
}

const estado = vi.hoisted(() => ({
  binding: null as Record<string, unknown> | null,
  credenciais: [] as FakeRow[],
  consultasCredenciais: [] as Array<{ filtros: Array<[string, string, unknown]>; ordenadoPor?: string; limite?: number }>,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => {
      const filtros: Array<[string, string, unknown]> = [];
      let ordenadoPor: string | undefined;
      let limite: number | undefined;

      const aplicarFiltros = (rows: FakeRow[]): FakeRow[] => {
        let out = rows.filter((row) =>
          filtros.every(([op, col, val]) => {
            const atual = (row as Record<string, unknown>)[col];
            if (op === "eq") return atual === val;
            if (op === "neq") return atual !== val;
            if (op === "not_is_null") return atual !== null && atual !== undefined;
            if (op === "not_eq") return atual !== val;
            return true;
          }),
        );
        if (ordenadoPor) {
          out = [...out].sort((a, b) =>
            String((b as Record<string, unknown>)[ordenadoPor!] ?? "").localeCompare(
              String((a as Record<string, unknown>)[ordenadoPor!] ?? ""),
            ),
          );
        }
        if (limite !== undefined) out = out.slice(0, limite);
        return out;
      };

      const chain = {
        select: () => chain,
        eq: (col: string, val: unknown) => {
          filtros.push(["eq", col, val]);
          return chain;
        },
        neq: (col: string, val: unknown) => {
          filtros.push(["neq", col, val]);
          return chain;
        },
        not: (col: string, op: string, val: unknown) => {
          if (op === "is" && val === null) filtros.push(["not_is_null", col, null]);
          else if (op === "eq") filtros.push(["not_eq", col, val]);
          return chain;
        },
        order: (col: string) => {
          ordenadoPor = col;
          return chain;
        },
        limit: (n: number) => {
          limite = n;
          return chain;
        },
        maybeSingle: async () => {
          if (tabela === "ai_purpose_bindings") {
            return { data: estado.binding, error: null };
          }
          if (tabela === "ai_provider_credentials") {
            estado.consultasCredenciais.push({ filtros: [...filtros], ordenadoPor, limite });
            const matched = aplicarFiltros(estado.credenciais);
            return { data: matched[0] ?? null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
  }),
}));

vi.mock("@/lib/crypto/aes_gcm", () => ({
  decryptKey: ({ ciphertext }: { ciphertext: Buffer }) => ciphertext.toString("utf8"),
  byteaToBuffer: (v: unknown) => Buffer.from(String(v), "utf8"),
}));

vi.mock("@/lib/ai/gateway", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    resolveLanguageModel: (m: string) => ({ __padrao: true, modelId: m }),
  };
});

const { resolverModeloDoPonto } = await import("./gateway-binding");

const ORG = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  estado.binding = null;
  estado.credenciais = [];
  estado.consultasCredenciais = [];
});

describe("gateway-binding — proteção OAuth e resolução com credential_id null (P1 #10)", () => {
  it("recusa credencial de openai-assinatura apontada por binding (nunca vaza JSON OAuth)", async () => {
    estado.binding = {
      provider: "openai",
      credential_id: "cred-codex",
      model_id: "gpt-5-mini",
      base_url: null,
    };
    estado.credenciais = [
      {
        id: "cred-codex",
        organization_id: ORG,
        provider: PROVEDOR_POR_ASSINATURA,
        is_active: true,
        validated_at: "2026-11-01T00:00:00Z",
        api_key_encrypted: JSON.stringify({ access_token: "at-secret", refresh_token: "rt-secret" }),
        api_key_iv: "iv",
        api_key_tag: "tag",
      },
    ];

    const res = await resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5");

    expect(res?.origem).toBe("padrao");
    expect(estado.consultasCredenciais).toHaveLength(1);
    expect(estado.consultasCredenciais[0]!.filtros).toContainEqual(["eq", "provider", "openai"]);
    expect(estado.consultasCredenciais[0]!.filtros).toContainEqual([
      "neq",
      "provider",
      PROVEDOR_POR_ASSINATURA,
    ]);
  });

  it("recusa binding com provider de outro fabricante da credencial escolhida", async () => {
    estado.binding = {
      provider: "openai",
      credential_id: "cred-anthropic",
      model_id: "gpt-5-mini",
      base_url: null,
    };
    estado.credenciais = [
      {
        id: "cred-anthropic",
        organization_id: ORG,
        provider: "anthropic",
        is_active: true,
        validated_at: "2026-11-01T00:00:00Z",
        api_key_encrypted: "sk-ant-nao-deve-ir-para-openai",
        api_key_iv: "iv",
        api_key_tag: "tag",
      },
    ];

    const res = await resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5");

    expect(res?.origem).toBe("padrao");
  });

  it("recusa binding cujo próprio provider é openai-assinatura sem decifrar credencial", async () => {
    estado.binding = {
      provider: PROVEDOR_POR_ASSINATURA,
      credential_id: "cred-codex",
      model_id: "gpt-5-mini",
      base_url: null,
    };
    estado.credenciais = [
      {
        id: "cred-codex",
        organization_id: ORG,
        provider: PROVEDOR_POR_ASSINATURA,
        is_active: true,
        validated_at: "2026-11-01T00:00:00Z",
        api_key_encrypted: JSON.stringify({ access_token: "at-secret", refresh_token: "rt-secret" }),
        api_key_iv: "iv",
        api_key_tag: "tag",
      },
    ];

    const res = await resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5");

    expect(res?.origem).toBe("padrao");
    expect(estado.consultasCredenciais).toHaveLength(0);
  });

  it("quando binding.credential_id é null, resolve a credencial ativa e validada mais recente da org para binding.provider", async () => {
    estado.binding = {
      provider: "openrouter",
      credential_id: null,
      model_id: "meta-llama/llama-3.3-70b-instruct",
      base_url: null,
    };
    estado.credenciais = [
      {
        id: "cred-or-antiga",
        organization_id: ORG,
        provider: "openrouter",
        is_active: true,
        validated_at: "2026-10-01T00:00:00Z",
        created_at: "2026-10-01T00:00:00Z",
        api_key_encrypted: "sk-or-antiga",
        api_key_iv: "iv",
        api_key_tag: "tag",
      },
      {
        id: "cred-or-nova",
        organization_id: ORG,
        provider: "openrouter",
        is_active: true,
        validated_at: "2026-11-01T00:00:00Z",
        created_at: "2026-11-01T00:00:00Z",
        api_key_encrypted: "sk-or-mais-recente",
        api_key_iv: "iv",
        api_key_tag: "tag",
      },
      {
        id: "cred-codex",
        organization_id: ORG,
        provider: PROVEDOR_POR_ASSINATURA,
        is_active: true,
        validated_at: "2026-11-20T00:00:00Z",
        created_at: "2026-11-20T00:00:00Z",
        api_key_encrypted: JSON.stringify({ refresh_token: "nao-vazar" }),
        api_key_iv: "iv",
        api_key_tag: "tag",
      },
    ];

    const res = await resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5");

    expect(res?.origem).toBe("binding");
    expect(res?.provider).toBe("openrouter");
    expect(res?.modelId).toBe("meta-llama/llama-3.3-70b-instruct");
    expect((res?.model as { __padrao?: boolean }).__padrao).toBeUndefined();
    expect(estado.consultasCredenciais).toHaveLength(1);
    expect(estado.consultasCredenciais[0]!.filtros).toContainEqual(["eq", "provider", "openrouter"]);
    expect(estado.consultasCredenciais[0]!.filtros).toContainEqual([
      "neq",
      "provider",
      PROVEDOR_POR_ASSINATURA,
    ]);
    expect(estado.consultasCredenciais[0]!.ordenadoPor).toBe("created_at");
    expect(estado.consultasCredenciais[0]!.limite).toBe(1);
  });

  it("quando binding.credential_id é null e não há credencial ativa/validada da org, cai no padrão sem quebrar", async () => {
    estado.binding = {
      provider: "openrouter",
      credential_id: null,
      model_id: "meta-llama/llama-3.3-70b-instruct",
      base_url: null,
    };
    estado.credenciais = [
      {
        id: "cred-or-nao-validada",
        organization_id: ORG,
        provider: "openrouter",
        is_active: true,
        validated_at: null,
        created_at: "2026-11-01T00:00:00Z",
        api_key_encrypted: "sk-or-nao-validada",
        api_key_iv: "iv",
        api_key_tag: "tag",
      },
    ];

    const res = await resolverModeloDoPonto("sentiment_classify", ORG, "anthropic/claude-haiku-4-5");

    expect(res?.origem).toBe("padrao");
  });
});
