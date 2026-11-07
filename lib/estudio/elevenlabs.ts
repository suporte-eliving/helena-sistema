import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { generateText, streamText } from "ai";

import { registrarCustoDeVoz } from "@/lib/agent-engine/edge/crm/send-voice";
import { resolveOrgLlmConfig } from "@/lib/agent-engine/edge/llm/credentials";
import { createDefaultRegistry } from "@/lib/agent-engine/edge/llm/providers";
import {
  aplicarOrcamento,
  LlmBudgetExceededError,
  llmEdgeConfigFromEnv,
} from "@/lib/agent-engine/edge/llm/run-model-call";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { loadEnv } from "@/lib/agent-engine/env";
import { guardarCredencial, rotacionarCredencial } from "@/lib/ai/credenciais/guardar";
import { lerLoginCodexRenovandoSeProxima } from "@/lib/ai/credenciais/login-codex";
import { loadCredential, type LoadedCredential } from "@/lib/ai/credentials";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { validateProviderKey } from "@/lib/ai/provider-validators";
import { sintetizarVoz } from "@/lib/ai/voz/sintetizar";
import { audit } from "@/lib/audit";
import { chaveDeOrcamentoDaInstalacao } from "@/lib/instalacao/comportamento";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const MODELOS_ELEVENLABS_ESTUDIO = [
  "eleven_multilingual_v2",
  "eleven_flash_v2_5",
  "eleven_turbo_v2_5",
] as const;

export type ModeloElevenLabsEstudio = (typeof MODELOS_ELEVENLABS_ESTUDIO)[number];

export const MODELO_PADRAO_ELEVENLABS_ESTUDIO: ModeloElevenLabsEstudio =
  "eleven_multilingual_v2";

const ESTABILIDADE_PADRAO = 0.5;
const SIMILARIDADE_PADRAO = 0.75;
const TIMEOUT_VOZES_MS = 10_000;
const TIMEOUT_ROTEIRO_LLM_MS = 15_000;
const TTL_CACHE_MATON_MS = 45_000;
const TIMEOUT_MATON_STATUS_MS = 22_000;
const TIMEOUT_MATON_TTS_MS = 50_000;
const LIMITE_STDOUT_MATON_STATUS_BYTES = 256 * 1024;
const LIMITE_STDOUT_MATON_TTS_BYTES = 16 * 1024 * 1024;
const LIMITE_ARQUIVO_BINDINGS_BYTES = 256 * 1024;

const REGEX_UUID_ORGANIZACAO =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CATEGORIAS_VOZ_CUSTOMIZADA = new Set([
  "professional",
  "cloned",
  "generated",
  "custom",
]);

const CHAVES_ENV_SISTEMA_HERMES = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "USERPROFILE",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "TEMP",
  "TMP",
  "TMPDIR",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "USERNAME",
  "USERDOMAIN",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "LANG",
  "LC_ALL",
  "TERM",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
]);

export interface StatusElevenLabsEstudio {
  connected: boolean;
  source?: "crm_vault" | "hermes_maton" | "none";
  credentialId: string | null;
  accountLabel: string | null;
  last4: string | null;
  validatedAt: string | null;
  voicesCount: number;
  defaultVoiceId: string | null;
  defaultVoiceName: string | null;
  defaultModelId: string;
  stability: number;
  similarityBoost: number;
  tier?: string | null;
  subscriptionStatus?: string | null;
  characterCount?: number | null;
  characterLimit?: number | null;
  billingWarning?: string | null;
  lastError: string | null;
}

export interface ElevenLabsVoiceOption {
  voiceId: string;
  name: string;
  category: string | null;
  previewUrl: string | null;
  labels: Record<string, string>;
}

export interface VinculoHermesOrganizacao {
  orgId: string;
  command: string;
  args: string[];
  transport: "cli" | "ssh-cli";
  env: Record<string, string>;
}

export interface StatusMatonElevenLabsHermes {
  connected: boolean;
  checkedAt?: string | null;
  source?: "hermes_maton";
  tier?: string | null;
  subscriptionStatus?: string | null;
  characterCount?: number | null;
  characterLimit?: number | null;
  billingWarning?: string | null;
  voicesCount: number;
  voices: ElevenLabsVoiceOption[];
}

export type ExecutorProcessoHermesFn = (params: {
  vinculo: VinculoHermesOrganizacao;
  extraArgs: string[];
  stdinJson?: string;
  timeoutMs: number;
  maxStdoutBytes: number;
}) => Promise<{ exitCode: number | null; stdout: string }>;

const estadoGlobalMaton = globalThis as typeof globalThis & {
  __estudioMatonElevenLabsCache?: Map<
    string,
    { expiresAtMs: number; value: StatusMatonElevenLabsHermes }
  >;
  __estudioMatonElevenLabsInFlight?: Map<string, Promise<StatusMatonElevenLabsHermes>>;
  __estudioHermesProcessExecutorOverride?: ExecutorProcessoHermesFn | null;
};

const cacheMatonElevenLabs = (estadoGlobalMaton.__estudioMatonElevenLabsCache ??= new Map<
  string,
  { expiresAtMs: number; value: StatusMatonElevenLabsHermes }
>());

const promessasMatonEmVoo = (estadoGlobalMaton.__estudioMatonElevenLabsInFlight ??=
  new Map<string, Promise<StatusMatonElevenLabsHermes>>());

interface CredencialElevenLabsSafeRow {
  id: string;
  organization_id: string;
  provider: string;
  label: string;
  api_key_last4: string;
  is_active: boolean;
  validated_at: string | null;
  validation_error: string | null;
  models_available: string[] | null;
  updated_at: string;
}

interface PreferenciasVozNormalizadas {
  voice_id: string | null;
  voice_name: string | null;
  model_id: string;
  stability: number;
  similarity_boost: number;
}

function ehObjetoPlano(valor: unknown): valor is Record<string, unknown> {
  return Boolean(valor && typeof valor === "object" && !Array.isArray(valor));
}

function limitarZeroUm(valor: unknown, padrao: number): number {
  if (typeof valor !== "number" || !Number.isFinite(valor)) return padrao;
  return Math.max(0, Math.min(1, valor));
}

function extrairPreferenciasVoz(settingsBruto: unknown): PreferenciasVozNormalizadas {
  const settings = ehObjetoPlano(settingsBruto) ? settingsBruto : {};
  const voz = ehObjetoPlano(settings.voz) ? settings.voz : {};

  const voiceId =
    typeof voz.voice_id === "string" && voz.voice_id.trim().length > 0
      ? voz.voice_id.trim()
      : null;
  const voiceName =
    typeof voz.voice_name === "string" && voz.voice_name.trim().length > 0
      ? voz.voice_name.trim()
      : null;
  const modelId =
    typeof voz.model_id === "string" && voz.model_id.trim().length > 0
      ? voz.model_id.trim()
      : MODELO_PADRAO_ELEVENLABS_ESTUDIO;

  return {
    voice_id: voiceId,
    voice_name: voiceName,
    model_id: modelId,
    stability: limitarZeroUm(voz.stability, ESTABILIDADE_PADRAO),
    similarity_boost: limitarZeroUm(voz.similarity_boost, SIMILARIDADE_PADRAO),
  };
}

