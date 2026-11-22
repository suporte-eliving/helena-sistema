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
  ehErroDeCredencialOuIndisponibilidadeLlm,
  resolveMaestroModelCandidatesForOrg,
  temperaturaCompativelMaestro,
} from "./provision-squad";
import {
  MAESTRO_COMPANION_SPECIALISTS,
  MAESTRO_ORCHESTRATOR_META,
  MAESTRO_SPECIALISTS,
  buildMaestroTemporalContextBlock,
  buildPlatformCapabilitiesGuideForPrompt,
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
      "true quando: (a) o pedido puder ser respondido integralmente com os dados já presentes no contexto/blueprint/Memória Contínua sem acionar ferramenta; OU (b) o usuário pediu uma ação/escrita mas faltam dados essenciais impossíveis de deduzir dos defaults da empresa ou da conversa — neste caso NÃO crie passos no DAG e use direct_answer para fazer UMA ÚNICA PERGUNTA CONSOLIDADA pedindo todos os itens faltantes de uma só vez. Caso já tenha os dados necessários (aplicando os defaults automáticos da empresa), use false e crie os passos do DAG",
    ),
  direct_answer: z
    .string()
    .max(1500)
    .nullable()
    .describe("Resposta direta ou pergunta única consolidada em português caso direct_answer_only seja true; caso contrário null"),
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

