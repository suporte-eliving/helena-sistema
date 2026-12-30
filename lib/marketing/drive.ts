import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { isConnectionAuthorizedForOrg, type ProviderConnectionRow } from "@/lib/channels/marketing/model";
import { resolveMatonApiBaseUrl } from "@/lib/channels/marketing/providers";
import { STATUS_OPERANTE } from "@/lib/organizacao/operante";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

const DRIVE_PATH = "/google-drive/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const FILE_FIELDS = "id,name,mimeType,parents,trashed,modifiedTime,md5Checksum,headRevisionId,size,driveId";
const SCAN_PAGES_PER_RUN = 3;
const SCAN_LEASE_MS = 90_000;
const SCAN_RESUME_DELAY_MS = 30_000;
const SCAN_ERROR_DELAY_MS = 5 * 60_000;
const MAX_ANCESTRY_CHECKS = 25;
export const driveIdSchema = z.string().min(1).max(180).regex(/^[A-Za-z0-9_-]+$/);
export const driveReviewSchema = z.enum(["pending", "approved", "rejected"]);
export type DriveReviewStatus = z.infer<typeof driveReviewSchema>;

type DriveSource = {
  organization_id: string;
  connection_id: string;
  remote_connection_id: string;
  folder_id: string;
  folder_name: string;
  revision: string;
  scan_id: string | null;
  lease_id: string | null;
  lease_until: string | null;
  next_sync_at: string;
  last_completed_at: string | null;
  last_error: string | null;
};

type DriveAsset = {
  id: string;
  title: string;
  mime_type: string;
  size_bytes: number;
  drive_file_id: string;
  drive_version: string;
  drive_modified_at: string | null;
  drive_review_status: DriveReviewStatus;
  drive_review_note: string | null;
  drive_reviewed_at: string | null;
};

export type MarketingDriveSettings = {
  folderId: string;
  folderName: string;
  connectionId: string;
  remoteConnectionId: string;
  status: "idle" | "syncing" | "error";
  lastCompletedAt: string | null;
  lastError: string | null;
};

export type MarketingDriveFile = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  modifiedAt: string | null;
  version: string;
  reviewStatus: DriveReviewStatus;
  reviewNote: string | null;
  reviewedAt: string | null;
  previewUrl: string;
  driveUrl: string;
};

export type MarketingDriveWorkspace = {
  settings: MarketingDriveSettings | null;
  files: MarketingDriveFile[];
  nextCursor: string | null;
};

export class MarketingDriveError extends Error {
  constructor(message: string, public status = 502, public code = "marketing_drive_failed") {
    super(message);
  }
}

function safeProviderError(status: number) {
  if (status === 401 || status === 403)
    return new MarketingDriveError("A conexão Maton precisa de acesso ao Google Drive.", 403, "drive_connection_denied");
  if (status === 404) return new MarketingDriveError("Arquivo ou pasta indisponível no Google Drive.", 404, "drive_not_found");
  if (status === 429) return new MarketingDriveError("O Google Drive limitou as consultas. Tente novamente em instantes.", 429, "drive_rate_limited");
  return new MarketingDriveError("O Maton não concluiu a consulta ao Google Drive.", 502,
    status === 400 ? "drive_bad_request" : "drive_provider_unavailable");
}

function changedDriveFile() {
  return new MarketingDriveError("O vídeo mudou no Google Drive. Sincronize para revisar a nova versão.", 409, "drive_version_changed");
}

const remoteFileSchema = z.object({
  id: driveIdSchema,
  name: z.string().min(1),
  mimeType: z.string().min(1),
  parents: z.array(driveIdSchema).default([]),
  trashed: z.boolean().optional(),
  modifiedTime: z.iso.datetime({ offset: true }).optional(),
  md5Checksum: z.string().optional(),
  headRevisionId: z.string().optional(),
  size: z.string().regex(/^\d+$/).optional(),
  driveId: driveIdSchema.optional(),
});
type RemoteFile = z.infer<typeof remoteFileSchema>;

