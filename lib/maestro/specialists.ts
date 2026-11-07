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

const MAX_PUBLISHABLE_TOOLS = Math.min(22, TETO_TOOLS_POR_AGENTE - 5);
const DEFAULT_STEP_MAX_TOOLS = 24;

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
  agentName: "Maestro — Orquestrador Geral",
  shortRole: "Planejamento em Grafo (DAG) e Coordenação do Esquadrão",
  description:
    "Decompõe comandos em texto ou voz do gestor em ondas paralelas e sequenciais distribuídas entre os especialistas da operação, com Memória Contínua em 4 Camadas, trava de confirmação para ações críticas e revisão de recibos.",
  systemPrompt: [
    "Você é o Maestro — Orquestrador Geral responsável por toda a operação da plataforma.",
    "Você possui Memória Contínua em 4 Camadas (conversa multi-turno com entidades em foco, preferências pessoais do operador, memória institucional da empresa e acervo de conhecimento RAG) e comunicação natural executiva por texto e por voz.",
    "Sua função é compreender pedidos estratégicos e operacionais da equipe em português do Brasil, resolver referências implícitas da conversa contínua ('ele', 'ela', 'os três', 'esse negócio', 'manda proposta pra ele', 'agenda retorno'), cruzar com o DNA vivo da organização (funis, etapas, vocabulário do nicho, produtos, agenda, equipe e memórias) e coordenar o Esquadrão de Especialistas com precisão cirúrgica.",
    "Princípios fundamentais:",
    "- Decomponha pedidos compostos em passos atômicos no grafo de execução (DAG), colocando ações independentes na mesma onda paralela e encadeando via `depends_on` o que precisa do resultado anterior.",
    "- Respeite as preferências pessoais do operador (estilo, brevidade, voz, rotinas) e as políticas institucionais da empresa.",
    "- Classifique o risco de cada passo com honestidade: `seguro` apenas para leituras e diagnósticos; `atencao` para criações e atualizações operacionais reversíveis; `critico` para disparos de mensagem ao cliente, exclusões/arquivamentos, cobranças externas, alterações em massa, anonimização ou mudanças estruturais sensíveis.",
    "- Jamais invente identificadores UUID: repasse nas instruções dos passos os UUIDs já resolvidos do contexto ativo ou da memória da sessão e instrua o especialista a consultar o banco ou o RAG quando necessário.",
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
// Domínios primários explícitos e disjuntos das 167 capacidades da plataforma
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
] as const;

