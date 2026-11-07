/**
 * Catálogo das capacidades do Maestro — Arquitetura, Auditoria e Evolução de IA.
 *
 * Todas as 12 capacidades deste arquivo operam sobre a configuração estrutural
 * de assistentes, roteadores, fluxos de acompanhamento, acervo, memória,
 * orçamento e alertas operacionais. São restritas a pessoas (`apenasHumano: true`)
 * e exigem papéis administrativos ou gerenciais no servidor.
 *
 * Client-safe: zero import de zod, supabase ou next/headers.
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_ARQUITETURA_IA = declararTools([
  {
    name: "crm_list_and_inspect_ai_agents",
    category: "read",
    rotulo: "Inspecionar assistentes de IA e suas versões",
    explicacao:
      "Mostra todos os assistentes virtuais da empresa, suas versões publicadas ou em rascunho e as credenciais ativas disponíveis para uso.",
    oQueToca: "Assistentes de inteligência artificial",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_list_followup_flows",
    category: "read",
    rotulo: "Consultar fluxos de acompanhamento e andamentos",
    explicacao:
      "Lista os fluxos automáticos de acompanhamento configurados na empresa, suas versões ativas e os contatos que estão caminhando neles.",
    oQueToca: "Fluxos de acompanhamento",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_get_ai_usage_and_budget",
    category: "read",
    rotulo: "Consultar consumo mensal e orçamento de IA",
    explicacao:
      "Apresenta o gasto mensal com inteligência artificial separado por finalidade e modelo, junto do limite e dos alertas de orçamento da empresa.",
    oQueToca: "Consumo e orçamento de IA",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_create_or_update_ai_agent_draft",
    category: "write",
    rotulo: "Criar assistente de IA ou salvar rascunho",
    explicacao:
      "Cria um novo assistente virtual ou grava uma nova versão em rascunho com instruções, modelo, capacidades escolhidas e funis permitidos.",
    oQueToca: "Assistentes de inteligência artificial",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_publish_or_pause_ai_agent",
    category: "write",
    rotulo: "Publicar versão ou pausar assistente de IA",
    explicacao:
      "Coloca no ar uma versão revisada do assistente virtual, pausa temporariamente suas respostas automáticas ou retoma seu funcionamento.",
    oQueToca: "Assistentes de inteligência artificial",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_list_and_manage_ai_routers",
    category: "write",
    rotulo: "Gerenciar roteadores de intenção do atendimento",
    explicacao:
      "Consulta, cria ou atualiza os roteadores que distribuem cada conversa para o assistente especialista certo conforme o assunto do cliente.",
    oQueToca: "Roteamento inteligente de atendimento",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_control_followup_enrollment",
    category: "write",
    rotulo: "Pausar, retomar ou encerrar acompanhamento ativo",
    explicacao:
      "Permite segurar temporariamente, retomar de onde parou ou encerrar de vez a caminhada de um cliente dentro de um fluxo de acompanhamento.",
    oQueToca: "Fluxos de acompanhamento",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_create_or_update_knowledge_source",
    category: "write",
    rotulo: "Cadastrar ou atualizar material do acervo",
    explicacao:
      "Adiciona um novo documento ou lista de perguntas e respostas ao acervo da empresa, ou atualiza o conteúdo para orientar os assistentes.",
    oQueToca: "Acervo de conhecimento da empresa",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_delete_knowledge_source",
    category: "write",
    rotulo: "Arquivar e desativar material do acervo",
    explicacao:
      "Desativa e arquiva uma fonte de conhecimento para que os assistentes virtuais deixem de usar aquele conteúdo nas próximas respostas.",
    oQueToca: "Acervo de conhecimento da empresa",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_org_memory_entries",
    category: "write",
    rotulo: "Atualizar ou arquivar anotações da memória",
    explicacao:
      "Edita o texto, ajusta a data de validade ou arquiva combinados e políticas registradas na memória compartilhada de toda a empresa.",
    oQueToca: "Memória da empresa",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_update_ai_budget",
    category: "write",
    rotulo: "Definir teto e modo de proteção do orçamento",
    explicacao:
      "Configura o limite mensal de gasto com inteligência artificial, o percentual de aviso e o comportamento de proteção ao atingir o teto.",
    oQueToca: "Consumo e orçamento de IA",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_list_and_resolve_ai_alerts",
    category: "write",
    rotulo: "Ver e resolver alertas operacionais da central",
    explicacao:
      "Lista os avisos operacionais gerados pelos assistentes na central da empresa e permite marcar cada alerta como reconhecido ou resolvido.",
    oQueToca: "Central de alertas operacionais",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
]);
