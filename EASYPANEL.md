# Guia Oficial — Helena - eLiving no Easypanel (Deploy Automático)

Este documento descreve a instalação oficial **100% nativa dentro do Easypanel**, com deploy automático via `git push`.

---

## 1. Mapa da Instalação Ativa em Produção

| Item | Valor em Produção |
|---|---|
| **Domínio público (HTTPS)** | `https://helena.d9v63q.easypanel.host` |
| **Conexões WhatsApp (QR Code)** | `https://helena.d9v63q.easypanel.host/app/connections` |
| **Estúdio de Conteúdo** | `https://helena.d9v63q.easypanel.host/app/estudio` |
| **Healthcheck público** | `https://helena.d9v63q.easypanel.host/api/v1/health` |
| **Painel do Easypanel** | Projeto **`helena-eliving`** → Serviço Compose **`sistema`** |
| **Compose ativo** | `docker-compose.easypanel.yml` (7 serviços: `app`, `worker`, `scheduler`, `estudio`, `waha`, `redis`, `srh`) |
| **Remote Git de Deploy Automático** | `easypanel` → `ssh://root@72.60.159.48/etc/easypanel/git/helena-eliving.git` (`branch: main`) |
| **Volumes persistentes protegidos (`external: true`)** | `helena-eliving_waha-data`, `helena-eliving_waha-media`, `helena-eliving_estudio_data` |
| **Banco Supabase conectado** | `vgmcbyryyvpgvodeedqp.supabase.co` (organização `eLiving`) |

---

## 2. Como Funciona o Deploy Automático

1. Ao executar `git push easypanel main` a partir deste repositório:
   - O código é enviado via SSH para `/etc/easypanel/git/helena-eliving.git`.
   - O hook `post-receive` aciona automaticamente o webhook oficial do Easypanel (`POST /api/compose/deploy/<token>`).
   - O Easypanel sincroniza a branch `main`, grava o `.env` configurado na aba **Environment**, reconstrói apenas os serviços que mudaram (aproveitando o cache Docker BuildKit local) e reinicia os contêineres sem desconectar o WhatsApp.
2. Você pode acompanhar cada atualização em tempo real no painel do Easypanel em **Projetos → `helena-eliving` → `sistema` → Deployments**, além de gerenciar **Environment**, **Domains** e **Logs** direto pela tela do Easypanel.
3. Caso também conecte um repositório externo no GitHub no futuro, basta adicionar nos **Webhooks** do repositório GitHub (`push`) a **Deploy Webhook URL** exibida nas configurações do serviço `sistema` no Easypanel.

---

## 3. Instalação Limpa do Zero em Outra VPS com Easypanel

1. Crie os 3 volumes externos persistentes na VPS nova:
   ```bash
   docker volume create helena-eliving_waha-data
   docker volume create helena-eliving_waha-media
   docker volume create helena-eliving_estudio_data
   ```
2. Aplique `supabase/baseline.sql` no banco Supabase e configure **Site URL** e **Redirect URLs**.
3. No Easypanel, crie o projeto `helena-eliving` → **+ Service → Compose**, aponte para `docker-compose.easypanel.yml`, gere as chaves com `node scripts/gerar-env-easypanel.mjs` na aba **Environment** (marcando `Create .env file`), aponte o domínio para `Service: app | Port: 3000` e clique em **Deploy**.