const listSchema = z.object({
  nextPageToken: z.string().min(1).optional(),
  incompleteSearch: z.boolean().optional(),
  files: z.array(remoteFileSchema).default([]),
});

// Drive's general version counter can increment after upload even when the bytes stay the same.
export function driveContentVersion(file: Pick<RemoteFile, "id" | "modifiedTime" | "md5Checksum" | "headRevisionId" | "size">) {
  if (!file.modifiedTime || (!file.md5Checksum && !file.headRevisionId)) {
    throw new MarketingDriveError("O Google Drive não retornou uma versão verificável para o vídeo.", 502, "drive_version_missing");
  }
  return createHash("sha256").update(JSON.stringify([
    file.id, file.modifiedTime, file.md5Checksum ?? file.headRevisionId, file.size,
  ])).digest("hex");
}

function isVideo(file: RemoteFile) {
  return /^video\/[a-z0-9.+-]+$/i.test(file.mimeType);
}

function safeSize(file: RemoteFile) {
  const size = Number(file.size);
  if (!Number.isSafeInteger(size) || size < 0)
    throw new MarketingDriveError("O Google Drive retornou um tamanho de arquivo inválido.", 502, "drive_invalid_response");
  return size;
}

async function assertDriveOrganization(db: SupabaseClient, organizationId: string) {
  const { data, error } = await db.from("organizations").select("status")
    .eq("id", organizationId).maybeSingle();
  if (error) throw error;
  if (data?.status !== STATUS_OPERANTE)
    throw new MarketingDriveError("A empresa está indisponível para usar o Google Drive.", 403, "drive_org_unavailable");
}

async function loadDriveConnection(db: SupabaseClient, organizationId: string, connectionId: string) {
  await assertDriveOrganization(db, organizationId);
  const { data, error } = await db.from("marketing_provider_connections")
    .select("provider,enabled,connection_state,scope_mode,allowed_organization_ids,credential_encrypted")
    .eq("id", connectionId).eq("provider", "maton").maybeSingle();
  if (error) throw error;
  const connection = data as Pick<ProviderConnectionRow,
    "enabled" | "connection_state" | "scope_mode" | "allowed_organization_ids" | "credential_encrypted"> | null;
  if (!connection || !isConnectionAuthorizedForOrg(connection, organizationId) ||
    connection.connection_state === "invalid" || connection.connection_state === "disabled") {
    throw new MarketingDriveError("A conexão Maton está indisponível para esta empresa.", 403, "drive_connection_denied");
  }
  return connection;
}

async function openDriveKey(db: SupabaseClient, connection: Awaited<ReturnType<typeof loadDriveConnection>>) {
  const key = (await decryptWebhookSecret(db, connection.credential_encrypted))?.trim();
  if (!key) throw new MarketingDriveError("A chave Maton está indisponível no cofre.", 403, "drive_connection_denied");
  return key;
}

async function providerFetch(key: string, remoteConnectionId: string | null, path: string, options?: {
  range?: string;
  etag?: string;
  timeoutMs?: number;
}) {
  const headers = new Headers({ Authorization: `Bearer ${key}` });
  if (remoteConnectionId) headers.set("Maton-Connection", remoteConnectionId);
  if (options?.range) headers.set("Range", options.range);
  if (options?.etag) headers.set("If-Match", options.etag);
  return fetch(`${resolveMatonApiBaseUrl()}${path}`, {
    headers, cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(options?.timeoutMs ?? 12_000),
  });
}

async function readRemoteFile(key: string, remoteConnectionId: string, fileId: string) {
  const query = new URLSearchParams({ fields: FILE_FIELDS, supportsAllDrives: "true" });
  const response = await providerFetch(key, remoteConnectionId, `${DRIVE_PATH}/${encodeURIComponent(fileId)}?${query}`);
  if (!response.ok) throw safeProviderError(response.status);
  const parsed = remoteFileSchema.safeParse(await response.json());
  if (!parsed.success || parsed.data.id !== fileId)
    throw new MarketingDriveError("O Google Drive devolveu metadados inválidos.", 502, "drive_invalid_response");
  return { file: parsed.data, etag: response.headers.get("etag") };
}

