import type { Idioma } from "./idiomas";

type Traducoes = Record<string, Partial<Record<Exclude<Idioma, "pt-BR">, string>>>;

export const TEXTOS_MAESTRO: Traducoes = {
  // Navegação e cabeçalho do Console Maestro
  "Maestro": { es: "Maestro" },
  "Comande operações completas por texto ou voz com o Maestro e o Esquadrão de Especialistas.": {
    es: "Comanda operaciones completas por texto o voz con el Maestro y el Escuadrón de Especialistas.",
  },
  "Maestro & Esquadrão Autônomo": { es: "Maestro y Escuadrón Autónomo" },
  "Comande operações completas por texto ou voz com delegação em ondas, revisão do Inspetor e reversão segura.": {
    es: "Comanda operaciones completas por texto o voz con delegación en olas, revisión del Inspector y reversión segura.",
  },

  // Pontos de IA (lib/ai/pontos/registro.ts)
  "Planejar missão do Maestro": { es: "Planificar misión del Maestro" },
  "Lê o pedido em texto ou áudio da equipe, cruza com a estrutura viva da empresa e monta o plano em ondas para os especialistas executarem.": {
    es: "Lee la solicitud en texto o audio del equipo, la cruza con la estructura viva de la empresa y arma el plan en olas para que los especialistas lo ejecuten.",
  },
  "O Maestro não consegue montar o plano da missão e exibe um aviso pedindo para tentar novamente.": {
    es: "El Maestro no puede armar el plan de la misión y muestra un aviso pidiendo intentarlo nuevamente.",
  },
  "Executar passo com especialista": { es: "Ejecutar paso con especialista" },
  "Aciona as ferramentas da área correspondente em cada onda da missão do Maestro, respeitando as permissões de quem pediu e guardando recibo do que mudou.": {
    es: "Acciona las herramientas del área correspondiente en cada ola de la misión del Maestro, respetando los permisos de quien lo pidió y guardando recibo de lo que cambió.",
  },
  "Os passos da missão param sem executar as ações pedidas no sistema.": {
    es: "Los pasos de la misión se detienen sin ejecutar las acciones solicitadas en el sistema.",
  },
  "Revisar entrega da missão": { es: "Revisar entrega de la misión" },
  "Confere se os recibos reais gravados pelos especialistas atendem ao pedido original e escreve o resumo final da missão para a equipe.": {
    es: "Verifica si los recibos reales registrados por los especialistas cumplen con el pedido original y redacta el resumen final de la misión para el equipo.",
  },
  "A missão usa apenas a conferência automática dos recibos para montar o resumo final.": {
    es: "La misión usa únicamente la verificación automática de los recibos para armar el resumen final.",
  },

  // Status, riscos e exemplos do MaestroConsoleClient
  "Áudio transcrito e pronto para envio.": { es: "Audio transcrito y listo para enviar." },
  "Planejando": { es: "Planificando" },
  "Em execução": { es: "En ejecución" },
  "Aguardando SIM": { es: "Esperando SÍ" },
  "Revisão do Inspetor": { es: "Revisión del Inspector" },
  "Concluída parcialmente": { es: "Concluida parcialmente" },
  "Desfeita": { es: "Deshecha" },
  "Executando": { es: "Ejecutando" },
  "Exige confirmação": { es: "Requiere confirmación" },
  "Ignorado": { es: "Omitido" },
  "Revertido": { es: "Revertido" },
  "Risco crítico": { es: "Riesgo crítico" },
  "Reversível": { es: "Reversible" },
  "Seguro": { es: "Seguro" },
  "Clínica / Saúde": { es: "Clínica / Salud" },
  "Liste os pacientes sem retorno há mais de 15 dias no funil principal e crie tarefas de acompanhamento para amanhã às 9h.": {
    es: "Lista los pacientes sin seguimiento hace más de 15 días en el embudo principal y crea tareas de seguimiento para mañana a las 9h.",
  },
  "Imobiliária": { es: "Inmobiliaria" },
  "Localize negócios abertos acima de R$ 500 mil parados na etapa de visita e gere um resumo das pendências por corretor.": {
    es: "Localiza negocios abiertos superiores a R$ 500 mil detenidos en la etapa de visita y genera un resumen de pendientes por corredor.",
  },
  "Comercial & Funil": { es: "Comercial y Embudo" },
  "Audite os leads criados hoje, identifique oportunidades sem responsável atribuído e sugira os próximos passos prioritários.": {
    es: "Audita los leads creados hoy, identifica oportunidades sin responsable asignado y sugiere los próximos pasos prioritarios.",
  },
  "Financeiro & Operações": { es: "Finanzas y Operaciones" },
  "Verifique lançamentos vencidos nesta semana e prepare um diagnóstico consolidado de recebíveis e obrigações.": {
    es: "Verifica los asientos vencidos esta semana y prepara un diagnóstico consolidado de cuentas por cobrar y obligaciones.",
  },
  "Missão enviada ao Maestro.": { es: "Misión enviada al Maestro." },
  "Esquadrão de Especialistas sincronizado e publicado com sucesso.": {
    es: "Escuadrón de Especialistas sincronizado y publicado con éxito.",
  },
  "Ação crítica confirmada e execução retomada.": {
    es: "Acción crítica confirmada y ejecución reanudada.",
  },
  "Ação revertida com sucesso pelo snapshot de segurança.": {
    es: "Acción revertida con éxito mediante la instantánea de seguridad.",
  },
  "Comando Único Multimodal": { es: "Comando Único Multimodal" },
  "Descreva em linguagem natural ou fale por áudio o que precisa acontecer no CRM, Agenda, Funil ou Financeiro.": {
    es: "Describe en lenguaje natural o habla por audio lo que necesita suceder en el CRM, Agenda, Embudo o Finanzas.",
  },
  "Responder também em áudio": { es: "Responder también en audio" },
  "Ex.: Verifique os negócios parados há mais de 7 dias no funil comercial, agende tarefas para os responsáveis e me traga o diagnóstico...": {
    es: "Ej.: Verifica los negocios detenidos hace más de 7 días en el embudo comercial, programa tareas para los responsables y tráeme el diagnóstico...",
  },
  "Gravando": { es: "Grabando" },
  "Concluir e transcrever": { es: "Finalizar y transcribir" },
  "Transcrevendo com glossário da empresa...": {
    es: "Transcribiendo con el glosario de la empresa...",
  },
  "Gravar comando por voz": { es: "Grabar comando por voz" },
  "Capturado por voz": { es: "Capturado por voz" },
  "Orquestrando missão...": { es: "Orquestando misión..." },
  "Executar missão": { es: "Ejecutar misión" },
  "Exemplos rápidos multi-setor (clique para preencher):": {
    es: "Ejemplos rápidos multisectoriales (haz clic para completar):",
  },
  "Esquadrão de Especialistas": { es: "Escuadrón de Especialistas" },
  "ativos": { es: "activos" },
  "Agentes nativos publicados na sua conta que executam cada onda da missão sob supervisão do Maestro e do Inspetor.": {
    es: "Agentes nativos publicados en tu cuenta que ejecutan cada ola de la misión bajo supervisión del Maestro y del Inspector.",
  },
  "Sem chave OpenAI conectada": { es: "Sin clave OpenAI conectada" },
  "Credencial OpenAI do Esquadrão": { es: "Credencial OpenAI del Escuadrón" },
  "Sincronizando...": { es: "Sincronizando..." },
  "Sincronizar Esquadrão": { es: "Sincronizar Escuadrón" },
  "O Esquadrão de Especialistas ainda não foi sincronizado nesta empresa.": {
    es: "El Escuadrón de Especialistas aún no ha sido sincronizado en esta empresa.",
  },
  "Clique em 'Sincronizar Esquadrão' para provisionar o Maestro, os Especialistas setoriais e o Inspetor.": {
    es: "Haz clic en 'Sincronizar Escuadrón' para aprovisionar al Maestro, los Especialistas sectoriales y el Inspector.",
  },
  "Solicite a um administrador da conta para sincronizar o Esquadrão de Especialistas.": {
    es: "Solicita a un administrador de la cuenta sincronizar el Escuadrón de Especialistas.",
  },
  "Abrir agente": { es: "Abrir agente" },
  "Missões Recentes": { es: "Misiones Recientes" },
  "Atualizar missões": { es: "Actualizar misiones" },
  "Nenhuma missão enviada ainda. Use o compositor acima para começar.": {
    es: "Aún no se ha enviado ninguna misión. Usa el compositor de arriba para comenzar.",
  },
  "passos": { es: "pasos" },
  "Selecione ou envie uma missão para inspecionar o grafo de execução": {
    es: "Selecciona o envía una misión para inspeccionar el grafo de ejecución",
  },
  "Aqui você acompanha cada onda do DAG, os recibos das ferramentas chamadas, o veredito do Inspetor e os botões de confirmação ou reversão.": {
    es: "Aquí acompañas cada ola del DAG, los recibos de las herramientas invocadas, el veredicto del Inspector y los botones de confirmación o reversión.",
  },
  "Entrada por voz": { es: "Entrada por voz" },
  "Entrada por texto": { es: "Entrada por texto" },
  "Desfazer missão": { es: "Deshacer misión" },
  "Ordem recebida": { es: "Orden recibida" },
  "Motivo da interrupção": { es: "Motivo de la interrupción" },
  "Síntese Executiva do Maestro": { es: "Síntesis Ejecutiva del Maestro" },
  "Auditoria de Qualidade do Inspetor": { es: "Auditoría de Calidad del Inspector" },
  "Aprovado pelo Inspetor": { es: "Aprobado por el Inspector" },
  "Ressalvas apontadas": { es: "Observaciones señaladas" },
  "Grafo de Execução em Ondas (DAG)": { es: "Grafo de Ejecución en Olas (DAG)" },
  "O Maestro está montando o plano de ondas para esta missão...": {
    es: "El Maestro está armando el plan de olas para esta misión...",
  },
  "Nenhum passo registrado para esta missão.": {
    es: "Ningún paso registrado para esta misión.",
  },
  "Onda": { es: "Ola" },
  "Execução direta": { es: "Ejecución directa" },
  "Execução paralela de especialistas": { es: "Ejecución paralela de especialistas" },
  "Desfeito": { es: "Deshecho" },
  "Especialista:": { es: "Especialista:" },
  "Depende de:": { es: "Depende de:" },
  "Desfazer": { es: "Deshacer" },
  "Ação crítica aguardando sua autorização": {
    es: "Acción crítica esperando tu autorización",
  },
  "Confirmar (SIM)": { es: "Confirmar (SÍ)" },
  "Recibos de ferramentas executadas": { es: "Recibos de herramientas ejecutadas" },

  // Barra global ⌘K (CommandPalette) e captura de voz
  "Ouvindo seu comando de voz...": { es: "Escuchando tu comando de voz..." },
  "Transcrevendo áudio...": { es: "Transcribiendo audio..." },
  "Ordem pronta para o Esquadrão executar": {
    es: "Orden lista para que el Escuadrón la ejecute",
  },
  "Digite uma ordem acima ou grave por voz": {
    es: "Escribe una orden arriba o graba por voz",
  },
  "Transcrever": { es: "Transcribir" },
  "Executar com Maestro": { es: "Ejecutar con Maestro" },
  "Abrir Console": { es: "Abrir Consola" },
  "Não foi possível transcrever o áudio.": { es: "No fue posible transcribir el audio." },
  "Seu navegador não suporta gravação de áudio neste ambiente.": {
    es: "Tu navegador no admite grabación de audio en este entorno.",
  },

  // Ficha de Agentes (AgentForm) e Cartão da Lista (AgentCard) — Ligação e Capacidades do Esquadrão Maestro
  "Canal executivo interno + Voz": {
    es: "Canal ejecutivo interno + Voz",
  },
  "Esquadrão Maestro · Missões delegadas": {
    es: "Escuadrón Maestro · Misiones delegadas",
  },
  "O Maestro atende pelo Balão Flutuante em todas as telas, pelo Console do Maestro (/app/ai/maestro) e pelo Canal de Comando da Equipe, sem ocupar número de atendimento externo de clientes.": {
    es: "El Maestro atiende desde el Globo Flotante en todas las pantallas, la Consola del Maestro (/app/ai/maestro) y el Canal de Comando del Equipo, sin ocupar un número de atención externa de clientes.",
  },
  "Abrir Console do Maestro": {
    es: "Abrir Consola del Maestro",
  },
  "Consultas rápidas são respondidas direto no banco; ações e fluxos são delegados aos 8 Especialistas abaixo com revisão automática do Inspetor de Qualidade:": {
    es: "Las consultas rápidas se responden directo desde la base de datos; las acciones y flujos se delegan a los 8 Especialistas de abajo con revisión automática del Inspector de Calidad:",
  },
  "Inspetor de Qualidade · Auditoria automática de recibos": {
    es: "Inspector de Calidad · Auditoría automática de recibos",
  },
  "Vincular número dedicado opcionalmente": {
    es: "Vincular número dedicado opcionalmente",
  },
  "Acionado pelo Maestro — Orquestrador Geral": {
    es: "Accionado por el Maestro — Orquestador General",
  },
  "Este especialista trabalha conectado ao Maestro em missões delegadas, não precisa de número próprio para atender e tem todas as suas execuções auditadas pelo Inspetor de Qualidade.": {
    es: "Este especialista trabaja conectado al Maestro en misiones delegadas, no necesita un número propio para atender y todas sus ejecuciones son auditadas por el Inspector de Calidad.",
  },
  "Domínio do especialista:": {
    es: "Dominio del especialista:",
  },
  "Voltar ao canal interno do Maestro": {
    es: "Volver al canal interno del Maestro",
  },
  "Capacidades Executivas no Motor do Maestro": {
    es: "Capacidades Ejecutivas en el Motor del Maestro",
  },
  "No modo consulta rápida, o Maestro lê diretamente todos os indicadores e registros da empresa. Em tarefas de execução, ele comanda as": {
    es: "En el modo de consulta rápida, el Maestro lee directamente todos los indicadores y registros de la empresa. En tareas de ejecución, comanda las",
  },
  "capacidades completas da plataforma através dos 8 Especialistas conectados.": {
    es: "capacidades completas de la plataforma a través de los 8 Especialistas conectados.",
  },
  "No motor do Maestro, este especialista recebe automaticamente todas as capacidades executivas do seu domínio mais leituras universais de apoio. As caixas de seleção abaixo servem apenas como personalização complementar.": {
    es: "En el motor del Maestro, este especialista recibe automáticamente todas las capacidades ejecutivas de su dominio más lecturas universales de apoyo. Las casillas de selección de abajo sirven solo como personalización complementaria.",
  },
  "Especialistas na missão:": {
    es: "Especialistas en la misión:",
  },
  "Esp. Atendimento": {
    es: "Esp. Atención",
  },
  "Esp. Comercial": {
    es: "Esp. Comercial",
  },
  "Esp. Agenda & Tarefas": {
    es: "Esp. Agenda y Tareas",
  },
  "Esp. Financeiro & ERP": {
    es: "Esp. Finanzas y ERP",
  },
  "Esp. Crescimento": {
    es: "Esp. Crecimiento",
  },
  "Esp. Engenharia de IA": {
    es: "Esp. Ingeniería de IA",
  },
  "Esp. Operação & Dados": {
    es: "Esp. Operación y Datos",
  },
  "Esp. Plataforma SaaS": {
    es: "Esp. Plataforma SaaS",
  },
};
