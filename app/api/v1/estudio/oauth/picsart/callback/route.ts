import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { audit } from "@/lib/audit";
import {
  cabecalhosAssinadosDoEstudio,
  CAMINHO_CALLBACK_OAUTH_PICSART,
  NOME_VINCULO_OAUTH_PICSART,
  segredoDoProxyEstudio,
  urlInternaDoEstudio,
  verificarStateOauthPicsart,
  vinculoOauthPicsartConfere,
} from "@/lib/estudio/assinatura-proxy";
import { env } from "@/lib/env";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";
import { supportCallbackWriteAllowed } from "@/lib/impersonate/support";
import { cookieSecure } from "@/lib/supabase/cookie-secure";

export const dynamic = "force-dynamic";

const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

const codeSchema = z.string().trim().min(4).max(2048);

function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function responderPaginaRetorno(params: {
  sucesso: boolean;
  titulo: string;
  detalhe: string;
  requestId: string;
}): NextResponse {
  const base = (env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const destinoEstudio = `${base}/app/estudio`;
  const corBorda = params.sucesso ? "#10b981" : "#f59e0b";
  const html =
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex">` +
    `<title>${escaparHtml(params.titulo)}</title>` +
    `<style>` +
    `body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f14;color:#f4f7fa;font-family:system-ui,-apple-system,sans-serif;padding:24px}` +
    `.card{max-width:440px;width:100%;background:#121923;border:1px solid ${corBorda};border-radius:14px;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.45)}` +
    `h1{margin:0 0 10px;font-size:18px;line-height:1.35}` +
    `p{margin:0 0 18px;font-size:14px;line-height:1.55;color:#9fb0c3}` +
    `a,button{display:inline-flex;align-items:center;justify-content:center;padding:10px 16px;border-radius:8px;border:0;background:#0284c7;color:#fff;font-weight:600;font-size:14px;cursor:pointer;text-decoration:none}` +
    `</style></head><body><main class="card">` +
    `<h1>${escaparHtml(params.titulo)}</h1>` +
    `<p>${escaparHtml(params.detalhe)}</p>` +
    `<a id="voltar" href="${escaparHtml(destinoEstudio)}">Voltar para o Estúdio</a>` +
    `</main><script>` +
    `if(window.opener&&!window.opener.closed){setTimeout(function(){window.close();},900);}` +
    `document.getElementById("voltar").addEventListener("click",function(e){e.preventDefault();if(window.opener&&!window.opener.closed){window.close();return;}location.replace(${JSON.stringify(destinoEstudio)});});` +
    `</script></body></html>`;

  const resposta = new NextResponse(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Request-Id": params.requestId,
    },
  });

  resposta.cookies.set(NOME_VINCULO_OAUTH_PICSART, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: CAMINHO_CALLBACK_OAUTH_PICSART,
    maxAge: 0,
  });

  return resposta;
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();

  if (await seEstudioDesligado(requestId)) {
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Estúdio desativado nesta instalação",
      detalhe: "Peça a quem administra o servidor para ativar o módulo antes de conectar a conta.",
      requestId,
    });
  }

  const url = new URL(req.url);
  const recusa = url.searchParams.get("error");
  if (recusa) {
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Autorização cancelada",
      detalhe: "A janela de login da Picsart foi fechada sem concluir a autorização. Você pode tentar novamente em Configurações → Integrações.",
      requestId,
    });
  }

  let segredo = "";
  try {
    segredo = segredoDoProxyEstudio();
  } catch {
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Não foi possível validar o retorno",
      detalhe: "A configuração interna de assinatura do Estúdio não está disponível.",
      requestId,
    });
  }

  const estado = verificarStateOauthPicsart(url.searchParams.get("state"), segredo);
  if (!estado) {
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Sessão de login expirada ou inválida",
      detalhe: "Inicie novamente a conexão em Configurações → Integrações no Estúdio.",
      requestId,
    });
  }

  const userIdAudit = estado.userId !== ZERO_UUID ? estado.userId : undefined;
  const vinculoCookie = req.cookies.get(NOME_VINCULO_OAUTH_PICSART)?.value;
  if (!vinculoOauthPicsartConfere(vinculoCookie, estado.flowId, segredo)) {
    void audit({
      action: "estudio.picsart_oauth_failed",
      actorUserId: userIdAudit,
      organizationId: estado.orgId,
      requestId,
      metadata: { reason: "vinculo_ausente_ou_nao_confere" },
    });
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Não foi possível confirmar o navegador de origem",
      detalhe: "Por segurança, inicie e conclua o login no mesmo navegador em que o Estúdio está aberto.",
      requestId,
    });
  }

  const parsedCode = codeSchema.safeParse(url.searchParams.get("code") ?? "");
  if (!parsedCode.success) {
    void audit({
      action: "estudio.picsart_oauth_failed",
      actorUserId: userIdAudit,
      organizationId: estado.orgId,
      requestId,
      metadata: { reason: "codigo_ausente_ou_invalido" },
    });
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Retorno incompleto da Picsart",
      detalhe: "O código de autorização não foi recebido. Tente conectar novamente.",
      requestId,
    });
  }

  if (!(await supportCallbackWriteAllowed(estado.orgId, userIdAudit))) {
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Modo somente leitura",
      detalhe: "O acompanhamento administrativo atual não permite gravar credenciais.",
      requestId,
    });
  }

  const servico = await garantirEstudioRodando();
  if (!servico.online) {
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Motor do Estúdio indisponível",
      detalhe: "O motor interno do Estúdio ainda está iniciando. Aguarde alguns segundos e tente novamente.",
      requestId,
    });
  }

  const headersInternos = cabecalhosAssinadosDoEstudio({
    orgId: estado.orgId,
    userId: estado.userId,
    role: "admin",
  });

  const respostaInterna = await fetch(
    `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace`,
    {
      method: "POST",
      headers: {
        ...headersInternos,
        "Content-Type": "application/json",
        "x-opencut-client": "integrations",
      },
      body: JSON.stringify({
        action: "picsart_oauth_complete",
        flowId: estado.flowId,
        code: parsedCode.data,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    },
  ).catch(() => null);

  const corpo = (await respostaInterna?.json().catch(() => null)) as
    | { status?: string; error?: string }
    | null;

  if (!respostaInterna || !respostaInterna.ok || corpo?.status !== "authorized") {
    void audit({
      action: "estudio.picsart_oauth_failed",
      actorUserId: userIdAudit,
      organizationId: estado.orgId,
      requestId,
      metadata: {
        reason: "troca_token_falhou",
        status_http: respostaInterna?.status ?? 0,
      },
    });
    return responderPaginaRetorno({
      sucesso: false,
      titulo: "Falha ao concluir login da Picsart",
      detalhe:
        corpo?.error ||
        "Não foi possível trocar o código de autorização pelo token de acesso.",
      requestId,
    });
  }

  void audit({
    action: "estudio.picsart_connected",
    actorUserId: userIdAudit,
    organizationId: estado.orgId,
    requestId,
    metadata: { flow_id: estado.flowId },
  });

  return responderPaginaRetorno({
    sucesso: true,
    titulo: "Conta Picsart conectada com sucesso!",
    detalhe:
      "O token OAuth já foi salvo no cofre seguro desta empresa. Esta janela fechará automaticamente.",
    requestId,
  });
}
