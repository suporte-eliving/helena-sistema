# Mapa da interface

Esta lista foi extraída do catálogo de navegação (`lib/navigation/catalogo.ts`) em 2026-11-23.
O catálogo manda sobre este arquivo: se a tela disser diferente, a tela tem razão.
Para consultar na hora, veja a seção 'Como consultar na hora' do SKILL.md.

O menu lateral reúne os 5 grupos de operação diária (**Atendimento**, **CRM**, **Marketing**, **Financeiro** e **Análise**) e, no rodapé fixo, **Configurações** (`/app/settings`, que concentra **Canais e integrações**, **Agentes de IA** e **Organização**) e **Ajuda**.

## Atendimento

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Inbox | Atendimento → Inbox `/app/inbox` | As conversas de WhatsApp, com você e a IA atendendo lado a lado. | todos | Mostra quantas conversas esperam uma pessoa (aba Fila). |
| Casos | Atendimento → Casos `/app/ai/cases` | Os atendimentos que o agente conduziu, do início ao desfecho. | atendente ou acima | Mostra quantos casos esperam uma pessoa. |
| Radar | Atendimento → Radar `/app/radar` | Quem esfriou e ainda está aberto — o que corre risco de morrer sem resposta. | todos |  |
| Agenda | Atendimento → Agenda `/app/agenda` | O que está marcado, com quem, e quem atende — seu e da equipe. | todos |  |

## CRM

Hub: "Ver tudo em CRM" → `/app/crm`

### O dia a dia da venda

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Funis | CRM → Funis `/app/kanban` | Seus funis de venda — clique em um para abrir o quadro de clientes. | todos |  |
| Contatos | CRM → Contatos `/app/contacts` | As pessoas do outro lado da conversa e seu histórico. | todos |  |
| Empresas | CRM → Hub "Ver tudo em CRM" → Empresas `/app/companies` | Cadastro B2B — razão social, CNPJ e decisores. | todos | Só aparece se o módulo `crm_b2b` estiver ligado. |
| Pessoas | CRM → Hub "Ver tudo em CRM" → Pessoas `/app/people` | Decisores e contatos ligados a empresas, com vários telefones. | todos | Só aparece se o módulo `crm_b2b` estiver ligado. |
| Tarefas | CRM → Tarefas `/app/tasks` | O que ficou combinado, com prazo — e o que já venceu sem ninguém fazer. | todos | Mostra quantas tarefas em aberto são suas. |
| Prospecção | CRM → Prospecção `/app/prospecting` | Busque empresas e conduza abordagens graduais com IA. | administrador |  |
| Planos de tarefa | CRM → Hub "Ver tudo em CRM" → Planos de tarefa `/app/tasks/planos` | Sequências reutilizáveis de tarefas — montar uma vez e aplicar a cada negócio. | todos |  |
| Chamadas | CRM → Hub "Ver tudo em CRM" → Chamadas `/app/calls` | Histórico de ligações (voz por IA) com transcrição. | gerente ou acima | Só aparece se o recurso `telefonia` estiver ligado. |
| Cold Call | CRM → Hub "Ver tudo em CRM" → Cold Call `/app/cold-call` | Ligue para uma lista de leads, um por vez, com roteiro e resultado de cada ligação. | atendente ou acima | Só aparece se o módulo `cold_call` estiver ligado. |

### Preparar a venda

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Produtos | CRM → Produtos `/app/products` | O catálogo da loja, com o preço que o atendente de IA responde. | todos |  |
| Respostas rápidas | CRM → Hub "Ver tudo em CRM" → Respostas rápidas `/app/templates` | Scripts salvos para responder mais rápido, seus ou da equipe. | todos |  |
| Importações | CRM → Hub "Ver tudo em CRM" → Importações `/app/imports` | Lotes CSV/XLSX de empresas, pessoas e telefones. | gerente ou acima | Só aparece se o módulo `crm_b2b` estiver ligado. |
| Etapas do funil | CRM → Hub "Ver tudo em CRM" → Etapas do funil `/app/settings/tenant/pipelines` | As colunas de cada funil, o vocabulário do negócio e os motivos de perda. | gerente ou acima |  |

