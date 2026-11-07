/**
 * Planejador de Grafo Acíclico Dirigido (DAG) do Maestro.
 *
 * Recebe o pedido do usuário, o blueprint operacional da empresa e as entidades
 * resolvidas, invoca o modelo do ponto `maestro_planejador` com schema Zod estrito
 * e calcula o `wave_index` topológico para execução paralela por ondas.
 */
import { generateObject } from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { computeCostCents } from "@/lib/ai/runtime/cost";
import { registrarChamadaDeIa } from "@/lib/ai/usage/registrar-chamada";
import { createAdminClient } from "@/lib/supabase/admin";

import { loadTenantOperationalBlueprint } from "./blueprint";
import { resolveEntitiesForCommand } from "./entity-resolver";
import { formatUnifiedMemoryForPrompt } from "./memory";
import {
  buildMaestroFastProviderOptions,
  resolveMaestroModelForOrg,
  temperaturaCompativelMaestro,
} from "./provision-squad";
import {
  MAESTRO_ORCHESTRATOR_META,
  MAESTRO_SPECIALISTS,
  buildMaestroTemporalContextBlock,
} from "./specialists";
import {
  SPECIALIST_KEYS,
  type MaestroActiveContext,
  type MaestroDagPlan,
  type MaestroDagStep,
  type MaestroRiskLevel,
  type MaestroUnifiedMemory,
  type ResolvedEntities,
  type SpecialistKey,
  type TenantOperationalBlueprint,
} from "./types";

const dagStepSchema = z.object({
  step_key: z
    .string()
    .min(2)
    .max(40)
    .describe("Identificador curto snake_case único na missão, ex: buscar_contato, mover_negocio"),
  specialist_key: z
    .enum(SPECIALIST_KEYS)
    .describe("Chave exata do especialista responsável por executar este passo"),
  title: z
    .string()
    .min(4)
    .max(120)
    .describe("Título claro e humano em português descrevendo a ação do passo"),
  instruction: z
    .string()
    .min(10)
    .max(1500)
    .describe(
      "Instrução completa e autocontida em português para o especialista, incluindo todos os UUIDs resolvidos relevantes e valores exatos",
    ),
  depends_on: z
    .array(z.string())
    .max(8)
    .describe(
      "Lista de step_key anteriores cujo resultado este passo exige antes de iniciar. Vazio [] quando puder rodar imediatamente em paralelo na onda 0",
    ),
  risk_level: z
    .enum(["seguro", "atencao", "critico"])
    .describe(
      "seguro = somente consulta/leitura; atencao = criação/atualização operacional reversível (tarefa, nota, criar/mover card, proposta em rascunho); critico = envio de mensagem externa ao cliente, exclusão/arquivamento, cancelamento irreversível, alteração em massa ou financeira/fiscal definitiva",
    ),
  requires_confirmation_reason: z
    .string()
    .max(300)
    .nullable()
    .describe(
      "Obrigatório explicar de forma humana o impacto quando risk_level for 'critico'; null nos demais casos",
    ),
});

const dagPlanSchema = z.object({
  goal_summary: z
    .string()
    .min(5)
    .max(300)
    .describe("Resumo objetivo em português da missão compreendida pelo Maestro"),
  direct_answer_only: z
    .boolean()
    .describe(
      "true SOMENTE se o pedido puder ser respondido integralmente com os dados já presentes no contexto resolvido, no blueprint ou na Memória Contínua (ex.: lembrar preferência pessoal, responder sobre o que acabou de acontecer na conversa ou resumir regra já carregada) sem precisar acionar nenhuma ferramenta de especialista; caso precise ler/escrever dados no CRM, use false e crie passos",
    ),
  direct_answer: z
    .string()
    .max(1500)
    .nullable()
    .describe("Resposta direta em português caso direct_answer_only seja true; caso contrário null"),
  steps: z
    .array(dagStepSchema)
    .max(10)
    .describe("Passos atômicos do plano DAG (vazio somente quando direct_answer_only for true)"),
});

