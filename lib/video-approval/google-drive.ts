import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  configuracaoDoGoogle,
  type AppDoGoogleConfigurado,
} from "@/lib/agenda/google/config";
import {
  ENDERECO_DE_CONSENTIMENTO,
  fundirTokens,
  precisaRenovar,
  type AppDoGoogle,
  type TokenDoGoogle,
} from "@/lib/agenda/google/oauth";
import { renovarToken } from "@/lib/agenda/google/token";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { MediaTooLargeError } from "@/lib/messaging/media/types";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";

import { CONFERIR_ENVIO } from "./confirmacao";
import { extrairCodigoBaseDoArquivo } from "./schedule";
import { MAX_SOCIAL_VIDEO_BYTES } from "./types";
import { REVISAR_ARQUIVO, versaoDoDrive } from "./versao-do-drive";

export const CAMINHO_CALLBACK_DRIVE = "/api/v1/videos/drive/callback";

export const ESCOPOS_DRIVE: readonly string[] = [
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
];

export const NOME_VINCULO_DRIVE = "social_drive_oauth_bind";

const DRIVE_API_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const MATON_DRIVE_FILES_URL = "https://gateway.maton.ai/google-drive/drive/v3/files";
const MATON_CTRL_CONNECTIONS_URL = "https://ctrl.maton.ai/connections";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";

export interface DriveAuthTransport {
  filesBaseUrl: string;
  headers: Record<string, string>;
  via: "oauth_direct" | "maton_gateway";
}
const FOLDER_MIME = "application/vnd.google-apps.folder";
const FOLGA_RENOVACAO_DRIVE_MS = 5 * 60_000;
const MAX_CAPTION_BYTES = 32 * 1024;
const MAX_SRT_BYTES = 64 * 1024;
const MAX_PAGINAS_DRIVE = 20;
const PAGE_SIZE_FILA_EXISTENTE = 1000;
const MAX_PAGINAS_FILA_EXISTENTE = 50;
const BATCH_UPSERT_FILA = 30;
const CONCORRENCIA_DOWNLOAD_TEXTO_DRIVE = 8;

export class VideoTooLargeError extends MediaTooLargeError {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super();
    this.name = "VideoTooLargeError";
    this.maxBytes = maxBytes;
    const limiteMb = Math.round(maxBytes / (1024 * 1024));
    this.message = `Vídeo excede o limite máximo permitido de ${limiteMb} MB (${maxBytes} bytes).`;
  }
}

const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v)$/i;
const SRT_EXT_RE = /\.srt$/i;
const TXT_EXT_RE = /\.txt$/i;

interface DriveSourceRow {
  id: string;
  organization_id: string;
  account_email: string | null;
  oauth_access_token_encrypted: string | null;
  oauth_refresh_token_encrypted: string | null;
  token_expires_at: string | null;
  scopes: string[] | null;
  root_folder_id: string | null;
  status: string;
}

interface DriveFileEntry {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  md5Checksum?: string;
  webViewLink?: string;
  thumbnailLink?: string;
}

interface ExistingQueueRow {
  last_error: string | null;
  published_at: string | null;
  id: string;
  updated_at: string;
  drive_file_id: string;
  drive_file_name?: string | null;
  drive_md5?: string | null;
  drive_web_view_link?: string | null;
  drive_thumbnail_link?: string | null;
  size_bytes?: number | string | null;
  drive_srt_file_id?: string | null;
  drive_caption_file_id?: string | null;
  character_name?: string | null;
  status: string;
  caption_instagram: string;
  caption_tiktok: string;
  srt_content: string | null;
}

interface GrupoMidiaDrive {
  characterName: string;
  video: DriveFileEntry;
  srt: DriveFileEntry | null;
  caption: DriveFileEntry | null;
}

export interface ResultadoSincronizacaoDrive {
  encontrados: number;
  inseridos: number;
  atualizados: number;
  personagens: string[];
}

export interface BufferArquivoDrive {
  buffer: Buffer;
  contentType: string;
  sizeBytes: number;
}

export interface ArquivoTemporarioDrive {
  md5: string;
  filePath: string;
  contentType: string;
  sizeBytes: number;
  cleanup: () => Promise<void>;
}

/**
 * Resolve o app OAuth do Google para o Google Drive, reutilizando a credencial
 * da instalação e sobrescrevendo `redirectUri` para o callback de vídeos.
 */
export async function configuracaoOAuthDrive(
  origemLocal?: string,
): Promise<AppDoGoogleConfigurado | null> {
  const app = await configuracaoDoGoogle(origemLocal);
  if (!app) return null;

  const base = (origemLocal?.trim() || env.NEXT_PUBLIC_APP_URL.trim()).replace(/\/+$/, "");
  return {
    clientId: app.clientId,
    clientSecret: app.clientSecret,
    redirectUri: `${base}${CAMINHO_CALLBACK_DRIVE}`,
  };
}

/**
 * Monta a URL de consentimento OAuth do Google para leitura do Google Drive.
 */
export function montarUrlConsentimentoDrive(
  app: AppDoGoogle,
  state: string,
  loginHint?: string | null,
): string {
  const clientId = app.clientId.trim();
  const redirectUri = app.redirectUri.trim();
  const stateLimpo = state.trim();

  if (!clientId) {
    throw new Error("Client ID do Google ausente para iniciar autorização do Drive.");
  }
  if (!redirectUri) {
    throw new Error("Endereço de retorno OAuth ausente para autorização do Drive.");
  }
  if (!stateLimpo) {
    throw new Error("Parâmetro state ausente para autorização do Drive.");
  }

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: ESCOPOS_DRIVE.join(" "),
    access_type: "offline",
    prompt: "consent select_account",
    include_granted_scopes: "true",
    state: stateLimpo,
  });

  const dica = loginHint?.trim();
  if (dica) {
    params.set("login_hint", dica);
  }

  return `${ENDERECO_DE_CONSENTIMENTO}?${params.toString()}`;
}

