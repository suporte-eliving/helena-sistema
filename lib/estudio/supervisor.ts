import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { logger } from "@/lib/logger";

import {
  basePublicaDeMidiaDoEstudio,
  segredoDoProxyEstudio,
  urlInternaDoEstudio,
} from "./assinatura-proxy";

export interface EstadoDoServicoEstudio {
  online: boolean;
  mode: "external" | "local_managed" | "offline";
  internalUrl: string;
  detail: string;
}

interface SupervisorGlobal {
  child: ChildProcess | null;
  starting: Promise<EstadoDoServicoEstudio> | null;
}

const holder = globalThis as typeof globalThis & {
  __estudioSupervisor?: SupervisorGlobal;
};

const supervisor: SupervisorGlobal = (holder.__estudioSupervisor ??= {
  child: null,
  starting: null,
});

type SaudeEstudio = "pronto" | "nao_pronto" | "sem_resposta";

async function sondarSaude(baseUrl: string, timeoutMs = 1800): Promise<SaudeEstudio> {
  try {
    const resposta = await fetch(`${baseUrl}/api/v1/estudio/ui/api/health`, {
      method: "GET",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const pronto = resposta.ok &&
      resposta.headers.get("x-estudio-mode") === "erp" &&
      resposta.headers.get("x-ai-edita-storage") === "sqlite";
    await resposta.body?.cancel().catch(() => {});
    return pronto ? "pronto" : "nao_pronto";
  } catch {
    return "sem_resposta";
  }
}

function resolverEntradaLocalDoEstudio(porta: string): {
  cwd: string;
  cmd: string;
  args: string[];
} | null {
  const raiz = process.cwd();
  const webDir = path.join(raiz, "estudio", "apps", "web");
  const nextBin = path.join(webDir, "node_modules", "next", "dist", "bin", "next");
  if (
    fs.existsSync(nextBin) &&
    fs.existsSync(path.join(webDir, ".next", "BUILD_ID")) &&
    fs.existsSync(path.join(webDir, ".next", "static")) &&
    fs.existsSync(path.join(webDir, "public"))
  ) {
    return {
      cwd: webDir,
      cmd: process.execPath,
      args: [nextBin, "start", "-p", porta, "-H", "127.0.0.1"],
    };
  }
  const serverStandalone = path.join(
    webDir,
    ".next",
    "standalone",
    "apps",
    "web",
    "server.js",
  );
  const standaloneDir = path.dirname(serverStandalone);
  if (
    fs.existsSync(serverStandalone) &&
    fs.existsSync(path.join(standaloneDir, ".next", "static")) &&
    fs.existsSync(path.join(standaloneDir, "public"))
  ) {
    return {
      cwd: standaloneDir,
      cmd: process.execPath,
      args: [serverStandalone],
    };
  }
  return null;
}

function estadoDoEstudio(internalUrl: string, saude: SaudeEstudio): EstadoDoServicoEstudio {
  if (saude === "pronto") {
    return {
      online: true,
      mode: supervisor.child ? "local_managed" : "external",
      internalUrl,
      detail: "Serviço do Estúdio ativo e respondendo.",
    };
  }
  return {
    online: false,
    mode: "offline",
    internalUrl,
    detail: saude === "nao_pronto"
      ? "O endereço interno respondeu, mas não confirmou o Estúdio integrado com SQLite. Verifique o serviço e a configuração."
      : "Serviço do Estúdio ainda não está respondendo.",
  };
}

export async function consultarEstadoDoEstudio(): Promise<EstadoDoServicoEstudio> {
  const internalUrl = urlInternaDoEstudio();
  return estadoDoEstudio(internalUrl, await sondarSaude(internalUrl));
}

async function iniciarEstudioLocal(internalUrl: string): Promise<EstadoDoServicoEstudio> {
  const offline = (detail: string): EstadoDoServicoEstudio => ({
    online: false,
    mode: "offline",
    internalUrl,
    detail,
  });
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(internalUrl);
  } catch {
    return offline("ESTUDIO_INTERNAL_URL inválida.");
  }

  const ehLocal = parsedUrl.protocol === "http:" &&
    (parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost");
  if (!ehLocal) {
    return offline("Aguardando contêiner interno do Estúdio responder na rede da VPS.");
  }

  const porta = parsedUrl.port || "80";
  const entrada = resolverEntradaLocalDoEstudio(porta);
  if (!entrada) {
    return offline("Build local do Estúdio ausente ou incompleto. Confira o build e o empacotamento de .next/static e public, ou use o contêiner do Estúdio.");
  }

  const dadosDir = path.join(process.cwd(), "estudio", ".data");
  let child: ChildProcess;
  try {
    fs.mkdirSync(dadosDir, { recursive: true });
    child = spawn(entrada.cmd, entrada.args, {
      cwd: entrada.cwd,
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
      env: {
        ...process.env,
        NODE_ENV: "production",
        PORT: porta,
        HOSTNAME: "127.0.0.1",
        AI_EDITA_PORT: porta,
        AI_EDITA_DATA_DIR: dadosDir,
        AI_EDITA_REPO_ROOT: path.join(process.cwd(), "estudio"),
        AI_EDITA_LOCAL_MODE: "1",
        NEXT_PUBLIC_AI_EDITA_LOCAL_MODE: "1",
        NEXT_PUBLIC_ESTUDIO_BASE_PATH: "/api/v1/estudio/ui",
        ESTUDIO_PROXY_SECRET: segredoDoProxyEstudio(),
        ESTUDIO_REQUIRE_PROXY_SIG: "1",
        ESTUDIO_PUBLIC_MEDIA_BASE_URL: basePublicaDeMidiaDoEstudio(),
      },
    });
  } catch (erro) {
    logger.warn("estudio: falha ao preparar a inicialização local", {
      tipo: erro instanceof Error ? erro.name : "unknown",
    });
    return offline("Não foi possível preparar a inicialização local do Estúdio.");
  }

  supervisor.child = child;
  child.once("error", (erro: NodeJS.ErrnoException) => {
    if (supervisor.child === child) supervisor.child = null;
    logger.warn("estudio: erro ao iniciar processo gerenciado", { code: erro.code });
  });
  child.once("exit", (code, signal) => {
    if (supervisor.child === child) supervisor.child = null;
    logger.warn("estudio: processo gerenciado encerrou", { code, signal });
  });
  const errosRegistrados = new Set<string>();
  child.stderr?.on("data", (chunk: Buffer) => {
    // Keep raw child output out of CRM logs; it may contain credentials or filenames.
    const code = /\b(EADDRINUSE|EACCES|ENOENT|EPERM|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_DLOPEN_FAILED|ERR_SQLITE_ERROR)\b/
      .exec(chunk.toString("utf8"))?.[0] ?? "stderr";
    if (errosRegistrados.has(code)) return;
    errosRegistrados.add(code);
    logger.warn("estudio: processo gerenciado escreveu em stderr", { code });
  });

  let saude: SaudeEstudio = "sem_resposta";
  for (let tentativa = 0; tentativa < 20; tentativa++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (supervisor.child !== child) {
      return offline("O processo local do Estúdio encerrou antes de ficar pronto. Consulte os logs do CRM.");
    }
    saude = await sondarSaude(internalUrl, 1200);
    if (saude === "pronto") {
      logger.info("estudio: processo local iniciado sob demanda", { porta });
      return estadoDoEstudio(internalUrl, saude);
    }
  }

  return saude === "nao_pronto"
    ? estadoDoEstudio(internalUrl, saude)
    : offline("O processo local do Estúdio ainda não confirmou prontidão. Consulte os logs do CRM.");
}

export async function garantirEstudioRodando(): Promise<EstadoDoServicoEstudio> {
  if (supervisor.starting) return supervisor.starting;
  const internalUrl = urlInternaDoEstudio();
  const saude = await sondarSaude(internalUrl);
  if (supervisor.starting) return supervisor.starting;
  if (saude !== "sem_resposta" || supervisor.child) {
    return estadoDoEstudio(internalUrl, saude);
  }

  const inicio = iniciarEstudioLocal(internalUrl);
  supervisor.starting = inicio;
  try {
    return await inicio;
  } finally {
    supervisor.starting = null;
  }
}