/**
 * Calcula `wave_index` topológico garantido sem ciclos:
 * - Passos sem dependências recebem `wave_index = 0` e rodam em paralelo (`Promise.all`).
 * - Passos com dependências recebem `1 + max(wave_index dos pais)`.
 * - Eventuais dependências inexistentes ou ciclos gerados pelo modelo são higienizados.
 */
export function computeTopologicalWaves(
  rawSteps: ReadonlyArray<{
    step_key: string;
    specialist_key: SpecialistKey;
    title: string;
    instruction: string;
    depends_on: readonly string[];
    risk_level: MaestroRiskLevel;
    requires_confirmation_reason?: string | null;
  }>,
): MaestroDagStep[] {
  if (rawSteps.length === 0) return [];

  // Garante unicidade de `step_key` preservando a primeira ocorrência ou desambiguando
  const vistos = new Set<string>();
  const normalizados = rawSteps.map((st, idx) => {
    const baseKey =
      st.step_key
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, "_")
        .replace(/^_+|_+$/g, "") || `passo_${idx + 1}`;
    let chaveFinal = baseKey;
    let sufixo = 2;
    while (vistos.has(chaveFinal)) {
      chaveFinal = `${baseKey}_${sufixo}`;
      sufixo += 1;
    }
    vistos.add(chaveFinal);
    return {
      ...st,
      step_key: chaveFinal,
      ordemOriginal: idx,
    };
  });

  const mapaPassos = new Map(normalizados.map((s) => [s.step_key, s]));
  const memoWave = new Map<string, number>();
  const emVisita = new Set<string>();
  const depsLimpasPorChave = new Map<string, string[]>();

  const resolverOnda = (chave: string): number => {
    const cacheado = memoWave.get(chave);
    if (cacheado !== undefined) return cacheado;

    const passo = mapaPassos.get(chave);
    if (!passo) return 0;

    if (emVisita.has(chave)) {
      // Quebra ciclo acidental mantendo determinismo pela ordem original
      return 0;
    }

    emVisita.add(chave);
    const depsValidas: string[] = [];
    let maiorOndaPai = -1;

    for (const depRaw of passo.depends_on) {
      const dep = depRaw.trim().toLowerCase();
      if (!dep || dep === chave || !mapaPassos.has(dep)) continue;
      if (emVisita.has(dep)) continue;
      if (!depsValidas.includes(dep)) {
        depsValidas.push(dep);
        const ondaPai = resolverOnda(dep);
        if (ondaPai > maiorOndaPai) maiorOndaPai = ondaPai;
      }
    }

    emVisita.delete(chave);
    depsLimpasPorChave.set(chave, depsValidas);
    const wave = maiorOndaPai + 1;
    memoWave.set(chave, wave);
    return wave;
  };

  for (const s of normalizados) {
    resolverOnda(s.step_key);
  }

  return normalizados
    .map((s): MaestroDagStep => ({
      step_key: s.step_key,
      specialist_key: s.specialist_key,
      title: s.title.trim(),
      instruction: s.instruction.trim(),
      depends_on: depsLimpasPorChave.get(s.step_key) ?? [],
      wave_index: memoWave.get(s.step_key) ?? 0,
      risk_level: s.risk_level,
      requires_confirmation_reason: s.requires_confirmation_reason ?? null,
    }))
    .sort((a, b) => a.wave_index - b.wave_index);
}

