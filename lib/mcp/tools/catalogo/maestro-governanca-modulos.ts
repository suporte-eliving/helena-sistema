/**
 * Catálogo das capacidades do Maestro — Governança Operacional, Equipe, Canais e Módulos.
 *
 * Todas as 11 capacidades deste arquivo destinam-se à gestão executiva e operacional
 * da empresa por pessoas autenticadas (`apenasHumano: true`), exigindo papéis
 * gerenciais ou administrativos.
 *
 * Client-safe: zero import de zod, supabase ou next/headers.
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_GOVERNANCA_MODULOS = declararTools([
  {
    name: "crm_list_and_manage_channels_status",
    category: "read",
    rotulo: "Consultar saúde e pausas dos canais conectados",
    explicacao:
      "Mostra a situação de conexão, o progresso de aquecimento, a saúde operacional e as janelas de pausa dos números conectados na empresa.",
    oQueToca: "Canais de atendimento",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_describe_declared_modules",
    category: "read",
    rotulo: "Ver extensões e módulos personalizados ativos",
    explicacao:
      "Lista os módulos instalados no servidor e as extensões de dados personalizadas habilitadas na empresa, com seus objetos e campos.",
    oQueToca: "Módulos e extensões da empresa",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_get_executive_metrics",
    category: "read",
    rotulo: "Ver painel executivo de vendas e atendimento",
    explicacao:
      "Reúne os indicadores principais do período: contatos novos, oportunidades abertas, vendas ganhas, perdas, receita, conversas e agenda.",
    oQueToca: "Indicadores executivos da empresa",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_query_audit_and_lgpd",
    category: "read",
    rotulo: "Consultar histórico de auditoria e privacidade",
    explicacao:
      "Pesquisa os registros de segurança das ações feitas na empresa e acompanha o andamento das solicitações de privacidade de titulares.",
    oQueToca: "Auditoria e privacidade",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_create_or_update_automation_rule",
    category: "write",
    rotulo: "Criar ou editar regra de automação interna",
    explicacao:
      "Cria uma nova regra automática ou altera condições, ações e estado de funcionamento de uma automação já cadastrada na operação.",
    oQueToca: "Regras de automação",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_delete_automation_rule",
    category: "write",
    rotulo: "Excluir regra de automação da empresa",
    explicacao:
      "Remove definitivamente uma regra automática da empresa para que ela deixe de disparar ações nos próximos eventos da operação.",
    oQueToca: "Regras de automação",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_team_and_invites",
    category: "write",
    rotulo: "Convidar pessoas e gerenciar permissões do time",
    explicacao:
      "Envia convites para novos integrantes da equipe, revoga convites pendentes ou altera o papel e o acesso de membros atuais da empresa.",
    oQueToca: "Equipe e acessos",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_sectors_and_availability",
    category: "write",
    rotulo: "Gerenciar setores, filas e plantão da equipe",
    explicacao:
      "Cria ou edita setores de atendimento, organiza quais atendentes participam de cada fila e ajusta a disponibilidade e o expediente.",
    oQueToca: "Setores e plantão da equipe",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_channel_pause_schedules",
    category: "write",
    rotulo: "Programar ou cancelar pausa automática de canal",
    explicacao:
      "Agenda, altera ou cancela janelas de pausa programada em um número conectado para segurar envios automáticos em horários definidos.",
    oQueToca: "Canais de atendimento",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_update_brand_and_goals",
    category: "write",
    rotulo: "Atualizar identidade da marca e metas mensais",
    explicacao:
      "Salva o dossiê de tom de voz, promessa e diferenciais da marca da empresa ou define as metas comerciais de vendas ganhas do mês.",
    oQueToca: "Marca e metas comerciais",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_operate_declared_module_record",
    category: "write",
    rotulo: "Operar fichas de módulos de dados personalizados",
    explicacao:
      "Consulta, cadastra ou atualiza fichas guardadas nas tabelas de módulos personalizados instalados para a operação específica da empresa.",
    oQueToca: "Módulos e extensões da empresa",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_toggle_system_function",
    category: "write",
    rotulo: "Ativar ou desativar função, módulo ou capacidade",
    explicacao:
      "Liga ou desliga módulos da instalação, capacidades da empresa, ferramentas e chaves de assistentes de IA, pontos de IA e proteções.",
    oQueToca: "Módulos, capacidades e funções do sistema",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
]);
