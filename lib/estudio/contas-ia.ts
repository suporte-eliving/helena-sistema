import { INSTRUCAO_SISTEMA_EDITOR_VPS } from "./editor-guidance";
import { normalizarUsoEditor, resumirUsoEditor, type UsoEditor } from "./editor-usage";
import { NativeEditorialContract, EDITORIAL_PLAN_SCHEMA, EDITORIAL_POLICY } from "./editorial-contract";
import http from "node:http";
import { randomUUID } from "node:crypto";
import {
  generateText,
  jsonSchema,
  stepCountIs,
  streamText,
  tool,
  type ToolSet,
} from "ai";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";

import { emitirEstado, verificarEstado } from "@/lib/agenda/google/estado";
import { createDefaultRegistry } from "@/lib/agent-engine/edge/llm/providers";
import {
  FalhaAoListarModelosDaAssinatura,
  listarModelosDaAssinatura,
} from "@/lib/ai/catalogo/modelos-da-assinatura";
import { fecharAvisoDaAssinatura } from "@/lib/ai/credenciais/aviso-da-assinatura";
import { guardarCredencial, rotacionarCredencial } from "@/lib/ai/credenciais/guardar";
import { lerOuCriarHostIdSiwc } from "@/lib/ai/credenciais/host-siwc";
import {
  desconectarLoginCodex,
  guardarLoginCodex,
  lerLoginCodex,
  lerLoginCodexRenovandoSeProxima,
} from "@/lib/ai/credenciais/login-codex";
import { CredentialUnavailableError, loadCredential } from "@/lib/ai/credentials";
import {
  CLIENTE_DINAMICO_SIWC,
  criarSessaoPkce,
  ENDPOINT_DE_JWKS,
  ErroDeToken,
  gerarNonceSiwc,
  lerRetornoColado,
  trocarCodigoPorTokens,
} from "@/lib/ai/pontos/pkce-da-assinatura";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { validateProviderKey } from "@/lib/ai/provider-validators";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import {
  cabecalhosAssinadosDoEstudio,
  cabecalhosAssinadosPonteMcpEstudio,
  urlInternaDoEstudio,
} from "@/lib/estudio/assinatura-proxy";
import {
  diagnosticarElevenLabsEstudio,
  type StatusElevenLabsEstudio,
} from "./elevenlabs";
import { gravarModulo, moduloLigado } from "@/lib/instalacao/modulos";
import { provarSaldo } from "@/lib/instalacao/prova-de-credito";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  CHAVE_PREFERENCIA_OPENAI_EDITOR,
  modelosOpenAiCompativeisComEditor,
  resolverSelecaoOpenAiEditor,
  type AutenticacaoOpenAiEditor,
  type SelecaoOpenAiEditor,
} from "@/lib/estudio/preferencias-openai-editor";

export type ProvedorEditorEstudio = "openai" | "claude";
export type OrigemAutenticacaoIaEstudio = "subscription" | "api_key" | "none";

export interface StatusContaIaEstudio {
  provider: ProvedorEditorEstudio;
  connected: boolean;
  authKind: OrigemAutenticacaoIaEstudio;
  credentialId: string | null;
  accountLabel: string | null;
  last4: string | null;
  validatedAt: string | null;
  modelsCount: number;
  preferredModel: string | null;
  lastError: string | null;
}

export interface DiagnosticoContasIaEstudio {
  loginCodexModuleEnabled: boolean;
  openai: StatusContaOpenAiEditorEstudio;
  claude: StatusContaIaEstudio;
  elevenlabs: StatusElevenLabsEstudio;
  activeEditorRuns: number;
}

export interface ConexaoOpenAiEditorEstudio extends StatusContaIaEstudio {
  authKind: AutenticacaoOpenAiEditor;
  models: string[];
}

export interface StatusContaOpenAiEditorEstudio extends StatusContaIaEstudio {
  connections: ConexaoOpenAiEditorEstudio[];
  selection: SelecaoOpenAiEditor;
}

