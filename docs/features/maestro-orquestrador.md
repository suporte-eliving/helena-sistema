# Maestro Orquestrador — Operação, Segurança e Memória Contínua

Guia operacional do Maestro (orquestrador multi-especialista de operações internas do CRM), acessível na interface web em `/app/ai/maestro` (`app/app/ai/maestro/page.tsx`) e por comandos de equipe no WhatsApp.

## 1. Arquitetura e regras de obediência

- **Helena (orquestradora)** coordena 8 diretorias especialistas (`esp_atendimento`, `esp_comercial`, `esp_marketing`, `esp_agenda`, `esp_financeiro`, `esp_operacoes`, `esp_configuracao`, `esp_plataforma_saas`) e especialistas de apoio definidos em `lib/maestro/specialists.ts`.
- **Regras de obediência (`lib/maestro/specialists.ts`, `lib/maestro/dag-planner.ts`, `lib/maestro/executor.ts`):**
  - Nunca inventar UUIDs, IDs ou resultados de banco — toda escrita deve se apoiar em IDs reais retornados por ferramentas MCP.
  - Nunca declarar alteração concluída sem recibo real de ferramenta mutante executada com `ok === true`.
  - Respeitar defaults da plataforma e o contexto acumulado na sessão para evitar perguntas redundantes ao operador.

## 2. Modos de execução (`classifyMaestroExecutionMode`)

Definido em `lib/maestro/specialists.ts`, o classificador escolhe o caminho mais leve compatível com o pedido:

| Modo | Quando entra | Execução |
|---|---|---|
| `instant_greeting` | Saudação pura sem pedido operacional | Resposta imediata (<10 ms, 0 tokens). |
| `direct_read` | Consulta direta somente leitura | 1 chamada LLM com subconjunto de ferramentas read-only (até 16 via `selectReadToolsForMaestroDirectQuery`). Se o turno anterior pediu campos faltantes para uma escrita, força `delegated_dag`. |
| `delegated_dag` | Escritas, pedidos multi-domínio ou tarefas compostas | Planejador gera o DAG (`lib/maestro/dag-planner.ts`) e o executor despacha ondas paralelas por ordem topológica (`computeTopologicalWaves`). |

## 3. Inspetor em 2 camadas (`lib/maestro/inspector.ts`)

1. **Camada 1 — Auditoria determinística de recibos (`runDeterministicReceiptAudit`):**
   - Exige ao menos 1 chamada de ferramenta não-leitura com `ok === true` para todo passo mutante (impedimento pré-checado sem escrita só é aceito quando houve leitura prévia bem-sucedida).
   - Passo que afirma ter alterado o banco sem recibo de escrita é reprovado com código `sem_recibo_de_banco`.
   - O **fast-path determinístico** (aprovação em 0 ms / 0 tokens) só é liberado quando a missão tem **1 único passo** (`steps.length === 1`), não exige mutação sem escrita (`chamadasEscrita.length > 0` quando mutante) **e** o pedido não é composto (`!INSTRUCAO_COMPOSTA_FAST_PATH_RE`, sem `;`, `e `, `depois`, `tambem`, listas numeradas/bullets ou vírgula seguida de verbo de ação).
2. **Camada 2 — Revisão semântica (`maestro_inspetor`):**
   - Roda **obrigatoriamente** em missões multi-passo, ordens compostas, passos com falha ou ausência de recibos.
   - Audita `tool_calls` e `agent_dialogue` usando candidatos de failover de modelo e devolve `score` (0..100), `discrepancies` e `executive_summary`.

## 4. Propagação de IDs pré-truncamento (`extracted_ids`)

Em `lib/maestro/executor.ts`, os recibos persistidos de ferramentas passam por truncamento (`truncarResultadoParaRecibo`, limite de 2.400 bytes). Para que UUIDs profundos no payload nunca se percam entre ondas do DAG:

- `extractIdsFromToolResult` extrai até 40 UUIDs propagáveis do resultado **bruto antes do truncamento** e grava em `output_data.extracted_ids`.
- Passos dependentes nas ondas seguintes recebem esses IDs explicitamente via `formatCompletedParentsContext` e `extractStepOutputIds`.

## 5. Teto de ferramentas e allowlists administrativas