function normalizarLabelsDeVoz(labelsBruto: unknown): Record<string, string> {
  if (!ehObjetoPlano(labelsBruto)) return {};
  const resultado: Record<string, string> = {};
  for (const [chave, valor] of Object.entries(labelsBruto)) {
    if (typeof valor === "string" && chave.trim().length > 0 && valor.trim().length > 0) {
      resultado[chave.trim()] = valor.trim();
    }
  }
  return resultado;
}

function vozEhPortugues(voz: ElevenLabsVoiceOption): boolean {
  const idioma = (voz.labels.language ?? "").trim().toLowerCase();
  const sotaque = (voz.labels.accent ?? "").trim().toLowerCase();
  return (
    idioma.startsWith("pt") ||
    sotaque.includes("brazil") ||
    sotaque.includes("portug")
  );
}

function calcularRankDeVoz(voz: ElevenLabsVoiceOption): number {
  const categoria = (voz.category ?? "").trim().toLowerCase();
  const ehCustomizada = CATEGORIAS_VOZ_CUSTOMIZADA.has(categoria);
  const ehPt = vozEhPortugues(voz);

  if (ehCustomizada && ehPt) return 0;
  if (ehCustomizada) return 1;
  if (categoria === "premade" && ehPt) return 2;
  return 3;
}

export function ordenarVozesElevenLabs(
  voices: ElevenLabsVoiceOption[],
): ElevenLabsVoiceOption[] {
  return [...voices].sort((a, b) => {
    const diffRank = calcularRankDeVoz(a) - calcularRankDeVoz(b);
    if (diffRank !== 0) return diffRank;
    const diffNome = a.name.localeCompare(b.name, "pt-BR");
    if (diffNome !== 0) return diffNome;
    return a.voiceId.localeCompare(b.voiceId);
  });
}

export function definirExecutorHermesParaTeste(
  executor: ExecutorProcessoHermesFn | null,
): void {
  estadoGlobalMaton.__estudioHermesProcessExecutorOverride = executor;
}

export function limparCacheMatonElevenLabsParaTeste(): void {
  cacheMatonElevenLabs.clear();
  promessasMatonEmVoo.clear();
}

export function resolverCandidatosArquivoBindingsHermes(
  envFonte: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): string[] {
  const candidatos: string[] = [];

  const dataDirExplicito = envFonte.AI_EDITA_DATA_DIR?.trim();
  if (dataDirExplicito) {
    candidatos.push(path.join(path.resolve(dataDirExplicito), "runtime-bindings.json"));
  }

  const raizesRepo: string[] = [];
  const repoRootExplicito = envFonte.AI_EDITA_REPO_ROOT?.trim();
  if (repoRootExplicito) {
    raizesRepo.push(path.resolve(repoRootExplicito));
  }
  if (cwd.replaceAll("\\", "/").endsWith("/apps/web")) {
    raizesRepo.push(path.resolve(cwd, "../.."));
  }
  raizesRepo.push(path.join(cwd, "estudio"));
  raizesRepo.push(cwd);

  for (const raiz of raizesRepo) {
    candidatos.push(path.join(raiz, ".ai-edita", "runtime-bindings.json"));
    candidatos.push(path.join(raiz, ".estudio-data", "runtime-bindings.json"));
    candidatos.push(path.join(raiz, ".data", "runtime-bindings.json"));
  }

  return [...new Set(candidatos)];
}

export function resolverVinculoHermesDaOrganizacao(
  orgId: string,
  opcoes?: {
    env?: Record<string, string | undefined>;
    bindingsFiles?: readonly string[];
  },
): VinculoHermesOrganizacao | null {
  if (typeof orgId !== "string" || !REGEX_UUID_ORGANIZACAO.test(orgId)) {
    return null;
  }

  const envFonte: Record<string, string | undefined> = opcoes?.env ?? process.env;
  let bindingsBruto: unknown = null;

  try {
    const configuradoViaEnv = envFonte.ESTUDIO_HERMES_RUNTIME_BINDINGS?.trim();
    if (configuradoViaEnv) {
      bindingsBruto = JSON.parse(configuradoViaEnv);
    } else {
      const candidatos = opcoes?.bindingsFiles ?? resolverCandidatosArquivoBindingsHermes(envFonte);
      for (const caminho of candidatos) {
        if (!caminho || !fs.existsSync(caminho)) continue;
        const stat = fs.statSync(caminho);
        if (!stat.isFile() || stat.size > LIMITE_ARQUIVO_BINDINGS_BYTES) {
          return null;
        }
        bindingsBruto = JSON.parse(fs.readFileSync(caminho, "utf8"));
        break;
      }
    }
  } catch {
    return null;
  }

  if (!ehObjetoPlano(bindingsBruto)) {
    return null;
  }

  const chaveResolvida = Object.hasOwn(bindingsBruto, orgId)
    ? orgId
    : Object.hasOwn(bindingsBruto, orgId.toLowerCase())
      ? orgId.toLowerCase()
      : null;

  if (!chaveResolvida) {
    return null;
  }

  const entry = bindingsBruto[chaveResolvida];
  if (!ehObjetoPlano(entry)) {
    return null;
  }

  if (
    typeof entry.command !== "string" ||
    entry.command.trim().length === 0 ||
    /[\r\n\0]/.test(entry.command)
  ) {
    return null;
  }

  if (entry.transport !== "cli" && entry.transport !== "ssh-cli") {
    return null;
  }

  const listaArgs = entry.args === undefined ? [] : entry.args;
  if (
    !Array.isArray(listaArgs) ||
    listaArgs.length > 32 ||
    listaArgs.some(
      (arg) => typeof arg !== "string" || arg.length > 2048 || /[\r\n\0]/.test(arg),
    )
  ) {
    return null;
  }

  const envFiltrado: Record<string, string> = {};
  for (const [chave, valor] of Object.entries(envFonte)) {
    if (typeof valor === "string" && CHAVES_ENV_SISTEMA_HERMES.has(chave.toUpperCase())) {
      envFiltrado[chave] = valor;
    }
  }

  return {
    orgId: chaveResolvida,
    command: entry.command.trim(),
    args: [...listaArgs],
    transport: entry.transport,
    env: envFiltrado,
  };
}

