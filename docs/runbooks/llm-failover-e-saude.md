# Runbook — Failover Multi-provedor de LLM e Saúde Proativa de Credenciais

Documenta o comportamento em produção da costura única de chamadas de modelo (`lib/agent-engine/edge/llm/run-model-call.ts`, sobre Vercel AI SDK v7 `ai@7`), renovação automática em 401, cascata entre provedores e monitoramento proativo de credenciais.

## 1. Retry único em 401 para `openai-assinatura` (SIWC)

Implementado em `lib/ai/pontos/renovacao-da-assinatura.ts` (`chamarComRetryUnicoEm401`) e `lib/ai/credenciais/login-codex.ts` (`renovarAssinaturaNoTurno`):

- Ao receber HTTP 401 em uma chamada autenticada com `openai-assinatura`, o runtime adquire trava condicional por `updated_at` no banco e tenta renovar o `access_token` uma única vez (renovação preventiva usa `FRACAO_DA_VIDA_PARA_RENOVAR = 0.1`, mínimo de 60 s; janela máxima `JANELA_DE_RENOVACAO_MS` de 8 dias).
- Se a renovação gerar novo token, a chamada é repetida **exatamente uma vez**.
- Se o retry ainda responder 401 ou o login for recusado (`refresh_token_revoked` / `invalid_grant`), o fluxo aciona `sincronizarAvisoDaAssinatura` (aviso deduplicado na Central de Avisos) e entrega a chamada para a cascata multi-provedor.

## 2. Cascata multi-provedor (`ORDEM_CASCATA`)

Definida em `lib/agent-engine/edge/llm/run-model-call.ts`:

- **Ordem fixa:** `openai` → `openrouter` → `anthropic` → `google`.
- **Modelos de reserva (`MODELO_RESERVA_POR_PROVEDOR`):**
  - `openai`: `gpt-4o-mini`
  - `openrouter`: `openai/gpt-4o-mini`
  - `anthropic`: `claude-sonnet-4-6`
  - `google`: `gemini-2.5-flash`
- **Quando dispara failover:** erros HTTP 401/402/403/429, 5xx, falhas transitórias de rede/timeout, esgotamento de cota/crédito ou credencial inválida/expirada.
- **Quando NÃO dispara failover:** aborto explícito (`AbortError`), estouro de orçamento (`LlmBudgetExceededError`) ou erro de requisição malformada (400/404/422).

## 3. Normalização de prefixo para OpenRouter e Requesty

Em `lib/agent-engine/edge/llm/run-model-call.ts`, `normalizarModeloParaAgregador` e `escolherModeloDaReserva` protegem o formato `<vendor>/<model>` para agregadores (`AGREGADORES_COM_PREFIXO = {'openrouter', 'requesty'}`):

- Modelos nus de famílias conhecidas recebem prefixo automático: `gpt-*` / `o1` / `o3` / `o4` / `chatgpt-*` → `openai/`, `claude-*` → `anthropic/`, `gemini-*` → `google/`, `deepseek-*` → `deepseek/`.
- IDs nus desconhecidos retornam `null` — o runtime **nunca** envia modelo sem prefixo de vendor ao OpenRouter ou Requesty.
- Quando a cascata sai de um agregador para um provedor direto, o prefixo próprio é removido e o par `(provedor, modelo)` é validado por `validarParProvedorModelo` e pela lista `enabledModels` da organização.

## 4. Isolamento de `baseUrl`

- Um `decisao.baseUrl` customizado da conexão principal **nunca** é encaminhado para provedores de reserva na cascata (`!ehReserva`). Cada provedor de reserva usa apenas sua própria `cfgUsada.baseUrl` ou o endpoint nativo do SDK.
- Endpoints customizados exigem credencial própria da organização: tentar combiná-los com chave de instalação do `.env` gera `LlmEnderecoExigeChaveDaEmpresaError`.

## 5. Guarda contra duplicação de efeitos colaterais no loop de ferramentas

Em chamadas com `maxSteps > 1` (`haLacoDeFerramentas`), `observarFerramentas` e `onStepFinish` contabilizam cada ferramenta executada (`ferramentasExecutadas`):

- Se `ferramentasExecutadas > 0` quando ocorre um erro, **tanto o retry de 401 quanto a cascata de failover são abortados imediatamente**.
- Motivo: reexecutar o turno após uma ferramenta já ter enviado mensagem, criado agendamento ou gravado no banco duplicaria efeitos colaterais no mundo real.

## 6. Saúde proativa de credenciais (`/api/v1/cron/ai-credentials-health`)

Implementado em `app/api/v1/cron/ai-credentials-health/route.ts` e `lib/ai/credenciais/saude-proativa.ts`:

- **Agendamento:** a cada 4 horas em produção (`15 */4 * * *` em `docker/scheduler/entrypoint.sh`) e a cada 15 min no `scripts/dev-crons.ts`.
- Pula organizações suspensas (`idsDeOrgsParadas`).
- Renova proativamente conexões `openai-assinatura` via `lerLoginCodexRenovandoSeProxima`.
- Emite aviso antecipado quando faltam menos de 48 h para expiração (`JANELA_AVISO_ANTECIPADO_MS`), alerta crítico em falha/expiração e alerta em `validation_error` de chaves BYOK usando `dispararAlertaOperacionalParaEquipe` (`lib/escalacao/alerta-operacional-equipe.ts`).
- Para rotação de `AI_CRED_AES_KEY` e revogação de chaves BYOK, consulte [`ai-credentials-rotation.md`](ai-credentials-rotation.md).

## 7. Sinais do CRM no roteador e isolamento do Flywheel

- **UTMs em `source_metadata` no roteador (`lib/agent-engine/agent/fatos-do-crm-do-contato.ts`):** `carregarFatosDoCrmDoContato` e `extrairUtmDoMetadata` extraem `utm_content`, `utm_campaign` e `utm_source` (da raiz ou de `source_metadata.utm`, máximo de 80 caracteres por campo, sem PII) junto com funil/etapa abertos e tags (teto total de 600 caracteres, fail-open) para enriquecer a decisão do roteador de intenção.
- **Flywheel restrito a organizações operantes (`lib/agent-engine/flywheel/live.ts`):** `collectRecentTurns` filtra `public.fn_org_operante(j.organization_id)` para que organizações suspensas ou inoperantes nunca consumam tokens nos jobs de avaliação/destilação, e não fixa modelos hardcoded para respeitar os vínculos/padrões de cada organização.