async function assertRemoteConnection(key: string, remoteConnectionId: string) {
  const response = await providerFetch(key, null, `/connections/${encodeURIComponent(remoteConnectionId)}`);
  if (!response.ok) throw safeProviderError(response.status);
  const parsed = z.object({ connection: z.object({
    connection_id: z.string(), app: z.string(), status: z.string(),
  }) }).safeParse(await response.json());
  if (!parsed.success || parsed.data.connection.connection_id !== remoteConnectionId ||
    parsed.data.connection.app !== "google-drive" || parsed.data.connection.status !== "ACTIVE") {
    throw new MarketingDriveError("Escolha uma conexão Google Drive ativa no Maton.", 422, "drive_connection_denied");
  }
}

async function getSource(db: SupabaseClient, organizationId: string) {
  const { data, error } = await db.from("marketing_drive_sources").select("*")
    .eq("organization_id", organizationId).maybeSingle();
  if (error) throw error;
  return data as DriveSource | null;
}

function settingsDto(source: DriveSource): MarketingDriveSettings {
  return {
    folderId: source.folder_id, folderName: source.folder_name,
    connectionId: source.connection_id, remoteConnectionId: source.remote_connection_id,
    status: source.last_error ? "error" : source.scan_id ? "syncing" : "idle",
    lastCompletedAt: source.last_completed_at,
    lastError: source.last_error,
  };
}

function fileDto(asset: DriveAsset): MarketingDriveFile {
  return {
    id: asset.id, name: asset.title, mimeType: asset.mime_type, sizeBytes: Number(asset.size_bytes),
    modifiedAt: asset.drive_modified_at, version: asset.drive_version, reviewStatus: asset.drive_review_status,
    reviewNote: asset.drive_review_note, reviewedAt: asset.drive_reviewed_at,
    previewUrl: `/api/v1/marketing/drive/${asset.id}/preview?version=${asset.drive_version}`,
    driveUrl: `https://drive.google.com/file/d/${encodeURIComponent(asset.drive_file_id)}/view`,
  };
}

const ASSET_FIELDS = "id,title,mime_type,size_bytes,drive_file_id,drive_version,drive_modified_at,drive_review_status,drive_review_note,drive_reviewed_at";

function sourceAssets(db: SupabaseClient, source: DriveSource) {
  return db.from("marketing_media_assets").select(ASSET_FIELDS)
    .eq("organization_id", source.organization_id).eq("source_kind", "google_drive")
    .eq("drive_source_revision", source.revision).is("archived_at", null);
}

export async function listMarketingDriveWorkspace(
  db: SupabaseClient, organizationId: string,
  options?: { cursor?: string; limit?: number; approvedOnly?: boolean; reviewStatus?: DriveReviewStatus; search?: string },
): Promise<MarketingDriveWorkspace> {
  const source = await getSource(db, organizationId);
  if (!source) return { settings: null, files: [], nextCursor: null };
  const limit = Math.min(Math.max(options?.limit ?? 30, 1), 100);
  let query = sourceAssets(db, source).order("id").limit(limit + 1);
  if (options?.cursor) query = query.gt("id", options.cursor);
  const reviewStatus = options?.approvedOnly ? "approved" : options?.reviewStatus;
  if (reviewStatus) query = query.eq("drive_review_status", reviewStatus);
  const search = options?.search?.trim().slice(0, 100);
  if (search) query = query.ilike("title", `%${search.replace(/[\\%_*]/g, (char) => `\\${char}`)}%`);
  const { data, error } = await query;
  if (error) throw error;
  const files = (data ?? []).slice(0, limit).map((asset) => fileDto(asset as DriveAsset));
  return { settings: settingsDto(source), files, nextCursor: (data?.length ?? 0) > limit ? files.at(-1)?.id ?? null : null };
}