function executarProcessoHermesPadrao(params: {
  vinculo: VinculoHermesOrganizacao;
  extraArgs: string[];
  stdinJson?: string;
  timeoutMs: number;
  maxStdoutBytes: number;
}): Promise<{ exitCode: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const temStdin = typeof params.stdinJson === "string";
    const child = spawn(
      params.vinculo.command,
      [...params.vinculo.args, ...params.extraArgs],
      {
        env: params.vinculo.env as unknown as NodeJS.ProcessEnv,
        windowsHide: true,
        shell: false,
        stdio: temStdin ? ["pipe", "pipe", "ignore"] : ["ignore", "pipe", "ignore"],
      },
    );

    const pedacosStdout: Buffer[] = [];
    let bytesRecebidos = 0;
    let finalizado = false;

    const concluir = (
      erro: Error | null,
      resultado?: { exitCode: number | null; stdout: string },
    ) => {
      if (finalizado) return;
      finalizado = true;
      clearTimeout(temporizador);
      if (erro) {
        reject(erro);
      } else {
        resolve(resultado ?? { exitCode: null, stdout: "" });
      }
    };

    const temporizador = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Ignora falha ao encerrar processo já finalizado.
      }
      concluir(new Error("hermes_timeout"));
    }, params.timeoutMs);

    child.stdout?.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      bytesRecebidos += buf.byteLength;
      if (bytesRecebidos > params.maxStdoutBytes) {
        try {
          child.kill();
        } catch {
          // Ignora falha ao encerrar processo.
        }
        concluir(new Error("hermes_stdout_overflow"));
        return;
      }
      pedacosStdout.push(buf);
    });

    child.once("error", () => {
      concluir(new Error("hermes_spawn_error"));
    });

    child.once("close", (code) => {
      const stdout = Buffer.concat(pedacosStdout).toString("utf8");
      concluir(null, { exitCode: code, stdout });
    });

    if (temStdin && child.stdin) {
      child.stdin.on("error", () => {
        // Evita erro EPIPE não tratado se o processo encerrar antes do fim da escrita.
      });
      try {
        child.stdin.end(`${params.stdinJson}\n`, "utf8");
      } catch {
        // O evento close/error resolverá a promessa.
      }
    }
  });
}

function executarProcessoHermes(params: {
  vinculo: VinculoHermesOrganizacao;
  extraArgs: string[];
  stdinJson?: string;
  timeoutMs: number;
  maxStdoutBytes: number;
}): Promise<{ exitCode: number | null; stdout: string }> {
  const override = estadoGlobalMaton.__estudioHermesProcessExecutorOverride;
  if (override) {
    return override(params);
  }
  return executarProcessoHermesPadrao(params);
}

function normalizarVozesMaton(listaBruta: unknown): ElevenLabsVoiceOption[] {
  if (!Array.isArray(listaBruta)) return [];
  const vozes: ElevenLabsVoiceOption[] = [];

  for (const item of listaBruta) {
    if (!ehObjetoPlano(item)) continue;
    const voiceIdBruto =
      typeof item.voiceId === "string"
        ? item.voiceId
        : typeof item.voice_id === "string"
          ? item.voice_id
          : "";
    const voiceId = voiceIdBruto.trim();
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!voiceId || !name) continue;

    const previewBruto =
      typeof item.previewUrl === "string"
        ? item.previewUrl
        : typeof item.preview_url === "string"
          ? item.preview_url
          : "";

    vozes.push({
      voiceId,
      name,
      category:
        typeof item.category === "string" && item.category.trim().length > 0
          ? item.category.trim()
          : null,
      previewUrl: previewBruto.trim().length > 0 ? previewBruto.trim() : null,
      labels: normalizarLabelsDeVoz(item.labels),
    });
  }

  return ordenarVozesElevenLabs(vozes);
}

export async function consultarMatonElevenLabsViaHermes(
  orgId: string,
  opcoes?: { force?: boolean },
): Promise<StatusMatonElevenLabsHermes> {
  const desconectado: StatusMatonElevenLabsHermes = {
    connected: false,
    voices: [],
    voicesCount: 0,
  };

  const vinculo = resolverVinculoHermesDaOrganizacao(orgId);
  if (!vinculo) {
    return desconectado;
  }

  const chaveOrg = vinculo.orgId;
  const forcar = opcoes?.force === true;

  if (!forcar) {
    const emCache = cacheMatonElevenLabs.get(chaveOrg);
    if (emCache && Date.now() < emCache.expiresAtMs) {
      return emCache.value;
    }

    const emVoo = promessasMatonEmVoo.get(chaveOrg);
    if (emVoo) {
      return emVoo;
    }
  }

  const consulta = (async (): Promise<StatusMatonElevenLabsHermes> => {
    try {
      const execucao = await executarProcessoHermes({
        vinculo,
        extraArgs: [
          "--estudio-maton-elevenlabs-status",
          "--organization-id",
          chaveOrg,
        ],
        timeoutMs: TIMEOUT_MATON_STATUS_MS,
        maxStdoutBytes: LIMITE_STDOUT_MATON_STATUS_BYTES,
      });

      const textoStdout = execucao.stdout.trim();
      if (!textoStdout) {
        return desconectado;
      }

      const parsed = JSON.parse(textoStdout) as unknown;
      if (
        !ehObjetoPlano(parsed) ||
        parsed.schemaVersion !== 1 ||
        parsed.organizationId !== chaveOrg
      ) {
        return desconectado;
      }

      if (parsed.connected !== true) {
        cacheMatonElevenLabs.set(chaveOrg, {
          expiresAtMs: Date.now() + TTL_CACHE_MATON_MS,
          value: desconectado,
        });
        return desconectado;
      }

      const voices = normalizarVozesMaton(parsed.voices);
      const voicesCount =
        typeof parsed.voicesCount === "number" &&
        Number.isFinite(parsed.voicesCount) &&
        parsed.voicesCount >= 0
          ? Math.max(Math.trunc(parsed.voicesCount), voices.length)
          : voices.length;

      const statusConectado: StatusMatonElevenLabsHermes = {
        connected: true,
        checkedAt:
          typeof parsed.checkedAt === "string" && parsed.checkedAt.trim().length > 0
            ? parsed.checkedAt.trim()
            : new Date().toISOString(),
        source: "hermes_maton",
        tier:
          typeof parsed.tier === "string" && parsed.tier.trim().length > 0
            ? parsed.tier.trim()
            : null,
        subscriptionStatus:
          typeof parsed.subscriptionStatus === "string" &&
          parsed.subscriptionStatus.trim().length > 0
            ? parsed.subscriptionStatus.trim()
            : null,
        characterCount:
          typeof parsed.characterCount === "number" &&
          Number.isFinite(parsed.characterCount)
            ? Math.trunc(parsed.characterCount)
            : null,
        characterLimit:
          typeof parsed.characterLimit === "number" &&
          Number.isFinite(parsed.characterLimit)
            ? Math.trunc(parsed.characterLimit)
            : null,
        billingWarning:
          typeof parsed.billingWarning === "string" &&
          parsed.billingWarning.trim().length > 0
            ? parsed.billingWarning.trim()
            : null,
        voicesCount,
        voices,
      };

      cacheMatonElevenLabs.set(chaveOrg, {
        expiresAtMs: Date.now() + TTL_CACHE_MATON_MS,
        value: statusConectado,
      });

      return statusConectado;
    } catch {
      return desconectado;
    }
  })();

  promessasMatonEmVoo.set(chaveOrg, consulta);
  try {
    return await consulta;
  } finally {
    if (promessasMatonEmVoo.get(chaveOrg) === consulta) {
      promessasMatonEmVoo.delete(chaveOrg);
    }
  }
}

