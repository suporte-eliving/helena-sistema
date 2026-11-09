---
impacto: capacidade_nova
secao: melhorado
titulo: Estúdio preserva pedidos completos, amplia receitas e verifica exportações
---

O Estúdio mantém os dois caminhos existentes de edição: processamento nativo na VPS e Hermes com Picsart por MCP. A galeria nativa ganha receitas editoriais com layouts próprios e consulta seletiva para o agente. O pedido de edição deixa de ser truncado silenciosamente e recebe um comprovante de integridade.

As instruções de edição passam a preservar as tomadas completas por padrão. Fontes empacotadas são compartilhadas pela tela e pelo render, e os arquivos finais passam por decodificação completa antes de aparecerem para revisão. A verificação técnica fica separada da revisão visual. A recuperação do Hermes consulta o trabalho existente quando há recibo, sem iniciar outro planejamento.

No bridge vinculado, orçamento Picsart de zero créditos extras agora bloqueia operações pagas ou sem preço comprovado e desabilita solicitações adicionais de inferência pelo MCP. Esse limite não inclui o planejamento do modelo. Vídeos sem áudio ou silenciosos permanecem assim no modo automático; música só é acrescentada quando selecionada.

O executor nativo do servidor passa a permitir a rota autenticada de renderização de cenas. A ausência dessa rota na lista de permissões provocava erro 403 ao aplicar uma receita, embora o motor estivesse instalado.
