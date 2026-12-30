# NewLauncher comercial v2 · piloto local da Helena

## O que está implementado

A base da Helena é `2f38a5310`. A contraparte é a revisão `b52d57f4c4cb4168af3c1d295ff436e4005074bf` do NewLauncher, recebida em arquivo. O vendedor opera a Helena. A revenda continua entrando no NewLauncher. A Helena mantém o contato e o negócio e confere os lançamentos que seu financeiro já registrou. O NewLauncher entrega o produto e devolve o recibo.

O piloto atende uma empresa, um funil, um comprador e uma revenda técnica por processo. Exige que o conector de TV esteja desativado nessa empresa. O acesso comercial tem token e segredo exclusivos. O envio usa apenas o endereço do servidor local configurado pelo operador. O piloto rejeita a execução em produção. Nenhuma mudança de etapa na Helena agenda uma venda v2.

## Configurar em ambiente descartável

1. Use uma instância local de desenvolvimento ou de teste da Helena, com `SUPABASE_DB_URL` em PostgreSQL no IP 127.0.0.1, porta explícita, sem parâmetros de consulta. O banco precisa da estrutura financeira da aplicação e de `20261230170000_9248_newlauncher_comercial.sql`. O esquema privado `newlauncher_sales` não é uma API para navegadores.
2. Use apenas empresa, funil e contato sintéticos, ativos e exclusivos de homologação. Cadastre a revenda técnica no Master do NewLauncher e identifique seu ID e slug. Os cadastros e permissões dos dois sistemas são independentes.
3. Disponibilize `NEWLAUNCHER_SALES_PILOT` somente no servidor e no operador local. O valor é um objeto JSON. Os campos obrigatórios estão na tabela. Não grave valores reais na documentação, linha de comando, navegador, histórico ou Git.
4. No Master, configure o mesmo ID da empresa como `company_id` e o destino local `/api/v1/webhooks/newlauncher/{token}` na porta da Helena. Ative apenas o vínculo fictício. Teste a ida e a volta. O ping do Master não tem campo version. O token identifica o canal e a assinatura autentica o corpo.
5. Não use a carteira de TV como origem de dados de venda. A tela antiga em Integrações continua sendo a do v1. O piloto comercial usa o operador de terminal e o Master. Ainda não há painel comercial novo na Helena.

| Campo | Conteúdo |
| --- | --- |
| organization, pipeline, contact | UUIDs internos da Helena |
| reseller, slug | ID técnico e slug da mesma revenda |
| token | Prefixo nl2_ seguido por 64 dígitos hexadecimais aleatórios minúsculos |
| secret | Material aleatório exclusivo em ambos os servidores, 32 a 256 caracteres |
| origin | Origem HTTP em 127.0.0.1 com porta local do NewLauncher |
| inbound, outbound | Booleanos para recebimento e envio |

## Operação deliberada

O programa `node --import tsx scripts/newlauncher-pilot.ts` executa uma ação por processo. Rode a partir da raiz da Helena com as variáveis locais acima. O uso é restrito ao operador do ambiente de desenvolvimento. Nenhum cron é instalado.

| Argumento | Efeito |
| --- | --- |
| ping | Verifica a empresa e a resposta ao ping assinado enviado ao NewLauncher |
| create | Lê da entrada padrão JSON com `terms`, `lead`, `provider` e `charge`. Reserva o pedido com a referência de cobrança esperada |
| send | Tenta uma única transição da fila. O aceite de criação agenda a pendência. Execute outra rodada para enviá-la |
| status ID | Consulta estado, revisão, tentativas e recibo |
| payment.confirmed ID | Relê e confere a baixa. Somente o pedido pendente pode entrar na fila de confirmação |
| order.cancelled ID | Aceita pedido ainda sem baixa ou recibo financeiro e sem transição em curso |
| payment.refunded ID | Exige contralançamento integral e correspondente. A entrega permanece registrada para revisão |

O campo `terms` contém os campos fixos de `order.created` sem `event`. Informe empresa, revenda, ID do pedido, moeda BRL, origem HELENA, centavos inteiros e produto. Use quantidade para CREDITS, dispositivo e tipo para LICENSE, ID de licença para LICENSE_RENEWAL ou plano, capacidade e vencimento UTC para RESELLER_PLAN. Nenhum valor dos testes é um preço aprovado.

O piloto confere o valor do negócio e cruza o recibo do provedor, o endpoint, a conta e o lançamento pago em `financial_entries`. Revalida antes de enviar. A origem admitida é o recebimento de webhook registrado como entrada manual, sem comanda. O identificador financeiro combina provedor e cobrança. O lançamento não pode ser usado por outro pedido na empresa. O piloto não recebe um booleano de conciliação do navegador e não efetua baixa, emissão fiscal ou consulta de liquidação bancária independente.

## Recuperação

As alterações de estado ficam em `newlauncher_sales.history`. A tentativa preserva corpo e ID de entrega, com nova assinatura a cada envio. Rede e 5xx permitem nova tentativa em rodada futura. A quinta falha consecutiva envia o pedido à revisão. Respostas divergentes, 4xx ou mudança na prova financeira interrompem a fila do pedido. Não crie outro pedido para contornar a revisão. Confira as referências com o financeiro e o recibo no Master.

A primeira resposta válida, HTTP ou webhook, grava o recibo. Um retorno repetido precisa conferir com o original. O webhook só confirma a gravação após o commit. O estorno integral exige conciliação e não retira créditos nem aciona o aparelho. Para interromper o piloto, encerre o operador e desative o vínculo no Master. Remova a configuração de ambiente em ambos os processos. Preserve o histórico até conferir as entregas. Não restaure uma cópia antiga por cima de novos lançamentos.

## Limites para qualquer publicação futura

Ainda são necessários catálogo aprovado, política de compensação e estorno parcial, revisão dos acessos financeiros, conta técnica de cada revenda, tela operacional na Helena, processamento supervisionado da fila, teste da instalação completa e validação em homologação HTTPS. Não use os testes locais como autorização de migração ou venda real.