export async function setupMarketingDriveSource(
  db: SupabaseClient, organizationId: string,
  input: { folderId: string; connectionId: string; remoteConnectionId: string; allowSharedConnection?: boolean },
): Promise<MarketingDriveSettings> {
  const connection = await loadDriveConnection(db, organizationId, input.connectionId);
  if (!input.allowSharedConnection && (connection.scope_mode !== "selected" ||
    connection.allowed_organization_ids.length !== 1)) {
    throw new MarketingDriveError("O administrador da instalação precisa configurar esta conexão compartilhada.", 403, "drive_shared_connection");
  }
  const key = await openDriveKey(db, connection);
  await assertRemoteConnection(key, input.remoteConnectionId);
  const { file } = await readRemoteFile(key, input.remoteConnectionId, input.folderId);
  if (file.mimeType !== FOLDER_MIME || file.trashed)
    throw new MarketingDriveError("Selecione uma pasta ativa do Google Drive.", 422, "drive_folder_invalid");
  const previous = await getSource(db, organizationId);
  const changed = !previous || previous.folder_id !== file.id || previous.connection_id !== input.connectionId ||
    previous.remote_connection_id !== input.remoteConnectionId;
  if (!changed && previous) return settingsDto(previous);
  const values = {
    organization_id: organizationId, connection_id: input.connectionId, remote_connection_id: input.remoteConnectionId,
    folder_id: file.id, folder_name: file.name, revision: randomUUID(), scan_id: null, lease_id: null, lease_until: null,
    next_sync_at: new Date().toISOString(), last_completed_at: null, last_error: null,
  };
  const query = previous
    ? db.from("marketing_drive_sources").update(values)
      .eq("organization_id", organizationId).eq("revision", previous.revision)
    : db.from("marketing_drive_sources").insert(values);
  const { data, error } = await query.select("*").maybeSingle();
  if (error?.code === "23505" || !data && !error)
    throw new MarketingDriveError("A pasta foi alterada em outra sessão. Atualize a página.", 409, "drive_settings_changed");
  if (error) throw error;
  if (previous?.scan_id) {
    const { error: cleanupError } = await db.from("marketing_drive_scan_folders").delete()
      .eq("organization_id", organizationId).eq("scan_id", previous.scan_id);
    if (cleanupError) throw cleanupError;
  }
  return settingsDto(data as DriveSource);
}

async function readAssetRow(db: SupabaseClient, organizationId: string, assetId: string) {
  const source = await getSource(db, organizationId);
  if (!source) return null;
  const { data, error } = await sourceAssets(db, source).eq("id", assetId).maybeSingle();
  if (error) throw error;
  return data ? { source, asset: data as DriveAsset } : null;
}

export async function readDriveAsset(db: SupabaseClient, organizationId: string, assetId: string) {
  await assertDriveOrganization(db, organizationId);
  const row = await readAssetRow(db, organizationId, assetId);
  return row ? fileDto(row.asset) : null;
}

async function assertInFolder(key: string, source: DriveSource, file: RemoteFile) {
  const queue = [...file.parents];
  const seen = new Set<string>();
  while (queue.length && seen.size < MAX_ANCESTRY_CHECKS) {
    const parentId = queue.shift();
    if (!parentId || seen.has(parentId)) continue;
    seen.add(parentId);
    const { file: parent } = await readRemoteFile(key, source.remote_connection_id, parentId);
    if (parent.trashed || parent.mimeType !== FOLDER_MIME) continue;
    if (parentId === source.folder_id) return;
    queue.push(...parent.parents);
  }
  throw new MarketingDriveError("O vídeo não está na pasta configurada do Marketing.", 404, "drive_not_found");
}

