---
impacto: exige_acao
secao: corrigido
titulo: A anonimização alcança interações sociais recebidas depois do pedido
---

Ao receber um novo pedido autorizado, a API também limpa as interações sociais que chegaram depois do primeiro pedido. A retomada preserva a data e o registro originais, as permissões e a verificação de segundo fator.

## Requer atenção

Aplique a migração 9244. Para incluir interações posteriores, solicite novamente a anonimização do contato. A migração sozinha não revisita contatos antigos nem instala o comando de retomada na ficha.
