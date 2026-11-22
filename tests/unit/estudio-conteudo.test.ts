import { INSTRUCAO_SISTEMA_EDITOR_VPS } from "../../lib/estudio/editor-guidance";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as ReactMod from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import * as ZodMod from "zod";
import type * as ModuloAi from "ai";
import type * as ModuloCredenciaisIa from "@/lib/ai/credentials";

const mocksEstudio = vi.hoisted(() => {
  process.env.ESTUDIO_PROXY_SECRET ??= "segredo-de-teste-com-mais-de-dezesseis-bytes-123456";
  return {
    createAdminClientMock: vi.fn(),
    loadCredentialMock: vi.fn(),
    generateTextMock: vi.fn(),
    streamTextMock: vi.fn(),
  };
});

vi.mock("ai", async (importOriginal) => {
  const real = await importOriginal<typeof ModuloAi>();
  return {
    ...real,
    generateText: mocksEstudio.generateTextMock,
    streamText: mocksEstudio.streamTextMock,
  };
});

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocksEstudio.createAdminClientMock,
}));

vi.mock("@/lib/ai/credentials", async (importOriginal) => {
  const real = await importOriginal<typeof ModuloCredenciaisIa>();
  return {
    ...real,
    loadCredential: mocksEstudio.loadCredentialMock,
  };
});

function criarZustandFallback() {
  type Listener<T> = (state: T, prevState: T) => void;
  const construirStore = <T extends Record<string, unknown>>(
    inicializador: (
      set: (parcial: Partial<T> | ((atual: T) => Partial<T>)) => void,
      get: () => T,
    ) => T,
  ) => {
    let estado = {} as T;
    const ouvintes = new Set<Listener<T>>();
    const getState = () => estado;
    const setState = (parcial: Partial<T> | ((atual: T) => Partial<T>)) => {
      const anterior = estado;
      const proximo = typeof parcial === "function" ? parcial(estado) : parcial;
      estado = Object.assign({}, estado, proximo);
      for (const fn of ouvintes) fn(estado, anterior);
    };
    const subscribe = (fn: Listener<T>) => {
      ouvintes.add(fn);
      return () => {
        ouvintes.delete(fn);
      };
    };
    estado = inicializador(setState, getState);
    const useStore = <U = T>(seletor?: (s: T) => U): U | T =>
      seletor ? seletor(estado) : estado;
    return Object.assign(useStore, { getState, setState, subscribe });
  };

  const create = <T extends Record<string, unknown>>(
    inicializador?: (
      set: (parcial: Partial<T> | ((atual: T) => Partial<T>)) => void,
      get: () => T,
    ) => T,
  ) => {
    if (inicializador) return construirStore(inicializador);
    return (
      initCurried: (
        set: (parcial: Partial<T> | ((atual: T) => Partial<T>)) => void,
        get: () => T,
      ) => T,
    ) => construirStore(initCurried);
  };

  const persist = <T>(inicializador: T): T => inicializador;
  return { create, persist };
}

function criarRuntimeFrontendEstudio() {
  const raizSrcEstudio = path.join(process.cwd(), "estudio", "apps", "web", "src");
  const requireRaiz = createRequire(path.join(process.cwd(), "package.json"));
  const pkgEstudio = path.join(process.cwd(), "estudio", "apps", "web", "package.json");
  const requireEstudio = fs.existsSync(pkgEstudio) ? createRequire(pkgEstudio) : requireRaiz;
  const zustandFallback = criarZustandFallback();
  const cacheModulos = new Map<string, Record<string, unknown>>();

  const criarProxyStub = () => {
    function StubGenerico() {
      return {};
    }
    return new Proxy(
      { __esModule: true },
      {
        get(alvo, prop) {
          if (prop in alvo) return alvo[prop as keyof typeof alvo];
          return StubGenerico;
        },
      },
    );
  };

  const PREFIXOS_STUB_EDITOR = [
    "@/editor/",
    "@/wasm",
    "@/media/",
    "@/transcription/",
    "@/scenes/",
    "@/commands",
    "@/subtitles/",
    "@/fps/",
    "@/services/",
    "@/export",
    "@/params",
    "@/timeline",
    "@/effects",
    "@/components/ui/",
    "@/i18n",
    "@/templates/agent-templates",
    "@/integrations/mcp-config",
    "@/integrations/agent-panel",
  ];

  const localizarArquivoSrc = (baseSemExt: string): string => {
    for (const ext of ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"]) {
      const candidato = `${baseSemExt}${ext}`;
      if (fs.existsSync(candidato) && fs.statSync(candidato).isFile()) {
        return candidato;
      }
    }
    throw new Error(`Módulo do Estúdio não encontrado: ${baseSemExt}`);
  };

  const avaliarArquivo = (caminhoAbsoluto: string): Record<string, unknown> => {
    const emCache = cacheModulos.get(caminhoAbsoluto);
    if (emCache) return emCache;

    const exportsObj: Record<string, unknown> = {};
    const moduloObj = { exports: exportsObj };
    cacheModulos.set(caminhoAbsoluto, exportsObj);

    const codigoFonte = fs.readFileSync(caminhoAbsoluto, "utf8");
    const transpilado = ts.transpileModule(codigoFonte, {
      // This harness executes CommonJS in a Function. TypeScript preserves ESM
      // for .mjs filenames even with module=CommonJS; use a neutral source name.
      fileName: caminhoAbsoluto.replace(/\.mjs$/, ".ts"),
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    });

    const requireLocal = (especificador: string): unknown => {
      if (especificador.endsWith(".css")) return {};
      if (especificador === "react") return ReactMod;
      if (especificador === "react/jsx-runtime") return ReactJsxRuntime;
      if (especificador === "zod") return ZodMod;
      if (especificador === "lucide-react") return criarProxyStub();
      if (especificador === "next/navigation") {
        return { useSearchParams: () => new URLSearchParams() };
      }
      if (especificador === "next/link") {
        return { __esModule: true, default: () => null };
      }
      if (especificador === "next-themes") {
        return { useTheme: () => ({ theme: "dark", setTheme: () => undefined }) };
      }
      if (especificador === "zustand") {
        try {
          return requireEstudio("zustand");
        } catch {
          return { create: zustandFallback.create };
        }
      }
      if (especificador === "zustand/middleware") {
        try {
          return requireEstudio("zustand/middleware");
        } catch {
          return { persist: zustandFallback.persist };
        }
      }
      if (PREFIXOS_STUB_EDITOR.some((p) => especificador === p || especificador.startsWith(p))) {
        return criarProxyStub();
      }
      if (especificador.startsWith("@/")) {
        const alvo = localizarArquivoSrc(path.join(raizSrcEstudio, especificador.slice(2)));
        return avaliarArquivo(alvo);
      }
      if (especificador.startsWith(".")) {
        const alvo = localizarArquivoSrc(path.resolve(path.dirname(caminhoAbsoluto), especificador));
        return avaliarArquivo(alvo);
      }
      return requireEstudio(especificador);
    };

    const jsNormalizado = transpilado.outputText.replace(
      /\bimport\.meta\b/g,
      "__importMeta",
    );
    const executor = new Function(
      "exports",
      "require",
      "module",
      "__filename",
      "__dirname",
      "__importMeta",
      jsNormalizado,
    );
    executor(
      moduloObj.exports,
      requireLocal,
      moduloObj,
      caminhoAbsoluto,
      path.dirname(caminhoAbsoluto),
      { url: pathToFileURL(caminhoAbsoluto).href, env: process.env },
    );
    cacheModulos.set(caminhoAbsoluto, moduloObj.exports);
    return moduloObj.exports;
  };

  return {
    carregar<T>(caminhoRelativoSrc: string): T {
      const alvo = localizarArquivoSrc(path.join(raizSrcEstudio, caminhoRelativoSrc));
      return avaliarArquivo(alvo) as T;
    },
  };
}