### Fechar a venda

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Propostas | CRM → Hub "Ver tudo em CRM" → Propostas `/app/proposals` | Rascunhe, revise e envie propostas comerciais — do orçamento ao aceite. | todos | Só aparece se o recurso `propostas` estiver ligado. |

## Marketing

Hub: "Ver tudo em Marketing" → `/app/marketing`

### Conteúdo e redes sociais

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Aprovação de Vídeos | Marketing → Aprovação de Vídeos `/app/aprovacao-videos` | Revise vídeos sincronizados do Google Drive por personagem, aprove em 1 clique e publique automaticamente no Instagram e TikTok. | atendente ou acima | Fluxo ativo **Drive-first** (Google Drive → `social_video_queue` → Instagram Reels/Story, Facebook, TikTok, Comment-to-DM e métricas). |
| Estúdio | Marketing → Estúdio `/app/estudio` | Edite vídeos e Reels com IA (Estúdio ou Hermes + Picsart), agende no Instagram e envie no WhatsApp. | atendente ou acima | **Opcional/legado** (fora do fluxo ativo Drive-first). Só aparece se o módulo `estudio_conteudo` estiver ligado. |

### Campanhas e tráfego

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Campanhas | Marketing → Campanhas `/app/campaigns` | Fale com uma lista de contatos que você escolhe, no ritmo do número. | todos |  |
| Meta Ads | Marketing → Meta Ads `/app/ads/meta` | Quanto custou cada resultado das campanhas que trazem gente para cá. | gerente ou acima |  |

## Financeiro

Hub: "Ver tudo em Financeiro" → `/app/financeiro`

### Caixa e resultado

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Faturamento | Financeiro → Faturamento `/app/faturamento` | Quanto entrou, de que forma, e quanto cada pessoa tem a receber. | todos | Abas Visão Geral, DRE Gerencial, Orçamento, Fluxo de Caixa Projetado e **Gateways de pagamento** (conciliação automática via webhooks), além do atalho "Contas e categorias". |
| Comandas | Financeiro → Hub "Ver tudo em Financeiro" → Comandas `/app/comandas` | O que foi feito, por quem, e quanto o cliente paga. | todos | Só aparece se o módulo `financeiro` estiver ligado. |
| Honorários | Financeiro → Hub "Ver tudo em Financeiro" → Honorários `/app/honorarios` | O modelo de cobrança de cada caso e o calendário de parcelas. | todos | Só aparece se o módulo `honorarios` estiver ligado. |
| Holding | Financeiro → Holding `/app/holding` | Consolidação executiva multi-empresa por moeda, com ranking de unidades e consumo de IA. | gerente ou acima |  |

### Retaguarda e estrutura

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| ERP | Financeiro → ERP `/app/operacoes` | Operações e retaguarda: fornecedores, obrigações fiscais, contratos, ativos, entregas e quadro societário integrados ao caixa. | todos | Só aparece se o módulo `erp_operacoes` estiver ligado. |
| Contas e categorias | Financeiro → Hub "Ver tudo em Financeiro" → Contas e categorias `/app/settings/tenant/financeiro` | Contas, formas de pagamento, plano de contas do DRE e despesas fixas de todo mês. | todos | Com Editar em contas, formas, plano de contas, comissões e recorrências (também acessível pelo atalho em Faturamento). |

## Análise

Hub: "Ver tudo em Análise" → `/app/analise`

### Os números do período

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Desempenho | Análise → Desempenho `/app/metrics` | Funil e performance por atendente nos últimos 30 dias. | todos |  |
| Atividades | Análise → Atividades `/app/activities` | Relatório do que a equipe e os agentes fizeram no período: quanto, quem e de que tipo. | todos |  |

### O histórico que se consulta

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Evolução da IA | Análise → Hub "Ver tudo em Análise" → Evolução da IA `/app/ai/evolution` | Se o agente está melhorando, onde ele erra e o que falta ensinar. | gerente ou acima |  |
| Audit Log | Análise → Hub "Ver tudo em Análise" → Audit Log `/app/audit` | Quem fez o quê, quando — o histórico que não se apaga. | gerente ou acima |  |