function traduzirErroValidacaoElevenLabs(erroBruto: string): string {
  if (erroBruto === "auth_failed_401" || erroBruto === "provider_status_401") {
    return "A API oficial da ElevenLabs recusou esta chave (401 Não autorizada). Confira se copiou a chave completa e ativa.";
  }
  if (erroBruto === "provider_status_403") {
    return "A chave da ElevenLabs não tem permissão para listar vozes ou sintetizar áudio (403). Verifique as permissões da chave na ElevenLabs.";
  }
  if (erroBruto.startsWith("provider_status_")) {
    const status = erroBruto.replace("provider_status_", "");
    return `A API oficial da ElevenLabs respondeu HTTP ${status} ao validar a chave.`;
  }
  if (erroBruto === "AbortError" || erroBruto === "TimeoutError") {
    return "Tempo esgotado ao contatar a API oficial da ElevenLabs. Verifique a conexão de saída do servidor.";
  }
  return `Não foi possível validar a chave na API oficial da ElevenLabs (${erroBruto}).`;
}

async function buscarVozesNaApiElevenLabs(
  apiKey: string,
): Promise<{ ok: true; voices: ElevenLabsVoiceOption[] } | { ok: false; message: string }> {
  try {
    const resposta = await fetch("https://api.elevenlabs.io/v1/voices", {
      method: "GET",
      cache: "no-store",
      headers: {
        "xi-api-key": apiKey,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT_VOZES_MS),
    });

    if (!resposta.ok) {
      return {
        ok: false,
        message: traduzirErroValidacaoElevenLabs(`provider_status_${resposta.status}`),
      };
    }

    const corpo = (await resposta.json().catch(() => null)) as { voices?: unknown } | null;
    const listaBruta = Array.isArray(corpo?.voices) ? corpo.voices : [];
    const voices: ElevenLabsVoiceOption[] = [];

    for (const item of listaBruta) {
      if (!ehObjetoPlano(item)) continue;
      const voiceId = typeof item.voice_id === "string" ? item.voice_id.trim() : "";
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (!voiceId || !name) continue;

      voices.push({
        voiceId,
        name,
        category:
          typeof item.category === "string" && item.category.trim().length > 0
            ? item.category.trim()
            : null,
        previewUrl:
          typeof item.preview_url === "string" && item.preview_url.trim().length > 0
            ? item.preview_url.trim()
            : null,
        labels: normalizarLabelsDeVoz(item.labels),
      });
    }

    return { ok: true, voices: ordenarVozesElevenLabs(voices) };
  } catch (erro) {
    const nomeErro = erro instanceof Error ? erro.name || erro.message : "rede";
    return {
      ok: false,
      message: traduzirErroValidacaoElevenLabs(nomeErro),
    };
  }
}

async function carregarCredencialElevenLabsAtiva(
  orgId: string,
): Promise<LoadedCredential | null> {
  const admin = createAdminClient();
  const { data: linhas } = await admin
    .from("ai_provider_credentials")
    .select("id, organization_id, is_active, validated_at, validation_error")
    .eq("organization_id", orgId)
    .eq("provider", "elevenlabs")
    .eq("is_active", true)
    .order("updated_at", { ascending: false })
    .limit(5);

  const candidatas = (linhas ?? []).filter(
    (l) =>
      l.organization_id === orgId &&
      l.is_active === true &&
      Boolean(l.validated_at) &&
      !l.validation_error,
  );
  const escolhida = candidatas[0];
  if (!escolhida?.id) return null;

  try {
    return await loadCredential(escolhida.id as string, orgId);
  } catch {
    return null;
  }
}

export async function diagnosticarElevenLabsEstudio(
  orgId: string,
): Promise<StatusElevenLabsEstudio> {
  const admin = createAdminClient();
  const [consultaCred, consultaOrg] = await Promise.all([
    admin
      .from("ai_provider_credentials_safe")
      .select(
        "id, organization_id, provider, label, api_key_last4, is_active, validated_at, validation_error, models_available, updated_at",
      )
      .eq("organization_id", orgId)
      .eq("provider", "elevenlabs")
      .eq("is_active", true)
      .order("updated_at", { ascending: false })
      .limit(1),
    admin.from("organizations").select("id, settings").eq("id", orgId).maybeSingle(),
  ]);

  const credBruta = (consultaCred.data?.[0] ?? null) as CredencialElevenLabsSafeRow | null;
  const cred = credBruta && credBruta.organization_id === orgId ? credBruta : null;
  const orgRow =
    consultaOrg.data && consultaOrg.data.id === orgId ? consultaOrg.data : null;
  const voz = extrairPreferenciasVoz(orgRow?.settings);

  const stability =
    typeof voz.stability === "number" ? voz.stability : ESTABILIDADE_PADRAO;
  const similarityBoost =
    typeof voz.similarity_boost === "number"
      ? voz.similarity_boost
      : SIMILARIDADE_PADRAO;
  const defaultModelId = voz.model_id || MODELO_PADRAO_ELEVENLABS_ESTUDIO;

  const cofreConectado = Boolean(cred && cred.validated_at && !cred.validation_error);
  if (cofreConectado && cred) {
    const voicesCount = Array.isArray(cred.models_available)
      ? cred.models_available.length
      : 0;

    return {
      connected: true,
      source: "crm_vault",
      credentialId: cred.id,
      accountLabel: `${cred.label} (•••${cred.api_key_last4})`,
      last4: cred.api_key_last4,
      validatedAt: cred.validated_at,
      voicesCount,
      defaultVoiceId: voz.voice_id,
      defaultVoiceName: voz.voice_name,
      defaultModelId,
      stability,
      similarityBoost,
      tier: null,
      subscriptionStatus: null,
      characterCount: null,
      characterLimit: null,
      billingWarning: null,
      lastError: null,
    };
  }

  const maton = await consultarMatonElevenLabsViaHermes(orgId);
  if (maton.connected) {
    const vozPadrao =
      maton.voices.find((v) => v.voiceId === voz.voice_id) ?? maton.voices[0] ?? null;
    const tierPrefixo = maton.tier
      ? `${maton.tier.charAt(0).toUpperCase()}${maton.tier.slice(1)} · `
      : "";
    const accountLabel = `Hermes · Maton (${tierPrefixo}${maton.voicesCount} vozes)`;

    return {
      connected: true,
      source: "hermes_maton",
      credentialId: null,
      accountLabel,
      last4: null,
      validatedAt: maton.checkedAt ?? null,
      voicesCount: maton.voicesCount,
      defaultVoiceId: voz.voice_id ?? vozPadrao?.voiceId ?? null,
      defaultVoiceName: voz.voice_name ?? vozPadrao?.name ?? null,
      defaultModelId,
      stability,
      similarityBoost,
      tier: maton.tier ?? null,
      subscriptionStatus: maton.subscriptionStatus ?? null,
      characterCount: maton.characterCount ?? null,
      characterLimit: maton.characterLimit ?? null,
      billingWarning: maton.billingWarning ?? null,
      lastError: null,
    };
  }

  return {
    connected: false,
    source: "none",
    credentialId: cred?.id ?? null,
    accountLabel: cred ? `${cred.label} (•••${cred.api_key_last4})` : null,
    last4: cred?.api_key_last4 ?? null,
    validatedAt: cred?.validated_at ?? null,
    voicesCount: 0,
    defaultVoiceId: voz.voice_id,
    defaultVoiceName: voz.voice_name,
    defaultModelId,
    stability,
    similarityBoost,
    tier: null,
    subscriptionStatus: null,
    characterCount: null,
    characterLimit: null,
    billingWarning: null,
    lastError: cred?.validation_error ?? null,
  };
}