async function resolveCurrentAsset(db: SupabaseClient, organizationId: string, assetId: string, options?: {
  expectedVersion?: string;
  requireApproved?: boolean;
}) {
  const row = await readAssetRow(db, organizationId, assetId);
  if (!row) throw new MarketingDriveError("Vídeo do Google Drive indisponível.", 404, "drive_not_found");
  const { source, asset } = row;
  if (options?.expectedVersion !== undefined && asset.drive_version !== options.expectedVersion) throw changedDriveFile();
  if (options?.requireApproved && asset.drive_review_status !== "approved")
    throw new MarketingDriveError("A revisão deste vídeo está pendente.", 409, "drive_not_approved");
  const key = await openDriveKey(db, await loadDriveConnection(db, organizationId, source.connection_id));
  const { file, etag } = await readRemoteFile(key, source.remote_connection_id, asset.drive_file_id);
  if (file.trashed || !isVideo(file)) throw changedDriveFile();
  if (driveContentVersion(file) !== asset.drive_version) throw changedDriveFile();
  await assertInFolder(key, source, file);
  return { source, asset, key, etag };
}

export async function reviewMarketingDriveAsset(
  db: SupabaseClient, organizationId: string, userId: string,
  input: { assetId: string; version: string; decision: "approved" | "rejected"; note?: string },
) {
  const { source, asset } = await resolveCurrentAsset(db, organizationId, input.assetId, { expectedVersion: input.version });
  const { data, error } = await db.from("marketing_media_assets").update({
    drive_review_status: input.decision,
    drive_review_note: input.note?.trim() || null,
    drive_reviewed_at: new Date().toISOString(),
    drive_reviewed_by: userId,
  }).eq("id", asset.id).eq("organization_id", organizationId).eq("source_kind", "google_drive")
    .eq("drive_source_revision", source.revision).eq("drive_version", input.version)
    .is("archived_at", null).select(ASSET_FIELDS).maybeSingle();
  if (error) throw error;
  if (!data) throw changedDriveFile();
  return fileDto(data as DriveAsset);
}

export async function streamDriveAsset(
  db: SupabaseClient, organizationId: string, assetId: string,
  options: { range?: string; expectedVersion?: string; requireApproved?: boolean } = {},
): Promise<Response> {
  if (options.range && !/^bytes=(?:\d{1,15}-\d{0,15}|-\d{1,15})$/.test(options.range))
    throw new MarketingDriveError("Intervalo de vídeo inválido.", 416, "drive_range_invalid");
  const { source, asset, key, etag } = await resolveCurrentAsset(db, organizationId, assetId, options);
  const query = new URLSearchParams({ alt: "media", supportsAllDrives: "true" });
  const response = await providerFetch(key, source.remote_connection_id, `${DRIVE_PATH}/${encodeURIComponent(asset.drive_file_id)}?${query}`, {
    range: options.range, etag: etag ?? undefined, timeoutMs: 10 * 60_000,
  });
  try {
    if (response.status === 412) throw changedDriveFile();
    if (response.status === 416) throw new MarketingDriveError("Intervalo de vídeo indisponível.", 416, "drive_range_invalid");
    if (![200, 206].includes(response.status) || !response.body) throw safeProviderError(response.status);
    if (options.range && (response.status !== 206 || !response.headers.get("content-range")))
      throw new MarketingDriveError("O provedor não entregou o intervalo solicitado.", 502, "drive_range_unavailable");
    // A revisão remota pode mudar entre a leitura de metadados e a abertura do stream.
    const latest = await readRemoteFile(key, source.remote_connection_id, asset.drive_file_id);
    if (latest.file.trashed || !isVideo(latest.file) || driveContentVersion(latest.file) !== asset.drive_version)
      throw changedDriveFile();
    // Mover o arquivo ou sua pasta não muda a versão dos bytes. Antes de
    // entregar o corpo, confira novamente a árvore e a permissão da empresa.
    await assertInFolder(key, source, latest.file);
    await loadDriveConnection(db, organizationId, source.connection_id);
    const current = await readAssetRow(db, organizationId, assetId);
    if (current?.source.revision !== source.revision || current.asset.drive_version !== asset.drive_version ||
      current.asset.drive_file_id !== asset.drive_file_id || current.source.folder_id !== source.folder_id ||
      current.source.connection_id !== source.connection_id || current.source.remote_connection_id !== source.remote_connection_id ||
      (options.requireApproved && current.asset.drive_review_status !== "approved")) throw changedDriveFile();
    const headers = new Headers({
      "content-type": asset.mime_type,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "accept-ranges": "bytes",
    });
    for (const header of ["content-length", "content-range"]) {
      const value = response.headers.get(header);
      if (value) headers.set(header, value);
    }
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    await response.body?.cancel().catch(() => undefined);
    throw error;
  }
}