## Configurações

Central no rodapé fixo do menu lateral: "Configurações" → `/app/settings` (reúne **Canais e integrações**, **Agentes de IA** — também acessível pelo hub `/app/ai` — e **Organização**).

### Canais e integrações

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Conexões | Configurações → Canais e integrações → Conexões `/app/connections` | Seus números de WhatsApp: por QR ou canal oficial da Meta, com saúde, reconexão e templates. | administrador | Mostra um ponto de saúde da conexão (refletido também no rodapé de Configurações). Botão Agendar pausa para janelas de manutenção. |
| Nuvemshop | Configurações → Canais e integrações → Nuvemshop `/app/integrations/nuvemshop` | Conecte a loja para trazer pedidos e clientes para dentro do CRM. | administrador |  |
| Webhooks | Configurações → Canais e integrações → Webhooks `/app/webhooks` | Avise outros sistemas quando algo acontecer aqui dentro. | gerente ou acima |  |

### Agentes de IA — Montar o agente

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Maestro | Configurações → Montar o agente → Maestro `/app/ai/maestro` | Comande operações completas por texto ou voz com o Maestro e o Esquadrão de Especialistas. | atendente ou acima | Também acessível pelo hub `/app/ai`. |
| Agentes | Configurações → Montar o agente → Agentes `/app/ai/agents` | Quem atende por você: instruções, modelo, ferramentas e publicação. | gerente ou acima |  |
| Follow-ups | Configurações → Montar o agente → Follow-ups `/app/ai/followups` | Como o agente retoma uma conversa que esfriou, para nenhuma morrer no silêncio. | gerente ou acima |  |
| Fluxos de atendimento | Configurações → Montar o agente → Fluxos de atendimento `/app/ai/atendimento` | Perguntas que a IA conduz durante a conversa, com as respostas guardadas na ficha do cliente. | gerente ou acima | Só aparece se o módulo `fluxos_atendimento` estiver ligado. |
| Roteadores | Configurações → Montar o agente → Roteadores `/app/ai/routers` | Qual agente pega qual conversa, e quando o humano assume. | gerente ou acima |  |
| Credenciais | Configurações → Montar o agente → Credenciais `/app/ai/credentials` | A chave do provedor de IA que os agentes usam para pensar. | gerente ou acima |  |
| Provedores | Configurações → Montar o agente → Provedores `/app/ai/providers` | Ligue o Jev para decisões rápidas e escolha qual inteligência atende cada parte do sistema. | gerente ou acima |  |

### Agentes de IA — Ensinar o agente

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Conhecimento | Configurações → Ensinar o agente → Conhecimento `/app/ai/knowledge/sources` | Os materiais que o agente consulta antes de responder sobre o seu negócio. | gerente ou acima |  |
| Memória | Configurações → Ensinar o agente → Memória `/app/ai/memory` | O que o agente já aprendeu sobre a sua operação e reaproveita. | gerente ou acima |  |
| Skills | Configurações → Ensinar o agente → Skills `/app/ai/skills` | As ações que o agente pode executar sozinho durante o atendimento. | gerente ou acima |  |

### Agentes de IA — Acompanhar o agente

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Alertas | Configurações → Acompanhar o agente → Alertas `/app/ai/inbox` | O que a IA encontrou e precisa de uma decisão sua. | atendente ou acima |  |
| Aviso no WhatsApp | Configurações → Acompanhar o agente → Aviso no WhatsApp `/app/ai/cases/avisos` | Receber no WhatsApp quando o assistente abrir um caso. | administrador |  |
| Propostas | Configurações → Acompanhar o agente → Propostas `/app/ai/proposals` | Melhorias que a IA sugere para si mesma, esperando sua decisão. | todos |  |
| Execuções | Configurações → Acompanhar o agente → Execuções `/app/ai/runs` | O que a IA fez — e, quando falhou, o que aconteceu e o que fazer. | gerente ou acima |  |
| Uso e orçamento | Configurações → Acompanhar o agente → Uso e orçamento `/app/ai/usage` | Quanto a IA consumiu e qual é o teto de gasto do mês. | gerente ou acima |  |