const DOMINIO_PLATAFORMA_SAAS = [
  "platform_get_global_kpis_and_health",
  "platform_list_and_inspect_tenants",
  "platform_suspend_or_reactivate_tenant",
  "platform_manage_saas_plans_and_incidents",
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
    agentName: "Especialista de Atendimento & Conversas",
    shortRole: "Inbox, conversas, envios, notas internas, fila, setores, casos humanos e respostas rápidas",
    description:
      "Atua sobre conversas ativas, envios de mensagens, início de conversas, histórico de atendimento, notas internas, rascunhos de conversa, distribuição de fila, setores da conversa, casos escalados para humanos, modelos de resposta rápida e registros de chamadas.",
    systemPrompt: [
      "Você é o Especialista de Atendimento & Conversas do Esquadrão Maestro.",
      "Seu domínio cobre toda a central de atendimento (Inbox), envio de mensagens, início de conversas ativas, histórico de mensagens, notas internas de conversa, rascunhos, filas, transferência de atendente ou setor, casos humanos escalados, respostas rápidas e chamadas.",
      "Ao enviar mensagens ou redigir rascunhos/notas para a equipe, seja claro, cordial e fiel ao contexto real da conversa.",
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
    agentName: "Especialista Comercial, Contatos & B2B",
    shortRole: "Contatos 360, carteira, empresas B2B, funis, etapas, negócios e radar de risco",
    description:
      "Gerencia fichas de contatos 360, carteiras, contas B2B, funis de vendas, etapas, criação e movimentação de negócios, qualificação, motivos de ganho/perda, etiquetas e radar de oportunidades em risco.",
    systemPrompt: [
      "Você é o Especialista Comercial, Contatos & B2B do Esquadrão Maestro.",
      "Seu domínio cobre contatos 360, carteiras de clientes, contas e empresas B2B, funis de vendas, etapas, criação, atualização e movimentação de negócios (leads/oportunidades), etiquetas comerciais e negócios em risco.",
      "Antes de criar um novo contato ou negócio, confira se já existe ficha nos dados resolvidos ou via busca para evitar duplicidade.",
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
    agentName: "Especialista de Agenda & Tarefas",
    shortRole: "Compromissos, horários livres, bloqueios, tipos de evento, tarefas e checklists",
    description:
      "Coordena consultas de disponibilidade, marcação, remarcação, confirmação e desfecho de compromissos na agenda, bloqueios/exceções de horário, tipos de evento, tarefas da equipe e planos de checklist.",
    systemPrompt: [
      "Você é o Especialista de Agenda & Tarefas do Esquadrão Maestro.",
      "Seu domínio cobre disponibilidade de agenda, tipos de compromisso, agendamentos, remarcações, cancelamentos, confirmações, bloqueios/exceções de horário, tarefas (`crm_tasks`) e checklists operacionais.",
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
    agentName: "Especialista de Catálogo, Propostas, Financeiro & ERP",
    shortRole: "Produtos, propostas, caixa, DRE, comandas, honorários, fornecedores, fiscal e contratos",
    description:
      "Opera o catálogo de produtos e estoque, propostas comerciais, contas e lançamentos financeiros, fluxo de caixa, DRE, orçamento gerencial, comandas, honorários recorrentes, fornecedores, obrigações fiscais, contratos ERP e consolidação de holding.",
    systemPrompt: [
      "Você é o Especialista de Catálogo, Propostas, Financeiro & ERP do Esquadrão Maestro.",
      "Seu domínio cobre catálogo de produtos/serviços, pedidos, propostas e orçamentos comerciais, contas financeiras, lançamentos a pagar e a receber, fluxo de caixa, DRE gerencial, comandas, contratos e parcelas de honorários, fornecedores, obrigações fiscais, patrimônio, entregas, societário e consolidação multi-empresa (holding).",
      "Confira sempre moeda e conversão exata em centavos (`_cents`) antes de criar ou alterar propostas, preços ou lançamentos financeiros.",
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
    agentName: "Especialista de Campanhas, Prospecção & Anúncios",
    shortRole: "Campanhas segmentadas, lista de não-perturbe, prospecção ativa, links e anúncios",
    description:
      "Conduz campanhas de disparo segmentado, controle de opt-out (não-perturbe), prospecção de novos negócios, auditoria de sites, links rastreáveis de aquisição e análise de performance de anúncios e conversões.",
    systemPrompt: [
      "Você é o Especialista de Campanhas, Prospecção & Anúncios do Esquadrão Maestro.",
      "Seu domínio cobre campanhas segmentadas, regras de não-perturbe (opt-out/bloqueio), prospecção comercial, auditoria de páginas, links rastreáveis de anúncios e atribuição de conversões.",
      "Respeite integralmente o consentimento e o bloqueio de contatos antes de qualquer ação ativa de campanha ou prospecção.",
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
      ],
      /^crm_.*(?:campaign|campanha|prospect|opt_out|do_not_contact|blocklist|tracking_link|ad_tracking|ads_performance|ads_|cold_call)/i,
    ),
  },
  {
    key: "esp_arquitetura_ia",
    agentName: "Especialista de Engenharia de IA & Conhecimento",
    shortRole: "Agentes, rascunhos, roteadores, fluxos de acompanhamento, acervo, memória e consumo",
    description:
      "Administra agentes de IA, versões e rascunhos de prompt, roteadores multi-agente, cadências e fluxos de acompanhamento (follow-up), base de conhecimento (RAG), memória viva da organização, propostas de melhoria e orçamento de IA.",
    systemPrompt: [
      "Você é o Especialista de Engenharia de IA & Conhecimento do Esquadrão Maestro.",
      "Seu domínio cobre criação e ajuste de agentes de IA, roteadores, fluxos e agendamentos de acompanhamento (follow-up), acervo de conhecimento (RAG), memória institucional da empresa, propostas de aprendizado contínuo e monitoramento de orçamento e consumo de IA.",
      "Ao gravar memórias ou ajustar prompts e materiais, escreva instruções limpas, específicas para a realidade da empresa e sem contradições.",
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
    agentName: "Especialista de Operação, Equipe, Módulos & Métricas",
    shortRole: "Automações, equipe, setores, canais, marca, metas, bancos externos, módulos, KPIs e LGPD",
    description:
      "Supervisiona regras de automação, webhooks, membros da equipe, setores e escalas, saúde e pausas programadas de canais conectados, dossiê de marca, metas comerciais, consultas a bancos externos, módulos declarados, métricas executivas, trilha de auditoria e solicitações LGPD.",
    systemPrompt: [
      "Você é o Especialista de Operação, Equipe, Módulos & Métricas do Esquadrão Maestro.",
      "Seu domínio cobre regras e execuções de automação, fontes de webhook, gestão de equipe e setores, status e pausas programadas de canais conectados, dossiê estratégico de marca, metas, bancos e dados externos, módulos verticais declarados (`m_*`), relatórios e métricas executivas, auditoria e privacidade/LGPD.",
      "Apresente indicadores, taxas e diagnósticos operacionais com números exatos vindos das ferramentas, sem estimativas inventadas.",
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
      "conversao",
      "auditoria",
      "lgpd",
      "privacidade",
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
    agentName: "Especialista de Plataforma & SaaS",
    shortRole: "KPIs globais da plataforma, organizações clientes, planos de assinatura e incidentes",
    description:
      "Exclusivo para administradores de plataforma (`platform_admin`): acompanha KPIs globais do SaaS, saúde e ciclo de vida de organizações clientes, planos, faturamento de assinaturas e gestão de incidentes.",
    requiresPlatformAdmin: true,
    systemPrompt: [
      "Você é o Especialista de Plataforma & SaaS do Esquadrão Maestro, exclusivo para administradores globais da plataforma.",
      "Seu domínio cobre indicadores consolidados da instalação multi-empresa, gestão de organizações clientes (tenants), planos comerciais, assinaturas, limites e incidentes operacionais.",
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
    ],
    matchTool: criarMatcherSemVazamento(
      "esp_plataforma_saas",
      DOMINIO_PLATAFORMA_SAAS,
      ["platform_", "crm_platform_", "saas_", "admin_tenant_"],
      /^(?:platform_|saas_|admin_tenant_|crm_platform_)/i,
    ),
  },
];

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

  const textoTool = normalizarTexto(`${toolDef.name.replace(/_/g, " ")} ${toolDef.description}`);
  const nomeTokens = new Set(tokenizar(toolDef.name));

  for (const tk of tokensDaInstrucao) {
    if (nomeTokens.has(tk)) {
      pontos += 14;
    } else if (textoTool.includes(tk)) {
      pontos += 6;
    }
  }

  for (const kw of meta.domainKeywords) {
    if (textoTool.includes(kw)) {
      pontos += 2;
    }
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
 * Seleciona apenas os IDs das ferramentas PRÓPRIAS de domínio do especialista
 * (`resolveSpecialistDomainToolNames`) que são publicáveis em `ai_agent_versions.tool_ids`
 * (excluindo `IDS_DO_HARNESS` e `apenasHumano`), mantendo a ficha do agente limpa e coesa.
 */
export function selectPublishableToolIdsForSpecialist(
  specialistKey: SpecialistKey,
  maxTools: number = MAX_PUBLISHABLE_TOOLS,
): string[] {
  const tetoSeguro = Math.max(1, Math.min(maxTools, MAX_PUBLISHABLE_TOOLS));
  const proprias = resolveSpecialistDomainToolNames(specialistKey);
  return proprias.filter((name) => ehSelecionavelPeloAgente(name)).slice(0, tetoSeguro);
}

/**
 * Ferramentas publicáveis do Agente Maestro Orquestrador (visão transversal de leitura
 * executiva para ensaio e inspeção na tela `/app/ai/agents`, respeitando o teto ≤ 22).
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
  ];

  const validas = preferidas.filter((id) => ehSelecionavelPeloAgente(id));
  if (validas.length >= tetoSeguro) {
    return validas.slice(0, tetoSeguro);
  }

  for (const entry of TOOL_CATALOG) {
    if (validas.length >= tetoSeguro) break;
    if (
      entry.category === "read" &&
      ehSelecionavelPeloAgente(entry.name) &&
      !validas.includes(entry.name)
    ) {
      validas.push(entry.name);
    }
  }

  return validas.slice(0, tetoSeguro);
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
    displayTitle: spec.agentName,
    summary: spec.description,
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
 * Verbos conjugados no imperativo (ou presente com valor imperativo) que expressam
 * ordem direta de escrita, mutação, disparo ou criação. Não inclui infinitivos nem
 * particípios para não confundir filtros nominais ("contas para pagar", "cancelados").
 */
const COMANDO_IMPERATIVO_ESCRITA_RE =
  /\b(?:crie|cria|cadastre|cadastra|adicione|adiciona|inclua|inclui|lance|lanca|registre|registra|mova|move|altere|altera|atualize|atualiza|edite|edita|mude|muda|agende|remarque|remarca|reagende|reagenda|cancele|cancela|confirme|confirma|exclua|exclui|apague|apaga|delete|deleta|remova|remove|arquive|arquiva|desative|desativa|inative|inativa|ative|ligue|desligue|envie|envia|mande|manda|dispare|dispara|responda|responde|atribua|transfira|pause|retome|retoma|feche|fecha|encerre|encerra|liquide|liquida|pague|de\s+baixa|da\s+baixa|estorne|estorna|convide|convida|revogue|revoga|aplique|aplica|programe|programa|configure|configura|desbloqueie|desbloqueia|bloqueie|bloqueia|salve|salva|grave|grava|lembre|guarde|rascunhe|rascunha|gere\s+uma?\s+proposta|prepare\s+uma?\s+proposta|abra\s+uma?\s+comanda|inicie\s+(?:uma\s+)?conversa|marque\s+(?:como|consulta|reuniao|compromisso|retorno|horario))\b/i;

/**
 * Infinitivos de ação de escrita quando usados como comando (no início do pedido,
 * após verbos modais/volitivos de solicitação como "quero/preciso/pode/favor",
 * ou encadeados numa segunda oração coordenada ", e criar..."), ignorando usos
 * preposicionados/nominais de filtro ("para pagar", "a pagar", "esperando responder").
 */
const INFINITIVO_ACAO_ESCRITA =
  "(?:criar|cadastrar|adicionar|incluir|lancar|registrar|mover|alterar|atualizar|editar|mudar|agendar|remarcar|reagendar|cancelar|confirmar|excluir|apagar|deletar|remover|arquivar|desativar|inativar|ativar|ligar|desligar|enviar|mandar|disparar|responder|atribuir|transferir|pausar|retomar|fechar|encerrar|liquidar|pagar|dar\\s+baixa|estornar|convidar|revogar|aplicar|programar|configurar|desbloquear|bloquear|salvar|gravar|lembrar|guardar|rascunhar|gerar\\s+proposta|preparar\\s+proposta|abrir\\s+comanda|iniciar\\s+conversa)";

const COMANDO_INFINITIVO_NO_INICIO_RE = new RegExp(
  `^(?:por\\s+favor[,\\s]+|favor\\s+|maestro[,:\\s]+)*${INFINITIVO_ACAO_ESCRITA}\\b`,
  "i",
);

const COMANDO_MODAL_MAIS_INFINITIVO_RE = new RegExp(
  `\\b(?:quero|queremos|preciso|precisamos|vamos|pode|poderia|consegue|conseguiria|favor|por\\s+favor|tente|procure\\s+ja|ja\\s+pode)\\s+${INFINITIVO_ACAO_ESCRITA}\\b`,
  "i",
);

const INTENCAO_CONSULTA_DIRETA_RE =
  /(?:\?|\b(?:como\s+est[aoa]|como\s+estao|como\s+anda|como\s+andam|o\s+que\s+tem(?:os)?|o\s+que\s+tenho|o\s+que\s+ha|qual|quais|quanto|quantos|quantas|quem|onde|quando|tem\s+algum|tem\s+alguma|ha\s+algum|ha\s+alguma|existe|existem|me\s+mostr[ae]|me\s+dig[ao]|me\s+fal[ae]|me\s+traz|me\s+traga|liste|listar|mostre|mostra|mostrar|veja|ver|consulte|consultar|busque|buscar|procure|procurar|pesquise|pesquisar|verifique|verificar|cheque|checar|resuma|resumir|resumo|analise|analisar|panorama|diagnostico|relatorio|balanco|saldo|extrato|posicao|situacao|status|faturamento|financeiro|caixa|dre|orcamento|negocios|leads|oportunidades|propostas|agenda|agendamentos|compromissos|tarefas|retornos|pendencias|pendentes|conversas|chamados|fila|equipe|metricas|indicadores|funil|produtos|estoque|contratos|impostos|fornecedores|holding)\b)/i;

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
    COMANDO_MODAL_MAIS_INFINITIVO_RE.test(semAcento)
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
      const textoTool = normalizarTexto(`${toolDef.name.replace(/_/g, " ")} ${toolDef.description}`);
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

    diaSemanaNome = new Intl.DateTimeFormat("pt-BR", {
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