import {
  assinarStateOauthPicsart,
  cabecalhosAssinadosDoEstudio,
  cabecalhosAssinadosPonteMcpEstudio,
  calcularAssinaturaProxyEstudio,
  calcularVinculoOauthPicsart,
  CAMINHO_CALLBACK_OAUTH_PICSART,
  normalizarOrgIdDoEstudio,
  verificarCabecalhosProxyEstudio,
  verificarStateOauthPicsart,
  vinculoOauthPicsartConfere,
} from "@/lib/estudio/assinatura-proxy";
import {
  cancelarAgenteEditorNaVps,
  dispararAgenteEditorNaVps,
  escolherModeloPreferido,
  executarFerramentaComEsperaDeOperacao,
  limparJsonSchemaParaTool,
  traduzirErroDeValidacaoDeChave,
} from "@/lib/estudio/contas-ia";
import { isPublicPath } from "@/lib/auth/public-paths";
import {
  CHAVE_DO_MODULO,
  MODULOS_LIGADOS_POR_PADRAO,
  MODULOS_OPCIONAIS,
  MODULOS_OPCIONAIS_POR_FLAG,
  modulosLigados,
} from "@/lib/instalacao/modulos";
import { NAV_CATALOG, type NavMetadata } from "@/lib/navigation/catalogo";
import {
  portaDoModuloNaEmpresa,
  RECURSOS_OPCIONAIS,
} from "@/lib/recursos-opcionais/catalogo";

const ORG_A = "11111111-2222-4333-8444-555555555555";
const ORG_B = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const USER_ID = "99999999-8888-4777-8666-555555555555";
const SEGREDO = "segredo-de-teste-com-mais-de-dezesseis-bytes-123456";