- `DEFAULT_STEP_MAX_TOOLS = 24` (`lib/maestro/specialists.ts`) limita o número de ferramentas enviadas ao modelo por passo via `selectToolsForSpecialistStep`.
- `filtrarToolsElegiveisPorVersaoPublicada` (`lib/maestro/executor.ts`) respeita `maestro_disabled_tool_ids` e as ferramentas habilitadas/desabilitadas pelo administrador na versão publicada (`publishedToolIds` / `operatorToolIds`), preservando `IDS_DO_HARNESS`, `UNIVERSAL_SUPPORT_READ_TOOLS` (para especialistas não-plataforma) e ferramentas excedentes acima do teto padrão da versão (`TETO_TOOLS_POR_AGENTE = 27`). Em `direct_read`, ferramentas de módulos desligados são bloqueadas para não-`platform_admin`.
- `operadorAtendePapelDaTool` valida o papel **ao vivo** consultado em `user_organizations` (`revoked_at IS NULL`) antes de `direct_read` e `delegated_dag`; sessões `support_readonly` são bloqueadas em `verificarPlatformAdmin` e em todas as rotas de escrita do Maestro. `crm_toggle_system_function` filtra `FORA_DO_OPERADOR_CLIENT_SAFE` e cria versões com `MAX(version_number)+1` (retry em `23505` + rollback seguro).

## 6. Gate rígido `critico`, confirmação atômica, undo, retomada e hardening RLS (`9230`)

- **Gate rígido `critico` (`lib/maestro/executor.ts`):** `toolBloqueadaSemConfirmacaoCritica(toolName, step.confirmed_at)` bloqueia qualquer ferramenta catalogada com `risco === "critico"` — tanto na lista de ferramentas quanto dentro do `execute()` — enquanto `step.confirmed_at === null`, mesmo que o planejador tenha classificado o passo como não-crítico. Passos críticos pausam em `awaiting_confirmation` (`confirmation_code` padrão `"SIM"`), pausando apenas os ramos dependentes.
- **Confirmação atômica em lote (`confirmMaestroStep`):** valida todo o lote (`stepId + additionalStepIds`), adquire lock CAS em `maestro_missions` (`status = 'awaiting_confirmation'` e `locked_at IS NULL`), atualiza os steps condicionalmente com rollback completo em erro parcial e pula steps paralelos já `failed` também quando a missão está em `running` (evitando falso `claimedByOther`). Exige solicitante original ou `manager+` (`platform_admin` com `scope = 'full'` para `esp_plataforma_saas`).
- **Desfazer atômico (`undoMaestroStep`):** captura `before_snapshot` e `undo_action` (`restore_row` / `delete_row`), reserva a reversão com `UPDATE ... SET undo_status = 'undone' WHERE undo_status = 'available'` e reverte em ordem inversa filtrando `organization_id` (impede excluir contatos que já tenham mensagens).
- **Retomada resiliente (`claimAndRunPendingMaestroMissions`):** executada em ticker isolado no `workers/agent-worker/main.ts`, reclama missões em `queued`/`planning`/`running`/`reviewing` com `attempts < 3` e `locked_at IS NULL` ou expirado (>10 min) via CAS condicional em `locked_at`, reseta steps `running` sem escrita concluída para `pending`, usa `after()` em `run_sync` (`app/api/v1/ai/maestro/missions/route.ts`) e entrega recuperação no WhatsApp com dupla idempotência (`messages.metadata.maestro_mission_id` + `inspector_verdict.whatsapp_recovered_delivered_at`).
- **Hardening RLS/ACL (migration `9230`):** `INSERT`/`UPDATE`/`DELETE` de `authenticated` revogados em `maestro_missions` e `maestro_mission_steps` (escrita exclusivamente server-side via `service_role`; `SELECT` mantido sob RLS). Em `maestro_sessions`, `maestro_sessions_update` e `maestro_sessions_delete` exigem `fn_role_at_least(organization_id, 'agent')` (bloqueando `viewer`) e `WITH CHECK (user_id = auth.uid())`, impedindo sequestro de sessão de outro membro.

## 7. Streaming SIWC (`lib/maestro/provision-squad.ts`)

