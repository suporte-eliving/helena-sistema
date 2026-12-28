---
impacto: exige_acao
secao: alterado
titulo: O Helena recupera operações pendentes na aba e confere o fechamento de comandas
---

Quando falta a confirmação de um lançamento, da abertura de uma comanda,
da inclusão de um item ou da criação de uma proposta, a tela orienta a
conferir os registros antes de tentar de novo. O formulário mantém os
dados digitados. Pelo teclado, o foco vai para o aviso e volta ao comando
após a conferência. Se a pessoa já mudou de campo, o foco permanece lá.

No Estúdio, a pessoa escolhe a conversa de WhatsApp a cada envio de vídeo.
A tela distingue uma mensagem na fila de uma falha de envio e pede para
consultar a conversa quando o resultado é incerto.

A proposta é criada com todos os itens na mesma operação. Ao enviar, o
Helena confere a revisão aberta no editor. Se uma segunda janela tentar
enviar a mesma proposta, a tela pede para conferir a revisão atual. Se o
canal perder a resposta, consulte a conversa antes de tentar outro envio.

A verificação em duas etapas preserva a tela interna de origem. Enquanto
o sistema valida o acesso, um segundo clique não repete o pedido.

Ao recarregar a mesma aba, a tela lembra que havia uma operação pendente
e pede para conferir o resultado. Quando o navegador bloqueia o armazenamento,
um aviso informa que essa proteção acaba ao recarregar a página. As integrações
podem enviar `Idempotency-Key` com um UUID v4 nessas cinco criações. Reutilize
a chave e os mesmos dados para consultar uma operação dentro de 24 horas.

O fechamento exige total positivo e uma conta ativa na moeda da venda.
No lote, a tela separa os atendimentos faturados das comandas que ainda
precisam de conferência. A agenda continua exigindo confirmação humana
para registrar um atendimento concluído.

Se a sua integração lê o arquivo de dados do titular, poderá receber também
`erp_suppliers`, `erp_contracts` e `erp_deliveries` quando o módulo de operações
estiver instalado. Essas seções resumem a situação e as datas dos registros
vinculados à pessoa. Textos livres, documentos e valores ficam de fora.

## Requer atenção

Depois da atualização, faça uma nova cópia com o kit e teste a restauração em
um ambiente isolado. O backup agora leva as permissões dos objetos. O kit
confere as permissões na recuperação antes de trocar sessões e anexos.

Para uma cópia antiga sem registro de permissões, siga o procedimento de
recuperação assistida no README do kit. A opção `--legado-isolado` exige
destino vazio e isolado. O código de saída 2 indica recuperação parcial.
Mantenha o aplicativo desconectado até revisar as permissões.

Quem usa o backup diário de `public` precisa de `pg_restore` no mesmo ambiente
que `pg_dump` para ler o índice antes da publicação da cópia.
