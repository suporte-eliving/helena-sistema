/**
 * Catalogo de tools MCP — Maestro: Comandas, Honorarios, Operacoes ERP e Holding.
 *
 * Client-safe: zero import de zod, supabase ou next/headers.
 * Todas as ferramentas deste arquivo sao operadas exclusivamente por humanos
 * autenticados (`apenasHumano: true`, `requiresRole: "manager"` ou `"admin"`).
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_ERP_HOLDING = declararTools([
  {
    name: "crm_list_comandas_and_orders",
    category: "read",
    rotulo: "Consultar comandas e pedidos de venda",
    explicacao:
      "Lista as comandas abertas, finalizadas ou canceladas da empresa junto com os itens e totais de cada atendimento.",
    oQueToca: "Comandas e vendas",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_comanda",
    category: "write",
    rotulo: "Abrir, alterar ou finalizar comanda",
    explicacao:
      "Abre uma comanda de venda, inclui ou remove itens, aplica desconto, cancela ou conclui o recebimento no caixa.",
    oQueToca: "Comandas e vendas",
    risco: "atencao",
    pacotes: [],
    modulo: "financeiro",
    apenasHumano: true,
  },
  {
    name: "crm_manage_honorarios",
    category: "write",
    rotulo: "Gerenciar contratos e parcelas de honorários",
    explicacao:
      "Cria contrato de honorários, cadastra parcelas no calendário ou registra o pagamento de uma parcela no caixa.",
    oQueToca: "Honorários",
    risco: "atencao",
    pacotes: [],
    modulo: "honorarios",
    apenasHumano: true,
  },
  {
    name: "crm_get_erp_operations_summary",
    category: "read",
    rotulo: "Ver resumo de operações, contratos e alertas",
    explicacao:
      "Consulta fornecedores, impostos, contratos, ativos, entregas, quadro societário e alertas operacionais da empresa.",
    oQueToca: "Operações da empresa",
    risco: "seguro",
    pacotes: [],
    modulo: "erp_operacoes",
    apenasHumano: true,
  },
  {
    name: "crm_manage_erp_entity",
    category: "write",
    rotulo: "Cadastrar ou atualizar item de operações",
    explicacao:
      "Cria ou atualiza fornecedores, obrigações fiscais, contratos, ativos, licenças ou entregas operacionais da empresa.",
    oQueToca: "Operações da empresa",
    risco: "atencao",
    pacotes: [],
    modulo: "erp_operacoes",
    apenasHumano: true,
  },
  {
    name: "crm_get_holding_summary",
    category: "read",
    rotulo: "Ver resumo consolidado do grupo empresarial",
    explicacao:
      "Consulta os grupos empresariais e consolida saldos, entradas, saídas e custos das unidades vinculadas por moeda.",
    oQueToca: "Grupo empresarial",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "crm_manage_holding_group",
    category: "write",
    rotulo: "Criar grupo empresarial ou vincular empresa",
    explicacao:
      "Cria um novo grupo empresarial ou vincula e desvincula unidades administradas pelo titular na visão consolidada.",
    oQueToca: "Grupo empresarial",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
]);
