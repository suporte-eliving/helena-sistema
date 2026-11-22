import { randomBytes } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { origemLocalDosCabecalhos } from "@/lib/agenda/google/config";
import { emitirEstado } from "@/lib/agenda/google/estado";
import { assinarVinculo, VALIDADE_DO_VINCULO_S } from "@/lib/agenda/google/vinculo";
import { requireRole } from "@/lib/auth/require-role";
import { env } from "@/lib/env";
import { authenticatedSessionId, requireSupportWrite } from "@/lib/impersonate/support";
import { cookieSecure } from "@/lib/supabase/cookie-secure";
import {
  CAMINHO_CALLBACK_DRIVE,
  NOME_VINCULO_DRIVE,
  configuracaoOAuthDrive,
  montarUrlConsentimentoDrive,
} from "@/lib/video-approval/google-drive";

export const dynamic = "force-dynamic";

function voltarComErro(codigo: string): NextResponse {
  const base = env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  return NextResponse.redirect(new URL(`/app/aprovacao-videos?erro=${codigo}`, base));
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? undefined;
  const autorizado = await requireRole("agent", {
    requestId,
    resource: "social_drive_sources",
    allowPlatformAdmin: true,
  });
  if (!autorizado.ok) return autorizado.response;
  const { user, org } = autorizado;

  const app = await configuracaoOAuthDrive(origemLocalDosCabecalhos(req.headers) ?? undefined);
  if (!app) {
    return voltarComErro("google_nao_configurado");
  }

  const nonce = randomBytes(16).toString("base64url");

  let state: string;
  try {
    state = emitirEstado(
      {
        organizationId: org.orgId,
        userId: user.id,
        authSessionId: await authenticatedSessionId(),
      },
      { segredo: env.INTERNAL_SECRET, agora: new Date(), nonce },
    );
  } catch {
    return voltarComErro("segredo_indisponivel");
  }

  const url = montarUrlConsentimentoDrive(app, state, user.email);
  const resposta = NextResponse.redirect(url);

  resposta.cookies.set(NOME_VINCULO_DRIVE, assinarVinculo(nonce, env.INTERNAL_SECRET), {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: CAMINHO_CALLBACK_DRIVE,
    maxAge: VALIDADE_DO_VINCULO_S,
  });

  return resposta;
}
