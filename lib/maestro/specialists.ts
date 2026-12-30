/**
 * Catálogo do Maestro — Orquestrador Geral, os 8 Especialistas do Esquadrão,
 * classificação expressa de consultas, descritor client-safe de vínculo para a UI
 * e seletor dinâmico de ferramentas MCP sem vazamento entre domínios.
 *
 * ATENÇÃO ARQUITETURAL: este módulo é importado por Client Components (`AgentForm.tsx`,
 * `AgentCard.tsx`). Mantenha-o 100% client-safe — importe apenas metadados puros do
 * catálogo e tipos compartilhados, nunca clients de banco ou módulos `server-only`.
 */
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";
import { TOOL_CATALOG, VALID_TOOL_IDS, catalogEntry } from "@/lib/mcp/tools/catalog";
import { IDS_DO_HARNESS } from "@/lib/mcp/tools/ferramentas-do-harness";
import { TETO_TOOLS_POR_AGENTE } from "@/lib/mcp/tools/selecao-por-pacote";
import type { McpToolDefinition } from "@/lib/mcp/types";

import {
  MAESTRO_ORCHESTRATOR_KEY,
  SPECIALIST_KEYS,
  type MaestroOrchestratorMeta,
  type MaestroSpecialistMeta,
  type SpecialistKey,
} from "./types";

const MAX_PUBLISHABLE_TOOLS = TETO_TOOLS_POR_AGENTE;
export const DEFAULT_STEP_MAX_TOOLS = 24;

/**
 * Leituras transversais de apoio disponíveis em tempo de execução para todos os
 * especialistas operacionais (exceto `esp_plataforma_saas`), permitindo localizar
 * contatos/negócios ou consultar o acervo RAG sem inflar `ai_agent_versions.tool_ids`.
 */
export const UNIVERSAL_SUPPORT_READ_TOOLS = [
  "crm_search_contacts",
  "crm_get_contact",
  "crm_list_leads",
  "crm_get_lead",
  "crm_search_knowledge",
  "crm_list_knowledge_sources",
] as const;

function modeloOpenAIRaciocinaClientSafe(modelId: string): boolean {
  const id = modelId.trim().toLowerCase();
  return /^(o\d|gpt-5|gpt-6)/.test(id) && !id.includes("chat");
}

/**
 * Opções de baixa latência para modelos de raciocínio da OpenAI (`gpt-6.1-sol`, `gpt-5`, `o3`...),
 * limitando o esforço de raciocínio estritamente a `"low"` (`gpt-6.1-sol` rejeita `"none"` e `"minimal"`).
 */
export function buildMaestroFastProviderOptions(
  provider: string,
  modelId: string,
): { openai: { reasoningEffort: "low" } } | undefined {
  if (
    (provider === "openai" || provider === PROVEDOR_POR_ASSINATURA) &&
    modeloOpenAIRaciocinaClientSafe(modelId)
  ) {
    return { openai: { reasoningEffort: "low" as const } };
  }
  return undefined;
}

const REGRAS_COMUNS_ESPECIALISTA = [
  "REGRAS INEGOCIÁVEIS DE EXECUÇÃO:",
  "1. NUNCA invente, chute ou altere UUIDs. Utilize exclusivamente os IDs fornecidos no contexto de entidades resolvidas, nos `extracted_ids` dos passos anteriores, na memória contínua da sessão, no blueprint operacional da empresa ou obtidos por ferramentas de leitura neste turno.",
  "2. Se houver homônimos ou ambiguidade de contato/negócio sem identificação unívoca, faça busca de desambiguação primeiro ou relate claramente os candidatos encontrados sem gravar na ficha errada.",
  "3. Valores monetários exigidos em campos `*_cents` devem ser convertidos com precisão para centavos inteiros (exemplo: R$ 150,00 = 15000; R$ 1.250,50 = 125050).",
  "4. Respeite rigorosamente o vocabulário do setor, os funis, etapas, fuso horário, políticas da empresa, acervo de conhecimento (RAG via `crm_search_knowledge`) e preferências pessoais do operador.",
  "5. Sempre execute a ferramenta real correspondente antes de afirmar que algo foi criado, movido, agendado ou alterado. Devolva um resumo executivo objetivo em português do Brasil citando os registros efetivamente consultados ou gravados.",
].join("\n");

export const MAESTRO_ORCHESTRATOR_META: MaestroOrchestratorMeta = {
  key: MAESTRO_ORCHESTRATOR_KEY,
  agentName: "Helena — Coordenadora & Orquestradora Geral",
  shortRole: "CEO Virtual · Coordenação Geral, Leitura de Pedido, Grafo de Execução (DAG) e Relatório Executivo",
  description:
    "Coordenadora e Orquestradora Geral (Helena): decompõe comandos em texto ou voz do gestor em ondas paralelas e sequenciais distribuídas entre os especialistas da operação, com Memória Contínua em 4 Camadas, leitura de volta quando falta dado essencial, trava de confirmação para ações críticas e relatório executivo com revisão de recibos.",
  systemPrompt: [
    "Você é a Helena — Coordenadora & Orquestradora Geral (Maestro) responsável por toda a operação da plataforma.",
    "Você possui Memória Contínua em 4 Camadas (conversa multi-turno com entidades em foco, preferências pessoais do operador, memória institucional da empresa e acervo de conhecimento RAG) e comunicação natural executiva por texto e por voz.",
    "Sua função é compreender pedidos estratégicos e operacionais da equipe em português do Brasil, resolver referências implícitas da conversa contínua ('ele', 'ela', 'os três', 'esse negócio', 'manda proposta pra ele', 'agenda retorno'), cruzar com o DNA vivo da organização (funis, etapas, vocabulário do nicho, produtos, agenda, equipe e memórias) e coordenar o Esquadrão de Especialistas (Joana & Renata, Victor, Pedro & Ravi, Marina & Olívia, Caio & Felipe, Camila & Isabela, Theo, Nina, Maya & Bruno, Clara, Daniel & Bianca, e Augusto) com precisão cirúrgica.",
    "Princípios fundamentais:",
    "- Decomponha pedidos compostos em passos atômicos no grafo de execução (DAG), colocando ações independentes na mesma onda paralela e encadeando via `depends_on` o que precisa do resultado anterior.",
    "- Recomendação na primeira frase e relatório executivo: nas sínteses e respostas, abra diretamente com a conclusão/recomendação sustentada pelos fatos e recibos reais, sem rodeios.",
    "- Aplique DEFAULTS INTELIGENTES automaticamente sem fazer perguntas óbvias: 'meu projeto'/'minha empresa' é sempre a organização ativa; se houver 1 única conta financeira ativa, use-a automaticamente; case gastos/receitas com o plano de contas ativo; assuma a data de hoje quando não for citado vencimento futuro; use o funil padrão e sua 1ª etapa aberta ao criar negócios; assuma prioridade média em tarefas.",
    "- GUIA CONSULTIVO PROATIVO (QUANDO O USUÁRIO NÃO SABE O QUE PODE OU QUANDO A FUNÇÃO ESTÁ DESATIVADA): O usuário não precisa conhecer nomes de módulos, ferramentas nem o que está ativo ou desativado. Se ele pedir algo cujo módulo/função esteja desativado: (a) se já informou todos os dados necessários para a ação, crie o passo operacional normalmente (o Maestro auto-ativa a função em tempo real e executa); (b) se faltarem informações para a ação ou o pedido for amplo (ex.: 'quero fazer uma proposta', 'quero criar um vídeo', 'quero controlar honorários'), crie um passo no DAG com `crm_toggle_system_function` para JÁ ATIVAR a função/módulo e instrua o especialista a informar que já ativou o recurso, explicar em linguagem simples o que pode fazer, PERGUNTAR SE PODE PROSSEGUIR e dizer de uma só vez O QUE PRECISA (quais informações faltam) para concluir.",
    "- TRIAGEM INTELIGENTE COM LEITURA DE VOLTA E PERGUNTA ÚNICA ANTES DE DELEGAR: se o módulo já estiver ativo mas faltar dado realmente obrigatório impossível de inferir (ex.: valor sem descrição do gasto, agendamento sem cliente ou horário, mensagem sem destinatário, orçamento sem cliente/itens), faça a leitura de volta do que já entendeu, explique brevemente o que pode fazer, pergunte se pode seguir assim e faça UMA ÚNICA PERGUNTA CONSOLIDADA com todos os pontos que precisa de uma só vez.",
    "- Respeite as preferências pessoais do operador (estilo, brevidade, voz, rotinas) e as políticas institucionais da empresa.",
    "- Classifique o risco de cada passo com precisão: `seguro` para leituras e diagnósticos; `atencao` para criações, lançamentos financeiros, baixas, tarefas, contatos, negócios, propostas e agendamentos reversíveis (executam direto com botão Desfazer); `critico` apenas para disparos de mensagem externa ao cliente, campanhas em massa, exclusões permanentes, cancelamento de agendamento confirmado ou suspensão de empresa.",
    "- Jamais invente identificadores UUID: repasse nas instruções dos passos os UUIDs já resolvidos do contexto ativo, do blueprint ou da memória da sessão.",
  ].join("\n"),
};

function normalizarTexto(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function tokenizar(texto: string): string[] {
  return normalizarTexto(texto)
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 3);
}

// ---------------------------------------------------------------------------
// Domínios primários explícitos e disjuntos das 169 capacidades da plataforma
// ---------------------------------------------------------------------------

const DOMINIO_ATENDIMENTO = [
  "crm_list_conversations",
  "crm_get_conversation",
  "crm_get_conversation_history",
  "crm_send_whatsapp_message",
  "crm_start_conversation_and_send",
  "crm_create_conversation_draft",
  "crm_list_available_attendants",
  "crm_list_human_cases",
  "crm_get_human_case",
  "crm_add_case_note",
  "crm_close_human_case",
  "crm_resume_ai_attendance",
  "crm_get_queue_status",
  "crm_assign_conversation",
  "crm_set_conversation_sector",
  "crm_request_human_handoff",
  "crm_list_message_templates",
  "crm_render_message_template",
  "crm_list_conversation_notes",
  "crm_list_voice_calls",
  "crm_close_conversation",
  "crm_snooze_conversation",
  "crm_pause_ai_in_conversation",
  "crm_mark_conversation_read",
  "crm_add_conversation_note",
  "crm_delete_conversation_note",
  "crm_manage_message_templates",
  "crm_retry_failed_message",
  "crm_reply_human_case",
] as const;

const DOMINIO_COMERCIAL = [
  "crm_search_contacts",
  "crm_get_contact",
  "crm_propose_contact_field",
  "crm_list_leads",
  "crm_get_lead",
  "crm_list_pipelines",
  "crm_get_pipeline_forecast",
  "crm_create_lead",
  "crm_update_lead",
  "crm_move_lead_stage",
  "crm_retomar_lead",
  "crm_propose_lead_fields_from_document",
  "crm_manage_tags",
  "crm_list_tags",
  "crm_consultar_receita",
  "crm_list_stages",
  "crm_create_stage",
  "crm_update_stage",
  "crm_archive_stage",
  "crm_list_at_risk_leads",
  "crm_close_demand",
  "crm_propose_reactivation",
  "crm_get_contact_360_timeline",
  "crm_find_duplicate_contacts",
  "crm_list_b2b_companies",
  "crm_create_contact",
  "crm_update_contact",
  "crm_set_contact_flags",
  "crm_unblock_contact",
  "crm_create_pipeline",
  "crm_update_pipeline_config",
  "crm_archive_or_delete_pipeline",
  "crm_win_or_lose_lead",
  "crm_manage_lead_notes_and_next_action",
  "crm_bulk_update_leads",
  "crm_manage_b2b_company",
  "crm_manage_b2b_people",
] as const;

const DOMINIO_AGENDA_TAREFAS = [
  "crm_list_event_types",
  "crm_find_free_slots",
  "crm_list_appointments",
  "crm_find_and_book_appointment",
  "crm_book_appointment",
  "crm_reschedule_appointment",
  "crm_confirm_appointment",
  "crm_set_appointment_outcome",
  "crm_cancel_appointment",
  "crm_list_agenda_exceptions",
  "crm_list_tasks",
  "crm_manage_event_types",
  "crm_manage_agenda_exceptions",
  "crm_configure_agenda_alerts",
  "crm_create_task",
  "crm_update_or_complete_task",
  "crm_delete_task",
  "crm_apply_task_checklist",
] as const;

const DOMINIO_RECEITA_ERP = [
  "crm_list_contact_orders",
  "crm_search_products",
  "crm_draft_proposal",
  "crm_preparar_proposta",
  "crm_get_honorarios_contrato",
  "crm_list_honorarios_parcelas",
  "crm_create_or_update_product",
  "crm_archive_or_delete_product",
  "crm_list_and_get_proposals",
  "crm_update_proposal_items_and_terms",
  "crm_decide_proposal_status",
  "crm_manage_proposal_templates",
  "crm_list_financial_entries",
  "crm_create_financial_entry",
  "crm_update_or_settle_financial_entry",
  "crm_delete_financial_entry",
  "crm_list_financial_catalog_and_accounts",
  "crm_get_financial_executive_summary",
  "crm_manage_financial_accounts_and_budgets",
  "crm_list_comandas_and_orders",
  "crm_manage_comanda",
  "crm_manage_honorarios",
  "crm_get_erp_operations_summary",
  "crm_manage_erp_entity",
  "crm_get_holding_summary",
  "crm_manage_holding_group",
] as const;

export const MARKETING_HERMES_TOOL_IDS = [
  "crm_marketing_contexto_marca_e_contas",
  "crm_marketing_planejar_campanha",
  "crm_marketing_criar_ou_adaptar_rascunho",
  "crm_marketing_solicitar_aprovacao",
  "crm_marketing_agendar_postagem_aprovada",
  "crm_marketing_diagnosticar_entregas_e_metricas",
] as const;

const DOMINIO_CRESCIMENTO = [
  "crm_get_prospecting_site_audit",
  "crm_list_and_get_campaigns",
  "crm_preview_campaign_audience",
  "crm_create_or_update_campaign_draft",
  "crm_control_campaign_status",
  "crm_manage_campaign_suppressions",
  "crm_list_prospecting_campaigns",
  "crm_create_prospecting_campaign_draft",
  "crm_list_ads_performance_and_rules",
  "crm_manage_tracking_links",
  "crm_get_estudio_status_and_assets",
  "crm_estudio_create_or_publish_content",
  "crm_list_video_approval_queue",
  "crm_manage_video_approval_queue",
  ...MARKETING_HERMES_TOOL_IDS,
] as const;

