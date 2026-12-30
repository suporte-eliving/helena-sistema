import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/health/route";

vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_SUPABASE_URL: "https://banco.invalid",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "banco-ficticio",
    SUPABASE_SERVER_URL: "https://banco.invalid",
    UPSTASH_REDIS_REST_URL: "https://cache.invalid",
    UPSTASH_REDIS_REST_TOKEN: "cache-ficticio",
    WAHA_API_BASE_URL: "https://canal.invalid",
    WAHA_API_KEY: "canal-ficticio",
    INTERNAL_CRON_SECRET: "diagnostico-ficticio",
  },
}));

type Servico = "redis" | "waha";
const valido = {
  redis: '{"result":"PONG"}',
  waha: '[{"name":"sessao-de-teste","status":"WORKING"}]',
};

async function consultar(servico: Servico, resposta: Response, detalhar = false) {
  const requisicoes = new Map<string, RequestInit>();
  vi.stubGlobal("fetch", async (entrada: string | URL | Request, opcoes?: RequestInit) => {
    const url = new URL(entrada instanceof Request ? entrada.url : String(entrada));
    if (url.hostname === "banco.invalid") return new Response("[]");
    if (!["cache.invalid", "canal.invalid"].includes(url.hostname)) throw new Error("Alvo inesperado");
    const alvo = url.hostname === "cache.invalid" ? "redis" : "waha";
    requisicoes.set(alvo, opcoes ?? {});
    return alvo === servico ? resposta : new Response(valido[alvo]);
  });
  const req = new NextRequest("https://app.invalid/api/v1/health?verbose=1", {
    headers: detalhar ? { "x-cron-secret": "diagnostico-ficticio" } : {},
  });
  const http = await GET(req);
  const { data } = await http.json();
  return { data, http, requisicoes };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("saúde dos serviços pelo corpo da resposta", () => {
  it.each(["[]", valido.waha])("aceita lista de sessões válida e PONG sem seguir redirects", async (lista) => {
    const { http, data, requisicoes } = await consultar("waha", new Response(lista));
    expect(http.status).toBe(200);
    expect(data.status).toBe("healthy");
    expect(requisicoes.get("redis")).toMatchObject({
      method: "POST",
      body: JSON.stringify(["PING"]),
      redirect: "manual",
    });
    expect(requisicoes.get("waha")?.redirect).toBe("manual");
    expect(JSON.stringify(data)).not.toContain("sessao-de-teste");
  });

  const invalidas: [Servico, string][] = [
    ["redis", ""],
    ["waha", ""],
    ["redis", "<html>acesso-privado</html>"],
    ["redis", "{}"],
    ["redis", '{"result":"erro"}'],
    ["redis", '{"result":"PONG","error":"acesso-privado"}'],
    ["waha", "<html>acesso-privado</html>"],
    ["waha", '{"sessions":[]}'],
    ["waha", '[{"name":"acesso-privado"}]'],
    ["waha", '[{"name":" ","status":"WORKING"}]'],
    ["waha", '[{"name":"acesso-privado","status":"WORKING"},null]'],
  ];
  it.each(invalidas)("recusa 200 incompatível de %s sem revelar o corpo", async (alvo, corpo) => {
    const { data, http } = await consultar(alvo, new Response(corpo), true);
    expect(http.status).toBe(503);
    expect(data.status).toBe("unhealthy");
    expect(data.checks[alvo]).toMatchObject({ status: "down", reason: "resposta_inesperada" });
    expect(data.checks[alvo === "waha" ? "redis" : "waha"].status).toBe("ok");
    expect(JSON.stringify(data)).not.toContain("acesso-privado");
  });

  for (const alvo of ["redis", "waha"] as const) {
    it("mantém o motivo de leitura de " + alvo + " sem exibir detalhes no modo verboso", async () => {
      const fluxo = new ReadableStream<Uint8Array>({
        start(controle) {
          controle.error(Object.assign(new Error("acesso-privado"), { code: "ECONNRESET" }));
        },
      });
      const { http, data } = await consultar(alvo, new Response(fluxo), true);
      expect(http.status).toBe(503);
      expect(data.checks[alvo]).toMatchObject({ status: "down", reason: "host_inalcancavel" });
      expect(JSON.stringify(data)).not.toContain("acesso-privado");
    });

    it("interrompe a leitura excessiva de " + alvo + " sem confiar no cabeçalho", async () => {
      const cancelar = vi.fn();
      const fluxo = new ReadableStream<Uint8Array>({
        start(controle) {
          controle.enqueue(new TextEncoder().encode(valido[alvo]));
          controle.enqueue(new Uint8Array(alvo === "redis" ? 4096 : 2 * 1024 * 1024).fill(32));
        },
        cancel: cancelar,
      });
      const { http, data } = await consultar(alvo, new Response(fluxo), true);
      expect(http.status).toBe(503);
      expect(data.checks[alvo].reason).toBe("resposta_inesperada");
      expect(cancelar).toHaveBeenCalledOnce();
      expect(JSON.stringify(data)).not.toContain("sessao-de-teste");
    });

    it("omite a resposta de erro de " + alvo + " mesmo no modo verboso", async () => {
      const resposta = new Response("acesso-privado", { status: 503 });
      const { http, data } = await consultar(alvo, resposta, true);
      expect(http.status).toBe(503);
      expect(data.checks[alvo]).toMatchObject({ error: "http_503", reason: "resposta_inesperada" });
      expect(JSON.stringify(data)).not.toContain("acesso-privado");
    });

    it.each([204, 302, 401, 403])("classifica HTTP %i em " + alvo, async (status) => {
      const { http, data } = await consultar(alvo, new Response(null, { status }), true);
      expect(http.status).toBe(503);
      expect(data.checks[alvo].reason).toBe(
        status === 401 || status === 403 ? "credencial_recusada" : "resposta_inesperada",
      );
    });
  }
});