Para conexões `openai-assinatura` (SIWC), `runMaestroGenerateObject` (`streamObject`) e `runMaestroGenerateText` (`streamText`) operam em modo streaming com `providerOptions: { openai: { store: false } }`, omitindo `temperature` e capturando o erro original do stream via `onError` para acionamento limpo de retry/failover.

## 8. Memória contínua em 4 camadas (`lib/maestro/memory.ts`)

1. **Política organizacional:** `org_memory_pointers` / `org_memory_versions`.
2. **Entradas ativas da organização:** `org_memory_entries`.
3. **Preferências por operador:** `maestro_operator_memories`.
4. **Sessão multi-turno:** `maestro_sessions` (TTL de 12 h na web/API e 6 h no WhatsApp; janela contínua de 20 min no WhatsApp).

Na consolidação pós-missão (`consolidateMissionIntoContinuousMemory`), entradas existentes em `org_memory_entries` com `source: "manual"` (ou `"flywheel"`) **preservam sua origem original** — nunca são rebaixadas para `"agent"`, mantendo intacto o lastro de regras definidas por humanos. Novas diretrizes ensinadas por `manager+` nascem com `source: "manual"`.

## 9. Comandos WhatsApp e fast-path de aprovação de vídeos

Implementado em `lib/maestro/whatsapp-command.ts`:

- **Autorização de equipe (`agent+`):** reconhece membros ativos pelo telefone em `user_organizations.whatsapp_e164` usando `buildNormalizedPhoneVariants` (incluindo normalização do 9º dígito brasileiro) e exige `roleAtLeast(memberRole, "agent")` para `mission`, `confirm` e `undo` — membros `viewer` são bloqueados mesmo com WhatsApp cadastrado.
- **Gatilhos:** `Maestro ...`, `#maestro`, `/maestro`, confirmação (`SIM`, `CONFIRMAR` ou código customizado), `DESFAZER`, `encerrar maestro` e continuação dentro da janela ativa de 20 min.
- **Fast-path de fila de vídeos (`parseFastPathVideoQueueCommand` / `tryExecuteFastPathVideoQueueCommand`):** consultas de fila e aprovações em lote (ex.: `Maestro aprovar 3 vídeos` ou por personagem) operam direto sobre `social_video_queue` em menos de 10 s, sem custo de LLM.

## 10. Anti-dupla-execução de áudio e alertas anti-spam

- **Áudio de membro da equipe (`lib/channels/pos-entrada.ts` + `workers/media-derive-worker.ts`):** `deveAdiarAudioDeMembroDaEquipe` adia criação de lead e despacho do agente de atendimento quando um membro ativo da equipe envia áudio sem texto (retomando o fluxo caso a transcrição falhe ou volte vazia). Assim que a transcrição termina em `workers/media-derive-worker.ts`, áudios inbound (incluindo `sent_via = 'external_device'` via WAHA/Zernio, com pré-checagem de membro com `whatsapp_e164` na org) passam primeiro por `tentarComandoMaestroPorAudioTranscrito`; se atendidos pelo Maestro, o fluxo retorna imediatamente sem executar `reagirAConclusaoDeDerivacao` nem `avaliarPedidosFalados` (zero resposta duplicada do bot de cliente e zero lead falso), preservando `avaliarPedidosFalados` para áudios de terceiros.
- **Alertas operacionais anti-spam (`lib/escalacao/alerta-operacional-equipe.ts`):** `dispararAlertaOperacionalParaEquipe` deduplica avisos abertos em `agent_inbox_items` (`kind = 'other'`) por `(organization_id, title)` e só dispara WhatsApp à equipe quando `inboxCreated === true` (ou `forceWhatsapp: true`), usando envio direto fora da tabela `messages`, filtrando os próprios números de canal da organização (anti-loop) e respeitando `criarPacingDoCanal`.

## 11. Superfícies de interface e API

- Tela web: `app/app/ai/maestro/page.tsx` (`/app/ai/maestro`)
- Missões: `app/api/v1/ai/maestro/missions/route.ts`
- Confirmação de passo crítico: `app/api/v1/ai/maestro/missions/[id]/confirm/route.ts`
- Reversão (undo): `app/api/v1/ai/maestro/missions/[id]/undo/route.ts`
- Squad de especialistas: `app/api/v1/ai/maestro/squad/route.ts`
- Memória contínua: `app/api/v1/ai/maestro/memory/route.ts`