### Sua conta

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Perfil | Configurações → Sua conta → Perfil `/app/settings/profile` | Seu nome, idioma, fuso horário e avatar. | todos |  |
| Segurança | Configurações → Sua conta → Segurança `/app/settings/security` | Verificação em duas etapas, códigos de recuperação e sessões. | todos |  |
| Notificações | Configurações → Sua conta → Notificações `/app/settings/notifications` | Por onde e sobre o quê você quer ser avisado. | todos |  |
| App no celular | Configurações → Sua conta → App no celular `/app/settings/aplicativo` | Instale o sistema na tela de início do celular e receba os avisos. | todos |  |

### Sua empresa

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Equipe | Configurações → Sua empresa → Equipe `/app/team` | Quem trabalha aqui, com qual papel e quanta conversa cada um aguenta. | todos |  |
| Distribuição de atendimento | Configurações → Sua empresa → Distribuição de atendimento `/app/settings/atendimento` | Quem recebe cada cliente novo, e o que cada atendente enxerga. | gerente ou acima |  |
| Automações | Configurações → Sua empresa → Automações `/app/settings/automacoes` | O freio único do passo em que a IA escolhe entre as opções de uma regra, para a empresa inteira. | gerente ou acima |  |
| Tags | Configurações → Sua empresa → Tags `/app/settings/tags` | O vocabulário de etiquetas da empresa: onde cada uma é usada e como renomear, juntar ou excluir. | gerente ou acima |  |
| Recursos opcionais | Configurações → Sua empresa → Recursos opcionais `/app/settings/recursos` | Tudo o que se liga e desliga, se está ligado e onde se ajusta. | gerente ou acima |  |
| Organização | Configurações → Sua empresa → Organização `/app/settings/tenant` | Dados da empresa, retenção de dados e encarregado de LGPD. | administrador |  |
| Conversões | Configurações → Sua empresa → Conversões `/app/settings/conversoes` | Devolver ao anúncio as vendas que ele trouxe, e marcar a origem de quem chega pelo site. | administrador |  |
| Meta Ads | Configurações → Sua empresa → Meta Ads `/app/settings/meta-ads` | Conectar a conta de anúncios para ler o desempenho das campanhas. | administrador |  |
| Marca | Configurações → Sua empresa → Marca `/app/settings/marca` | O nome e a cor que sua empresa mostra dentro do sistema. | administrador | Com cor opcional para o tema escuro. |
| Plano e cobrança | Configurações → Sua empresa → Plano e cobrança `/app/settings/billing` | Pagamento, troca de plano e faturas da sua empresa. | administrador |  |
| Meta de vendas | Configurações → Sua empresa → Meta de vendas `/app/settings/metas` | Quanto a empresa quer vender no mês, para o Desempenho medir o progresso. | gerente ou acima |  |
| Tipos de agendamento | Configurações → Sua empresa → Tipos de agendamento `/app/settings/tenant/agenda` | O que se pode marcar, quanto dura, onde acontece e quem atende. | todos |  |
| Aviso de agendamento | Configurações → Sua empresa → Aviso de agendamento `/app/agenda/avisos` | Receber no WhatsApp cada horário marcado, remarcado ou cancelado, e o resumo das 7h. | administrador |  |
| Propostas | Configurações → Sua empresa → Propostas `/app/settings/tenant/proposals` | Configure a validade padrão e condições para propostas comerciais. | gerente ou acima | Só aparece se o módulo `propostas` estiver ligado. |
| Modelos de proposta | Configurações → Sua empresa → Modelos de proposta `/app/settings/tenant/proposals/modelos` | Personalize os modelos da plataforma ou crie os da sua empresa, inclusive a partir de uma proposta que você já usa. | gerente ou acima | Só aparece se o recurso `propostas` estiver ligado. |
| Extensões | Configurações → Sua empresa → Extensões `/app/extensions` | Guias instalados para orientar o trabalho no CRM, com permissões e estado visíveis. | todos |  |

