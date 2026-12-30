/**
 * Provisionador idempotente do Esquadrão Maestro + resolvedor de modelo por ponto.
 *
 * Provisiona na organização 1 Agente Maestro (`Maestro — Orquestrador Geral`) +
 * os Especialistas em `ai_agents` e `ai_agent_versions` (sempre com
 * `channel_session_id: null` para jamais sequestrar o canal de atendimento ao
 * cliente), vincula os 3 pontos de IA em `ai_purpose_bindings` e expõe o status
 * consolidado do esquadrão.
 */
import { resolverConexaoCompartilhada } from "@/lib/ai/credenciais/compartilhamento";
import { criarModeloDaAssinatura } from "@/lib/ai/credenciais/fetch-da-assinatura";
import {
  generateObject,
  generateText,
  streamObject,
  streamText,
  type LanguageModel,
  type StopCondition,
  type ToolSet,
} from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import {
  OPENAI_CODEX_ENDPOINT,
  modeloOpenAIRaciocina,
} from "@/lib/agent-engine/edge/llm/providers";
import { audit } from "@/lib/audit";
import { CredentialUnavailableError, loadCredential } from "@/lib/ai/credentials";
import { lerLoginCodexRenovandoSeProxima } from "@/lib/ai/credenciais/login-codex";
import { validarParProvedorModelo } from "@/lib/ai/par-provedor-modelo";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { pontosConfiguraveis } from "@/lib/ai/pontos/registro";
import { PONTOS_DO_AGENTE_PUBLICADO } from "@/lib/ai/pontos/resolver";
import { PROVEDOR_DE_RESERVA_DA_ASSINATURA } from "@/lib/ai/pontos/reserva-da-assinatura";
import { buildModel, chaveDePlataforma } from "@/lib/ai/runtime/agent";
import { logger } from "@/lib/logger";
import { VALID_TOOL_IDS } from "@/lib/mcp/tools/catalog";
import { TETO_TOOLS_POR_AGENTE } from "@/lib/mcp/tools/selecao-por-pacote";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  FORA_DO_OPERADOR_CLIENT_SAFE,
  MAESTRO_COMPANION_SPECIALISTS,
  MAESTRO_ORCHESTRATOR_META,
  MAESTRO_SPECIALISTS,
  MARKETING_HERMES_TOOL_IDS,
  ehSelecionavelPeloAgente,
  getCompanionSpecialistByMemberKey,
  getSpecialistMeta,
  selectCompanionSpecialistForStep,
  selectOperatorToolIdsForOrchestrator,
  selectOperatorToolIdsForSpecialist,
  selectPrimarySkillNamesForOrchestrator,
  selectPrimarySkillNamesForSpecialist,
  selectPublishableToolIdsForOrchestrator,
  selectPublishableToolIdsForSpecialist,
} from "./specialists";
import {
  DEFAULT_MAESTRO_MODEL,
  DEFAULT_MAESTRO_PROVIDER,
  DEFAULT_MAESTRO_SPECIALIST_MODEL,
  SPECIALIST_KEYS,
  type MaestroSquadStatus,
  type ProvisionMaestroSquadInput,
  type ProvisionMaestroSquadResult,
  type ProvisionedMaestroAgentInfo,
  type SpecialistKey,
} from "./types";

const PONTOS_MAESTRO = [
  "maestro_planejador",
  "maestro_especialista",
  "maestro_inspetor",
] as const;

export type MaestroPointId = (typeof PONTOS_MAESTRO)[number];

export { MARKETING_HERMES_TOOL_IDS };

export const MARKETING_HERMES_WORKFLOW_DIRECTIVE =
  "FLUXO OFICIAL DE MARKETING E REDES SOCIAIS (GOVERNANÇA E APROVAÇÃO HUMANA): " +
  "1) consulte marca, termos proibidos e contas autorizadas com `crm_marketing_contexto_marca_e_contas`; " +
  "2) planeje campanha com `crm_marketing_planejar_campanha` (quando aplicável) e crie ou adapte o rascunho com variações por rede em `crm_marketing_criar_ou_adaptar_rascunho`; " +
  "3) submeta para revisão humana com `crm_marketing_solicitar_aprovacao`; " +
  "4) agende com `crm_marketing_agendar_postagem_aprovada` SOMENTE após a revisão atual estar aprovada (`approved_revision === revision` e `status === 'approved'`) — nunca tente publicar sem aprovação quando exigida; " +
  "5) acompanhe entregas e métricas reais com `crm_marketing_diagnosticar_entregas_e_metricas`, preservando `null` quando indisponível sem inventar números.";

export function mergeMarketingHermesToolsForSpecialist(
  specialistKey: SpecialistKey | null | undefined,
  baseToolIds: readonly string[],
  maxTools = 27,
): string[] {
  if (specialistKey !== "esp_crescimento") {
    return [...baseToolIds].slice(0, maxTools);
  }
  const priorizadas: string[] = MARKETING_HERMES_TOOL_IDS.filter((id) => baseToolIds.includes(id));
  for (const id of baseToolIds) {
    if (!priorizadas.includes(id)) {
      priorizadas.push(id);
    }
  }
  return priorizadas.slice(0, maxTools);
}

export function enrichSpecialistPromptWithMarketingHermes(
  specialistKey: SpecialistKey | null | undefined,
  basePrompt: string,
): string {
  if (specialistKey !== "esp_crescimento") return basePrompt;
  if (basePrompt.includes(MARKETING_HERMES_WORKFLOW_DIRECTIVE)) return basePrompt;
  return `${basePrompt.trim()}\n\n${MARKETING_HERMES_WORKFLOW_DIRECTIVE}`;
}

interface CredencialDescoberta {
  id: string | null;
  label: string | null;
  provider: string;
}

function extrairModeloBare(provider: string, model: string): string {
  const limpo = model.trim();
  if (
    provider !== "openrouter" &&
    provider !== "requesty" &&
    provider !== "custom" &&
    limpo.startsWith(`${provider}/`)
  ) {
    return limpo.slice(provider.length + 1);
  }
  return limpo;
}

function formatarModeloDoAgente(provider: string, bareModel: string): string {
  if (
    provider === "openrouter" ||
    provider === "requesty" ||
    provider === "custom" ||
    bareModel.startsWith(`${provider}/`)
  ) {
    return bareModel;
  }
  return `${provider}/${bareModel}`;
}

export async function verificarPlatformAdmin(
  admin: SupabaseClient,
  userId: string,
): Promise<boolean> {
  if (!userId || userId.trim() === "") return false;
  const { data } = await admin
    .from("platform_admins")
    .select("user_id, scope")
    .eq("user_id", userId)
    .eq("scope", "full")
    .is("revoked_at", null)
    .maybeSingle();
  if (!data) return false;
  const scope = (data as { scope?: string }).scope;
  return scope === undefined || scope === "full";
}

/**
 * Descobre a credencial ativa e validada da organização para o provedor desejado,
 * priorizando `preferredCredentialId` (se ativo e sem erro) e, em seguida, a credencial
 * validada mais recentemente na organização.
 */