type ScanFolder = { folder_id: string; next_page_token: string | null };

async function listFolderPage(key: string, source: DriveSource, folder: ScanFolder, sharedDriveId?: string) {
  const query = new URLSearchParams({
    q: `'${folder.folder_id}' in parents and trashed = false`,
    pageSize: "100",
    fields: `nextPageToken,incompleteSearch,files(${FILE_FIELDS})`,
    supportsAllDrives: "true", includeItemsFromAllDrives: "true",
    corpora: sharedDriveId ? "drive" : "user",
  });
  if (sharedDriveId) query.set("driveId", sharedDriveId);
  if (folder.next_page_token) query.set("pageToken", folder.next_page_token);
  const response = await providerFetch(key, source.remote_connection_id, `${DRIVE_PATH}?${query}`);
  if (!response.ok) throw safeProviderError(response.status);
  const parsed = listSchema.safeParse(await response.json());
  if (!parsed.success || parsed.data.incompleteSearch ||
    (folder.next_page_token && parsed.data.nextPageToken === folder.next_page_token)) {
    throw new MarketingDriveError("O Google Drive retornou uma lista incompleta. A sincronização será retomada.", 502, "drive_list_incomplete");
  }
  return parsed.data;
}

function activeLease(db: SupabaseClient, source: DriveSource, scanId: string, leaseId: string, values: Record<string, unknown>) {
  return db.from("marketing_drive_sources").update(values)
    .eq("organization_id", source.organization_id).eq("revision", source.revision)
    .eq("scan_id", scanId).eq("lease_id", leaseId);
}