function montarPromptDoPlanejador(params: {
  rawText: string;
  requestedByRole: string;
  isPlatformAdmin: boolean;
  activeContext: MaestroActiveContext;
  blueprint: TenantOperationalBlueprint;
  resolvedEntities: ResolvedEntities;
  unifiedMemory?: MaestroUnifiedMemory | null;
}): string {
  const {
    rawText,
    requestedByRole,
    isPlatformAdmin,
    activeContext,
    blueprint,
    resolvedEntities,
    unifiedMemory,
  } = params;

  const catalogoEspecialistas = MAESTRO_SPECIALISTS.filter(
    (s) => !s.requiresPlatformAdmin || isPlatformAdmin,
  )
    .map((s) => `- "${s.key}" (${s.agentName}): ${s.description}`)
    .join("\n");

  const resumoFunis = blueprint.pipelines
    .map((p) => {
      const etapas = p.stages.map((st) => `${st.name} [stage_id=${st.id}]`).join(" -> ");
      const vocab =
        Object.keys(p.vocabulary).length > 0
          ? ` | vocabulário=${JSON.stringify(p.vocabulary)}`
          : "";
      return `  * Funil "${p.name}" [pipeline_id=${p.id}]${p.isDefault ? " (padrão)" : ""}: ${etapas}${vocab}`;
    })
    .join("\n");

  const resumoTiposEvento = blueprint.eventTypes
    .slice(0, 12)
    .map((e) => `${e.name} [event_type_id=${e.id}, ${e.durationMinutes}min]`)
    .join("; ");

  const resumoContas = blueprint.financialAccounts
    .slice(0, 10)
    .map((a) => `${a.name} (${a.kind}, ${a.currency}) [account_id=${a.id}]`)
    .join("; ");

  const blocoMemoriaUnificada = formatUnifiedMemoryForPrompt(unifiedMemory, "planner");

  const resumoMemoriasFallback =
    !blocoMemoriaUnificada && blueprint.orgMemories.length > 0
      ? blueprint.orgMemories
          .slice(0, 8)
          .map((m) => `- ${m.title}: ${m.body.slice(0, 180)}`)
          .join("\n")
      : "";

  const resumoPoliticaFallback =
    !blocoMemoriaUnificada && blueprint.orgPolicyDocument
      ? blueprint.orgPolicyDocument.slice(0, 1500)
      : "";

  return [
    `EMPRESA: ${blueprint.organizationName} | Fuso: ${blueprint.timezone} | Moeda padrão: ${blueprint.currency}`,
    buildMaestroTemporalContextBlock(blueprint.timezone),
    `PAPEL DO SOLICITANTE: ${requestedByRole}${isPlatformAdmin ? " (platform_admin habilitado)" : " (NÃO é platform_admin — NÃO use esp_plataforma_saas)"}`,
    `MÓDULOS ATIVOS: ${blueprint.enabledModules.join(", ") || "núcleo"}`,
    `CAPACIDADES ATIVAS DA ORGANIZAÇÃO: ${blueprint.enabledCapabilities.join(", ") || "padrão"}`,
    "",
    "ESPECIALISTAS DISPONÍVEIS:",
    catalogoEspecialistas,
    "",
    "FUNIS E ETAPAS DA ORGANIZAÇÃO:",
    resumoFunis || "  (nenhum funil ativo cadastrado)",
    resumoTiposEvento ? `TIPOS DE COMPROMISSO DA AGENDA: ${resumoTiposEvento}` : "",
    resumoContas ? `CONTAS FINANCEIRAS ATIVAS: ${resumoContas}` : "",
    resumoPoliticaFallback ? `POLÍTICA PRINCIPAL DA EMPRESA:\n${resumoPoliticaFallback}` : "",
    resumoMemoriasFallback ? `MEMÓRIAS OPERACIONAIS ATIVAS:\n${resumoMemoriasFallback}` : "",
    blocoMemoriaUnificada ? `\n${blocoMemoriaUnificada}\n` : "",
    `CONTEXTO DA TELA ABERTA: ${JSON.stringify(activeContext)}`,
    `ENTIDADES JÁ RESOLVIDAS NO BANCO: ${JSON.stringify({
      activeContact: resolvedEntities.activeContact,
      activeLead: resolvedEntities.activeLead,
      activeConversation: resolvedEntities.activeConversation,
      activePipelineId: resolvedEntities.activePipelineId,
      contacts: resolvedEntities.contacts.slice(0, 10),
      ambiguousContacts: resolvedEntities.ambiguousContacts,
      openLeads: resolvedEntities.openLeads.slice(0, 10),
      products: resolvedEntities.products.slice(0, 10),
      teamMembers: resolvedEntities.teamMembers.slice(0, 10),
    })}`,
    "",
    "DIRETRIZES PARA MONTAR O PLANO DAG:",
    "1. Divida o pedido em passos objetivos por especialista. Passos independentes devem ter `depends_on: []` para rodarem juntos na Onda 0 em paralelo.",
    "2. Quando um passo precisar do ID criado ou consultado por outro passo (ex.: criar contato antes de criar negócio ou agendar reunião), declare o `step_key` anterior em `depends_on`.",
    "3. Se o operador usar pronomes ou referências implícitas ('ele', 'ela', 'os três', 'esse negócio', 'manda proposta pra ele', 'agenda retorno'), resolva usando `activeContact`/`activeLead`, as entidades com `matchedBy: \"session_memory\"` e o CONTEXTO CONTÍNUO DA CONVERSA ATUAL.",
    "4. Se `ambiguousContacts` apontar mais de um homônimo para o nome citado pelo usuário e não houver `activeContact` desambiguando, crie apenas um passo `seguro` de leitura/diagnóstico ou peça confirmação em vez de alterar o cadastro errado.",
    "5. Se o operador pedir apenas para o Maestro guardar/lembrar uma preferência pessoal ou responder algo cuja resposta completa já esteja na conversa/memória sem exigir leitura ou mutação nova nas ferramentas de CRM, use `direct_answer_only: true` e redija `direct_answer` com precisão executiva.",
    "6. Copie literalmente para `instruction` todos os UUIDs relevantes já encontrados em ENTIDADES JÁ RESOLVIDAS, CONTEXTO CONTÍNUO e FUNIS E ETAPAS.",
    "7. Classifique `risk_level` rigorosamente:",
    "   - `seguro`: consultas, buscas, listagens, buscas RAG (`crm_search_knowledge`), previsões, relatórios.",
    "   - `atencao`: criar tarefa, adicionar nota interna, criar contato/negócio, mover negócio de etapa, preparar rascunho de proposta ou agendar retorno/compromisso solicitado pelo gestor.",
    "   - `critico`: enviar mensagem ativa ao cliente no WhatsApp, arquivar/apagar etapa ou registro, cancelar compromisso confirmado de cliente, lançamentos financeiros definitivos de alto impacto, ações em massa ou operações de plataforma.",
    "",
    `PEDIDO DO USUÁRIO:\n"""\n${rawText.trim()}\n"""`,
  ]
    .filter(Boolean)
    .join("\n");
}