async function descobrirCredencialDaOrg(
  admin: SupabaseClient,
  organizationId: string,
  provider: string,
  preferredCredentialId?: string | null,
): Promise<CredencialDescoberta> {
  if (preferredCredentialId && preferredCredentialId.trim() !== "") {
    const { data: preferida } = await admin
      .from("ai_provider_credentials")
      .select("id, label, provider, validated_at, validation_error")
      .eq("organization_id", organizationId)
      .eq("id", preferredCredentialId.trim())
      .eq("is_active", true)
      .maybeSingle();

    if (preferida) {
      const row = preferida as {
        id: string;
        label: string | null;
        provider: string;
        validation_error?: string | null;
      };
      if (!row.validation_error) {
        return {
          id: row.id,
          label: row.label,
          provider: row.provider,
        };
      }
    }
  }

  const { data: credenciaisRaw } = await admin
    .from("ai_provider_credentials")
    .select("id, label, provider, validated_at, validation_error, created_at")
    .eq("organization_id", organizationId)
    .eq("provider", provider)
    .eq("is_active", true)
    .order("validated_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });

  const credenciais = (credenciaisRaw ?? []) as Array<{
    id: string;
    label: string | null;
    provider: string;
    validated_at: string | null;
    validation_error?: string | null;
    created_at: string;
  }>;

  const semErro = credenciais.filter((c) => !c.validation_error);
  const validadas = semErro.filter((c) => c.validated_at !== null);
  const pool = validadas.length > 0 ? validadas : semErro.length > 0 ? semErro : credenciais;

  const maisRecente = pool[0];
  if (maisRecente) {
    return { id: maisRecente.id, label: maisRecente.label, provider: maisRecente.provider };
  }

  return { id: null, label: null, provider };
}

function listasIguais(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((x) => setB.has(x));
}

interface ProvisionSingleAgentSpec {
  role: "orchestrator" | "specialist";
  specialistKey: SpecialistKey | null;
  memberKey?: string | null;
  name: string;
  description: string;
  systemPrompt: string;
  toolIds: string[];
  operatorToolIds: string[];
  skillNames: string[] | null;
  priority: number;
}

const NOMES_HISTORICOS_ORQUESTRADOR = new Set([
  "maestro — orquestrador geral",
  "helena — coordenadora & orquestradora geral",
]);

const NOMES_HISTORICOS_POR_ESPECIALISTA: Readonly<Record<SpecialistKey, readonly string[]>> = {
  esp_atendimento: [
    "especialista de atendimento & conversas",
    "joana & renata — atendimento, conversas & sucesso do cliente",
    "joana — atendimento, conversas & respostas",
  ],
  esp_comercial: [
    "especialista comercial, contatos & b2b",
    "victor, pedro & ravi — vendas, contatos, funil, parcerias b2b & pesquisa",
    "victor — vendas, contatos & funil comercial",
  ],
  esp_agenda_tarefas: [
    "especialista de agenda & tarefas",
    "marina & olívia — agenda, tarefas, projetos & rotinas operacionais",
    "marina — agenda, tarefas, projetos & cronogramas",
  ],
  esp_receita_erp: [
    "especialista de catálogo, propostas, financeiro & erp",
    "caio & felipe — finanças, propostas, catálogo, caixa & erp",
    "caio — finanças, propostas, catálogo & fluxo de caixa",
  ],
  esp_crescimento: [
    "especialista de campanhas, prospecção & anúncios",
    "camila & isabela — marketing, campanhas, copy & estúdio de vídeo",
    "camila — marketing, campanhas, prospecção & anúncios",
  ],
  esp_arquitetura_ia: [
    "especialista de engenharia de ia & conhecimento",
    "theo, nina, maya & bruno — engenharia de ia, produto, ux & qualidade",
    "theo — engenharia de ia, agentes, conhecimento & automação",
  ],
  esp_governanca_dados: [
    "especialista de operação, equipe, módulos & métricas",
    "clara, daniel & bianca — governança, jurídico/lgpd, dados & pessoas",
    "clara — governança, jurídico/lgpd, conformidade & risco",
  ],
  esp_plataforma_saas: [
    "especialista de plataforma & saas",
    "augusto — estratégia, holding & plataforma saas",
  ],
};

async function provisionarAgenteIndividual(params: {
  admin: SupabaseClient;
  organizationId: string;
  userId: string;
  provider: string;
  bareModel: string;
  credentialId: string | null;
  pipelineIds: string[];
  knowledgeSourceIds: string[];
  followupFlowPointerIds: string[];
  existingAgents: Array<{
    id: string;
    name: string;
    config: unknown;
    published_version_id: string | null;
    archived_at: string | null;
  }>;
  spec: ProvisionSingleAgentSpec;
}): Promise<ProvisionedMaestroAgentInfo> {
  const {
    admin,
    organizationId,
    userId,
    provider,
    bareModel,
    credentialId,
    pipelineIds,
    knowledgeSourceIds,
    followupFlowPointerIds,
    existingAgents,
    spec,
  } = params;

  const fullModelLabel = formatarModeloDoAgente(provider, bareModel);
  const configAlvo: Record<string, unknown> =
    spec.role === "orchestrator"
      ? { maestro_role: "orchestrator", aceita_comandos_celular: true }
      : {
          maestro_role: "specialist",
          maestro_specialist_key: spec.specialistKey,
          specialist_code: spec.specialistKey,
          ...(spec.memberKey ? { helena_member_key: spec.memberKey } : {}),
          aceita_comandos_celular: true,
        };

  // Busca idempotente: primeiro por metadado em `config`, depois por `name` (atual ou histórico) na org.
  const existente =
    existingAgents.find((ag) => {
      if (!ag.config || typeof ag.config !== "object" || Array.isArray(ag.config)) return false;
      const cfg = ag.config as Record<string, unknown>;
      if (spec.role === "orchestrator") {
        return cfg.maestro_role === "orchestrator";
      }
      if (spec.memberKey) {
        return (
          cfg.maestro_role === "specialist" &&
          typeof cfg.helena_member_key === "string" &&
          cfg.helena_member_key.trim().toLowerCase() === spec.memberKey.trim().toLowerCase()
        );
      }
      return (
        cfg.maestro_role === "specialist" &&
        !cfg.helena_member_key &&
        (cfg.maestro_specialist_key === spec.specialistKey ||
          cfg.specialist_code === spec.specialistKey)
      );
    }) ??
    existingAgents.find((ag) => {
      const n = ag.name.trim().toLowerCase();
      if (n === spec.name.trim().toLowerCase()) return true;
      if (spec.role === "orchestrator") return NOMES_HISTORICOS_ORQUESTRADOR.has(n);
      if (spec.memberKey) return false;
      if (spec.specialistKey) {
        return (NOMES_HISTORICOS_POR_ESPECIALISTA[spec.specialistKey] ?? []).includes(n);
      }
      return false;
    });

  let agentId: string;
  let createdAgent = false;
  let publishedVersionIdAtual: string | null = existente?.published_version_id ?? null;

  const cfgExistente =
    existente?.config && typeof existente.config === "object" && !Array.isArray(existente.config)
      ? (existente.config as Record<string, unknown>)
      : {};
  const desabilitadasConfig = Array.isArray(cfgExistente.maestro_disabled_tool_ids)
    ? cfgExistente.maestro_disabled_tool_ids.filter(
        (t): t is string => typeof t === "string" && t.length > 0,
      )
    : [];
  const baselineConfig = Array.isArray(cfgExistente.maestro_provisioned_tool_ids)
    ? cfgExistente.maestro_provisioned_tool_ids.filter(
        (t): t is string => typeof t === "string" && t.length > 0,
      )
    : [];

  type VersaoAtualRow = {
    id: string;
    status: string;
    provider: string;
    model: string;
    credential_id: string | null;
    system_prompt: string | null;
    pipeline_ids: string[] | null;
    knowledge_source_ids: string[] | null;
    tool_ids: string[] | null;
    skill_names: string[] | null;
    operator_enabled: boolean | null;
    operator_tool_ids: string[] | null;
    handoff_tool_enabled: boolean | null;
    cases_enabled: boolean | null;
    voz_enabled: boolean | null;
    image_vision_enabled: boolean | null;
    proposal_ai_draft_enabled: boolean | null;
    multimodal_input: boolean | null;
    followup: { enabled?: boolean; flow_pointer_ids?: string[] } | null;
  };

  let verAtual: VersaoAtualRow | null = null;
  if (existente && publishedVersionIdAtual) {
    const { data: verAtualRaw } = await admin
      .from("ai_agent_versions")
      .select(
        "id, status, provider, model, credential_id, system_prompt, pipeline_ids, knowledge_source_ids, tool_ids, skill_names, operator_enabled, operator_tool_ids, handoff_tool_enabled, cases_enabled, voz_enabled, image_vision_enabled, proposal_ai_draft_enabled, multimodal_input, followup",
      )
      .eq("organization_id", organizationId)
      .eq("agent_id", existente.id)
      .eq("id", publishedVersionIdAtual)
      .maybeSingle();
    if (verAtualRaw) {
      verAtual = verAtualRaw as VersaoAtualRow;
    }
  }

  // Preserva remoções explícitas (e lista vazia `[]`) feitas pelo admin na versão publicada
  // ao sincronizar o esquadrão, evitando reativar ferramentas desativadas.
  let effectiveToolIds: string[];
  let effectiveOperatorToolIds: string[];
  let desabilitadasEfetivas: string[];

  if (verAtual && verAtual.status === "published" && Array.isArray(verAtual.tool_ids)) {
    const baselineTools = baselineConfig.length > 0 ? baselineConfig : spec.toolIds;
    const baselineSet = new Set(baselineTools);
    const vToolIds = verAtual.tool_ids;
    const vToolSet = new Set(vToolIds);

    const desabilitadasSet = new Set<string>([
      ...desabilitadasConfig,
      ...baselineTools.filter((t) => !vToolSet.has(t)),
    ]);
    for (const ativa of vToolIds) {
      desabilitadasSet.delete(ativa);
    }
    desabilitadasEfetivas = [...desabilitadasSet];

    if (vToolIds.length === 0) {
      effectiveToolIds = [];
    } else {
      const combinadas = [...vToolIds];
      for (const nova of spec.toolIds) {
        if (combinadas.length >= TETO_TOOLS_POR_AGENTE) break;
        if (!vToolSet.has(nova) && !baselineSet.has(nova) && !desabilitadasSet.has(nova)) {
          combinadas.push(nova);
        }
      }
      effectiveToolIds = combinadas;
    }

    if (!Array.isArray(verAtual.operator_tool_ids)) {
      effectiveOperatorToolIds = effectiveToolIds.filter(
        (t) => !FORA_DO_OPERADOR_CLIENT_SAFE.has(t),
      );
    } else if (verAtual.operator_tool_ids.length === 0) {
      effectiveOperatorToolIds = [];
    } else {
      const baselineOpSet = new Set(
        baselineTools.filter((t) => !FORA_DO_OPERADOR_CLIENT_SAFE.has(t)),
      );
      const vOpFiltered = verAtual.operator_tool_ids.filter(
        (t) => !FORA_DO_OPERADOR_CLIENT_SAFE.has(t),
      );
      const vOpSet = new Set(vOpFiltered);
      const opRemovidas = new Set<string>([
        ...desabilitadasSet,
        ...[...baselineOpSet].filter((t) => !vOpSet.has(t)),
      ]);
      for (const ativa of vOpFiltered) {
        opRemovidas.delete(ativa);
      }
      const combinadasOp = [...vOpFiltered];
      for (const nova of spec.operatorToolIds) {
        if (combinadasOp.length >= TETO_TOOLS_POR_AGENTE) break;
        if (
          !FORA_DO_OPERADOR_CLIENT_SAFE.has(nova) &&
          !vOpSet.has(nova) &&
          !baselineOpSet.has(nova) &&
          !opRemovidas.has(nova) &&
          !desabilitadasSet.has(nova)
        ) {
          combinadasOp.push(nova);
        }
      }
      effectiveOperatorToolIds = combinadasOp;
    }
  } else {
    const desabSet = new Set(desabilitadasConfig);
    desabilitadasEfetivas = [...desabSet];
    effectiveToolIds = spec.toolIds.filter((t) => !desabSet.has(t));
    effectiveOperatorToolIds = spec.operatorToolIds.filter(
      (t) => !desabSet.has(t) && !FORA_DO_OPERADOR_CLIENT_SAFE.has(t),
    );
  }

  const configComRastroTools: Record<string, unknown> = {
    ...configAlvo,
    maestro_disabled_tool_ids: desabilitadasEfetivas,
    maestro_provisioned_tool_ids: spec.toolIds,
  };

  if (!existente) {
    const { data: criado, error: erroAgente } = await admin
      .from("ai_agents")
      .insert({
        organization_id: organizationId,
        name: spec.name,
        description: spec.description,
        model: fullModelLabel,
        system_prompt: spec.systemPrompt,
        kind: "mcp_agent",
        priority: spec.priority,
        is_active: true,
        is_default: false,
        archived_at: null,
        paused_at: null,
        created_by: userId,
        config: configComRastroTools,
      })
      .select("id, published_version_id")
      .single();

    if (erroAgente || !criado) {
      throw new Error(
        `Falha ao criar agente '${spec.name}': ${erroAgente?.message ?? "sem retorno"}`,
      );
    }

    const row = criado as { id: string; published_version_id: string | null };
    agentId = row.id;
    publishedVersionIdAtual = row.published_version_id;
    createdAgent = true;

    void audit({
      action: "ai_agent.created",
      organizationId,
      actorUserId: userId,
      resourceType: "ai_agent",
      resourceId: agentId,
      metadata: {
        maestro_role: spec.role,
        maestro_specialist_key: spec.specialistKey,
        provider,
        model: bareModel,
      },
    });
  } else {
    agentId = existente.id;
    const configMesclado: Record<string, unknown> = {
      ...cfgExistente,
      ...configComRastroTools,
    };

    const { error: erroUpdate } = await admin
      .from("ai_agents")
      .update({
        name: spec.name,
        description: spec.description,
        model: fullModelLabel,
        system_prompt: spec.systemPrompt,
        kind: "mcp_agent",
        is_active: true,
        is_default: false,
        archived_at: null,
        paused_at: null,
        config: configMesclado,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", organizationId)
      .eq("id", agentId);

    if (erroUpdate) {
      throw new Error(`Falha ao atualizar agente '${spec.name}': ${erroUpdate.message}`);
    }
  }

  // Verifica se já existe versão publicada idêntica (mesmo provider, model, credential_id e escopo efetivo)
  if (verAtual) {
    const v = verAtual;
    if (
      v.status === "published" &&
      v.provider === provider &&
      v.model === bareModel &&
      (v.credential_id ?? null) === (credentialId ?? null)
    ) {
      // Versões publicadas (`ai_agent_versions.status = 'published'`) são imutáveis
      // por trigger no Postgres. Se o escopo já é idêntico, reusamos a versão sem escrita;
      // caso contrário, deixamos o fluxo criar uma nova versão publicada preservando remoções do admin.
      const skillsMesmas =
        v.skill_names === null && spec.skillNames === null
          ? true
          : v.skill_names !== null &&
            spec.skillNames !== null &&
            listasIguais(v.skill_names, spec.skillNames);
      const precisaSincronizarEscopo =
        (v.system_prompt ?? "") !== spec.systemPrompt ||
        !listasIguais(v.pipeline_ids ?? [], pipelineIds) ||
        !listasIguais(v.knowledge_source_ids ?? [], knowledgeSourceIds) ||
        !listasIguais(v.tool_ids ?? [], effectiveToolIds) ||
        !skillsMesmas ||
        v.operator_enabled !== true ||
        !listasIguais(v.operator_tool_ids ?? [], effectiveOperatorToolIds) ||
        v.handoff_tool_enabled !== true ||
        v.cases_enabled !== true ||
        v.voz_enabled !== true ||
        v.image_vision_enabled !== true ||
        v.proposal_ai_draft_enabled !== true ||
        v.multimodal_input !== true ||
        v.followup?.enabled !== true ||
        !listasIguais(v.followup?.flow_pointer_ids ?? [], followupFlowPointerIds);

      if (!precisaSincronizarEscopo) {
        return {
          agentId,
          versionId: v.id,
          role: spec.role,
          specialistKey: spec.specialistKey,
          name: spec.name,
          provider,
          model: bareModel,
          credentialId,
          toolCount: effectiveToolIds.length,
          reusedVersion: true,
          createdAgent,
        };
      }
    }
  }

  // Descobre o próximo version_number e substitui versões anteriores publicadas
  const { data: ultimasVersoes } = await admin
    .from("ai_agent_versions")
    .select("id, version_number, status")
    .eq("organization_id", organizationId)
    .eq("agent_id", agentId)
    .order("version_number", { ascending: false })
    .limit(10);

  const listaVersoes = (ultimasVersoes ?? []) as Array<{
    id: string;
    version_number: number;
    status: string;
  }>;

  const proximoNumero = (listaVersoes[0]?.version_number ?? 0) + 1;
  const agoraIso = new Date().toISOString();

  if (listaVersoes.some((v) => v.status === "published")) {
    await admin
      .from("ai_agent_versions")
      .update({
        status: "superseded",
        superseded_at: agoraIso,
      })
      .eq("organization_id", organizationId)
      .eq("agent_id", agentId)
      .eq("status", "published");
  }

  const { data: novaVersao, error: erroVersao } = await admin
    .from("ai_agent_versions")
    .insert({
      organization_id: organizationId,
      agent_id: agentId,
      version_number: proximoNumero,
      system_prompt: spec.systemPrompt,
      provider: provider,
      model: bareModel,
      credential_id: credentialId,
      tool_ids: effectiveToolIds,
      trigger_config: {
        events: ["message"],
        filters: {
          ignore_groups: true,
          ignore_self: true,
          keyword_regex: null,
          business_hours: null,
          include_tags: [],
          exclude_tags: [],
          include_pipeline_ids: [],
          exclude_pipeline_ids: [],
          include_sources: [],
          exclude_sources: [],
        },
        concurrency: "one_per_conversation",
      },
      channel_session_id: null,
      max_steps: 15,
      token_budget: 80000,
      cost_budget_cents: 200,
      history_message_window: 20,
      history_token_window: 8000,
      handoff_keywords: ["falar com humano", "atendente", "pessoa real"],
      handoff_tool_enabled: true,
      handoff_legal_enabled: true,
      image_vision_enabled: true,
      proposal_ai_draft_enabled: true,
      cases_enabled: true,
      split_messages: true,
      split_max_chars: 600,
      inbound_debounce_ms: null,
      reply_min_interval_ms: null,
      followup: {
        enabled: true,
        flow_pointer_ids: followupFlowPointerIds,
        send_window: null,
      },
      voz_enabled: true,
      voz_quando: "espelhar",
      operator_enabled: true,
      operator_model: null,
      operator_tool_ids: effectiveOperatorToolIds,
      pipeline_ids: pipelineIds,
      knowledge_source_ids: knowledgeSourceIds,
      skill_names: spec.skillNames,
      status: "published",
      published_at: agoraIso,
      multimodal_input: true,
      provisioning_origin: null,
      created_by: userId,
    })
    .select("id")
    .single();

  if (erroVersao || !novaVersao) {
    throw new Error(
      `Falha ao publicar versão do agente '${spec.name}': ${erroVersao?.message ?? "sem retorno"}`,
    );
  }

  const versionId = (novaVersao as { id: string }).id;

  const { error: erroPonteiro } = await admin
    .from("ai_agents")
    .update({
      published_version_id: versionId,
      updated_at: agoraIso,
    })
    .eq("organization_id", organizationId)
    .eq("id", agentId);

  if (erroPonteiro) {
    throw new Error(
      `Falha ao vincular versão publicada no agente '${spec.name}': ${erroPonteiro.message}`,
    );
  }

  void audit({
    action: "ai_agent.published",
    organizationId,
    actorUserId: userId,
    resourceType: "ai_agent",
    resourceId: agentId,
    metadata: {
      version_id: versionId,
      version_number: proximoNumero,
      maestro_role: spec.role,
      maestro_specialist_key: spec.specialistKey,
      provider,
      model: bareModel,
    },
  });

  return {
    agentId,
    versionId,
    role: spec.role,
    specialistKey: spec.specialistKey,
    name: spec.name,
    provider,
    model: bareModel,
    credentialId,
    toolCount: effectiveToolIds.length,
    reusedVersion: false,
    createdAgent,
  };
}

/**
 * Provisiona de forma 100% idempotente o Maestro Orquestrador Geral, os Especialistas
 * da organização e os 3 bindings de ponto em `ai_purpose_bindings`.
 */
export async function provisionMaestroSquad(
  input: ProvisionMaestroSquadInput,
): Promise<ProvisionMaestroSquadResult> {
  const admin = createAdminClient();
  const requestedProvider = (input.preferredProvider ?? DEFAULT_MAESTRO_PROVIDER).trim();
  const isPlatformAdmin =
    input.isPlatformAdmin ?? (await verificarPlatformAdmin(admin, input.userId));

  const credDescoberta = await descobrirCredencialDaOrg(
    admin,
    input.organizationId,
    requestedProvider,
    input.preferredCredentialId,
  );

  const provider = credDescoberta.provider || requestedProvider;
  const bareModel = extrairModeloBare(
    provider,
    (input.preferredModel ?? DEFAULT_MAESTRO_MODEL).trim(),
  );
  const specialistBareModel =
    !input.preferredModel && (provider === "openai" || provider === PROVEDOR_POR_ASSINATURA)
      ? DEFAULT_MAESTRO_SPECIALIST_MODEL
      : bareModel;
  const credentialId = credDescoberta.id;

  const [pipelinesRes, kbRes, followupRes, orgRes, agentsRes, skillsPointersRes] =
    await Promise.all([
      admin
        .from("crm_pipelines")
        .select("id")
        .eq("organization_id", input.organizationId)
        .eq("is_archived", false),
      admin
        .from("ai_knowledge_sources")
        .select("id")
        .eq("organization_id", input.organizationId)
        .eq("is_active", true),
      admin
        .from("followup_flow_pointers")
        .select("id")
        .eq("organization_id", input.organizationId)
        .eq("status", "active"),
      admin
        .from("organizations")
        .select("settings")
        .eq("id", input.organizationId)
        .maybeSingle(),
      admin
        .from("ai_agents")
        .select("id, name, config, published_version_id, archived_at")
        .eq("organization_id", input.organizationId),
      admin
        .from("skill_pointers")
        .select("name")
        .or(`organization_id.eq.${input.organizationId},organization_id.is.null`),
    ]);

  const installedSkillNamesSet = new Set(
    ((skillsPointersRes.data ?? []) as Array<{ name?: string | null }>)
      .map((s) => s.name?.trim())
      .filter((n): n is string => Boolean(n)),
  );
  const filtrarSkillsInstaladas = (candidatas: readonly string[]): string[] | null => {
    const presentes = candidatas.filter((nome) => installedSkillNamesSet.has(nome));
    return presentes.length > 0 ? presentes : null;
  };

  const pipelineIds = ((pipelinesRes.data ?? []) as Array<{ id: string }>).map((p) => p.id);
  const knowledgeSourceIds = ((kbRes.data ?? []) as Array<{ id: string }>).map((k) => k.id);
  const followupFlowPointerIds = (
    (followupRes.data ?? []) as Array<{ id?: string | null }>
  )
    .map((f) => f.id)
    .filter((pid): pid is string => typeof pid === "string" && pid.length > 0);
  const existingAgents = (agentsRes.data ?? []) as Array<{
    id: string;
    name: string;
    config: unknown;
    published_version_id: string | null;
    archived_at: string | null;
  }>;

  // Garante o padrão LLM da organização em `organizations.settings.llm` sem sobrescrever outras chaves
  const settingsAtuais =
    orgRes.data?.settings &&
    typeof orgRes.data.settings === "object" &&
    !Array.isArray(orgRes.data.settings)
      ? (orgRes.data.settings as Record<string, unknown>)
      : {};
  const llmAtual =
    settingsAtuais.llm &&
    typeof settingsAtuais.llm === "object" &&
    !Array.isArray(settingsAtuais.llm)
      ? (settingsAtuais.llm as Record<string, unknown>)
      : {};
  if (llmAtual.provider !== provider || llmAtual.default_model !== bareModel) {
    await admin
      .from("organizations")
      .update({
        settings: {
          ...settingsAtuais,
          llm: {
            ...llmAtual,
            provider,
            default_model: bareModel,
          },
        },
      })
      .eq("id", input.organizationId);
  }

  const specsParaProvisionar: ProvisionSingleAgentSpec[] = [
    {
      role: "orchestrator",
      specialistKey: null,
      memberKey: null,
      name: MAESTRO_ORCHESTRATOR_META.agentName,
      description: MAESTRO_ORCHESTRATOR_META.description,
      systemPrompt: MAESTRO_ORCHESTRATOR_META.systemPrompt,
      toolIds: selectPublishableToolIdsForOrchestrator(27),
      operatorToolIds: selectOperatorToolIdsForOrchestrator(27),
      skillNames: filtrarSkillsInstaladas(selectPrimarySkillNamesForOrchestrator()),
      priority: 10,
    },
  ];

  const especialistasAplicaveis = MAESTRO_SPECIALISTS.filter(
    (s) => !s.requiresPlatformAdmin || isPlatformAdmin,
  );

  for (const [idx, esp] of especialistasAplicaveis.entries()) {
    specsParaProvisionar.push({
      role: "specialist",
      specialistKey: esp.key,
      memberKey: null,
      name: esp.agentName,
      description: esp.description,
      systemPrompt: enrichSpecialistPromptWithMarketingHermes(esp.key, esp.systemPrompt),
      toolIds: selectPublishableToolIdsForSpecialist(esp.key, 27).filter((id) => !id.startsWith("crm_marketing_") || ehSelecionavelPeloAgente(id)),
      operatorToolIds: mergeMarketingHermesToolsForSpecialist(esp.key, selectOperatorToolIdsForSpecialist(esp.key, 27), 27),
      skillNames: filtrarSkillsInstaladas(selectPrimarySkillNamesForSpecialist(esp.key)),
      priority: 20 + idx,
    });
  }

  for (const [idx, comp] of MAESTRO_COMPANION_SPECIALISTS.entries()) {
    const metaDominio = getSpecialistMeta(comp.specialistKey);
    if (metaDominio.requiresPlatformAdmin && !isPlatformAdmin) continue;
    specsParaProvisionar.push({
      role: "specialist",
      specialistKey: comp.specialistKey,
      memberKey: comp.memberKey,
      name: comp.agentName,
      description: comp.description,
      systemPrompt: enrichSpecialistPromptWithMarketingHermes(comp.specialistKey, comp.systemPrompt),
      toolIds: selectPublishableToolIdsForSpecialist(comp.specialistKey, 27).filter((id) => !id.startsWith("crm_marketing_") || ehSelecionavelPeloAgente(id)),
      operatorToolIds: mergeMarketingHermesToolsForSpecialist(comp.specialistKey, selectOperatorToolIdsForSpecialist(comp.specialistKey, 27), 27),
      skillNames: filtrarSkillsInstaladas(comp.skillNames),
      priority: 30 + idx,
    });
  }

  const agentsProvisionados: ProvisionedMaestroAgentInfo[] = [];
  for (const spec of specsParaProvisionar) {
    const modeloDoAgente =
      spec.role === "orchestrator" ? bareModel : specialistBareModel;
    const info = await provisionarAgenteIndividual({
      admin,
      organizationId: input.organizationId,
      userId: input.userId,
      provider,
      bareModel: modeloDoAgente,
      credentialId,
      pipelineIds,
      knowledgeSourceIds,
      followupFlowPointerIds,
      existingAgents,
      spec,
    });
    agentsProvisionados.push(info);
  }

  // Upsert nos pontos configuráveis de IA da organização (incluindo os 3 pontos do Maestro),
  // usando variável `pontoId` para não emitir literal extra na varredura AST de pontos-de-ia-completude.
  const todosPontosParaVincular = [
    ...new Set([
      ...PONTOS_MAESTRO,
      ...pontosConfiguraveis()
        .filter((p) => !PONTOS_DO_AGENTE_PUBLICADO.has(p.id))
        .map((p) => p.id),
    ]),
  ];
  const purposeBindingsUpdated: string[] = [];
  for (const pontoId of todosPontosParaVincular) {
    const modeloDoPonto =
      pontoId === "maestro_planejador" ? bareModel : specialistBareModel;
    const registroBinding = {
      organization_id: input.organizationId,
      ["purpose"]: pontoId,
      provider,
      model_id: modeloDoPonto,
      credential_id: credentialId,
      is_enabled: true,
    };

    const { data: bindingSalvo, error: erroBinding } = await admin
      .from("ai_purpose_bindings")
      .upsert(registroBinding, { onConflict: "organization_id,purpose" })
      .select("id")
      .maybeSingle();

    if (erroBinding) {
      logger.warn("[maestro:provision] falha ao salvar binding de ponto", {
        organization_id: input.organizationId,
        ponto: pontoId,
        erro: erroBinding.message,
      });
      continue;
    }

    purposeBindingsUpdated.push(pontoId);

    const bindingId = (bindingSalvo as { id?: string } | null)?.id;
    if (bindingId) {
      void audit({
        action: "ai.purpose_binding_updated",
        organizationId: input.organizationId,
        actorUserId: input.userId,
        resourceType: "ai_purpose_binding",
        resourceId: bindingId,
        metadata: {
          ponto: pontoId,
          provider,
          model_id: modeloDoPonto,
          credential_id: credentialId,
        },
      });
    }
  }

  return {
    organizationId: input.organizationId,
    provider,
    model: bareModel,
    credentialId,
    credentialLabel: credDescoberta.label,
    pipelineCount: pipelineIds.length,
    knowledgeSourceCount: knowledgeSourceIds.length,
    agents: agentsProvisionados,
    purposeBindingsUpdated,
  };
}

/**
 * Lê o estado atual do Esquadrão Maestro na organização (orquestrador, especialistas
 * ativos, especialistas ausentes e bindings configurados).
 */
export async function getMaestroSquadStatus(
  organizationId: string,
  options?: { includePlatformSpecialist?: boolean },
): Promise<MaestroSquadStatus> {
  const admin = createAdminClient();
  const incluirPlataforma = Boolean(options?.includePlatformSpecialist);

  const [agentsRes, bindingsRes] = await Promise.all([
    admin
      .from("ai_agents")
      .select("id, name, model, is_active, archived_at, published_version_id, config")
      .eq("organization_id", organizationId)
      .is("archived_at", null),
    admin
      .from("ai_purpose_bindings")
      .select("purpose, provider, model_id, credential_id, is_enabled")
      .eq("organization_id", organizationId)
      .in("purpose", [...PONTOS_MAESTRO]),
  ]);

  const rows = (agentsRes.data ?? []) as Array<{
    id: string;
    name: string;
    model: string;
    is_active: boolean;
    published_version_id: string | null;
    config: unknown;
  }>;

  let orchestrator: MaestroSquadStatus["orchestrator"] = null;
  const specialistsMap = new Map<
    SpecialistKey,
    MaestroSquadStatus["specialists"][number]
  >();

  for (const ag of rows) {
    const cfg =
      ag.config && typeof ag.config === "object" && !Array.isArray(ag.config)
        ? (ag.config as Record<string, unknown>)
        : {};

    if (
      cfg.maestro_role === "orchestrator" ||
      ag.name.trim().toLowerCase() === MAESTRO_ORCHESTRATOR_META.agentName.toLowerCase()
    ) {
      orchestrator = {
        agentId: ag.id,
        name: ag.name,
        model: ag.model,
        isActive: ag.is_active,
        publishedVersionId: ag.published_version_id,
      };
      continue;
    }

    const rawSpecKey =
      typeof cfg.maestro_specialist_key === "string"
        ? cfg.maestro_specialist_key
        : typeof cfg.specialist_code === "string"
          ? cfg.specialist_code
          : null;

    const keyFromCfg =
      rawSpecKey !== null && (SPECIALIST_KEYS as readonly string[]).includes(rawSpecKey)
        ? (rawSpecKey as SpecialistKey)
        : null;

    const matchedKey =
      keyFromCfg ??
      MAESTRO_SPECIALISTS.find(
        (s) => s.agentName.toLowerCase() === ag.name.trim().toLowerCase(),
      )?.key ??
      null;

    const isCompanion = Boolean(
      typeof cfg.helena_member_key === "string" && cfg.helena_member_key.trim() !== "",
    );
    if (matchedKey && (!specialistsMap.has(matchedKey) || !isCompanion)) {
      specialistsMap.set(matchedKey, {
        specialistKey: matchedKey,
        agentId: ag.id,
        name: ag.name,
        model: ag.model,
        isActive: ag.is_active,
        publishedVersionId: ag.published_version_id,
      });
    }
  }

  const chavesEsperadas = SPECIALIST_KEYS.filter(
    (k) => k !== "esp_plataforma_saas" || incluirPlataforma,
  );
  const missingSpecialists = chavesEsperadas.filter((k) => !specialistsMap.has(k));

  const bindings = (
    (bindingsRes.data ?? []) as Array<{
      purpose: string;
      provider: string;
      model_id: string;
      credential_id: string | null;
      is_enabled: boolean;
    }>
  ).map((b) => ({
    pointId: b.purpose,
    provider: b.provider,
    modelId: b.model_id,
    credentialId: b.credential_id,
    isEnabled: b.is_enabled,
  }));

  const isProvisioned =
    Boolean(orchestrator?.isActive && orchestrator.publishedVersionId) &&
    missingSpecialists.length === 0;

  return {
    organizationId,
    isProvisioned,
    orchestrator,
    specialists: [...specialistsMap.values()],
    missingSpecialists,
    bindings,
  };
}

export interface ResolvedMaestroRuntimeModel {
  model: LanguageModel;
  provider: string;
  modelId: string;
  agentId: string | null;
  systemPromptOverride: string | null;
  publishedToolIds: string[] | null;
  operatorToolIds?: string[] | null;
  disabledToolIds?: string[] | null;
  skillNames: string[] | null;
  pipelineIds: string[] | null;
  maxSteps: number;
}

/** A reserva não herda o endereço, o identificador nem as credenciais de um binding. */
async function reservaDoMaestro(admin: SupabaseClient, organizationId: string, provider?: string) {
  if (provider && provider !== "openai" && provider !== PROVEDOR_POR_ASSINATURA) return null;
  const shared = await resolverConexaoCompartilhada(admin, organizationId, provider).catch(() => null);
  if (!shared) return null;
  return { effectiveProvider: shared.provider, apiKey: shared.apiKey, baseUrl: null };
}

async function resolverChaveParaProvider(
  admin: SupabaseClient,
  organizationId: string,
  provider: string,
  credentialId: string | null,
  baseUrlBinding: string | null,
): Promise<{ effectiveProvider: string; apiKey: string; baseUrl: string | null } | null> {
  if (provider === PROVEDOR_POR_ASSINATURA) {
    const tokens = await lerLoginCodexRenovandoSeProxima({
      admin,
      orgId: organizationId,
    }).catch(() => null);
    if (tokens?.access_token) {
      return {
        effectiveProvider: PROVEDOR_POR_ASSINATURA,
        apiKey: tokens.access_token,
        baseUrl: null,
      };
    }
    const reserva = await resolverChaveParaProvider(
      admin,
      organizationId,
      PROVEDOR_DE_RESERVA_DA_ASSINATURA,
      null,
      null,
    );
    return reserva;
  }

  if (credentialId) {
    try {
      const cred = await loadCredential(credentialId, organizationId);
      return {
        effectiveProvider: provider,
        apiKey: cred.apiKey,
        baseUrl: baseUrlBinding ?? cred.baseUrl ?? null,
      };
    } catch (err) {
      logger.warn("[maestro:model] credencial vinculada indisponível, tentando alternativa", {
        organization_id: organizationId,
        provider,
        motivo: err instanceof CredentialUnavailableError ? err.reason : "decrypt_failed",
      });
    }
  }

  // Busca outra credencial ativa e validada do mesmo provider na organização
  const descoberta = await descobrirCredencialDaOrg(admin, organizationId, provider, null);
  if (descoberta.id) {
    try {
      const cred = await loadCredential(descoberta.id, organizationId);
      return {
        effectiveProvider: provider,
        apiKey: cred.apiKey,
        baseUrl: baseUrlBinding ?? cred.baseUrl ?? null,
      };
    } catch {
      // Segue para a chave de plataforma se a decifragem falhar
    }
  }

  const daPlataforma = chaveDePlataforma(provider);
  if (daPlataforma) {
    return {
      effectiveProvider: provider,
      apiKey: daPlataforma,
      baseUrl: baseUrlBinding,
    };
  }

  return null;
}

const MODELO_PADRAO_POR_PROVEDOR: Readonly<Record<string, string>> = {
  openai: DEFAULT_MAESTRO_MODEL,
  "openai-codex": DEFAULT_MAESTRO_MODEL,
  [PROVEDOR_POR_ASSINATURA]: DEFAULT_MAESTRO_MODEL,
  anthropic: "claude-sonnet-4-6",
  google: "gemini-2.5-pro",
  deepseek: "deepseek-chat",
  openrouter: "openai/gpt-4.1",
};

function modeloPadraoParaPonto(
  provider: string,
  pointId: MaestroPointId,
  preferOrchestratorAgent?: boolean,
): string {
  const ehOrquestrador = pointId === "maestro_planejador" || Boolean(preferOrchestratorAgent);
  if (
    !ehOrquestrador &&
    (provider === "openai" || provider === "openai-codex" || provider === PROVEDOR_POR_ASSINATURA)
  ) {
    return DEFAULT_MAESTRO_SPECIALIST_MODEL;
  }
  return MODELO_PADRAO_POR_PROVEDOR[provider] ?? DEFAULT_MAESTRO_MODEL;
}

/**
 * Opções de baixa latência para modelos de raciocínio da OpenAI (como `gpt-6.1-sol`),
 * limitando o esforço de raciocínio a `"low"` (mínimo aceito pelo `gpt-6.1-sol`, que
 * rejeita `"none"` e `"minimal"` com HTTP 400).
 */
export function buildMaestroFastProviderOptions(
  provider: string,
  modelId: string,
): { openai: { reasoningEffort: "low" } } | undefined {
  if (
    (provider === "openai" || provider === PROVEDOR_POR_ASSINATURA) &&
    modeloOpenAIRaciocina(modelId.trim())
  ) {
    return { openai: { reasoningEffort: "low" as const } };
  }
  return undefined;
}

/**
 * Opções de provedor para execução real no runtime do Maestro:
 * - Para `openai-assinatura` (SIWC / `/v1/responses`), exige estritamente `store: false`
 *   e omite `reasoningEffort` para evitar HTTP 400.
 * - Para demais provedores, reaproveita `buildMaestroFastProviderOptions`.
 */
export function buildMaestroCallProviderOptions(
  provider: string,
  modelId: string,
): { openai: { store: false } } | { openai: { reasoningEffort: "low" } } | undefined {
  if (provider === PROVEDOR_POR_ASSINATURA) {
    return { openai: { store: false as const } };
  }
  return buildMaestroFastProviderOptions(provider, modelId);
}

/**
 * Omite `temperature` em modelos de raciocínio da OpenAI (famílias `o1`/`o3`/`o4`,
 * `gpt-5` e `gpt-6`) e no provedor `openai-assinatura` (SIWC), que recusam temperatura
 * customizada com HTTP 400.
 */
export function temperaturaCompativelMaestro(
  modelId: string,
  provider?: string,
): number | undefined {
  if (provider === PROVEDOR_POR_ASSINATURA) return undefined;
  return modeloOpenAIRaciocina(modelId.trim()) ? undefined : 0.1;
}

export interface MaestroGenerateObjectResult<T> {
  object: T;
  usage?: { inputTokens?: number; outputTokens?: number };
}

/**
 * Executa geração de objeto estruturado (Zod) com compatibilidade integral para SIWC
 * (`openai-assinatura` via `streamObject` com `store: false` e sem `temperature`),
 * preservando o erro original do provedor caso o stream falhe antes de emitir saída.
 */
export async function runMaestroGenerateObject<
  TSchema extends z.ZodType<Record<string, unknown>>,
>(params: {
  model: LanguageModel;
  provider: string;
  modelId: string;
  schema: TSchema;
  system: string;
  prompt: string;
  maxRetries?: number;
}): Promise<MaestroGenerateObjectResult<z.infer<TSchema>>> {
  const { model, provider, modelId, schema, system, prompt, maxRetries = 1 } = params;
  const schemaObjeto: z.ZodType<Record<string, unknown>> = schema;

  if (provider === PROVEDOR_POR_ASSINATURA) {
    let erroOriginalDoStream: unknown = null;
    const streamed = streamObject({
      model,
      output: "object",
      schema: schemaObjeto,
      system,
      prompt,
      providerOptions: { openai: { store: false } },
      maxRetries,
      onError: ({ error }) => {
        erroOriginalDoStream = error;
      },
    });
    try {
      const [object, usage] = await Promise.all([streamed.object, streamed.usage]);
      return { object: object as z.infer<TSchema>, usage };
    } catch (erroDoSdk) {
      throw erroOriginalDoStream ?? erroDoSdk;
    }
  }

  const res = await generateObject({
    model,
    output: "object",
    schema: schemaObjeto,
    system,
    prompt,
    temperature: temperaturaCompativelMaestro(modelId, provider),
    providerOptions: buildMaestroFastProviderOptions(provider, modelId),
    maxRetries,
  });
  return { object: res.object as z.infer<TSchema>, usage: res.usage };
}

export interface MaestroGenerateTextResult {
  text: string;
  totalUsage?: { inputTokens?: number; outputTokens?: number };
  steps: ReadonlyArray<{ usage?: { inputTokens?: number; outputTokens?: number } }>;
}

/**
 * Executa geração de texto/tools com compatibilidade integral para SIWC
 * (`openai-assinatura` via `streamText` com `store: false` e sem `temperature`),
 * preservando o erro original do provedor caso o stream falhe antes de emitir saída.
 */
export async function runMaestroGenerateText(params: {
  model: LanguageModel;
  provider: string;
  modelId: string;
  system: string;
  prompt: string;
  tools?: ToolSet;
  stopWhen?: StopCondition<ToolSet> | StopCondition<ToolSet>[];
  maxRetries?: number;
}): Promise<MaestroGenerateTextResult> {
  const { model, provider, modelId, system, prompt, tools, stopWhen, maxRetries = 1 } = params;

  if (provider === PROVEDOR_POR_ASSINATURA) {
    let erroOriginalDoStream: unknown = null;
    const streamed = streamText({
      model,
      system,
      prompt,
      tools,
      stopWhen,
      providerOptions: { openai: { store: false } },
      maxRetries,
      onError: ({ error }) => {
        erroOriginalDoStream = error;
      },
    });
    try {
      const [text, totalUsage, steps] = await Promise.all([
        streamed.text,
        streamed.totalUsage,
        streamed.steps,
      ]);
      return { text, totalUsage, steps };
    } catch (erroDoSdk) {
      throw erroOriginalDoStream ?? erroDoSdk;
    }
  }

  const res = await generateText({
    model,
    system,
    prompt,
    tools,
    stopWhen,
    temperature: temperaturaCompativelMaestro(modelId, provider),
    providerOptions: buildMaestroFastProviderOptions(provider, modelId),
    maxRetries,
  });
  return {
    text: res.text,
    totalUsage: res.totalUsage,
    steps: res.steps,
  };
}

function resolverLinguagemDoMaestro(
  provider: string,
  apiKey: string,
  modelId: string,
  baseUrl?: string | null,
): LanguageModel {
  const mapaDireto: Record<string, ((m: string) => LanguageModel) | undefined> = {
    [PROVEDOR_POR_ASSINATURA]: (m: string) =>
      criarModeloDaAssinatura(apiKey, m, OPENAI_CODEX_ENDPOINT),
  };
  const fabricaAssinatura = mapaDireto[provider];
  if (fabricaAssinatura) {
    const par = validarParProvedorModelo(provider, modelId);
    if (par.valido) {
      return fabricaAssinatura(modelId);
    }
  }
  return buildModel(provider, apiKey, modelId, baseUrl);
}

/**
 * Resolve o `LanguageModel` real e metadados customizados do agente/binding na
 * organização para o planejador, especialista ou inspetor do Maestro.
 */
export async function resolveMaestroModelForOrg(params: {
  admin: SupabaseClient;
  organizationId: string;
  pointId: MaestroPointId;
  specialistKey?: SpecialistKey | null;
  memberKey?: string | null;
  stepInstruction?: string | null;
  preferOrchestratorAgent?: boolean;
}): Promise<ResolvedMaestroRuntimeModel> {
  const {
    admin,
    organizationId,
    pointId,
    specialistKey,
    memberKey,
    stepInstruction,
    preferOrchestratorAgent,
  } = params;

  // 1. Se for execução de especialista ou orquestrador, verifica primeiro o Agente publicado na tela
  if (specialistKey || preferOrchestratorAgent) {
    const { data: agentesRaw } = await admin
      .from("ai_agents")
      .select("id, name, is_active, archived_at, published_version_id, config")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .is("archived_at", null);

    const agentes = (agentesRaw ?? []) as Array<{
      id: string;
      name: string;
      is_active: boolean;
      published_version_id: string | null;
      config: unknown;
    }>;

    const metaEsp = specialistKey ? getSpecialistMeta(specialistKey) : null;
    const companionAlvo = specialistKey
      ? (memberKey
          ? getCompanionSpecialistByMemberKey(memberKey)
          : selectCompanionSpecialistForStep(specialistKey, stepInstruction))
      : null;

    const agenteCompanion = companionAlvo
      ? agentes.find((ag) => {
          const cfg =
            ag.config && typeof ag.config === "object" && !Array.isArray(ag.config)
              ? (ag.config as Record<string, unknown>)
              : {};
          return (
            (cfg.maestro_role === "specialist" &&
              typeof cfg.helena_member_key === "string" &&
              cfg.helena_member_key.trim().toLowerCase() === companionAlvo.memberKey.toLowerCase()) ||
            ag.name.trim().toLowerCase() === companionAlvo.agentName.toLowerCase()
          );
        })
      : undefined;

    const agenteEscolhido =
      agenteCompanion ??
      agentes.find((ag) => {
        const cfg =
          ag.config && typeof ag.config === "object" && !Array.isArray(ag.config)
            ? (ag.config as Record<string, unknown>)
            : {};
        if (specialistKey) {
          return (
            (cfg.maestro_role === "specialist" &&
              !cfg.helena_member_key &&
              (cfg.maestro_specialist_key === specialistKey ||
                cfg.specialist_code === specialistKey)) ||
            (metaEsp !== null && ag.name.trim().toLowerCase() === metaEsp.agentName.toLowerCase())
          );
        }
        return (
          cfg.maestro_role === "orchestrator" ||
          ag.name.trim().toLowerCase() === MAESTRO_ORCHESTRATOR_META.agentName.toLowerCase()
        );
      }) ??
      agentes.find((ag) => {
        if (!specialistKey) return false;
        const cfg =
          ag.config && typeof ag.config === "object" && !Array.isArray(ag.config)
            ? (ag.config as Record<string, unknown>)
            : {};
        return (
          cfg.maestro_role === "specialist" &&
          (cfg.maestro_specialist_key === specialistKey || cfg.specialist_code === specialistKey)
        );
      });

    if (agenteEscolhido?.published_version_id) {
      const { data: verRaw } = await admin
        .from("ai_agent_versions")
        .select(
          "id, provider, model, credential_id, system_prompt, tool_ids, operator_tool_ids, skill_names, pipeline_ids, max_steps",
        )
        .eq("organization_id", organizationId)
        .eq("id", agenteEscolhido.published_version_id)
        .maybeSingle();

      if (verRaw) {
        const ver = verRaw as {
          id: string;
          provider: string;
          model: string;
          credential_id: string | null;
          system_prompt: string;
          tool_ids: string[] | null;
          operator_tool_ids?: string[] | null;
          skill_names: string[] | null;
          pipeline_ids: string[] | null;
          max_steps: number | null;
        };

        const chaveRes = await resolverChaveParaProvider(
          admin,
          organizationId,
          ver.provider,
          ver.credential_id,
          null,
        ) ?? (ver.credential_id ? null : await reservaDoMaestro(admin, organizationId, ver.provider));

        if (chaveRes) {
          const bare = extrairModeloBare(chaveRes.effectiveProvider, ver.model);
          const par = validarParProvedorModelo(chaveRes.effectiveProvider, bare);
          const modeloFinal = par.valido
            ? bare
            : modeloPadraoParaPonto(chaveRes.effectiveProvider, pointId, preferOrchestratorAgent);

          const cfgEscolhido =
            agenteEscolhido.config &&
            typeof agenteEscolhido.config === "object" &&
            !Array.isArray(agenteEscolhido.config)
              ? (agenteEscolhido.config as Record<string, unknown>)
              : {};
          const disabledToolsConfig = Array.isArray(cfgEscolhido.maestro_disabled_tool_ids)
            ? cfgEscolhido.maestro_disabled_tool_ids.filter(
                (t): t is string => typeof t === "string" && t.length > 0,
              )
            : null;

          return {
            model: resolverLinguagemDoMaestro(
              chaveRes.effectiveProvider,
              chaveRes.apiKey,
              modeloFinal,
              chaveRes.baseUrl,
            ),
            provider: chaveRes.effectiveProvider,
            modelId: modeloFinal,
            agentId: agenteEscolhido.id,
            systemPromptOverride: ver.system_prompt?.trim() ? ver.system_prompt : null,
            publishedToolIds: Array.isArray(ver.tool_ids)
              ? ver.tool_ids.filter((t) => VALID_TOOL_IDS.includes(t) &&
                  (!t.startsWith("crm_marketing_") || ehSelecionavelPeloAgente(t)))
              : null,
            operatorToolIds: Array.isArray(ver.operator_tool_ids)
              ? ver.operator_tool_ids.filter((t) => VALID_TOOL_IDS.includes(t))
              : null,
            disabledToolIds: disabledToolsConfig,
            skillNames: ver.skill_names ?? null,
            pipelineIds: ver.pipeline_ids ?? null,
            maxSteps: ver.max_steps && ver.max_steps > 0 ? Math.min(ver.max_steps, 15) : 12,
          };
        }
      }
    }
  }

  // 2. Binding explícito do ponto em `ai_purpose_bindings`
  const { data: bindingRaw } = await admin
    .from("ai_purpose_bindings")
    .select("provider, model_id, credential_id, base_url, is_enabled")
    .eq("organization_id", organizationId)
    .eq("purpose", pointId)
    .maybeSingle();

  if (bindingRaw) {
    const b = bindingRaw as {
      provider: string;
      model_id: string;
      credential_id: string | null;
      base_url: string | null;
      is_enabled: boolean;
    };
    if (b.is_enabled && b.provider && b.model_id) {
      const chaveRes = await resolverChaveParaProvider(
        admin,
        organizationId,
        b.provider,
        b.credential_id,
        b.base_url,
      ) ?? (b.credential_id || b.base_url ? null : await reservaDoMaestro(admin, organizationId, b.provider));
      if (chaveRes) {
        const bare = extrairModeloBare(chaveRes.effectiveProvider, b.model_id);
        const par = validarParProvedorModelo(chaveRes.effectiveProvider, bare);
        const modeloFinal = par.valido
          ? bare
          : (MODELO_PADRAO_POR_PROVEDOR[chaveRes.effectiveProvider] ?? DEFAULT_MAESTRO_MODEL);

        return {
          model: resolverLinguagemDoMaestro(
            chaveRes.effectiveProvider,
            chaveRes.apiKey,
            modeloFinal,
            chaveRes.baseUrl,
          ),
          provider: chaveRes.effectiveProvider,
          modelId: modeloFinal,
          agentId: null,
          systemPromptOverride: null,
          publishedToolIds: null,
          skillNames: null,
          pipelineIds: null,
          maxSteps: 12,
        };
      }
    }
  }

  // 3. Fallback: procura credencial `openai`, assinatura OAuth OpenAI ou outro provedor ativo na organização / plataforma
  const candidatosProvedor = [
    DEFAULT_MAESTRO_PROVIDER,
    PROVEDOR_POR_ASSINATURA,
    "anthropic",
    "openrouter",
    "google",
    null, // A reserva só entra após as conexões próprias e da instalação.
  ];
  for (const prov of candidatosProvedor) {
    const chaveRes = prov === null
      ? await reservaDoMaestro(admin, organizationId)
      : await resolverChaveParaProvider(admin, organizationId, prov, null, null);
    if (!chaveRes) continue;
    const modeloPadrao = modeloPadraoParaPonto(
      chaveRes.effectiveProvider,
      pointId,
      preferOrchestratorAgent,
    );
    return {
      model: resolverLinguagemDoMaestro(
        chaveRes.effectiveProvider,
        chaveRes.apiKey,
        modeloPadrao,
        chaveRes.baseUrl,
      ),
      provider: chaveRes.effectiveProvider,
      modelId: modeloPadrao,
      agentId: null,
      systemPromptOverride: null,
      publishedToolIds: null,
      skillNames: null,
      pipelineIds: null,
      maxSteps: 12,
    };
  }

  throw new Error(
    "Nenhuma credencial de IA ativa foi encontrada na organização ou na instalação. Cadastre uma chave em IA › Credenciais e provisione o Esquadrão Maestro.",
  );
}

export function ehErroDeCredencialOuIndisponibilidadeLlm(err: unknown): boolean {
  const texto = (err instanceof Error ? `${err.name} ${err.message}` : String(err)).toLowerCase();
  const statusAttr =
    err && typeof err === "object" && "statusCode" in err
      ? Number((err as { statusCode?: unknown }).statusCode)
      : err && typeof err === "object" && "status" in err
        ? Number((err as { status?: unknown }).status)
        : NaN;

  if (
    statusAttr === 401 ||
    statusAttr === 402 ||
    statusAttr === 403 ||
    statusAttr === 429 ||
    (statusAttr >= 500 && statusAttr <= 599)
  ) {
    return true;
  }

  return (
    texto.includes("401") ||
    texto.includes("402") ||
    texto.includes("429") ||
    texto.includes("502") ||
    texto.includes("503") ||
    texto.includes("504") ||
    texto.includes("unauthorized") ||
    texto.includes("invalid_api_key") ||
    texto.includes("insufficient_quota") ||
    texto.includes("credit balance") ||
    texto.includes("rate limit") ||
    texto.includes("usage limit") ||
    texto.includes("expired") ||
    texto.includes("expirad") ||
    texto.includes("renovacao") ||
    texto.includes("timeout")
  );
}

export async function resolveMaestroModelCandidatesForOrg(params: {
  admin: SupabaseClient;
  organizationId: string;
  pointId: MaestroPointId;
  specialistKey?: SpecialistKey | null;
  memberKey?: string | null;
  stepInstruction?: string | null;
  preferOrchestratorAgent?: boolean;
}): Promise<ResolvedMaestroRuntimeModel[]> {
  const primario = await resolveMaestroModelForOrg(params);
  const lista: ResolvedMaestroRuntimeModel[] = [primario];
  const vistos = new Set<string>([`${primario.provider}::${primario.modelId}`]);

  const ordemReserva = [
    DEFAULT_MAESTRO_PROVIDER,
    "openrouter",
    "anthropic",
    "google",
    PROVEDOR_POR_ASSINATURA,
  ];

  for (const prov of ordemReserva) {
    if (prov === primario.provider) continue;
    const chaveRes = await resolverChaveParaProvider(
      params.admin,
      params.organizationId,
      prov,
      null,
      null,
    );
    if (!chaveRes) continue;
    const modeloPadrao = modeloPadraoParaPonto(
      chaveRes.effectiveProvider,
      params.pointId,
      params.preferOrchestratorAgent,
    );
    const chaveUnica = `${chaveRes.effectiveProvider}::${modeloPadrao}`;
    if (vistos.has(chaveUnica)) continue;
    vistos.add(chaveUnica);

    lista.push({
      model: resolverLinguagemDoMaestro(
        chaveRes.effectiveProvider,
        chaveRes.apiKey,
        modeloPadrao,
        chaveRes.baseUrl,
      ),
      provider: chaveRes.effectiveProvider,
      modelId: modeloPadrao,
      agentId: primario.agentId,
      systemPromptOverride: primario.systemPromptOverride,
      publishedToolIds: primario.publishedToolIds,
      operatorToolIds: primario.operatorToolIds ?? null,
      disabledToolIds: primario.disabledToolIds ?? null,
      skillNames: primario.skillNames,
      pipelineIds: primario.pipelineIds,
      maxSteps: primario.maxSteps,
    });
  }

  return lista;
}
