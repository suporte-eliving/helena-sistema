/**
 * Catálogo leigo-amigável das ferramentas do Maestro para Atendimento,
 * Caixa de Entrada, Respostas Rápidas, Ligações e Chamados Humanos.
 *
 * Client-safe: importa apenas tipos/helpers puros de `./tipos`.
 */
import { declararTools } from "./tipos";

export const TOOLS_MAESTRO_ATENDIMENTO = declararTools([
  {
    name: "crm_list_conversation_notes",
    category: "read",
    apenasHumano: true,
    rotulo: "Listar notas internas da conversa",
    explicacao:
      "Mostra as observações internas deixadas pela equipe dentro de uma conversa.",
    oQueToca: "Notas internas da conversa",
    risco: "seguro",
    pacotes: [],
  },
  {
    name: "crm_list_voice_calls",
    category: "read",
    apenasHumano: true,
    rotulo: "Ver histórico de ligações telefônicas",
    explicacao:
      "Lista as chamadas de voz feitas e recebidas pela equipe, com duração e resultado.",
    oQueToca: "Histórico de chamadas telefônicas",
    risco: "seguro",
    pacotes: [],
  },
  {
    name: "crm_close_conversation",
    category: "write",
    apenasHumano: true,
    rotulo: "Encerrar conversa de atendimento",
    explicacao:
      "Fecha uma conversa concluída na caixa de entrada e opcionalmente libera o atendimento automático.",
    oQueToca: "Situação da conversa na caixa de entrada",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_snooze_conversation",
    category: "write",
    apenasHumano: true,
    rotulo: "Adiar conversa ou cancelar adiamento",
    explicacao:
      "Oculta temporariamente uma conversa até o horário escolhido ou remove o adiamento ativo.",
    oQueToca: "Lembrete de retorno da conversa",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_pause_ai_in_conversation",
    category: "write",
    apenasHumano: true,
    rotulo: "Pausar ou retomar robô na conversa",
    explicacao:
      "Interrompe as respostas automáticas em uma conversa específica ou devolve o diálogo para a automação.",
    oQueToca: "Controle do atendimento automático na conversa",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_mark_conversation_read",
    category: "write",
    apenasHumano: true,
    rotulo: "Marcar conversa como lida",
    explicacao:
      "Zera o contador de mensagens pendentes de leitura de uma conversa na caixa de entrada.",
    oQueToca: "Contador de leitura da conversa",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_add_conversation_note",
    category: "write",
    apenasHumano: true,
    rotulo: "Adicionar nota interna na conversa",
    explicacao:
      "Registra uma observação interna visível apenas para a equipe dentro da conversa.",
    oQueToca: "Notas internas da conversa",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_delete_conversation_note",
    category: "write",
    apenasHumano: true,
    rotulo: "Apagar nota interna da conversa",
    explicacao:
      "Remove uma observação interna registrada anteriormente dentro de uma conversa.",
    oQueToca: "Notas internas da conversa",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_manage_message_templates",
    category: "write",
    apenasHumano: true,
    rotulo: "Criar, editar ou apagar resposta rápida",
    explicacao:
      "Cadastra novas respostas prontas, altera textos e atalhos existentes ou remove modelos obsoletos.",
    oQueToca: "Catálogo de respostas rápidas da equipe",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_retry_failed_message",
    category: "write",
    apenasHumano: true,
    rotulo: "Reenviar mensagem que falhou",
    explicacao:
      "Consulta o motivo de falha de um envio e dispara uma nova tentativa na mesma conversa.",
    oQueToca: "Fila de envio de mensagens da conversa",
    risco: "atencao",
    pacotes: [],
  },
  {
    name: "crm_reply_human_case",
    category: "write",
    apenasHumano: true,
    rotulo: "Responder chamado aberto para humano",
    explicacao:
      "Registra a orientação da equipe em um chamado pendente, devolvendo resposta ou assumindo a conversa.",
    oQueToca: "Chamados de apoio humano e passagem de atendimento",
    risco: "critico",
    pacotes: [],
  },
]);
