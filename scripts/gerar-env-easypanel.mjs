#!/usr/bin/env node
/**
 * Gerador automático de variáveis de ambiente para o Easypanel (Helena - eLiving).
 *
 * Gera chaves criptográficas exclusivas (256 bits) e calcula automaticamente o
 * hash SHA-512 exigido pelo contêiner do WAHA, entregando o bloco pronto para
 * copiar e colar na aba "Environment" do serviço Compose no Easypanel.
 *
 * Uso:
 *   node scripts/gerar-env-easypanel.mjs
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const commonSh = fs.readFileSync(path.join(raiz, "hostgator-setup-kit/_common.sh"), "utf8");
const imgNsMatch = /^IMG_NS="([^"]+)"/m.exec(commonSh);
if (!imgNsMatch) {
  throw new Error("IMG_NS não encontrado em hostgator-setup-kit/_common.sh");
}
const imgNs = imgNsMatch[1];

const hex32 = () => crypto.randomBytes(32).toString("hex");
const b64_32 = () => crypto.randomBytes(32).toString("base64");

const wahaApiKey = hex32();
const wahaApiKeySha512 = crypto.createHash("sha512").update(wahaApiKey, "utf8").digest("hex");
const srhToken = hex32();

const bloco = `# =============================================================================
# Helena - eLiving — Ambiente Gerado para Colar no Easypanel
# =============================================================================

# 1) PREENCHA OS 5 CAMPOS ABAIXO COM SEU DOMÍNIO E SEU SUPABASE:
NEXT_PUBLIC_APP_URL=https://helena.seudominio.com.br
NEXT_PUBLIC_SUPABASE_URL=https://SEU-PROJETO.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=COLE_AQUI_SUA_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY=COLE_AQUI_SUA_SERVICE_ROLE_KEY
SUPABASE_DB_URL=postgresql://postgres:SUA_SENHA@db.SEU-PROJETO.supabase.co:5432/postgres

# 2) MARCA E IMAGENS (JÁ PRONTAS):
APP_NAME=Helena - eLiving
APP_LOGO_URL=/branding/helena-logo-light.png
APP_ACCENT_HEX=#0284c7
SUPPORT_EMAIL=suporte@eliving.com.br
APP_IMAGE=${imgNs}/deskcommcrm:latest
WORKER_IMAGE=${imgNs}/deskcomm-worker:latest
SCHEDULER_IMAGE=${imgNs}/deskcomm-scheduler:latest

# 3) CHAVES DE SEGURANÇA EXCLUSIVAS (GERADAS AUTOMATICAMENTE — NÃO ALTERAR O PAR WAHA):
INTERNAL_SECRET=${hex32()}
CPF_ENCRYPTION_KEY=${b64_32()}
AI_CRED_AES_KEY=${b64_32()}
WAHA_BYO_ENCRYPTION_KEY=${b64_32()}
IMPERSONATE_COOKIE_SECRET=${hex32()}
LGPD_SIGNING_KEY=${hex32()}
WAHA_API_KEY=${wahaApiKey}
WAHA_API_KEY_SHA512=${wahaApiKeySha512}
WAHA_HMAC_SECRET=${hex32()}
SRH_TOKEN=${srhToken}

# 4) OPCIONAIS (pode deixar vazio e cadastrar as chaves de IA direto na tela do sistema):
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
OPENROUTER_API_KEY=
RESEND_API_KEY=
RESEND_FROM_EMAIL=
`;

process.stdout.write(bloco);