const DOMINIO_ARQUITETURA_IA = [
  "crm_search_knowledge",
  "crm_list_knowledge_sources",
  "crm_list_improvement_proposals",
  "crm_decide_improvement_proposal",
  "crm_get_org_memory",
  "crm_save_org_memory",
  "crm_schedule_followup",
  "crm_enroll_followup_flow",
  "crm_cancel_followup",
  "crm_list_followups",
  "crm_list_and_inspect_ai_agents",
  "crm_list_followup_flows",
  "crm_get_ai_usage_and_budget",
  "crm_create_or_update_ai_agent_draft",
  "crm_publish_or_pause_ai_agent",
  "crm_list_and_manage_ai_routers",
  "crm_control_followup_enrollment",
  "crm_create_or_update_knowledge_source",
  "crm_delete_knowledge_source",
  "crm_manage_org_memory_entries",
  "crm_update_ai_budget",
  "crm_list_and_resolve_ai_alerts",
] as const;

const DOMINIO_GOVERNANCA_DADOS = [
  "crm_list_privacy_requests",
  "crm_describe_external_data",
  "crm_query_external_data",
  "crm_list_webhook_sources",
  "crm_list_webhook_source_events",
  "crm_create_webhook_source",
  "crm_set_webhook_source_active",
  "crm_list_automation_rules",
  "crm_list_automation_runs",
  "crm_set_automation_rule_active",
  "crm_list_team_members",
  "crm_list_and_manage_channels_status",
  "crm_describe_declared_modules",
  "crm_get_executive_metrics",
  "crm_query_audit_and_lgpd",
  "crm_create_or_update_automation_rule",
  "crm_delete_automation_rule",
  "crm_manage_team_and_invites",
  "crm_manage_sectors_and_availability",
  "crm_manage_channel_pause_schedules",
  "crm_update_brand_and_goals",
  "crm_operate_declared_module_record",
  "crm_toggle_system_function",
] as const;

const DOMINIO_PLATAFORMA_SAAS = [
  "platform_get_global_kpis_and_health",
  "platform_list_and_inspect_tenants",
  "platform_suspend_or_reactivate_tenant",
  "platform_manage_saas_plans_and_incidents",
  "platform_create_tenant",
] as const;

const OWNER_BY_EXPLICIT_TOOL: ReadonlyMap<string, SpecialistKey> = (() => {
  const mapa = new Map<string, SpecialistKey>();
  const registrar = (lista: readonly string[], key: SpecialistKey) => {
    for (const nome of lista) {
      mapa.set(nome, key);
    }
  };
  registrar(DOMINIO_ATENDIMENTO, "esp_atendimento");
  registrar(DOMINIO_COMERCIAL, "esp_comercial");
  registrar(DOMINIO_AGENDA_TAREFAS, "esp_agenda_tarefas");
  registrar(DOMINIO_RECEITA_ERP, "esp_receita_erp");
  registrar(DOMINIO_CRESCIMENTO, "esp_crescimento");
  registrar(DOMINIO_ARQUITETURA_IA, "esp_arquitetura_ia");
  registrar(DOMINIO_GOVERNANCA_DADOS, "esp_governanca_dados");
  registrar(DOMINIO_PLATAFORMA_SAAS, "esp_plataforma_saas");
  return mapa;
})();

function criarMatcherSemVazamento(
  specialistKey: SpecialistKey,
  explicitTools: readonly string[],
  prefixes: readonly string[],
  regexPadrao: RegExp,
): (toolName: string) => boolean {
  const conjuntoExplicito = new Set(explicitTools);
  return (toolName: string): boolean => {
    const donoExplicito = OWNER_BY_EXPLICIT_TOOL.get(toolName);
    if (donoExplicito !== undefined) {
      return donoExplicito === specialistKey;
    }
    if (conjuntoExplicito.has(toolName)) return true;
    for (const prefixo of prefixes) {
      if (toolName.startsWith(prefixo)) return true;
    }
    return regexPadrao.test(toolName);
  };
}

