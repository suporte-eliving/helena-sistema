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

## 5. Idempotência de recibos (`payment_webhook_receipts`)

- Antes de executar qualquer efeito colateral, o handler reserva a chave única `(organization_id, gateway_provider, external_charge_id)` em `payment_webhook_receipts`.
- Reenvios ou corridas concorrentes que esbarrem na constraint única (`23505`) respondem HTTP 200 com `{ duplicate: true }` sem duplicar lançamento, lead ou mensagem.
- Se a gravação em `financial_entries` falhar, o recibo reservado é removido (rollback) para permitir retentativa limpa pelo provedor de pagamento.

## 6. Orquestração automática após pagamento confirmado

1. **Lançamento financeiro:** cria entrada paga (`direction: "in"`) em `financial_entries` vinculada à conta (`account_id`) e ao plano de contas (`account_plan_id`) configurados no endpoint.
2. **Contato e fechamento de lead:** localiza o contato/negócio por `leadIdHint` (UUID na referência), variantes de telefone ou e-mail — criando o registro se necessário —, preenche `value_cents` quando vazio/zero e encerra o negócio como `"won"` via `encerraDemanda` (com fallback para `won_stage_id` caso um campo obrigatório impeça o fechamento padrão).
3. **Boas-vindas no WhatsApp (opcional):** quando `welcome_template` (com suporte a `{{nome}}`) e sessão WhatsApp estão configurados, o disparo respeita integralmente o gate `pre_go_live` / allowlist do canal para nunca enviar mensagem a números não autorizados em ambiente de pré-go-live.
4. **Auditoria sem PII:** registra o evento `financeiro.payment_webhook_settled` contendo apenas IDs e valores monetários.