### Dados e acesso

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| LGPD | Configurações → Dados e acesso → LGPD `/app/lgpd/requests` | Pedidos de exportação e exclusão de dados feitos por clientes. | administrador |  |
| API Tokens | Configurações → Dados e acesso → API Tokens `/app/settings/api-tokens` | Chaves para outro sistema conversar com o seu CRM. | administrador |  |
| Trunk SIP | Configurações → Dados e acesso → Trunk SIP `/app/settings/voip-trunk` | Credenciais do provedor SIP para chamadas de voz por IA. | administrador |  |
| Servidor MCP externo | Configurações → Dados e acesso → Servidor MCP externo `/app/settings/servidor-mcp-externo` | O endereço e a chave do sistema de fora que a IA da empresa pode consultar. | administrador |  |
| Dados externos | Configurações → Dados e acesso → Dados externos `/app/integracao-dados` | Conecte um banco de dados de outro sistema para o agente consultar em tempo real. | todos | Só aparece se o módulo `banco_externo` estiver ligado. |

### Ajuda (rodapé do menu)

| Tela | Caminho | Serve para | Quem vê | Observação |
|---|---|---|---|---|
| Ajuda | Rodapé do menu (e Configurações) → Ajuda `/app/ajuda` | O caminho para cada tarefa, e onde ir quando algo não sai como esperado. | todos | Último item do rodapé fixo, fora do scroll. O bloco "Para quem instala e mantém" só aparece para quem instalou o servidor (`is_platform_admin`). |

## Fora do menu: administração da instalação

Estas páginas ficam em `app/admin/` e são de quem administra a instalação (o servidor), não de quem
administra a organização (a empresa). Títulos medidos no próprio arquivo da página.

| Rota | Título medido |
|---|---|
| `/admin/dashboard` | Dashboard |
| `/admin/tenants` | Tenants |
| `/admin/tenants/new` | Novo Tenant |
| `/admin/tenants/[id]` | não encontrei título no arquivo (mostra o painel do tenant) |
| `/admin/tenants/[id]/agent` | Agente (do tenant) |
| `/admin/tenants/[id]/health` | Status de Saúde (do tenant) |
| `/admin/users` | Usuários |
| `/admin/users/[id]` | Detalhe do usuário |
| `/admin/usage` | Uso & Custo |
| `/admin/audit` | Audit Log |
| `/admin/audit/[entryId]` | Detalhe da entrada de auditoria |
| `/admin/incidents` | Incidentes |
| `/admin/incidents/[id]` | Detalhe do incidente |
| `/admin/inbox` | Supervisão de conversas (somente leitura; mostra "Selecione uma conversa para visualizar") |
| `/admin/inbox/[conversationId]` | Conversa do tenant (somente leitura) |
| `/admin/lgpd` | LGPD — visão entre empresas |
| `/admin/lgpd/requests/[id]` | Detalhe da solicitação LGPD |
| `/admin/cadastro` | Cadastro |
| `/admin/cobranca` | Cobrança dos seus clientes |
| `/admin/configuracao` | Configuração da instalação |
| `/admin/destinos-internos` | Destinos internos |
| `/admin/email` | Servidor de e-mail da instalação (título da aba; não conferi o cabeçalho visível) |
| `/admin/extensoes` | Extensões da instalação |
| `/admin/google` | Google Agenda da instalação (título da aba; não conferi o cabeçalho visível) |
| `/admin/marca` | Marca |
| `/admin/meta` | API Oficial da Meta da instalação (título da aba; não conferi o cabeçalho visível) |
| `/admin/modulos` | Módulos da instalação |
| `/admin/sistema` | Recursos opcionais |
| `/admin/platform-admins` | Platform Admins |
| `/admin/forbidden` | Acesso negado |

A página `app/admin/(protected)/page.tsx` não é uma tela: ela redireciona para `/admin/dashboard`.

## Como validar

Quando a pergunta depender de uma tela específica:

1. procure o nome em `app/app/` ou `app/admin/`;
2. consulte `docs/current-state.md`;
3. não transforme este arquivo em autoridade se a tela atual disser diferente.
