import { NextResponse, type NextRequest } from "next/server";

import { origemLocalDosCabecalhos } from "@/lib/agenda/google/config";
import { verificarEstado } from "@/lib/agenda/google/estado";
import { trocarCodigoPorToken } from "@/lib/agenda/google/token";
import { vinculoConfere } from "@/lib/agenda/google/vinculo";
import { audit } from "@/lib/audit";
import { env } from "@/lib/env";
import { supportCallbackWriteAllowed } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { cookieSecure } from "@/lib/supabase/cookie-secure";
import {
  CAMINHO_CALLBACK_DRIVE,
  NOME_VINCULO_DRIVE,
  configuracaoOAuthDrive,
  obterEmailDaContaGoogle,
} from "@/lib/video-approval/google-drive";
import { encryptWebhookSecret } from "@/lib/webhooks/secrets";

export const dynamic = "force-dynamic";

function voltar(parametro: string): NextResponse {
  const base = env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const destino = new URL(`/app/aprovacao-videos?${parametro}`, base).toString();
  const seguro = destino
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

  const resposta = new NextResponse(
    `<!doctype html><html lang="pt-br"><head><meta charset="utf-8">` +
      `<meta name="robots" content="noindex">` +
      `<noscript><meta http-equiv="refresh" content="0;url=${seguro}"></noscript>` +
      `<title>Voltando…</title></head><body>` +
      `<p>Voltando para a aprovação de vídeos…</p>` +
      `<script>location.replace(${JSON.stringify(destino)})</script>` +
      `<noscript><p><a href="${seguro}">Continuar</a></p></noscript>` +
      `</body></html>`,
    { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
  );

  resposta.cookies.set(NOME_VINCULO_DRIVE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: CAMINHO_CALLBACK_DRIVE,
    maxAge: 0,
  });

  return resposta;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const recusa = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  const stateBruto = url.searchParams.get("state");

  if (recusa) return voltar("erro=conexao_cancelada");

  let estado: ReturnType<typeof verificarEstado> = null;
  try {
    estado = verificarEstado(stateBruto, { segredo: env.INTERNAL_SECRET, agora: new Date() });
  } catch {
    return voltar("erro=retorno_nao_verificavel");
  }
  if (!estado) {
    return voltar("erro=retorno_nao_verificavel");
  }

  const { organizationId, userId } = estado;

  const vinculo = req.cookies.get(NOME_VINCULO_DRIVE)?.value;
  if (!vinculoConfere(vinculo, estado.nonce, env.INTERNAL_SECRET)) {
    return voltar("erro=retorno_nao_verificavel");
  }

  if (!code) {
    return voltar("erro=retorno_incompleto");
  }

  const app = await configuracaoOAuthDrive(origemLocalDosCabecalhos(req.headers) ?? undefined);
  if (!app) {
    return voltar("erro=google_nao_configurado");
  }

  if (!(await supportCallbackWriteAllowed(organizationId, userId, estado.authSessionId))) {
    return voltar("erro=retorno_nao_verificavel");
  }

  const admin = createAdminClient();
  const { error: erroDoNonce } = await admin.from("calendar_oauth_nonces").insert({
    nonce: estado.nonce,
    organization_id: organizationId,
    user_id: userId,
    expira_em: new Date(estado.expiraEmMs).toISOString(),
  });
  if (erroDoNonce) {
    return voltar("erro=retorno_nao_verificavel");
  }

  const leitura = await trocarCodigoPorToken(app, code, { agora: new Date() });
  if (!leitura.ok) {
    return voltar("erro=troca_de_codigo_falhou");
  }
  const token = leitura.token;

  if (!token.refresh_token) {
    const { data: existente } = await admin
      .from("social_drive_sources")
      .select("oauth_refresh_token_encrypted")
      .eq("organization_id", organizationId)
      .maybeSingle();

    if (!existente?.oauth_refresh_token_encrypted) {
      return voltar("erro=sem_token_de_renovacao");
    }
  }

  const accessCifrado = await encryptWebhookSecret(admin, token.access_token);
  const refreshCifrado = token.refresh_token
    ? await encryptWebhookSecret(admin, token.refresh_token)
    : null;
  if (!accessCifrado || (token.refresh_token && !refreshCifrado)) {
    return voltar("erro=cifra_indisponivel");
  }

  const accountEmail = await obterEmailDaContaGoogle(token.access_token).catch(() => null);

  const { error: erroAoGravar } = await admin.from("social_drive_sources").upsert(
    {
      organization_id: organizationId,
      connected_by_user_id: userId,
      account_email: accountEmail,
      oauth_access_token_encrypted: accessCifrado,
      ...(refreshCifrado ? { oauth_refresh_token_encrypted: refreshCifrado } : {}),
      token_expires_at: token.expira_em,
      scopes: token.scope,
      status: "connected",
      last_sync_error: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "organization_id" },
  );

  if (erroAoGravar) {
    return voltar("erro=nao_consegui_guardar");
  }

  await audit({
    actorUserId: userId,
    actorAuthSessionId: estado.authSessionId,
    action: "video_approval.drive_connected",
    organizationId,
    resourceType: "social_drive_sources",
    metadata: {
      user_id: userId,
      account_email: accountEmail,
    },
  });

  return voltar("ok=drive_conectado");
}
