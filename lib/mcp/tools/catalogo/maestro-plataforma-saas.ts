/**
 * Catálogo das capacidades do Maestro — Administração Global da Instalação e SaaS.
 *
 * Exclusivas para administradores globais da plataforma (`platform_admins`),
 * validadas em tempo real no servidor. Marcadas com `apenasHumano: true`.
 *
 * Client-safe: zero import de zod, supabase ou next/headers.
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_PLATAFORMA_SAAS = declararTools([
  {
    name: "platform_get_global_kpis_and_health",
    category: "read",
    rotulo: "Ver indicadores globais e saúde da instalação",
    explicacao:
      "Apresenta ao administrador da instalação o total de empresas clientes, o resumo das assinaturas, os incidentes abertos e os módulos ativos.",
    oQueToca: "Administração da instalação",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "platform_list_and_inspect_tenants",
    category: "read",
    rotulo: "Listar e inspecionar empresas da instalação",
    explicacao:
      "Lista as empresas cadastradas na instalação com situação operacional, dados de assinatura vigente e contagem de integrantes ativos.",
    oQueToca: "Administração da instalação",
    risco: "seguro",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "platform_suspend_or_reactivate_tenant",
    category: "write",
    rotulo: "Suspender ou reativar empresa na instalação",
    explicacao:
      "Aplica suspensão administrativa ou reativa o funcionamento de uma empresa cliente na instalação, registrando o motivo na auditoria.",
    oQueToca: "Administração da instalação",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "platform_manage_saas_plans_and_incidents",
    category: "write",
    rotulo: "Gerenciar planos comerciais e incidentes globais",
    explicacao:
      "Cria ou atualiza planos comerciais oferecidos na instalação e permite encerrar incidentes operacionais abertos com nota de resolução.",
    oQueToca: "Administração da instalação",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
  {
    name: "platform_create_tenant",
    category: "write",
    rotulo: "Criar nova empresa cliente na instalação",
    explicacao:
      "Cadastra uma nova empresa na instalação com identificador único, plano inicial e convite para o administrador responsável.",
    oQueToca: "Administração da instalação",
    risco: "critico",
    pacotes: [],
    apenasHumano: true,
  },
]);
