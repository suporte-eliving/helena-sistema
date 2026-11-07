/**
 * Catálogo leigo-amigável das ferramentas do Maestro para Contatos,
 * Funis de Vendas, Oportunidades e Comercial Corporativo (B2B).
 *
 * Client-safe: importa apenas tipos/helpers puros de `./tipos`.
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_COMERCIAL_B2B = declararTools([
  {
    name: "crm_get_contact_360_timeline",
    category: "read",
    apenasHumano: true,
    rotulo: "Ver histórico completo do cliente",
    explicacao:
      "Consolida dados cadastrais, negócios, compromissos, propostas comerciais e compras de um cliente.",
    oQueToca: "Ficha consolidada de negócios, agenda, propostas e pedidos",
    risco: "seguro",
    pacotes: [],
  },
  {
    name: "crm_find_duplicate_contacts",
    category: "read",
    apenasHumano: true,
    rotulo: "Encontrar cadastros duplicados de clientes",
    explicacao:
      "Identifica contatos repetidos por telefone, endereço de correio eletrônico ou nome parecido na base.",
    oQueToca: "Cadastros de clientes da empresa",
    risco: "seguro",
    pacotes: [],
  },
  {
    name: "crm_list_b2b_companies",
    category: "read",
    apenasHumano: true,
    modulo: "crm_b2b",
    rotulo: "Listar empresas clientes cadastradas",
    explicacao:
      "Busca e lista organizações atendidas no comercial corporativo por nome fantasia, razão social ou documento.",
    oQueToca: "Cadastro de empresas clientes",
    risco: "seguro",
    pacotes: [],
  },
  {
    name: "crm_create_contact",
    category: "write",
    apenasHumano: true,
    rotulo: "Cadastrar novo cliente na base",
    explicacao:
      "Cria uma nova ficha de cliente com telefone validado, nome, endereço eletrônico e observações iniciais.",
    oQueToca: "Cadastro de clientes e notas de memória",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_update_contact",
    category: "write",
    apenasHumano: true,
    rotulo: "Atualizar dados cadastrais do cliente",
    explicacao:
      "Altera nome, telefone, endereço postal, endereço eletrônico e campos personalizados na ficha do cliente.",
    oQueToca: "Dados cadastrais do cliente",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_set_contact_flags",
    category: "write",
    apenasHumano: true,
    rotulo: "Ajustar carteira e preferências do cliente",
    explicacao:
      "Define vendedor titular da carteira, contato pessoal ou exigência de atendimento sempre humano na ficha.",
    oQueToca: "Carteira de atendimento e travas da ficha do cliente",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_unblock_contact",
    category: "write",
    apenasHumano: true,
    rotulo: "Desbloquear cliente com registro de motivo",
    explicacao:
      "Remove o bloqueio de um contato para que volte a enviar e receber mensagens, guardando justificativa.",
    oQueToca: "Situação de bloqueio do cliente",
    risco: "critico",
    pacotes: [],
  },
  {
    name: "crm_create_pipeline",
    category: "write",
    apenasHumano: true,
    rotulo: "Criar novo funil comercial com etapas",
    explicacao:
      "Cria um novo funil de vendas já estruturado com etapas iniciais e vocabulário adaptado ao setor.",
    oQueToca: "Funis de vendas e etapas iniciais",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_update_pipeline_config",
    category: "write",
    apenasHumano: true,
    rotulo: "Configurar regras e vocabulário do funil",
    explicacao:
      "Atualiza nome, descrição, vocabulário do setor, campos personalizados e motivos de perda de um funil.",
    oQueToca: "Configurações, vocabulário e regras do funil",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_archive_or_delete_pipeline",
    category: "write",
    apenasHumano: true,
    rotulo: "Arquivar ou excluir funil de vendas",
    explicacao:
      "Arquiva um funil ativo após validar vínculos ou exclui definitivamente um funil vazio sem dependências.",
    oQueToca: "Lista de funis ativos e arquivados",
    risco: "critico",
    pacotes: [],
  },
  {
    name: "crm_win_or_lose_lead",
    category: "write",
    apenasHumano: true,
    rotulo: "Marcar oportunidade como ganha ou perdida",
    explicacao:
      "Registra o fechamento positivo ou a perda motivada de um negócio, movendo o cartão para a etapa final.",
    oQueToca: "Situação final e etapa da oportunidade",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_manage_lead_notes_and_next_action",
    category: "write",
    apenasHumano: true,
    rotulo: "Registrar nota ou próxima ação do negócio",
    explicacao:
      "Grava observações de acompanhamento, atualiza o resumo ou define o próximo passo combinado no negócio.",
    oQueToca: "Notas de memória, linha do tempo e próxima ação do negócio",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_bulk_update_leads",
    category: "write",
    apenasHumano: true,
    rotulo: "Atualizar negócios em lote no funil",
    explicacao:
      "Altera de uma só vez a etapa, a pessoa responsável ou o valor estimado de várias oportunidades juntas.",
    oQueToca: "Etapa, responsável e valor de múltiplas oportunidades",
    risco: "critico",
    pacotes: [],
  },
  {
    name: "crm_manage_b2b_company",
    category: "write",
    apenasHumano: true,
    modulo: "crm_b2b",
    rotulo: "Cadastrar, editar ou remover empresa cliente",
    explicacao:
      "Cria ficha corporativa com documento validado, atualiza dados empresariais ou remove empresa sem vínculos.",
    oQueToca: "Cadastro de empresas clientes",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_manage_b2b_people",
    category: "write",
    apenasHumano: true,
    modulo: "crm_b2b",
    rotulo: "Gerenciar decisores e vínculos empresariais",
    explicacao:
      "Cadastra ou atualiza interlocutores e decisores, vinculando cargo e departamento à empresa correspondente.",
    oQueToca: "Pessoas de contato e vínculos com empresas",
    risco: "atencao",
    pacotes: [],
  },
]);
