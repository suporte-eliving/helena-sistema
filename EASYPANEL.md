# Guia Oficial — Helena - eLiving Nativo no Easypanel

Este documento descreve a arquitetura **100% nativa no Easypanel** em produção na VPS (`72.60.159.48`), sem contêineres paralelos por fora nem redirecionadores improvisados.

---

## 1. Mapa Real em Produção (`helena-automation`)

| Item | Valor em Produção |
|---|---|
| **Domínio público principal (HTTPS)** | `https://helena.d9v63q.easypanel.host` |
| **Domínio automático do card** | `https://helena-automation-painel-helena.d9v63q.easypanel.host` |
| **Conexões WhatsApp (QR Code)** | `https://helena.d9v63q.easypanel.host/app/connections` |
| **Aprovação de Vídeos (Marketing ativo · Drive-first)** | `https://helena.d9v63q.easypanel.host/app/aprovacao-videos` |
| **Estúdio de Conteúdo (opcional/legado)** | `https://helena.d9v63q.easypanel.host/app/estudio` |
| **Healthcheck público** | `https://helena.d9v63q.easypanel.host/api/v1/health` |
| **Painel Easypanel** | `http://72.60.159.48:3000` → Projeto **`helena-automation`** |
| **Servidor VPS / SSH** | `root@72.60.159.48` (chave local `C:\Users\plata\.ssh\id_claude_helena`) |
| **Remote Git nativo** | `easypanel` → `ssh://root@72.60.159.48/etc/easypanel/git/helena-eliving.git` |
| **Banco Supabase conectado** | `vgmcbyryyvpgvodeedqp.supabase.co` (organização `eLiving`) |

### Os 7 Serviços Nativos dentro de `helena-automation`

Todos os serviços abaixo são serviços `App` reais gerenciados diretamente pelo Easypanel (Swarm + Traefik + BuildKit + Métricas de CPU/RAM + Logs + Ambiente + Gatilho de Implantação):

1. **`painel-helena`** — Painel Next.js principal e API REST/MCP (`Dockerfile`, porta `3000`).
   - Gatilho de Implantação: `https://<EASYPANEL_HOST>/api/deploy/<EASYPANEL_DEPLOY_TOKEN>` (ou via variável de ambiente local, ex.: `$env:EASYPANEL_DEPLOY_TOKEN`) — **nunca commite o token real no Git**; gere/rotacione o token no painel do Easypanel (`helena-automation` → `painel-helena` → **Gatilho de Implantação**) e utilize sempre HTTPS ou variável de ambiente local.
2. **`helena-worker`** — Motor 24/7 dos agentes de IA e drenagem de eventos (`Dockerfile.worker`).
3. **`helena-estudio`** *(opcional/legado)* — Estúdio de Conteúdo (`Dockerfile.estudio`, porta interna `3030`, volume `/data` em `/etc/easypanel/projects/helena-automation/helena-estudio/volumes/data`). Não faz parte do fluxo ativo de Marketing, que opera **Drive-first** em `/app/aprovacao-videos` diretamente pelo `painel-helena` + `helena-scheduler`.
4. **`helena-scheduler`** — Agendador de crons (`Dockerfile.scheduler`, chama `http://painel-helena:3000/api/v1/cron/*` via `SCHEDULER_APP_ORIGIN`).
5. **`helena-waha`** — Servidor WhatsApp WAHA (`devlikeapro/waha:latest-2026.7.2`, volumes `/app/.sessions` e `/app/.media` em `/etc/easypanel/projects/helena-automation/helena-waha/volumes/`).
6. **`helena-redis`** — Redis em memória (`redis:7-alpine`).
7. **`helena-srh`** — Ponte HTTP compatível com Upstash (`hiett/serverless-redis-http:latest`, conectada em `redis://helena-redis:6379`).

*(No mesmo projeto `helena-automation` também coexistem `helena-gateway`, `meowcaller-service` e `igreen-portal2`, além do projeto irmão `ids-app` — nunca os altere ou reinicie sem pedido explícito.)*

---

## 2. Como Atualizar o Sistema (Fluxo Oficial Nativo)

### Opção A — Pelo Git (`git push` com deploy automático no Easypanel)

```powershell
$env:GIT_SSH_COMMAND = "ssh -i `"$HOME\.ssh\id_claude_helena`" -o BatchMode=yes -o StrictHostKeyChecking=no"
git push easypanel HEAD:main
```

Ao receber o `push` na branch `main`, o hook `post-receive` em `/etc/easypanel/git/helena-eliving.git` aciona automaticamente os **Gatilhos de Implantação oficiais do Easypanel** (`/api/deploy/<EASYPANEL_DEPLOY_TOKEN>`) para `painel-helena`, `helena-worker`, `helena-estudio` e `helena-scheduler`.

### Opção B — Pelo Botão "Implantar" na Tela do Easypanel

Entre em `http://72.60.159.48:3000` → projeto **`helena-automation`** → clique em **`painel-helena`** (ou no serviço desejado) → clique no botão verde **Implantar**. O próprio Easypanel baixa o último commit de `main`, executa o build `Dockerfile` e atualiza o serviço com zero downtime, exibindo todo o log na aba **Implantações**.

---

## 3. Regras de Ouro para Agentes de IA

- **Zero burla / zero pilha paralela:** nunca crie pastas `/opt/helena-eliving` com `docker compose` por fora nem substitua `painel-helena` por proxy/ponte leve.
- **Proteção de segredos e tokens de deploy:** nunca imprima, leia no chat/logs nem commite valores de `.env*`, do campo `Ambiente` ou de Gatilhos de Implantação (`/api/deploy/<EASYPANEL_DEPLOY_TOKEN>`). O token real **nunca deve ser commitado** — rotacione-o no painel do Easypanel em caso de exposição e use-o exclusivamente por HTTPS ou variável de ambiente local.
- **Proteção dos volumes nativos (WhatsApp e Estúdio):** nunca remova `/etc/easypanel/projects/helena-automation/helena-waha/volumes/sessions` nem `/etc/easypanel/projects/helena-automation/helena-estudio/volumes/data` (mesmo sendo o Estúdio opcional/legado).
- **Verificação pós-deploy:** confirme sempre `curl -fsS https://helena.d9v63q.easypanel.host/api/v1/health` → `200 OK` (`"status":"healthy"`).
