# Integração — Webhooks de Pagamento e Conciliação Automática

Guia de operação e segurança dos webhooks de pagamento configuráveis por organização em **Faturamento › Gateways de pagamento**, que convertem pagamentos confirmados em lançamento financeiro, fechamento de negócio no CRM e boas-vindas opcionais no WhatsApp.

## 1. Componentes e rotas

| Papel | Arquivo |
|---|---|
| Interface de configuração (aba Gateways) | `app/app/faturamento/_gateways-pagamento.tsx` (`AbaGatewaysPagamento`) |
| API administrativa (`GET`/`POST`/`DELETE`, `requireRole("manager")` + `requireSupportWrite`) | `app/api/v1/financeiro/payment-webhooks/route.ts` |
| Tool MCP administrativa (`crm_manage_financial_accounts_and_budgets`, `entity = "payment_webhook"`) | `lib/mcp/tools/maestro-receita-financeiro.ts` |
| Endpoint público de ingestão (`POST /api/v1/webhooks/payment/[token]`) | `app/api/v1/webhooks/payment/[token]/route.ts` |
| Validação de assinatura, normalização, idempotência e conciliação | `lib/financeiro/payment-webhooks.ts` |

## 2. Gateways suportados (`PAYMENT_GATEWAY_PROVIDERS`)

Definidos em `lib/financeiro/payment-webhooks.ts`:

- `pagseguro` (PagBank / PagSeguro)
- `asaas`
- `stripe`
- `mercadopago`
- `generic` (aceita JSON ou `application/x-www-form-urlencoded`)

## 3. Endpoint público, limites de borda e isolamento multi-tenant

- Rota pública: `POST /api/v1/webhooks/payment/[token]`, permitida sem sessão em `lib/auth/public-paths.ts` pelo prefixo `/^\/api\/v1\/webhooks\//`.
- A organização dona do evento é resolvida **exclusivamente** a partir de `payment_webhook_endpoints.path_token` — nenhum campo do corpo da requisição escolhe tenant.
- **Rate limit de borda:** `60 req/min` por `path_token` (`checkRateLimit("webhook_payment:<token>", 60, 60)`), respondendo HTTP `429` (`rate_limited`) com `Retry-After: 60`.
- **Body limit:** teto rígido de **256 KB** (`MAX_BODY_BYTES = 262_144`), verificado tanto pelo cabeçalho `Content-Length` quanto pelo tamanho real em bytes UTF-8 do corpo lido (HTTP `413 payload_too_large`).
- **Organização operante (`ehOperante`):** antes de normalizar ou gerar qualquer efeito colateral, verifica `organizations.status`; organizações suspensas ou inativas recebem HTTP `403` (`org_suspended` / `organization_inactive`).
- **Isolamento no banco (migration `9230`):** `authenticated` teve escrita revogada em `payment_webhook_endpoints` e `payment_webhook_receipts` e `REVOKE SELECT` nas colunas sensíveis `path_token` e `secret_encrypted` (acesso exclusivamente server-side via `service_role`).

## 4. Validação de assinatura, cifra fail-closed e anti-IDOR nas FKs

O segredo configurado para o endpoint é armazenado cifrado em `payment_webhook_endpoints.secret_encrypted` (`encryptWebhookSecret` / `decryptWebhookSecret`) e validado em tempo constante (`timingSafeEqual`):