export interface PlanMissionDagInput {
  organizationId: string;
  rawText: string;
  requestedByRole: string;
  isPlatformAdmin?: boolean;
  activeContext?: MaestroActiveContext | null;
  blueprint?: TenantOperationalBlueprint;
  resolvedEntities?: ResolvedEntities;
  unifiedMemory?: MaestroUnifiedMemory | null;
  supabase?: SupabaseClient;
}

export type PlanMaestroDagInput = PlanMissionDagInput;

const SAUDACAO_PURA_RE =
  /^(?:oi+|ol[aá]+|opa+|e\s*a[ií]+|bom\s+dia|boa\s+tarde|boa\s+noite|tudo\s+bem|tudo\s+certo|como\s+vai|obrigad[oa]+|valeu+)(?:[\s,!?.]+(?:maestro|tudo\s+bem|tudo\s+certo|como\s+vai|por\s+a[ií]|com\s+voc[eê]))*[\s!?.]*$/i;

function tentarRespostaInstantaneaSemCusto(rawText: string): string | null {
  const limpo = rawText.trim();
  if (!limpo || limpo.length > 60) return null;
  if (!SAUDACAO_PURA_RE.test(limpo)) return null;

  const minusculo = limpo.toLowerCase();
  if (minusculo.includes("obrigad") || minusculo.includes("valeu")) {
    return "Por nada! Estou à disposição se precisar de mais alguma ação na plataforma.";
  }
  if (minusculo.includes("boa tarde")) {
    return "Boa tarde! Tudo pronto por aqui. O que você gostaria de fazer agora?";
  }
  if (minusculo.includes("boa noite")) {
    return "Boa noite! Tudo pronto por aqui. Como posso ajudar na operação agora?";
  }
  return "Bom dia! Tudo ótimo e pronto por aqui. O que você precisa que eu execute agora?";
}

