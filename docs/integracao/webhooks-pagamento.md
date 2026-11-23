# Integração — Webhooks de Pagamento e Conciliação Automática

Guia de operação e segurança dos webhooks de pagamento configuráveis por organização em **Faturamento › Gateways de pagamento**, que convertem pagamentos confirmados em lançamento financeiro, fechamento de negócio no CRM e boas-vindas opcionais no WhatsApp.

## 1. Componentes e rotas

| Papel | Arquivo |
|---|---|
| Interface de configuração (aba Gateways) | `app/app/faturamento/_gateways-pagamento.tsx` (`AbaGatewaysPagamento`) |
| API administrativa (`GET`/`POST`/`DELETE`, `requireRole("manager")` + `requireSupportWrite`) | `app/api/v1/financeiro/payment-webhooks/route.ts` |
| Endpoint público de ingestão (`POST /api/v1/webhooks/payment/[token]`) | `app/api/v1/webhooks/payment/[token]/route.ts` |
| Validação de assinatura, normalização, idempotência e conciliação | `lib/financeiro/payment-webhooks.ts` |

## 2. Gateways suportados (`PAYMENT_GATEWAY_PROVIDERS`)

Definidos em `lib/financeiro/payment-webhooks.ts`:

- `pagseguro` (PagBank / PagSeguro)
- `asaas`
- `stripe`
- `mercadopago`
- `generic` (aceita JSON ou `application/x-www-form-urlencoded`)

## 3. Endpoint público e isolamento multi-tenant

- Rota pública: `POST /api/v1/webhooks/payment/[token]`, permitida sem sessão em `lib/auth/public-paths.ts` pelo prefixo `/^\/api\/v1\/webhooks\//`.
- A organização dona do evento é resolvida **exclusivamente** a partir de `payment_webhook_endpoints.path_token` — nenhum campo do corpo da requisição escolhe tenant.

## 4. Validação de assinatura e segredo (`verifyPaymentWebhookSignature`)

O segredo configurado para o endpoint é armazenado cifrado em `payment_webhook_endpoints.secret_encrypted` (`encryptWebhookSecret` / `decryptWebhookSecret`) e validado em tempo constante (`timingSafeEqual`):

| Gateway | Cabeçalho / mecanismo validado |
|---|---|
| `stripe` | `Stripe-Signature` (`t=...,v1=...`), HMAC-SHA256 sobre `${ts}.${rawBody}` |
| `asaas` | `asaas-access-token` com comparação exata em tempo constante |
| `pagseguro`, `mercadopago`, `generic` | Token direto (`X-Webhook-Token` ou `Authorization: Bearer <secret>`) **ou** HMAC-SHA256 em `X-Hub-Signature-256`, `X-PagBank-Signature` ou `X-Webhook-Signature` (prefixo `sha256=` opcional) |

## 5. Idempotência de recibos (`payment_webhook_receipts`)

- Antes de executar qualquer efeito colateral, o handler reserva a chave única `(organization_id, gateway_provider, external_charge_id)` em `payment_webhook_receipts`.
- Reenvios ou corridas concorrentes que esbarrem na constraint única (`23505`) respondem HTTP 200 com `{ duplicate: true }` sem duplicar lançamento, lead ou mensagem.
- Se a gravação em `financial_entries` falhar, o recibo reservado é removido (rollback) para permitir retentativa limpa pelo provedor de pagamento.

## 6. Orquestração automática após pagamento confirmado

1. **Lançamento financeiro:** cria entrada paga (`direction: "in"`) em `financial_entries` vinculada à conta (`account_id`) e ao plano de contas (`account_plan_id`) configurados no endpoint.
2. **Contato e fechamento de lead:** localiza o contato/negócio por `leadIdHint` (UUID na referência), variantes de telefone ou e-mail — criando o registro se necessário —, preenche `value_cents` quando vazio/zero e encerra o negócio como `"won"` via `encerraDemanda` (com fallback para `won_stage_id` caso um campo obrigatório impeça o fechamento padrão).
3. **Boas-vindas no WhatsApp (opcional):** quando `welcome_template` (com suporte a `{{nome}}`) e sessão WhatsApp estão configurados, o disparo respeita integralmente o gate `pre_go_live` / allowlist do canal para nunca enviar mensagem a números não autorizados em ambiente de pré-go-live.
4. **Auditoria sem PII:** registra o evento `financeiro.payment_webhook_settled` contendo apenas IDs e valores monetários.
