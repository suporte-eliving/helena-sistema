import { describe, expect, it } from "vitest";

import {
  DEFAULT_STEP_MAX_TOOLS,
  classifyMaestroExecutionMode,
} from "./specialists";

describe("specialists — classifyMaestroExecutionMode e limites de passo", () => {
  it("expõe teto padrão de 24 ferramentas por passo", () => {
    expect(DEFAULT_STEP_MAX_TOOLS).toBe(24);
  });

  it("classifica comandos naturais de ação em português como delegated_dag (nunca direct_read)", () => {
    const comandosNaturais = [
      "Agenda reunião com João amanhã às 14h",
      "Marca consulta com a Ana quinta-feira",
      "Aprova os 4 vídeos da fila",
      "Aprove a proposta do Carlos",
      "Aprovar 6 vídeos na grade",
      "Rejeita essa proposta do cliente",
      "Rejeite o orçamento antigo",
      "Reprovar vídeo da campanha",
      "Libera o acesso do cliente Maria",
      "Libere a conversa do atendimento",
      "Liberar desconto aprovado",
      "Coloca o Carlos na etapa Proposta",
      "Coloque a tag VIP no contato",
      "Põe a Maria na etapa Ganho",
      "Ponha esse lead em negociação",
      "Passa essa conversa para o comercial",
      "Passe o cliente para a Joana",
      "Gastei 120 reais com Uber hoje",
      "Paguei 450 reais de internet",
      "Recebi 2500 reais do cliente Pedro",
      "Vendi 2 pacotes anuais hoje",
      "Comprei 300 reais de material",
      "Faturei 8000 reais nessa semana",
      "Transfere o atendimento para o suporte",
      "Transfira a conversa do João",
      "Atribui esse lead para o Pedro",
      "Atribua a tarefa para a Marina",
      "Gera uma proposta para a Clínica Luz",
      "Gere um link rastreável para o Instagram",
      "Pausa a campanha de maio",
      "Pause o agente comercial",
      "Ativa o módulo de propostas",
      "Ative a regra de follow-up",
      "Desativa o webhook antigo",
      "Desative a automação de teste",
      "Muda a etapa do negócio para Fechamento",
      "Mude o status do chamado",
      "Troca o responsável do negócio",
      "Troque o horário da reunião",
      "Edita o telefone do contato Lucas",
      "Edite o valor da proposta",
      "Atualiza o e-mail da Fernanda",
      "Atualize os dados do lead",
      "Cria uma tarefa para ligar amanhã",
      "Crie um contato novo para Rafael",
      "Cadastra o fornecedor Energia Sul",
      "Cadastre o produto Consultoria Premium",
      "Salva a regra de desconto máximo 5%",
      "Salve essa política na memória da empresa",
      "Anota na conversa que ele pediu retorno sexta",
      "Anote a observação no lead",
      "Remove a tag antigo do contato",
      "Remova o produto inativo",
      "Apaga a tarefa duplicada",
      "Apague o rascunho velho",
      "Exclui o lançamento errado",
      "Exclua a regra de teste",
      "Cancela a reunião de amanhã",
      "Cancele o compromisso das 16h",
      "Dispara a campanha de reativação",
      "Dispare o alerta para o time",
      "Manda mensagem para o Carlos",
      "Mande o orçamento no WhatsApp",
      "Envia a proposta para a Ana",
      "Envie o lembrete ao cliente",
      "Move o card para Negociação",
      "Mova o negócio da Ana para Ganho",
      "Fecha a comanda da mesa 4",
      "Feche o chamado do suporte",
      "Abre uma comanda para o João",
      "Abra um chamado humano para este cliente",
      "Conclui a tarefa de conferência",
      "Conclua a pendência de hoje",
      "Vincula o contato à empresa ACME",
      "Vincule o decisor ao negócio",
      "Altera o vencimento da fatura",
      "Altere o título do card",
      // Infinitivos coordenados (leitura + escrita)
      "Liste os leads do João e criar tarefa de retorno",
      "Verifique o contato da Ana e atualizar o telefone",
      "Veja as contas vencidas e dar baixa na de luz",
      "Consulte o funil, depois criar negócio para a Maria",
      "Liste as tarefas; enviar lembrete para o Carlos",
      // Pronomes e advérbios pós-modal
      "Pode me cadastrar o cliente Ana?",
      "Consegue já excluir a tarefa duplicada?",
      "Pode também criar uma proposta para a Clínica?",
      "Poderia por favor atualizar o e-mail do contato?",
      // Imperativos faltantes
      "Defina a meta mensal para 50000",
      "Desmarque a reunião de amanhã às 10h",
      "Reanexe o contrato no negócio da ACME",
      "Reative o cliente inativo da base",
      "Revogue o convite pendente do usuário",
      "Publique a nova versão do assistente",
      "Desvincule o contato da empresa antiga",
      "Arquive o negócio perdido do mês passado",
      "Desarquive o produto consultoria",
      "Duplique o agente comercial para testes",
      "Clone o funil principal para o time B2B",
      "Adie a reunião da sexta para segunda",
      "Suspenda o disparo automático temporariamente",
      "Resolva o chamado aberto do cliente Pedro",
      "Ajuste o valor da parcela para 350 reais",
    ];

    for (const comando of comandosNaturais) {
      expect(classifyMaestroExecutionMode(comando), `Falhou para: "${comando}"`).toBe(
        "delegated_dag",
      );
    }
  });

  it("preserva consultas legítimas em direct_read mesmo contendo substantivos homógrafos", () => {
    const consultasLegitimas = [
      "Como está a agenda de hoje?",
      "O que tem na agenda desta semana?",
      "Me mostra minha agenda",
      "Qual é a identidade da marca?",
      "Quais canais estão em pausa?",
      "Quais contas tenho para pagar hoje?",
      "O que temos a receber nesta semana?",
      "Quem está esperando responder?",
      "Quantas vendas ou agendamentos cancelados?",
      "Tem algum chamado aberto?",
      "Qual o saldo das contas e lançamentos vencidos?",
      "Liste os leads, por favor",
      "Qual o faturamento do mês por vendedor?",
      "Qual o ajuste combinado para este contrato?",
      // Preposição "por" no início não pode ser confundida com o verbo "pôr"
      "Por favor liste meus leads",
      "Por favor, quais são meus leads abertos?",
      "Por que não vendeu hoje?",
      "Por que o faturamento caiu este mês?",
      "Por isso quais negócios estão parados?",
      "Por enquanto como está o caixa?",
      "Por gentileza, me mostra o saldo",
      "Por etapa, quais leads estão abertos?",
    ];

    for (const consulta of consultasLegitimas) {
      expect(classifyMaestroExecutionMode(consulta), `Desviou consulta: "${consulta}"`).toBe(
        "direct_read",
      );
    }
  });

  it("continua classificando o verbo pôr em contexto de escrita como delegated_dag", () => {
    const comandosComPor = [
      "Pôr o Carlos na etapa Proposta",
      "Por favor, pôr a tag VIP no contato",
      "Pode pôr a Maria na etapa Ganho?",
      "Liste os leads e pôr tag VIP no primeiro",
      "Por o Carlos na etapa Proposta",
      "Por a tag VIP no contato",
    ];

    for (const comando of comandosComPor) {
      expect(classifyMaestroExecutionMode(comando), `Falhou para: "${comando}"`).toBe(
        "delegated_dag",
      );
    }
  });
});