export async function listarVozesElevenLabsEstudio(
  orgId: string,
): Promise<{ ok: true; voices: ElevenLabsVoiceOption[] } | { ok: false; message: string }> {
  const cred = await carregarCredencialElevenLabsAtiva(orgId);
  if (cred) {
    return buscarVozesNaApiElevenLabs(cred.apiKey);
  }

  const maton = await consultarMatonElevenLabsViaHermes(orgId);
  if (maton.connected) {
    return {
      ok: true,
      voices: ordenarVozesElevenLabs(maton.voices),
    };
  }

  return {
    ok: false,
    message: "Conecte sua chave da ElevenLabs em Configurações → Integrações.",
  };
}

export async function conectarChaveElevenLabsAoVivo(params: {
  orgId: string;
  userId: string;
  apiKey: string;
  label?: string;
  requestId?: string;
}): Promise<
  | { ok: true; credentialId: string; voices: ElevenLabsVoiceOption[] }
  | { ok: false; status: number; message: string }
> {
  const trimmed = params.apiKey.trim();
  if (trimmed.length < 10) {
    return {
      ok: false,
      status: 422,
      message: "Informe uma chave válida da ElevenLabs.",
    };
  }

  const [validacao, listagemVozes] = await Promise.all([
    validateProviderKey("elevenlabs", trimmed),
    buscarVozesNaApiElevenLabs(trimmed),
  ]);

  if (!validacao.ok) {
    return {
      ok: false,
      status: 422,
      message: traduzirErroValidacaoElevenLabs(validacao.error),
    };
  }

  if (!listagemVozes.ok) {
    return {
      ok: false,
      status: 422,
      message: listagemVozes.message,
    };
  }

  const voices = listagemVozes.voices;
  const admin = createAdminClient();
  const rotuloSolicitado = (params.label?.trim() || "ElevenLabs · Estúdio").slice(0, 80);

  const [{ data: existentesElevenLabs }, { data: colisaoRotulo }] = await Promise.all([
    admin
      .from("ai_provider_credentials")
      .select("id, label, is_active")
      .eq("organization_id", params.orgId)
      .eq("provider", "elevenlabs")
      .order("is_active", { ascending: false })
      .order("updated_at", { ascending: false }),
    admin
      .from("ai_provider_credentials")
      .select("id, provider")
      .eq("organization_id", params.orgId)
      .eq("label", rotuloSolicitado)
      .maybeSingle(),
  ]);

  const existenteDoProvedor = existentesElevenLabs?.[0] ?? null;
  const rotuloOcupadoPorOutroProvedor = Boolean(
    colisaoRotulo?.id && colisaoRotulo.provider !== "elevenlabs",
  );
  const rotuloFinal = rotuloOcupadoPorOutroProvedor
    ? `${rotuloSolicitado.slice(0, 68)} (ElevenLabs)`
    : rotuloSolicitado;

  const idParaRotacionar =
    colisaoRotulo?.id && colisaoRotulo.provider === "elevenlabs"
      ? (colisaoRotulo.id as string)
      : existenteDoProvedor?.id
        ? (existenteDoProvedor.id as string)
        : null;

  let credentialId: string;
  if (idParaRotacionar) {
    const rotacionada = await rotacionarCredencial({
      admin,
      orgId: params.orgId,
      userId: params.userId,
      credentialId: idParaRotacionar,
      provider: "elevenlabs",
      apiKey: trimmed,
      label: rotuloFinal,
      requestId: params.requestId,
    });
    if (!rotacionada.ok) {
      return {
        ok: false,
        status: 422,
        message: `Não foi possível atualizar a credencial da ElevenLabs no cofre (${rotacionada.motivo}).`,
      };
    }
    credentialId = rotacionada.id;
  } else {
    const guardada = await guardarCredencial({
      admin,
      orgId: params.orgId,
      userId: params.userId,
      provider: "elevenlabs",
      label: rotuloFinal,
      apiKey: trimmed,
      requestId: params.requestId,
    });
    if (!guardada.ok) {
      return {
        ok: false,
        status: 422,
        message: `Não foi possível salvar a credencial da ElevenLabs no cofre (${guardada.motivo}).`,
      };
    }
    credentialId = guardada.id;
  }

  await admin
    .from("ai_provider_credentials")
    .update({ is_active: false })
    .eq("organization_id", params.orgId)
    .eq("provider", "elevenlabs")
    .neq("id", credentialId);

  const idsVozes = voices.map((v) => v.voiceId);
  await admin
    .from("ai_provider_credentials")
    .update({
      is_active: true,
      validated_at: new Date().toISOString(),
      validation_error: null,
      models_available: idsVozes.length > 0 ? idsVozes : validacao.models,
    })
    .eq("id", credentialId)
    .eq("organization_id", params.orgId);

  const { data: orgAtual } = await admin
    .from("organizations")
    .select("id, settings")
    .eq("id", params.orgId)
    .maybeSingle();

  if (orgAtual && orgAtual.id === params.orgId) {
    const settingsAtuais = ehObjetoPlano(orgAtual.settings) ? orgAtual.settings : {};
    const vozAtual = ehObjetoPlano(settingsAtuais.voz) ? settingsAtuais.voz : {};
    const temVozDefinida =
      typeof vozAtual.voice_id === "string" && vozAtual.voice_id.trim().length > 0;
    const primeiraVoz = voices[0];

    if (!temVozDefinida && primeiraVoz) {
      const novoVoz: Record<string, unknown> = {
        ...vozAtual,
        voice_id: primeiraVoz.voiceId,
        voice_name: primeiraVoz.name,
        model_id:
          typeof vozAtual.model_id === "string" && vozAtual.model_id.trim().length > 0
            ? vozAtual.model_id.trim()
            : MODELO_PADRAO_ELEVENLABS_ESTUDIO,
        stability:
          typeof vozAtual.stability === "number"
            ? limitarZeroUm(vozAtual.stability, ESTABILIDADE_PADRAO)
            : ESTABILIDADE_PADRAO,
        similarity_boost:
          typeof vozAtual.similarity_boost === "number"
            ? limitarZeroUm(vozAtual.similarity_boost, SIMILARIDADE_PADRAO)
            : SIMILARIDADE_PADRAO,
      };

      await admin
        .from("organizations")
        .update({
          settings: {
            ...settingsAtuais,
            voz: novoVoz,
          },
        })
        .eq("id", params.orgId);
    }
  }

  await audit({
    action: "ai.credential_updated",
    actorUserId: params.userId,
    organizationId: params.orgId,
    resourceType: "ai_provider_credential",
    resourceId: credentialId,
    metadata: {
      provider: "elevenlabs",
      voices_count: voices.length,
      origem: "estudio",
    },
    requestId: params.requestId,
  });

  return {
    ok: true,
    credentialId,
    voices,
  };
}