interface CredencialSafeRow {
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

interface FluxoOauthOpenAiMemoria {
  flowId: string;
  orgId: string;
  userId: string;
  codeVerifier: string;
  nonce: string;
  authorizeUrl: string;
  status: "pending" | "authorized" | "failed" | "expired";
  email?: string;
  error?: string;
  expiresAtMs: number;
}

interface ExecucaoAgenteVps {
  runId: string;
  orgId: string;
  taskId: string;
  provider: ProvedorEditorEstudio;
  startedAt: number;
  abortController: AbortController;
}

const TTL_FLUXO_OAUTH_MS = 10 * 60_000;
const PORTA_CALLBACK_SIWC_LOCAL = 1455;

const estadoGlobal = globalThis as typeof globalThis & {
  __estudioOpenAiOauthFlows?: Map<string, FluxoOauthOpenAiMemoria>;
  __estudioSiwcCallbackServer?: {
    server: http.Server;
    idleTimer: ReturnType<typeof setTimeout>;
  } | null;
  __estudioVpsEditorRuns?: Map<string, ExecucaoAgenteVps>;
  __estudioVpsTaskAttempts?: Map<string, { count: number; lastStartedAt: number }>;
};

const fluxosOauthOpenAi = (estadoGlobal.__estudioOpenAiOauthFlows ??= new Map<
  string,
  FluxoOauthOpenAiMemoria
>());

const execucoesAgenteVps = (estadoGlobal.__estudioVpsEditorRuns ??= new Map<
  string,
  ExecucaoAgenteVps
>());

const tentativasPorTaskVps = (estadoGlobal.__estudioVpsTaskAttempts ??= new Map<
  string,
  { count: number; lastStartedAt: number }
>());

const JANELA_BLOQUEIO_REDISPARO_TASK_MS = 30 * 60_000;
const MAX_TENTATIVAS_POR_TASK_NA_JANELA = 2;
const MAX_INSPECOES_DE_QUADROS_POR_EXECUCAO = 10;
const TIMEOUT_MAXIMO_EXECUCAO_EDITOR_MS = 8 * 60_000;
const TTL_ORFAS_EXECUCAO_EDITOR_MS = 10 * 60_000;

function limparExecucoesOrfasAgenteVps(agoraMs = Date.now()): void {
  for (const [chave, item] of execucoesAgenteVps.entries()) {
    if (
      item.abortController.signal.aborted ||
      agoraMs - item.startedAt > TTL_ORFAS_EXECUCAO_EDITOR_MS
    ) {
      if (!item.abortController.signal.aborted) {
        item.abortController.abort();
      }
      execucoesAgenteVps.delete(chave);
    }
  }
}

function limparFluxosExpirados(agoraMs = Date.now()): void {
  for (const [id, fluxo] of fluxosOauthOpenAi.entries()) {
    if (agoraMs > fluxo.expiresAtMs + 60_000) {
      fluxosOauthOpenAi.delete(id);
    } else if (fluxo.status === "pending" && agoraMs > fluxo.expiresAtMs) {
      fluxo.status = "expired";
    }
  }
}

export function limparJsonSchemaParaTool(schemaBruto: unknown): Record<string, unknown> {
  const visitar = (valor: unknown): unknown => {
    if (Array.isArray(valor)) {
      return valor.map(visitar);
    }
    if (valor && typeof valor === "object") {
      const limpo: Record<string, unknown> = {};
      for (const [chave, filho] of Object.entries(valor as Record<string, unknown>)) {
        if (chave === "$schema" || chave === "propertyNames") continue;
        limpo[chave] = visitar(filho);
      }
      if (
        limpo.properties &&
        typeof limpo.properties === "object" &&
        !Array.isArray(limpo.properties) &&
        Array.isArray(limpo.required)
      ) {
        const props = limpo.properties as Record<string, unknown>;
        const obrigatoriosReais = limpo.required.filter((item): item is string => {
          if (typeof item !== "string") return false;
          const propSchema = props[item];
          if (
            propSchema &&
            typeof propSchema === "object" &&
            !Array.isArray(propSchema) &&
            Object.prototype.hasOwnProperty.call(propSchema, "default")
          ) {
            return false;
          }
          return true;
        });
        if (obrigatoriosReais.length > 0) {
          limpo.required = obrigatoriosReais;
        } else {
          delete limpo.required;
        }
      }
      return limpo;
    }
    return valor;
  };

  const resultado = visitar(schemaBruto);
  if (!resultado || typeof resultado !== "object" || Array.isArray(resultado)) {
    return { type: "object", properties: {}, additionalProperties: false };
  }
  const obj = resultado as Record<string, unknown>;
  if (obj.type !== "object") {
    return {
      type: "object",
      properties:
        obj.properties && typeof obj.properties === "object" ? obj.properties : {},
      additionalProperties: false,
    };
  }
  if (!obj.properties || typeof obj.properties !== "object") {
    obj.properties = {};
  }
  return obj;
}

export function escolherModeloPreferido(
  provider: "openai" | "anthropic" | typeof PROVEDOR_POR_ASSINATURA,
  disponiveis: readonly string[] | null | undefined,
  finalidade: "edicao" | "prova" = "edicao",
): string {
  const lista = (disponiveis ?? []).filter((m) => typeof m === "string" && m.trim().length > 0);

  // Modelo principal da OpenAI direta no Estúdio. O diagnóstico e a execução
  // usam esta mesma escolha; a ordem do catálogo não deve voltar a selecionar Sol.
  // Mantém os modelos de prova de credenciais e os demais provedores separados.
  if (
    finalidade === "edicao" &&
    (provider === "openai" || provider === PROVEDOR_POR_ASSINATURA) &&
    lista.includes("gpt-6-astra")
  ) {
    return "gpt-6-astra";
  }

  if (provider === "anthropic") {
    const candidatos =
      finalidade === "prova"
        ? [
            "claude-haiku-4-5-20251001",
            "claude-3-5-haiku-latest",
            "claude-sonnet-4-6",
            "claude-sonnet-4-5-20250929",
            "claude-sonnet-4-20250514",
            "claude-3-7-sonnet-latest",
          ]
        : [
            "claude-sonnet-4-6",
            "claude-sonnet-4-5-20250929",
            "claude-sonnet-4-20250514",
            "claude-3-7-sonnet-latest",
            "claude-opus-4-6",
            "claude-haiku-4-5-20251001",
          ];
    for (const candidato of candidatos) {
      if (lista.includes(candidato)) return candidato;
    }
    const porFamilia = lista.find((id) =>
      finalidade === "prova" ? id.includes("haiku") || id.includes("sonnet") : id.includes("sonnet"),
    );
    return porFamilia ?? lista[0] ?? "claude-sonnet-4-20250514";
  }

  if (provider === PROVEDOR_POR_ASSINATURA) {
    const candidatos = ["gpt-5", "gpt-5-codex", "gpt-4.1", "gpt-4o", "o4-mini"];
    for (const candidato of candidatos) {
      if (lista.includes(candidato)) return candidato;
    }
    return lista[0] ?? "gpt-5";
  }

  const candidatosOpenAi =
    finalidade === "prova"
      ? ["gpt-4.1-mini", "gpt-4o-mini", "gpt-4.1", "gpt-4o", "gpt-5-mini"]
      : ["gpt-4.1", "gpt-5", "gpt-4o", "gpt-4.1-mini"];
  for (const candidato of candidatosOpenAi) {
    if (lista.includes(candidato)) return candidato;
  }
  const chatCompativel = lista.find(
    (id) =>
      (id.startsWith("gpt-4") || id.startsWith("gpt-5")) &&
      !id.includes("audio") &&
      !id.includes("realtime") &&
      !id.includes("transcribe") &&
      !id.includes("tts") &&
      !id.includes("image"),
  );
  return chatCompativel ?? "gpt-4.1-mini";
}

export function traduzirErroDeValidacaoDeChave(
  provider: "openai" | "anthropic",
  erroBruto: string,
): string {
  const nome = provider === "anthropic" ? "Anthropic (Claude)" : "OpenAI";
  if (erroBruto === "auth_failed_401") {
    return `A API oficial da ${nome} recusou esta chave (401 Não autorizada). Confira se copiou a chave completa e ativa.`;
  }
  if (erroBruto.startsWith("provider_status_")) {
    const status = erroBruto.replace("provider_status_", "");
    return `A API oficial da ${nome} respondeu HTTP ${status} ao validar a chave.`;
  }
  if (erroBruto === "AbortError" || erroBruto === "TimeoutError") {
    return `Tempo esgotado ao contatar a API oficial da ${nome}. Verifique a saída de rede do servidor.`;
  }
  return `Não foi possível validar a chave na API oficial da ${nome} (${erroBruto}).`;
}

function construirEstadoOpenAiEditor(params: {
  linhas: CredencialSafeRow[];
  tokensAssinatura: Awaited<ReturnType<typeof lerLoginCodex>>;
  settings: unknown;
  settingsUnavailable?: boolean;
}): StatusContaOpenAiEditorEstudio {
  const criarConexao = (authKind: AutenticacaoOpenAiEditor): ConexaoOpenAiEditorEstudio => {
    const provider = authKind === "subscription" ? PROVEDOR_POR_ASSINATURA : "openai";
    const candidatas = params.linhas.filter((linha) => linha.provider === provider && linha.is_active);
    const linha = candidatas.find((item) => item.validated_at && !item.validation_error) ?? candidatas[0];
    const models = modelosOpenAiCompativeisComEditor(linha?.models_available);
    const preferidoAutomatico = models.length ? escolherModeloPreferido(provider, models, "edicao") : null;
    const connected = Boolean(linha?.validated_at && !linha.validation_error &&
      (authKind === "api_key" || params.tokensAssinatura));
    return {
      provider: "openai", authKind, connected,
      credentialId: linha?.id ?? null,
      accountLabel: authKind === "subscription"
        ? linha ? params.tokensAssinatura?.email ? `Assinatura ChatGPT (${params.tokensAssinatura.email})` : "Assinatura ChatGPT (OAuth)" : null
        : linha ? `${linha.label} (•••${linha.api_key_last4})` : null,
      last4: linha?.api_key_last4 ?? null,
      validatedAt: linha?.validated_at ?? null,
      models, modelsCount: models.length,
      preferredModel: preferidoAutomatico && models.includes(preferidoAutomatico) ? preferidoAutomatico : models[0] ?? null,
      lastError: linha?.validation_error ?? (linha && !connected ? "Reconecte esta forma de autenticação OpenAI." : null),
    };
  };
  const connections = [criarConexao("subscription"), criarConexao("api_key")];
  const { selection, invalidPreference } = resolverSelecaoOpenAiEditor({
    settings: params.settings, connections,
    assinaturaConfigurada: Boolean(params.tokensAssinatura) || params.linhas.some((item) => item.provider === PROVEDOR_POR_ASSINATURA),
    apiConfigurada: params.linhas.some((item) => item.provider === "openai" && item.is_active),
  });
  const escolhida = connections.find((item) => item.authKind === selection.authKind)!;
  const { models: _modelos, ...status } = escolhida;
  const erroSelecao = params.settingsUnavailable
    ? "Não foi possível carregar a seleção OpenAI salva. Tente novamente antes de editar."
    : invalidPreference ? "A seleção OpenAI salva é inválida. Escolha a autenticação e o modelo novamente."
      : selection.explicit && !selection.modelAvailable ? "O modelo selecionado não está no catálogo desta conexão. Atualize os modelos ou escolha outro."
        : null;
  return {
    ...status,
    connected: status.connected && !params.settingsUnavailable && !invalidPreference,
    preferredModel: selection.model,
    lastError: erroSelecao ?? status.lastError,
    connections, selection,
  };
}

export async function diagnosticarContasIaDoEstudio(
  orgId: string,
): Promise<DiagnosticoContasIaEstudio> {
  const admin = createAdminClient();
  const [loginCodexModuleEnabled, tokensAssinatura, consultaLinhas, elevenlabs, consultaOrg] =
    await Promise.all([
      moduloLigado(admin, "login_codex"),
      lerLoginCodex({ admin, orgId }),
      admin
        .from("ai_provider_credentials_safe")
        .select(
          "id, organization_id, provider, label, api_key_last4, is_active, validated_at, validation_error, models_available, updated_at",
        )
        .eq("organization_id", orgId)
        .in("provider", [PROVEDOR_POR_ASSINATURA, "openai", "anthropic"])
        .order("updated_at", { ascending: false }),
      diagnosticarElevenLabsEstudio(orgId),
      admin.from("organizations").select("id, settings").eq("id", orgId).maybeSingle(),
    ]);

  const linhas = ((consultaLinhas.data ?? []) as CredencialSafeRow[]).filter(
    (linha) => linha.organization_id === orgId,
  );

  const statusOpenAi = construirEstadoOpenAiEditor({
    linhas, tokensAssinatura,
    settings: consultaOrg.data?.id === orgId ? consultaOrg.data.settings : null,
    settingsUnavailable: Boolean(consultaOrg.error),
  });

  const linhaClaudeValida = linhas.find(
    (l) => l.provider === "anthropic" && l.is_active && Boolean(l.validated_at),
  );
  const linhaClaudeComErro = linhas.find(
    (l) => l.provider === "anthropic" && l.is_active && Boolean(l.validation_error),
  );

  const statusClaude: StatusContaIaEstudio = linhaClaudeValida
    ? {
        provider: "claude",
        connected: true,
        authKind: "api_key",
        credentialId: linhaClaudeValida.id,
        accountLabel: `${linhaClaudeValida.label} (•••${linhaClaudeValida.api_key_last4})`,
        last4: linhaClaudeValida.api_key_last4,
        validatedAt: linhaClaudeValida.validated_at,
        modelsCount: Array.isArray(linhaClaudeValida.models_available)
          ? linhaClaudeValida.models_available.length
          : 0,
        preferredModel: escolherModeloPreferido(
          "anthropic",
          linhaClaudeValida.models_available,
          "edicao",
        ),
        lastError: null,
      }
    : {
        provider: "claude",
        connected: false,
        authKind: "none",
        credentialId: null,
        accountLabel: null,
        last4: null,
        validatedAt: null,
        modelsCount: 0,
        preferredModel: null,
        lastError: linhaClaudeComErro?.validation_error ?? null,
      };

  limparExecucoesOrfasAgenteVps();
  const activeEditorRuns = [...execucoesAgenteVps.values()].filter(
    (item) => item.orgId === orgId,
  ).length;

  return {
    loginCodexModuleEnabled,
    openai: statusOpenAi,
    claude: statusClaude,
    elevenlabs,
    activeEditorRuns,
  };
}

async function carregarConexaoOpenAiEditor(orgId: string, authKind: AutenticacaoOpenAiEditor): Promise<ConexaoOpenAiEditorEstudio | null> {
  const admin = createAdminClient();
  const [consulta, tokens] = await Promise.all([
    admin.from("ai_provider_credentials_safe")
      .select("id, organization_id, provider, label, api_key_last4, is_active, validated_at, validation_error, models_available, updated_at")
      .eq("organization_id", orgId)
      .eq("provider", authKind === "subscription" ? PROVEDOR_POR_ASSINATURA : "openai")
      .order("updated_at", { ascending: false }),
    authKind === "subscription" ? lerLoginCodex({ admin, orgId }) : Promise.resolve(null),
  ]);
  if (consulta.error) return null;
  return construirEstadoOpenAiEditor({
    linhas: ((consulta.data ?? []) as CredencialSafeRow[]).filter((item) => item.organization_id === orgId),
    tokensAssinatura: tokens, settings: {},
  }).connections.find((item) => item.authKind === authKind) ?? null;
}

async function listarCatalogoDaConexaoOpenAiEditor(params: {
  orgId: string;
  authKind: AutenticacaoOpenAiEditor;
  connection: ConexaoOpenAiEditorEstudio;
  apiKey?: string;
}): Promise<{ ok: true; models: string[] } | { ok: false; status: number; error: string }> {
  try {
    if (!params.connection.connected || !params.connection.credentialId) {
      return { ok: false, status: 422, error: "Conecte a forma de autenticação OpenAI escolhida antes de selecionar um modelo." };
    }
    if (params.authKind === "subscription") {
      const modelos = await listarModelosDaAssinatura(params.orgId);
      if (!modelos) return { ok: false, status: 422, error: "Reconecte a assinatura ChatGPT selecionada." };
      return { ok: true, models: modelosOpenAiCompativeisComEditor(modelos.map((item) => item.model_id)) };
    }
    const key = params.apiKey ?? (await loadCredential(params.connection.credentialId, params.orgId)).apiKey;
    const validacao = await validateProviderKey("openai", key);
    if (!validacao.ok) return { ok: false, status: 422, error: traduzirErroDeValidacaoDeChave("openai", validacao.error) };
    const admin = createAdminClient();
    const { error } = await admin.from("ai_provider_credentials")
      .update({ models_available: validacao.models })
      .eq("id", params.connection.credentialId)
      .eq("organization_id", params.orgId)
      .eq("provider", "openai");
    if (error) return { ok: false, status: 500, error: "Não foi possível atualizar o catálogo OpenAI desta organização." };
    return { ok: true, models: modelosOpenAiCompativeisComEditor(validacao.models) };
  } catch {
    return { ok: false, status: 422, error: "Não foi possível consultar os modelos desta conexão OpenAI. A seleção anterior foi preservada." };
  }
}

export async function atualizarModelosOpenAiEditorEstudio(params: {
  orgId: string;
  authKind: AutenticacaoOpenAiEditor;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!["subscription", "api_key"].includes(params.authKind)) return { ok: false, status: 422, error: "Escolha uma autenticação OpenAI válida." };
  const connection = await carregarConexaoOpenAiEditor(params.orgId, params.authKind);
  if (!connection) return { ok: false, status: 422, error: "Conexão OpenAI não encontrada nesta organização." };
  const resultado = await listarCatalogoDaConexaoOpenAiEditor({ ...params, connection });
  return resultado.ok ? { ok: true } : resultado;
}

export async function salvarPreferenciaOpenAiEditorEstudio(params: {
  orgId: string;
  userId: string;
  authKind: AutenticacaoOpenAiEditor;
  model: string;
  requestId?: string;
}): Promise<{ ok: true; selection: SelecaoOpenAiEditor } | { ok: false; status: number; error: string }> {
  if (!["subscription", "api_key"].includes(params.authKind) || typeof params.model !== "string" || !params.model.trim() || params.model.length > 200) {
    return { ok: false, status: 422, error: "Escolha uma autenticação e um modelo OpenAI válidos." };
  }
  const connection = await carregarConexaoOpenAiEditor(params.orgId, params.authKind);
  if (!connection) return { ok: false, status: 422, error: "Conexão OpenAI não encontrada nesta organização." };
  const catalogo = await listarCatalogoDaConexaoOpenAiEditor({ ...params, connection });
  if (!catalogo.ok) return catalogo;
  const model = params.model.trim();
  if (!catalogo.models.includes(model)) return { ok: false, status: 422, error: "O modelo escolhido não está disponível para ferramentas do editor nesta conexão OpenAI." };
  const admin = createAdminClient();
  const { data: org, error: erroLeitura } = await admin.from("organizations").select("id, settings").eq("id", params.orgId).maybeSingle();
  if (erroLeitura || !org || org.id !== params.orgId) return { ok: false, status: 500, error: "Não foi possível carregar as preferências desta organização." };
  const settings = org.settings && typeof org.settings === "object" && !Array.isArray(org.settings)
    ? org.settings as Record<string, unknown> : {};
  const settingsNovos = { ...settings, [CHAVE_PREFERENCIA_OPENAI_EDITOR]: { auth_kind: params.authKind, model } };
  let gravacao = admin.from("organizations").update({ settings: settingsNovos }).eq("id", params.orgId);
  // Compare-and-swap avoids overwriting unrelated organization preferences.
  gravacao = org.settings == null ? gravacao.is("settings", null) : gravacao.eq("settings", JSON.stringify(org.settings));
  const { data: salva, error: erroGravacao } = await gravacao.select("id").maybeSingle();
  if (erroGravacao) return { ok: false, status: 500, error: "Não foi possível salvar a seleção OpenAI." };
  if (!salva) return { ok: false, status: 409, error: "As preferências da organização mudaram. Atualize a tela e salve novamente." };
  await audit({
    action: "ai.estudio_openai_editor_settings_updated",
    actorUserId: params.userId, organizationId: params.orgId,
    resourceType: "organization", resourceId: params.orgId,
    metadata: { auth_kind: params.authKind, model }, requestId: params.requestId ?? randomUUID(),
  });
  return { ok: true, selection: { authKind: params.authKind, model, explicit: true, modelAvailable: true } };
}

function escaparHtmlSimples(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function garantirServidorLocalCallbackSiwc(): void {
  if (estadoGlobal.__estudioSiwcCallbackServer) {
    clearTimeout(estadoGlobal.__estudioSiwcCallbackServer.idleTimer);
    estadoGlobal.__estudioSiwcCallbackServer.idleTimer = setTimeout(() => {
      try {
        estadoGlobal.__estudioSiwcCallbackServer?.server.close();
      } catch {
        // Ignora fechamento redundante.
      }
      estadoGlobal.__estudioSiwcCallbackServer = null;
    }, TTL_FLUXO_OAUTH_MS + 30_000);
    return;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || "/";
      const fullUrl = `http://127.0.0.1:${PORTA_CALLBACK_SIWC_LOCAL}${rawUrl}`;
      const parsedUrl = new URL(fullUrl);
      if (parsedUrl.pathname !== "/auth/callback") {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Rota não encontrada.");
        return;
      }

      limparFluxosExpirados();
      const stateParam = parsedUrl.searchParams.get("state") ?? "";
      let estadoVerificado: ReturnType<typeof verificarEstado> = null;
      try {
        estadoVerificado = verificarEstado(stateParam, {
          segredo: env.INTERNAL_SECRET,
          agora: new Date(),
        });
      } catch {
        estadoVerificado = null;
      }

      const fluxo = estadoVerificado
        ? [...fluxosOauthOpenAi.values()].find(
            (f) =>
              f.status === "pending" &&
              f.orgId === estadoVerificado.organizationId &&
              f.nonce === estadoVerificado.nonce &&
              f.userId === estadoVerificado.userId,
          )
        : undefined;

      if (!fluxo) {
        res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Sessão expirada</title></head>` +
            `<body style="background:#0b0f14;color:#f4f7fa;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0">` +
            `<div style="max-width:420px;padding:24px;border:1px solid #f59e0b;border-radius:12px;background:#121923">` +
            `<h2>Sessão de login não encontrada ou expirada</h2>` +
            `<p>Volte ao Estúdio e clique novamente em Conectar Assinatura ChatGPT.</p>` +
            `</div></body></html>`,
        );
        return;
      }

      const conclusao = await concluirLoginOauthOpenAiEstudio({
        orgId: fluxo.orgId,
        userId: fluxo.userId,
        flowId: fluxo.flowId,
        callbackUrl: fullUrl,
        requestId: randomUUID(),
      });

      const cor = conclusao.ok ? "#10b981" : "#f59e0b";
      const titulo = conclusao.ok
        ? "Assinatura ChatGPT conectada!"
        : "Não foi possível concluir o login";
      const detalhe = conclusao.ok
        ? `Conta autenticada${conclusao.email ? ` (${conclusao.email})` : ""} e salva no cofre da empresa. Esta janela fechará sozinha.`
        : conclusao.error;

      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(
        `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escaparHtmlSimples(titulo)}</title></head>` +
          `<body style="background:#0b0f14;color:#f4f7fa;font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0">` +
          `<div style="max-width:440px;padding:24px;border:1px solid ${cor};border-radius:14px;background:#121923">` +
          `<h2 style="margin:0 0 10px;font-size:18px">${escaparHtmlSimples(titulo)}</h2>` +
          `<p style="margin:0;color:#9fb0c3;font-size:14px;line-height:1.5">${escaparHtmlSimples(detalhe)}</p>` +
          `</div>` +
          (conclusao.ok ? `<script>setTimeout(function(){window.close();},900);</script>` : "") +
          `</body></html>`,
      );
    } catch {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Erro interno ao processar o retorno OAuth.");
    }
  });

  server.on("error", () => {
    // Em VPS remota ou se a porta 1455 já estiver ocupada localmente, o fluxo manual por URL colada continua ativo.
    estadoGlobal.__estudioSiwcCallbackServer = null;
  });

  try {
    server.listen(PORTA_CALLBACK_SIWC_LOCAL, "127.0.0.1", () => {
      const idleTimer = setTimeout(() => {
        try {
          server.close();
        } catch {
          // Ignora fechamento redundante.
        }
        estadoGlobal.__estudioSiwcCallbackServer = null;
      }, TTL_FLUXO_OAUTH_MS + 30_000);
      idleTimer.unref?.();
      estadoGlobal.__estudioSiwcCallbackServer = { server, idleTimer };
    });
    server.unref?.();
  } catch {
    estadoGlobal.__estudioSiwcCallbackServer = null;
  }
}

export async function iniciarLoginOauthOpenAiEstudio(params: {
  orgId: string;
  userId: string;
  isPlatformAdmin: boolean;
  requestId: string;
}): Promise<
  | {
      ok: true;
      flowId: string;
      authorizeUrl: string;
      expiresAt: string;
    }
  | { ok: false; error: string }
> {
  limparFluxosExpirados();
  const admin = createAdminClient();

  let ligado = await moduloLigado(admin, "login_codex");
  if (!ligado) {
    if (!params.isPlatformAdmin) {
      return {
        ok: false,
        error:
          "O login por assinatura ChatGPT está desligado nesta instalação. Peça a quem administra o servidor para ativá-lo em /admin/sistema.",
      };
    }
    const ativou = await gravarModulo(admin, "login_codex", true, params.userId);
    if (!ativou) {
      return {
        ok: false,
        error: "Não foi possível habilitar o módulo login_codex no banco da instalação.",
      };
    }
    await audit({
      action: "platform.modulo_updated",
      actorUserId: params.userId,
      organizationId: params.orgId,
      requestId: params.requestId,
      metadata: { modulo: "login_codex", ligado: true, origem: "estudio" },
    });
    ligado = true;
  }

  const extAgentHostId = await lerOuCriarHostIdSiwc(admin);
  if (!extAgentHostId) {
    return {
      ok: false,
      error: "Não foi possível inicializar o identificador SIWC desta instalação.",
    };
  }

  const credencialAnterior = await lerLoginCodex({ admin, orgId: params.orgId });
  const clientIdRegistrado = credencialAnterior?.client_id;
  const nonce = gerarNonceSiwc();
  const agora = new Date();

  let estadoAssinado: string;
  try {
    estadoAssinado = emitirEstado(
      {
        organizationId: params.orgId,
        userId: params.userId,
        authSessionId: clientIdRegistrado ?? CLIENTE_DINAMICO_SIWC,
      },
      {
        segredo: env.INTERNAL_SECRET,
        agora,
        nonce,
      },
    );
  } catch {
    return {
      ok: false,
      error: "Configuração interna de segredo indisponível para assinar o login OAuth.",
    };
  }

  const sessao = criarSessaoPkce(estadoAssinado, {
    nonce,
    ...(clientIdRegistrado ? { clientId: clientIdRegistrado } : {}),
    extAgentHostId,
  });

  const flowId = randomUUID();
  const expiresAtMs = agora.getTime() + TTL_FLUXO_OAUTH_MS;
  fluxosOauthOpenAi.set(flowId, {
    flowId,
    orgId: params.orgId,
    userId: params.userId,
    codeVerifier: sessao.codeVerifier,
    nonce,
    authorizeUrl: sessao.url,
    status: "pending",
    expiresAtMs,
  });

  garantirServidorLocalCallbackSiwc();

  return {
    ok: true,
    flowId,
    authorizeUrl: sessao.url,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function consultarFluxoOauthOpenAiEstudio(params: {
  orgId: string;
  flowId: string;
}): {
  status: "pending" | "authorized" | "failed" | "expired";
  email?: string;
  error?: string;
} {
  limparFluxosExpirados();
  const fluxo = fluxosOauthOpenAi.get(params.flowId);
  if (!fluxo || fluxo.orgId !== params.orgId) {
    return { status: "expired", error: "Sessão de login não encontrada ou expirada." };
  }
  return {
    status: fluxo.status,
    ...(fluxo.email ? { email: fluxo.email } : {}),
    ...(fluxo.error ? { error: fluxo.error } : {}),
  };
}

function traduzirCodigoErroSiwc(codigo: string): string {
  switch (codigo) {
    case "consentimento_recusado":
      return "A autorização foi cancelada na janela da OpenAI.";
    case "retorno_sem_estado":
      return "O endereço colado não contém o código de retorno completo do navegador.";
    case "estado_invalido":
      return "A sessão de login expirou ou já foi utilizada. Inicie novamente.";
    case "registro_incompleto":
      return "A resposta da OpenAI veio sem client_id válido.";
    case "troca_recusada":
      return "Não foi possível concluir a autorização na OpenAI. Inicie um novo login e confirme a autorização uma única vez.";
    case "troca_rede":
      return "O servidor não conseguiu se conectar à OpenAI para concluir o login. Verifique a conexão e inicie um novo login.";
    case "plano_nao_autorizado":
      return "Esta conta ChatGPT não liberou os escopos de uso direto exigidos pela OpenAI.";
    case "identidade_invalida":
      return "Não foi possível validar a assinatura criptográfica do token retornado.";
    case "conta_diferente":
      return "A conta autorizada é diferente da conta anteriormente vinculada. Desconecte a anterior antes de trocar.";
    case "modulo_desligado":
      return "O módulo de login por assinatura está desligado na instalação.";
    default:
      return `Não foi possível concluir o login da assinatura (${codigo}).`;
  }
}

export async function concluirLoginOauthOpenAiEstudio(params: {
  orgId: string;
  userId: string;
  flowId: string;
  callbackUrl: string;
  requestId: string;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<{ ok: true; email?: string } | { ok: false; error: string }> {
  limparFluxosExpirados();
  const fluxo = fluxosOauthOpenAi.get(params.flowId);
  if (!fluxo || fluxo.orgId !== params.orgId || fluxo.userId !== params.userId) {
    return { ok: false, error: traduzirCodigoErroSiwc("estado_invalido") };
  }
  if (fluxo.status === "authorized") {
    return { ok: true, ...(fluxo.email ? { email: fluxo.email } : {}) };
  }

  const falhar = (codigo: string) => {
    const msg = traduzirCodigoErroSiwc(codigo);
    fluxo.status = "failed";
    fluxo.error = msg;
    return { ok: false as const, error: msg };
  };

  const retorno = lerRetornoColado(params.callbackUrl);
  if (!retorno) return falhar("retorno_sem_estado");
  if (retorno.error === "access_denied") return falhar("consentimento_recusado");
  if (!retorno.code) return falhar("retorno_sem_estado");

  let estado: ReturnType<typeof verificarEstado> = null;
  try {
    estado = verificarEstado(retorno.state, { segredo: env.INTERNAL_SECRET, agora: new Date() });
  } catch {
    estado = null;
  }
  if (!estado || estado.organizationId !== params.orgId || estado.userId !== params.userId) {
    return falhar("estado_invalido");
  }
  // Um retorno de outra janela não consome a tentativa que continua aberta.
  if (estado.nonce !== fluxo.nonce) {
    return { ok: false, error: traduzirCodigoErroSiwc("estado_invalido") };
  }

  const clientIdEsperado = estado.authSessionId;
  if (!clientIdEsperado) return falhar("estado_invalido");
  const clientId =
    clientIdEsperado === CLIENTE_DINAMICO_SIWC ? retorno.clientId : clientIdEsperado;
  if (!clientId || (retorno.clientId && retorno.clientId !== clientId)) {
    return falhar("registro_incompleto");
  }

  const admin = createAdminClient();
  const extAgentHostId = await lerOuCriarHostIdSiwc(admin);
  if (!extAgentHostId) return falhar("host_siwc");

  const { error: erroDoNonce } = await admin.from("calendar_oauth_nonces").insert({
    nonce: estado.nonce,
    organization_id: params.orgId,
    user_id: params.userId,
    expira_em: new Date(estado.expiraEmMs).toISOString(),
  });
  if (erroDoNonce) {
    return falhar(erroDoNonce.code === "23505" ? "estado_invalido" : "banco");
  }

  let tokens: Awaited<ReturnType<typeof trocarCodigoPorTokens>>;
  try {
    tokens = await trocarCodigoPorTokens({
      code: retorno.code,
      codeVerifier: fluxo.codeVerifier,
      clientId,
    });
  } catch (erro) {
    // O erro bruto pode incluir a resposta do provedor. Registre só a classificação.
    const motivo = erro instanceof ErroDeToken ? erro.motivo : "inesperado";
    logger.warn("[estudio.ai] falha na troca de autorização OpenAI", {
      requestId: params.requestId,
      motivo,
      status: erro instanceof ErroDeToken ? erro.status : null,
    });
    return falhar(motivo === "rede" ? "troca_rede" : "troca_recusada");
  }

  if (
    !tokens.id_token ||
    !tokens.scopes?.includes("chatgpt.tokens.use.direct") ||
    !tokens.scopes.includes("resource.invoke")
  ) {
    return falhar("plano_nao_autorizado");
  }

  let identidade: { subject: string; email?: string };
  try {
    const jwks = createRemoteJWKSet(new URL(ENDPOINT_DE_JWKS));
    const verificado = await jwtVerify(tokens.id_token, jwks, {
      issuer: "https://auth.openai.com",
      audience: clientId,
    });
    const nonce = verificado.payload.nonce;
    const subject = verificado.payload.sub;
    const email = verificado.payload.email;
    if (nonce !== estado.nonce || typeof subject !== "string" || subject.length === 0) {
      return falhar("identidade_invalida");
    }
    identidade = {
      subject,
      ...(typeof email === "string" ? { email } : {}),
    };
  } catch {
    return falhar("identidade_invalida");
  }

  const credencialAnterior = await lerLoginCodex({ admin, orgId: params.orgId });
  if (credencialAnterior?.subject && credencialAnterior.subject !== identidade.subject) {
    return falhar("conta_diferente");
  }

  tokens = {
    ...tokens,
    client_id: clientId,
    subject: identidade.subject,
    ...(identidade.email ? { email: identidade.email } : {}),
    ext_agent_host_id: extAgentHostId,
    token_type: tokens.token_type ?? "Bearer",
  };

  const gravado = await guardarLoginCodex({
    admin,
    orgId: params.orgId,
    userId: params.userId,
    tokens,
    requestId: params.requestId,
  });
  if (!gravado.ok) return falhar(gravado.motivo);

  await fecharAvisoDaAssinatura(admin, params.orgId).catch(() => "falhou");
  await listarModelosDaAssinatura(params.orgId).catch((erro) => {
    logger.warn("[estudio.ai] assinatura conectada, mas listagem inicial de modelos falhou", {
      organizationId: params.orgId,
      motivo: erro instanceof FalhaAoListarModelosDaAssinatura ? erro.motivo : "desconhecido",
    });
    return null;
  });

  await audit({
    action: "ai.login_codex_conectado",
    actorUserId: params.userId,
    organizationId: params.orgId,
    resourceType: "ai_provider_credential",
    resourceId: gravado.id,
    metadata: { provedor: PROVEDOR_POR_ASSINATURA, origem: "estudio" },
    requestId: params.requestId,
    ip: params.ip ?? null,
    userAgent: params.userAgent ?? null,
  });

  fluxo.status = "authorized";
  fluxo.email = identidade.email;
  fluxo.error = undefined;

  return {
    ok: true,
    ...(identidade.email ? { email: identidade.email } : {}),
  };
}

export async function conectarCredencialValidadaAoVivo(params: {
  orgId: string;
  userId: string;
  provider: "openai" | "anthropic";
  apiKey: string;
  label?: string;
  requestId: string;
}): Promise<
  | {
      ok: true;
      credentialId: string;
      modelsCount: number;
      testedModel: string;
      latencyMs: number;
    }
  | { ok: false; error: string }
> {
  const chaveLimpa = params.apiKey.trim();
  if (chaveLimpa.length < 16) {
    return {
      ok: false,
      error: "Informe uma credencial completa antes de validar.",
    };
  }

  const inicio = Date.now();
  const validacao = await validateProviderKey(params.provider, chaveLimpa);
  if (!validacao.ok) {
    return {
      ok: false,
      error: traduzirErroDeValidacaoDeChave(params.provider, validacao.error),
    };
  }

  const modeloDeProva = escolherModeloPreferido(params.provider, validacao.models, "prova");
  const prova = await provarSaldo(params.provider, chaveLimpa, modeloDeProva);
  if (!prova.ok) {
    return {
      ok: false,
      error: `A API aceitou o formato da chave, mas recusou uma chamada real (${prova.codigo}): ${prova.mensagem}`,
    };
  }
  const latencyMs = Date.now() - inicio;

  const rotuloPadrao =
    params.provider === "anthropic" ? "Claude · Estúdio" : "OpenAI · Estúdio";
  const rotuloFinal = (params.label?.trim() || rotuloPadrao).slice(0, 80);

  const admin = createAdminClient();
  const { data: existente } = await admin
    .from("ai_provider_credentials")
    .select("id")
    .eq("organization_id", params.orgId)
    .eq("provider", params.provider)
    .eq("label", rotuloFinal)
    .maybeSingle();

  let credentialId: string;
  if (existente?.id) {
    const rotacionada = await rotacionarCredencial({
      admin,
      orgId: params.orgId,
      userId: params.userId,
      credentialId: existente.id as string,
      provider: params.provider,
      apiKey: chaveLimpa,
      label: rotuloFinal,
      requestId: params.requestId,
    });
    if (!rotacionada.ok) {
      return {
        ok: false,
        error: `Não foi possível atualizar a credencial no cofre (${rotacionada.motivo}).`,
      };
    }
    credentialId = rotacionada.id;
  } else {
    const guardada = await guardarCredencial({
      admin,
      orgId: params.orgId,
      userId: params.userId,
      provider: params.provider,
      label: rotuloFinal,
      apiKey: chaveLimpa,
      requestId: params.requestId,
    });
    if (!guardada.ok) {
      return {
        ok: false,
        error: `Não foi possível salvar a credencial no cofre (${guardada.motivo}).`,
      };
    }
    credentialId = guardada.id;
  }

  await admin
    .from("ai_provider_credentials")
    .update({
      is_active: true,
      validated_at: new Date().toISOString(),
      validation_error: null,
      models_available: validacao.models,
    })
    .eq("id", credentialId)
    .eq("organization_id", params.orgId);

  return {
    ok: true,
    credentialId,
    modelsCount: validacao.models.length,
    testedModel: modeloDeProva,
    latencyMs,
  };
}

export async function desconectarContaIaEstudio(params: {
  orgId: string;
  userId: string;
  provider: "openai-assinatura" | "openai" | "anthropic";
  credentialId?: string;
  requestId: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const admin = createAdminClient();

  if (params.provider === PROVEDOR_POR_ASSINATURA) {
    const { data: linha } = await admin
      .from("ai_provider_credentials")
      .select("id")
      .eq("organization_id", params.orgId)
      .eq("provider", PROVEDOR_POR_ASSINATURA)
      .maybeSingle();

    const apagou = await desconectarLoginCodex({ admin, orgId: params.orgId });
    if (!apagou) {
      return { ok: false, error: "Não foi possível desconectar a assinatura no banco." };
    }
    if (linha?.id) {
      await audit({
        action: "ai.login_codex_desconectado",
        actorUserId: params.userId,
        organizationId: params.orgId,
        resourceType: "ai_provider_credential",
        resourceId: linha.id as string,
        metadata: { provedor: PROVEDOR_POR_ASSINATURA, origem: "estudio" },
        requestId: params.requestId,
      });
    }
    return { ok: true };
  }

  if (!params.credentialId) {
    return { ok: false, error: "Identificador da credencial não informado." };
  }

  const { data: atualizada, error } = await admin
    .from("ai_provider_credentials")
    .update({ is_active: false })
    .eq("id", params.credentialId)
    .eq("organization_id", params.orgId)
    .eq("provider", params.provider)
    .select("id")
    .maybeSingle();

  if (error || !atualizada) {
    return { ok: false, error: "Credencial não encontrada nesta empresa." };
  }

  await audit({
    action: "ai.credential_updated",
    actorUserId: params.userId,
    organizationId: params.orgId,
    resourceType: "ai_provider_credential",
    resourceId: params.credentialId,
    metadata: { provider: params.provider, is_active: false, origem: "estudio" },
    requestId: params.requestId,
  });

  return { ok: true };
}

export async function testarConexaoVivaEstudio(params: {
  orgId: string;
  provider: ProvedorEditorEstudio;
  authKind?: AutenticacaoOpenAiEditor;
}): Promise<
  | {
      ok: true;
      latencyMs: number;
      authKind: "subscription" | "api_key";
      modelTested: string;
      modelsCount: number;
      accountLabel: string;
    }
  | { ok: false; error: string }
> {
  const inicio = Date.now();
  const diag = await diagnosticarContasIaDoEstudio(params.orgId);
  if (params.authKind && !["subscription", "api_key"].includes(params.authKind)) {
    return { ok: false, error: "Escolha uma autenticação OpenAI válida." };
  }
  const conta = params.provider === "claude" ? diag.claude
    : params.authKind ? diag.openai.connections.find((item) => item.authKind === params.authKind) ?? diag.openai
      : diag.openai;

  if (!conta.connected || !conta.credentialId) {
    return {
      ok: false,
      error:
        params.provider === "claude"
          ? "Nenhuma conta ou credencial Claude (Anthropic) está conectada nesta empresa."
          : "Nenhuma assinatura ChatGPT ou chave OpenAI está conectada nesta empresa.",
    };
  }

  const admin = createAdminClient();

  if (params.provider === "openai" && conta.authKind === "subscription") {
    const tokens = await lerLoginCodexRenovandoSeProxima({ admin, orgId: params.orgId });
    if (!tokens) {
      return {
        ok: false,
        error: "Os tokens da Assinatura ChatGPT expiraram ou foram revogados. Reconecte o login OAuth.",
      };
    }
    try {
      const modelos = await listarModelosDaAssinatura(params.orgId);
      const idsModelos = (modelos ?? []).map((m) => m.model_id);
      const modeloTeste = escolherModeloPreferido(PROVEDOR_POR_ASSINATURA, idsModelos, "prova");
      const registry = createDefaultRegistry();
      const fabricar = registry[PROVEDOR_POR_ASSINATURA];
      if (!fabricar) {
        return { ok: false, error: "Fábrica do provedor de assinatura indisponível." };
      }
      const stream = streamText({
        model: fabricar(tokens.access_token, modeloTeste),
        messages: [{ role: "user", content: "Responda apenas OK." }],
        providerOptions: { openai: { store: false } },
      });
      await stream.text;
      return {
        ok: true,
        latencyMs: Date.now() - inicio,
        authKind: "subscription",
        modelTested: modeloTeste,
        modelsCount: idsModelos.length,
        accountLabel: conta.accountLabel ?? "Assinatura ChatGPT",
      };
    } catch (erro) {
      return {
        ok: false,
        error: `Falha ao testar a Assinatura ChatGPT ao vivo na OpenAI: ${erro instanceof Error ? erro.message : "erro desconhecido"}`,
      };
    }
  }

  const providerBanco = params.provider === "claude" ? "anthropic" : "openai";
  let carregada: Awaited<ReturnType<typeof loadCredential>>;
  try {
    carregada = await loadCredential(conta.credentialId, params.orgId);
  } catch (erro) {
    const motivo =
      erro instanceof CredentialUnavailableError ? erro.reason : "indisponivel";
    return {
      ok: false,
      error: `Credencial indisponível no cofre (${motivo}).`,
    };
  }

  const validacao = await validateProviderKey(providerBanco, carregada.apiKey);
  if (!validacao.ok) {
    await admin
      .from("ai_provider_credentials")
      .update({
        validated_at: null,
        validation_error: validacao.error,
      })
      .eq("id", conta.credentialId)
      .eq("organization_id", params.orgId);

    return {
      ok: false,
      error: traduzirErroDeValidacaoDeChave(providerBanco, validacao.error),
    };
  }

  const modeloTeste = escolherModeloPreferido(providerBanco, validacao.models, "prova");
  const prova = await provarSaldo(providerBanco, carregada.apiKey, modeloTeste);
  if (!prova.ok) {
    return {
      ok: false,
      error: `A chave existe, mas a chamada de geração falhou (${prova.codigo}): ${prova.mensagem}`,
    };
  }

  await admin
    .from("ai_provider_credentials")
    .update({
      validated_at: new Date().toISOString(),
      validation_error: null,
      models_available: validacao.models,
    })
    .eq("id", conta.credentialId)
    .eq("organization_id", params.orgId);

  return {
    ok: true,
    latencyMs: Date.now() - inicio,
    authKind: "api_key",
    modelTested: modeloTeste,
    modelsCount: validacao.models.length,
    accountLabel: conta.accountLabel ?? carregada.label,
  };
}

interface FerramentaMcpEstudio {
  name: string;
  description: string;
  inputSchema: unknown;
}

const TOOLS_OCULTAS_DO_AGENTE_VPS = new Set([
  "get_operation",
  "cancel_operation",
  "export_video",
  "render_remotion",
  "get_remotion_render",
  "cancel_remotion_render",
]);

const TOOLS_DE_LEITURA_OU_CONTROLE = new Set([
  "list_scene_templates",
  "get_edit_request",
  "finish_edit_request",
  "get_editing_guide",
  "list_editing_templates",
  "get_editing_template_context",
  "inspect_frames",
  "list_templates",
  "get_template",
  "get_editor_state",
  "list_media",
  "seek",
  "analyze_audio",
  "transcribe_timeline",
  "get_operation",
  "cancel_operation",
  "list_effects",
  "list_sound_effects",
  "list_music_tracks",
  "list_scenes",
  "verify_timeline",
  "get_remotion_render",
  "cancel_remotion_render",
  "list_workspace_assets",
]);

// Todas as chamadas de ferramentas do agente editor são serializadas por chaveExecucao
// via `serializarPorChave`, impedindo que tool calls paralelas num mesmo step mutem
// ou leiam a timeline concorrentemente no navegador ("Timeline changed. Analyze again.").

const TOOLS_PESADAS_BROWSER = new Set([
  "add_custom_scene",
  "add_template_scene",
  "add_scene",
  "place_behind_speaker",
  "add_emphasis_zoom",
  "generate_elevenlabs_voiceover",
]);

const filaOperacoesSerialPorExecucao = new Map<string, Promise<unknown>>();

function serializarPorChave<T>(chave: string, fn: () => Promise<T>): Promise<T> {
  const anterior = filaOperacoesSerialPorExecucao.get(chave) ?? Promise.resolve();
  const proxima = anterior
    .catch(() => null)
    .then(fn)
    .finally(() => {
      if (filaOperacoesSerialPorExecucao.get(chave) === proxima) {
        filaOperacoesSerialPorExecucao.delete(chave);
      }
    });
  filaOperacoesSerialPorExecucao.set(chave, proxima);
  return proxima;
}

function criarSinalComTimeout(timeoutMs: number, abortSignal?: AbortSignal): AbortSignal {
  const sinalTimeout = AbortSignal.timeout(timeoutMs);
  if (!abortSignal) return sinalTimeout;
  return AbortSignal.any([abortSignal, sinalTimeout]);
}

async function chamarPonteMcpInterna(params: {
  orgId: string;
  projectId: string;
  mcpToken: string;
  body: Record<string, unknown>;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const resposta = await fetch(
    `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/integrations/mcp`,
    {
      method: "POST",
      cache: "no-store",
      headers: {
        ...cabecalhosAssinadosPonteMcpEstudio(),
        "x-estudio-org-id": params.orgId,
        "x-ai-project": params.projectId,
        Authorization: `Bearer ${params.mcpToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(params.body),
      signal: criarSinalComTimeout(params.timeoutMs ?? 75_000, params.abortSignal),
    },
  );

  const json = (await resposta.json().catch(() => null)) as Record<string, unknown> | null;
  if (!resposta.ok) {
    const rawErr = json?.error;
    const msg =
      typeof rawErr === "string"
        ? rawErr
        : rawErr && typeof rawErr === "object" && typeof (rawErr as { message?: unknown }).message === "string"
          ? ((rawErr as { message: string }).message)
          : `Ponte MCP respondeu HTTP ${resposta.status}.`;
    throw new Error(msg);
  }
  return json ?? {};
}

const PADRAO_ERRO_FATAL_SESSAO_MCP =
  /sess[aã]o.*encerrad|nenhum editor conectad|editor n[aã]o est[aá] conectad|ponte mcp respondeu http (?:401|403|404|410)|token mcp inv[aá]lid|ponte mcp n[aã]o autorizada|integration session disconnected|session expired\.?\s*reconnect|invalid or expired mcp token|the editor is offline|the project changed\.?\s*reconnect|n[aã]o est[aá] aberto no editor|abra um projeto no editor e ative a conex[aã]o/i;

export function ehErroFatalDeSessaoMcp(mensagem: string): boolean {
  return PADRAO_ERRO_FATAL_SESSAO_MCP.test(mensagem);
}

export async function notificarFalhaOrfaNoWorkspaceEstudio(params: {
  orgId: string;
  taskId: string;
  message: string;
}): Promise<boolean> {
  try {
    const resposta = await fetch(
      `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace`,
      {
        method: "POST",
        cache: "no-store",
        headers: {
          ...cabecalhosAssinadosDoEstudio({
            orgId: params.orgId,
            userId: "00000000-0000-4000-8000-000000000000",
            role: "admin",
          }),
          "x-opencut-client": "integrations",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "fail_orphan_edit",
          input: {
            taskId: params.taskId,
            message: params.message.slice(0, 3800),
          },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    return resposta.ok;
  } catch {
    return false;
  }
}

function aguardarComAborto(ms: number, abortSignal?: AbortSignal): Promise<void> {
  if (abortSignal?.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const aoAbortar = () => {
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", aoAbortar);
      resolve();
    };
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", aoAbortar);
      resolve();
    }, ms);
    abortSignal?.addEventListener("abort", aoAbortar, { once: true });
  });
}

export async function executarFerramentaComEsperaDeOperacao(params: {
  orgId: string;
  projectId: string;
  mcpToken: string;
  name: string;
  args: unknown;
  serialKey?: string;
  abortSignal?: AbortSignal;
}): Promise<unknown> {
  const run = async (): Promise<unknown> => {
    const timeoutInicial = TOOLS_PESADAS_BROWSER.has(params.name) ? 135_000 : 75_000;
    const resposta = await chamarPonteMcpInterna({
      orgId: params.orgId,
      projectId: params.projectId,
      mcpToken: params.mcpToken,
      timeoutMs: timeoutInicial,
      abortSignal: params.abortSignal,
      body: {
        action: "call",
        name: params.name,
        arguments: params.args ?? {},
        requestId: randomUUID(),
      },
    });

    if (resposta.ok === false) {
      return {
        ok: false,
        error: typeof resposta.error === "string" ? resposta.error : "Falha na ferramenta.",
      };
    }

    const dados = resposta.data as Record<string, unknown> | undefined;
    if (
      dados &&
      typeof dados === "object" &&
      typeof dados.operationId === "string" &&
      dados.status === "running" &&
      params.name !== "get_operation" &&
      params.name !== "cancel_operation"
    ) {
      const opId = dados.operationId;
      let cancelamentoEnviado = false;
      const cancelarOperacaoNoEditor = async () => {
        if (cancelamentoEnviado) return;
        cancelamentoEnviado = true;
        await chamarPonteMcpInterna({
          orgId: params.orgId,
          projectId: params.projectId,
          mcpToken: params.mcpToken,
          timeoutMs: 10_000,
          body: {
            action: "call",
            name: "cancel_operation",
            arguments: { operationId: opId },
            requestId: randomUUID(),
          },
        }).catch(() => null);
      };

      const limite = Date.now() + 15 * 60_000;
      while (Date.now() < limite) {
        if (params.abortSignal?.aborted) {
          await cancelarOperacaoNoEditor();
          throw new Error("Execução do agente cancelada pelo usuário.");
        }
        await aguardarComAborto(400, params.abortSignal);
        if (params.abortSignal?.aborted) {
          await cancelarOperacaoNoEditor();
          throw new Error("Execução do agente cancelada pelo usuário.");
        }

        let poll: Record<string, unknown>;
        try {
          poll = await chamarPonteMcpInterna({
            orgId: params.orgId,
            projectId: params.projectId,
            mcpToken: params.mcpToken,
            timeoutMs: 75_000,
            abortSignal: params.abortSignal,
            body: {
              action: "call",
              name: "get_operation",
              arguments: { operationId: opId, waitSeconds: 10 },
              requestId: randomUUID(),
            },
          });
        } catch (erroPoll) {
          if (params.abortSignal?.aborted) {
            await cancelarOperacaoNoEditor();
            throw new Error("Execução do agente cancelada pelo usuário.");
          }
          throw erroPoll;
        }

        if (poll.ok === false) {
          if (params.abortSignal?.aborted) {
            await cancelarOperacaoNoEditor();
            throw new Error("Execução do agente cancelada pelo usuário.");
          }
          return poll;
        }
        const opData = poll.data as Record<string, unknown> | undefined;
        if (!opData || opData.status !== "running") {
          return opData ?? poll;
        }
        if (params.abortSignal?.aborted) {
          await cancelarOperacaoNoEditor();
          throw new Error("Execução do agente cancelada pelo usuário.");
        }
      }

      await cancelarOperacaoNoEditor();
      if (params.abortSignal?.aborted) {
        throw new Error("Execução do agente cancelada pelo usuário.");
      }
      return {
        ok: false,
        error: `A operação ${opId} excedeu o tempo limite de processamento.`,
      };
    }

    return dados ?? resposta;
  };

  if (params.serialKey) {
    return serializarPorChave(params.serialKey, run);
  }
  return run();
}

function converterSaidaInspectFramesParaModelo(output: unknown) {
  if (!output || typeof output !== "object") {
    return {
      type: "text" as const,
      value: typeof output === "string" ? output : JSON.stringify(output ?? null),
    };
  }
  const obj = output as {
    ok?: unknown;
    error?: unknown;
    frames?: unknown;
    width?: unknown;
    height?: unknown;
  };
  if (obj.ok === false) {
    return {
      type: "error-text" as const,
      value: typeof obj.error === "string" ? obj.error : "Quadros indisponíveis.",
    };
  }
  if (!Array.isArray(obj.frames) || obj.frames.length === 0) {
    return {
      type: "text" as const,
      value: JSON.stringify(output),
    };
  }

  const partes: Array<
    | { type: "text"; text: string }
    | { type: "file"; mediaType: string; data: { type: "data"; data: string } }
  > = [];

  const metadadosSemBase64 = obj.frames.map((raw, idx) => {
    const f = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const imageUrl = typeof f.imageUrl === "string" ? f.imageUrl : "";
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(imageUrl);
    if (match && match[1] && match[2]) {
      partes.push({
        type: "text",
        text: `Quadro ${idx + 1} (${typeof f.timeSeconds === "number" ? `${f.timeSeconds.toFixed(2)}s` : "tempo desconhecido"}):`,
      });
      partes.push({
        type: "file",
        mediaType: match[1],
        data: { type: "data", data: match[2] },
      });
    }
    const copia = { ...f };
    delete copia.imageUrl;
    return copia;
  });

  partes.unshift({
    type: "text",
    text: JSON.stringify({
      width: obj.width,
      height: obj.height,
      frames: metadadosSemBase64,
    }),
  });

  return {
    type: "content" as const,
    value: partes,
  };
}



export function cancelarAgenteEditorNaVps(params: {
  orgId: string;
  taskId: string;
}): { ok: true; cancelled: boolean } {
  const chaveExecucao = `${params.orgId}:${params.taskId}`;
  tentativasPorTaskVps.delete(chaveExecucao);
  const emAndamento = execucoesAgenteVps.get(chaveExecucao);
  if (!emAndamento) {
    return { ok: true, cancelled: false };
  }
  emAndamento.abortController.abort();
  execucoesAgenteVps.delete(chaveExecucao);
  return { ok: true, cancelled: true };
}

export async function dispararAgenteEditorNaVps(params: {
  orgId: string;
  taskId: string;
  projectId: string;
  mcpToken: string;
  providerChoice: ProvedorEditorEstudio;
}): Promise<
  | { ok: true; started: boolean; runId: string; provider: ProvedorEditorEstudio; model: string }
  | { ok: false; error: string }
> {
  const chaveExecucao = `${params.orgId}:${params.taskId}`;
  limparExecucoesOrfasAgenteVps();
  const emAndamento = execucoesAgenteVps.get(chaveExecucao);
  if (emAndamento) {
    return {
      ok: true,
      started: false,
      runId: emAndamento.runId,
      provider: emAndamento.provider,
      model: "em_andamento",
    };
  }

  const agoraTentativaMs = Date.now();
  for (const [k, reg] of tentativasPorTaskVps.entries()) {
    if (agoraTentativaMs - reg.lastStartedAt > JANELA_BLOQUEIO_REDISPARO_TASK_MS) {
      tentativasPorTaskVps.delete(k);
    }
  }
  const historicoTentativa = tentativasPorTaskVps.get(chaveExecucao);
  if (
    historicoTentativa &&
    agoraTentativaMs - historicoTentativa.lastStartedAt <= JANELA_BLOQUEIO_REDISPARO_TASK_MS &&
    historicoTentativa.count >= MAX_TENTATIVAS_POR_TASK_NA_JANELA
  ) {
    const avisoLoop =
      "Proteção de créditos ativada: esta tarefa já foi disparada recentemente e foi bloqueada contra repetição automática em loop. Crie um novo pedido explícito se desejar tentar novamente.";
    const notificouLoop = await chamarPonteMcpInterna({
      orgId: params.orgId,
      projectId: params.projectId,
      mcpToken: params.mcpToken,
      body: {
        action: "call",
        name: "finish_edit_request",
        arguments: {
          result: "blocked",
          summary: avisoLoop,
        },
        requestId: randomUUID(),
      },
    })
      .then((resp) => resp.ok !== false)
      .catch(() => false);
    if (!notificouLoop) {
      await notificarFalhaOrfaNoWorkspaceEstudio({
        orgId: params.orgId,
        taskId: params.taskId,
        message: avisoLoop,
      });
    }
    return { ok: false, error: avisoLoop };
  }

  const runId = randomUUID();
  const abortController = new AbortController();
  let abortadoPorTimeoutGlobal = false;
  let sessaoMcpPerdida = false;
  let detalheSessaoPerdida = "";
  const timerLimiteGlobal = setTimeout(() => {
    abortadoPorTimeoutGlobal = true;
    abortController.abort();
  }, TIMEOUT_MAXIMO_EXECUCAO_EDITOR_MS);
  timerLimiteGlobal.unref?.();

  execucoesAgenteVps.set(chaveExecucao, {
    runId,
    orgId: params.orgId,
    taskId: params.taskId,
    provider: params.providerChoice,
    startedAt: Date.now(),
    abortController,
  });

  const limparReservaExecucao = () => {
    clearTimeout(timerLimiteGlobal);
    if (execucoesAgenteVps.get(chaveExecucao)?.runId === runId) {
      execucoesAgenteVps.delete(chaveExecucao);
    }
  };

  let usarStreamAssinatura = false;
  let chaveOuToken = "";
  let modeloId = "gpt-4.1";
  let fabricarModeloResolvido: NonNullable<ReturnType<typeof createDefaultRegistry>[string]>;

  try {
    const diag = await diagnosticarContasIaDoEstudio(params.orgId);
    if (abortController.signal.aborted) {
      limparReservaExecucao();
      return { ok: false, error: "Execução do agente cancelada pelo usuário." };
    }

    const contaEscolhida = params.providerChoice === "claude" ? diag.claude : diag.openai;

    if (!contaEscolhida.connected || !contaEscolhida.credentialId) {
      const mensagemBloqueio =
        params.providerChoice === "claude"
          ? "A conta Claude (Anthropic) está desconectada nesta empresa. Abra Configurações → Integrações para conectar e validar sua credencial Claude, ou escolha OpenAI."
          : contaEscolhida.lastError || "A autenticação OpenAI selecionada está desconectada nesta empresa. Reconecte-a ou escolha outra forma de autenticação em Configurações → Integrações.";

      if (!abortController.signal.aborted) {
        const notificouPonte = await chamarPonteMcpInterna({
          orgId: params.orgId,
          projectId: params.projectId,
          mcpToken: params.mcpToken,
          body: {
            action: "call",
            name: "finish_edit_request",
            arguments: {
              result: "blocked",
              summary: mensagemBloqueio,
            },
            requestId: randomUUID(),
          },
        })
          .then((resp) => resp.ok !== false)
          .catch(() => false);
        if (!notificouPonte) {
          await notificarFalhaOrfaNoWorkspaceEstudio({
            orgId: params.orgId,
            taskId: params.taskId,
            message: mensagemBloqueio,
          });
        }
      }

      limparReservaExecucao();
      if (abortController.signal.aborted) {
        return { ok: false, error: "Execução do agente cancelada pelo usuário." };
      }
      return { ok: false, error: mensagemBloqueio };
    }

    const admin = createAdminClient();
    const registry = createDefaultRegistry();
    modeloId = contaEscolhida.preferredModel ?? "gpt-4.1";
    let providerChaveRegistry: string = params.providerChoice === "claude" ? "anthropic" : "openai";

    if (params.providerChoice === "openai" && !diag.openai.selection.model) {
      limparReservaExecucao();
      return { ok: false, error: "Escolha um modelo disponível para a autenticação OpenAI selecionada nas configurações do Estúdio." };
    }

    if (params.providerChoice === "openai" && contaEscolhida.authKind === "subscription") {
      const tokens = await lerLoginCodexRenovandoSeProxima({ admin, orgId: params.orgId });
      if (abortController.signal.aborted) {
        limparReservaExecucao();
        return { ok: false, error: "Execução do agente cancelada pelo usuário." };
      }
      if (!tokens) {
        const msg = "A Assinatura ChatGPT precisa ser reconectada em Configurações → Integrações.";
        if (!abortController.signal.aborted) {
          const notificouPonte = await chamarPonteMcpInterna({
            orgId: params.orgId,
            projectId: params.projectId,
            mcpToken: params.mcpToken,
            body: {
              action: "call",
              name: "finish_edit_request",
              arguments: { result: "blocked", summary: msg },
              requestId: randomUUID(),
            },
          })
            .then((resp) => resp.ok !== false)
            .catch(() => false);
          if (!notificouPonte) {
            await notificarFalhaOrfaNoWorkspaceEstudio({
              orgId: params.orgId,
              taskId: params.taskId,
              message: msg,
            });
          }
        }
        limparReservaExecucao();
        if (abortController.signal.aborted) {
          return { ok: false, error: "Execução do agente cancelada pelo usuário." };
        }
        return { ok: false, error: msg };
      }
      usarStreamAssinatura = true;
      providerChaveRegistry = PROVEDOR_POR_ASSINATURA;
      chaveOuToken = tokens.access_token;
      modeloId = contaEscolhida.preferredModel ?? "gpt-5";
    } else {
      try {
        const cred = await loadCredential(contaEscolhida.credentialId, params.orgId);
        if (abortController.signal.aborted) {
          limparReservaExecucao();
          return { ok: false, error: "Execução do agente cancelada pelo usuário." };
        }
        chaveOuToken = cred.apiKey;
      } catch {
        limparReservaExecucao();
        if (abortController.signal.aborted) {
          return { ok: false, error: "Execução do agente cancelada pelo usuário." };
        }
        return { ok: false, error: "Não foi possível abrir a credencial ativa no cofre da empresa." };
      }
    }

    if (params.providerChoice === "openai") {
      const authKind = diag.openai.selection.authKind;
      const connection = diag.openai.connections.find((item) => item.authKind === authKind)!;
      const catalogo = await listarCatalogoDaConexaoOpenAiEditor({
        orgId: params.orgId, authKind, connection,
        ...(authKind === "api_key" ? { apiKey: chaveOuToken } : {}),
      });
      if (abortController.signal.aborted) {
        limparReservaExecucao();
        return { ok: false, error: "Execução do agente cancelada pelo usuário." };
      }
      if (!catalogo.ok) {
        limparReservaExecucao();
        return { ok: false, error: catalogo.error };
      }
      if (!catalogo.models.includes(modeloId)) {
        limparReservaExecucao();
        return { ok: false, error: "O modelo selecionado não está disponível nesta conexão OpenAI. Atualize os modelos e salve uma nova escolha; nenhuma outra forma de cobrança foi utilizada." };
      }
    }

    const candidatoModelo = registry[providerChaveRegistry];
    if (!candidatoModelo) {
      limparReservaExecucao();
      return { ok: false, error: "Provedor de modelo indisponível no servidor." };
    }
    fabricarModeloResolvido = candidatoModelo;

    if (abortController.signal.aborted) {
      limparReservaExecucao();
      return { ok: false, error: "Execução do agente cancelada pelo usuário." };
    }
  } catch (erroPrep) {
    limparReservaExecucao();
    throw erroPrep;
  }

  const fabricarModelo = fabricarModeloResolvido;
  tentativasPorTaskVps.set(chaveExecucao, {
    count: (historicoTentativa?.count ?? 0) + 1,
    lastStartedAt: Date.now(),
  });

  void (async () => {
    let chamouFinish = false;
    let executouMutacao = false;
    let inspecoesDeQuadrosRealizadas = 0;
    let leiturasDeSkill = 0;
    const usosPorPasso: UsoEditor[] = [];
    let usoTotalReportado: unknown;
    let modeloTerminou = false;
    const registrarUso = async (phase: "step" | "summary" | "editorial_plan" | "editorial_gate", metadata: Record<string, unknown>) => {
      await audit({
        action: "ai.estudio_editor_usage_recorded", organizationId: params.orgId,
        resourceType: "estudio_edit_task", resourceId: params.taskId, requestId: runId,
        metadata: { phase, runId, projectId: params.projectId, provider: params.providerChoice,
          model: modeloId, authKind: usarStreamAssinatura ? "subscription" : "api_key", ...metadata },
      });
    };
    const registrarPasso = async (step: { usage: unknown; toolCalls: readonly { toolName: string }[] }) => {
      const usage = normalizarUsoEditor(step.usage);
      usosPorPasso.push(usage);
      await registrarUso("step", { step: usosPorPasso.length, usage,
        toolNames: step.toolCalls.map(call => call.toolName) });
    };
    const consultarSkills = async (body: Record<string, unknown>) => {
      try {
        const resposta = await fetch(
          `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace/native-skills`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...cabecalhosAssinadosDoEstudio({ orgId: params.orgId, userId: "", role: "native-editor" }),
            },
            body: JSON.stringify(body),
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.any([abortController.signal, AbortSignal.timeout(8_000)]),
          },
        );
        if (resposta.ok) return await resposta.json();
      } catch {
        // The editing guide remains available if the optional library is offline.
      }
      return { ok: false, error: "Biblioteca de skills do Estúdio indisponível." };
    };
    try {
      const catalogoResp = await chamarPonteMcpInterna({
        orgId: params.orgId,
        projectId: params.projectId,
        mcpToken: params.mcpToken,
        abortSignal: abortController.signal,
        body: { action: "list" },
      });
      const listaBruta = Array.isArray(catalogoResp.tools)
        ? (catalogoResp.tools as FerramentaMcpEstudio[])
        : [];
      if (listaBruta.length === 0) {
        throw new Error("Nenhuma ferramenta MCP disponível no editor conectado.");
      }

      // Read only this tenant/task through the existing worker-scoped route.
      // The original brief must not be inferred from ASR, filenames or the
      // worker's appended instructions (which mention tools not requested).
      const workspaceResponse = await fetch(`${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace`, {
        method: "POST", cache: "no-store", redirect: "error",
        headers: { "content-type": "application/json", "x-opencut-client": "integrations",
          ...cabecalhosAssinadosDoEstudio({ orgId: params.orgId, userId: params.taskId, role: "native-editor-worker" }) },
        body: JSON.stringify({ action: "snapshot" }),
        signal: AbortSignal.any([abortController.signal, AbortSignal.timeout(10_000)]),
      });
      if (!workspaceResponse.ok) throw new Error("Não foi possível conferir o pedido original antes do planejamento.");
      const workspace = await workspaceResponse.json() as { tasks?: Array<{ id?: string; prompt?: string }>; assets?: Array<{ id: string; kind: string }> };
      const pedidoOriginal = workspace.tasks?.find(task => task.id === params.taskId)?.prompt;
      if (!pedidoOriginal?.trim()) throw new Error("O pedido original desta tarefa não está disponível para o planejamento.");
      const editorial = new NativeEditorialContract(pedidoOriginal, listaBruta.filter(item => !TOOLS_OCULTAS_DO_AGENTE_VPS.has(item.name)).map(item => item.name),
        (workspace.assets ?? []).filter(asset => asset.kind === "brand").map(asset => asset.id));
      const lerTimelineCompleta = async () => {
        const tracks = new Map<string, Record<string, unknown>>();
        let state: Record<string, unknown> = {};
        let offset = 0;
        for (let page = 0; page < 10; page++) {
          const response = await executarFerramentaComEsperaDeOperacao({ ...params, name: "get_editor_state",
            args: { offset, limit: 100, includeAnimations: true }, serialKey: chaveExecucao, abortSignal: abortController.signal });
          if (!response || typeof response !== "object" || (response as { ok?: boolean }).ok === false) throw new Error("Leitura da timeline indisponível para conferir o plano.");
          state = response as Record<string, unknown>;
          if (!state.project || typeof state.project !== "object" || (state.project as { id?: unknown }).id !== params.projectId) throw new Error("A timeline ativa não corresponde ao projeto desta tarefa.");
          for (const track of (Array.isArray(state.tracks) ? state.tracks : []) as Array<Record<string, unknown>>) {
            const previous = tracks.get(String(track.id));
            tracks.set(String(track.id), { ...track, elements: [
              ...(Array.isArray(previous?.elements) ? previous.elements : []), ...(Array.isArray(track.elements) ? track.elements : []),
            ] });
          }
          if (typeof state.nextOffset !== "number") return { ...state, tracks: [...tracks.values()], nextOffset: null };
          if (state.nextOffset <= offset) break;
          offset = state.nextOffset;
        }
        throw new Error("A timeline excede o limite de conferência desta execução; o projeto foi preservado sem declarar conclusão.");
      };
      const avaliarEntregaEditorial = async () => {
        const assessment = editorial.evaluate(await lerTimelineCompleta());
        await registrarUso("editorial_gate", { policyVersion: EDITORIAL_POLICY.version, ...assessment });
        return assessment;
      };

      const toolsSdk: ToolSet = {
        submit_editorial_plan: tool({
          description: "Registra o plano público de execução ANTES de editar. Leia pedido, fontes, transcrição e catálogos relevantes; escolha funções e intervalos reais. Use o schema e a versão da política. Não inclua raciocínio privado. O plano e suas aplicações serão conferidos antes de concluir; pode revisá-lo sem apagar requisitos do pedido.",
          inputSchema: jsonSchema<Record<string, unknown>>(EDITORIAL_PLAN_SCHEMA),
          execute: args => serializarPorChave(`${chaveExecucao}:editorial`, async () => {
            if (chamouFinish) return { ok: false, error: "O pedido já foi encerrado." };
            const receipt = editorial.submit(args, await lerTimelineCompleta());
            if (receipt.ok) await registrarUso("editorial_plan", { policyVersion: EDITORIAL_POLICY.version, plan: editorial.plan });
            return receipt;
          }),
        }),
        list_studio_skills: tool({
          description: "Lista as orientações do Estúdio nativo. Consulte apenas se precisar de uma técnica adicional ao Cérebro.",
          inputSchema: z.strictObject({}),
          execute: () => consultarSkills({ action: "list" }),
        }),
        read_studio_skill: tool({
          description: "Lê um trecho de uma orientação listada em list_studio_skills. Use somente as instruções relevantes e as ferramentas que esta sessão oferece.",
          inputSchema: z.strictObject({
            id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,95}$/),
            file: z.string().max(240).optional(),
            offset: z.number().int().min(0).max(2_097_152).optional(),
          }),
          execute: async (args) => {
            if (leiturasDeSkill >= 3) return { ok: false, error: "Limite de leituras desta edição atingido." };
            leiturasDeSkill++;
            return consultarSkills({ action: "read", ...args, maxCharacters: 4500 });
          },
        }),
      };
      for (const item of listaBruta) {
        if (!item?.name || TOOLS_OCULTAS_DO_AGENTE_VPS.has(item.name)) continue;
        const schemaLimpo = limparJsonSchemaParaTool(item.inputSchema);
        toolsSdk[item.name] = tool({
          description: item.description || item.name,
          inputSchema: jsonSchema<Record<string, unknown>>(schemaLimpo),
          ...(item.name === "inspect_frames"
            ? {
                toModelOutput: ({ output }) => converterSaidaInspectFramesParaModelo(output),
              }
            : {}),
          execute: (args) => serializarPorChave(`${chaveExecucao}:editorial`, async () => {
            try {
              if (chamouFinish) return { ok: false, error: "O pedido já foi encerrado; nenhuma nova alteração foi executada." };
              const mutacao = !TOOLS_DE_LEITURA_OU_CONTROLE.has(item.name);
              if (mutacao && !editorial.plan) return { ok: false, error: "Registre primeiro submit_editorial_plan após ler o pedido e o catálogo relevante. Nenhuma alteração foi executada." };
              let argumentos = args;
              if (item.name === "finish_edit_request" && args.result === "done") {
                const assessment = await avaliarEntregaEditorial();
                if (!assessment.ok) {
                  editorial.finishFailures++;
                  if (editorial.finishFailures <= EDITORIAL_POLICY.maxFinishRepairs) return {
                    ok: false, code: "EDITORIAL_REQUIREMENTS_UNMET", errors: assessment.errors,
                    repairsRemaining: EDITORIAL_POLICY.maxFinishRepairs - editorial.finishFailures,
                    error: "A edição ainda não cumpre o plano/pedido. Aplique os itens faltantes e confira; se for impossível, encerre com result:'blocked' e explique as pendências. Não retire recursos pedidos para passar no teste.",
                  };
                  argumentos = { result: "blocked", summary: `Projeto parcial preservado. Após duas oportunidades de correção, faltam requisitos verificáveis: ${assessment.errors.join(" ").slice(0, 3000)}` };
                }
              }
              if (item.name === "inspect_frames") {
                if (inspecoesDeQuadrosRealizadas >= MAX_INSPECOES_DE_QUADROS_POR_EXECUCAO) {
                  return {
                    ok: false,
                    error: `Limite de ${MAX_INSPECOES_DE_QUADROS_POR_EXECUCAO} inspeções visuais atingido. Não remova recursos pedidos nem declare revisão inexistente. Se as alterações finais ainda não foram inspecionadas, preserve o projeto e encerre com result:'blocked', explicando a revisão pendente.`,
                  };
                }
                inspecoesDeQuadrosRealizadas += 1;
              }
              const retorno = await executarFerramentaComEsperaDeOperacao({
                orgId: params.orgId,
                projectId: params.projectId,
                mcpToken: params.mcpToken,
                name: item.name,
                args: argumentos,
                serialKey: chaveExecucao,
                abortSignal: abortController.signal,
              });
              const houveErro =
                Boolean(retorno) &&
                typeof retorno === "object" &&
                ((retorno as { ok?: unknown }).ok === false || ["failed", "cancelled", "running"].includes(String((retorno as { status?: unknown }).status)));
              if (houveErro) {
                const msgErro =
                  typeof (retorno as { error?: unknown }).error === "string"
                    ? ((retorno as { error: string }).error)
                    : "";
                if (msgErro && ehErroFatalDeSessaoMcp(msgErro)) {
                  sessaoMcpPerdida = true;
                  detalheSessaoPerdida = msgErro;
                  abortController.abort();
                  throw new Error(msgErro);
                }
              } else {
                editorial.observe(item.name, argumentos, retorno, mutacao);
                if (item.name === "finish_edit_request") {
                  chamouFinish = true;
                } else if (!TOOLS_DE_LEITURA_OU_CONTROLE.has(item.name)) {
                  executouMutacao = true;
                }
              }
              return retorno;
            } catch (erroTool) {
              const msgErro =
                erroTool instanceof Error
                  ? erroTool.message
                  : "Falha ao executar ferramenta no editor.";
              if (ehErroFatalDeSessaoMcp(msgErro)) {
                sessaoMcpPerdida = true;
                detalheSessaoPerdida = msgErro;
                abortController.abort();
                throw erroTool instanceof Error ? erroTool : new Error(msgErro);
              }
              if (abortController.signal.aborted) throw erroTool;
              return {
                ok: false,
                error: msgErro,
              };
            }
          }),
        });
      }

      const modeloInstancia = fabricarModelo(chaveOuToken, modeloId);
      const mensagensIniciais = [
        {
          role: "user" as const,
          content:
            "Edite o vídeo aberto no editor conforme o pedido pendente. Comece chamando get_edit_request e encerre obrigatoriamente com finish_edit_request.",
        },
      ];

      const LIMITE_PASSOS = 48;
      let textoFinal = "";
      let totalPassos = 0;
      if (usarStreamAssinatura) {
        let erroDoStream: unknown = null;
        const converterErroDoStream = (causa: unknown): Error => {
          if (causa instanceof Error) return causa;
          if (
            causa &&
            typeof causa === "object" &&
            typeof (causa as { message?: unknown }).message === "string"
          ) {
            return new Error((causa as { message: string }).message);
          }
          return new Error(String(causa));
        };
        // Compatibilidade Codex SIWC: mantemos apenas `store: false` e omitimos `reasoning.encrypted_content`.
        const resultado = streamText({
          model: modeloInstancia,
          system: INSTRUCAO_SISTEMA_EDITOR_VPS,
          messages: mensagensIniciais,
          tools: toolsSdk,
          stopWhen: stepCountIs(LIMITE_PASSOS),
          abortSignal: abortController.signal,
          onStepFinish: registrarPasso,
          onError: ({ error }) => {
            erroDoStream = error;
          },
          providerOptions: {
            openai: {
              store: false,
            },
          },
        });
        try {
          const [textoResolvido, passosResolvidos, usoResolvido] = await Promise.all([
            resultado.text,
            resultado.steps,
            resultado.totalUsage,
          ]);
          textoFinal = textoResolvido;
          totalPassos = passosResolvidos.length;
          usoTotalReportado = usoResolvido;
          modeloTerminou = true;
        } catch (erroAwaitStream) {
          if (erroDoStream !== null) {
            throw converterErroDoStream(erroDoStream);
          }
          throw erroAwaitStream;
        }
        if (erroDoStream !== null && !chamouFinish) {
          throw converterErroDoStream(erroDoStream);
        }
      } else {
        const resultado = await generateText({
          model: modeloInstancia,
          system: INSTRUCAO_SISTEMA_EDITOR_VPS,
          messages: mensagensIniciais,
          tools: toolsSdk,
          stopWhen: stepCountIs(LIMITE_PASSOS),
          abortSignal: abortController.signal,
          onStepFinish: registrarPasso,
        });
        textoFinal = resultado.text;
        totalPassos = resultado.steps.length;
        usoTotalReportado = resultado.totalUsage;
        modeloTerminou = true;
      }

      if (sessaoMcpPerdida) {
        throw new Error(
          detalheSessaoPerdida || "A conexão com a linha do tempo do navegador foi perdida.",
        );
      }
      if (abortadoPorTimeoutGlobal) {
        throw new Error("O tempo limite de 8 minutos da edição foi atingido.");
      }

      if (!chamouFinish && !abortController.signal.aborted) {
        const estourouPassos = totalPassos >= LIMITE_PASSOS;
        let timelineVerificadaOk = false;
        let avisosVerificacao = "";
        if (executouMutacao && !estourouPassos) {
          try {
            const verificacao = await executarFerramentaComEsperaDeOperacao({
              orgId: params.orgId,
              projectId: params.projectId,
              mcpToken: params.mcpToken,
              name: "verify_timeline",
              args: {},
              serialKey: chaveExecucao,
              abortSignal: abortController.signal,
            });
            editorial.observe("verify_timeline", {}, verificacao, false);
            const verObj =
              verificacao && typeof verificacao === "object"
                ? (verificacao as {
                    ok?: unknown;
                    status?: unknown;
                    error?: unknown;
                    warnings?: unknown;
                    result?: { ok?: unknown; warnings?: unknown };
                  })
                : null;
            const okDireto =
              Boolean(verObj) && verObj?.ok !== false && verObj?.status !== "failed";
            const okAninhado = !verObj?.result || verObj.result.ok !== false;
            timelineVerificadaOk = okDireto && okAninhado;
            const listaWarnings = Array.isArray(verObj?.result?.warnings)
              ? verObj.result.warnings
              : Array.isArray(verObj?.warnings)
                ? verObj.warnings
                : [];
            if (!timelineVerificadaOk && listaWarnings.length > 0) {
              avisosVerificacao = listaWarnings
                .filter((w): w is string => typeof w === "string")
                .join("; ");
            } else if (!timelineVerificadaOk && typeof verObj?.error === "string") {
              avisosVerificacao = verObj.error;
            }
          } catch (erroVerificacao) {
            timelineVerificadaOk = false;
            avisosVerificacao =
              erroVerificacao instanceof Error ? erroVerificacao.message : "";
          }
        }

        const assessment = await avaliarEntregaEditorial();
        const resultadoFinal: "done" | "blocked" =
          executouMutacao && !estourouPassos && assessment.ok ? "done" : "blocked";
        const resumoFinal =
          resultadoFinal === "done"
            ? textoFinal.trim().slice(0, 1500) ||
              "Edição concluída na linha do tempo pelo agente da empresa."
            : !assessment.ok
              ? `Projeto parcial preservado; requisitos ainda não comprovados: ${[...assessment.errors, ...(avisosVerificacao ? [avisosVerificacao] : [])].join(" ").slice(0, 2500)}`
            : estourouPassos
              ? `O agente atingiu o limite de ${LIMITE_PASSOS} passos sem finalizar o pedido. Revise o projeto parcial na linha do tempo ou envie uma direção mais enxuta.`
              : executouMutacao && avisosVerificacao
                ? `O agente encerrou sem finalizar porque a conferência da linha do tempo apontou pendências (${avisosVerificacao.slice(0, 800)}).`
                : textoFinal.trim().slice(0, 1500) ||
                  "O agente encerrou sem aplicar alterações na linha do tempo.";

        const fechouNaPonte = await executarFerramentaComEsperaDeOperacao({
          orgId: params.orgId,
          projectId: params.projectId,
          mcpToken: params.mcpToken,
          name: "finish_edit_request",
          args: {
            result: resultadoFinal,
            summary: resumoFinal,
          },
          serialKey: chaveExecucao,
        })
          .then(
            (resp) =>
              Boolean(resp) &&
              typeof resp === "object" &&
              (resp as { ok?: unknown }).ok !== false,
          )
          .catch(() => false);

        if (!fechouNaPonte && resultadoFinal === "blocked") {
          await notificarFalhaOrfaNoWorkspaceEstudio({
            orgId: params.orgId,
            taskId: params.taskId,
            message: resumoFinal,
          });
        }
      }
    } catch (erro) {
      const detalhe = erro instanceof Error ? erro.message : "Falha inesperada na execução.";
      if (!sessaoMcpPerdida && ehErroFatalDeSessaoMcp(detalhe)) {
        sessaoMcpPerdida = true;
        detalheSessaoPerdida = detalhe;
      }

      if (
        abortController.signal.aborted &&
        !abortadoPorTimeoutGlobal &&
        !sessaoMcpPerdida
      ) {
        return;
      }

      const nomeProvedor = params.providerChoice === "claude" ? "Claude" : "OpenAI";
      const summary = abortadoPorTimeoutGlobal
        ? `O tempo limite de 8 minutos da edição foi atingido antes da conclusão com ${nomeProvedor}. Envie um pedido mais enxuto ou reduza a quantidade de clipes.`
        : sessaoMcpPerdida
          ? detalheSessaoPerdida || "A conexão com a linha do tempo do navegador foi perdida."
          : `Não foi possível concluir a edição com ${nomeProvedor}: ${detalhe.slice(0, 800)}`;

      logger.warn("[estudio.ai] execução do agente editor na VPS falhou", {
        organizationId: params.orgId,
        taskId: params.taskId,
        provider: params.providerChoice,
        abortadoPorTimeoutGlobal,
        sessaoMcpPerdida,
        detalhe: sessaoMcpPerdida ? detalheSessaoPerdida || detalhe : detalhe,
      });

      if (!chamouFinish) {
        let fechouNaPonte = false;
        if (!sessaoMcpPerdida) {
          fechouNaPonte = await chamarPonteMcpInterna({
            orgId: params.orgId,
            projectId: params.projectId,
            mcpToken: params.mcpToken,
            timeoutMs: 15_000,
            body: {
              action: "call",
              name: "finish_edit_request",
              arguments: {
                result: "blocked",
                summary,
              },
              requestId: randomUUID(),
            },
          })
            .then((resp) => resp.ok !== false)
            .catch(() => false);
        }

        if (sessaoMcpPerdida || !fechouNaPonte) {
          await notificarFalhaOrfaNoWorkspaceEstudio({
            orgId: params.orgId,
            taskId: params.taskId,
            message: summary,
          });
        }
      }
    } finally {
      clearTimeout(timerLimiteGlobal);
      if (execucoesAgenteVps.get(chaveExecucao)?.runId === runId) {
        execucoesAgenteVps.delete(chaveExecucao);
      }
      await registrarUso("summary", {
        ...resumirUsoEditor(usosPorPasso, usoTotalReportado), modeloTerminou,
        finishEditRequestCalled: chamouFinish, mutationPerformed: executouMutacao,
        aborted: abortController.signal.aborted,
      });
    }
  })();

  return {
    ok: true,
    started: true,
    runId,
    provider: params.providerChoice,
    model: modeloId,
  };
}
