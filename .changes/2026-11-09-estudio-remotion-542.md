---
impacto: nada_mudou
secao: corrigido
titulo: Estúdio atualiza o motor Remotion preservando a exportação dos projetos existentes
---

O Estúdio atualiza em conjunto o Remotion, o player, o leitor de mídia, o compilador e o renderizador de 4.0.522 para 4.0.542. Mediabunny passa para 1.64.0 e Zod para 4.6.7, conforme as dependências dessa versão. As versões ficam fixadas no manifesto e no lockfile para reproduzir a mesma instalação no EasyPanel.

A atualização mantém as duas rotas existentes: edição nativa no Estúdio e Hermes com Picsart via MCP. Não acrescenta outro editor, não altera autenticações e não dispara planejamento por IA.

Projetos compatíveis continuam sendo renderizados pelo Remotion no servidor. Projetos com recursos ainda não representados fielmente no snapshot continuam usando o exportador Canvas do próprio Estúdio. A atualização não transforma efeitos, máscaras, cenas ou fontes não suportados em recursos compatíveis e não remove a proteção contra exportações incompletas.

Referência da versão: https://github.com/remotion-dev/remotion/releases/tag/v4.0.542.