export async function salvarPreferenciasElevenLabsEstudio(params: {
  orgId: string;
  userId: string;
  voiceId?: string;
  voiceName?: string;
  modelId?: string;
  stability?: number;
  similarityBoost?: number;
  requestId?: string;
}): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  if (params.voiceId !== undefined && !params.voiceId.trim() && !params.modelId?.trim()) {
    return {
      ok: false,
      status: 422,
      message: "Selecione uma voz válida da ElevenLabs.",
    };
  }

  const admin = createAdminClient();
  const { data: orgAtual, error: erroLeitura } = await admin
    .from("organizations")
    .select("id, settings")
    .eq("id", params.orgId)
    .maybeSingle();

  if (erroLeitura || !orgAtual || orgAtual.id !== params.orgId) {
    return {
      ok: false,
      status: 404,
      message: "Organização não encontrada para salvar as preferências de voz.",
    };
  }

  const settingsAtuais = ehObjetoPlano(orgAtual.settings) ? orgAtual.settings : {};
  const atualVoz = ehObjetoPlano(settingsAtuais.voz) ? settingsAtuais.voz : {};

  const voiceIdEnviado = params.voiceId?.trim() || "";
  const voiceIdSalvo = typeof atualVoz.voice_id === "string" ? atualVoz.voice_id.trim() : "";
  const voiceIdLimpo = voiceIdEnviado || voiceIdSalvo;

  if (!voiceIdLimpo) {
    return {
      ok: false,
      status: 422,
      message: "Selecione uma voz válida da ElevenLabs.",
    };
  }

  const modelIdResolvido =
    params.modelId?.trim() ||
    (typeof atualVoz.model_id === "string" && atualVoz.model_id.trim().length > 0
      ? atualVoz.model_id.trim()
      : MODELO_PADRAO_ELEVENLABS_ESTUDIO);

  const stabilityResolvida =
    typeof params.stability === "number"
      ? limitarZeroUm(params.stability, ESTABILIDADE_PADRAO)
      : limitarZeroUm(atualVoz.stability, ESTABILIDADE_PADRAO);

  const similarityResolvida =
    typeof params.similarityBoost === "number"
      ? limitarZeroUm(params.similarityBoost, SIMILARIDADE_PADRAO)
      : limitarZeroUm(atualVoz.similarity_boost, SIMILARIDADE_PADRAO);

  const voiceNameLimpo = params.voiceName?.trim();
  const novoVoz: Record<string, unknown> = {
    ...atualVoz,
    voice_id: voiceIdLimpo,
    ...(voiceNameLimpo ? { voice_name: voiceNameLimpo } : {}),
    model_id: modelIdResolvido,
    stability: stabilityResolvida,
    similarity_boost: similarityResolvida,
  };

  if (voiceIdEnviado && voiceIdEnviado !== voiceIdSalvo && !voiceNameLimpo) {
    delete novoVoz.voice_name;
  }

  const { error: erroUpdate } = await admin
    .from("organizations")
    .update({
      settings: {
        ...settingsAtuais,
        voz: novoVoz,
      },
    })
    .eq("id", params.orgId);

  if (erroUpdate) {
    return {
      ok: false,
      status: 500,
      message: "Não foi possível gravar as preferências de voz da empresa.",
    };
  }

  await audit({
    action: "ai.voz_settings_updated",
    actorUserId: params.userId,
    organizationId: params.orgId,
    resourceType: "organization",
    resourceId: params.orgId,
    metadata: {
      voice_id: voiceIdLimpo,
      model_id: modelIdResolvido,
      stability: stabilityResolvida,
      similarity_boost: similarityResolvida,
      origem: "estudio",
    },
    requestId: params.requestId,
  });

  return { ok: true };
}

export async function desconectarElevenLabsEstudio(params: {
  orgId: string;
  userId: string;
  credentialId?: string;
  requestId?: string;
}): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const admin = createAdminClient();
  let query = admin
    .from("ai_provider_credentials")
    .update({ is_active: false })
    .eq("organization_id", params.orgId)
    .eq("provider", "elevenlabs");

  if (params.credentialId?.trim()) {
    query = query.eq("id", params.credentialId.trim());
  }

  const { error } = await query;
  if (error) {
    return {
      ok: false,
      status: 500,
      message: "Não foi possível desconectar a credencial da ElevenLabs.",
    };
  }

  await audit({
    action: "ai.credential_updated",
    actorUserId: params.userId,
    organizationId: params.orgId,
    resourceType: "ai_provider_credential",
    resourceId: params.credentialId ?? params.orgId,
    metadata: {
      provider: "elevenlabs",
      is_active: false,
      origem: "estudio",
    },
    requestId: params.requestId,
  });

  return { ok: true };
}