/**
 * Consulta o e-mail da conta Google autenticada pelo access token.
 */
export async function obterEmailDaContaGoogle(accessToken: string): Promise<string | null> {
  const token = accessToken.trim();
  if (!token) return null;

  try {
    const resposta = await fetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (!resposta.ok) return null;

    const bruto: unknown = await resposta.json();
    if (!bruto || typeof bruto !== "object") return null;
    const email = (bruto as Record<string, unknown>).email;
    return typeof email === "string" && email.trim() ? email.trim() : null;
  } catch (erro) {
    logger.warn("[video-approval-drive] falha ao consultar userinfo do Google", {
      error: erro instanceof Error ? erro.message : String(erro),
    });
    return null;
  }
}

/**
 * Obtém um access token válido do Google Drive para a organização, renovando
 * automaticamente quando falta menos de 5 minutos para expirar.
 */
export async function obterAccessTokenValidoDrive(
  admin: SupabaseClient,
  orgId: string,
): Promise<string> {
  const { data, error } = await admin
    .from("social_drive_sources")
    .select(
      "id, organization_id, account_email, oauth_access_token_encrypted, oauth_refresh_token_encrypted, token_expires_at, scopes, root_folder_id, status",
    )
    .eq("organization_id", orgId)
    .maybeSingle();

  if (error) {
    throw new Error(`Falha ao ler configuração do Google Drive: ${error.message}`);
  }

  const fonte = data as DriveSourceRow | null;
  if (!fonte || fonte.status === "disconnected") {
    throw new Error("Google Drive não conectado para esta organização.");
  }

  const agora = new Date();
  const accessToken = fonte.oauth_access_token_encrypted
    ? await decryptWebhookSecret(admin, fonte.oauth_access_token_encrypted)
    : null;
  const refreshToken = fonte.oauth_refresh_token_encrypted
    ? await decryptWebhookSecret(admin, fonte.oauth_refresh_token_encrypted)
    : null;

  const precisa =
    !accessToken || precisaRenovar(fonte.token_expires_at, agora, FOLGA_RENOVACAO_DRIVE_MS);

  if (!precisa && accessToken) {
    return accessToken;
  }

  if (!refreshToken) {
    await admin
      .from("social_drive_sources")
      .update({
        status: "token_expired",
        last_sync_error: "Refresh token ausente. Reconecte a conta Google.",
        updated_at: agora.toISOString(),
      })
      .eq("organization_id", orgId);
    throw new Error("Token do Google Drive expirado. Reconecte a conta Google.");
  }

  const app = await configuracaoOAuthDrive();
  if (!app) {
    throw new Error("Credenciais OAuth do Google não configuradas nesta instalação.");
  }

  const renovacao = await renovarToken(app, refreshToken, { agora });
  if (!renovacao.ok) {
    const revogado =
      renovacao.detalhe.toLowerCase().includes("invalid_grant") ||
      (renovacao.motivo === "erro_do_google" && renovacao.status === 400);

    if (revogado) {
      await admin
        .from("social_drive_sources")
        .update({
          status: "token_expired",
          last_sync_error: renovacao.detalhe,
          updated_at: agora.toISOString(),
        })
        .eq("organization_id", orgId);
    }

    throw new Error(`Falha ao renovar acesso ao Google Drive: ${renovacao.detalhe}`);
  }

  const tokenAtual: TokenDoGoogle = {
    access_token: accessToken ?? "",
    refresh_token: refreshToken,
    scope: Array.isArray(fonte.scopes) ? fonte.scopes : [...ESCOPOS_DRIVE],
    token_type: "Bearer",
    expira_em: fonte.token_expires_at ?? agora.toISOString(),
  };

  const fundido = fundirTokens(tokenAtual, renovacao.token);
  const accessCifrado = await encryptWebhookSecret(admin, fundido.access_token);
  if (!accessCifrado) {
    throw new Error("Não foi possível cifrar o novo token de acesso do Google Drive.");
  }

  const refreshCifrado = fundido.refresh_token
    ? await encryptWebhookSecret(admin, fundido.refresh_token)
    : fonte.oauth_refresh_token_encrypted;

  await admin
    .from("social_drive_sources")
    .update({
      oauth_access_token_encrypted: accessCifrado,
      oauth_refresh_token_encrypted: refreshCifrado ?? fonte.oauth_refresh_token_encrypted,
      token_expires_at: fundido.expira_em,
      scopes: fundido.scope.length > 0 ? fundido.scope : [...ESCOPOS_DRIVE],
      status: "connected",
      updated_at: agora.toISOString(),
    })
    .eq("organization_id", orgId);

  return fundido.access_token;
}

interface MarketingMatonConnectionRow {
  id: string;
  credential_encrypted: string | null;
  scope_mode: string | null;
  allowed_organization_ids: string[] | null;
}

function ehConexaoMatonExclusivaDaOrg(
  row: MarketingMatonConnectionRow,
  orgId: string,
): boolean {
  return (
    row.scope_mode === "selected" &&
    Array.isArray(row.allowed_organization_ids) &&
    row.allowed_organization_ids.length === 1 &&
    row.allowed_organization_ids[0] === orgId
  );
}

/**
 * Resolve o transporte Google Drive via conexão Maton já configurada em
 * `marketing_provider_connections` + `marketing_drive_sources`.
 */
