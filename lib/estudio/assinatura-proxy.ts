import { createHmac, timingSafeEqual } from "node:crypto";

import { env } from "@/lib/env";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface ContextoProxyEstudio {
  orgId: string;
  userId: string;
  role: string;
  orgName?: string;
  accentHex?: string;
  logoUrl?: string;
}

export function normalizarOrgIdDoEstudio(raw: string): string {
  const limpo = raw.trim().toLowerCase();
  return UUID_RE.test(limpo) ? limpo : "";
}

export function segredoDoProxyEstudio(): string {
  return (env.ESTUDIO_PROXY_SECRET.trim() || env.INTERNAL_SECRET).trim();
}

export function urlInternaDoEstudio(): string {
  const configurada = env.ESTUDIO_INTERNAL_URL.trim().replace(/\/+$/, "");
  return configurada || "http://127.0.0.1:3030";
}

export function basePublicaDeMidiaDoEstudio(): string {
  const baseApp = env.NEXT_PUBLIC_APP_URL.trim().replace(/\/+$/, "");
  return `${baseApp}/api/v1/estudio/public-media`;
}

export function calcularAssinaturaProxyEstudio(params: {
  secret: string;
  timestamp: string;
  orgId: string;
  userId?: string;
  role?: string;
}): string {
  const { secret, timestamp, orgId, userId = "", role = "" } = params;
  return createHmac("sha256", secret)
    .update(`v1:${timestamp}:${orgId}:${userId}:${role}`)
    .digest("hex");
}

export function cabecalhosAssinadosDoEstudio(
  ctx: ContextoProxyEstudio,
  nowMs = Date.now(),
  secretOverride?: string,
): Record<string, string> {
  const orgId = normalizarOrgIdDoEstudio(ctx.orgId);
  if (!orgId) {
    throw new Error("organization_id inválido para proxy do Estúdio.");
  }
  const secret = (secretOverride ?? segredoDoProxyEstudio()).trim();
  if (secret.length < 16) {
    throw new Error("Segredo interno insuficiente para assinar o proxy do Estúdio.");
  }
  const userId = ctx.userId.trim().toLowerCase();
  const role = ctx.role.trim();
  const timestamp = String(nowMs);
  const sig = calcularAssinaturaProxyEstudio({
    secret,
    timestamp,
    orgId,
    userId,
    role,
  });

  const headers: Record<string, string> = {
    "x-estudio-proxy-sig": sig,
    "x-estudio-proxy-ts": timestamp,
    "x-estudio-org-id": orgId,
    "x-estudio-user-id": userId,
    "x-estudio-role": role,
  };

  if (ctx.orgName?.trim()) {
    headers["x-estudio-org-name"] = encodeURIComponent(ctx.orgName.trim().slice(0, 60));
  }
  if (ctx.accentHex && HEX_COLOR_RE.test(ctx.accentHex.trim())) {
    headers["x-estudio-accent-hex"] = encodeURIComponent(ctx.accentHex.trim().toLowerCase());
  }
  if (ctx.logoUrl?.trim()) {
    headers["x-estudio-logo-url"] = encodeURIComponent(ctx.logoUrl.trim().slice(0, 500));
  }

  return headers;
}

export type ResultadoVerificacaoProxyEstudio =
  | {
      ok: true;
      context: {
        orgId: string;
        userId: string;
        role: string;
        orgName: string;
        accentHex: string;
        logoUrl: string;
      };
    }
  | {
      ok: false;
      reason: "missing_sig" | "no_secret" | "expired" | "invalid_org" | "bad_signature";
    };

export function verificarCabecalhosProxyEstudio(
  headers: Headers,
  secret: string,
  nowMs = Date.now(),
): ResultadoVerificacaoProxyEstudio {
  const sig = headers.get("x-estudio-proxy-sig") ?? "";
  if (!sig) return { ok: false, reason: "missing_sig" };
  if (!secret || secret.trim().length < 16) return { ok: false, reason: "no_secret" };

  const timestamp = headers.get("x-estudio-proxy-ts") ?? "";
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > 5 * 60_000) {
    return { ok: false, reason: "expired" };
  }

  const orgId = normalizarOrgIdDoEstudio(headers.get("x-estudio-org-id") ?? "");
  if (!orgId) return { ok: false, reason: "invalid_org" };

  const userId = (headers.get("x-estudio-user-id") ?? "").trim().toLowerCase();
  const role = (headers.get("x-estudio-role") ?? "").trim();
  const expected = calcularAssinaturaProxyEstudio({
    secret: secret.trim(),
    timestamp,
    orgId,
    userId,
    role,
  });

  const left = Buffer.from(sig, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return { ok: false, reason: "bad_signature" };
  }

  const decodificar = (valor: string | null) => {
    if (!valor) return "";
    try {
      return decodeURIComponent(valor);
    } catch {
      return "";
    }
  };

  return {
    ok: true,
    context: {
      orgId,
      userId,
      role,
      orgName: decodificar(headers.get("x-estudio-org-name")),
      accentHex: decodificar(headers.get("x-estudio-accent-hex")),
      logoUrl: decodificar(headers.get("x-estudio-logo-url")),
    },
  };
}