export async function syncMarketingDriveSource(
  db: SupabaseClient, organizationId: string, options?: { manual?: boolean },
): Promise<{ processed: number; hasMore: boolean }> {
  const source = await getSource(db, organizationId);
  if (!source) return { processed: 0, hasMore: false };
  await assertDriveOrganization(db, organizationId);
  const now = new Date();
  const leaseId = randomUUID();
  const scanId = source.scan_id ?? randomUUID();
  let claim = db.from("marketing_drive_sources").update({
    scan_id: scanId, lease_id: leaseId, lease_until: new Date(now.getTime() + SCAN_LEASE_MS).toISOString(),
  }).eq("organization_id", organizationId).eq("revision", source.revision)
    .or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`);
  claim = source.scan_id ? claim.eq("scan_id", source.scan_id) : claim.is("scan_id", null);
  if (!options?.manual) claim = claim.lte("next_sync_at", now.toISOString());
  const { data: claimed, error: claimError } = await claim.select("organization_id").maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return { processed: 0, hasMore: Boolean(source.scan_id) };
  let processed = 0;
  try {
    const key = await openDriveKey(db, await loadDriveConnection(db, organizationId, source.connection_id));
    const { file: root } = await readRemoteFile(key, source.remote_connection_id, source.folder_id);
    if (root.trashed || root.mimeType !== FOLDER_MIME) throw safeProviderError(404);
    const { error: seedError } = await db.from("marketing_drive_scan_folders").upsert({
      organization_id: organizationId, scan_id: scanId, folder_id: source.folder_id,
    }, { onConflict: "organization_id,scan_id,folder_id", ignoreDuplicates: true });
    if (seedError) throw seedError;
    for (let i = 0; i < SCAN_PAGES_PER_RUN; i += 1) {
      const { data: folder, error: folderError } = await db.from("marketing_drive_scan_folders")
        .select("folder_id,next_page_token").eq("organization_id", organizationId)
        .eq("scan_id", scanId).eq("done", false).order("folder_id").limit(1).maybeSingle();
      if (folderError) throw folderError;
      if (!folder) return { processed, hasMore: false };
      let page;
      try {
        page = await listFolderPage(key, source, folder, root.driveId);
      } catch (error) {
        if (folder.next_page_token && error instanceof MarketingDriveError && error.code === "drive_bad_request") {
          // A janela inteira precisa ser refeita para não conservar mídias vistas antes de um cursor vencido.
          const { error: releaseError } = await activeLease(db, source, scanId, leaseId, {
            scan_id: null, lease_id: null, lease_until: null, last_error: null,
            next_sync_at: new Date(Date.now() + SCAN_RESUME_DELAY_MS).toISOString(),
          });
          if (releaseError) throw releaseError;
          const { error: resetError } = await db.from("marketing_drive_scan_folders")
            .delete().eq("organization_id", organizationId).eq("scan_id", scanId);
          if (resetError) throw resetError;
          return { processed, hasMore: true };
        }
        throw error;
      }
      const children: string[] = [];
      const files = new Map<string, object>();
      for (const file of page.files) {
        if (file.trashed || !file.parents.includes(folder.folder_id)) continue;
        if (file.mimeType === FOLDER_MIME) children.push(file.id);
        else if (isVideo(file)) files.set(file.id, {
          file_id: file.id, title: file.name, mime_type: file.mimeType, size_bytes: safeSize(file),
          version: driveContentVersion(file), modified_at: file.modifiedTime,
        });
      }
      const { data: hasMore, error: applyError } = await db.rpc("fn_marketing_drive_apply_page", {
        p_org: organizationId, p_revision: source.revision, p_scan: scanId, p_lease: leaseId,
        p_folder: folder.folder_id, p_page_token: page.nextPageToken ?? null,
        p_children: children, p_files: [...files.values()],
      });
      if (applyError) throw applyError;
      if (hasMore === null) throw new MarketingDriveError("A pasta mudou durante a sincronização.", 409, "drive_settings_changed");
      processed += files.size;
      if (!hasMore) return { processed, hasMore: false };
    }
    const { error } = await activeLease(db, source, scanId, leaseId, {
      lease_id: null, lease_until: null, last_error: null,
      next_sync_at: new Date(Date.now() + SCAN_RESUME_DELAY_MS).toISOString(),
    });
    if (error) throw error;
    return { processed, hasMore: true };
  } catch (cause) {
    const safe = cause instanceof MarketingDriveError ? cause
      : new MarketingDriveError("Não foi possível sincronizar os vídeos do Google Drive.");
    const { error } = await activeLease(db, source, scanId, leaseId, {
      lease_id: null, lease_until: null, last_error: safe.message,
      next_sync_at: new Date(Date.now() + SCAN_ERROR_DELAY_MS).toISOString(),
    });
    if (error) throw error;
    throw safe;
  }
}

export async function syncDueMarketingDriveSources(db: SupabaseClient) {
  const now = new Date().toISOString();
  const { data, error } = await db.from("marketing_drive_sources")
    .select("organization_id,organization:organizations!marketing_drive_sources_organization_id_fkey!inner(status)")
    .eq("organization.status", STATUS_OPERANTE).lte("next_sync_at", now)
    .or(`lease_until.is.null,lease_until.lt.${now}`).order("next_sync_at").limit(1);
  if (error) throw error;
  const source = data?.[0];
  if (!source) return 0;
  return (await syncMarketingDriveSource(db, source.organization_id)).processed;
}