export async function resolverTransporteDriveMaton(
  admin: SupabaseClient,
  orgId: string,
): Promise<DriveAuthTransport | null> {
  const { data: conexoes, error } = await admin
    .from("marketing_provider_connections")
    .select("id, credential_encrypted, scope_mode, allowed_organization_ids")
    .eq("provider", "maton")
    .eq("enabled", true)
    .order("updated_at", { ascending: false });

  if (error || !Array.isArray(conexoes) || conexoes.length === 0) {
    return null;
  }

  const elegiveis = (conexoes as MarketingMatonConnectionRow[]).filter((row) => {
    if (!row.credential_encrypted) return false;
    if (row.scope_mode === "all") return true;
    return Array.isArray(row.allowed_organization_ids) && row.allowed_organization_ids.includes(orgId);
  });

  const elegivel =
    elegiveis.find((row) => ehConexaoMatonExclusivaDaOrg(row, orgId)) ??
    elegiveis[0] ??
    null;

  if (!elegivel?.credential_encrypted) return null;

  const matonKey = await decryptWebhookSecret(admin, elegivel.credential_encrypted);
  if (!matonKey?.trim()) return null;

  const { data: driveSource } = await admin
    .from("marketing_drive_sources")
    .select("remote_connection_id")
    .eq("organization_id", orgId)
    .maybeSingle();

  let connectionId =
    driveSource && typeof driveSource.remote_connection_id === "string"
      ? driveSource.remote_connection_id.trim()
      : "";

  const podeAutoDescobrir = ehConexaoMatonExclusivaDaOrg(elegivel, orgId);

  if (!connectionId && podeAutoDescobrir) {
    try {
      const resp = await fetch(MATON_CTRL_CONNECTIONS_URL, {
        headers: { Authorization: `Bearer ${matonKey.trim()}` },
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
      if (resp.ok) {
        const raw: unknown = await resp.json().catch(() => null);
        const list =
          raw && typeof raw === "object" && Array.isArray((raw as { connections?: unknown }).connections)
            ? ((raw as { connections: unknown[] }).connections)
            : Array.isArray(raw)
              ? raw
              : [];
        const activeDrive = list.find(
          (item): item is { app?: string; status?: string; connection_id?: string } =>
            Boolean(item) &&
            typeof item === "object" &&
            (item as Record<string, unknown>).app === "google-drive" &&
            (item as Record<string, unknown>).status === "ACTIVE" &&
            typeof (item as Record<string, unknown>).connection_id === "string",
        );
        if (activeDrive?.connection_id) {
          connectionId = activeDrive.connection_id.trim();
        }
      }
    } catch {
      // Sem conexão descoberta no gateway; deixa o chamador reportar desconectado.
    }
  }

  if (!connectionId) {
    if (!podeAutoDescobrir) {
      logger.warn(
        "[video-approval-drive] conexao Maton compartilhada requer remote_connection_id explicito por organizacao",
        {
          orgId,
          providerConnectionId: elegivel.id,
          scopeMode: elegivel.scope_mode,
        },
      );
    }
    return null;
  }

  return {
    filesBaseUrl: MATON_DRIVE_FILES_URL,
    headers: {
      Authorization: `Bearer ${matonKey.trim()}`,
      "Maton-Connection": connectionId,
    },
    via: "maton_gateway",
  };
}

/**
 * Indica se a organização já dispõe de acesso ao Google Drive via Maton ativo.
 */
export async function temDriveConectadoViaMaton(
  admin: SupabaseClient,
  orgId: string,
): Promise<boolean> {
  try {
    return Boolean(await resolverTransporteDriveMaton(admin, orgId));
  } catch {
    return false;
  }
}

/**
 * Resolve o transporte efetivo do Google Drive: OAuth direto salvo em
 * `social_drive_sources` ou fallback transparente para a conexão Google Drive
 * ativa no Maton (`marketing_provider_connections` + `marketing_drive_sources`).
 */
export async function resolverTransporteDrive(
  admin: SupabaseClient,
  orgId: string,
): Promise<DriveAuthTransport> {
  const { data } = await admin
    .from("social_drive_sources")
    .select("status, oauth_access_token_encrypted, oauth_refresh_token_encrypted")
    .eq("organization_id", orgId)
    .maybeSingle();

  const temOAuthDireto = Boolean(
    data &&
    data.status !== "disconnected" &&
    (data.oauth_access_token_encrypted || data.oauth_refresh_token_encrypted),
  );

  if (temOAuthDireto) {
    const accessToken = await obterAccessTokenValidoDrive(admin, orgId);
    return {
      filesBaseUrl: DRIVE_API_FILES_URL,
      headers: { Authorization: `Bearer ${accessToken}` },
      via: "oauth_direct",
    };
  }

  const maton = await resolverTransporteDriveMaton(admin, orgId);
  if (maton) {
    return maton;
  }

  const accessToken = await obterAccessTokenValidoDrive(admin, orgId);
  return {
    filesBaseUrl: DRIVE_API_FILES_URL,
    headers: { Authorization: `Bearer ${accessToken}` },
    via: "oauth_direct",
  };
}

async function listarFilhosPastaDrive(
  transporte: DriveAuthTransport,
  folderId: string,
): Promise<DriveFileEntry[]> {
  const escapedId = folderId.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const arquivos: DriveFileEntry[] = [];
  let pageToken: string | undefined;

  for (let pagina = 0; pagina < MAX_PAGINAS_DRIVE; pagina += 1) {
    const params = new URLSearchParams({
      q: `'${escapedId}' in parents and trashed = false`,
      fields:
        "nextPageToken,files(id,name,mimeType,size,md5Checksum,webViewLink,thumbnailLink)",
      pageSize: "1000",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
      orderBy: "name",
    });

    if (pageToken) {
      params.set("pageToken", pageToken);
    }

    const resposta = await fetch(`${transporte.filesBaseUrl}?${params.toString()}`, {
      headers: transporte.headers,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });

    if (!resposta.ok) {
      const corpo = await resposta.text().catch(() => "");
      throw new Error(
        `Google Drive retornou HTTP ${resposta.status} ao listar pasta${corpo ? `: ${corpo.slice(0, 200)}` : "."}`,
      );
    }

    const bruto: unknown = await resposta.json();
    if (!bruto || typeof bruto !== "object") break;

    const obj = bruto as { files?: unknown; nextPageToken?: unknown };
    if (Array.isArray(obj.files)) {
      for (const item of obj.files) {
        if (!item || typeof item !== "object") continue;
        const reg = item as Record<string, unknown>;
        if (typeof reg.id !== "string" || typeof reg.name !== "string") continue;
        arquivos.push({
          id: reg.id,
          name: reg.name,
          mimeType: typeof reg.mimeType === "string" ? reg.mimeType : "",
          size: typeof reg.size === "string" ? reg.size : undefined,
          md5Checksum: typeof reg.md5Checksum === "string" ? reg.md5Checksum : undefined,
          webViewLink: typeof reg.webViewLink === "string" ? reg.webViewLink : undefined,
          thumbnailLink: typeof reg.thumbnailLink === "string" ? reg.thumbnailLink : undefined,
        });
      }
    }

    if (typeof obj.nextPageToken === "string" && obj.nextPageToken.trim()) {
      pageToken = obj.nextPageToken.trim();
    } else {
      break;
    }
  }

  return arquivos;
}

function ehVideo(arquivo: DriveFileEntry): boolean {
  return arquivo.mimeType.toLowerCase().startsWith("video/") || VIDEO_EXT_RE.test(arquivo.name);
}

function ehSrt(arquivo: DriveFileEntry): boolean {
  return SRT_EXT_RE.test(arquivo.name);
}

function ehLegendaTxt(arquivo: DriveFileEntry): boolean {
  return TXT_EXT_RE.test(arquivo.name);
}

function pontuarArquivoLegenda(name: string): number {
  const lower = name.toLowerCase();
  if (lower.includes("legenda_post") || lower.includes("legenda-post")) return 3;
  if (lower.includes("legenda") || lower.includes("caption")) return 2;
  return 1;
}

function agruparArquivosDaPasta(
  characterName: string,
  arquivos: readonly DriveFileEntry[],
): GrupoMidiaDrive[] {
  const videosPorChave = new Map<string, DriveFileEntry[]>();
  const srtsPorChave = new Map<string, DriveFileEntry>();
  const textosPorChave = new Map<string, DriveFileEntry>();

  for (const arquivo of arquivos) {
    if (arquivo.mimeType === FOLDER_MIME) continue;
    const base = extrairCodigoBaseDoArquivo(arquivo.name).toLowerCase();
    if (!base) continue;

    if (ehVideo(arquivo)) {
      const lista = videosPorChave.get(base);
      if (lista) {
        lista.push(arquivo);
      } else {
        videosPorChave.set(base, [arquivo]);
      }
    } else if (ehSrt(arquivo)) {
      if (!srtsPorChave.has(base)) {
        srtsPorChave.set(base, arquivo);
      }
    } else if (ehLegendaTxt(arquivo)) {
      const atual = textosPorChave.get(base);
      if (!atual || pontuarArquivoLegenda(arquivo.name) > pontuarArquivoLegenda(atual.name)) {
        textosPorChave.set(base, arquivo);
      }
    }
  }

  const grupos: GrupoMidiaDrive[] = [];
  for (const [chave, videos] of videosPorChave.entries()) {
    const srt = srtsPorChave.get(chave) ?? null;
    const caption = textosPorChave.get(chave) ?? null;
    for (const video of videos) {
      grupos.push({ characterName, video, srt, caption });
    }
  }

  return grupos;
}

async function lerStreamLimitado(
  resposta: Response,
  maxBytes: number,
  lancarSeExceder: boolean,
): Promise<Buffer> {
  const contentLength = Number(resposta.headers.get("content-length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    if (lancarSeExceder) {
      await resposta.body?.cancel().catch(() => undefined);
      throw new VideoTooLargeError(maxBytes);
    }
  }

  if (!resposta.body) {
    const arr = await resposta.arrayBuffer();
    if (arr.byteLength > maxBytes) {
      if (lancarSeExceder) throw new VideoTooLargeError(maxBytes);
      return Buffer.from(arr.slice(0, maxBytes));
    }
    return Buffer.from(arr);
  }

  const reader = resposta.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (total + value.byteLength > maxBytes) {
        if (lancarSeExceder) {
          await reader.cancel().catch(() => undefined);
          throw new VideoTooLargeError(maxBytes);
        }
        const restante = maxBytes - total;
        if (restante > 0) {
          chunks.push(value.subarray(0, restante));
          total += restante;
        }
        await reader.cancel().catch(() => undefined);
        break;
      }

      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

async function baixarTextoDrive(
  transporte: DriveAuthTransport,
  fileId: string,
  maxBytes: number,
): Promise<string | null> {
  try {
    const url = `${transporte.filesBaseUrl}/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
    const resposta = await fetch(url, {
      headers: transporte.headers,
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!resposta.ok) return null;

    const buf = await lerStreamLimitado(resposta, maxBytes, false);
    return buf.toString("utf8").replace(/^\uFEFF/, "").trim();
  } catch (erro) {
    logger.warn("[video-approval-drive] falha ao baixar texto auxiliar do Drive", {
      fileId,
      error: erro instanceof Error ? erro.message : String(erro),
    });
    return null;
  }
}

function derivarTitulo(legenda: string, fileName: string): string {
  const primeiraLinha = legenda
    .split(/\r?\n/)
    .map((linha) => linha.trim())
    .find((linha) => linha.length > 0);

  if (primeiraLinha) {
    return primeiraLinha.slice(0, 180);
  }

  const limpo = fileName
    .replace(/\.[^.]+$/, "")
    .replace(/[_\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return (limpo || fileName).slice(0, 180);
}

function parseSizeBytes(size?: string): number | null {
  if (!size) return null;
  const n = Number(size);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function normalizarSizeBytesExistente(size?: number | string | null): number | null {
  if (typeof size === "number") {
    return Number.isFinite(size) && size >= 0 ? Math.floor(size) : null;
  }
  if (typeof size === "string") {
    return parseSizeBytes(size);
  }
  return null;
}

function criarLimitadorConcorrencia(maxConcorrencia: number) {
  const limite = Math.max(1, Math.floor(maxConcorrencia));
  let ativos = 0;
  const fila: Array<() => void> = [];

  return async function executarLimitado<T>(fn: () => Promise<T>): Promise<T> {
    if (ativos < limite) {
      ativos += 1;
    } else {
      await new Promise<void>((resolve) => {
        fila.push(resolve);
      });
    }
    try {
      return await fn();
    } finally {
      const proximo = fila.shift();
      if (proximo) {
        proximo();
      } else {
        ativos -= 1;
      }
    }
  };
}

async function executarComConcorrencia<T, R>(
  itens: readonly T[],
  limite: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (itens.length === 0) return [];
  const resultados = new Array<R>(itens.length);
  let proximoIndice = 0;
  const qtdWorkers = Math.min(Math.max(1, Math.floor(limite)), itens.length);

  await Promise.all(
    Array.from({ length: qtdWorkers }, async () => {
      while (true) {
        const indice = proximoIndice;
        proximoIndice += 1;
        if (indice >= itens.length) break;
        resultados[indice] = await worker(itens[indice]!);
      }
    }),
  );

  return resultados;
}

// Só mude a referência depois de conferir todos os destinos. A comparação de
// status e updated_at na escrita impede tomar a vez de um publicador concorrente.
export async function podeRevisarNovaVersao(
  admin: SupabaseClient, orgId: string,
  video: Pick<ExistingQueueRow, "id" | "published_at" | "last_error">,
) {
  if (video.published_at || video.last_error?.startsWith(CONFERIR_ENVIO)) return false;
  const { data, error, count } = await admin.from("social_publish_jobs")
    .select("organization_id, video_id, status, error_message, external_post_id, permalink, published_at, submitted_at", { count: "exact" })
    .eq("organization_id", orgId)
    .eq("video_id", video.id);
  return !error && data && count === data.length && data.every((item) =>
    item.organization_id === orgId && item.video_id === video.id &&
    (item.status === "queued" || item.status === "failed") &&
    !item.submitted_at && !item.published_at && !item.external_post_id && !item.permalink &&
    !item.error_message?.startsWith(CONFERIR_ENVIO));
}

async function carregarFilaExistentePaginada(
  admin: SupabaseClient,
  orgId: string,
): Promise<ExistingQueueRow[]> {
  const todas: ExistingQueueRow[] = [];
  for (let pagina = 0; pagina < MAX_PAGINAS_FILA_EXISTENTE; pagina += 1) {
    const from = pagina * PAGE_SIZE_FILA_EXISTENTE;
    const to = from + PAGE_SIZE_FILA_EXISTENTE - 1;
    const { data, error } = await admin
      .from("social_video_queue")
      .select(
        "id, updated_at, drive_file_id, drive_file_name, drive_md5, drive_web_view_link, drive_thumbnail_link, size_bytes, drive_srt_file_id, drive_caption_file_id, character_name, status, published_at, last_error, caption_instagram, caption_tiktok, srt_content",
      )
      .eq("organization_id", orgId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);

    if (error) {
      throw new Error(`Falha ao consultar fila atual de vídeos: ${error.message}`);
    }

    const lote = (data ?? []) as ExistingQueueRow[];
    todas.push(...lote);
    if (lote.length < PAGE_SIZE_FILA_EXISTENTE) {
      break;
    }
  }
  return todas;
}

/**
 * Sincroniza a pasta configurada do Google Drive com `social_video_queue`.
 * Pareia vídeos com `.srt` e `.txt` de legenda pelo código base, baixa apenas os
 * arquivos de texto leves e preserva o status/edições de itens já existentes.
 */
export async function sincronizarPastaDrive(
  admin: SupabaseClient,
  orgId: string,
): Promise<ResultadoSincronizacaoDrive> {
  const { data: fonteData, error: fonteErr } = await admin
    .from("social_drive_sources")
    .select("id, root_folder_id, status, default_cover_timestamp_ms")
    .eq("organization_id", orgId)
    .maybeSingle();

  if (fonteErr) {
    throw new Error(`Falha ao carregar fonte do Google Drive: ${fonteErr.message}`);
  }

  const fonte = fonteData as {
    id: string;
    root_folder_id: string | null;
    status: string;
    default_cover_timestamp_ms?: number | null;
  } | null;
  if (!fonte) {
    throw new Error("Conecte sua conta Google Drive antes de sincronizar.");
  }

  const rootFolderId = fonte.root_folder_id?.trim();
  if (!rootFolderId) {
    throw new Error("Configure a pasta raiz do Google Drive antes de sincronizar.");
  }

  const agoraIso = new Date().toISOString();

  try {
    const transporte = await resolverTransporteDrive(admin, orgId);
    const itensRaiz = await listarFilhosPastaDrive(transporte, rootFolderId);

    const subpastas = itensRaiz.filter(
      (item) => item.mimeType === FOLDER_MIME && !item.name.trim().startsWith("_"),
    );
    const arquivosRaiz = itensRaiz.filter((item) => item.mimeType !== FOLDER_MIME);

    const todosGrupos: GrupoMidiaDrive[] = [];
    const personagensSet = new Set<string>();

    const gruposRaiz = agruparArquivosDaPasta("Geral", arquivosRaiz);
    if (gruposRaiz.length > 0) {
      personagensSet.add("Geral");
      todosGrupos.push(...gruposRaiz);
    }

    for (const subpasta of subpastas) {
      const nomePersonagem = subpasta.name.trim() || "Geral";
      const filhos = await listarFilhosPastaDrive(transporte, subpasta.id);
      const gruposSub = agruparArquivosDaPasta(nomePersonagem, filhos);
      if (gruposSub.length > 0) {
        personagensSet.add(nomePersonagem);
        todosGrupos.push(...gruposSub);
      }
    }

    const [existentesData, { data: trackingLinksData }] = await Promise.all([
      carregarFilaExistentePaginada(admin, orgId),
      admin
        .from("ad_tracking_links")
        .select("id, name")
        .eq("organization_id", orgId)
        .eq("enabled", true),
    ]);

    const linksAtivos = (trackingLinksData ?? []) as Array<{ id: string; name: string }>;
    const escolherTrackingLinkParaPersonagem = (charName: string): string | null => {
      if (linksAtivos.length === 0) return null;
      const norm = charName
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();
      const exato = linksAtivos.find((l) =>
        l.name
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .includes(norm),
      );
      return (exato ?? linksAtivos[0])?.id ?? null;
    };

    const coverPadraoMs =
      typeof (fonte as { default_cover_timestamp_ms?: unknown }).default_cover_timestamp_ms ===
      "number"
        ? Math.max(
            0,
            Math.round(
              (fonte as { default_cover_timestamp_ms: number }).default_cover_timestamp_ms,
            ),
          )
        : 1800;

    const existentesPorFileId = new Map<string, ExistingQueueRow>();
    for (const row of (existentesData ?? []) as ExistingQueueRow[]) {
      existentesPorFileId.set(row.drive_file_id, row);
    }

    let inseridos = 0;
    let atualizados = 0;
    const limitarDownloadTexto = criarLimitadorConcorrencia(CONCORRENCIA_DOWNLOAD_TEXTO_DRIVE);
    const baixarTextoLimitado = (fileId: string, maxBytes: number) =>
      limitarDownloadTexto(() => baixarTextoDrive(transporte, fileId, maxBytes));

    const gruposNovos: GrupoMidiaDrive[] = [];
    const gruposExistentesComAcao: Array<{
      grupo: GrupoMidiaDrive;
      existente: ExistingQueueRow;
      sizeBytes: number | null;
      captionSize: number | null;
      srtSize: number | null;
      metadadosAlterados: boolean;
      precisaBaixarLegenda: boolean;
      precisaBaixarSrt: boolean;
    }> = [];

    for (const grupo of todosGrupos) {
      const existente = existentesPorFileId.get(grupo.video.id);
      if (!existente) {
        gruposNovos.push(grupo);
        continue;
      }

      // Não mude a versão reservada para envio nem a referência do histórico.
      if (!existente.updated_at || existente.published_at || existente.status === "publishing" ||
          existente.status === "published" || existente.last_error?.startsWith(CONFERIR_ENVIO)) continue;
      const sizeBytes = parseSizeBytes(grupo.video.size);
      const captionSize = parseSizeBytes(grupo.caption?.size);
      const srtSize = parseSizeBytes(grupo.srt?.size);

      const novaVersao = versaoDoDrive(grupo.video.md5Checksum);
      const metadadosAlterados =
        (existente.drive_file_name ?? null) !== grupo.video.name ||
        (novaVersao !== null && versaoDoDrive(existente.drive_md5) !== novaVersao) ||
        (existente.drive_web_view_link ?? null) !== (grupo.video.webViewLink ?? null) ||
        (existente.drive_thumbnail_link ?? null) !== (grupo.video.thumbnailLink ?? null) ||
        normalizarSizeBytesExistente(existente.size_bytes) !== sizeBytes ||
        (existente.drive_srt_file_id ?? null) !== (grupo.srt?.id ?? null) ||
        (existente.drive_caption_file_id ?? null) !== (grupo.caption?.id ?? null);

      const precisaBaixarLegenda =
        existente.status === "pending_approval" &&
        !existente.caption_instagram.trim() &&
        !existente.caption_tiktok.trim() &&
        Boolean(grupo.caption) &&
        (captionSize === null || captionSize <= MAX_CAPTION_BYTES);

      const precisaBaixarSrt =
        existente.status === "pending_approval" &&
        !existente.srt_content &&
        Boolean(grupo.srt) &&
        (srtSize === null || srtSize <= MAX_SRT_BYTES);

      // Pula vídeos existentes completamente inalterados sem disparar UPDATE no-op.
      if (!metadadosAlterados && !precisaBaixarLegenda && !precisaBaixarSrt) {
        continue;
      }

      gruposExistentesComAcao.push({
        grupo,
        existente,
        sizeBytes,
        captionSize,
        srtSize,
        metadadosAlterados,
        precisaBaixarLegenda,
        precisaBaixarSrt,
      });
    }

    // Persiste vídeos novos incrementalmente por lote (30) com downloads .txt/.srt em concorrência limitada (<= 8).
    for (let i = 0; i < gruposNovos.length; i += BATCH_UPSERT_FILA) {
      const loteGrupos = gruposNovos.slice(i, i + BATCH_UPSERT_FILA);
      const loteRegistros = await executarComConcorrencia(
        loteGrupos,
        CONCORRENCIA_DOWNLOAD_TEXTO_DRIVE,
        async (grupo) => {
          const sizeBytes = parseSizeBytes(grupo.video.size);
          const captionSize = parseSizeBytes(grupo.caption?.size);
          const srtSize = parseSizeBytes(grupo.srt?.size);

          const [legendaBruta, srt] = await Promise.all([
            grupo.caption && (captionSize === null || captionSize <= MAX_CAPTION_BYTES)
              ? baixarTextoLimitado(grupo.caption.id, MAX_CAPTION_BYTES)
              : Promise.resolve(null),
            grupo.srt && (srtSize === null || srtSize <= MAX_SRT_BYTES)
              ? baixarTextoLimitado(grupo.srt.id, MAX_SRT_BYTES)
              : Promise.resolve(null),
          ]);
          const legenda = legendaBruta ?? "";

          return {
            organization_id: orgId,
            source_id: fonte.id,
            drive_file_id: grupo.video.id,
            drive_file_name: grupo.video.name,
            drive_md5: versaoDoDrive(grupo.video.md5Checksum),
            drive_web_view_link: grupo.video.webViewLink ?? null,
            drive_thumbnail_link: grupo.video.thumbnailLink ?? null,
            size_bytes: sizeBytes,
            drive_srt_file_id: grupo.srt?.id ?? null,
            drive_caption_file_id: grupo.caption?.id ?? null,
            character_name: grupo.characterName,
            title: derivarTitulo(legenda, grupo.video.name),
            caption_instagram: legenda.slice(0, 2200),
            caption_tiktok: legenda.slice(0, 2200),
            srt_content: srt,
            cover_timestamp_ms: coverPadraoMs,
            tracking_link_id: escolherTrackingLinkParaPersonagem(grupo.characterName),
            status: "pending_approval",
            updated_at: agoraIso,
          } as Record<string, unknown>;
        },
      );

      const { data: insertedRows, error: upsertErr } = await admin
        .from("social_video_queue")
        .upsert(loteRegistros, {
          onConflict: "organization_id,drive_file_id",
          ignoreDuplicates: true,
        })
        .select("id");

      if (upsertErr) {
        throw new Error(`Falha ao gravar novos vídeos na fila: ${upsertErr.message}`);
      }
      inseridos += insertedRows?.length ?? loteRegistros.length;
    }

    // Atualiza apenas vídeos existentes que tiveram alteração real de metadados ou preenchimento de legenda/SRT.
    await executarComConcorrencia(
      gruposExistentesComAcao,
      CONCORRENCIA_DOWNLOAD_TEXTO_DRIVE,
      async ({
        grupo,
        existente,
        sizeBytes,
        metadadosAlterados,
        precisaBaixarLegenda,
        precisaBaixarSrt,
      }) => {
        const [legenda, srt] = await Promise.all([
          precisaBaixarLegenda && grupo.caption
            ? baixarTextoLimitado(grupo.caption.id, MAX_CAPTION_BYTES)
            : Promise.resolve(null),
          precisaBaixarSrt && grupo.srt
            ? baixarTextoLimitado(grupo.srt.id, MAX_SRT_BYTES)
            : Promise.resolve(null),
        ]);

        if (!metadadosAlterados && !legenda && !srt) {
          return;
        }

        // Uma listagem incompleta não deve apagar a referência já conferida.
        const atual = versaoDoDrive(grupo.video.md5Checksum);
        const mudou = atual !== null && atual !== versaoDoDrive(existente.drive_md5);
        const revisar = mudou && ["approved", "scheduled", "failed"].includes(existente.status);
        if (revisar && !await podeRevisarNovaVersao(admin, orgId, existente)) return;
        const patch: Record<string, unknown> = {
          drive_file_name: grupo.video.name,
          ...(mudou ? { drive_md5: atual } : {}),
          ...(revisar ? {
            status: "pending_approval",
            scheduled_for: null,
            approved_at: null,
            approved_by: null,
            next_retry_at: null,
            retry_count: 0,
            last_error: REVISAR_ARQUIVO,
          } : {}),
          drive_web_view_link: grupo.video.webViewLink ?? null,
          drive_thumbnail_link: grupo.video.thumbnailLink ?? null,
          size_bytes: sizeBytes,
          drive_srt_file_id: grupo.srt?.id ?? null,
          drive_caption_file_id: grupo.caption?.id ?? null,
          updated_at: agoraIso,
        };

        if (legenda) {
          patch.caption_instagram = legenda.slice(0, 2200);
          patch.caption_tiktok = legenda.slice(0, 2200);
        }
        if (srt) {
          patch.srt_content = srt;
        }

        const { data: recibo, error: updErr } = await admin
          .from("social_video_queue")
          .update(patch)
          .eq("id", existente.id)
          .eq("organization_id", orgId)
          .eq("status", existente.status)
          .eq("updated_at", existente.updated_at)
          .select("id").maybeSingle();

        if (updErr) {
          logger.warn("[video-approval-drive] falha ao atualizar metadados de vídeo existente", {
            orgId,
            videoId: existente.id,
            error: updErr.message,
          });
        } else if (recibo?.id === existente.id) {
          atualizados += 1;
        }
      },
    );

    await admin
      .from("social_drive_sources")
      .update({
        status: "connected",
        last_sync_at: agoraIso,
        last_sync_error: null,
        updated_at: agoraIso,
      })
      .eq("organization_id", orgId);

    return {
      encontrados: todosGrupos.length,
      inseridos,
      atualizados,
      personagens: [...personagensSet].sort((a, b) => a.localeCompare(b, "pt-BR")),
    };
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : "Erro ao sincronizar pasta do Drive.";
    await admin
      .from("social_drive_sources")
      .update({
        last_sync_error: mensagem.slice(0, 500),
        updated_at: agoraIso,
      })
      .eq("organization_id", orgId);
    throw erro;
  }
}

/**
 * Faz proxy/stream direto de um arquivo do Google Drive (suportando Range / HTTP 206).
 */
export async function streamArquivoDrive(
  admin: SupabaseClient,
  orgId: string,
  driveFileId: string,
  rangeHeader?: string | null,
): Promise<Response> {
  const transporte = await resolverTransporteDrive(admin, orgId);
  const url = `${transporte.filesBaseUrl}/${encodeURIComponent(driveFileId)}?alt=media&supportsAllDrives=true`;

  const headers: Record<string, string> = {
    ...transporte.headers,
  };
  if (rangeHeader?.trim()) {
    headers.Range = rangeHeader.trim();
  }

  return fetch(url, {
    headers,
    cache: "no-store",
  });
}

/**
 * Baixa o conteúdo binário de um vídeo do Google Drive sob demanda, validando
 * o teto de tamanho (`maxBytes`, padrão `MAX_SOCIAL_VIDEO_BYTES` = 150 MB).
 */
export async function baixarBufferArquivoDrive(
  admin: SupabaseClient,
  orgId: string,
  driveFileId: string,
  maxBytes: number = MAX_SOCIAL_VIDEO_BYTES,
): Promise<BufferArquivoDrive> {
  const transporte = await resolverTransporteDrive(admin, orgId);
  const url = `${transporte.filesBaseUrl}/${encodeURIComponent(driveFileId)}?alt=media&supportsAllDrives=true`;

  const resposta = await fetch(url, {
    headers: transporte.headers,
    signal: AbortSignal.timeout(120_000),
    cache: "no-store",
  });

  if (!resposta.ok) {
    const corpo = await resposta.text().catch(() => "");
    throw new Error(
      `Falha ao baixar vídeo do Google Drive (HTTP ${resposta.status})${corpo ? `: ${corpo.slice(0, 200)}` : "."}`,
    );
  }

  const buffer = await lerStreamLimitado(resposta, maxBytes, true);
  const contentType = resposta.headers.get("content-type")?.split(";")[0]?.trim() || "video/mp4";

  return {
    buffer,
    contentType,
    sizeBytes: buffer.byteLength,
  };
}

async function escreverStreamEmArquivoLimitado(
  resposta: Response,
  filePath: string,
  maxBytes: number,
): Promise<{ sizeBytes: number; md5: string }> {
  const hash = createHash("md5");
  const contentLength = Number(resposta.headers.get("content-length") ?? "");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await resposta.body?.cancel().catch(() => undefined);
    throw new VideoTooLargeError(maxBytes);
  }

  if (!resposta.body) {
    const arr = await resposta.arrayBuffer();
    if (arr.byteLength > maxBytes) {
      throw new VideoTooLargeError(maxBytes);
    }
    const conteudo = Buffer.from(arr);
    await fsp.writeFile(filePath, conteudo, { flag: "wx" });
    return { sizeBytes: arr.byteLength, md5: hash.update(conteudo).digest("hex") };
  }

  const reader = resposta.body.getReader();
  const ws = fs.createWriteStream(filePath, { flags: "wx" });
  let writeError: Error | null = null;
  ws.on("error", (err) => {
    writeError = err;
  });

  const fecharStream = (destruir: boolean) =>
    new Promise<void>((resolve, reject) => {
      if (ws.closed) {
        resolve();
        return;
      }
      ws.once("close", () => resolve());
      if (destruir) {
        ws.destroy();
      } else {
        ws.once("error", (err) => reject(err));
        ws.end();
      }
    });

  let total = 0;
  try {
    while (true) {
      if (writeError) throw writeError;
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new VideoTooLargeError(maxBytes);
      }

      hash.update(value);
      const ok = ws.write(value);
      if (!ok) {
        await new Promise<void>((resolve, reject) => {
          const onDrain = () => {
            ws.off("error", onErr);
            resolve();
          };
          const onErr = (err: Error) => {
            ws.off("drain", onDrain);
            reject(err);
          };
          ws.once("drain", onDrain);
          ws.once("error", onErr);
        });
      }
    }

    if (writeError) throw writeError;
    await fecharStream(false);
    return { sizeBytes: total, md5: hash.digest("hex") };
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    await fecharStream(true).catch(() => undefined);
    await fsp.unlink(filePath).catch(() => undefined);
    throw err;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Baixa um vídeo grande do Google Drive via streaming direto para arquivo temporário
 * em `os.tmpdir()`, aplicando o limite de bytes (`MAX_SOCIAL_VIDEO_BYTES`) sem duplicar
 * buffers em RAM. O chamador deve sempre chamar `cleanup()` em `finally`.
 */
export async function baixarArquivoDriveParaTemporario(
  admin: SupabaseClient,
  orgId: string,
  driveFileId: string,
  maxBytes: number = MAX_SOCIAL_VIDEO_BYTES,
): Promise<ArquivoTemporarioDrive> {
  const transporte = await resolverTransporteDrive(admin, orgId);
  const url = `${transporte.filesBaseUrl}/${encodeURIComponent(driveFileId)}?alt=media&supportsAllDrives=true`;

  const resposta = await fetch(url, {
    headers: transporte.headers,
    signal: AbortSignal.timeout(120_000),
    cache: "no-store",
  });

  if (!resposta.ok) {
    const corpo = await resposta.text().catch(() => "");
    throw new Error(
      `Falha ao baixar vídeo do Google Drive (HTTP ${resposta.status})${corpo ? `: ${corpo.slice(0, 200)}` : "."}`,
    );
  }

  const filePath = path.join(os.tmpdir(), `helena-social-video-${randomUUID()}.tmp`);
  const { sizeBytes, md5 } = await escreverStreamEmArquivoLimitado(resposta, filePath, maxBytes);
  const contentType = resposta.headers.get("content-type")?.split(";")[0]?.trim() || "video/mp4";

  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    await fsp.unlink(filePath).catch(() => undefined);
  };

  return {
    filePath,
    contentType,
    sizeBytes,
    md5,
    cleanup,
  };
}
