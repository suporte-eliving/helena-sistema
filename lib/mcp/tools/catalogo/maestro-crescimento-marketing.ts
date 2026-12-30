/**
 * Catalogo de tools MCP — Maestro: Campanhas, Prospeccao, Links Rastreaveis e Anuncios.
 *
 * Client-safe: zero import de zod, supabase ou next/headers.
 * Todas as ferramentas deste arquivo sao operadas exclusivamente por humanos
 * autenticados (`apenasHumano: true`, `requiresRole: "manager"` ou `"admin"`).
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_CRESCIMENTO_MARKETING = declararTools([
  {
    name: "crm_list_and_get_campaigns",
    category: "read",
    rotulo: "Ver campanhas de mensagens e resultados",
    explicacao:
      "Lista as campanhas de disparo da empresa, métricas de entrega dos destinatários e modelos de texto salvos.",
    oQueToca: "Campanhas de mensagens",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_preview_campaign_audience",
    category: "read",
    rotulo: "Simular público elegível para campanha",
    explicacao:
      "Calcula quantos contatos ativos podem receber uma campanha conforme filtros de marcadores, origem ou funil.",
    oQueToca: "Campanhas de mensagens",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_create_or_update_campaign_draft",
    category: "write",
    rotulo: "Criar ou editar rascunho de campanha",
    explicacao:
      "Cria uma campanha em rascunho ou atualiza mensagem, público, conexão e ritmo sem disparar envios imediatos.",
    oQueToca: "Campanhas de mensagens",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_control_campaign_status",
    category: "write",
    rotulo: "Preparar, agendar, pausar ou cancelar campanha",
    explicacao:
      "Altera o andamento de uma campanha, permitindo preparar a lista, agendar horário, pausar, retomar ou cancelar.",
    oQueToca: "Campanhas de mensagens",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_campaign_suppressions",
    category: "write",
    rotulo: "Gerenciar lista de não perturbe de campanhas",
    explicacao:
      "Adiciona ou remove um número de telefone ou cliente da lista que impede novos disparos de campanhas.",
    oQueToca: "Lista de exclusão de campanhas",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_list_prospecting_campaigns",
    category: "read",
    rotulo: "Ver campanhas e empresas de prospecção",
    explicacao:
      "Consulta as campanhas de prospecção ativa da empresa e lista os candidatos encontrados com situação de abordagem.",
    oQueToca: "Prospecção ativa",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_create_prospecting_campaign_draft",
    category: "write",
    rotulo: "Criar campanha de prospecção em rascunho",
    explicacao:
      "Registra uma nova campanha de prospecção em rascunho ou pausada com nicho, região e candidatos iniciais.",
    oQueToca: "Prospecção ativa",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_list_ads_performance_and_rules",
    category: "read",
    rotulo: "Ver conexões de anúncios e regras de conversão",
    explicacao:
      "Consulta o estado das contas de mídia conectadas, estrutura de anúncios sincronizada e regras de conversão por etapa.",
    oQueToca: "Anúncios e conversões",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_tracking_links",
    category: "write",
    rotulo: "Gerenciar links rastreáveis de atendimento",
    explicacao:
      "Lista com métricas de cliques ou cria e atualiza links rastreáveis que levam visitantes direto ao atendimento.",
    oQueToca: "Links rastreáveis",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_get_estudio_status_and_assets",
    category: "read",
    rotulo: "Ver vídeos, mídias e conexões do Estúdio",
    explicacao:
      "Consulta o estado do Estúdio de Conteúdo, vídeos e artes prontas da empresa, conexões de IA e contas de redes sociais.",
    oQueToca: "Estúdio de conteúdo",
    risco: "seguro",
    pacotes: [],
    modulo: "estudio_conteudo",
    apenasHumano: true,
  },
  {
    name: "crm_estudio_create_or_publish_content",
    category: "write",
    rotulo: "Criar legenda ou locução e pedir revisão da mídia",
    explicacao:
      "Gera legendas para redes sociais, sintetiza locução em áudio ou envia vídeos e imagens para aprovação no Marketing.",
    oQueToca: "Estúdio de conteúdo",
    risco: "atencao",
    pacotes: [],
    modulo: "estudio_conteudo",
    apenasHumano: true,
  },
  {
    name: "crm_list_video_approval_queue",
    category: "read",
    rotulo: "Consultar fila de aprovação de vídeos sociais",
    explicacao:
      "Lista os vídeos importados da nuvem na fila editorial por personagem e situação, exibindo horários agendados e erros.",
    oQueToca: "Aprovação de vídeos",
    risco: "seguro",
    pacotes: [],
    modulo: "estudio_conteudo",
    apenasHumano: true,
  },
  {
    name: "crm_manage_video_approval_queue",
    category: "write",
    rotulo: "Sincronizar, aprovar ou reprovar vídeos da fila",
    explicacao:
      "Sincroniza a pasta de vídeos, edita legendas, aprova na grade automática, publica agora ou reprova itens da fila.",
    oQueToca: "Aprovação de vídeos",
    risco: "atencao",
    pacotes: [],
    modulo: "estudio_conteudo",
    apenasHumano: true,
  },
  {
    name: "crm_marketing_contexto_marca_e_contas",
    category: "read",
    rotulo: "Consultar marca e contas de redes sociais",
    explicacao:
      "Mostra as diretrizes da marca, termos proibidos, regras de aprovação e contas sociais liberadas para a empresa.",
    oQueToca: "Marketing e redes sociais",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_marketing_planejar_campanha",
    category: "write",
    rotulo: "Planejar campanha editorial de marketing",
    explicacao:
      "Cria ou atualiza o planejamento de uma campanha editorial com objetivo, período, canais e parâmetros de origem.",
    oQueToca: "Marketing e redes sociais",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_marketing_criar_ou_adaptar_rascunho",
    category: "write",
    rotulo: "Criar ou adaptar rascunho de postagem social",
    explicacao:
      "Salva um rascunho de publicação com mídias e variações por rede social respeitando os limites e regras da marca.",
    oQueToca: "Marketing e redes sociais",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_marketing_solicitar_aprovacao",
    category: "write",
    rotulo: "Enviar rascunho de postagem para aprovação",
    explicacao:
      "Encaminha a revisão atual do rascunho de publicação para análise e aprovação humana com observação opcional.",
    oQueToca: "Marketing e redes sociais",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_marketing_agendar_postagem_aprovada",
    category: "write",
    rotulo: "Agendar postagem social já aprovada",
    explicacao:
      "Programa o envio de uma publicação cuja revisão atual já recebeu aprovação humana no fuso horário informado.",
    oQueToca: "Marketing e redes sociais",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_marketing_diagnosticar_entregas_e_metricas",
    category: "read",
    rotulo: "Diagnosticar entregas e métricas das postagens",
    explicacao:
      "Consulta o andamento das entregas nas redes sociais, orienta correções em falhas e resume os indicadores reais.",
    oQueToca: "Marketing e redes sociais",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
]);