function sanitizarTextoDeLocucao(bruto: string): string {
  return bruto
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\b(?:pausa|tom|música|sfx|corte|cena|locutor|narrador)[^)]*\)/gi, " ")
    .replace(/#[a-zA-ZÀ-ÿ0-9_]+/g, " ")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, " ")
    .replace(/^(?:roteiro|locução|locucao|narração|narracao)\s*:\s*/i, "")
    .replace(/^["'“”«»]+|["'“”«»]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function construirFallbackDeRoteiro(autoPrompt: string, duracaoSegundos: number): string {
  const maxPalavras = Math.max(15, Math.round(duracaoSegundos * 2.5));
  const limpo = sanitizarTextoDeLocucao(
    autoPrompt
      .replace(
        /^(?:crie|gere|faça|faca|escreva|narre|monte)\s+(?:uma?\s+)?(?:locução|locucao|narração|narracao|roteiro|reel|vídeo|video)\s+(?:sobre|para|de|com)?\s*/i,
        "",
      )
      .trim(),
  );

  if (!limpo) {
    return "Confira cada detalhe deste resultado preparado especialmente para você.";
  }

  const palavras = limpo.split(/\s+/).filter(Boolean);
  const cortado = palavras.slice(0, maxPalavras).join(" ");
  return /[.!?]$/.test(cortado) ? cortado : `${cortado}.`;
}

async function gerarRoteiroLocucaoEmPortugues(params: {
  orgId: string;
  autoPrompt: string;
  clipNames?: string[];
  targetDurationSeconds: number;
}): Promise<string> {
  const duracaoSegundos = Math.max(8, Math.min(60, params.targetDurationSeconds || 20));
  const palavrasAlvo = Math.max(16, Math.round(duracaoSegundos * 2.5));
  const contextoClipes =
    Array.isArray(params.clipNames) && params.clipNames.length > 0
      ? `\nArquivos/cenas do vídeo (referência de contexto, não leia nomes técnicos): ${params.clipNames.slice(0, 12).join(", ")}.`
      : "";

  const instrucaoSistema =
    "Você é um redator sênior de locução para vídeos curtos verticais (Reels) em Português do Brasil. " +
    "Escreva SOMENTE o texto falado puro que será lido em voz alta pelo narrador. " +
    "PROIBIDO incluir colchetes, rubricas de cena, marcações de tempo, nomes de locutor, emojis, hashtags, títulos ou aspas envolvendo o texto.";

  const promptUsuario =
    `Escreva uma locução natural, envolvente e impactante em Português do Brasil para um vídeo de aproximadamente ${duracaoSegundos} segundos (cerca de ${palavrasAlvo} palavras, ritmo de 2,5 palavras por segundo).\n` +
    `Pedido/tema: ${params.autoPrompt.trim()}${contextoClipes}\n` +
    "Entregue apenas o texto corrido pronto para ser narrado.";

  const admin = createAdminClient();
  const registry = createDefaultRegistry();

  const { data: credenciais } = await admin
    .from("ai_provider_credentials")
    .select("id, organization_id, provider, is_active, validated_at, validation_error, models_available")
    .eq("organization_id", params.orgId)
    .in("provider", ["openai", "anthropic", PROVEDOR_POR_ASSINATURA])
    .eq("is_active", true)
    .order("updated_at", { ascending: false });

  const validas = (credenciais ?? []).filter(
    (c) => c.organization_id === params.orgId && c.is_active && Boolean(c.validated_at) && !c.validation_error,
  );

  for (const credRow of validas) {
    try {
      const provider = String(credRow.provider);
      const modelos = Array.isArray(credRow.models_available)
        ? (credRow.models_available as string[])
        : [];

      if (provider === PROVEDOR_POR_ASSINATURA) {
        const tokens = await lerLoginCodexRenovandoSeProxima({ admin, orgId: params.orgId });
        const fabricar = registry[PROVEDOR_POR_ASSINATURA];
        if (!tokens || !fabricar) continue;
        const modelo =
          modelos.find((m) => m === "gpt-5" || m === "gpt-4.1" || m === "gpt-4o") ??
          modelos[0] ??
          "gpt-5";
        const resposta = streamText({
          model: fabricar(tokens.access_token, modelo),
          system: instrucaoSistema,
          messages: [{ role: "user", content: promptUsuario }],
          providerOptions: { openai: { store: false } },
          abortSignal: AbortSignal.timeout(TIMEOUT_ROTEIRO_LLM_MS),
        });
        const textoGerado = sanitizarTextoDeLocucao(await resposta.text);
        if (textoGerado.length >= 12) return textoGerado;
        continue;
      }

      const carregada = await loadCredential(credRow.id as string, params.orgId);
      const fabricar = registry[provider];
      if (!fabricar) continue;

      const modelo =
        provider === "anthropic"
          ? (modelos.find((m) => m.includes("haiku") || m.includes("sonnet")) ??
            "claude-3-5-haiku-latest")
          : (modelos.find((m) => m === "gpt-4.1-mini" || m === "gpt-4o-mini" || m === "gpt-4.1") ??
            "gpt-4.1-mini");

      const { text } = await generateText({
        model: fabricar(carregada.apiKey, modelo),
        system: instrucaoSistema,
        prompt: promptUsuario,
        abortSignal: AbortSignal.timeout(TIMEOUT_ROTEIRO_LLM_MS),
      });

      const textoGerado = sanitizarTextoDeLocucao(text);
      if (textoGerado.length >= 12) return textoGerado;
    } catch {
      // Tenta o próximo provedor disponível ou cai no fallback determinístico.
    }
  }

  return construirFallbackDeRoteiro(params.autoPrompt, duracaoSegundos);
}

export async function sintetizarLocucaoElevenLabsEstudio(params: {
  orgId: string;
  text?: string;
  autoPrompt?: string;
  clipNames?: string[];
  targetDurationSeconds?: number;
  voiceId?: string;
  modelId?: string;
  stability?: number;
  similarityBoost?: number;
}): Promise<
  | {
      ok: true;
      audioBase64: string;
      mimeType: string;
      characters: number;
      voiceId: string;
      modelId: string;
      scriptText: string;
    }
  | { ok: false; status: number; message: string }
> {
  const cred = await carregarCredencialElevenLabsAtiva(params.orgId);
  const maton = !cred ? await consultarMatonElevenLabsViaHermes(params.orgId) : null;

  if (!cred && !maton?.connected) {
    return {
      ok: false,
      status: 422,
      message:
        "ElevenLabs não está conectada nesta empresa. Configure a chave em Configurações → Integrações.",
    };
  }

  const admin = createAdminClient();
  const { data: orgRow } = await admin
    .from("organizations")
    .select("id, settings")
    .eq("id", params.orgId)
    .maybeSingle();

  const prefs = extrairPreferenciasVoz(
    orgRow && orgRow.id === params.orgId ? orgRow.settings : null,
  );

  let resolvedVoiceId =
    params.voiceId?.trim() || prefs.voice_id || maton?.voices[0]?.voiceId || "";
  if (!resolvedVoiceId && cred) {
    const vozesConta = await buscarVozesNaApiElevenLabs(cred.apiKey);
    if (vozesConta.ok && vozesConta.voices[0]) {
      resolvedVoiceId = vozesConta.voices[0].voiceId;
    }
  }

  if (!resolvedVoiceId) {
    return {
      ok: false,
      status: 422,
      message:
        "Nenhuma voz padrão foi encontrada na conta ElevenLabs. Escolha uma voz nas configurações do Estúdio.",
    };
  }

  const resolvedModelId =
    params.modelId?.trim() || prefs.model_id || MODELO_PADRAO_ELEVENLABS_ESTUDIO;
  const resolvedStability =
    typeof params.stability === "number"
      ? limitarZeroUm(params.stability, prefs.stability)
      : prefs.stability;
  const resolvedSimilarity =
    typeof params.similarityBoost === "number"
      ? limitarZeroUm(params.similarityBoost, prefs.similarity_boost)
      : prefs.similarity_boost;

  let scriptText = "";
  if (params.text?.trim()) {
    scriptText = sanitizarTextoDeLocucao(params.text.trim()) || params.text.trim();
  } else if (params.autoPrompt?.trim()) {
    const duracao = Math.max(8, Math.min(60, params.targetDurationSeconds || 20));
    scriptText = await gerarRoteiroLocucaoEmPortugues({
      orgId: params.orgId,
      autoPrompt: params.autoPrompt,
      clipNames: params.clipNames,
      targetDurationSeconds: duracao,
    });
  }

  if (!scriptText.trim()) {
    return {
      ok: false,
      status: 422,
      message: "Informe o texto da locução ou descreva o tema para gerar a narração.",
    };
  }

  const textoFinal = scriptText.slice(0, 4000);

  if (!cred) {
    const vinculo = resolverVinculoHermesDaOrganizacao(params.orgId);
    if (!vinculo) {
      return {
        ok: false,
        status: 502,
        message: "Vínculo Hermes indisponível para sintetizar locução via Maton.",
      };
    }

    try {
      const execucao = await executarProcessoHermes({
        vinculo,
        extraArgs: [
          "--estudio-maton-elevenlabs-tts",
          "--organization-id",
          vinculo.orgId,
        ],
        stdinJson: JSON.stringify({
          schemaVersion: 1,
          organizationId: vinculo.orgId,
          voiceId: resolvedVoiceId,
          modelId: resolvedModelId,
          text: textoFinal,
          stability: resolvedStability,
          similarityBoost: resolvedSimilarity,
        }),
        timeoutMs: TIMEOUT_MATON_TTS_MS,
        maxStdoutBytes: LIMITE_STDOUT_MATON_TTS_BYTES,
      });

      const brutoStdout = execucao.stdout.trim();
      if (!brutoStdout) {
        return {
          ok: false,
          status: 502,
          message: "Falha ao sintetizar locução via Maton.",
        };
      }

      const res = JSON.parse(brutoStdout) as unknown;
      if (
        !ehObjetoPlano(res) ||
        res.schemaVersion !== 1 ||
        res.organizationId !== vinculo.orgId
      ) {
        return {
          ok: false,
          status: 502,
          message: "Resposta inválida do conector Maton na síntese de voz.",
        };
      }

      if (
        res.ok === true &&
        typeof res.audioBase64 === "string" &&
        res.audioBase64.trim().length > 0
      ) {
        const mimeType =
          typeof res.mimeType === "string" && res.mimeType.trim().length > 0
            ? res.mimeType.trim()
            : "audio/mpeg";

        logger.info("estudio.elevenlabs.maton_tts_ok", {
          org_id: params.orgId,
          voice_id: resolvedVoiceId,
          model_id: resolvedModelId,
          characters: textoFinal.length,
        });

        try {
          registrarCustoDeVoz({
            supabase: createAdminClient(),
            organizationId: params.orgId,
            jobId: null,
            caracteres: textoFinal.length,
            modelId: resolvedModelId,
          });
        } catch {
          // Registro de custo assíncrono não deve interromper o retorno do áudio já sintetizado.
        }

        return {
          ok: true,
          audioBase64: res.audioBase64.trim(),
          mimeType,
          characters: textoFinal.length,
          voiceId: resolvedVoiceId,
          modelId: resolvedModelId,
          scriptText: textoFinal,
        };
      }

      const codigoErro = typeof res.errorCode === "string" ? res.errorCode : "";
      const status =
        codigoErro === "payment_issue" || codigoErro === "quota_exceeded" ? 402 : 502;
      const mensagem =
        typeof res.message === "string" && res.message.trim().length > 0
          ? res.message.trim()
          : "Falha ao sintetizar locução via Maton.";

      logger.warn("estudio.elevenlabs.maton_tts_failed", {
        org_id: params.orgId,
        error_code: codigoErro || "tts_failed",
        status,
      });

      return {
        ok: false,
        status,
        message: mensagem,
      };
    } catch (erroMaton) {
      logger.warn("estudio.elevenlabs.maton_tts_exception", {
        org_id: params.orgId,
        err: erroMaton instanceof Error ? erroMaton.message : "falha_maton_tts",
      });
      return {
        ok: false,
        status: 502,
        message: "Falha ao sintetizar locução via Maton.",
      };
    }
  }

  try {
    const cfg = llmEdgeConfigFromEnv(loadEnv());
    const pool = getRequestPool();
    const elevenlabsCfg = await resolveOrgLlmConfig(pool, cfg, params.orgId, {
      provider: "elevenlabs",
    });
    await aplicarOrcamento({
      db: pool,
      organizationId: params.orgId,
      orcamentoDaConfig: elevenlabsCfg.orcamento,
      orcamentoIndisponivelPorque: elevenlabsCfg.orcamentoIndisponivelPorque,
      chave: chaveDeOrcamentoDaInstalacao(cfg.budgetEnforcement ?? "on"),
      origemDaChave: elevenlabsCfg.origemDaChave,
      purpose: "sintese_de_voz",
      provider: "elevenlabs",
      model: resolvedModelId,
      origem: "fixo_do_produto",
      input: { tenantId: params.orgId, leadId: null, jobId: null, agentId: null },
    });
  } catch (erroOrcamento) {
    if (erroOrcamento instanceof LlmBudgetExceededError) {
      return {
        ok: false,
        status: 402,
        message:
          "O orçamento mensal de IA desta empresa foi atingido. Ajuste o limite em Uso de IA → Orçamento.",
      };
    }
    logger.warn("estudio.elevenlabs.orcamento_indisponivel_fallback", {
      org_id: params.orgId,
      err: erroOrcamento instanceof Error ? erroOrcamento.message : "erro_orcamento",
    });
  }

  try {
    const res = await sintetizarVoz({
      apiKey: cred.apiKey,
      voiceId: resolvedVoiceId,
      modelId: resolvedModelId,
      texto: textoFinal,
      stability: resolvedStability,
      similarityBoost: resolvedSimilarity,
    });

    try {
      registrarCustoDeVoz({
        supabase: createAdminClient(),
        organizationId: params.orgId,
        jobId: null,
        caracteres: res.caracteres,
        modelId: resolvedModelId,
      });
    } catch {
      // Registro de custo assíncrono não deve interromper o retorno do áudio já sintetizado.
    }

    return {
      ok: true,
      audioBase64: res.audio.toString("base64"),
      mimeType: res.mimeType || "audio/mpeg",
      characters: res.caracteres,
      voiceId: resolvedVoiceId,
      modelId: resolvedModelId,
      scriptText: textoFinal,
    };
  } catch (erroSintese) {
    const detalhe =
      erroSintese instanceof Error ? erroSintese.message : "falha_desconhecida";
    const mensagemAmigavel = detalhe.includes("synthesis_401")
      ? "A ElevenLabs recusou a chave configurada (401). Atualize a chave nas configurações do Estúdio."
      : detalhe.includes("synthesis_429")
        ? "Limite de requisições ou cota de caracteres atingido na ElevenLabs (429)."
        : `Falha ao sintetizar áudio na ElevenLabs (${detalhe.slice(0, 140)}).`;

    return {
      ok: false,
      status: 502,
      message: mensagemAmigavel,
    };
  }
}
