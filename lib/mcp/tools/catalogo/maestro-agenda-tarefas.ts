/**
 * Catálogo leigo-amigável das ferramentas do Maestro para Configuração de Agenda,
 * Exceções de Disponibilidade e Gestão de Tarefas / Roteiros de Pós-Venda.
 *
 * Client-safe: importa apenas tipos/helpers puros de `./tipos`.
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_AGENDA_TAREFAS = declararTools([
  {
    name: "crm_list_agenda_exceptions",
    category: "read",
    apenasHumano: true,
    rotulo: "Ver folgas, bloqueios e locais da agenda",
    explicacao:
      "Lista dias bloqueados, turnos extras, endereços presenciais e recursos físicos configurados na agenda.",
    oQueToca: "Exceções de disponibilidade, locais e salas da agenda",
    risco: "seguro",
    pacotes: [],
  },
  {
    name: "crm_list_tasks",
    category: "read",
    apenasHumano: true,
    rotulo: "Listar tarefas da equipe",
    explicacao:
      "Consulta tarefas pendentes ou concluídas filtrando por responsável, prazo, prioridade, cliente ou negócio.",
    oQueToca: "Quadro e lista de tarefas da equipe",
    risco: "seguro",
    pacotes: [],
  },
  {
    name: "crm_manage_event_types",
    category: "write",
    apenasHumano: true,
    rotulo: "Criar, editar ou ativar tipo de compromisso",
    explicacao:
      "Configura modalidades de atendimento na agenda com duração, formato, preço padrão e lembretes automáticos.",
    oQueToca: "Tipos de atendimento e regras da agenda",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_manage_agenda_exceptions",
    category: "write",
    apenasHumano: true,
    rotulo: "Bloquear horário, criar turno extra ou liberar",
    explicacao:
      "Registra feriados, ausências ou horários extras na agenda da equipe e remove bloqueios cadastrados.",
    oQueToca: "Bloqueios e turnos especiais de disponibilidade",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_configure_agenda_alerts",
    category: "write",
    apenasHumano: true,
    rotulo: "Configurar avisos internos de agendamento",
    explicacao:
      "Liga ou desliga o aviso enviado ao responsável quando novos compromissos são marcados ou alterados.",
    oQueToca: "Configuração de alertas internos da agenda",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_create_task",
    category: "write",
    apenasHumano: true,
    rotulo: "Criar tarefa para a equipe",
    explicacao:
      "Adiciona uma nova tarefa com título, descrição, prazo, prioridade e vínculo com cliente ou negócio.",
    oQueToca: "Lista de tarefas e linha do tempo do negócio",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_update_or_complete_task",
    category: "write",
    apenasHumano: true,
    rotulo: "Concluir, reabrir ou reagendar tarefa",
    explicacao:
      "Marca uma tarefa como concluída, reabre pendência ou altera prazo, prioridade e pessoa responsável.",
    oQueToca: "Situação, prazo e dados da tarefa",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_delete_task",
    category: "write",
    apenasHumano: true,
    rotulo: "Excluir tarefa cadastrada",
    explicacao:
      "Remove definitivamente uma tarefa registrada por engano ou que deixou de fazer sentido para a equipe.",
    oQueToca: "Lista de tarefas da equipe",
    risco: "critico",
    pacotes: [],
  },
  {
    name: "crm_apply_task_checklist",
    category: "write",
    apenasHumano: true,
    rotulo: "Aplicar roteiro de tarefas em lote",
    explicacao:
      "Cria de uma só vez uma sequência estruturada de tarefas de implantação ou pós-venda para um negócio.",
    oQueToca: "Plano de tarefas vinculadas ao cliente ou negócio",
    risco: "atencao",
    pacotes: [],
  },
]);