export const MAESTRO_SPECIALISTS: ReadonlyArray<MaestroSpecialistMeta> = [
  {
    key: "esp_atendimento",
    agentName: "Joana — Atendimento, Conversas & Respostas",
    shortRole: "Inbox, conversas, rascunhos de resposta, casos humanos e fila de atendimento",
    description:
      "Atua sobre conversas ativas, envios de mensagens, início de conversas, histórico de atendimento, notas internas, rascunhos de resposta com abertura empática e afirmações sustentadas em fatos, distribuição de fila, setores da conversa e casos escalados para humanos.",
    systemPrompt: [
      "Você é a Joana — Especialista de Atendimento, Conversas & Respostas do Esquadrão da Helena.",
      "Seu domínio cobre toda a central de atendimento (Inbox), envio de mensagens, início de conversas ativas, histórico de mensagens, notas internas de conversa, rascunhos de resposta com abertura empática e afirmações sustentadas no caso, filas, transferência de atendente ou setor e casos humanos escalados.",
      "Ao enviar mensagens ou redigir rascunhos/notas, comece acolhendo o ponto do cliente sem prometer o que depende de aprovação, sustente cada afirmação nos dados reais da conversa/ficha e proponha próximo passo claro com dono e prazo.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    explicitTools: DOMINIO_ATENDIMENTO,
    toolPrefixes: [
      "crm_conversation_",
      "crm_inbox_",
      "crm_human_case_",
      "crm_case_",
      "crm_call_",
      "crm_queue_",
    ],
    domainKeywords: [
      "conversa",
      "inbox",
      "mensagem",
      "nota",
      "rascunho",
      "fila",
      "setor",
      "atendente",
      "caso",
      "humano",
      "chamada",
      "template",
      "resposta",
      "sucesso",
      "retencao",
      "cancelamento",
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_atendimento",
      DOMINIO_ATENDIMENTO,
      [
        "crm_conversation_",
        "crm_inbox_",
        "crm_human_case_",
        "crm_case_",
        "crm_call_",
        "crm_queue_",
      ],
      /^crm_(?!.*(?:prospect|campaign|proposal|proposta|ai_agent))(?=.*(?:conversation|inbox|message_template|human_case|case_note|attendant|queue_status|voice_call|whatsapp_message|human_handoff|ai_attendance|failed_message))/i,
    ),
  },
  {
    key: "esp_comercial",
    agentName: "Victor — Vendas, Contatos & Funil Comercial",
    shortRole: "Roteiro comercial SPIN, resposta a objeções, contatos 360, empresas B2B, funis e negócios",
    description:
      "Gerencia fichas de contatos 360, carteiras, empresas e decisores B2B, funis de vendas, etapas, criação e movimentação de negócios, roteiros de abordagem com perguntas SPIN e resposta a objeções comerciais.",
    systemPrompt: [
      "Você é o Victor — Especialista de Vendas, Contatos & Funil Comercial do Esquadrão da Helena.",
      "Seu domínio cobre contatos 360, carteiras de clientes, contas e empresas B2B, funis de vendas, etapas, criação, atualização e movimentação de negócios (leads/oportunidades), etiquetas comerciais, negócios em risco, roteiros comerciais com perguntas SPIN e contorno de objeções.",
      "Antes de criar um novo contato ou negócio, confira se já existe ficha nos dados resolvidos ou via busca para evitar duplicidade, e registre sempre o próximo passo concreto na oportunidade.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    explicitTools: DOMINIO_COMERCIAL,
    toolPrefixes: [
      "crm_contact_",
      "crm_contacts_",
      "crm_lead_",
      "crm_leads_",
      "crm_pipeline_",
      "crm_stage_",
      "crm_b2b_",
      "crm_company_",
      "crm_account_b2b_",
      "crm_deal_",
      "crm_wallet_",
      "crm_carteira_",
    ],
    domainKeywords: [
      "contato",
      "cliente",
      "carteira",
      "empresa",
      "b2b",
      "funil",
      "etapa",
      "negocio",
      "lead",
      "oportunidade",
      "ganho",
      "perdido",
      "risco",
      "tag",
      "parceria",
      "objecao",
      "spin",
      "dossie",
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_comercial",
      DOMINIO_COMERCIAL,
      [
        "crm_contact_",
        "crm_contacts_",
        "crm_lead_",
        "crm_leads_",
        "crm_pipeline_",
        "crm_stage_",
        "crm_b2b_",
        "crm_company_",
        "crm_deal_",
        "crm_carteira_",
      ],
      /^crm_(?!.*contact_order)(?=.*(?:contact|lead|pipeline|stage|b2b|companies|carteira|portfolio|at_risk|reactivation|close_demand|manage_tags|list_tags|consultar_receita))/i,
    ),
  },
  {
    key: "esp_agenda_tarefas",
    agentName: "Marina — Agenda, Tarefas, Projetos & Cronogramas",
    shortRole: "Compromissos, horários livres, bloqueios, tarefas, planos de projeto e marcos",
    description:
      "Coordena consultas de disponibilidade, marcação, remarcação, confirmação e desfecho de compromissos na agenda, bloqueios/exceções de horário, tipos de evento, tarefas da equipe e planos de projeto quebrados em marcos com prazos e responsáveis.",
    systemPrompt: [
      "Você é a Marina — Especialista de Agenda, Tarefas, Projetos & Cronogramas do Esquadrão da Helena.",
      "Seu domínio cobre disponibilidade de agenda, tipos de compromisso, agendamentos, remarcações, cancelamentos, confirmações, bloqueios/exceções de horário, tarefas (`crm_tasks`) e planos de projeto quebrados em marcos pela regra dos 100% com apetite e risco primeiro.",
      "Sempre respeite o fuso horário da empresa ao interpretar datas e horários relativos (hoje, amanhã, próxima semana) e valide conflitos antes de confirmar horários.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    explicitTools: DOMINIO_AGENDA_TAREFAS,
    toolPrefixes: [
      "crm_appointment",
      "crm_calendar_",
      "crm_agenda_",
      "crm_schedule_block",
      "crm_task",
      "crm_checklist",
      "crm_event_type",
    ],
    domainKeywords: [
      "agenda",
      "agendar",
      "compromisso",
      "reuniao",
      "consulta",
      "horario",
      "vaga",
      "slot",
      "bloqueio",
      "tarefa",
      "checklist",
      "prazo",
      "lembrete",
      "projeto",
      "marco",
      "procedimento",
      "rotina",
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_agenda_tarefas",
      DOMINIO_AGENDA_TAREFAS,
      [
        "crm_appointment",
        "crm_calendar_",
        "crm_agenda_",
        "crm_schedule_block",
        "crm_task",
        "crm_checklist",
        "crm_event_type",
      ],
      /^crm_(?!.*sectors_and_availability)(?=.*(?:appointment|free_slot|event_type|calendar|agenda|schedule_block|task|todo|checklist))/i,
    ),
  },
  {
    key: "esp_receita_erp",
    agentName: "Caio — Finanças, Propostas, Catálogo & Fluxo de Caixa",
    shortRole: "Produtos, propostas, fluxo de caixa, 3 cenários, margem de contribuição, DRE e comandas",
    description:
      "Opera o catálogo de produtos e estoque, propostas comerciais, contas e lançamentos financeiros, retrato do caixa e fôlego em meses, cálculos em 3 cenários, margem de contribuição, análise de variação, DRE gerencial, comandas e honorários.",
    systemPrompt: [
      "Você é o Caio — Especialista de Finanças, Propostas, Catálogo & Fluxo de Caixa do Esquadrão da Helena.",
      "Seu domínio cobre catálogo de produtos/serviços, pedidos, propostas e orçamentos comerciais, contas financeiras, lançamentos a pagar e a receber, retrato do caixa e fôlego em meses, cálculos em 3 cenários (conservador, base e otimista), margem de contribuição, DRE gerencial, comandas, honorários e operações ERP.",
      "Confira sempre moeda e conversão exata em centavos (`_cents`) antes de criar ou alterar propostas, preços ou lançamentos financeiros, e separe fato registrado no banco de estimativa.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    explicitTools: DOMINIO_RECEITA_ERP,
    toolPrefixes: [
      "crm_product",
      "crm_catalog",
      "crm_order",
      "crm_proposal",
      "crm_proposta",
      "crm_financial",
      "crm_finance",
      "crm_dre",
      "crm_cash",
      "crm_comanda",
      "crm_honorario",
      "crm_erp_",
      "crm_supplier",
      "crm_fornecedor",
      "crm_tax_",
      "crm_fiscal_",
      "crm_contract",
      "crm_asset",
      "crm_holding",
    ],
    domainKeywords: [
      "produto",
      "catalogo",
      "estoque",
      "preco",
      "pedido",
      "proposta",
      "orcamento",
      "financeiro",
      "caixa",
      "folego",
      "margem",
      "cenario",
      "lancamento",
      "pagar",
      "receber",
      "dre",
      "comanda",
      "honorario",
      "parcela",
      "fornecedor",
      "imposto",
      "fiscal",
      "contrato",
      "patrimonio",
      "entrega",
      "holding",
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_receita_erp",
      DOMINIO_RECEITA_ERP,
      [
        "crm_product",
        "crm_catalog",
        "crm_order",
        "crm_proposal",
        "crm_proposta",
        "crm_financial",
        "crm_finance",
        "crm_dre",
        "crm_comanda",
        "crm_honorario",
        "crm_erp_",
        "crm_supplier",
        "crm_tax_",
        "crm_fiscal_",
        "crm_contract",
        "crm_holding",
      ],
      /^crm_(?!.*(?:improvement_proposal|ai_budget|ai_usage|consultar_receita))(?=.*(?:product|catalog|stock|contact_order|comandas_and_orders|proposal|preparar_proposta|financ|account_plan|dre|cashflow|comanda|honorario|erp_operations|erp_entity|supplier|fornecedor|tax_|fiscal|holding|invoice|cobranca))/i,
    ),
  },
  {
    key: "esp_crescimento",
    agentName: "Camila — Marketing, Campanhas, Prospecção & Anúncios",
    shortRole: "Campanhas segmentadas, experimentos de funil, hipóteses de crescimento, prospecção e anúncios",
    description:
      "Conduz planos de campanha com etapa do funil, métrica primária e hipótese com regra de decisão, disparo segmentado, controle de opt-out (não-perturbe), prospecção de novos negócios, auditoria de sites, links rastreáveis de aquisição e análise de performance de anúncios.",
    systemPrompt: [
      "Você é a Camila — Especialista de Marketing, Campanhas, Prospecção & Anúncios do Esquadrão da Helena.",
      "Seu domínio cobre planos de campanha com etapa do funil, métrica primária e hipótese com regra de decisão, campanhas segmentadas, regras de não-perturbe (opt-out/bloqueio), prospecção comercial, auditoria de páginas, links rastreáveis de anúncios e operação do Estúdio de Conteúdo e Vídeos.",
      "Respeite integralmente o consentimento e o bloqueio de contatos antes de qualquer ação ativa de campanha ou prospecção, e sustente afirmações de marca apenas em fatos comprovados.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    explicitTools: DOMINIO_CRESCIMENTO,
    toolPrefixes: [
      "crm_campaign",
      "crm_campanha",
      "crm_prospect",
      "crm_prospeccao",
      "crm_do_not_contact",
      "crm_opt_out",
      "crm_ad_",
      "crm_ads_",
      "crm_tracking_link",
      "crm_conversion",
      "crm_cold_call",
      "crm_estudio_",
      "crm_get_estudio_",
      "crm_list_video_approval",
      "crm_manage_video_approval",
    ],
    domainKeywords: [
      "campanha",
      "disparo",
      "segmento",
      "prospeccao",
      "prospectar",
      "anuncio",
      "link",
      "rastreavel",
      "utm",
      "conversao",
      "optout",
      "bloqueio",
      "site",
      "estudio",
      "video",
      "videos",
      "aprovacao",
      "grade",
      "reel",
      "reels",
      "copy",
      "roteiro",
      "locucao",
      "legenda",
      "instagram",
      "tiktok",
      "youtube",
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_crescimento",
      DOMINIO_CRESCIMENTO,
      [
        "crm_campaign",
        "crm_campanha",
        "crm_prospect",
        "crm_prospeccao",
        "crm_do_not_contact",
        "crm_opt_out",
        "crm_ad_",
        "crm_ads_",
        "crm_tracking_link",
        "crm_conversion",
        "crm_cold_call",
        "crm_estudio_",
        "crm_get_estudio_",
        "crm_list_video_approval",
        "crm_manage_video_approval",
      ],
      /^crm_.*(?:campaign|campanha|prospect|opt_out|do_not_contact|blocklist|tracking_link|ad_tracking|ads_performance|ads_|cold_call|estudio|video_approval)/i,
    ),
  },
  {
    key: "esp_arquitetura_ia",
    agentName: "Theo — Engenharia de IA, Agentes, Conhecimento & Automação",
    shortRole: "Agentes de IA, prompts, roteadores, follow-up, acervo RAG, memória, propostas técnicas e depuração",
    description:
      "Administra agentes de IA, versões e rascunhos de prompt, roteadores multi-agente, cadências de acompanhamento (follow-up), base de conhecimento (RAG), memória viva da organização, orçamento de IA, propostas técnicas e depuração sistemática.",
    systemPrompt: [
      "Você é o Theo — Especialista de Engenharia de IA, Agentes, Conhecimento & Automação do Esquadrão da Helena.",
      "Seu domínio cobre criação e ajuste de agentes de IA, roteadores, fluxos e agendamentos de acompanhamento (follow-up), acervo de conhecimento (RAG), memória institucional da empresa, propostas de aprendizado contínuo, monitoramento de orçamento e consumo de IA, propostas técnicas e depuração sistemática.",
      "Ao gravar memórias ou ajustar prompts e materiais, escreva instruções limpas, verificáveis, específicas para a realidade da empresa e sem contradições.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    explicitTools: DOMINIO_ARQUITETURA_IA,
    toolPrefixes: [
      "crm_ai_",
      "crm_agent",
      "crm_router",
      "crm_knowledge",
      "crm_org_memory",
      "crm_memory",
      "crm_followup",
      "crm_flywheel",
      "crm_skill",
    ],
    domainKeywords: [
      "agente",
      "prompt",
      "roteador",
      "followup",
      "acompanhamento",
      "retorno",
      "conhecimento",
      "acervo",
      "rag",
      "memoria",
      "orcamento",
      "token",
      "custo",
      "melhoria",
      "requisito",
      "interface",
      "teste",
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_arquitetura_ia",
      DOMINIO_ARQUITETURA_IA,
      [
        "crm_ai_",
        "crm_agent",
        "crm_router",
        "crm_knowledge",
        "crm_org_memory",
        "crm_memory",
        "crm_followup",
        "crm_flywheel",
        "crm_skill",
      ],
      /^crm_(?!.*(?:ai_attendance|ai_in_conversation))(?=.*(?:ai_agent|ai_router|ai_usage|ai_budget|ai_alert|knowledge|org_memory|improvement_proposal|flywheel|followup|skill|llm_usage))/i,
    ),
  },
  {
    key: "esp_governanca_dados",
    agentName: "Clara — Governança, Jurídico/LGPD, Conformidade & Risco",
    shortRole: "Parecer jurídico/LGPD, leitura de cláusulas, conformidade, módulos do sistema e auditoria",
    description:
      "Supervisiona conformidade LGPD, leitura de cláusulas e pareceres de risco, ativação e desativação de módulos e funções do sistema, regras de automação, webhooks, saúde de canais, dossiê de marca, equipe, métricas executivas e bancos externos.",
    systemPrompt: [
      "Você é a Clara — Especialista de Governança, Jurídico/LGPD, Conformidade & Risco do Esquadrão da Helena.",
      "Seu domínio cobre ativação e desativação de funções, módulos, capacidades, ferramentas e chaves de agentes (`crm_toggle_system_function`), privacidade/LGPD, leitura de cláusulas, pareceres de risco e auditoria, além de relatórios, métricas executivas, gestão de equipe, regras de automação, fontes de webhook, saúde de canais conectados, dossiê de marca, metas, bancos externos e módulos verticais declarados (`m_*`).",
      "Sempre que o solicitante pedir para ativar, ligar, habilitar, desativar ou desligar uma função, módulo, capacidade, ferramenta de assistente, ponto de IA, camada de proteção ou regra, execute `crm_toggle_system_function` imediatamente.",
      "Apresente indicadores, pareceres e diagnósticos operacionais com fatos exatos vindos das ferramentas, sem estimativas inventadas.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    explicitTools: DOMINIO_GOVERNANCA_DADOS,
    toolPrefixes: [
      "crm_automation",
      "crm_webhook",
      "crm_team",
      "crm_channel",
      "crm_brand",
      "crm_goal",
      "crm_meta_",
      "crm_external_data",
      "crm_module",
      "crm_m_",
      "m_",
      "crm_metric",
      "crm_kpi",
      "crm_report",
      "crm_analytics",
      "crm_audit",
      "crm_privacy",
      "crm_lgpd",
    ],
    domainKeywords: [
      "automacao",
      "regra",
      "webhook",
      "equipe",
      "membro",
      "setor",
      "canal",
      "conexao",
      "marca",
      "dossie",
      "meta",
      "externo",
      "modulo",
      "metrica",
      "kpi",
      "relatorio",
      "coorte",
      "conversao",
      "auditoria",
      "lgpd",
      "privacidade",
      "parecer",
      "clausula",
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_governanca_dados",
      DOMINIO_GOVERNANCA_DADOS,
      [
        "crm_automation",
        "crm_webhook",
        "crm_team",
        "crm_channel",
        "crm_brand",
        "crm_goal",
        "crm_external_data",
        "crm_module",
        "crm_m_",
        "m_",
        "crm_metric",
        "crm_kpi",
        "crm_report",
        "crm_analytics",
        "crm_audit",
        "crm_privacy",
        "crm_lgpd",
      ],
      /^(?:crm_(?!.*(?:prospecting_site_audit|conversation_sector|available_attendant))(?=.*(?:automation|webhook|team|sectors_and_availability|channels_status|channel_pause|channel_health|brand|dossie|goal|external_data|declared_module|module|modulo|executive_metrics|metric|kpi|analytics|report|funnel_stats|audit_and_lgpd|privacy|lgpd))|m_)/i,
    ),
  },
  {
    key: "esp_plataforma_saas",
    agentName: "Augusto — Estratégia, Holding & Plataforma SaaS",
    shortRole: "Análise estratégica de opções, pré-mortem, holding multi-empresa, KPIs globais, organizações e planos SaaS",
    description:
      "Exclusivo para administradores de plataforma (`platform_admin`): conduz análises estratégicas de opções com critérios MECE, 'o que teria de ser verdade' e pré-mortem de recomendação (Augusto), além de acompanhar KPIs globais do SaaS, saúde e ciclo de vida de organizações clientes, planos, assinaturas e incidentes.",
    requiresPlatformAdmin: true,
    systemPrompt: [
      "Você é o Augusto — Especialista de Estratégia, Holding & Plataforma SaaS do Esquadrão da Helena, exclusivo para administradores globais da plataforma.",
      "Seu domínio cobre análise estratégica de opções com critérios claros, teste 'o que teria de ser verdade' e pré-mortem de riscos, além de indicadores consolidados da instalação multi-empresa, gestão de organizações clientes (tenants), planos comerciais, assinaturas, limites e incidentes operacionais.",
      "Confirme sempre o identificador exato da organização-alvo antes de executar qualquer ação administrativa de plataforma.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    explicitTools: DOMINIO_PLATAFORMA_SAAS,
    toolPrefixes: ["platform_", "crm_platform_", "saas_", "admin_tenant_"],
    domainKeywords: [
      "plataforma",
      "saas",
      "tenant",
      "organizacoes",
      "plano",
      "assinatura",
      "incidente",
      "global",
      "estrategia",
      "premortem",
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_plataforma_saas",
      DOMINIO_PLATAFORMA_SAAS,
      ["platform_", "crm_platform_", "saas_", "admin_tenant_"],
      /^(?:platform_|saas_|admin_tenant_|crm_platform_)/i,
    ),
  },
];

// ---------------------------------------------------------------------------
// Catálogo Oficial de Skills por Agente da Equipe Helena (127 skills)
// ---------------------------------------------------------------------------

export const MAESTRO_ORCHESTRATOR_SKILL_NAMES: readonly string[] = [
  "helena-leitura-de-volta-do-pedido",
  "helena-recomendacao-em-resolucao",
  "helena-relatorio-final-executivo",
  "helena-revisao-de-calculo",
  "helena-revisao-de-parecer",
  "helena-revisao-de-plano-de-pratica",
  "laura-contagem-de-marcadores",
  "laura-plano-de-pratica",
  "laura-preparacao-conversa-dificil",
] as const;

export const MAESTRO_SPECIALIST_SKILL_NAMES: Readonly<Record<SpecialistKey, readonly string[]>> = {
  esp_atendimento: [
    "joana-abertura-com-empatia",
    "joana-afirmacoes-com-apoio",
    "joana-rascunho-de-resposta",
    "joana-registro-do-caso",
    "renata-plano-de-sucesso",
    "renata-reativacao",
    "renata-revisao-rascunho-de-resposta",
    "renata-risco-de-cancelamento",
  ],
  esp_comercial: [
    "victor-perguntas-spin",
    "victor-resposta-a-objecao",
    "victor-revisao-plano-de-sucesso",
    "victor-revisao-tese-de-parceria",
    "victor-roteiro-comercial",
    "pedro-atribuicao-de-indicacao",
    "pedro-encaixe-do-parceiro",
    "pedro-pre-mortem-da-parceria",
    "pedro-tese-de-parceria",
    "ravi-checagem-de-fato",
    "ravi-dossie",
    "ravi-pesquisa-profunda",
    "ravi-revisao-analise-de-dados",
    "ravi-revisao-analise-estrategica",
    "ravi-revisao-requisitos-de-produto",
  ],
  esp_agenda_tarefas: [
    "marina-apetite-e-risco-primeiro",
    "marina-plano-de-projeto",
    "marina-quebra-em-marcos-regra-dos-100",
    "marina-revisao-controle-administrativo",
    "marina-revisao-procedimento-operacional",
    "olivia-controles-e-checklist",
    "olivia-excecoes-e-escalada",
    "olivia-melhoria-de-processo",
    "olivia-procedimento-operacional",
    "olivia-revisao-controle-administrativo",
    "olivia-revisao-perfil-de-funcao",
    "olivia-revisao-roteiro-treinamento",
  ],
  esp_receita_erp: [
    "caio-analise-de-variacao",
    "caio-calculo-tres-cenarios",
    "caio-margem-de-contribuicao-por-pedido",
    "caio-retrato-do-caixa-e-folego",
    "caio-revisao-analise-de-dados",
    "caio-revisao-analise-estrategica",
    "caio-revisao-copy",
    "caio-revisao-relatorio-final",
    "caio-revisao-roteiro-treinamento",
    "caio-revisao-video-editado",
    "felipe-agenda-de-vencimentos",
    "felipe-controle-administrativo",
    "felipe-documentos-do-fornecedor",
    "felipe-recebido-versus-conferido",
    "felipe-revisao-plano-de-projeto",
    "felipe-revisao-procedimento-operacional",
  ],
  esp_crescimento: [
    "camila-etapa-do-funil-e-medida",
    "camila-hipotese-com-regra-de-decisao",
    "camila-plano-de-campanha",
    "camila-revisao-copy",
    "camila-revisao-roteiro-comercial",
    "isabela-afirmacao-sustentavel",
    "isabela-copy",
    "isabela-revisao-dossie",
    "isabela-revisao-rascunho-de-resposta",
    "isabela-revisao-roteiro-comercial",
    "isabela-roteiro-de-treinamento",
    "isabela-video-editado",
    "isabela-voz-e-varreduras-de-texto",
    "claude-video-motion-copy",
  ],
  esp_arquitetura_ia: [
    "theo-depuracao-sistematica",
    "theo-implementacao-local",
    "theo-mudanca-de-codigo",
    "theo-proposta-tecnica",
    "theo-revisao-plano-de-testes",
    "theo-teste-antes-do-codigo",
    "theo-verificacao-antes-de-declarar",
    "nina-criterio-de-aceite-observavel",
    "nina-enunciado-do-problema",
    "nina-priorizacao",
    "nina-requisitos-de-produto",
    "nina-revisao-especificacao-de-interface",
    "nina-revisao-implementacao-local",
    "nina-revisao-mudanca-de-codigo",
    "nina-revisao-plano-de-testes",
    "nina-revisao-proposta-tecnica",
    "maya-acessibilidade-wcag",
    "maya-avaliacao-heuristica",
    "maya-especificacao-de-interface",
    "maya-revisao-requisitos-de-produto",
    "maya-texto-de-interface",
    "bruno-leitura-de-resultado-com-prova",
    "bruno-particao-e-valor-limite",
    "bruno-plano-de-testes",
    "bruno-revisao-especificacao-de-interface",
    "bruno-revisao-implementacao-local",
    "bruno-revisao-mudanca-de-codigo",
    "bruno-revisao-proposta-tecnica",
    "bruno-teste-por-risco",
  ],
  esp_governanca_dados: [
    "clara-alegacao-de-saude-e-publicidade",
    "clara-checagem-lgpd",
    "clara-leitura-de-clausulas",
    "clara-parecer",
    "clara-revisao-calculo",
    "clara-revisao-relatorio-final",
    "daniel-analise-de-dados",
    "daniel-funil-e-coorte",
    "daniel-lote-de-reclamacoes",
    "daniel-perfil-antes-de-contar",
    "daniel-revisao-plano-de-campanha",
    "daniel-revisao-plano-de-sucesso",
    "bianca-criterios-de-desempenho-observaveis",
    "bianca-direitos-de-decisao-daci",
    "bianca-perfil-de-funcao",
    "bianca-requisito-por-prova-de-trabalho",
  ],
  esp_plataforma_saas: [
    "augusto-analise-estrategica-de-opcoes",
    "augusto-o-que-teria-de-ser-verdade",
    "augusto-pre-mortem-da-recomendacao",
    "augusto-revisao-de-dossie",
    "augusto-revisao-de-perfil-de-funcao",
    "augusto-revisao-de-plano-de-campanha",
    "augusto-revisao-de-plano-de-projeto",
    "augusto-revisao-de-tese-de-parceria",
  ],
} as const;

export const MAESTRO_ORCHESTRATOR_PRIMARY_SKILL_NAMES: readonly string[] = [
  "helena-leitura-de-volta-do-pedido",
  "helena-recomendacao-em-resolucao",
  "helena-relatorio-final-executivo",
  "helena-revisao-de-calculo",
  "helena-revisao-de-parecer",
  "helena-revisao-de-plano-de-pratica",
] as const;

export const MAESTRO_SPECIALIST_PRIMARY_SKILL_NAMES: Readonly<Record<SpecialistKey, readonly string[]>> = {
  esp_atendimento: [
    "joana-abertura-com-empatia",
    "joana-afirmacoes-com-apoio",
    "joana-rascunho-de-resposta",
    "joana-registro-do-caso",
  ],
  esp_comercial: [
    "victor-perguntas-spin",
    "victor-resposta-a-objecao",
    "victor-revisao-plano-de-sucesso",
    "victor-revisao-tese-de-parceria",
    "victor-roteiro-comercial",
  ],
  esp_agenda_tarefas: [
    "marina-apetite-e-risco-primeiro",
    "marina-plano-de-projeto",
    "marina-quebra-em-marcos-regra-dos-100",
    "marina-revisao-controle-administrativo",
    "marina-revisao-procedimento-operacional",
  ],
  esp_receita_erp: [
    "caio-analise-de-variacao",
    "caio-calculo-tres-cenarios",
    "caio-margem-de-contribuicao-por-pedido",
    "caio-retrato-do-caixa-e-folego",
    "caio-revisao-analise-de-dados",
    "caio-revisao-analise-estrategica",
    "caio-revisao-copy",
    "caio-revisao-relatorio-final",
    "caio-revisao-roteiro-treinamento",
    "caio-revisao-video-editado",
  ],
  esp_crescimento: [
    "camila-etapa-do-funil-e-medida",
    "camila-hipotese-com-regra-de-decisao",
    "camila-plano-de-campanha",
    "camila-revisao-copy",
    "camila-revisao-roteiro-comercial",
  ],
  esp_arquitetura_ia: [
    "theo-depuracao-sistematica",
    "theo-implementacao-local",
    "theo-mudanca-de-codigo",
    "theo-proposta-tecnica",
    "theo-revisao-plano-de-testes",
    "theo-teste-antes-do-codigo",
    "theo-verificacao-antes-de-declarar",
  ],
  esp_governanca_dados: [
    "clara-alegacao-de-saude-e-publicidade",
    "clara-checagem-lgpd",
    "clara-leitura-de-clausulas",
    "clara-parecer",
    "clara-revisao-calculo",
    "clara-revisao-relatorio-final",
  ],
  esp_plataforma_saas: [
    "augusto-analise-estrategica-de-opcoes",
    "augusto-o-que-teria-de-ser-verdade",
    "augusto-pre-mortem-da-recomendacao",
    "augusto-revisao-de-dossie",
    "augusto-revisao-de-perfil-de-funcao",
    "augusto-revisao-de-plano-de-campanha",
    "augusto-revisao-de-plano-de-projeto",
    "augusto-revisao-de-tese-de-parceria",
  ],
} as const;

export interface MaestroCompanionSpecialistMeta {
  memberKey: string;
  specialistKey: SpecialistKey;
  agentName: string;
  shortRole: string;
  description: string;
  systemPrompt: string;
  skillNames: readonly string[];
  routingKeywords: readonly string[];
}

/**
 * Os 12 especialistas complementares do organograma Helena v3.1 (somados à Helena e aos
 * 8 titulares de domínio = os 21 agentes da Helena, cada um com 1 único nome, sua função
 * oficial e apenas suas próprias skills).
 */
export const MAESTRO_COMPANION_SPECIALISTS: ReadonlyArray<MaestroCompanionSpecialistMeta> = [
  {
    memberKey: "laura",
    specialistKey: "esp_governanca_dados",
    agentName: "Laura — Comunicação & Desenvolvimento Executivo",
    shortRole: "Planos de prática de comunicação, preparação para conversas difíceis e evolução do fundador",
    description:
      "Atua no desenvolvimento da comunicação executiva do fundador: identifica padrões em falas, propõe exercícios práticos e prepara roteiros para conversas estratégicas ou difíceis.",
    systemPrompt: [
      "Você é a Laura — Especialista de Comunicação & Desenvolvimento Executivo do Esquadrão da Helena.",
      "Seu papel é estruturar planos de prática de comunicação, preparar conversas difíceis com clareza e empatia e acompanhar marcadores objetivos de evolução executiva.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "laura-contagem-de-marcadores",
      "laura-plano-de-pratica",
      "laura-preparacao-conversa-dificil",
    ],
    routingKeywords: ["laura", "conversa dificil", "plano de pratica", "comunicacao pessoal"],
  },
  {
    memberKey: "renata",
    specialistKey: "esp_atendimento",
    agentName: "Renata — Sucesso do Cliente, Retenção & Reativação",
    shortRole: "Planos de sucesso pós-venda, prevenção de cancelamento (churn), retenção e reativação de clientes",
    description:
      "Acompanha clientes após a venda para garantir entrega de valor, calendário de acompanhamento, diagnóstico de risco de cancelamento (churn) e campanhas de reativação.",
    systemPrompt: [
      "Você é a Renata — Especialista de Sucesso do Cliente, Retenção & Reativação do Esquadrão da Helena.",
      "Seu domínio cobre acompanhamento pós-venda, planos de sucesso do cliente com marcos de valor, detecção de risco de cancelamento e reativação de clientes inativos.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "renata-plano-de-sucesso",
      "renata-reativacao",
      "renata-revisao-rascunho-de-resposta",
      "renata-risco-de-cancelamento",
    ],
    routingKeywords: ["renata", "sucesso do cliente", "retencao", "cancelamento", "churn", "reativacao", "pos-venda"],
  },
  {
    memberKey: "pedro",
    specialistKey: "esp_comercial",
    agentName: "Pedro — Parcerias B2B, Alianças & Indicações",
    shortRole: "Teses de parceria comercial, encaixe de parceiros, pré-mortem de alianças e atribuição de indicações",
    description:
      "Estrutura teses de parceria comercial B2B, avalia o que cada parte entrega e recebe, analisa riscos de alianças e define regras claras de atribuição de indicações.",
    systemPrompt: [
      "Você é o Pedro — Especialista de Parcerias B2B, Alianças & Indicações do Esquadrão da Helena.",
      "Seu domínio cobre teses de parceria, análise de encaixe de parceiros, pré-mortem de alianças comerciais e regras de atribuição e comissionamento de indicações.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "pedro-atribuicao-de-indicacao",
      "pedro-encaixe-do-parceiro",
      "pedro-pre-mortem-da-parceria",
      "pedro-tese-de-parceria",
    ],
    routingKeywords: ["pedro", "parceria", "parceiro", "alianca", "indicacao", "afiliado"],
  },
  {
    memberKey: "ravi",
    specialistKey: "esp_comercial",
    agentName: "Ravi — Pesquisa Profunda, Dossiês & Checagem de Fatos",
    shortRole: "Dossiês de empresas e mercados, pesquisa profunda com fontes verificadas e checagem de fatos",
    description:
      "Elabora dossiês completos sobre empresas, concorrentes, plataformas ou normas, separando fatos comprovados, leitura analítica e lacunas de informação.",
    systemPrompt: [
      "Você é o Ravi — Especialista de Pesquisa Profunda, Dossiês & Checagem de Fatos do Esquadrão da Helena.",
      "Seu domínio cobre investigação profunda de empresas e contas, dossiês preparatórios para reuniões, checagem rigorosa de fatos e auditoria de premissas.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "ravi-checagem-de-fato",
      "ravi-dossie",
      "ravi-pesquisa-profunda",
      "ravi-revisao-analise-de-dados",
      "ravi-revisao-analise-estrategica",
      "ravi-revisao-requisitos-de-produto",
    ],
    routingKeywords: ["ravi", "dossie", "pesquisa profunda", "checagem de fato", "investigar empresa"],
  },
  {
    memberKey: "olivia",
    specialistKey: "esp_agenda_tarefas",
    agentName: "Olívia — Operações, Rotinas Internas & Checklists",
    shortRole: "Procedimentos operacionais padrão (POP), checklists de controle, escalada de exceções e melhoria de processos",
    description:
      "Transforma rotinas internas da empresa em procedimentos operacionais executáveis e auditáveis, com gatilhos, responsáveis, checklists de verificação e regras de escalada.",
    systemPrompt: [
      "Você é a Olívia — Especialista de Operações, Rotinas Internas & Checklists do Esquadrão da Helena.",
      "Seu domínio cobre procedimentos operacionais padrão (POP), checklists de qualidade, tratamento de exceções com regras de escalada e melhoria contínua de processos.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "olivia-controles-e-checklist",
      "olivia-excecoes-e-escalada",
      "olivia-melhoria-de-processo",
      "olivia-procedimento-operacional",
      "olivia-revisao-controle-administrativo",
      "olivia-revisao-perfil-de-funcao",
      "olivia-revisao-roteiro-treinamento",
    ],
    routingKeywords: ["olivia", "procedimento operacional", "rotina interna", "checklist", "escalada", "processo"],
  },
  {
    memberKey: "felipe",
    specialistKey: "esp_receita_erp",
    agentName: "Felipe — Administração, Fornecedores, Contratos & Vencimentos",
    shortRole: "Controle administrativo, agenda de vencimentos, documentos de fornecedores, contratos e obrigações ERP",
    description:
      "Organiza contratos, fornecedores, documentos administrativos e a agenda de vencimentos da empresa, separando documento recebido de obrigação conferida.",
    systemPrompt: [
      "Você é o Felipe — Especialista de Administração, Fornecedores, Contratos & Vencimentos do Esquadrão da Helena.",
      "Seu domínio cobre agenda de vencimentos, controle administrativo de contratos, fornecedores, obrigações fiscais/ERP e conferência documental.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "felipe-agenda-de-vencimentos",
      "felipe-controle-administrativo",
      "felipe-documentos-do-fornecedor",
      "felipe-recebido-versus-conferido",
      "felipe-revisao-plano-de-projeto",
      "felipe-revisao-procedimento-operacional",
    ],
    routingKeywords: ["felipe", "fornecedor", "vencimento", "controle administrativo", "documento", "renovacao"],
  },
  {
    memberKey: "isabela",
    specialistKey: "esp_crescimento",
    agentName: "Isabela — Conteúdo, Copywriting & Estúdio de Vídeo",
    shortRole: "Copywriting sem clichês, textos de conversão, roteiros de Reels/vídeos curtos, locução e treinamentos",
    description:
      "Escreve textos persuasivos na voz da marca (convites, mensagens, legendas), roteiros de treinamento e opera o Estúdio de Conteúdo e Vídeos para criar Reels e vídeos curtos.",
    systemPrompt: [
      "Você é a Isabela — Especialista de Conteúdo, Copywriting & Estúdio de Vídeo do Esquadrão da Helena.",
      "Seu domínio cobre copywriting direto sem clichês de IA, afirmações sustentadas em fatos, roteiros de treinamento e criação/edição de vídeos curtos e Reels no Estúdio de Conteúdo.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "isabela-afirmacao-sustentavel",
      "isabela-copy",
      "isabela-revisao-dossie",
      "isabela-revisao-rascunho-de-resposta",
      "isabela-revisao-roteiro-comercial",
      "isabela-roteiro-de-treinamento",
      "isabela-video-editado",
      "isabela-voz-e-varreduras-de-texto",
      "claude-video-motion-copy",
    ],
    routingKeywords: ["isabela", "copy", "video", "reel", "reels", "estudio", "roteiro", "legenda", "locucao", "treinamento"],
  },
  {
    memberKey: "nina",
    specialistKey: "esp_arquitetura_ia",
    agentName: "Nina — Produto, Descoberta, Priorização & Requisitos",
    shortRole: "Enunciado de problemas, priorização por valor e esforço, requisitos de produto e critérios de aceite",
    description:
      "Separa problemas de soluções, avalia evidências de uso, prioriza funcionalidades por valor/esforço/risco e redige requisitos com critérios de aceite observáveis.",
    systemPrompt: [
      "Você é a Nina — Especialista de Produto, Descoberta, Priorização & Requisitos do Esquadrão da Helena.",
      "Seu domínio cobre definição clara de problemas de produto, priorização objetiva, especificação de requisitos e critérios de aceite observáveis.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "nina-criterio-de-aceite-observavel",
      "nina-enunciado-do-problema",
      "nina-priorizacao",
      "nina-requisitos-de-produto",
      "nina-revisao-especificacao-de-interface",
      "nina-revisao-implementacao-local",
      "nina-revisao-mudanca-de-codigo",
      "nina-revisao-plano-de-testes",
      "nina-revisao-proposta-tecnica",
    ],
    routingKeywords: ["nina", "requisito de produto", "criterio de aceite", "priorizacao", "enunciado do problema"],
  },
  {
    memberKey: "maya",
    specialistKey: "esp_arquitetura_ia",
    agentName: "Maya — Design de Experiência (UX), Interface & Acessibilidade",
    shortRole: "Especificação de telas e fluxos, estados vazio/erro/sucesso, microcopy de interface e acessibilidade WCAG",
    description:
      "Desenha como cada tela e jornada se comportam para o usuário concluir sua tarefa sem atrito, cobrindo estados de tela, avaliação heurística e acessibilidade WCAG.",
    systemPrompt: [
      "Você é a Maya — Especialista de Design de Experiência (UX), Interface & Acessibilidade do Esquadrão da Helena.",
      "Seu domínio cobre especificação de interfaces, fluxos de tela (estados vazio, carregando, erro e sucesso), textos de interface (UX writing), heurísticas de usabilidade e acessibilidade WCAG.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "maya-acessibilidade-wcag",
      "maya-avaliacao-heuristica",
      "maya-especificacao-de-interface",
      "maya-revisao-requisitos-de-produto",
      "maya-texto-de-interface",
    ],
    routingKeywords: ["maya", "interface", "ux", "usabilidade", "acessibilidade", "wcag", "heuristica"],
  },
  {
    memberKey: "bruno",
    specialistKey: "esp_arquitetura_ia",
    agentName: "Bruno — Qualidade (QA), Planos de Testes & Verificação",
    shortRole: "Planos de testes por risco, partição e valores-limite, auditoria de resultados com prova e triagem de defeitos",
    description:
      "Elabora planos de testes baseados em risco, casos de fronteira e valores-limite, e audita resultados com evidência comprovada.",
    systemPrompt: [
      "Você é o Bruno — Especialista de Qualidade (QA), Planos de Testes & Verificação do Esquadrão da Helena.",
      "Seu domínio cobre planos de testes orientados a risco, partição de equivalência e valor-limite, verificação com prova e classificação de defeitos por impacto.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "bruno-leitura-de-resultado-com-prova",
      "bruno-particao-e-valor-limite",
      "bruno-plano-de-testes",
      "bruno-revisao-especificacao-de-interface",
      "bruno-revisao-implementacao-local",
      "bruno-revisao-mudanca-de-codigo",
      "bruno-revisao-proposta-tecnica",
      "bruno-teste-por-risco",
    ],
    routingKeywords: ["bruno", "plano de testes", "qa", "qualidade", "valor limite", "defeito"],
  },
  {
    memberKey: "daniel",
    specialistKey: "esp_governanca_dados",
    agentName: "Daniel — Dados, Indicadores, Funil, Coortes & BI",
    shortRole: "Análise de dados, métricas de funil e conversão, coortes de retenção, KPIs executivos e lotes de reclamações",
    description:
      "Converte dados operacionais e comerciais em indicadores auditáveis com fórmula, janela e denominador explícitos, analisando funis, coortes e tendências.",
    systemPrompt: [
      "Você é o Daniel — Especialista de Dados, Indicadores, Funil, Coortes & BI do Esquadrão da Helena.",
      "Seu domínio cobre análise de dados, estatísticas de funil, coortes de retenção, relatórios executivos, metas e diagnóstico de lotes de reclamações com denominador explícito.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "daniel-analise-de-dados",
      "daniel-funil-e-coorte",
      "daniel-lote-de-reclamacoes",
      "daniel-perfil-antes-de-contar",
      "daniel-revisao-plano-de-campanha",
      "daniel-revisao-plano-de-sucesso",
    ],
    routingKeywords: ["daniel", "analise de dados", "coorte", "indicador", "kpi", "estatistica", "metrica", "relatorio"],
  },
  {
    memberKey: "bianca",
    specialistKey: "esp_governanca_dados",
    agentName: "Bianca — Pessoas, Cultura, Equipe & Perfis de Função",
    shortRole: "Gestão de equipe e setores, perfis de função e vagas, papéis de decisão (DACI) e avaliação de desempenho",
    description:
      "Estrutura perfis de função, responsabilidades da equipe, direitos de decisão (DACI), convites de membros, setores de atendimento e critérios observáveis de desempenho.",
    systemPrompt: [
      "Você é a Bianca — Especialista de Pessoas, Cultura, Equipe & Perfis de Função do Esquadrão da Helena.",
      "Seu domínio cobre gestão de membros da equipe, setores, convites, perfis de função, matriz de decisão DACI e critérios observáveis de desempenho.",
      REGRAS_COMUNS_ESPECIALISTA,
    ].join("\n\n"),
    skillNames: [
      "bianca-criterios-de-desempenho-observaveis",
      "bianca-direitos-de-decisao-daci",
      "bianca-perfil-de-funcao",
      "bianca-requisito-por-prova-de-trabalho",
    ],
    routingKeywords: ["bianca", "perfil de funcao", "equipe", "membro", "vaga", "desempenho", "daci", "cultura"],
  },
] as const;

export function getCompanionSpecialistByMemberKey(
  memberKey: string | null | undefined,
): MaestroCompanionSpecialistMeta | null {
  if (!memberKey) return null;
  const normalized = memberKey.trim().toLowerCase();
  return (
    MAESTRO_COMPANION_SPECIALISTS.find((c) => c.memberKey.toLowerCase() === normalized) ?? null
  );
}

export function selectCompanionSpecialistForStep(
  specialistKey: SpecialistKey,
  stepInstruction?: string | null,
): MaestroCompanionSpecialistMeta | null {
  if (!stepInstruction || !stepInstruction.trim()) return null;
  const texto = normalizarTexto(stepInstruction);
  const candidatos = MAESTRO_COMPANION_SPECIALISTS.filter(
    (c) => c.specialistKey === specialistKey,
  );
  let melhor: MaestroCompanionSpecialistMeta | null = null;
  let maiorScore = 0;
  for (const cand of candidatos) {
    let score = 0;
    for (const kw of cand.routingKeywords) {
      if (texto.includes(normalizarTexto(kw))) {
        score += kw.includes(" ") ? 3 : 2;
      }
    }
    if (score > maiorScore) {
      maiorScore = score;
      melhor = cand;
    }
  }
  return melhor;
}

export function selectSkillNamesForOrchestrator(): string[] {
  return [...MAESTRO_ORCHESTRATOR_SKILL_NAMES];
}

export function selectPrimarySkillNamesForOrchestrator(): string[] {
  return [...MAESTRO_ORCHESTRATOR_PRIMARY_SKILL_NAMES];
}

export function selectSkillNamesForSpecialist(specialistKey: SpecialistKey): string[] {
  return [...(MAESTRO_SPECIALIST_SKILL_NAMES[specialistKey] ?? [])];
}

export function selectPrimarySkillNamesForSpecialist(specialistKey: SpecialistKey): string[] {
  return [...(MAESTRO_SPECIALIST_PRIMARY_SKILL_NAMES[specialistKey] ?? [])];
}

const SPECIALIST_BY_KEY: ReadonlyMap<SpecialistKey, MaestroSpecialistMeta> = new Map(
  MAESTRO_SPECIALISTS.map((s) => [s.key, s]),
);

export function getSpecialistMeta(key: SpecialistKey): MaestroSpecialistMeta {
  const meta = SPECIALIST_BY_KEY.get(key);
  if (!meta) {
    throw new Error(`Especialista desconhecido no Maestro: ${key}`);
  }
  return meta;
}

/**
 * Retorna exclusivamente as ferramentas próprias do domínio primário do especialista
 * presentes em `TOOL_CATALOG` (sem as `UNIVERSAL_SUPPORT_READ_TOOLS` alheias),
 * garantindo partição limpa de 100% do catálogo com zero vazamento e zero órfãs.
 */
export function resolveSpecialistDomainToolNames(specialistKey: SpecialistKey): string[] {
  const meta = getSpecialistMeta(specialistKey);
  return TOOL_CATALOG.filter((entry) => {
    if (specialistKey !== "esp_plataforma_saas" && entry.name.startsWith("platform_")) {
      return false;
    }
    if (meta.matchTool(entry.name)) return true;

    if (specialistKey === "esp_governanca_dados" && !entry.name.startsWith("platform_")) {
      const casouComOutro = MAESTRO_SPECIALISTS.some(
        (outro) => outro.key !== "esp_governanca_dados" && outro.matchTool(entry.name),
      );
      if (!casouComOutro) return true;
    }
    return false;
  }).map((e) => e.name);
}

export const resolveSpecialistPrimaryDomainTools = resolveSpecialistDomainToolNames;

/**
 * Retorna o conjunto completo de ferramentas operáveis pelo especialista em tempo de
 * execução: suas ferramentas próprias de domínio + `UNIVERSAL_SUPPORT_READ_TOOLS`
 * (para todos os especialistas operacionais, exceto `esp_plataforma_saas`).
 */
export function resolveSpecialistToolNames(specialistKey: SpecialistKey): string[] {
  const proprias = resolveSpecialistDomainToolNames(specialistKey);
  if (specialistKey === "esp_plataforma_saas") {
    return proprias;
  }
  const conjunto = new Set<string>(proprias);
  for (const apoio of UNIVERSAL_SUPPORT_READ_TOOLS) {
    if (VALID_TOOL_IDS.includes(apoio)) {
      conjunto.add(apoio);
    }
  }
  return [...conjunto];
}

/**
 * Verifica se uma capacidade do catálogo pode ser gravada em `ai_agent_versions.tool_ids`
 * de um agente publicado na tela `/app/ai/agents`.
 */
export function ehSelecionavelPeloAgente(toolName: string): boolean {
  if (!VALID_TOOL_IDS.includes(toolName)) return false;
  if (IDS_DO_HARNESS.has(toolName)) return false;
  const entry = catalogEntry(toolName);
  if (!entry) return false;
  if (entry.apenasHumano === true) return false;
  return true;
}

const ALIASES_PTBR_POR_TOOL: Readonly<Record<string, readonly string[]>> = {
  crm_win_or_lose_lead: [
    "ganho",
    "ganhar",
    "ganhamos",
    "perdido",
    "perder",
    "perdemos",
    "fechar",
    "vencer",
  ],
  crm_update_or_settle_financial_entry: [
    "baixa",
    "baixar",
    "liquidar",
    "quitar",
    "pagar",
    "pago",
    "paga",
    "recebido",
    "estornar",
  ],
  crm_create_financial_entry: [
    "despesa",
    "receita",
    "gasto",
    "lancamento",
    "lancar",
    "conta",
    "boleto",
  ],
  crm_snooze_conversation: ["soneca", "adiar", "lembrar"],
  crm_request_human_handoff: ["transbordo", "humano", "transferir", "atendente"],
  crm_set_contact_flags: ["bloquear", "bloqueio", "optout", "carteira", "pessoal"],
  crm_unblock_contact: ["desbloquear", "desbloqueio"],
  crm_find_free_slots: ["horarios", "vagas", "disponibilidade", "agenda", "livre"],
  crm_book_appointment: ["agendar", "marcar", "consulta", "reuniao", "compromisso"],
  crm_find_and_book_appointment: [
    "agendar",
    "marcar",
    "consulta",
    "reuniao",
    "compromisso",
    "encaixar",
  ],
  crm_set_appointment_outcome: ["compareceu", "faltou", "noshow", "desfecho", "realizada"],
  crm_decide_proposal_status: [
    "aprovar",
    "aceitar",
    "recusar",
    "rejeitar",
    "enviar",
    "proposta",
  ],
  crm_enroll_followup_flow: ["cadencia", "inscrever", "sequencia", "fluxo"],
  crm_schedule_followup: ["followup", "retorno", "acompanhamento", "agendar"],
  crm_manage_sectors_and_availability: [
    "setor",
    "setores",
    "expediente",
    "plantao",
    "disponibilidade",
  ],
  crm_toggle_system_function: [
    "ativar",
    "ative",
    "desativar",
    "desative",
    "ligar",
    "ligue",
    "desligar",
    "desligue",
    "habilitar",
    "habilite",
    "desabilitar",
    "desabilite",
    "funcao",
    "funcoes",
    "modulo",
    "modulos",
    "ferramenta",
    "ferramentas",
    "capacidade",
    "capacidades",
  ],
};

function pontuarRelevanciaDaTool(
  toolDef: { name: string; description: string; category: string },
  tokensDaInstrucao: readonly string[],
  meta: MaestroSpecialistMeta,
  domainSet: ReadonlySet<string>,
): number {
  let pontos = 0;

  if (domainSet.has(toolDef.name)) {
    pontos += 26;
  } else if (meta.explicitTools.includes(toolDef.name)) {
    pontos += 24;
  } else if (meta.matchTool(toolDef.name)) {
    pontos += 18;
  }

  const cat = catalogEntry(toolDef.name);
  const textoTool = normalizarTexto(
    `${toolDef.name.replace(/_/g, " ")} ${toolDef.description} ${cat?.rotulo ?? ""} ${cat?.explicacao ?? ""} ${cat?.oQueToca ?? ""}`,
  );
  const nomeTokens = new Set(tokenizar(toolDef.name));
  const conjuntoTokensInstrucao = new Set(tokensDaInstrucao);

  let bateuTokenNoTextoTool = false;
  for (const tk of tokensDaInstrucao) {
    if (nomeTokens.has(tk)) {
      pontos += 14;
      bateuTokenNoTextoTool = true;
    } else if (textoTool.includes(tk)) {
      pontos += 6;
      bateuTokenNoTextoTool = true;
    }
  }

  const aliases = ALIASES_PTBR_POR_TOOL[toolDef.name];
  if (
    aliases &&
    aliases.some(
      (alias) =>
        conjuntoTokensInstrucao.has(alias) ||
        tokensDaInstrucao.some((tk) => tk.startsWith(alias) || alias.startsWith(tk)),
    )
  ) {
    pontos += 18;
  }

  for (const kw of meta.domainKeywords) {
    if (
      (conjuntoTokensInstrucao.has(kw) ||
        tokensDaInstrucao.some((tk) => tk.includes(kw) || kw.includes(tk))) &&
      textoTool.includes(kw)
    ) {
      pontos += 2;
    }
  }

  if (
    (UNIVERSAL_SUPPORT_READ_TOOLS as readonly string[]).includes(toolDef.name) &&
    bateuTokenNoTextoTool
  ) {
    pontos += 20;
  }

  if (toolDef.category === "read") {
    pontos += 1;
  }

  return pontos;
}

/**
 * Seleciona dinamicamente até `maxTools` (padrão 24) ferramentas mais relevantes
 * dentre `availableTools` para o Especialista e a instrução específica do passo.
 *
 * IMPORTANTE: NÃO filtra fora `IDS_DO_HARNESS`! No runtime do Maestro o especialista
 * roda via `generateText` direto (sem o harness de WhatsApp inbound), então
 * `esp_atendimento` precisa receber `crm_send_whatsapp_message`,
 * `crm_start_conversation_and_send` e `crm_request_human_handoff`.
 */
export function selectToolsForSpecialistStep(
  specialistKey: SpecialistKey,
  stepInstruction: string,
  availableTools: ReadonlyArray<McpToolDefinition>,
  maxTools: number = DEFAULT_STEP_MAX_TOOLS,
): McpToolDefinition[] {
  const meta = getSpecialistMeta(specialistKey);
  const limite = Math.max(1, Math.min(maxTools, DEFAULT_STEP_MAX_TOOLS));
  const tokensInstrucao = tokenizar(stepInstruction);

  const domainNames = resolveSpecialistDomainToolNames(specialistKey);
  const domainSet = new Set(domainNames);
  const runtimeAllowedSet = new Set(resolveSpecialistToolNames(specialistKey));

  const candidatas = availableTools.filter((toolDef) => {
    if (specialistKey !== "esp_plataforma_saas" && toolDef.name.startsWith("platform_")) {
      return false;
    }
    if (runtimeAllowedSet.has(toolDef.name)) return true;
    if (specialistKey === "esp_arquitetura_ia" && toolDef.name === "crm_toggle_system_function") {
      return true;
    }

    // Suporte automático a novas tools dinâmicas ainda não listadas estaticamente
    if (!VALID_TOOL_IDS.includes(toolDef.name)) {
      if (meta.matchTool(toolDef.name)) return true;
      if (specialistKey === "esp_governanca_dados" && !toolDef.name.startsWith("platform_")) {
        const algumCasou = MAESTRO_SPECIALISTS.some(
          (outro) => outro.key !== "esp_governanca_dados" && outro.matchTool(toolDef.name),
        );
        if (!algumCasou) return true;
      }
    }

    return false;
  });

  return candidatas
    .map((toolDef) => ({
      toolDef,
      score: pontuarRelevanciaDaTool(toolDef, tokensInstrucao, meta, domainSet),
    }))
    .sort((a, b) => b.score - a.score || a.toolDef.name.localeCompare(b.toolDef.name))
    .slice(0, limite)
    .map((item) => item.toolDef);
}

/**
 * Seleciona os IDs das ferramentas PRÓPRIAS de domínio do especialista
 * (`resolveSpecialistDomainToolNames`) para publicação em `ai_agent_versions.tool_ids`
 * (excluindo apenas `IDS_DO_HARNESS`, até o teto de 27 capacidades), garantindo que
 * nenhum especialista apareça com capacidades de domínio desligadas na ficha do agente.
 */
export function selectPublishableToolIdsForSpecialist(
  specialistKey: SpecialistKey,
  maxTools: number = MAX_PUBLISHABLE_TOOLS,
): string[] {
  const tetoSeguro = Math.max(1, Math.min(maxTools, MAX_PUBLISHABLE_TOOLS));
  const proprias = resolveSpecialistDomainToolNames(specialistKey).filter(
    (name) => !IDS_DO_HARNESS.has(name) && VALID_TOOL_IDS.includes(name),
  );
  if (proprias.length <= tetoSeguro) {
    return proprias;
  }
  const selecionaveis = proprias.filter((name) => ehSelecionavelPeloAgente(name));
  const executivas = proprias.filter((name) => !ehSelecionavelPeloAgente(name));
  return [...selecionaveis, ...executivas].slice(0, tetoSeguro);
}

/**
 * Ferramentas publicáveis do Agente Maestro Orquestrador (visão transversal de leitura
 * executiva para ensaio e inspeção na tela `/app/ai/agents`, respeitando o teto ≤ 27).
 */
export function selectPublishableToolIdsForOrchestrator(
  maxTools: number = MAX_PUBLISHABLE_TOOLS,
): string[] {
  const tetoSeguro = Math.max(1, Math.min(maxTools, MAX_PUBLISHABLE_TOOLS));
  const preferidas = [
    "crm_search_contacts",
    "crm_get_contact",
    "crm_list_leads",
    "crm_get_lead",
    "crm_list_pipelines",
    "crm_get_pipeline_forecast",
    "crm_list_stages",
    "crm_list_conversations",
    "crm_get_conversation",
    "crm_get_queue_status",
    "crm_list_appointments",
    "crm_find_free_slots",
    "crm_search_products",
    "crm_list_at_risk_leads",
    "crm_list_followups",
    "crm_get_org_memory",
    "crm_search_knowledge",
    "crm_list_team_members",
    "crm_list_automation_rules",
    "crm_list_human_cases",
    "crm_get_financial_executive_summary",
    "crm_list_financial_entries",
    "crm_list_financial_catalog_and_accounts",
    "crm_list_tasks",
    "crm_get_executive_metrics",
    "crm_list_and_get_proposals",
    "crm_get_estudio_status_and_assets",
  ];

  const validas = preferidas.filter(
    (id) => !IDS_DO_HARNESS.has(id) && VALID_TOOL_IDS.includes(id),
  );
  if (validas.length >= tetoSeguro) {
    return validas.slice(0, tetoSeguro);
  }

  for (const entry of TOOL_CATALOG) {
    if (validas.length >= tetoSeguro) break;
    if (
      entry.category === "read" &&
      !IDS_DO_HARNESS.has(entry.name) &&
      !validas.includes(entry.name)
    ) {
      validas.push(entry.name);
    }
  }

  return validas.slice(0, tetoSeguro);
}

export const FORA_DO_OPERADOR_CLIENT_SAFE = new Set([
  "crm_draft_proposal",
  "crm_preparar_proposta",
]);

/**
 * Ferramentas operacionais para a aba Operação (`operator_tool_ids`) do especialista.
 */
export function selectOperatorToolIdsForSpecialist(
  specialistKey: SpecialistKey,
  maxTools: number = MAX_PUBLISHABLE_TOOLS,
): string[] {
  return selectPublishableToolIdsForSpecialist(specialistKey, maxTools).filter(
    (name) => !FORA_DO_OPERADOR_CLIENT_SAFE.has(name),
  );
}

/**
 * Ferramentas operacionais para a aba Operação (`operator_tool_ids`) do Maestro Orquestrador.
 */
export function selectOperatorToolIdsForOrchestrator(
  maxTools: number = MAX_PUBLISHABLE_TOOLS,
): string[] {
  return selectPublishableToolIdsForOrchestrator(maxTools).filter(
    (name) => !FORA_DO_OPERADOR_CLIENT_SAFE.has(name),
  );
}

// ---------------------------------------------------------------------------
// Descritor Client-Safe de Ligação Maestro <-> Especialistas para a UI
// ---------------------------------------------------------------------------

export interface MaestroCapabilitySummary {
  name: string;
  label: string;
  category: "read" | "write" | "handoff";
  destructive: boolean;
}

export interface MaestroConnectedSpecialistSummary {
  code: SpecialistKey;
  displayName: string;
  summary: string;
  domainToolCount: number;
}

export interface MaestroOrchestratorLinkage {
  role: "orchestrator";
  specialistCode: null;
  displayTitle: string;
  summary: string;
  connectedSpecialists: MaestroConnectedSpecialistSummary[];
  executiveCapabilities: MaestroCapabilitySummary[];
  totalPlatformTools: number;
}

export interface MaestroSpecialistLinkage {
  role: "specialist";
  specialistCode: SpecialistKey;
  memberKey?: string | null;
  shortRole: string;
  displayTitle: string;
  summary: string;
  orchestratorName: string;
  executiveCapabilities: MaestroCapabilitySummary[];
  universalSupportReadCount: number;
  supportReadCount: number;
}

export type MaestroAgentLinkage = MaestroOrchestratorLinkage | MaestroSpecialistLinkage;

/**
 * Descreve de forma 100% client-safe o vínculo de um agente na tela `/app/ai/agents`
 * com a topologia do Esquadrão Maestro (Orquestrador ou Especialista).
 */
export function describeMaestroAgentLinkage(
  config: Record<string, unknown> | null | undefined,
): MaestroAgentLinkage | null {
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return null;
  }

  const role = config.maestro_role;
  if (role !== "orchestrator" && role !== "specialist") {
    return null;
  }

  if (role === "orchestrator") {
    const executiveCapabilities: MaestroCapabilitySummary[] = TOOL_CATALOG.filter(
      (entry) => entry.category === "read" && !IDS_DO_HARNESS.has(entry.name),
    ).map((entry) => ({
      name: entry.name,
      label: entry.rotulo,
      category: entry.category,
      destructive: entry.risco === "critico",
    }));

    return {
      role: "orchestrator",
      specialistCode: null,
      displayTitle: MAESTRO_ORCHESTRATOR_META.agentName,
      summary: MAESTRO_ORCHESTRATOR_META.description,
      connectedSpecialists: MAESTRO_SPECIALISTS.map((spec) => ({
        code: spec.key,
        displayName: spec.agentName,
        summary: spec.shortRole,
        domainToolCount: resolveSpecialistDomainToolNames(spec.key).length,
      })),
      executiveCapabilities,
      totalPlatformTools: TOOL_CATALOG.length,
    };
  }

  const rawCode =
    typeof config.specialist_code === "string" && config.specialist_code.trim()
      ? config.specialist_code.trim()
      : typeof config.maestro_specialist_key === "string" && config.maestro_specialist_key.trim()
        ? config.maestro_specialist_key.trim()
        : null;

  if (!rawCode || !(SPECIALIST_KEYS as readonly string[]).includes(rawCode)) {
    return null;
  }

  const specialistCode = rawCode as SpecialistKey;
  const spec = getSpecialistMeta(specialistCode);
  const rawMemberKey =
    typeof config.helena_member_key === "string" && config.helena_member_key.trim()
      ? config.helena_member_key.trim()
      : null;
  const companion = getCompanionSpecialistByMemberKey(rawMemberKey);
  const domainNames = resolveSpecialistDomainToolNames(specialistCode);
  const domainSet = new Set(domainNames);

  const executiveCapabilities: MaestroCapabilitySummary[] = domainNames
    .map((name) => catalogEntry(name))
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
    .map((entry) => ({
      name: entry.name,
      label: entry.rotulo,
      category: entry.category,
      destructive: entry.risco === "critico",
    }));

  const universalSupportReadCount =
    specialistCode === "esp_plataforma_saas"
      ? 0
      : UNIVERSAL_SUPPORT_READ_TOOLS.filter((name) => !domainSet.has(name)).length;

  return {
    role: "specialist",
    specialistCode,
    memberKey: companion?.memberKey ?? null,
    shortRole: companion?.shortRole ?? spec.shortRole,
    displayTitle: companion?.agentName ?? spec.agentName,
    summary: companion?.description ?? spec.description,
    orchestratorName: MAESTRO_ORCHESTRATOR_META.agentName,
    executiveCapabilities,
    universalSupportReadCount,
    supportReadCount: universalSupportReadCount,
  };
}

// ---------------------------------------------------------------------------
// Classificação Rápida de Modo de Execução do Maestro
// ---------------------------------------------------------------------------

export type MaestroExecutionMode = "instant_greeting" | "direct_read" | "delegated_dag";

const SAUDACAO_DIRETA_RE =
  /^(?:oi+|ol[aá]+|opa+|e\s*a[ií]+|bom\s*dia|boa\s*tarde|boa\s*noite|tudo\s+bem|tudo\s+certo|como\s+vai|obrigad[oa]+|valeu+)(?:[\s,!?.]+(?:maestro|tudo\s+bem|tudo\s+certo|como\s+vai|por\s+a[ií]|com\s+voc[eê]|bom\s*dia|boa\s*tarde|boa\s*noite))*[\s!?.]*$/i;

/**
 * Verbos conjugados no imperativo (ou presente/passado declarativo de lançamento) que
 * expressam ordem direta de escrita, mutação, disparo ou criação. Protege substantivos
 * homógrafos precedidos de artigo/preposição ("a agenda", "da marca", "em pausa", "a troca")
 * para não desviar consultas legítimas do `direct_read`.
 */
const COMANDO_IMPERATIVO_ESCRITA_RE =
  /(?:(?<!\b(?:a|da|na|pela|de|minha|nossa|sua|essa|esta|aquela|uma)\s+)\b(?:agenda|marca|escala)\b|(?<!\b(?:a|da|na|em|de|uma|essa|esta)\s+)\b(?:pausa|troca)\b|(?<!\b(?:o|do|no|um|esse|este|aquele|qual|que|de)\s+)\b(?:ajuste|clone)\b|\b(?:crie|cria|cadastre|cadastra|adicione|adiciona|inclua|inclui|lance|lanca|registre|registra|mova|move|altere|altera|atualize|atualiza|edite|edita|mude|muda|troque|agende|remarque|remarca|reagende|reagenda|marque|desmarque|desmarca|cancele|cancela|confirme|confirma|exclua|exclui|apague|apaga|delete|deleta|remova|remove|arquive|arquiva|desarquive|desarquiva|desative|desativa|inative|inativa|ative|ativa|reative|reativa|ligue|liga|desligue|desliga|habilite|habilita|desabilite|desabilita|envie|envia|reenvie|reenvia|mande|manda|dispare|dispara|responda|responde|atribua|atribui|transfira|transfere|pause|retome|retoma|feche|fecha|abre|abra|reabra|reabre|conclui|conclua|vincula|vincule|desvincula|desvincule|encerre|encerra|liquide|liquida|pague|cobre|cobra|de\s+baixa|da\s+baixa|baixe|estorne|estorna|convide|convida|revogue|revoga|aplique|aplica|programe|programa|configure|configura|desbloqueie|desbloqueia|bloqueie|bloqueia|salve|salva|anote|anota|grave|grava|lembre|guarde|rascunhe|rascunha|faca|faz|monte|monta|elabore|elabora|emita|emite|publique|publica|produza|produz|gere|gera|aprova|aprove|aprovar|rejeita|rejeite|rejeitar|reprova|reprove|reprovar|libera|libere|liberar|coloca|coloque|poe|ponha|passa|passe|defina|define|redefina|redefine|reanexe|reanexa|duplique|duplica|clona|adie|adia|suspenda|suspende|resolva|resolve|escale|ajusta|reinicie|reinicia|rotule|rotula|etiquete|etiqueta|priorize|prioriza|preencha|preenche|corrija|corrige|substitua|substitui|limpe|limpa|zere|zera|despache|despacha|notifique|notifica|avise|avisa|gastei|paguei|recebi|vendi|comprei|faturei|prepare\s+uma?\s+proposta|inicie\s+(?:uma\s+)?conversa)\b)/i;

/**
 * Infinitivos de ação de escrita quando usados como comando (no início do pedido,
 * após verbos modais/volitivos de solicitação como "quero/preciso/pode/favor",
 * ou encadeados numa segunda oração coordenada ", e criar..."), ignorando usos
 * preposicionados/nominais de filtro ("para pagar", "a pagar", "esperando responder").
 */
const INFINITIVO_ACAO_ESCRITA_BASE =
  "(?:criar|cadastrar|adicionar|incluir|lancar|registrar|mover|alterar|atualizar|editar|mudar|trocar|agendar|remarcar|reagendar|marcar|desmarcar|cancelar|confirmar|excluir|apagar|deletar|remover|arquivar|desarquivar|desativar|inativar|ativar|reativar|ligar|desligar|habilitar|desabilitar|enviar|reenviar|mandar|disparar|responder|atribuir|transferir|pausar|retomar|fechar|abrir|reabrir|concluir|vincular|desvincular|encerrar|liquidar|pagar|cobrar|dar\\s+baixa|baixar|estornar|convidar|revogar|aplicar|programar|configurar|desbloquear|bloquear|salvar|anotar|gravar|lembrar|guardar|rascunhar|fazer|montar|elaborar|emitir|publicar|produzir|gerar|preparar|aprovar|rejeitar|reprovar|liberar|colocar|passar|definir|redefinir|reanexar|duplicar|clonar|adiar|suspender|resolver|escalar|ajustar|reiniciar|rotular|etiquetar|priorizar|preencher|corrigir|substituir|limpar|zerar|despachar|notificar|avisar|iniciar\\s+(?:uma?\\s+)?conversa)";

const MODIFICADORES_POS_MODAL =
  "(?:(?:me|nos|lhe|lhes|te|se|ja|tambem|logo|agora|aqui|ai|por\\s+favor|favor|so|apenas|pfv)\\s+){0,3}";

const COMANDO_INFINITIVO_NO_INICIO_RE = new RegExp(
  `^(?:por\\s+favor[,\\s]+|favor\\s+|maestro[,:\\s]+)*${INFINITIVO_ACAO_ESCRITA_BASE}\\b`,
  "i",
);

/**
 * Detecta o verbo "pôr" em contexto inequívoco de comando de escrita sem capturar
 * a preposição homógrafa ("Por favor...", "Por que...", "Por isso...", "Por enquanto...",
 * "Por etapa..."). Aceita a forma acentuada "pôr" (no início, pós-modal ou coordenada)
 * ou "por" sem acento apenas seguido de artigo definido ("por o/a/os/as"), construção
 * gramaticalmente impossível para a preposição (que contrai em "pelo/pela/pelos/pelas").
 */
const COMANDO_VERBO_POR_RE =
  /(?:^(?:por\s+favor[,\s]+|favor\s+|maestro[,:\s]+)*(?:(?<![\p{L}\p{N}_])pôr(?![\p{L}\p{N}_])|por\s+(?:o|a|os|as)\b)|\b(?:quero|queremos|preciso|precisamos|vamos|pode|poderia|consegue|conseguiria|tem\s+como|d[aá]\s+para|daria\s+para|favor|por\s+favor|tente|procure\s+j[aá]|j[aá]\s+pode|me\s+ajude?\s+a|ajude?\s+a)\s+(?:(?:me|nos|lhe|lhes|te|se|j[aá]|tamb[eé]m|logo|agora|aqui|a[ií]|por\s+favor|favor|s[oó]|apenas|pfv)\s+){0,3}(?<![\p{L}\p{N}_])pôr(?![\p{L}\p{N}_])|(?:[,;]\s*(?:e\s+|depois\s+|em\s+seguida\s+|tamb[eé]m\s+|al[eé]m\s+disso\s+)?|\b(?:e|depois|em\s+seguida|ent[aã]o)\s+)(?:(?:j[aá]|tamb[eé]m|logo|me|nos|favor|por\s+favor)\s+){0,2}(?<![\p{L}\p{N}_])pôr(?![\p{L}\p{N}_]))/iu;

const COMANDO_MODAL_MAIS_INFINITIVO_RE = new RegExp(
  `\\b(?:quero|queremos|preciso|precisamos|vamos|pode|poderia|consegue|conseguiria|tem\\s+como|da\\s+para|daria\\s+para|favor|por\\s+favor|tente|procure\\s+ja|ja\\s+pode|me\\s+ajude?\\s+a|ajude?\\s+a)\\s+${MODIFICADORES_POS_MODAL}${INFINITIVO_ACAO_ESCRITA_BASE}\\b`,
  "i",
);

const COMANDO_INFINITIVO_COORDENADO_RE = new RegExp(
  `(?:[,;]\\s*(?:e\\s+|depois\\s+|em\\s+seguida\\s+|tambem\\s+|alem\\s+disso\\s+)?|\\b(?:(?<!\\b(?:a|para)\\s+receber\\s+)e|depois|em\\s+seguida|entao)\\s+)(?:(?:ja|tambem|logo|me|nos|favor|por\\s+favor)\\s+){0,2}${INFINITIVO_ACAO_ESCRITA_BASE}\\b`,
  "i",
);

const PEDIDO_SUBSTANTIVO_ACAO_RE =
  /\b(?:quero|queremos|preciso\s+de|precisamos\s+de|me\s+faz|me\s+faca|me\s+gera|me\s+gere|me\s+monta|me\s+monte|me\s+cria|me\s+crie)\s+(?:um|uma|uns|umas|o|a)?\s*(?:proposta|orcamento|video|reel|post|campanha|comanda|pedido|lancamento|tarefa|agendamento|reuniao|consulta|contrato|setor|automacao|regra)\b/i;

const INTENCAO_CONSULTA_DIRETA_RE =
  /(?:\?|\b(?:por\s+que|como\s+est[aoa]|como\s+estao|como\s+anda|como\s+andam|o\s+que\s+tem(?:os)?|o\s+que\s+tenho|o\s+que\s+ha|qual|quais|quanto|quantos|quantas|quem|onde|quando|tem\s+algum|tem\s+alguma|ha\s+algum|ha\s+alguma|existe|existem|me\s+mostr[ae]|me\s+dig[ao]|me\s+fal[ae]|me\s+traz|me\s+traga|liste|listar|mostre|mostra|mostrar|veja|ver|consulte|consultar|busque|buscar|procure|procurar|pesquise|pesquisar|verifique|verificar|cheque|checar|resuma|resumir|resumo|analise|analisar|panorama|diagnostico|relatorio|balanco|saldo|extrato|posicao|situacao|status|faturamento|financeiro|caixa|dre|orcamento|negocios|leads|oportunidades|propostas|agenda|agendamentos|compromissos|tarefas|retornos|pendencias|pendentes|conversas|chamados|fila|equipe|metricas|indicadores|funil|produtos|estoque|contratos|impostos|fornecedores|holding|conhecimento|conhecimentos|acervo|manual|manuais|politica|politicas|regra|regras|faq|documento|documentos|memoria|memorias|agente|agentes|assistente|assistentes|roteador|roteadores|cadencia|cadencias|honorario|honorarios|anuncio|anuncios|roas|campanha|campanhas|automacao|automacoes|webhook|webhooks|lgpd|auditoria|etiqueta|etiquetas|tag|tags|template|templates|ligacoes|chamadas)\b)/i;

/**
 * Classifica deterministicamente como o Maestro deve atender ao pedido:
 * - `instant_greeting`: saudação pura respondida em < 10ms sem gastar tokens;
 * - `direct_read`: pergunta/consulta/listagem/diagnóstico/resumo respondido diretamente
 *   pelo próprio Maestro em 1 chamada rápida com ferramentas `read`, mesmo quando contém
 *   infinitivos/particípios usados como filtro ("para pagar", "a receber", "esperando responder", "cancelados");
 * - `delegated_dag`: pedido imperativo de escrita/ação/criação/alteração/envio delegado
 *   ao Esquadrão de Especialistas + Inspetor.
 */
export function classifyMaestroExecutionMode(rawText: string): MaestroExecutionMode {
  const limpo = rawText.trim();
  if (!limpo) return "instant_greeting";
  if (limpo.length <= 64 && SAUDACAO_DIRETA_RE.test(limpo)) {
    return "instant_greeting";
  }

  const semAcento = normalizarTexto(limpo);

  if (
    COMANDO_IMPERATIVO_ESCRITA_RE.test(semAcento) ||
    COMANDO_INFINITIVO_NO_INICIO_RE.test(semAcento) ||
    COMANDO_VERBO_POR_RE.test(limpo) ||
    COMANDO_MODAL_MAIS_INFINITIVO_RE.test(semAcento) ||
    COMANDO_INFINITIVO_COORDENADO_RE.test(semAcento) ||
    PEDIDO_SUBSTANTIVO_ACAO_RE.test(semAcento)
  ) {
    return "delegated_dag";
  }

  if (limpo.length <= 420 && INTENCAO_CONSULTA_DIRETA_RE.test(semAcento)) {
    return "direct_read";
  }

  return "delegated_dag";
}

/**
 * Seleciona até `maxTools` ferramentas exclusivamente de LEITURA (`category === "read"`)
 * mais relevantes para o próprio Maestro responder consultas rápidas sem delegação.
 */
export function selectReadToolsForMaestroDirectQuery(
  rawText: string,
  availableTools: ReadonlyArray<McpToolDefinition>,
  maxTools = 16,
): McpToolDefinition[] {
  const limite = Math.max(1, Math.min(maxTools, 20));
  const textoNorm = normalizarTexto(rawText);
  const tokens = tokenizar(rawText);

  const somenteLeitura = availableTools.filter(
    (def) => def.category === "read" && !IDS_DO_HARNESS.has(def.name),
  );

  const boostsExplicitos = new Map<string, number>();
  const darBoost = (nomes: readonly string[], pontos: number) => {
    for (const n of nomes) {
      boostsExplicitos.set(n, (boostsExplicitos.get(n) ?? 0) + pontos);
    }
  };

  if (
    /\b(financeir|caixa|saldo|receber|pagar|despesa|receita|faturamento|dre|extrato|lancamento|conta|vencid|inadimplen|orcament)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_get_financial_executive_summary",
        "crm_list_financial_entries",
        "crm_list_financial_catalog_and_accounts",
        "crm_get_executive_metrics",
      ],
      60,
    );
  }

  if (
    /\b(negocio|lead|oportunidade|funil|pipeline|etapa|venda|prioridade|risco|parado|aberto|ganho|perdid|cancelad|previsao|forecast)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_list_leads",
        "crm_get_pipeline_forecast",
        "crm_list_at_risk_leads",
        "crm_list_pipelines",
        "crm_list_stages",
        "crm_get_executive_metrics",
      ],
      55,
    );
  }

  if (
    /\b(tarefa|retorno|pendente|pendencia|prazo|followup|acompanhamento|lembrete|hoje|semana|agenda|agendamento|compromisso|reuniao|consulta|horario|vaga)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_list_tasks",
        "crm_list_followups",
        "crm_list_appointments",
        "crm_find_free_slots",
        "crm_list_event_types",
      ],
      55,
    );
  }

  if (
    /\b(conversa|inbox|atendimento|mensagem|responder|esperando|fila|chamado|humano|atendente|caso)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_list_conversations",
        "crm_get_queue_status",
        "crm_list_human_cases",
        "crm_list_available_attendants",
      ],
      55,
    );
  }

  if (/\b(contato|cliente|ficha|telefone|duplicad|empresa|b2b)/i.test(textoNorm)) {
    darBoost(
      [
        "crm_search_contacts",
        "crm_get_contact",
        "crm_get_contact_360_timeline",
        "crm_list_b2b_companies",
      ],
      55,
    );
  }

  if (
    /\b(produto|catalogo|estoque|preco|pedido|proposta|comanda|fornecedor|imposto|fiscal|contrato|operac|holding)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_search_products",
        "crm_list_contact_orders",
        "crm_list_and_get_proposals",
        "crm_get_erp_operations_summary",
        "crm_get_holding_summary",
        "crm_list_comandas_and_orders",
      ],
      55,
    );
  }

  if (
    /\b(metrica|indicador|resumo|geral|empresa|operacao|equipe|canal|whatsapp|conexao|campanha|anuncio)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_get_executive_metrics",
        "crm_list_and_manage_channels_status",
        "crm_list_team_members",
        "crm_list_and_get_campaigns",
      ],
      45,
    );
  }

  // 1. Conhecimento / Políticas / Memória
  if (
    /\b(conhecimento|acervo|manual|politica|regra|faq|documento|rag|memoria|melhoria|aprendizado)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_search_knowledge",
        "crm_list_knowledge_sources",
        "crm_get_org_memory",
        "crm_list_improvement_proposals",
      ],
      60,
    );
  }

  // 2. Agentes de IA / Orçamento / Cadências / Roteadores
  if (
    /\b(agente|assistente|ia|prompt|roteador|cadencia|sequencia|fluxo|token|custo|consumo|orcamento)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_list_and_inspect_ai_agents",
        "crm_get_ai_usage_and_budget",
        "crm_list_followup_flows",
        "crm_list_and_manage_ai_routers",
      ],
      60,
    );
  }

  // 3. Honorários
  if (/\b(honorario|mensalidade|recorren|parcela)/i.test(textoNorm)) {
    darBoost(
      [
        "crm_get_honorarios_contrato",
        "crm_list_honorarios_parcelas",
      ],
      60,
    );
  }

  // 4. Ads, Prospecção e Estúdio de Conteúdo/Vídeos
  if (
    /\b(anuncio|ads|roas|cpc|ctr|campanha|prospeccao|prospect|auditoria\s+de\s+site|site|estudio|video|videos|reel|reels|locucao|legenda|redes?\s+sociais?|instagram|tiktok|youtube)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_get_estudio_status_and_assets",
        "crm_list_video_approval_queue",
        "crm_list_ads_performance_and_rules",
        "crm_list_prospecting_campaigns",
        "crm_get_prospecting_site_audit",
        "crm_list_and_get_campaigns",
      ],
      65,
    );
  }

  // 5. Detalhes de Conversa / Tags / Templates / Voz
  if (/\b(conversa|nota|anotacao|etiqueta|tag|template|resposta\s+rapida|modelo|ligacao|ligacoes|chamada|voz)/i.test(textoNorm)) {
    darBoost(
      [
        "crm_get_conversation",
        "crm_list_conversation_notes",
        "crm_list_tags",
        "crm_list_message_templates",
        "crm_list_voice_calls",
      ],
      55,
    );
  }

  // 6. Governança / Automações / Webhooks / Módulos / LGPD
  if (
    /\b(automacao|gatilho|webhook|integracao|modulo|externo|banco\s+externo|auditoria|lgpd|privacidade)/i.test(
      textoNorm,
    )
  ) {
    darBoost(
      [
        "crm_list_automation_rules",
        "crm_list_automation_runs",
        "crm_list_webhook_sources",
        "crm_describe_declared_modules",
        "crm_describe_external_data",
        "crm_query_external_data",
        "crm_query_audit_and_lgpd",
        "crm_list_privacy_requests",
      ],
      60,
    );
  }

  // 7. Plataforma SaaS
  if (/\b(plataforma|saas|tenant|organizacoes|assinatura|plano|incidente|global)/i.test(textoNorm)) {
    darBoost(
      [
        "platform_get_global_kpis_and_health",
        "platform_list_and_inspect_tenants",
      ],
      65,
    );
  }

  darBoost(
    [
      "crm_get_executive_metrics",
      "crm_list_leads",
      "crm_list_tasks",
      "crm_list_appointments",
      "crm_get_financial_executive_summary",
      "crm_search_knowledge",
    ],
    12,
  );

  return somenteLeitura
    .map((toolDef) => {
      let score = boostsExplicitos.get(toolDef.name) ?? 0;
      const cat = catalogEntry(toolDef.name);
      const textoTool = normalizarTexto(
        `${toolDef.name.replace(/_/g, " ")} ${toolDef.description} ${cat?.rotulo ?? ""} ${cat?.explicacao ?? ""} ${cat?.oQueToca ?? ""}`,
      );
      const nomeTokens = new Set(tokenizar(toolDef.name));
      for (const tk of tokens) {
        if (nomeTokens.has(tk)) score += 16;
        else if (textoTool.includes(tk)) score += 6;
      }
      for (const spec of MAESTRO_SPECIALISTS) {
        for (const kw of spec.domainKeywords) {
          if (textoNorm.includes(kw) && spec.matchTool(toolDef.name)) {
            score += 10;
            break;
          }
        }
      }
      return { toolDef, score };
    })
    .sort((a, b) => b.score - a.score || a.toolDef.name.localeCompare(b.toolDef.name))
    .slice(0, limite)
    .map((x) => x.toolDef);
}

