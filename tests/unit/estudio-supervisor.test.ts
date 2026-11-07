// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

const configuracao = vi.hoisted(() => ({
  url: "http://127.0.0.1:34017",
  segredo: "segredo-ficticio-do-estudio",
  spawn: vi.fn(),
  mkdir: vi.fn(),
  existe: vi.fn<(caminho: string) => boolean>(),
}));

vi.mock("node:child_process", () => ({ spawn: configuracao.spawn }));
vi.mock("node:fs", async (importOriginal) => {
  const mod = await importOriginal<typeof import("node:fs") & { default?: typeof import("node:fs") }>();
  const fs = mod.default ?? mod;
  return {
    default: {
      ...fs,
      existsSync: (caminho: string) => caminho.includes("estudio")
        ? configuracao.existe(caminho)
        : fs.existsSync(caminho),
      mkdirSync: configuracao.mkdir,
    },
  };
});
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/env", () => ({
  env: {
    ESTUDIO_INTERNAL_URL: configuracao.url,
    ESTUDIO_PROXY_SECRET: configuracao.segredo,
    NEXT_PUBLIC_APP_URL: "https://erp.example.invalid",
  },
}));
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";

const healthUrl = `${configuracao.url}/api/v1/estudio/ui/api/health`;
const ready = () => new Response("OK", {
  headers: { "x-estudio-mode": "erp", "x-ai-edita-storage": "sqlite" },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("prontidão do Estúdio integrado", () => {
  it("recusa uma resposta genérica de outro serviço sem iniciar outro processo", async () => {
    const fetch = vi.fn(async () => new Response("OK"));
    vi.stubGlobal("fetch", fetch);

    expect(await garantirEstudioRodando()).toMatchObject({ online: false });
    expect(fetch).toHaveBeenCalledWith(healthUrl, expect.objectContaining({ redirect: "manual" }));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(configuracao.spawn).not.toHaveBeenCalled();
  });

  it("não tenta iniciar o standalone sem os arquivos estáticos", async () => {
    configuracao.existe.mockImplementation((caminho) => caminho.endsWith("server.js"));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("sem serviço")));

    expect(await garantirEstudioRodando()).toMatchObject({
      online: false,
      detail: expect.stringContaining("incompleto"),
    });
    expect(configuracao.spawn).not.toHaveBeenCalled();
  });

  it("usa a porta configurada e só declara pronto após SQLite responder", async () => {
    configuracao.existe.mockReturnValue(true);
    const child = new EventEmitter();
    configuracao.spawn.mockReturnValue(child);
    const fetch = vi.fn().mockRejectedValueOnce(new Error("sem serviço"))
      .mockResolvedValueOnce(new Response("aquecendo", { status: 503 }))
      .mockImplementationOnce(ready);
    vi.stubGlobal("fetch", fetch);
    try {
      expect(await garantirEstudioRodando()).toMatchObject({ online: true, mode: "local_managed" });
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(configuracao.spawn).toHaveBeenCalledWith(process.execPath,
        expect.arrayContaining(["-p", "34017"]),
        expect.objectContaining({ env: expect.objectContaining({
          PORT: "34017",
          AI_EDITA_LOCAL_MODE: "1",
          ESTUDIO_REQUIRE_PROXY_SIG: "1",
        }) }),
      );
    } finally {
      child.emit("exit", 0, null);
    }
  });

});