export async function planMissionDag(input: PlanMissionDagInput): Promise<MaestroDagPlan> {
  const saudacaoInstantanea = tentarRespostaInstantaneaSemCusto(input.rawText);
  if (saudacaoInstantanea) {
    return {
      goal_summary: saudacaoInstantanea,
      direct_answer_only: true,
      direct_answer: saudacaoInstantanea,
      steps: [],
      planner_provider: "local",
      planner_model: "instant-greeting",
      tokens_in: 0,
      tokens_out: 0,
      cost_cents: 0,
    };
  }

  const admin = input.supabase ?? createAdminClient();
  const activeContext = input.activeContext ?? {};
  const isPlatformAdmin = Boolean(input.isPlatformAdmin);

  const blueprint =
    input.blueprint ?? (await loadTenantOperationalBlueprint(input.organizationId, admin));
  const resolvedEntities =
    input.resolvedEntities ??
    (await resolveEntitiesForCommand({
      organizationId: input.organizationId,
      rawText: input.rawText,
      activeContext,
      workingContext: input.unifiedMemory?.session?.working_context ?? null,
      blueprint,
      supabase: admin,
    }));

  const runtimeModel = await resolveMaestroModelForOrg({
    admin,
    organizationId: input.organizationId,
    pointId: "maestro_planejador",
    preferOrchestratorAgent: true,
  });

  const systemPrompt =
    runtimeModel.systemPromptOverride ?? MAESTRO_ORCHESTRATOR_META.systemPrompt;
  const promptUsuario = montarPromptDoPlanejador({
    rawText: input.rawText,
    requestedByRole: input.requestedByRole,
    isPlatformAdmin,
    activeContext,
    blueprint,
    resolvedEntities,
    unifiedMemory: input.unifiedMemory ?? null,
  });

  const inicioMs = Date.now();
  try {
    const resultado = await generateObject({
      model: runtimeModel.model,
      schema: dagPlanSchema,
      system: systemPrompt,
      prompt: promptUsuario,
      temperature: temperaturaCompativelMaestro(runtimeModel.modelId),
      providerOptions: buildMaestroFastProviderOptions(
        runtimeModel.provider,
        runtimeModel.modelId,
      ),
      maxRetries: 1,
    });

    const tokensIn = resultado.usage?.inputTokens ?? 0;
    const tokensOut = resultado.usage?.outputTokens ?? 0;
    const costCents =
      (await computeCostCents({
        provider: runtimeModel.provider,
        model: runtimeModel.modelId,
        inputTokens: tokensIn,
        outputTokens: tokensOut,
      })) ?? 0;

    await registrarChamadaDeIa(admin, {
      organization_id: input.organizationId,
      agent_id: runtimeModel.agentId,
      purpose: "maestro_planejador",
      provider: runtimeModel.provider,
      model: runtimeModel.modelId,
      input_tokens: tokensIn,
      output_tokens: tokensOut,
      cost_cents: costCents,
      latency_ms: Date.now() - inicioMs,
    });

    const passosFiltrados = resultado.object.steps.map((st) => ({
      ...st,
      specialist_key:
        st.specialist_key === "esp_plataforma_saas" && !isPlatformAdmin
          ? ("esp_governanca_dados" as const)
          : st.specialist_key,
    }));

    const stepsComOndas = computeTopologicalWaves(passosFiltrados);

    return {
      goal_summary: resultado.object.goal_summary,
      direct_answer_only:
        resultado.object.direct_answer_only && stepsComOndas.length === 0,
      direct_answer: resultado.object.direct_answer ?? null,
      steps: stepsComOndas,
      planner_provider: runtimeModel.provider,
      planner_model: runtimeModel.modelId,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cost_cents: costCents,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await registrarChamadaDeIa(admin, {
      organization_id: input.organizationId,
      agent_id: runtimeModel.agentId,
      purpose: "maestro_planejador",
      provider: runtimeModel.provider,
      model: runtimeModel.modelId,
      input_tokens: 0,
      output_tokens: 0,
      cost_cents: 0,
      latency_ms: Date.now() - inicioMs,
      erro: { message: msg },
    });
    throw err;
  }
}

export const planMaestroDag = planMissionDag;
