# Deploy e Atualização Automática no Easypanel (VPS)

Sempre que o usuário pedir para **subir, atualizar, corrigir ou verificar o sistema na VPS / Easypanel**, siga exatamente esta arquitetura nativa ativa em produção (detalhes completos em [`EASYPANEL.md`](../../EASYPANEL.md)):

## 1. Onde o sistema roda hoje (100% Nativo no Easypanel)

- **URL pública (HTTPS Let's Encrypt):** `https://helena.d9v63q.easypanel.host`
- **Projeto no Easypanel:** `helena-eliving` → Serviço Compose **`sistema`** (`helena-eliving_sistema`)
- **Diretório gerenciado pelo Easypanel na VPS:** `/etc/easypanel/projects/helena-eliving/sistema/code` (`docker-compose.easypanel.yml`)
- **Repositório Git de Deploy Automático (SSH):** `ssh://root@72.60.159.48/etc/easypanel/git/helena-eliving.git` (remote `easypanel` configurado localmente com chave SSH `~/.ssh/id_claude_helena`)
- **Gatilho de Deploy Automático:** todo `git push easypanel main` aciona automaticamente o hook `post-receive` → `POST http://127.0.0.1:3000/api/compose/deploy/<token>`, iniciando o deploy nativo no Easypanel com logs em tempo real na aba **Deployments**.
- **Banco Supabase conectado:** `vgmcbyryyvpgvodeedqp.supabase.co` (variáveis gerenciadas na aba **Environment** do serviço `sistema` no Easypanel, com `createDotEnv: true`).

## 2. Regras inegociáveis de segurança

1. **Nunca abra, leia no contexto da IA ou logue valores de `.env*`** (nem `.env.local` local, nem `.env` da VPS / Easypanel).
2. **Preserve os volumes externos:** os volumes `helena-eliving_waha-data` (sessão pareada do WhatsApp), `helena-eliving_waha-media` e `helena-eliving_estudio_data` são declarados como `external: true` em `docker-compose.easypanel.yml` para jamais serem apagados acidentalmente. Nunca execute `docker volume rm` neles.
3. **Não toque nos outros projetos da VPS:** `easypanel`, `easypanel-traefik`, `helena-automation` (`helena-gateway`, `meowcaller-service`) e `ids-app` dividem a mesma máquina em produção.
4. **Não deixe `pnpm worker` ou `pnpm dev:crons` locais ligados** enquanto a VPS estiver ativa, pois disputariam a mesma fila no banco Supabase.

## 3. Como publicar qualquer alteração (1 comando — Deploy Automático)

1. Valide localmente (`pnpm gov:verify`).
2. Se criou migration SQL, siga a tripla do `CLAUDE.md` (`supabase/migrations/` + `-- manifest:` + apêndice em `supabase/baseline.sql`) e aplique no banco antes do push.
3. Faça commit na branch `main` e envie direto para o Easypanel:

```powershell
git push easypanel main
```

4. O Easypanel constrói e atualiza os contêineres automaticamente. Ao concluir, valide:
   `curl -fsS https://helena.d9v63q.easypanel.host/api/v1/health` → HTTP `200` com `"status":"healthy"`.