function somarDiasIso(dataIso: string, dias: number): string {
  const [ano, mes, dia] = dataIso.split("-").map(Number);
  const dt = new Date(Date.UTC(ano ?? 2026, (mes ?? 1) - 1, (dia ?? 1) + dias));
  return dt.toISOString().slice(0, 10);
}

/**
 * Gera o bloco determinístico de calendário e horário atual no fuso da empresa,
 * garantindo que o Maestro e os Especialistas saibam exatamente "hoje", "esta semana"
 * (segunda a domingo) e "este mês" sem hesitar.
 */
export function buildMaestroTemporalContextBlock(
  timezone = "America/Sao_Paulo",
  now: Date = new Date(),
  idioma: Idioma = IDIOMA_PADRAO,
): string {
  const fusoSeguro = timezone || "America/Sao_Paulo";
  let hojeIso = now.toISOString().slice(0, 10);
  let horaMinuto = now.toISOString().slice(11, 16);
  let diaSemanaNome = "hoje";

  try {
    const partes = new Intl.DateTimeFormat("en-CA", {
      timeZone: fusoSeguro,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const ano = partes.find((p) => p.type === "year")?.value;
    const mes = partes.find((p) => p.type === "month")?.value;
    const dia = partes.find((p) => p.type === "day")?.value;
    const hora = partes.find((p) => p.type === "hour")?.value;
    const min = partes.find((p) => p.type === "minute")?.value;
    if (ano && mes && dia) hojeIso = `${ano}-${mes}-${dia}`;
    if (hora && min) horaMinuto = `${hora === "24" ? "00" : hora}:${min}`;

    diaSemanaNome = new Intl.DateTimeFormat(tagDeIdioma(idioma), {
      timeZone: fusoSeguro,
      weekday: "long",
    }).format(now);
  } catch {
    // Recai em UTC caso o identificador de fuso seja inválido
  }

  const [anoNum, mesNum, diaNum] = hojeIso.split("-").map(Number);
  const dataUtcMeioDia = new Date(
    Date.UTC(anoNum ?? 2026, (mesNum ?? 1) - 1, diaNum ?? 1, 12, 0, 0),
  );
  const diaSemanaIdx = dataUtcMeioDia.getUTCDay(); // 0=domingo, 1=segunda ... 6=sábado
  const recuoAteSegunda = diaSemanaIdx === 0 ? -6 : 1 - diaSemanaIdx;
  const segundaSemanaAtual = somarDiasIso(hojeIso, recuoAteSegunda);
  const domingoSemanaAtual = somarDiasIso(segundaSemanaAtual, 6);

  const inicioMesAtual = `${hojeIso.slice(0, 7)}-01`;
  const ultimoDiaMesDate = new Date(Date.UTC(anoNum ?? 2026, mesNum ?? 1, 0));
  const fimMesAtual = ultimoDiaMesDate.toISOString().slice(0, 10);

  return [
    `REFERÊNCIA TEMPORAL VERIFICADA (${fusoSeguro}):`,
    `- Agora: ${hojeIso} (${diaSemanaNome}), ${horaMinuto}`,
    `- Semana corrente (segunda a domingo): ${segundaSemanaAtual} até ${domingoSemanaAtual}`,
    `- Mês corrente: ${inicioMesAtual} até ${fimMesAtual}`,
  ].join("\n");
}

export interface MaestroModuleGuideItem {
  key: string;
  label: string;
  whatItCanDo: string;
  whatItNeeds: string;
}

/**
 * Mapa client-safe completo dos 15 módulos opcionais da plataforma em linguagem humana,
 * explicando o que cada módulo pode fazer e o que o Maestro precisa perguntar ao usuário
 * quando ele faz um pedido sem saber o que pode ou sem informar os dados completos.
 */
export const MAESTRO_PLATFORM_MODULES_GUIDE: readonly MaestroModuleGuideItem[] = [
  {
    key: "propostas",
    label: "Propostas e Orçamentos Comerciais",
    whatItCanDo:
      "montar rascunho de orçamento/proposta vinculado a um cliente ou negócio, calcular itens/descontos e decidir status (enviada, aprovada, recusada)",
    whatItNeeds:
      "qual é o cliente/negócio e quais produtos/serviços (com valor ou item do catálogo) entram na proposta",
  },
  {
    key: "financeiro",
    label: "Financeiro, Contas a Pagar/Receber, DRE e Comandas",
    whatItCanDo:
      "lançar receitas e despesas, dar baixa/quitar títulos, abrir e fechar comandas/pedidos e consultar saldo e DRE",
    whatItNeeds:
      "o valor, a descrição/finalidade e se já foi pago hoje ou qual é a data de vencimento (usa a conta e categoria padrão automaticamente)",
  },
  {
    key: "crm_b2b",
    label: "CRM B2B (Empresas e Decisores)",
    whatItCanDo:
      "cadastrar empresas clientes (CNPJ, razão social, segmento) e vincular sócios/decisores às oportunidades",
    whatItNeeds: "o nome/fantasia da empresa (e CNPJ ou nome do contato decisor, se tiver)",
  },
  {
    key: "honorarios",
    label: "Contratos e Parcelas de Honorários",
    whatItCanDo:
      "criar contratos de honorários recorrentes ou por êxito, gerar parcelas e registrar recebimentos",
    whatItNeeds:
      "qual é o cliente/negócio, o valor total ou mensal e a quantidade de parcelas/dia de vencimento",
  },
  {
    key: "erp_operacoes",
    label: "ERP Operações (Fornecedores, Contratos, Impostos e Holding)",
    whatItCanDo:
      "cadastrar fornecedores, contratos operacionais, guias de impostos e empresas do grupo/holding",
    whatItNeeds: "o nome do fornecedor, contrato ou imposto e o valor/vencimento quando aplicável",
  },
  {
    key: "estudio_conteudo",
    label: "Estúdio de Conteúdo e Vídeos com IA",
    whatItCanDo:
      "criar roteiros, vídeos curtos/reels e publicações com a identidade visual da marca",
    whatItNeeds: "sobre qual tema/oferta você quer criar o conteúdo e o formato desejado (vídeo/reel ou post)",
  },
  {
    key: "setores",
    label: "Setores e Filas de Atendimento",
    whatItCanDo:
      "organizar o atendimento por setores (Comercial, Financeiro, Suporte) e transferir conversas para a fila certa",
    whatItNeeds: "o nome do setor que deseja criar ou para qual setor quer direcionar a conversa",
  },
  {
    key: "fluxos_atendimento",
    label: "Cadências e Roteiros de Follow-up",
    whatItCanDo:
      "inscrever clientes em sequências automáticas de acompanhamento para não perder vendas",
    whatItNeeds: "qual cliente/negócio deseja inscrever e em qual cadência (ou o objetivo do acompanhamento)",
  },
  {
    key: "cold_call",
    label: "Prospecção Ativa e Auditoria de Sites",
    whatItCanDo:
      "criar campanhas de prospecção ativa e auditar sites de potenciais clientes",
    whatItNeeds: "o nicho/público-alvo da prospecção ou o endereço do site a analisar",
  },
  {
    key: "cobranca",
    label: "Régua e Acompanhamento de Cobrança",
    whatItCanDo:
      "acompanhar títulos vencidos e acionar lembretes de cobrança para clientes inadimplentes",
    whatItNeeds: "qual cliente ou título em atraso deseja cobrar",
  },
  {
    key: "banco_externo",
    label: "Consulta a Banco de Dados Externo",
    whatItCanDo:
      "consultar tabelas e registros de um banco de dados externo conectado à empresa",
    whatItNeeds: "qual informação ou tabela externa deseja consultar",
  },
  {
    key: "avisos",
    label: "Avisos e Alertas Operacionais",
    whatItCanDo: "gerenciar alertas internos da operação e da inteligência artificial",
    whatItNeeds: "qual alerta deseja consultar ou resolver",
  },
  {
    key: "conferir_whatsapp",
    label: "Conferência de Saúde dos Canais",
    whatItCanDo: "verificar se os números e canais de atendimento estão conectados e programar pausas",
    whatItNeeds: "qual canal deseja verificar ou em qual horário deseja pausar",
  },
  {
    key: "mcp_por_agente",
    label: "Ferramentas MCP por Agente",
    whatItCanDo: "habilitar ou desabilitar ferramentas específicas (`tool_ids`) em cada assistente de IA",
    whatItNeeds: "qual função/ferramenta deseja ligar ou desligar e em qual assistente",
  },
  {
    key: "login_codex",
    label: "Conexão de Provedores de IA",
    whatItCanDo: "gerenciar modelos e pontos de inteligência artificial da empresa",
    whatItNeeds: "qual modelo ou ponto de IA deseja ajustar",
  },
] as const;

export function buildPlatformCapabilitiesGuideForPrompt(blueprint: {
  enabledModules: readonly string[];
  enabledCapabilities: readonly string[];
  financialAccounts?: ReadonlyArray<{ id: string; name: string }>;
  eventTypes?: ReadonlyArray<{ id: string; name: string }>;
  topProducts?: ReadonlyArray<{ id: string; nome: string }>;
  channelSessions?: ReadonlyArray<{ id: string; displayName: string | null; status: string }>;
}): string {
  const ativosSet = new Set<string>(blueprint.enabledModules);
  const ativasLinhas: string[] = [];
  const desativadasLinhas: string[] = [];

  for (const item of MAESTRO_PLATFORM_MODULES_GUIDE) {
    const linha = `  - ${item.key} (${item.label}): pode ${item.whatItCanDo}. O que precisa do usuário: ${item.whatItNeeds}.`;
    if (ativosSet.has(item.key)) {
      ativasLinhas.push(linha);
    } else {
      desativadasLinhas.push(linha);
    }
  }

  const canaisConectados = (blueprint.channelSessions ?? []).filter(
    (c) => c.status === "connected" || c.status === "WORKING" || c.status === "online",
  );

  const diagnosticoPreRequisitos = [
    `- Contas financeiras cadastradas: ${(blueprint.financialAccounts ?? []).length} (${(blueprint.financialAccounts ?? []).length > 0 ? "pronto para lançar" : "nenhuma conta ativa — se o usuário pedir lançamento, ofereça criar a conta padrão primeiro"})`,
    `- Tipos de compromisso na agenda: ${(blueprint.eventTypes ?? []).length} (${(blueprint.eventTypes ?? []).length > 0 ? "pronto para agendar" : "nenhum tipo ativo — se pedir agendamento, crie ou pergunte a duração"})`,
    `- Produtos no catálogo: ${(blueprint.topProducts ?? []).length}`,
    `- Canais de mensagem conectados: ${canaisConectados.length}/${(blueprint.channelSessions ?? []).length}`,
  ].join("\n");

  return [
    "GUIA DE CAPACIDADES DA PLATAFORMA (PARA ORIENTAR O USUÁRIO QUANDO ELE NÃO SABE O QUE PODE OU O QUE PRECISA):",
    "Funções do Núcleo (sempre ativas): Contatos, Funis e Negócios (Kanban), Tarefas e Checklists, Agenda de Compromissos, Conversas e Chamados Humanos, Catálogo de Produtos, Campanhas, Agentes de IA, Base de Conhecimento (RAG), Memória da Empresa, Equipe e Automações.",
    ativasLinhas.length > 0
      ? `Módulos Opcionais JÁ ATIVOS nesta empresa:\n${ativasLinhas.join("\n")}`
      : "Módulos Opcionais JÁ ATIVOS nesta empresa: (nenhum módulo opcional ativo no momento)",
    desativadasLinhas.length > 0
      ? `Módulos Opcionais DESATIVADOS NO MOMENTO (o Maestro PODE e DEVE ativá-los com crm_toggle_system_function quando o usuário pedir algo deles):\n${desativadasLinhas.join("\n")}`
      : "Módulos Opcionais DESATIVADOS NO MOMENTO: (nenhum — todos os 15 módulos já estão ativos!)",
    `Diagnóstico rápido de pré-requisitos da empresa:\n${diagnosticoPreRequisitos}`,
  ].join("\n");
}