- **Fail-closed na validação (`401`):** quando `secret_encrypted` está definido e `decryptWebhookSecret` falha ao decifrar (ex.: chave indisponível ou corrompida), o webhook é recusado em modo **fail-closed** com HTTP `401` (`secret_decrypt_failed`), registrando erro estruturado e auditoria `webhook.inbound_invalid_signature` — nunca aceita a entrega sem verificar HMAC/token.
- **Fail-closed na gravação do segredo (`422`):** ao cadastrar/atualizar um segredo não vazio em `POST /api/v1/financeiro/payment-webhooks` (HTTP `422 encryption_unavailable`) ou via tool MCP `crm_manage_financial_accounts_and_budgets` (`entity: "payment_webhook"`), uma falha em `encryptWebhookSecret` aborta a gravação sem persistir segredo ausente nem em texto plano.
- **Anti-IDOR das 4 FKs (rota HTTP e tool MCP):** tanto `POST /api/v1/financeiro/payment-webhooks` (HTTP `422`) quanto `crm_manage_financial_accounts_and_budgets` (`entity: "payment_webhook"`) validam em paralelo que todas as 4 referências pertencem à organização ativa:
  1. `account_id` em `financial_accounts` (`organization_id = orgId`);
  2. `account_plan_id` (quando informado) em `account_plans` (`organization_id = orgId`);
  3. `pipeline_id` (quando informado) em `crm_pipelines` (`organization_id = orgId`);
  4. `won_stage_id` (quando informado) em `crm_stages` (`organization_id = orgId`), exigindo ainda que `crm_stages.pipeline_id` coincida com o `pipeline_id` efetivo quando ambos estiverem definidos.

| Gateway | Cabeçalho / mecanismo validado |
|---|---|
| `stripe` | `Stripe-Signature` (`t=...,v1=...`), HMAC-SHA256 sobre `${ts}.${rawBody}` |
| `asaas` | `asaas-access-token` com comparação exata em tempo constante |
| `pagseguro`, `mercadopago`, `generic` | Token direto (`X-Webhook-Token` ou `Authorization: Bearer <secret>`) **ou** HMAC-SHA256 em `X-Hub-Signature-256`, `X-PagBank-Signature` ou `X-Webhook-Signature` (prefixo `sha256=` opcional) |

## 5. Antes de ativar ou atualizar

1. Confira a empresa, a conta ativa, a moeda e o plano de entrada, se houver. Em **Faturamento › Gateways de pagamento**, confirme também as opções de boas-vindas. A edição por POST com identificador preserva as opções omitidas. Para limpar uma referência opcional, envie o campo com `null`. Texto vazio é aceito para desativar o conteúdo de boas-vindas.
2. No Asaas, habilite a notificação de recebimento. No fluxo assíncrono da Stripe, envie a confirmação final do checkout ou o sucesso do PaymentIntent. Confira quais famílias de eventos foram usadas anteriormente na mesma empresa.
3. Em instalações que já recebiam vários tipos da Stripe, confira no extrato os pagamentos históricos cadastrados por sessão, fatura ou cobrança antes de ativar. Uma notificação que informe apenas o PaymentIntent não permite reconstruir uma relação antiga ausente. Evite reprocessar esse histórico sem conferência. A atualização não reescreve recibos.
4. No checkout genérico, envie um identificador de cobrança estável, o valor, a confirmação explícita e de preferência a moeda. Confira a assinatura com dados fictícios em homologação antes de aceitar notificações reais.

Exemplo genérico para conferência do formato, sem dados de acesso.

```json
{"id":"exemplo-local-01","status":"paid","amount_cents":9900,"currency":"BRL"}
```

### Critério de baixa por provedor