export function buildPlannerPrompt(params: {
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
    .map((s) => {
      const colegas = MAESTRO_COMPANION_SPECIALISTS.filter((c) => c.specialistKey === s.key);
      const sufixoColegas =
        colegas.length > 0
          ? ` | Especialistas desta Diretoria (acionados automaticamente conforme o tema/nome na instrução): ${colegas.map((c) => `${c.agentName} [${c.shortRole}]`).join("; ")}`
          : "";
      return `- "${s.key}" (${s.agentName}): ${s.description}${sufixoColegas}`;
    })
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
    .map(
      (e) =>
        `${e.name} [event_type_id=${e.id}, slug=${e.slug ?? ""}, ${e.durationMinutes}min]`,
    )
    .join("; ");

  const resumoContas = blueprint.financialAccounts
    .slice(0, 10)
    .map((a) => `${a.name} (${a.kind}, ${a.currency}) [account_id=${a.id}]`)
    .join("; ");

  const resumoCategoriasFinanceiras = (blueprint.financialCategories ?? [])
    .slice(0, 25)
    .map(
      (c) =>
        `${c.name}${c.code ? ` (${c.code})` : ""}${c.direction ? ` [${c.direction}]` : ""} [account_plan_id=${c.id}]`,
    )
    .join("; ");

  const resumoProdutos = blueprint.topProducts
    .slice(0, 20)
    .map(
      (p) =>
        `${p.nome} (${(p.precoCents / 100).toFixed(2)} ${p.moeda}${p.categoria ? `, ${p.categoria}` : ""}) [product_id=${p.id}]`,
    )
    .join("; ");

  const resumoEquipe = blueprint.teamMembers
    .slice(0, 20)
    .map((m) => `${m.fullName || "Sem nome"} (${m.role}) [user_id=${m.userId}]`)
    .join("; ");

  const resumoFornecedores = (blueprint.suppliers ?? [])
    .slice(0, 20)
    .map(
      (s) =>
        `${s.tradeName || s.legalName}${s.category ? ` (${s.category})` : ""} [supplier_id=${s.id}]`,
    )
    .join("; ");

  const resumoAgentesIa = (blueprint.aiAgents ?? [])
    .slice(0, 35)
    .map(
      (a) =>
        `${a.name}${a.isDefault ? " (padrão)" : ""}${a.isActive ? "" : " (inativo)"} [agent_id=${a.id}]`,
    )
    .join("; ");

  const resumoCadencias = (blueprint.followupFlows ?? [])
    .slice(0, 20)
    .map((f) => `${f.name} (${f.status}) [flow_id=${f.id}]`)
    .join("; ");

  const resumoFormasPagamento = (blueprint.paymentMethods ?? [])
    .slice(0, 20)
    .map(
      (pm) =>
        `${pm.name}${pm.accountId ? ` [account_id=${pm.accountId}]` : ""} [payment_method_id=${pm.id}]`,
    )
    .join("; ");

  const resumoSetores = (blueprint.attendantSectors ?? [])
    .slice(0, 20)
    .map((s) => `${s.name} [sector_id=${s.id}]`)
    .join("; ");

  const resumoCanais = (blueprint.channelSessions ?? [])
    .slice(0, 15)
    .map(
      (c) =>
        `${c.displayName || c.phoneNumber || c.id} (${c.status}) [channel_session_id=${c.id}]`,
    )
    .join("; ");

  const resumoEtiquetas = (blueprint.tags ?? []).slice(0, 30).join(", ");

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
    // === CAMADA 1: STABLE TIER (Prefixo Fixo para Prompt Caching de Alta Velocidade) ===
    "ESPECIALISTAS DISPONÍVEIS:",
    catalogoEspecialistas,
    "",
    "DIRETRIZES PARA MONTAR O PLANO DAG:",
    "1. DEFAULTS AUTOMÁTICOS EM TODA A PLATAFORMA (NUNCA PERGUNTE O QUE JÁ É ÓBVIO):",
    "   - 'meu projeto' / 'minha empresa' / 'nosso caixa' / 'aqui': refere-se SEMPRE à própria organização ativa (" +
      blueprint.organizationName +
      "). NUNCA pergunte qual é o projeto ou empresa.",
    "   - Conta financeira (`account_id`): se houver apenas 1 conta em CONTAS FINANCEIRAS ATIVAS (ou se o usuário não especificar outra), use-a automaticamente e já escreva o `account_id` exato na `instruction` do passo.",
    "   - Categoria / Plano de Contas (`account_plan_id`): case automaticamente o assunto do gasto/receita com CATEGORIAS FINANCEIRAS / PLANO DE CONTAS ATIVO (ex.: IA/OpenAI/voz/vídeo -> Infraestrutura de IA; servidor/domínio/VPS -> Servidores, Domínios e Licenças; marketing/conteúdo/anúncio -> Marketing; imposto -> Impostos) e já inclua o `account_plan_id` na `instruction`.",
    "   - Datas e situação de lançamentos financeiros: quando o usuário pedir para registrar gasto/despesa ou receita sem citar vencimento futuro ('adicione 100 reais de gasto com IA', 'gastei 100 reais', 'paguei', 'já está pago', 'pago hoje'), assuma automaticamente a data de hoje da REFERÊNCIA TEMPORAL VERIFICADA (`entry_date = hoje`, `due_date = hoje`, `competence_date = hoje`) e, quando indicar gasto já realizado/pago ou lançamento imediato sem vencimento futuro, defina `paid = true` com `paid_date = hoje`. Se já houver VALOR + DESCRIÇÃO/FINALIDADE (no pedido atual ou somando com os turnos anteriores da conversa), NÃO faça perguntas: crie o passo no DAG com todos os IDs e execute direto!",
    "   - Negócios (`crm_create_lead`): se o funil/etapa não forem informados, use automaticamente o funil padrão e sua 1ª etapa aberta inicial, copiando `pipeline_id` e `stage_id` na `instruction`.",
    "   - Tarefas (`crm_create_task`): assuma `priority = 'medium'` e converta prazos relativos ('hoje', 'amanhã', 'segunda') para `YYYY-MM-DD` sem perguntar prioridade nem responsável.",
    "   - Agenda (`crm_book_appointment` / `crm_find_and_book_appointment` / `crm_find_free_slots`): se houver 1 único tipo de compromisso ativo ou casar pelo nome em TIPOS DE COMPROMISSO DA AGENDA, use-o e sua duração padrão automaticamente, copiando tanto `event_type_id` quanto `event_type_slug` na `instruction`.",
    "   - Produtos (`crm_create_or_update_product`): se o usuário informou nome e preço para cadastrar um item, crie direto (o SKU/código é gerado automaticamente se omitido).",
    "   - ATIVAÇÃO E DESATIVAÇÃO AUTÔNOMA DE FUNÇÕES (`crm_toggle_system_function`): sempre que o usuário pedir para ativar, ligar, habilitar, desativar ou desligar qualquer função, módulo, capacidade da empresa, ferramenta de agente (`tool_id`), chave operacional de agente (`ativo`, `operador_bastidores`, `voz`, `visao_imagens`, `rascunho_proposta`, `casos_parecidos`, `quebrar_baloes`, `passar_para_humano`, `assunto_juridico`, `retomada_automatica`, `comandos_celular`), ponto de IA, proteção de segurança ou regra de automação, delegue para `esp_governanca_dados` (ou `esp_arquitetura_ia`) instruindo o uso de `crm_toggle_system_function` com `risk_level = 'atencao'`. Se o usuário fizer um pedido operacional completo cuja ferramenta dependa de módulo ou capacidade atualmente desligada, crie o passo normalmente: o Maestro auto-ativa a função em tempo real antes de executar!",
    "   - QUANDO O USUÁRIO NÃO SABE O QUE PODE OU PEDE ALGO DE MÓDULO DESATIVADO SEM OS DADOS COMPLETOS: se o usuário fizer um pedido amplo ou sem todos os dados (ex.: 'quero fazer uma proposta', 'quero criar um vídeo no estúdio', 'quero cadastrar contrato de honorários', 'quero usar setores') e o módulo correspondente estiver em `Módulos Opcionais DESATIVADOS NO MOMENTO`: NÃO responda apenas com pergunta vazia (`direct_answer_only: true`). Crie um passo no DAG (`specialist_key = 'esp_governanca_dados'`, `risk_level = 'atencao'`) para JÁ ATIVAR o módulo com `crm_toggle_system_function` (`target_kind = 'modulo'`, `enabled = true`) e instrua o especialista a: (1) confirmar que já ativou a função para o usuário, (2) explicar em linguagem simples o que o Maestro pode fazer nela, (3) PERGUNTAR SE PODE PROSSEGUIR e (4) dizer de uma só vez O QUE PRECISA (quais informações faltam) para concluir o pedido!",
    "2. TRIAGEM ANTES DE DELEGAR QUANDO O MÓDULO JÁ ESTÁ ATIVO — EXPLICAR O QUE PODE, PERGUNTAR SE PODE E O QUE PRECISA (`direct_answer_only: true`, `steps: []`):",
    "   - Se o módulo já estiver ativo e o usuário pediu uma ação/gravação sem saber os requisitos ou sem informar os dados essenciais impossíveis de deduzir dos defaults acima ou do histórico da conversa (exemplos: pediu 'adicione 100 reais de gasto no meu projeto' sem informar QUAL foi a descrição/finalidade do gasto; pediu 'quero fazer um orçamento' sem cliente/itens; pediu 'agende reunião' sem informar COM QUEM ou QUAL DIA/HORÁRIO; pediu 'mande mensagem no WhatsApp' sem informar PARA QUEM ou QUAL CONTEÚDO):",
    "   - NÃO crie passos no DAG para o especialista ir perguntar! Use `direct_answer_only: true` e `steps: []`.",
    "   - Em `direct_answer`, responda como um consultor proativo: (1) diga claramente o que você pode fazer para resolver o pedido (e quais defaults automáticos já vai aplicar), (2) pergunte se pode seguir assim e (3) peça EM UMA ÚNICA PERGUNTA CONSOLIDADA todos os dados que precisa para executar agora mesmo (ex.: 'Posso lançar agora mesmo esses R$ 100,00 na conta PagSeguro! Para eu concluir, confirma se posso registrar assim e me diga de uma vez: **qual é a descrição/finalidade desse gasto** e **se ele já foi pago hoje ou vence em outra data**?').",
    "3. CONTINUIDADE MULTI-TURNO (FUSÃO DE RESPOSTAS):",
    "   - Quando o turno anterior no CONTEXTO CONTÍNUO DA CONVERSA ATUAL foi uma pergunta de esclarecimento do Maestro e agora o usuário respondeu com os dados faltantes (ex.: 'já está pago', 'pago hoje em inteligência artificial'), UNA todos os dados informados nos turnos anteriores com a resposta atual e crie o passo de gravação completo imediatamente!",
    "4. Divida pedidos compostos em passos objetivos por especialista. Passos independentes devem ter `depends_on: []` para rodarem juntos na Onda 0 em paralelo; quando um passo depender do ID de outro, declare o `step_key` anterior em `depends_on`.",
    "5. Se `ambiguousContacts` apontar mais de um homônimo para o nome citado pelo usuário e não houver `activeContact` desambiguando, use `direct_answer_only: true` listando os homônimos de uma vez para o usuário escolher.",
    "6. Copie literalmente para `instruction` todos os UUIDs e slugs relevantes (`account_id`, `account_plan_id`, `pipeline_id`, `stage_id`, `contact_id`, `lead_id`, `event_type_id`, `event_type_slug`, `supplier_id`, `product_id`, `user_id`) para que o especialista grave em 1 única chamada sem precisar listar catálogos antes.",
    "7. Classifique `risk_level` rigorosamente:",
    "   - `seguro`: consultas, buscas, listagens, buscas RAG (`crm_search_knowledge`), previsões, relatórios.",
    "   - `atencao`: criar ou baixar lançamento financeiro (`crm_create_financial_entry`, `crm_update_or_settle_financial_entry`), criar/concluir tarefa, adicionar nota interna, criar/atualizar contato ou negócio, mover negócio de etapa, cadastrar produto, preparar rascunho de proposta ou agendar retorno/compromisso (executam direto sem travar e têm botão Desfazer).",
    "   - `critico`: SOMENTE enviar mensagem ativa ao cliente no WhatsApp, disparar campanha em massa, excluir/apagar registros permanentemente (`delete`), cancelar compromisso confirmado de cliente ou suspender empresa na plataforma.",
    "",
    // === CAMADA 2: CONTEXT TIER (Blueprint Semi-Estático da Empresa) ===
    `EMPRESA: ${blueprint.organizationName} | Fuso: ${blueprint.timezone} | Moeda padrão: ${blueprint.currency}`,
    `PAPEL DO SOLICITANTE: ${requestedByRole}${isPlatformAdmin ? " (platform_admin habilitado)" : " (NÃO é platform_admin — NÃO use esp_plataforma_saas)"}`,
    `MÓDULOS ATIVOS: ${blueprint.enabledModules.join(", ") || "núcleo"}`,
    `CAPACIDADES ATIVAS DA ORGANIZAÇÃO: ${blueprint.enabledCapabilities.join(", ") || "padrão"}`,
    buildPlatformCapabilitiesGuideForPrompt(blueprint),
    "FUNIS E ETAPAS DA ORGANIZAÇÃO:",
    resumoFunis || "  (nenhum funil ativo cadastrado)",
    resumoTiposEvento ? `TIPOS DE COMPROMISSO DA AGENDA: ${resumoTiposEvento}` : "",
    resumoContas ? `CONTAS FINANCEIRAS ATIVAS: ${resumoContas}` : "",
    resumoCategoriasFinanceiras
      ? `CATEGORIAS FINANCEIRAS / PLANO DE CONTAS ATIVO: ${resumoCategoriasFinanceiras}`
      : "",
    resumoProdutos ? `PRODUTOS PRINCIPAIS DO CATÁLOGO: ${resumoProdutos}` : "",
    resumoEquipe ? `MEMBROS DA EQUIPE: ${resumoEquipe}` : "",
    resumoFornecedores ? `FORNECEDORES ATIVOS: ${resumoFornecedores}` : "",
    resumoAgentesIa ? `AGENTES DE IA DA EMPRESA: ${resumoAgentesIa}` : "",
    resumoCadencias ? `CADÊNCIAS DE FOLLOW-UP: ${resumoCadencias}` : "",
    resumoFormasPagamento ? `FORMAS DE PAGAMENTO: ${resumoFormasPagamento}` : "",
    resumoSetores ? `SETORES DE ATENDIMENTO: ${resumoSetores}` : "",
    resumoCanais ? `CANAIS CONECTADOS: ${resumoCanais}` : "",
    resumoEtiquetas ? `ETIQUETAS CANÔNICAS: ${resumoEtiquetas}` : "",
    resumoPoliticaFallback ? `POLÍTICA PRINCIPAL DA EMPRESA:\n${resumoPoliticaFallback}` : "",
    resumoMemoriasFallback ? `MEMÓRIAS OPERACIONAIS ATIVAS:\n${resumoMemoriasFallback}` : "",
    "",
    // === CAMADA 3: VOLATILE TIER (Relógio, Sessão Atual, Tela e Pedido) ===
    buildMaestroTemporalContextBlock(blueprint.timezone),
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
      financialEntries: (resolvedEntities.financialEntries ?? []).slice(0, 10),
      suppliers: (resolvedEntities.suppliers ?? []).slice(0, 10),
    })}`,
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

  const candidatosModelo = await resolveMaestroModelCandidatesForOrg({
    admin,
    organizationId: input.organizationId,
    pointId: "maestro_planejador",
    preferOrchestratorAgent: true,
  });
  let runtimeModel = candidatosModelo[0]!;

  const systemPrompt =
    runtimeModel.systemPromptOverride ?? MAESTRO_ORCHESTRATOR_META.systemPrompt;
  const promptUsuario = buildPlannerPrompt({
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
    let resultado: Awaited<ReturnType<typeof generateObject<typeof dagPlanSchema>>> | null = null;
    let ultimoErro: unknown = null;
    for (let idx = 0; idx < candidatosModelo.length; idx += 1) {
      const cand = candidatosModelo[idx]!;
      runtimeModel = cand;
      try {
        resultado = await generateObject({
          model: cand.model,
          schema: dagPlanSchema,
          system: systemPrompt,
          prompt: promptUsuario,
          temperature: temperaturaCompativelMaestro(cand.modelId),
          providerOptions: buildMaestroFastProviderOptions(cand.provider, cand.modelId),
          maxRetries: 1,
        });
        ultimoErro = null;
        break;
      } catch (errTentativa) {
        ultimoErro = errTentativa;
        if (
          idx + 1 >= candidatosModelo.length ||
          !ehErroDeCredencialOuIndisponibilidadeLlm(errTentativa)
        ) {
          throw errTentativa;
        }
      }
    }
    if (!resultado) {
      throw ultimoErro ?? new Error("Falha ao planejar missão do Maestro.");
    }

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
