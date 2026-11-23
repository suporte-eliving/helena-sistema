# Aprovação de Vídeos (Drive-first) — Publicação Multi-formato, Comment-to-DM e Métricas

Guia operacional do fluxo ativo de Marketing do CRM. A operação ativa de produção e publicação de vídeos utiliza **exclusivamente** o pipeline **Google Drive → `/app/aprovacao-videos`** (`app/app/aprovacao-videos/page.tsx`, acessível pelo hub `/app/marketing` em `app/app/marketing/page.tsx`). O Estúdio interno (`/app/estudio`, `app/app/estudio/page.tsx`) é opcional/legado e não faz parte da operação ativa de Marketing.

## 1. Conexão Google Drive e isolamento estrito no Maton

Implementado em `lib/video-approval/google-drive.ts`, `app/api/v1/videos/drive/connect/route.ts` e `app/api/v1/videos/drive/callback/route.ts`:

- **OAuth direto com Google Drive:**
  - Reutiliza `GOOGLE_CALENDAR_CLIENT_ID` e `GOOGLE_CALENDAR_CLIENT_SECRET`, sobrescrevendo o callback para `/api/v1/videos/drive/callback` (escopos `drive.readonly` e `userinfo.email`).
  - Protegido por `state` assinado com HMAC (`INTERNAL_SECRET`), nonce de uso único em `calendar_oauth_nonces` e cookie `SameSite=Lax` `social_drive_oauth_bind`.
  - Tokens ficam cifrados em `social_drive_sources`, com renovação proativa 5 min antes da expiração.
- **Fallback Maton com isolamento estrito por organização (`resolverTransporteDriveMaton`):**
  - Lê `marketing_provider_connections` (`provider = 'maton'`, `enabled = true`) respeitando `scope_mode = 'all'` ou `allowed_organization_ids`.
  - A descoberta automática de `connection_id` só é permitida quando a conexão Maton é **exclusiva de uma única organização** (`scope_mode = 'selected'` com exatamente 1 org igual à ativa).
  - Em conexões Maton compartilhadas, exige-se `remote_connection_id` explícito por organização em `marketing_drive_sources`; sem ele, a resolução falha fechado (`null`), eliminando risco de acesso a pastas de outro tenant.

## 2. Tabelas principais e pareamento de arquivos

Modelos e regras de grade em `lib/video-approval/types.ts` e `lib/video-approval/schedule.ts`:

- **`social_drive_sources`:** pasta raiz no Drive, limite diário (`daily_limit` de 1 a 10), horários (`publish_slots` em `HH:MM`), `timezone`, `interleave_characters`, destinos padrão (`default_targets`), destinos por personagem (`character_targets`), `default_tiktok_options`, `default_cover_timestamp_ms`, `auto_append_tracking_link` e `low_queue_alert_threshold`.
- **`social_video_queue`:**
  - Sincroniza apenas **metadados** do Drive — os arquivos `.mp4`/`.mov`/`.webm`/`.m4v` não são baixados na sincronização, apenas no momento da publicação.
  - Pareia automaticamente vídeo + legenda `.srt` + arquivo `_legenda_post.txt` pelo código-base (`extrairCodigoBaseDoArquivo`).
  - Ciclo de status: `pending_approval | approved | scheduled | publishing | published | rejected | failed`.
  - Modos de agendamento: `auto_grid`, `immediate` e `manual_schedule`, com intercalação round-robin entre personagens (`intercalarPorPersonagem`).
- **`social_publish_jobs`:** chave única `(organization_id, video_id, platform, account_id, content_type)` garantindo idempotência absoluta entre retentativas e destinos multi-formato.

## 3. Publicação multi-formato (Reels, Story, Facebook e TikTok)

Implementado em `lib/video-approval/publisher.ts` e `lib/channels/social/publicacao.ts`:

- Suporta publicação simultânea em **Instagram Reels**, **Instagram Story**, **Facebook Reels/Feed/Story** e **TikTok** (além de YouTube, LinkedIn, Threads e X).
- `publicarMidiaCanaisSociaisCrm` separa os lotes de `POST /v1/posts` para que destinos de mesma conta com formatos distintos (ex.: `instagram:reel` + `instagram:story` ou `facebook:reel` + `facebook:story`) nunca colidam por `platform:accountId`; Stories omitem legendas longas de feed.
- **Fluxo de publicação:**
  1. Claim atômico da fila (`approved | scheduled | failed` → `publishing`).
  2. Download sob demanda do Google Drive (limite de 150 MB via `MAX_SOCIAL_VIDEO_BYTES`) para o bucket privado `social-media` (fallback `whatsapp-media`), gerando URL assinada com TTL de 7.200 s.
  3. Retentativa com backoff exponencial (`[15, 30, 60]` min, até 3 tentativas) em falhas transitórias; recuperação automática de itens travados em `publishing` (>10 min) e jobs `submitted` (>=2 h).
  4. Limpeza automática do arquivo temporário no Storage após estado terminal.

