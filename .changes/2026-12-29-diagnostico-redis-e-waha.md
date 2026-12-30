---
impacto: nada_mudou
secao: corrigido
titulo: O diagnóstico reconhece respostas inválidas do Redis e do WAHA
---

Uma tela de login ou uma resposta vazia podia fazer o diagnóstico indicar que o serviço estava disponível. Agora o Redis precisa confirmar o comando de teste e o WAHA precisa devolver a lista de sessões. Se aparecer “resposta inesperada”, confira o endereço do serviço e os redirecionamentos do proxy. Uma lista vazia confirma que a API respondeu. Para conferir se o telefone está conectado, consulte a tela Conexões.
