---
impacto: nada_mudou
secao: corrigido
titulo: Hermes do Estúdio limita ferramentas e interrompe compressão sem progresso
---

O executor de edição carrega um catálogo Picsart por vez, preservando as demais contas e integrações. Antes da inferência, consulta na própria conta OpenAI o limite de contexto do modelo selecionado e atualiza esse metadado com cópia da configuração anterior. Dois ciclos de compressão sem mensagens nem ferramentas interrompem a execução para conter consumo. Cancelar o trabalho também encerra o grupo de processos remoto. A fila explica esses motivos quando o executor devolve uma falha.