export const NOME_VINCULO_OAUTH_PICSART = "estudio_picsart_oauth";
export const CAMINHO_CALLBACK_OAUTH_PICSART = "/api/v1/estudio/oauth/picsart/callback";

export function calcularVinculoOauthPicsart(flowId: string, secret: string): string {
  return createHmac("sha256", secret.trim())
    .update(`picsart-vinculo:v1:${flowId.trim().toLowerCase()}`)
    .digest("hex");
}

export function vinculoOauthPicsartConfere(
  cookieValor: string | undefined,
  flowId: string,
  secret: string,
): boolean {
  if (!cookieValor || !secret || secret.trim().length < 16) return false;
  if (!UUID_RE.test(flowId.trim())) return false;
  const esperado = calcularVinculoOauthPicsart(flowId, secret);
  const a = Buffer.from(cookieValor.trim(), "utf8");
  const b = Buffer.from(esperado, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function assinarStateOauthPicsart(params: {
  flowId: string;
  orgId: string;
  userId: string;
  expiresAtMs: number;
  secret: string;
}): string {
  const flowId = params.flowId.trim().toLowerCase();
  const orgId = normalizarOrgIdDoEstudio(params.orgId);
  const userId = UUID_RE.test(params.userId.trim())
    ? params.userId.trim().toLowerCase()
    : "00000000-0000-0000-0000-000000000000";
  const secret = params.secret.trim();
  if (!UUID_RE.test(flowId) || !orgId || secret.length < 16) {
    throw new Error("Parâmetros inválidos para assinar state OAuth da Picsart.");
  }
  const exp = String(Math.trunc(params.expiresAtMs));
  const sig = createHmac("sha256", secret)
    .update(`picsart-oauth:v1:${flowId}:${orgId}:${userId}:${exp}`)
    .digest("hex");
  return `v1.${flowId}.${orgId}.${userId}.${exp}.${sig}`;
}

export interface EstadoOauthPicsartVerificado {
  flowId: string;
  orgId: string;
  userId: string;
  expiresAtMs: number;
}

export function verificarStateOauthPicsart(
  stateBruto: string | null | undefined,
  secret: string,
  nowMs = Date.now(),
): EstadoOauthPicsartVerificado | null {
  if (!stateBruto || !secret || secret.trim().length < 16) return null;
  const partes = stateBruto.trim().split(".");
  if (partes.length !== 6 || partes[0] !== "v1") return null;

  const [, flowIdRaw, orgIdRaw, userIdRaw, expRaw, sigRaw] = partes;
  if (!flowIdRaw || !orgIdRaw || !userIdRaw || !expRaw || !sigRaw) return null;

  const flowId = flowIdRaw.toLowerCase();
  const orgId = normalizarOrgIdDoEstudio(orgIdRaw);
  const userId = userIdRaw.toLowerCase();
  const expiresAtMs = Number(expRaw);

  if (
    !UUID_RE.test(flowId) ||
    !orgId ||
    !UUID_RE.test(userId) ||
    !Number.isFinite(expiresAtMs) ||
    !/^[0-9a-f]{64}$/.test(sigRaw)
  ) {
    return null;
  }
  if (nowMs > expiresAtMs) return null;

  const esperado = createHmac("sha256", secret.trim())
    .update(`picsart-oauth:v1:${flowId}:${orgId}:${userId}:${Math.trunc(expiresAtMs)}`)
    .digest("hex");

  const left = Buffer.from(sigRaw, "utf8");
  const right = Buffer.from(esperado, "utf8");
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;

  return { flowId, orgId, userId, expiresAtMs };
}

export function cabecalhosAssinadosPonteMcpEstudio(
  nowMs = Date.now(),
  secretOverride?: string,
): Record<string, string> {
  const secret = (secretOverride ?? segredoDoProxyEstudio()).trim();
  if (secret.length < 16) {
    throw new Error("Segredo interno insuficiente para assinar a ponte MCP do Estúdio.");
  }
  const timestamp = String(nowMs);
  const sig = createHmac("sha256", secret)
    .update(`mcp-bridge:v1:${timestamp}`)
    .digest("hex");
  return {
    "x-estudio-mcp-sig": sig,
    "x-estudio-mcp-ts": timestamp,
  };
}