describe("Estúdio de Conteúdo — isolamento multi-tenant, catálogo e motores", () => {
  it("registra o módulo estudio_conteudo já ligado por padrão no instalador e no hub de CRM", async () => {
    expect(MODULOS_OPCIONAIS).toContain("estudio_conteudo");
    expect(MODULOS_OPCIONAIS_POR_FLAG).toContain("estudio_conteudo");
    expect(MODULOS_LIGADOS_POR_PADRAO).toContain("estudio_conteudo");
    expect(CHAVE_DO_MODULO.estudio_conteudo).toBe("MODULO_ESTUDIO_CONTEUDO");

    const recurso = RECURSOS_OPCIONAIS.find((r) => r.id === "modulo:estudio_conteudo");
    expect(recurso?.padrao).toBe("ligado");

    // Sem nenhuma linha em platform_config, já nasce ligado; com 'desligado', respeita o desligamento.
    const dbSemLinhas = {
      from: () => ({
        select: () => ({
          in: () => ({
            eq: async () => ({ data: [], error: null }),
            then: (resolve: (v: unknown) => unknown) =>
              Promise.resolve({ data: [], error: null }).then(resolve),
          }),
        }),
      }),
    } as never;
    expect(await modulosLigados(dbSemLinhas)).toContain("estudio_conteudo");

    const dbDesligadoExplicito = {
      from: (tabela: string) => ({
        select: () => ({
          in: () => ({
            eq: async () => ({ data: [], error: null }),
            then: (resolve: (v: unknown) => unknown) =>
              Promise.resolve({
                data:
                  tabela === "platform_config"
                    ? [{ chave: "MODULO_ESTUDIO_CONTEUDO", valor: "desligado" }]
                    : [],
                error: null,
              }).then(resolve),
          }),
        }),
      }),
    } as never;
    expect(await modulosLigados(dbDesligadoExplicito)).not.toContain("estudio_conteudo");

    const porta = portaDoModuloNaEmpresa("estudio_conteudo");
    expect(porta).toEqual({
      href: "/app/estudio",
      minRole: "agent",
    });

    const itemMenu = (NAV_CATALOG as readonly NavMetadata[]).find(
      (i) => i.href === "/app/estudio",
    );
    expect(itemMenu).toBeDefined();
    expect(itemMenu?.label).toBe("Estúdio");
    expect(itemMenu?.group).toBe("marketing");
    expect(itemMenu?.section).toBe("Conteúdo e redes sociais");
    expect(itemMenu?.sidebar).toBe(true);
  });

  it("assina e valida os cabeçalhos HMAC por organização e recusa adulteração ou expiração", () => {
    const agora = 1_762_000_000_000;
    const rawHeaders = cabecalhosAssinadosDoEstudio(
      {
        orgId: ORG_A.toUpperCase(),
        userId: USER_ID,
        role: "admin",
        orgName: "Clínica Exemplo",
        accentHex: "#0284C7",
        logoUrl: "https://exemplo.com/logo.png",
      },
      agora,
      SEGREDO,
    );

    const validado = verificarCabecalhosProxyEstudio(
      new Headers(rawHeaders),
      SEGREDO,
      agora + 5_000,
    );
    expect(validado).toEqual({
      ok: true,
      context: {
        orgId: ORG_A,
        userId: USER_ID,
        role: "admin",
        orgName: "Clínica Exemplo",
        accentHex: "#0284c7",
        logoUrl: "https://exemplo.com/logo.png",
      },
    });

    // Tentativa de trocar o x-estudio-org-id mantendo a assinatura da ORG_A: recusada!
    const adulterado = new Headers(rawHeaders);
    adulterado.set("x-estudio-org-id", ORG_B);
    expect(verificarCabecalhosProxyEstudio(adulterado, SEGREDO, agora)).toEqual({
      ok: false,
      reason: "bad_signature",
    });

    // Janela > 5 minutos: recusada por expiração!
    expect(
      verificarCabecalhosProxyEstudio(
        new Headers(rawHeaders),
        SEGREDO,
        agora + 6 * 60 * 1000,
      ),
    ).toEqual({
      ok: false,
      reason: "expired",
    });

    // UUID malformado ou path traversal: normalizado para vazio e recusado!
    expect(normalizarOrgIdDoEstudio("../outro-tenant")).toBe("");
    expect(() =>
      cabecalhosAssinadosDoEstudio(
        { orgId: "../traversal", userId: USER_ID, role: "agent" },
        agora,
        SEGREDO,
      ),
    ).toThrow();
  });

  it("mantém paridade criptográfica exata com request-context.mjs do serviço interno estudio", async () => {
    const caminhoModulo = path.join(
      process.cwd(),
      "estudio",
      "apps",
      "web",
      "src",
      "operations",
      "request-context.mjs",
    );
    expect(fs.existsSync(caminhoModulo)).toBe(true);

    const requestContext = (await import(
      /* @vite-ignore */ pathToFileURL(caminhoModulo).href
    )) as {
      computeProxySignature: (params: {
        secret: string;
        timestamp: string;
        orgId: string;
        userId: string;
        role: string;
      }) => string;
      verifyProxyHeaders: (
        headers: Headers,
        nowMs?: number,
      ) => { ok: boolean; context?: { orgId: string } } | null;
    };

    const agora = 1_762_500_000_000;
    const timestamp = String(agora);
    const sigCrm = calcularAssinaturaProxyEstudio({
      secret: SEGREDO,
      timestamp,
      orgId: ORG_A,
      userId: USER_ID,
      role: "manager",
    });
    const sigEstudio = requestContext.computeProxySignature({
      secret: SEGREDO,
      timestamp,
      orgId: ORG_A,
      userId: USER_ID,
      role: "manager",
    });
    expect(sigCrm).toBe(sigEstudio);

    const cabecalhos = cabecalhosAssinadosDoEstudio(
      { orgId: ORG_A, userId: USER_ID, role: "manager", orgName: "Empresa A" },
      agora,
      SEGREDO,
    );
    const anterior = process.env.ESTUDIO_PROXY_SECRET;
    process.env.ESTUDIO_PROXY_SECRET = SEGREDO;
    try {
      const veredictoInterno = requestContext.verifyProxyHeaders(
        new Headers(cabecalhos),
        agora + 1000,
      );
      expect(veredictoInterno?.ok).toBe(true);
      expect(veredictoInterno?.context?.orgId).toBe(ORG_A);
    } finally {
      if (anterior === undefined) {
        delete process.env.ESTUDIO_PROXY_SECRET;
      } else {
        process.env.ESTUDIO_PROXY_SECRET = anterior;
      }
    }
  });

  it("empacota os dois motores de edição e o catálogo completo de skills da Picsart no subprojeto estudio", () => {
    const raizEstudio = path.join(process.cwd(), "estudio");
    const localRunner = path.join(
      raizEstudio,
      "apps",
      "web",
      "src",
      "operations",
      "local-agent-runner.mjs",
    );
    const hermesRunner = path.join(
      raizEstudio,
      "apps",
      "web",
      "src",
      "operations",
      "hermes-picsart-runner.mjs",
    );
    const skillsDir = path.join(raizEstudio, "picsart-skills");

    expect(fs.existsSync(localRunner)).toBe(true);
    expect(fs.existsSync(hermesRunner)).toBe(true);
    expect(fs.existsSync(path.join(skillsDir, "picsart-video-rules", "SKILL.md"))).toBe(
      true,
    );

    const pastasSkills = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory());
    expect(pastasSkills.length).toBeGreaterThanOrEqual(55);
  });

  it("protege o retorno OAuth PKCE da Picsart com state HMAC, vínculo SameSite=Lax e rota alcançável sem cookie Strict", () => {
    expect(isPublicPath(CAMINHO_CALLBACK_OAUTH_PICSART)).toBe(true);
    expect(isPublicPath(`${CAMINHO_CALLBACK_OAUTH_PICSART}/extra`)).toBe(false);

    const flowId = "22222222-3333-4444-8555-666666666666";
    const agora = 1_763_000_000_000;
    const expira = agora + 600_000;

    const state = assinarStateOauthPicsart({
      flowId,
      orgId: ORG_A,
      userId: USER_ID,
      expiresAtMs: expira,
      secret: SEGREDO,
    });

    expect(verificarStateOauthPicsart(state, SEGREDO, agora + 1_000)).toEqual({
      flowId,
      orgId: ORG_A,
      userId: USER_ID,
      expiresAtMs: expira,
    });

    // Tentativa de trocar o tenant no state: recusada!
    const stateAdulterado = state.replace(ORG_A, ORG_B);
    expect(verificarStateOauthPicsart(stateAdulterado, SEGREDO, agora)).toBeNull();

    // Expiração respeitada:
    expect(verificarStateOauthPicsart(state, SEGREDO, expira + 1)).toBeNull();

    // Vínculo anti-CSRF do navegador:
    const cookieValido = calcularVinculoOauthPicsart(flowId, SEGREDO);
    expect(vinculoOauthPicsartConfere(cookieValido, flowId, SEGREDO)).toBe(true);
    expect(
      vinculoOauthPicsartConfere(
        cookieValido,
        "77777777-3333-4444-8555-666666666666",
        SEGREDO,
      ),
    ).toBe(false);
  });

  it("executa binários Windows em diretórios com espaço (ex.: C:\\Program Files\\...) sem quebrar no cmd.exe", async () => {
    const caminhoSpawnSafe = path.join(
      process.cwd(),
      "estudio",
      "apps",
      "web",
      "src",
      "operations",
      "spawn-safe.mjs",
    );
    expect(fs.existsSync(caminhoSpawnSafe)).toBe(true);

    const spawnSafeMod = (await import(
      /* @vite-ignore */ pathToFileURL(caminhoSpawnSafe).href
    )) as {
      buildSafeSpawnSpec: (
        binPath: string,
        args: string[],
        platform?: string,
      ) => {
        command: string;
        args: string[];
        shell: boolean;
        windowsVerbatimArguments: boolean;
      };
    };

    // Caso 1: arquivo .cmd arbitrário em caminho com espaço ("C:\Program Files\...")
    const specCmd = spawnSafeMod.buildSafeSpawnSpec(
      "C:\\Program Files\\Custom Tool\\runner.cmd",
      ["chat", "-q", "Edite este vídeo com legenda"],
      "win32",
    );
    expect(specCmd.shell).toBe(false);
    expect(specCmd.windowsVerbatimArguments).toBe(true);
    expect(specCmd.args[3]).toContain('"C:\\Program Files\\Custom Tool\\runner.cmd"');

    // Caso 2: Linux/VPS nunca invoca shell intermediário
    const specLinux = spawnSafeMod.buildSafeSpawnSpec(
      "/usr/local/bin/hermes",
      ["chat", "-q", "linha 1\nlinha 2"],
      "linux",
    );
    expect(specLinux.shell).toBe(false);
    expect(specLinux.command).toBe("/usr/local/bin/hermes");
  });

  it("autentica a ponte MCP (/api/v1/estudio/mcp) com HMAC e prefixa todas as chamadas cliente com estudioPath", async () => {
    expect(isPublicPath("/api/v1/estudio/mcp")).toBe(true);
    expect(isPublicPath("/api/v1/estudio/mcp/extra")).toBe(false);

    const caminhoModulo = path.join(
      process.cwd(),
      "estudio",
      "apps",
      "web",
      "src",
      "operations",
      "request-context.mjs",
    );
    const requestContext = (await import(
      /* @vite-ignore */ pathToFileURL(caminhoModulo).href
    )) as {
      verifyMcpBridgeHeaders: (
        headers: Headers,
        nowMs?: number,
      ) => { ok: boolean; reason?: string } | null;
    };

    const agora = 1_764_000_000_000;
    const mcpHeaders = cabecalhosAssinadosPonteMcpEstudio(agora, SEGREDO);
    const anterior = process.env.ESTUDIO_PROXY_SECRET;
    process.env.ESTUDIO_PROXY_SECRET = SEGREDO;
    try {
      expect(
        requestContext.verifyMcpBridgeHeaders(new Headers(mcpHeaders), agora + 2_000),
      ).toEqual({ ok: true });
      expect(
        requestContext.verifyMcpBridgeHeaders(
          new Headers(mcpHeaders),
          agora + 6 * 60_000,
        ),
      ).toEqual({ ok: false, reason: "expired" });
      const adulterado = new Headers(mcpHeaders);
      adulterado.set("x-estudio-mcp-sig", "0".repeat(64));
      expect(requestContext.verifyMcpBridgeHeaders(adulterado, agora)).toEqual({
        ok: false,
        reason: "bad_signature",
      });
    } finally {
      if (anterior === undefined) {
        delete process.env.ESTUDIO_PROXY_SECRET;
      } else {
        process.env.ESTUDIO_PROXY_SECRET = anterior;
      }
    }

    // Garante que nenhum fetch cliente em estudio/apps/web/src use "/api/..." cru sem estudioPath(...)
    const srcRoot = path.join(process.cwd(), "estudio", "apps", "web", "src");
    const violacoes: string[] = [];
    const varrer = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (full.replaceAll("\\", "/").endsWith("/src/app/api")) continue;
          varrer(full);
        } else if (
          /\.(ts|tsx|js|mjs)$/.test(ent.name) &&
          !/\.(test|spec)\./.test(ent.name) &&
          ent.name !== "remotion-jobs.mjs"
        ) {
          const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
          lines.forEach((line, i) => {
            if (/fetch\(\s*["'`]\/api\//.test(line)) {
              violacoes.push(`${path.relative(process.cwd(), full)}:${i + 1}`);
            }
          });
        }
      }
    };
    varrer(srcRoot);
    expect(violacoes).toEqual([]);
  });

  it("elimina status falso de conexão no Estúdio e normaliza schemas/modelos das contas reais de IA", () => {
    const settingsPath = path.join(
      process.cwd(),
      "estudio",
      "apps",
      "web",
      "src",
      "operations",
      "settings.tsx",
    );
    const settingsSource = fs.readFileSync(settingsPath, "utf8");
    expect(settingsSource).not.toContain("Ativado e pronto");
    expect(settingsSource).toContain("status={crmAccounts?.openai}");
    expect(settingsSource).toContain("crmAccounts?.claude.connected");

    const schemaLimpo = limparJsonSchemaParaTool({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        summary: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "string",
        },
      },
      required: ["summary"],
    });
    expect(schemaLimpo).toEqual({
      type: "object",
      properties: {
        summary: { type: "string" },
      },
      required: ["summary"],
    });

    expect(
      escolherModeloPreferido("anthropic", ["claude-3-haiku", "claude-sonnet-4-6"], "edicao"),
    ).toBe("claude-sonnet-4-6");
    expect(
      escolherModeloPreferido("openai", ["tts-1", "gpt-4.1-mini", "gpt-4.1"], "edicao"),
    ).toBe("gpt-4.1");
    expect(
      escolherModeloPreferido("openai", ["tts-1", "gpt-4.1-mini", "gpt-4.1"], "prova"),
    ).toBe("gpt-4.1-mini");
    expect(traduzirErroDeValidacaoDeChave("anthropic", "auth_failed_401")).toContain("401");
  });

  it.each([
    {
      caso: "assinatura prefere Astra ao Sol na edição",
      provider: "openai-assinatura",
      modelos: ["gpt-6.1-sol", "gpt-6-astra"],
      finalidade: "edicao",
      esperado: "gpt-6-astra",
    },
    {
      caso: "chave API prefere Astra ao modelo anterior de edição",
      provider: "openai",
      modelos: ["gpt-4.1", "gpt-6-astra"],
      finalidade: "edicao",
      esperado: "gpt-6-astra",
    },
    {
      caso: "assinatura mantém o primeiro catálogo na prova sem candidatos anteriores",
      provider: "openai-assinatura",
      modelos: ["gpt-6.1-sol", "gpt-6-astra"],
      finalidade: "prova",
      esperado: "gpt-6.1-sol",
    },
    {
      caso: "chave API mantém mini na prova mesmo com Astra disponível",
      provider: "openai",
      modelos: ["gpt-6-astra", "gpt-4.1-mini", "gpt-4.1"],
      finalidade: "prova",
      esperado: "gpt-4.1-mini",
    },
    {
      caso: "Claude mantém Sonnet na edição",
      provider: "anthropic",
      modelos: ["gpt-6-astra", "claude-sonnet-4-6"],
      finalidade: "edicao",
      esperado: "claude-sonnet-4-6",
    },
    {
      caso: "Claude mantém Haiku na prova",
      provider: "anthropic",
      modelos: ["gpt-6-astra", "claude-haiku-4-5-20251001", "claude-sonnet-4-6"],
      finalidade: "prova",
      esperado: "claude-haiku-4-5-20251001",
    },
    {
      caso: "chave API preserva a preferência anterior quando Astra não está no catálogo",
      provider: "openai",
      modelos: ["gpt-6.1-sol", "gpt-5", "gpt-4.1"],
      finalidade: "edicao",
      esperado: "gpt-4.1",
    },
    {
      caso: "assinatura preserva a preferência anterior quando Astra não está no catálogo",
      provider: "openai-assinatura",
      modelos: ["gpt-6.1-sol", "gpt-5-codex", "gpt-5"],
      finalidade: "edicao",
      esperado: "gpt-5",
    },
  ] as const)("seletor de modelo do editor — $caso", ({ provider, modelos, finalidade, esperado }) => {
    expect(escolherModeloPreferido(provider, modelos, finalidade)).toBe(esperado);
  });

  it("habilita upload de até 550 MB sem 502, rewrites de fontes/assets e extração segura sem [object Object]", async () => {
    const nextConfigSource = fs.readFileSync(
      path.join(process.cwd(), "next.config.ts"),
      "utf8",
    );
    expect(nextConfigSource).toContain('proxyClientMaxBodySize: "550mb"');
    expect(nextConfigSource).not.toContain("notifications=(self)");
    expect(nextConfigSource).toContain('source: "/editing-templates/:path*"');
    expect(nextConfigSource).toContain('source: "/fonts/:path*"');
    expect(nextConfigSource).toContain('source: "/sound-library/:path*"');
    expect(nextConfigSource).toContain('source: "/wasm/:path*"');

    const publicMediaRoute = fs.readFileSync(
      path.join(
        process.cwd(),
        "app",
        "api",
        "v1",
        "estudio",
        "public-media",
        "[token]",
        "route.ts",
      ),
      "utf8",
    );
    expect(publicMediaRoute).toContain("\\.(mp4|mov|webm|mp3|wav)");
    expect(publicMediaRoute).toContain("300_000");

    const contasIaSource = fs.readFileSync(
      path.join(process.cwd(), "lib", "estudio", "contas-ia.ts"),
      "utf8",
    );
    expect(INSTRUCAO_SISTEMA_EDITOR_VPS).toContain("add_background_audio");
    expect(contasIaSource).toContain("INSTRUCAO_SISTEMA_EDITOR_VPS");
    expect(INSTRUCAO_SISTEMA_EDITOR_VPS).toContain("ausência de voz não é falha");

    const estudioPathMod = (await import(
      pathToFileURL(
        path.join(
          process.cwd(),
          "estudio",
          "apps",
          "web",
          "src",
          "lib",
          "estudio-path.ts",
        ),
      ).href
    )) as {
      extractApiErrorMessage: (payload: unknown, fallback: string) => string;
    };

    expect(
      estudioPathMod.extractApiErrorMessage(
        {
          error: {
            code: "upstream_unavailable",
            message: "Não foi possível conectar ao serviço interno do Estúdio.",
          },
        },
        "Falha genérica.",
      ),
    ).toBe("Não foi possível conectar ao serviço interno do Estúdio.");
    expect(
      estudioPathMod.extractApiErrorMessage(
        { error: "Limite: 500 MB por vídeo." },
        "Falha genérica.",
      ),
    ).toBe("Limite: 500 MB por vídeo.");
    expect(
      estudioPathMod.extractApiErrorMessage(null, "Falha ao enviar vídeo."),
    ).toBe("Falha ao enviar vídeo.");

    // Public-media aceita token puro (Meta Graph) e sufixo .mp4/.mov/.webm/.mp3/.wav (Picsart GenAI),
    // recusando qualquer extensão ou sub-path inesperado:
    const hex64 = "a".repeat(64);
    expect(isPublicPath(`/api/v1/estudio/public-media/${hex64}`)).toBe(true);
    expect(isPublicPath(`/api/v1/estudio/public-media/${hex64}.mp4`)).toBe(true);
    expect(isPublicPath(`/api/v1/estudio/public-media/${hex64}.wav`)).toBe(true);
    expect(isPublicPath(`/api/v1/estudio/public-media/${hex64}.exe`)).toBe(false);
    expect(isPublicPath(`/api/v1/estudio/public-media/${hex64}/extra`)).toBe(false);
  });

  it("suporta edição sem voz (fundo sonoro procedural WAV 48kHz, trilhas com BPM, grade de corte) e 4K/Hermes", async () => {
    // 1. globals.css não possui mais @font-face com caminho absoluto sem prefixo:
    const globalsCss = fs.readFileSync(
      path.join(process.cwd(), "estudio", "apps", "web", "src", "app", "globals.css"),
      "utf8",
    );
    expect(globalsCss).not.toContain('url("/editing-templates/fonts/');

    // 2. Motor de música e síntese de fundo sonoro procedural:
    const musicLib = (await import(
      /* @vite-ignore */ pathToFileURL(
        path.join(
          process.cwd(),
          "estudio",
          "apps",
          "web",
          "src",
          "sounds",
          "music-library.ts",
        ),
      ).href
    )) as {
      MUSIC_TRACKS: readonly { id: string; bpm: number; url: string }[];
      SOUND_BED_PROFILES: readonly { id: string; bpm: number }[];
      resolveMusicTrack: (opts: { trackIdOrMood?: string }) => { id: string; bpm: number };
      resolveSoundBedProfile: (opts: { query?: string }) => { id: string; bpm: number };
      computeBeatGrid: (opts: { bpm: number; durationSeconds: number }) => {
        beatGridSeconds: number[];
        barGridSeconds: number[];
        suggestedCutSeconds: number[];
      };
      synthesizeProceduralSoundBed: (opts: {
        profileId: string;
        durationSeconds: number;
      }) => Promise<{
        file: File;
        bpm: number;
        durationSeconds: number;
      }>;
    };

    expect(musicLib.MUSIC_TRACKS.length).toBe(5);
    expect(musicLib.SOUND_BED_PROFILES.length).toBe(4);
    expect(musicLib.resolveMusicTrack({ trackIdOrMood: "energia" }).bpm).toBe(124);
    expect(musicLib.resolveSoundBedProfile({ query: "sobria" }).id).toBe(
      "corporate-clean",
    );
    expect(musicLib.resolveSoundBedProfile({ query: "synth" }).id).toBe(
      "cinematic-pulse",
    );
    expect(musicLib.resolveSoundBedProfile({ query: "lofi" }).id).toBe("ambient-warm");

    const grid = musicLib.computeBeatGrid({ bpm: 120, durationSeconds: 12 });
    expect(grid.beatGridSeconds.length).toBeGreaterThan(10);
    expect(grid.barGridSeconds).toContain(2);
    expect(grid.suggestedCutSeconds.every((t) => t > 0 && t < 12)).toBe(true);

    const bed = await musicLib.synthesizeProceduralSoundBed({
      profileId: "ambient-warm",
      durationSeconds: 1.5,
    });
    expect(bed.file.name).toMatch(/\.wav$/);
    // 1.5s * 48000 Hz * 2 canais * 2 bytes (PCM 16-bit) + 44 bytes header WAV = 288044 bytes
    expect(bed.file.size).toBeGreaterThan(280_000);

    // 3. Tools MCP registradas, UI sem voz, downscale 4K e Hermes headless:
    const catalogSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "estudio",
        "apps",
        "web",
        "src",
        "integrations",
        "catalog.ts",
      ),
      "utf8",
    );
    expect(catalogSource).toContain("list_music_tracks");
    expect(catalogSource).toContain("add_background_audio");

    const intakeSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "estudio",
        "apps",
        "web",
        "src",
        "operations",
        "content-intake.tsx",
      ),
      "utf8",
    );
    expect(intakeSource).toContain("Música sincronizada no ritmo");
    expect(intakeSource).toContain("Gerar fundo de som ambiente");
    expect(intakeSource).toContain("[AI_EDITA_NO_VOICE:");

    const workerSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "estudio",
        "apps",
        "web",
        "src",
        "operations",
        "worker.tsx",
      ),
      "utf8",
    );
    expect(workerSource).toContain("set_canvas");
    expect(workerSource).toContain("1920");

    const hermesSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "estudio",
        "apps",
        "web",
        "src",
        "operations",
        "hermes-picsart-runner.mjs",
      ),
      "utf8",
    );
    expect(hermesSource).toContain("ensureReelsAndSoundtrackWithFfmpeg");
    expect(hermesSource).toContain("briefing.md");
  });

  it("higieniza JSON Schemas para OpenAI/Claude, suporta cancelamento de agente na VPS e sincroniza abas no cliente CRM", () => {
    const schemaBruto = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        templateId: { type: "string" },
        brandName: { type: "string", default: "" },
        params: {
          type: "object",
          propertyNames: { type: "string", minLength: 1, maxLength: 40 },
          additionalProperties: { type: "string" },
        },
        options: {
          type: "object",
          properties: {
            pacing: { type: "string", default: "natural" },
            requiredSub: { type: "number" },
          },
          required: ["pacing", "requiredSub"],
        },
      },
      required: ["templateId", "brandName", "options"],
    };

    const limpo = limparJsonSchemaParaTool(schemaBruto);
    expect(limpo).not.toHaveProperty("$schema");
    expect(limpo.required).toEqual(["templateId", "options"]);

    const props = limpo.properties as Record<string, Record<string, unknown>>;
    expect(props.params).not.toHaveProperty("propertyNames");
    expect(props.options?.required).toEqual(["requiredSub"]);

    expect(cancelarAgenteEditorNaVps({ orgId: ORG_A, taskId: "inexistente" })).toEqual({
      ok: true,
      cancelled: false,
    });

    const clientCrmSource = fs.readFileSync(
      path.join(process.cwd(), "app", "app", "estudio", "_client.tsx"),
      "utf8",
    );
    expect(clientCrmSource).toContain("estudio:route-change");
    expect(clientCrmSource).toContain("estudio:navigate");
    expect(clientCrmSource).toContain("LIMITE_WHATSAPP_BYTES");
  });

  it("alinha o processo de edição ao padrão de agência original, auto-fit de texto em 1080x1920, filtro de [Música] no Whisper e proteção contra sobrepor cards gravados no vídeo", () => {
    expect(escolherModeloPreferido("openai", ["gpt-4.1", "gpt-5", "gpt-6-astra"], "edicao")).toBe(
      "gpt-6-astra",
    );
    expect(
      escolherModeloPreferido("openai-assinatura", ["gpt-4.1", "gpt-5"], "edicao"),
    ).toBe("gpt-5");

    const operationsSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "estudio",
        "apps",
        "web",
        "src",
        "integrations",
        "operations.ts",
      ),
      "utf8",
    );
    expect(operationsSource).toContain("stripNonSpeechMarkers");
    expect(operationsSource).toContain("registerNoSpeechTranscript");

    const measureElementSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "estudio",
        "apps",
        "web",
        "src",
        "text",
        "measure-element.ts",
      ),
      "utf8",
    );
    expect(measureElementSource).toContain("const safeMarginRatio = generatedCaption ? CAPTION_SAFE_MARGIN_RATIO : 0.06;");
    expect(measureElementSource).toContain("widestLine > maxTextWidth");

    const editorAdapterSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "estudio",
        "apps",
        "web",
        "src",
        "integrations",
        "editor-adapter.ts",
      ),
      "utf8",
    );
    expect(editorAdapterSource).toContain('fontFamily: "Montserrat"');
    expect(editorAdapterSource).toContain("fontSize: 3.4");
    expect(editorAdapterSource).toContain('"transform.positionY": -560');
    expect(editorAdapterSource).toContain('"background.enabled": args.backgroundEnabled');

    const contasIaSource = fs.readFileSync(
      path.join(process.cwd(), "lib", "estudio", "contas-ia.ts"),
      "utf8",
    );
    expect(contasIaSource).toContain("add_custom_scene");
    expect(contasIaSource).toContain("reasoning.encrypted_content");
    expect(INSTRUCAO_SISTEMA_EDITOR_VPS).toContain("evite duplicá-los ou cobri-los");
  });

  it("integra compilação multi-vídeo (até 30 vídeos) e locução ElevenLabs nos dois motores", async () => {
    const catalogSource = fs.readFileSync(
      path.join(process.cwd(), "estudio", "apps", "web", "src", "integrations", "catalog.ts"),
      "utf8",
    );
    expect(catalogSource).toContain("generate_elevenlabs_voiceover");

    const serviceSource = fs.readFileSync(
      path.join(process.cwd(), "estudio", "apps", "web", "src", "operations", "service.mjs"),
      "utf8",
    );
    expect(serviceSource).toContain("sourceAssetIds");
    expect(serviceSource).toContain("multiClipMode");
    expect(serviceSource).toContain("elevenLabs");
    expect(serviceSource).toContain(".max(30)");

    const intakeSource = fs.readFileSync(
      path.join(process.cwd(), "estudio", "apps", "web", "src", "operations", "content-intake.tsx"),
      "utf8",
    );
    expect(intakeSource).toContain("MAX_FILES = 30");
    expect(intakeSource).toContain("sourceAssetIds");
    expect(intakeSource).toContain("elevenLabs");

    const settingsSource = fs.readFileSync(
      path.join(process.cwd(), "estudio", "apps", "web", "src", "operations", "settings.tsx"),
      "utf8",
    );
    expect(settingsSource).toContain("save_elevenlabs_key");
    expect(settingsSource).toContain("list_elevenlabs_voices");
    expect(settingsSource).toContain("preview_elevenlabs_voice");

    const elevenLabsBackendSource = fs.readFileSync(
      path.join(process.cwd(), "lib", "estudio", "elevenlabs.ts"),
      "utf8",
    );
    expect(elevenLabsBackendSource).toContain("sintetizarLocucaoElevenLabsEstudio");
    expect(elevenLabsBackendSource).toContain("conectarChaveElevenLabsAoVivo");

    const internalTtsRouteSource = fs.readFileSync(
      path.join(process.cwd(), "app", "api", "internal", "estudio", "tts", "route.ts"),
      "utf8",
    );
    expect(internalTtsRouteSource).toContain("verificarCabecalhosProxyEstudio");
    expect(internalTtsRouteSource).toContain("sintetizarLocucaoElevenLabsEstudio");
  });

  it("reserva sincronamente a execução antes do primeiro await em dispararAgenteEditorNaVps e permite cancelar durante a preparação", async () => {
    const criarDeferred = <T = void>() => {
      let resolve!: (valor: T | PromiseLike<T>) => void;
      let reject!: (motivo?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    const montarAdminComLatencia = (orgId: string, barreiraCredenciais: Promise<void>) => {
      const credenciaisValidas = [
        {
          id: "cred_claude_p3",
          organization_id: orgId,
          provider: "anthropic",
          label: "Claude Produção",
          api_key_last4: "9876",
          is_active: true,
          validated_at: "2026-11-07T08:00:00.000Z",
          validation_error: null,
          models_available: ["claude-sonnet-4-6"],
          updated_at: "2026-11-07T08:00:00.000Z",
        },
        {
          id: "cred_eleven_p3",
          organization_id: orgId,
          provider: "elevenlabs",
          label: "ElevenLabs Produção",
          api_key_last4: "4321",
          is_active: true,
          validated_at: "2026-11-07T08:00:00.000Z",
          validation_error: null,
          models_available: ["voz_padrao"],
          updated_at: "2026-11-07T08:00:00.000Z",
        },
      ];

      return {
        from: (tabela: string) => {
          const filtrosEq = new Map<string, unknown>();
          const filtrosIn = new Map<string, unknown[]>();
          const resolverConsulta = async () => {
            if (tabela === "ai_provider_credentials_safe") {
              await barreiraCredenciais;
              const filtradas = credenciaisValidas.filter((item) => {
                if (
                  filtrosEq.has("organization_id") &&
                  item.organization_id !== filtrosEq.get("organization_id")
                ) {
                  return false;
                }
                if (filtrosEq.has("provider") && item.provider !== filtrosEq.get("provider")) {
                  return false;
                }
                const listaProviders = filtrosIn.get("provider");
                if (listaProviders && !listaProviders.includes(item.provider)) {
                  return false;
                }
                return true;
              });
              return { data: filtradas, error: null };
            }
            if (tabela === "organizations") {
              return { data: { id: orgId, settings: {} }, error: null };
            }
            return { data: [], error: null };
          };

          const builder = {
            select: () => builder,
            eq: (coluna: string, valor: unknown) => {
              filtrosEq.set(coluna, valor);
              return builder;
            },
            in: (coluna: string, valores: unknown[]) => {
              filtrosIn.set(coluna, valores);
              return builder;
            },
            order: () => builder,
            limit: () => builder,
            maybeSingle: () => resolverConsulta(),
            then: <TResult1 = unknown, TResult2 = never>(
              onfulfilled?: ((value: { data: unknown; error: null }) => TResult1 | PromiseLike<TResult1>) | null,
              onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
            ) => resolverConsulta().then(onfulfilled, onrejected),
          };
          return builder;
        },
      };
    };

    const espiaoFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_entrada, init) => {
      const corpo = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (corpo.action === "list") {
        return new Response(
          JSON.stringify({
            ok: true,
            tools: [
              {
                name: "finish_edit_request",
                description: "Finaliza o pedido",
                inputSchema: {
                  type: "object",
                  properties: {
                    result: { type: "string" },
                    summary: { type: "string" },
                  },
                  required: ["result", "summary"],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true, data: { closed: true } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      mocksEstudio.generateTextMock.mockReset();
      mocksEstudio.streamTextMock.mockReset();
      mocksEstudio.loadCredentialMock.mockReset();
      mocksEstudio.createAdminClientMock.mockReset();

      mocksEstudio.generateTextMock.mockResolvedValue({
        text: "Edição finalizada.",
        steps: [{}],
      });

      // 1) Dupla chamada concorrente antes da resolução da consulta/credencial inicial:
      const barreiraConsulta1 = criarDeferred<void>();
      const barreiraLoadCred1 = criarDeferred<{ apiKey: string }>();
      mocksEstudio.createAdminClientMock.mockImplementation(() =>
        montarAdminComLatencia(ORG_A, barreiraConsulta1.promise),
      );
      mocksEstudio.loadCredentialMock.mockImplementationOnce(() => barreiraLoadCred1.promise);

      const taskConcorrente = "task_reserva_sincrona_1";
      const primeiraChamada = dispararAgenteEditorNaVps({
        orgId: ORG_A,
        taskId: taskConcorrente,
        projectId: "proj_p3_1",
        mcpToken: "mcp_tok_p3_1",
        providerChoice: "claude",
      });

      const segundaChamada = await dispararAgenteEditorNaVps({
        orgId: ORG_A,
        taskId: taskConcorrente,
        projectId: "proj_p3_1",
        mcpToken: "mcp_tok_p3_1",
        providerChoice: "claude",
      });

      expect(segundaChamada).toEqual({
        ok: true,
        started: false,
        runId: expect.any(String),
        provider: "claude",
        model: "em_andamento",
      });

      barreiraConsulta1.resolve();
      barreiraLoadCred1.resolve({ apiKey: "sk-ant-chave-valida-teste" });

      const resultadoPrimeira = await primeiraChamada;
      expect(resultadoPrimeira).toEqual({
        ok: true,
        started: true,
        runId: segundaChamada.ok ? segundaChamada.runId : "",
        provider: "claude",
        model: "claude-sonnet-4-6",
      });

      cancelarAgenteEditorNaVps({ orgId: ORG_A, taskId: taskConcorrente });
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(cancelarAgenteEditorNaVps({ orgId: ORG_A, taskId: taskConcorrente })).toEqual({
        ok: true,
        cancelled: false,
      });

      // 2) Cancelamento durante a consulta assíncrona inicial (antes do primeiro await concluir):
      mocksEstudio.generateTextMock.mockClear();
      mocksEstudio.streamTextMock.mockClear();
      mocksEstudio.loadCredentialMock.mockClear();

      const barreiraConsulta2 = criarDeferred<void>();
      mocksEstudio.createAdminClientMock.mockImplementation(() =>
        montarAdminComLatencia(ORG_A, barreiraConsulta2.promise),
      );

      const taskCanceladaNaPrep = "task_cancelada_na_preparacao_2";
      const promessaEmPreparacao = dispararAgenteEditorNaVps({
        orgId: ORG_A,
        taskId: taskCanceladaNaPrep,
        projectId: "proj_p3_2",
        mcpToken: "mcp_tok_p3_2",
        providerChoice: "claude",
      });

      const respostaCancelamento = cancelarAgenteEditorNaVps({
        orgId: ORG_A,
        taskId: taskCanceladaNaPrep,
      });
      expect(respostaCancelamento).toEqual({
        ok: true,
        cancelled: true,
      });

      barreiraConsulta2.resolve();

      const desfechoCancelado = await promessaEmPreparacao;
      expect(desfechoCancelado).toEqual({
        ok: false,
        error: "Execução do agente cancelada pelo usuário.",
      });
      expect(mocksEstudio.loadCredentialMock).not.toHaveBeenCalled();
      expect(mocksEstudio.generateTextMock).not.toHaveBeenCalled();
      expect(mocksEstudio.streamTextMock).not.toHaveBeenCalled();
      expect(cancelarAgenteEditorNaVps({ orgId: ORG_A, taskId: taskCanceladaNaPrep })).toEqual({
        ok: true,
        cancelled: false,
      });
    } finally {
      espiaoFetch.mockRestore();
    }
  });

  it("cancela operações em andamento na ponte MCP do backend e na timeline do editor ao interromper a edição", async () => {
    // Parte 1 — Backend: executarFerramentaComEsperaDeOperacao envia cancel_operation ao abortar
    const chamadasPonteMcp: Array<{
      action?: unknown;
      name?: unknown;
      arguments?: Record<string, unknown>;
    }> = [];

    let sinalizouInicioPoll!: () => void;
    const entrouNoPoll = new Promise<void>((res) => {
      sinalizouInicioPoll = res;
    });

    const espiaoFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (_entrada, init) => {
      const corpo = JSON.parse(String(init?.body ?? "{}")) as {
        action?: unknown;
        name?: unknown;
        arguments?: Record<string, unknown>;
      };
      chamadasPonteMcp.push(corpo);

      if (corpo.name === "transcribe_timeline") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: { operationId: "op_tl_99", status: "running" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (corpo.name === "get_operation") {
        sinalizouInicioPoll();
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 150);
          const sinal = init?.signal;
          if (sinal?.aborted) {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
            return;
          }
          sinal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
        return new Response(
          JSON.stringify({
            ok: true,
            data: { operationId: "op_tl_99", status: "running" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (corpo.name === "cancel_operation") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: { operationId: "op_tl_99", status: "cancelled" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      const abortController = new AbortController();
      const promessaFerramenta = executarFerramentaComEsperaDeOperacao({
        orgId: ORG_A,
        projectId: "proj_cancel_op",
        mcpToken: "mcp_tok_cancel_op",
        name: "transcribe_timeline",
        args: { wordTimestamps: true },
        abortSignal: abortController.signal,
      });

      await entrouNoPoll;
      abortController.abort();

      await expect(promessaFerramenta).rejects.toThrow(
        "Execução do agente cancelada pelo usuário.",
      );

      const chamadaCancelamento = chamadasPonteMcp.find(
        (item) => item.name === "cancel_operation",
      );
      expect(chamadaCancelamento).toBeDefined();
      expect(chamadaCancelamento?.action).toBe("call");
      expect(chamadaCancelamento?.arguments).toEqual({ operationId: "op_tl_99" });
    } finally {
      espiaoFetch.mockRestore();
    }

    // Parte 2 — Frontend timeline: cancelActiveTimelineOperations aborta start, esvazia store, cancela export e fecha request
    const runtimeFrontend = criarRuntimeFrontendEstudio();
    const moduloOperations = runtimeFrontend.carregar<{
      start: (args: {
        editor: unknown;
        source: "MCP" | "local";
        kind: string;
        run: (ctx: { signal: AbortSignal }) => Promise<unknown>;
      }) => { operationId: string; status: string };
      useOperationStore: {
        getState: () => { operations: Array<{ id: string; status: string }> };
      };
      clearOperations: () => void;
    }>("integrations/operations");
    const moduloEditRequest = runtimeFrontend.carregar<{
      openEditRequest: (input: {
        taskId: string;
        projectId: string;
        brief: string;
        autoRender: boolean;
      }) => { status: string };
      noteAgentAction: (tool: string) => void;
      useEditRequestStore: {
        getState: () => {
          request: { taskId: string; status: string } | null;
        };
      };
    }>("integrations/edit-request");
    const moduloIntegrationsClient = runtimeFrontend.carregar<{
      useIntegrationStore: {
        setState: (patch: Record<string, unknown>) => void;
      };
    }>("integrations/client");
    const moduloAgentLiveEdit = runtimeFrontend.carregar<{
      cancelActiveTimelineOperations: (
        editor: { project: { cancelExport: () => void } },
        currentTaskId?: string,
      ) => void;
    }>("operations/agent-live-edit");

    const { start: startOperation, useOperationStore, clearOperations } = moduloOperations;
    const { openEditRequest, noteAgentAction, useEditRequestStore } = moduloEditRequest;
    const getEditRequestState = () =>
      useEditRequestStore.getState().request ?? { status: "closed" as const };
    const { cancelActiveTimelineOperations } = moduloAgentLiveEdit;

    clearOperations();
    moduloIntegrationsClient.useIntegrationStore.setState({
      connection: {
        sessionId: "11111111-2222-4333-8444-999999999999",
        controlToken: "ctrl_tok",
        mcpToken: "mcp_tok",
        nodePath: "node",
        scriptPath: "bridge.mjs",
      },
      settings: { allowEdits: true, shareFramesWithAgents: false },
    });

    const cancelExport = vi.fn();
    const editorFalso = {
      project: {
        cancelExport,
        getActive: () => ({ metadata: { id: "proj_1" }, settings: {} }),
        getActiveOrNull: () => ({ metadata: { id: "proj_1" }, settings: {} }),
      },
      scenes: {
        getActiveScene: () => ({
          id: "scene_1",
          tracks: { main: { id: "main", elements: [] }, overlay: [], audio: [] },
          bookmarks: [],
        }),
        getActiveSceneOrNull: () => ({ id: "scene_1" }),
      },
    };

    let sinalCapturado: AbortSignal | undefined;
    startOperation({
      editor: editorFalso,
      source: "MCP",
      kind: "Transcrição",
      run: ({ signal }) => {
        sinalCapturado = signal;
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      },
    });

    expect(sinalCapturado).toBeDefined();
    expect(sinalCapturado?.aborted).toBe(false);
    expect(useOperationStore.getState().operations).toHaveLength(1);

    openEditRequest({
      taskId: "task_tl_1",
      projectId: "proj_1",
      brief: "Teste",
      autoRender: false,
    });
    noteAgentAction("transcribe_timeline");
    expect(getEditRequestState().status).toBe("working");

    cancelActiveTimelineOperations({ project: { cancelExport } as never }, "task_tl_1");

    expect(sinalCapturado?.aborted).toBe(true);
    expect(useOperationStore.getState().operations).toEqual([]);
    expect(cancelExport).toHaveBeenCalledTimes(1);
    expect(getEditRequestState().status).not.toBe("working");
    expect(getEditRequestState().status).not.toBe("waiting");
    expect(getEditRequestState().status).not.toBe("pending");
    expect(useEditRequestStore.getState().request).toBeNull();
  });

  it("hidrata o modelo salvo da ElevenLabs (eleven_flash_v2_5) e preserva a escolha ao trocar apenas a voz", () => {
    const runtimeFrontend = criarRuntimeFrontendEstudio();
    const {
      DEFAULT_ELEVENLABS_MODEL_ID,
      resolveEffectiveElevenLabsModelId,
      syncElevenLabsModelSelection,
      buildElevenLabsSettingsSavePayload,
    } = runtimeFrontend.carregar<{
      DEFAULT_ELEVENLABS_MODEL_ID: string;
      resolveEffectiveElevenLabsModelId: (
        selectedModelId: string,
        persistedModelId?: string | null,
      ) => string;
      syncElevenLabsModelSelection: (
        currentSelection: string,
        lastSyncedServerModel: string | null,
        incomingServerModel?: string | null,
      ) => { nextSelection: string; nextSyncedServerModel: string | null };
      buildElevenLabsSettingsSavePayload: (params: {
        voiceId?: string;
        voiceName?: string;
        explicitModelId?: string;
        selectedModelId?: string;
        persistedModelId?: string | null;
      }) => {
        action: "save_elevenlabs_settings";
        voiceId?: string;
        voiceName?: string;
        modelId?: string;
      };
    }>("operations/settings");

    expect(DEFAULT_ELEVENLABS_MODEL_ID).toBe("eleven_multilingual_v2");

    const sincronizado = syncElevenLabsModelSelection("", null, "eleven_flash_v2_5");
    expect(sincronizado.nextSelection).toBe("eleven_flash_v2_5");
    expect(sincronizado.nextSelection).not.toBe(DEFAULT_ELEVENLABS_MODEL_ID);
    expect(sincronizado.nextSyncedServerModel).toBe("eleven_flash_v2_5");
    expect(resolveEffectiveElevenLabsModelId("", "eleven_flash_v2_5")).toBe(
      "eleven_flash_v2_5",
    );

    const payloadAposHidratacao = buildElevenLabsSettingsSavePayload({
      voiceId: "voz_nova",
      voiceName: "Voz Nova",
      selectedModelId: "eleven_flash_v2_5",
      persistedModelId: "eleven_flash_v2_5",
    });
    expect(payloadAposHidratacao).toEqual({
      action: "save_elevenlabs_settings",
      voiceId: "voz_nova",
      voiceName: "Voz Nova",
      modelId: "eleven_flash_v2_5",
    });
    expect(payloadAposHidratacao.modelId).not.toBe("eleven_multilingual_v2");

    const payloadAntesDaHidratacao = buildElevenLabsSettingsSavePayload({
      voiceId: "voz_nova",
      voiceName: "Voz Nova",
      selectedModelId: "",
      persistedModelId: "eleven_flash_v2_5",
    });
    expect(payloadAntesDaHidratacao).toEqual({
      action: "save_elevenlabs_settings",
      voiceId: "voz_nova",
      voiceName: "Voz Nova",
      modelId: "eleven_flash_v2_5",
    });
    expect(payloadAntesDaHidratacao.modelId).not.toBe("eleven_multilingual_v2");
  });

  it("atualiza os cartões de conexão quando chega diagnóstico mais recente após Verificar conexões", async () => {
    type DiagnosticoMotores = {
      localVps: {
        claudeInstalled: boolean;
        codexInstalled: boolean;
        autoDispatch: boolean;
        preferredProvider: "claude" | "openai";
        activeRuns: number;
      };
      hermesPicsart: {
        enabled: boolean;
        checkedAt: string;
        transport: "ssh-cli" | "cli" | "http" | "unconfigured";
        bindingStatus: "bound" | "local" | "unconfigured" | "invalid";
        hermesReachable: boolean;
        hermesMode: "http" | "cli" | "unconfigured";
        hermesVersion: string | null;
        hermesDetail: string;
        openai: {
          status: "authenticated" | "unauthenticated" | "unverified" | "unconfigured";
          authenticated: boolean;
          catalogVerified: boolean;
          provider: string | null;
          model: string | null;
          modelAvailable: boolean | null;
          detail: string;
        };
        picsart: {
          status: "connected" | "unavailable" | "unverified" | "unconfigured";
          configuredServers: string[];
          connectedServers: string[];
          toolsCount: number;
          detail: string;
        };
        picsartSkillsCount: number;
        picsartScriptsCount: number;
        picsartAuthenticated: boolean;
        picsartAuthSource: "vault" | "cli_credentials" | "env" | "hermes_mcp" | "none";
        picsartMcpUrl: string;
        maxCreditsPerVideo: number;
        runnerActive: boolean;
      };
    };

    const runtimeFrontend = criarRuntimeFrontendEstudio();
    const { resolveActiveEnginesDiagnostics } = runtimeFrontend.carregar<{
      resolveActiveEnginesDiagnostics: (
        snapshotEngines: DiagnosticoMotores | null | undefined,
        manualOverride: DiagnosticoMotores | null | undefined,
        baselineSnapshotAtOverride?: DiagnosticoMotores | null,
      ) => DiagnosticoMotores | null;
    }>("operations/settings");

    const manualGreen: DiagnosticoMotores = {
      localVps: {
        claudeInstalled: true,
        codexInstalled: true,
        autoDispatch: true,
        preferredProvider: "openai",
        activeRuns: 0,
      },
      hermesPicsart: {
        enabled: true,
        checkedAt: "2026-11-07T08:00:00.000Z",
        transport: "ssh-cli",
        bindingStatus: "bound",
        hermesReachable: true,
        hermesMode: "cli",
        hermesVersion: "1.4.0",
        hermesDetail: "Hermes ativo na VPS.",
        openai: {
          status: "authenticated",
          authenticated: true,
          catalogVerified: true,
          provider: "openai",
          model: "gpt-5",
          modelAvailable: true,
          detail: "Conta OpenAI autenticada.",
        },
        picsart: {
          status: "connected",
          configuredServers: ["picsart"],
          connectedServers: ["picsart"],
          toolsCount: 14,
          detail: "MCP Picsart conectado.",
        },
        picsartSkillsCount: 58,
        picsartScriptsCount: 12,
        picsartAuthenticated: true,
        picsartAuthSource: "hermes_mcp",
        picsartMcpUrl: "https://mcp.picsart.example",
        maxCreditsPerVideo: 25,
        runnerActive: false,
      },
    };

    const olderSnapshot: DiagnosticoMotores = {
      ...manualGreen,
      hermesPicsart: {
        ...manualGreen.hermesPicsart,
        checkedAt: "2026-11-07T07:59:00.000Z",
      },
    };

    const newerFailingSnapshot: DiagnosticoMotores = {
      ...manualGreen,
      hermesPicsart: {
        ...manualGreen.hermesPicsart,
        checkedAt: "2026-11-07T08:01:00.000Z",
        hermesReachable: false,
        hermesDetail: "Hermes inacessível na VPS.",
        picsart: {
          ...manualGreen.hermesPicsart.picsart,
          status: "unavailable",
          connectedServers: [],
          toolsCount: 0,
          detail: "MCP Picsart indisponível.",
        },
      },
    };

    expect(resolveActiveEnginesDiagnostics(olderSnapshot, manualGreen)).toBe(manualGreen);

    const diagnosticoAtualizado = resolveActiveEnginesDiagnostics(
      newerFailingSnapshot,
      manualGreen,
    );
    expect(diagnosticoAtualizado).toBe(newerFailingSnapshot);
    expect(diagnosticoAtualizado?.hermesPicsart.hermesReachable).toBe(false);
    expect(diagnosticoAtualizado?.hermesPicsart.picsart.status).toBe("unavailable");
  });
});
