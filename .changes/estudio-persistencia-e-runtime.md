---
impacto: nada_mudou
secao: corrigido
titulo: Estúdio preserva erros de salvamento e permite recuperar o armazenamento
---

O Estúdio integrado passa a exigir armazenamento SQLite disponível para declarar o serviço pronto. A inicialização local fornece as configurações do servidor e do navegador, e o supervisor registra falhas de inicialização sem expor a saída bruta do processo.

Falhas de gravação mantêm as alterações pendentes e oferecem nova tentativa. Uma indisponibilidade temporária durante a migração ou a listagem de projetos pode ser recuperada pela tela; a lista não é apresentada como vazia por causa de um erro. A abertura de projetos é serializada para uma resposta antiga não substituir a escolha mais recente.

A receita de contêiner passa a empacotar a composição Remotion, suas dependências de produção e o navegador de renderização. A fila recupera trabalhos interrompidos após reinício e atende as organizações que aguardam. O endereço público gerado para mídia usa a rota de entrega do ERP.

Destino: extensão Estúdio e sua infraestrutura de execução. As alterações não exigem edição manual de variáveis em uma instalação que use as receitas atualizadas. A publicação da imagem e a implantação continuam sendo etapas próprias da entrega.

O empacotamento e o render Remotion foram verificados em ambiente isolado no Windows. A imagem Linux, a autenticação de provedores, a edição por IA e a entrega em canais externos permanecem pendentes de validação.
