/**
 * Catalogo de tools MCP — Maestro: Receita, Propostas e Financeiro.
 *
 * Client-safe: zero import de zod, supabase ou next/headers.
 * Todas as ferramentas deste arquivo sao operadas exclusivamente por humanos
 * autenticados (`apenasHumano: true`, `requiresRole: "manager"`+).
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_RECEITA_FINANCEIRO = declararTools([
  {
    name: "crm_create_or_update_product",
    category: "write",
    rotulo: "Cadastrar ou editar produto ou serviço",
    explicacao:
      "Cria um item novo ou atualiza nome, preço, código, estoque e situação no catálogo da empresa.",
    oQueToca: "Catálogo de produtos",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_archive_or_delete_product",
    category: "write",
    rotulo: "Desativar ou excluir item do catálogo",
    explicacao:
      "Desativa um produto para novas vendas ou remove definitivamente o item do catálogo da empresa.",
    oQueToca: "Catálogo de produtos",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_list_and_get_proposals",
    category: "read",
    rotulo: "Consultar propostas comerciais e itens",
    explicacao:
      "Lista as propostas comerciais da empresa por situação, negócio ou cliente e traz os itens de cada uma.",
    oQueToca: "Propostas comerciais",
    risco: "seguro",
    pacotes: [],
    capacidade: "propostas",
    apenasHumano: true,
  },
  {
    name: "crm_update_proposal_items_and_terms",
    category: "write",
    rotulo: "Criar ou editar proposta comercial em rascunho",
    explicacao:
      "Cria um novo rascunho de proposta comercial (pelo negócio ou contato) ou atualiza título, validade, prazo, condições, descontos e itens de um rascunho existente.",
    oQueToca: "Propostas comerciais",
    risco: "atencao",
    pacotes: [],
    capacidade: "propostas",
    apenasHumano: true,
  },
  {
    name: "crm_decide_proposal_status",
    category: "write",
    rotulo: "Registrar envio ou decisão da proposta",
    explicacao:
      "Marca uma proposta comercial como enviada, aceita pelo cliente, recusada ou descartada no histórico.",
    oQueToca: "Propostas comerciais",
    risco: "atencao",
    pacotes: [],
    capacidade: "propostas",
    apenasHumano: true,
  },
  {
    name: "crm_manage_proposal_templates",
    category: "write",
    rotulo: "Gerenciar modelos de proposta comercial",
    explicacao:
      "Cria, personaliza, edita ou desativa modelos de documento usados nas propostas comerciais da empresa.",
    oQueToca: "Modelos de proposta",
    risco: "atencao",
    pacotes: [],
    capacidade: "propostas",
    apenasHumano: true,
  },
  {
    name: "crm_list_financial_entries",
    category: "read",
    rotulo: "Listar lançamentos financeiros do caixa",
    explicacao:
      "Consulta entradas e saídas financeiras filtrando por situação, período, fornecedor, cliente ou conta.",
    oQueToca: "Caixa e lançamentos",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_create_financial_entry",
    category: "write",
    rotulo: "Lançar receita ou despesa no caixa",
    explicacao:
      "Registra uma nova entrada ou saída financeira com valor, vencimento, conta, categoria e descrição.",
    oQueToca: "Caixa e lançamentos",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_update_or_settle_financial_entry",
    category: "write",
    rotulo: "Dar baixa ou atualizar lançamento financeiro",
    explicacao:
      "Marca um lançamento pendente como pago ou recebido, ou ajusta vencimento, competência e classificação.",
    oQueToca: "Caixa e lançamentos",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_delete_financial_entry",
    category: "write",
    rotulo: "Excluir lançamento financeiro pendente",
    explicacao:
      "Remove do caixa um lançamento manual que ainda não foi liquidado, preservando o histórico auditável.",
    oQueToca: "Caixa e lançamentos",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_list_financial_catalog_and_accounts",
    category: "read",
    rotulo: "Ver contas, formas de pagamento e orçamentos",
    explicacao:
      "Consulta contas bancárias, formas de pagamento, planos de contas, recorrências e metas de orçamento.",
    oQueToca: "Catálogo financeiro",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_get_financial_executive_summary",
    category: "read",
    rotulo: "Ver resumo executivo do caixa e resultado",
    explicacao:
      "Calcula entradas recebidas, a receber, despesas pagas, a pagar, atrasos, saldo líquido e grupos do demonstrativo.",
    oQueToca: "Relatórios financeiros",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_financial_accounts_and_budgets",
    category: "write",
    rotulo: "Configurar contas, recorrências e orçamentos",
    explicacao:
      "Cria ou atualiza contas financeiras, formas de pagamento, planos de contas, recorrências ou metas mensais.",
    oQueToca: "Catálogo financeiro",
    risco: "atencao",
    pacotes: [],
    apenasHumano: true,
  },
]);