## 4. Isolamento estrito de Zernio cross-tenant (`lib/channels/social/publicacao.ts`)

A resolução de credenciais e destinos Zernio nunca cruza organizações:

1. Integração própria da organização em `channel_integrations` (`readSocialIntegration`).
2. Chave da instalação (`chaveDaInstalacao`), aceitando somente perfil nomeado para a organização (`… · <orgId>`).
3. Conexão de marketing em `marketing_provider_connections` (`provider = 'zernio'`), filtrando `marketing_remote_destinations` por `organization_id = orgId` e conferindo `metadata.organization_id` (o fallback sem coluna `organization_id` só roda se a conexão for exclusiva de 1 única organização). Se nenhum perfil pertencer à organização, retorna `null` (fail-closed).

## 5. Automação Comment-to-DM (`lib/video-approval/comment-automation.ts`)

- **Regras (`social_comment_rules`):** modos `contains | exact | any`, com precedência de regras específicas por personagem sobre regras globais e interpolação de `{{tracking_url}}`, `{{link}}`, `{{nome}}`, `{{personagem}}` e `{{titulo}}`.
- **Guarda de URL segura e link ativo:** `ehUrlPublicaSegura` bloqueia `localhost`, loopback (`127.*`, `0.0.0.0`, `::1`), `.local`, credenciais embutidas na URL e esquemas não-HTTP(S). Links de rastreio em `ad_tracking_links` só são anexados (tanto em DM quanto em legendas) quando `enabled === true`.
- **Claim atômico anti-duplicação:** insere o registro em `social_comment_dispatches` **antes** de enviar DM ou resposta pública; colisões concorrentes (`23505`) são descartadas sem enviar spam.
- **Retry de falha transitória:** se tanto a DM quanto a resposta pública falharem por erro transitório (`ehErroTransitorioComentario`: HTTP 429/408/5xx, timeout ou rede), o claim é removido para que o próximo cron tente novamente sem perder o lead.
- **Circuit breaker 429:** `ehErroRateLimit429` interrompe imediatamente o restante da rodada do cron ao detectar rate limit da API.

## 6. Métricas e atribuição de leads no CRM (`lib/video-approval/metrics.ts`)

- Sincroniza `views`, `likes`, `comments`, `shares`, `saves`, `reach` e `impressions` por job em `social_publish_jobs`, usando chave composta de deduplicação (`postId::platform::accountId::contentType`) para evitar dupla contagem entre Reels e Story do mesmo vídeo.
- Faz leitura paginada de `meta_ads_click_refs` e `google_ads_click_refs` cruzando `utm_content` / UUID do `video_id` com `crm_leads` (`buscarContatosComLeadDaOrg` em lotes de 100 contatos) para contabilizar `leads_count` atribuídos a cada vídeo.

## 7. Crons de produção (`docker/scheduler/entrypoint.sh`)

Todos os 4 crons validam `autorizaCron(req)` e pulam organizações suspensas (`idsDeOrgsParadas`):

| Agenda | Timeout | Rota | Arquivo | Função |
|---|---|---|---|---|
| `*/10 * * * *` | 60 s | `/api/v1/cron/social-drive-sync` | `app/api/v1/cron/social-drive-sync/route.ts` | Sincroniza metadados do Drive, pareia `.srt` e `_legenda_post.txt`, alerta fila baixa |
| `*/2 * * * *` | 120 s | `/api/v1/cron/social-publish` | `app/api/v1/cron/social-publish/route.ts` | Publica vídeos elegíveis, recupera travados e limpa temporários |
| `*/3 * * * *` | 60 s | `/api/v1/cron/social-comments-automation` | `app/api/v1/cron/social-comments-automation/route.ts` | Executa Comment-to-DM com claim atômico e breaker 429 |
| `*/30 * * * *` | 60 s | `/api/v1/cron/social-metrics-sync` | `app/api/v1/cron/social-metrics-sync/route.ts` | Atualiza métricas por formato e atribuição de leads no CRM |