| Provedor | Quando o Helena registra a entrada |
|---|---|
| PagBank / PagSeguro | Aceita `PAID` e os estados legados de pagamento e disponibilidade, inclusive 3 e 4. `AUTHORIZED` sozinho não comprova captura. Usa BRL e considera o montante pago quando o resumo o informa. [Estados de webhook](https://developer.pagbank.com.br/reference/webhooks), [objeto Charge](https://developer.pagbank.com.br/reference/objeto-charge) e [tabela de estados anterior](https://developer.pagbank.com.br/v1.0/reference/pagamento-recorrente-tabelas-de-status-e-erros). |
| Asaas | `PAYMENT_CONFIRMED` identifica pagamento do cliente ainda sem crédito. Aguarda `PAYMENT_RECEIVED` ou estado `RECEIVED` coerente. Não registra a confirmação manual em dinheiro como crédito no saldo do provedor. Usa BRL. [Eventos de cobrança](https://docs.asaas.com/docs/webhook-para-cobrancas), [recebimento em dinheiro](https://docs.asaas.com/reference/confirmar-recebimento-em-dinheiro) e [moeda aceita](https://central.ajuda.asaas.com/hc/pt-br/articles/31974412639131-Quais-moedas-s%C3%A3o-aceitas-no-recebimento-de-cobran%C3%A7as). |
| Stripe | No checkout concluído, exige `payment_status=paid`. Um método assíncrono pode confirmar depois por `checkout.session.async_payment_succeeded`. Também reconhece `payment_intent.succeeded` e `invoice.paid`, sujeito à confirmação de vínculo e valor abaixo. Informe `currency`. [Checkout Session](https://docs.stripe.com/api/checkout/sessions/object), [tipos de eventos](https://docs.stripe.com/api/events/types) e [unidades monetárias](https://docs.stripe.com/currencies). |
| Mercado Pago | Para um pagamento aprovado ou creditado, envie o objeto de pagamento com seu identificador, valor e `currency_id`. Um aviso contendo apenas o ID não comprova o valor pago. O Helena não consulta a conta externa para completar o documento. [Objeto de pagamento](https://www.mercadopago.com.br/developers/pt/reference/online-payments/checkout-api-payments/get-payment/get). |
| Genérico | Aceita `status` ou `event` com `paid`, `approved`, `confirmed`, `succeeded`, `pago` ou `payment.paid`. Sem estado explícito o documento é recusado. Se faltar `currency` ou `currency_id`, vale a moeda da conta indicada pelo gestor. |

Não há conversão cambial. O registro exige moeda suportada pela aplicação e compatível com a conta. O valor da entrada representa o recebimento informado conforme o contrato do provedor. O processamento não equivale à conferência de taxas, repasses bancários, estornos ou chargebacks.

### Como identificar o mesmo pagamento da Stripe

Para uma cobrança nova, a chave técnica é o identificador explícito do PaymentIntent. O Helena reconhece esse campo também em uma sessão ou fatura, inclusive pelo [formato anterior da fatura](https://docs.stripe.com/api/invoices/object?api-version=2024-06-20). O [modelo de pagamentos múltiplos](https://docs.stripe.com/changelog/basil/2025-03-31/add-support-for-multiple-partial-payments-on-invoices) admite que mais de uma fatura compartilhe uma intenção. Para creditar por essa lista exige-se uma única quitação integral, lista completa e referência expandida que confirme o mesmo total e moeda. [Campos do InvoicePayment](https://docs.stripe.com/api/invoice-payment/object) e [campos do PaymentIntent](https://docs.stripe.com/api/payment_intents/object).

Se a resposta incluir apenas o ID sem a expansão necessária, a baixa pode ser feita pela notificação definitiva do próprio PaymentIntent. O histórico só é reconhecido pelos identificadores explícitos recebidos. Divergência entre dois recibos, falta de vínculo inequívoco ou fatura paga fora da Stripe exigem conferência. Não use coincidência de nome, valor, data ou pessoa para unir pagamentos.

## 6. Recibo e conferência no caixa

- A reserva é única por empresa, provedor e identificador da cobrança. Um evento que ainda aguarda crédito não cria reserva. Um retorno de evento ignorado não é confirmação de caixa.
- Reenvio confirmado retorna HTTP 200 com `duplicate: true` e os dados do resultado anterior apenas quando o lançamento da empresa comprova entrada paga na conta, no valor e na moeda correspondentes. Não há novo lançamento nem repetição de boas-vindas. Uma conta posteriormente inativada não apaga esse histórico.
- Se a solicitação atual divergir do registro ou faltar vínculo inequívoco, o retorno pode ser 409. Se houver uma reserva sem comprovação da entrada ou uma resposta incerta, pode ser 503. O painel exibe **Aguardando conferência no caixa** para uma reserva sem vínculo.
- Confira o extrato do provedor e os lançamentos existentes da mesma empresa. Evite cobrar novamente ou criar uma baixa manual enquanto o resultado estiver incerto. A reserva permanece protegida mesmo em caso de perda da resposta. Uma pessoa autorizada precisa revisar as divergências. Não apague recibos para forçar outra tentativa.
- A reserva só é retirada automaticamente se o próprio banco rejeitar o INSERT de forma comprovada e ela continuar sem vínculo na mesma empresa, endpoint e identificador de reserva. Uma violação de unicidade, resposta genérica ou falha de transporte não autoriza a retirada. [Transações do PostgREST](https://docs.postgrest.org/en/stable/references/transactions.html), [códigos HTTP do PostgREST](https://docs.postgrest.org/en/stable/references/errors.html) e [SQLSTATE do PostgreSQL](https://www.postgresql.org/docs/17/errcodes-appendix.html).
- Reserva, lançamento, atualização de CRM, comunicação opcional e vinculação são operações separadas. Se houver interrupção após a entrada, o caixa pode já ter sido afetado mesmo com a reserva sem vínculo. Os eventos `financeiro.payment_webhook_pending` e `financeiro.payment_webhook_settled` ajudam a investigar, sem guardar valores de assinatura, identificadores livres da cobrança, descrição ou conteúdo da mensagem no registro de auditoria. A ausência de evento de auditoria não comprova que a operação deixou de ocorrer.

## 7. Orquestração automática após pagamento confirmado

1. **Lançamento financeiro:** cria entrada paga (`direction: "in"`) em `financial_entries` vinculada à conta (`account_id`) e ao plano de contas (`account_plan_id`) configurados no endpoint.
2. **Contato e fechamento do negócio.** O sistema busca o negócio da empresa pela referência explícita (`leadIdHint`) ou procura uma oportunidade aberta para o contato identificado por telefone ou e-mail. Na ausência de uma oportunidade, pode criar o negócio em uma etapa aberta quando o funil e a etapa de ganho estiverem configurados. A confirmação exige compatibilidade de empresa, contato, funil, etapa, valor e moeda. A rotina `encerraDemanda` verifica os campos obrigatórios. A configuração de `won_stage_id` não permite ignorar essas exigências.

   Se a identificação for ambígua, os dados divergirem, faltar um campo obrigatório ou o funil abrir uma comanda no ganho, confira o negócio no CRM. Faça a mesma conferência se já existir uma comanda vinculada ao ganho. A entrada paga permanece no caixa. Não cobre novamente nem registre outra entrada para corrigir o vínculo.

   A partir da migração 9246, quando a baixa gera um ganho automático, o banco vincula o recibo ao evento de ganho na mesma transação. Ao processar esse evento, a fila não abre outra comanda, mesmo se a opção do funil tiver sido ativada depois. Confira as baixas anteriores à migração que ainda aguardam processamento. Se o negócio for reaberto, um novo ganho manual continua seguindo a regra atual do funil.
3. **Boas-vindas no WhatsApp (opcional)**. Antes de abrir a conversa, o Helena confere o contato da empresa, o telefone informado e a disponibilidade do canal. A abertura deve ser explícita. Em pré-lançamento, exige o número na lista de teste válida. Sem confirmação desses critérios, a mensagem é bloqueada e o registro de pagamento é preservado.
4. **Auditoria sem PII:** registra o evento `financeiro.payment_webhook_settled` contendo apenas IDs e valores monetários.

### Como interpretar as boas-vindas

**Enviada** representa a confirmação registrada pelo canal. A informação não comprova que o destinatário leu a mensagem. **Envio não confirmado** também pode aparecer quando o envio não foi solicitado, foi bloqueado ou continua na fila. Confira a conversa antes de decidir qualquer ação. A repetição de um aviso de pagamento não dispara novas boas-vindas.

Na auditoria dos novos avisos, o campo `welcome_status` diferencia a ausência de solicitação, o bloqueio preventivo, a fila, o processamento, o envio confirmado, a entrega, a leitura e a falha ou dúvida no retorno. Registros anteriores preservam o indicador original. O recibo financeiro pode estar confirmado mesmo quando não houve envio.
