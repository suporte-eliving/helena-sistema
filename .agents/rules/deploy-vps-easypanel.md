# Deploy e Atualização Nativa no Easypanel (VPS de Produção)

Sempre que o usuário pedir para **subir, atualizar, corrigir ou verificar o sistema na VPS / Easypanel**, use **exclusivamente a estrutura 100% nativa do Easypanel** já ativa em produção (detalhes completos em [`EASYPANEL.md`](../../EASYPANEL.md)):

## 1. Onde o sistema roda (100% nativo no Easypanel, sem pilhas paralelas)

- **URL pública principal (HTTPS Let's Encrypt):** `https://helena.d9v63q.easypanel.host` (e `https://helena-automation-painel-helena.d9v63q.easypanel.host`)
- **Painel Easypanel:** `http://72.60.159.48:3000` → Projeto **`helena-automation`**
- **Servidor VPS:** `root@72.60.159.48` (chave SSH local: `~/.ssh/id_claude_helena`)
- **Repositório Git integrado ao Easypanel (`remote easypanel`):** `ssh://root@72.60.159.48/etc/easypanel/git/helena-eliving.git` (`file:///etc/easypanel/git/helena-eliving.git` dentro do Easypanel, branch `main`)
- **Serviços App nativos de `Helena - eLiving` dentro do projeto `helena-automation`:**
  1. `painel-helena` — Painel Next.js principal (`Dockerfile`, porta `3000`, Gatilho `https://<EASYPANEL_HOST>/api/deploy/<EASYPANEL_DEPLOY_TOKEN>` — nunca commitar o token real; rotacionar no painel do Easypanel e usar apenas via HTTPS ou variável de ambiente local)
  2. `helena-worker` — Motor de IA e filas (`Dockerfile.worker`)
  3. `helena-estudio` *(opcional/legado)* — Estúdio de Conteúdo (`Dockerfile.estudio`, porta interna `3030`, volume nativo `data` → `/data`); não faz parte do fluxo ativo de Marketing, que opera **Drive-first** em `/app/aprovacao-videos` via `painel-helena` + `helena-scheduler`
  4. `helena-scheduler` — Agendador de crons (`Dockerfile.scheduler`, `SCHEDULER_APP_ORIGIN=http://painel-helena:3000`)
  5. `helena-waha` — WhatsApp WAHA (`devlikeapro/waha:latest-2026.7.2`, volumes nativos `sessions` → `/app/.sessions` e `media` → `/app/.media`)
  6. `helena-redis` — Redis (`redis:7-alpine`)
  7. `helena-srh` — Serverless Redis HTTP (`hiett/serverless-redis-http:latest`, `redis://helena-redis:6379`)

## 2. Regras inegociáveis de integridade e segurança

1. **Proibido "burlar" o Easypanel:** nunca suba contêineres avulsos com `docker compose` em `/opt/...` por fora do Easypanel nem coloque servidores proxy/ponte falsos em `painel-helena`. Todo build, variável de ambiente, domínio, métrica de CPU/RAM e log pertence aos serviços reais do Easypanel em `helena-automation`.
2. **Nunca abra, leia no contexto da IA, logue ou commite valores de `.env*`**, da aba **Ambiente** ou tokens reais de **Gatilho de Implantação** (`/api/deploy/<EASYPANEL_DEPLOY_TOKEN>`). O token real nunca deve ser commitado no Git — rotacione-o no painel do Easypanel em caso de exposição e utilize-o somente via HTTPS ou variável de ambiente local.
3. **Preserve os volumes nativos do WhatsApp e do Estúdio:** nunca apague `/etc/easypanel/projects/helena-automation/helena-waha/volumes/` (guarda a sessão pareada do WhatsApp) nem `/etc/easypanel/projects/helena-automation/helena-estudio/volumes/data` (mesmo sendo o Estúdio opcional/legado).
4. **Não toque nos demais serviços/projetos da VPS:** `helena-gateway`, `meowcaller-service`, `igreen-portal2` (no mesmo projeto `helena-automation`) e todo o projeto `ids-app` são sistemas irmãos em produção.
5. **Se substituir `data.mdb` do Easypanel em manutenção avançada:** nunca troque o arquivo com o serviço `easypanel` rodando (isso deixa o processo Node segurando um inode deletado). Sempre escale `easypanel=0`, atualize e escale `easypanel=1`.

## 3. Como publicar uma alteração de código no Easypanel

1. Valide localmente (`pnpm typecheck`, `pnpm lint`, testes pertinentes).
2. Se houver migration SQL, siga a tripla do `CLAUDE.md` (`supabase/migrations/` + `-- manifest:` + apêndice em `supabase/baseline.sql`) e aplique no banco Supabase antes de subir o código.
3. Faça commit na branch e envie para o Git oficial do Easypanel:
   ```powershell
   $env:GIT_SSH_COMMAND = "ssh -i `"$HOME\.ssh\id_claude_helena`" -o BatchMode=yes -o StrictHostKeyChecking=no"
   git push easypanel HEAD:main
   ```
   O hook `post-receive` dispara automaticamente os Gatilhos Oficiais de Implantação (`/api/deploy/<token>`) de `painel-helena`, `helena-worker`, `helena-estudio` e `helena-scheduler` no Easypanel (ou você pode clicar diretamente no botão **Implantar** no painel do Easypanel).
4. Confirme a saúde real ao final: `curl -fsS https://helena.d9v63q.easypanel.host/api/v1/health` deve responder HTTP `200` com `"status":"healthy"`.
