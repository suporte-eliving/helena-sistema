import { conferirFotoDaBiblioteca, conferirFotoDeUploadNaEntrega, medirFotoDaBiblioteca, medirFotoPrivadaDoStory, type MedidasDaFoto } from "@/lib/marketing/foto-da-biblioteca";
import { bucketDaExportacao, bucketDeLeituraDaMidia } from "@/lib/channels/marketing/arquivo-do-estudio";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readDriveAsset } from "@/lib/marketing/drive";
import { createDriveDeliveryUrl } from "@/lib/marketing/drive-delivery";
import { isMarketingDriveMode, DRIVE_ONLY_MESSAGE } from "@/lib/marketing/drive-mode";

import { assertUrlDeMidiaSegura } from "@/lib/messaging/media/url-de-midia-externa";
import {
  isSafePublicHttpsMediaUrl,
  type MarketingMediaReference,
} from "./contracts";

export type InspectedMediaKind = "image" | "video" | "document";

export type SupportedMarketingMime =
  | "image/jpeg"
  | "image/png"
  | "image/gif"
  | "image/webp"
  | "video/mp4"
  | "video/quicktime"
  | "video/webm"
  | "application/pdf";

export interface InspectedMediaMetadata {
  mediaType: InspectedMediaKind;
  mimeType: SupportedMarketingMime;
  sizeBytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  aspectRatio: string | null;
  durationSeconds: number | null;
}

export interface InspectMediaOptions {
  declaredMimeType?: string | null;
  fileName?: string | null;
}

export interface ResolvedDeliveryMedia {
  type: InspectedMediaKind;
  url: string;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  altText: string | null;
  coverUrl: string | null;
  sourceKind: "asset" | "storage" | "estudio_ref" | "external_url";
  assetId: string | null;
  sizeBytes: number | null;
}

export class MediaInspectionError extends Error {
  public readonly code = "marketing_midia_invalida" as const;

  constructor(message: string) {
    super(message);
    this.name = "MediaInspectionError";
  }
}

const MAX_DIMENSION_PX = 32_768;
const SIGNED_URL_TTL_SECONDS = 86_400; // 24 horas

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.trunc(a));
  let y = Math.abs(Math.trunc(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function computeAspectRatioLabel(
  width: number | null | undefined,
  height: number | null | undefined,
): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const divisor = gcd(width, height);
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}

function assertReasonableDimensions(width: number, height: number, formatLabel: string): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_DIMENSION_PX ||
    height > MAX_DIMENSION_PX
  ) {
    throw new MediaInspectionError(
      `Dimensões inválidas ou corrompidas no arquivo ${formatLabel}.`,
    );
  }
}

function parsePngDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length < 24) {
    throw new MediaInspectionError("Arquivo PNG truncado ou incompleto.");
  }
  const chunkLen = buf.readUInt32BE(8);
  const chunkType = buf.subarray(12, 16).toString("ascii");
  if (chunkType !== "IHDR" || chunkLen < 13) {
    throw new MediaInspectionError("Cabeçalho IHDR inválido no arquivo PNG.");
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  assertReasonableDimensions(width, height, "PNG");
  return { width, height };
}

function parseGifDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length < 10) {
    throw new MediaInspectionError("Arquivo GIF truncado ou incompleto.");
  }
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  assertReasonableDimensions(width, height, "GIF");
  return { width, height };
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, // SOF0 (Baseline DCT)
  0xc1, // SOF1 (Extended sequential DCT)
  0xc2, // SOF2 (Progressive DCT)
  0xc3, // SOF3 (Lossless)
  0xc5,
  0xc6,
  0xc7,
  0xc9,
  0xca,
  0xcb,
  0xcd,
  0xce,
  0xcf,
]);

function parseJpegDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length < 4) {
    throw new MediaInspectionError("Arquivo JPEG truncado ou incompleto.");
  }

  let offset = 2;
  while (offset < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) break;

    const marker = buf[offset]!;
    offset += 1;

    // Marcadores sem comprimento de segmento (SOI, TEM, RST0..RST7)
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    // EOI ou SOS antes do SOF indica arquivo inválido/truncado
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }

    if (offset + 2 > buf.length) {
      throw new MediaInspectionError("Segmento JPEG truncado.");
    }
    const segmentLength = buf.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buf.length) {
      throw new MediaInspectionError("Comprimento de segmento JPEG corrompido.");
    }

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 7) {
        throw new MediaInspectionError("Cabeçalho SOF do JPEG incompleto.");
      }
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      assertReasonableDimensions(width, height, "JPEG");
      return { width, height };
    }

    offset += segmentLength;
  }

  throw new MediaInspectionError(
    "Não foi possível localizar as dimensões reais (SOF0/SOF2) no arquivo JPEG.",
  );
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } {
  if (buf.length < 16) {
    throw new MediaInspectionError("Arquivo WebP truncado ou incompleto.");
  }
  const chunkFourCc = buf.subarray(12, 16).toString("ascii");

  if (chunkFourCc === "VP8 ") {
    if (buf.length < 30) {
      throw new MediaInspectionError("Chunk VP8 truncado no arquivo WebP.");
    }
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      throw new MediaInspectionError("Assinatura de quadro VP8 inválida no arquivo WebP.");
    }
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    assertReasonableDimensions(width, height, "WebP (VP8)");
    return { width, height };
  }

  if (chunkFourCc === "VP8L") {
    if (buf.length < 25 || buf[20] !== 0x2f) {
      throw new MediaInspectionError("Chunk VP8L inválido no arquivo WebP.");
    }
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    assertReasonableDimensions(width, height, "WebP (VP8L)");
    return { width, height };
  }

  if (chunkFourCc === "VP8X") {
    if (buf.length < 30) {
      throw new MediaInspectionError("Chunk VP8X truncado no arquivo WebP.");
    }
    const width = (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16)) + 1;
    const height = (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16)) + 1;
    assertReasonableDimensions(width, height, "WebP (VP8X)");
    return { width, height };
  }

  throw new MediaInspectionError("Subformato WebP desconhecido ou corrompido.");
}

const MP4_BRANDS = new Set([
  "isom",
  "iso2",
  "iso4",
  "iso5",
  "iso6",
  "mp41",
  "mp42",
  "avc1",
  "M4V ",
  "dash",
  "msdh",
  "fmp4",
  "hvc1",
  "hev1",
  "mp71",
]);

const ISO_CONTAINER_BOXES = new Set(["moov", "trak", "mdia", "minf", "edts", "dinf", "stbl"]);

interface IsoVideoProbeState {
  foundMoov: boolean;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
}

function readBoxHeader(
  buf: Buffer,
  offset: number,
  end: number,
): { type: string; headerSize: number; boxEnd: number } | null {
  if (offset + 8 > end) return null;
  const size32 = buf.readUInt32BE(offset);
  const type = buf.subarray(offset + 4, offset + 8).toString("ascii");

  let headerSize = 8;
  let boxEnd: number;

  if (size32 === 1) {
    if (offset + 16 > end) {
      throw new MediaInspectionError("Box ISO BMFF de 64 bits truncado.");
    }
    const size64 = Number(buf.readBigUInt64BE(offset + 8));
    if (!Number.isSafeInteger(size64) || size64 < 16) {
      throw new MediaInspectionError("Tamanho de box ISO BMFF inválido.");
    }
    headerSize = 16;
    boxEnd = offset + size64;
  } else if (size32 === 0) {
    boxEnd = end;
  } else {
    if (size32 < 8) {
      throw new MediaInspectionError("Box ISO BMFF corrompido (tamanho menor que 8 bytes).");
    }
    boxEnd = offset + size32;
  }

  if (boxEnd > end) {
    throw new MediaInspectionError(`Box '${type}' truncado no contêiner de vídeo.`);
  }

  return { type, headerSize, boxEnd };
}

function parseMvhdBox(buf: Buffer, payloadStart: number, payloadEnd: number): number | null {
  const payloadLen = payloadEnd - payloadStart;
  if (payloadLen < 20) {
    throw new MediaInspectionError("Box mvhd truncado no vídeo.");
  }
  const version = buf[payloadStart]!;
  let timescale = 0;
  let durationUnits = 0;

  if (version === 0) {
    timescale = buf.readUInt32BE(payloadStart + 12);
    durationUnits = buf.readUInt32BE(payloadStart + 16);
  } else if (version === 1) {
    if (payloadLen < 32) {
      throw new MediaInspectionError("Box mvhd v1 truncado no vídeo.");
    }
    timescale = buf.readUInt32BE(payloadStart + 20);
    durationUnits = Number(buf.readBigUInt64BE(payloadStart + 24));
  } else {
    return null;
  }

  if (timescale <= 0) return null;
  const seconds = durationUnits / timescale;
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  return Math.round(seconds * 100) / 100;
}

function parseTkhdBox(
  buf: Buffer,
  payloadStart: number,
  payloadEnd: number,
): { width: number; height: number } | null {
  const payloadLen = payloadEnd - payloadStart;
  if (payloadLen < 84) return null;

  const version = buf[payloadStart]!;
  let matrixStart: number;
  let widthOffset: number;
  let heightOffset: number;

  if (version === 0) {
    matrixStart = payloadStart + 40;
    widthOffset = payloadStart + 76;
    heightOffset = payloadStart + 80;
  } else if (version === 1) {
    if (payloadLen < 96) return null;
    matrixStart = payloadStart + 52;
    widthOffset = payloadStart + 88;
    heightOffset = payloadStart + 92;
  } else {
    return null;
  }

  const rawWidth = Math.round(buf.readUInt32BE(widthOffset) / 65536);
  const rawHeight = Math.round(buf.readUInt32BE(heightOffset) / 65536);
  if (rawWidth <= 0 || rawHeight <= 0) {
    return null; // Trilha de áudio ou metadado sem quadro visual
  }

  // Respeita rotação 90°/270° na matriz de transformação da trilha quando aplicável
  const matrixA = buf.readInt32BE(matrixStart);
  const matrixB = buf.readInt32BE(matrixStart + 4);
  const matrixC = buf.readInt32BE(matrixStart + 12);
  const matrixD = buf.readInt32BE(matrixStart + 16);
  const rotated90 = matrixA === 0 && matrixD === 0 && (matrixB !== 0 || matrixC !== 0);

  const width = rotated90 ? rawHeight : rawWidth;
  const height = rotated90 ? rawWidth : rawHeight;
  assertReasonableDimensions(width, height, "MP4/MOV");
  return { width, height };
}

function walkIsoBoxes(
  buf: Buffer,
  start: number,
  end: number,
  state: IsoVideoProbeState,
  depth = 0,
): void {
  if (depth > 8) return;
  let cursor = start;
  while (cursor + 8 <= end) {
    const header = readBoxHeader(buf, cursor, end);
    if (!header) break;
    const payloadStart = cursor + header.headerSize;
    const boxEnd = header.boxEnd;

    if (header.type === "moov") {
      state.foundMoov = true;
    }

    if (header.type === "mvhd") {
      const dur = parseMvhdBox(buf, payloadStart, boxEnd);
      if (dur !== null) {
        state.durationSeconds = dur;
      }
    } else if (header.type === "tkhd") {
      const dims = parseTkhdBox(buf, payloadStart, boxEnd);
      if (dims && (state.width === null || dims.width * dims.height > (state.width ?? 0) * (state.height ?? 0))) {
        state.width = dims.width;
        state.height = dims.height;
      }
    } else if (ISO_CONTAINER_BOXES.has(header.type)) {
      walkIsoBoxes(buf, payloadStart, boxEnd, state, depth + 1);
    }

    if (boxEnd <= cursor) break;
    cursor = boxEnd;
  }
}

function inspectIsoBmffVideo(buf: Buffer): {
  mimeType: "video/mp4" | "video/quicktime";
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
} {
  const firstHeader = readBoxHeader(buf, 0, buf.length);
  if (!firstHeader || firstHeader.type !== "ftyp" || firstHeader.boxEnd < 12) {
    throw new MediaInspectionError("Cabeçalho ftyp inválido no arquivo de vídeo.");
  }

  const majorBrand = buf.subarray(8, 12).toString("ascii");
  const compatibleBrands: string[] = [];
  for (let pos = 16; pos + 4 <= firstHeader.boxEnd; pos += 4) {
    compatibleBrands.push(buf.subarray(pos, pos + 4).toString("ascii"));
  }

  const allBrands = [majorBrand, ...compatibleBrands];
  let mimeType: "video/mp4" | "video/quicktime" | null = null;
  if (majorBrand === "qt  " || (!allBrands.some((b) => MP4_BRANDS.has(b)) && allBrands.includes("qt  "))) {
    mimeType = "video/quicktime";
  } else if (allBrands.some((b) => MP4_BRANDS.has(b))) {
    mimeType = "video/mp4";
  }

  if (!mimeType) {
    throw new MediaInspectionError(
      `Marca de contêiner ISO não suportada para publicação de vídeo (${majorBrand.trim() || "desconhecida"}).`,
    );
  }

  const state: IsoVideoProbeState = {
    foundMoov: false,
    durationSeconds: null,
    width: null,
    height: null,
  };
  walkIsoBoxes(buf, 0, buf.length, state);

  if (!state.foundMoov || (state.durationSeconds === null && state.width === null)) {
    throw new MediaInspectionError(
      "Contêiner MP4/MOV corrompido ou sem metadados de faixa/duração (moov/mvhd/tkhd ausentes).",
    );
  }

  return {
    mimeType,
    width: state.width,
    height: state.height,
    durationSeconds: state.durationSeconds,
  };
}

function isWebmBuffer(buf: Buffer): boolean {
  if (
    buf.length < 16 ||
    buf[0] !== 0x1a ||
    buf[1] !== 0x45 ||
    buf[2] !== 0xdf ||
    buf[3] !== 0xa3
  ) {
    return false;
  }
  const probeHeader = buf.subarray(0, Math.min(buf.length, 128)).toString("latin1").toLowerCase();
  return probeHeader.includes("webm");
}

function expectedCategoryFromDeclaration(
  options?: InspectMediaOptions,
): InspectedMediaKind | null {
  const mime = options?.declaredMimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf") return "document";

  const ext = options?.fileName?.trim().toLowerCase().split(".").pop() ?? "";
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(ext)) return "image";
  if (["mp4", "mov", "webm", "m4v"].includes(ext)) return "video";
  if (ext === "pdf") return "document";
  return null;
}

/**
 * Inspeciona bytes reais de mídia (magic bytes + átomos/cabeçalhos binários),
 * nunca confiando apenas na extensão ou no MIME informado pelo cliente.
 */
export function inspectMediaBuffer(
  input: Buffer | Uint8Array,
  options?: InspectMediaOptions,
): InspectedMediaMetadata {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length === 0) {
    throw new MediaInspectionError("O arquivo enviado está vazio (0 bytes).");
  }

  const sha256 = createHash("sha256").update(buf).digest("hex");
  let detected: Omit<InspectedMediaMetadata, "sizeBytes" | "sha256" | "aspectRatio"> | null = null;

  // 1. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    const { width, height } = parsePngDimensions(buf);
    detected = {
      mediaType: "image",
      mimeType: "image/png",
      width,
      height,
      durationSeconds: null,
    };
  }
  // 2. GIF: GIF87a / GIF89a
  else if (
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString("ascii") === "GIF87a" ||
      buf.subarray(0, 6).toString("ascii") === "GIF89a")
  ) {
    const { width, height } = parseGifDimensions(buf);
    detected = {
      mediaType: "image",
      mimeType: "image/gif",
      width,
      height,
      durationSeconds: null,
    };
  }
  // 3. JPEG: FF D8 FF
  else if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    const { width, height } = parseJpegDimensions(buf);
    detected = {
      mediaType: "image",
      mimeType: "image/jpeg",
      width,
      height,
      durationSeconds: null,
    };
  }
  // 4. WebP: RIFF....WEBP
  else if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    const { width, height } = parseWebpDimensions(buf);
    detected = {
      mediaType: "image",
      mimeType: "image/webp",
      width,
      height,
      durationSeconds: null,
    };
  }
  // 5. MP4 / QuickTime MOV: box ftyp nos bytes 4..8
  else if (buf.length >= 12 && buf.subarray(4, 8).toString("ascii") === "ftyp") {
    const videoMeta = inspectIsoBmffVideo(buf);
    detected = {
      mediaType: "video",
      mimeType: videoMeta.mimeType,
      width: videoMeta.width,
      height: videoMeta.height,
      durationSeconds: videoMeta.durationSeconds,
    };
  }
  // 6. WebM: EBML 1A 45 DF A3 + doctype webm
  else if (isWebmBuffer(buf)) {
    detected = {
      mediaType: "video",
      mimeType: "video/webm",
      width: null,
      height: null,
      durationSeconds: null,
    };
  }
  // 7. PDF: %PDF-
  else if (buf.length >= 16 && buf.subarray(0, 5).toString("ascii") === "%PDF-") {
    detected = {
      mediaType: "document",
      mimeType: "application/pdf",
      width: null,
      height: null,
      durationSeconds: null,
    };
  }

  if (!detected) {
    throw new MediaInspectionError(
      "Formato binário não reconhecido ou arquivo falsificado. Envie PNG, JPEG, GIF, WebP, MP4, MOV, WebM ou PDF íntegro.",
    );
  }

  const expectedCategory = expectedCategoryFromDeclaration(options);
  if (expectedCategory && expectedCategory !== detected.mediaType) {
    throw new MediaInspectionError(
      `O conteúdo binário real (${detected.mimeType}) diverge do tipo de arquivo informado (${expectedCategory}).`,
    );
  }

  return {
    ...detected,
    sizeBytes: buf.length,
    sha256,
    aspectRatio: computeAspectRatioLabel(detected.width, detected.height),
  };
}

/**
 * Valida URL externa de mídia contra SSRF, IPs internos, loopback, DNS privado e credenciais embutidas.
 */
export async function validateExternalMediaUrl(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim();
  if (!isSafePublicHttpsMediaUrl(trimmed)) {
    throw new MediaInspectionError(
      "Endereço de mídia recusado: use apenas URL HTTPS pública sem IP privado, localhost ou credenciais.",
    );
  }
  try {
    await assertUrlDeMidiaSegura(trimmed);
  } catch {
    throw new MediaInspectionError(
      "Endereço de mídia bloqueado pela verificação anti-SSRF (destino interno ou não resolvível com segurança).",
    );
  }
  return trimmed;
}

export function assertOrganizationStoragePath(organizationId: string, storagePath: string): string {
  const normalized = storagePath.trim().replace(/^\/+/, "");
  if (
    !normalized ||
    /[?#\u0000-\u001F\u007F]|%[0-9a-f]{2}/i.test(normalized) ||
    normalized.includes("..") ||
    normalized.includes("\\") ||
    !normalized.startsWith(`${organizationId}/`)
  ) {
    throw new MediaInspectionError("Caminho de armazenamento fora do escopo desta empresa.");
  }
  return normalized;
}

// O cliente usa a URL pública para links, mesmo com transporte interno no servidor.
// Esta chamada não pede transformação, download nem parâmetros adicionais ao SDK.
function assinaturaDoObjeto(url: string, publica: string, bucket: string, path: string): boolean {
  if (url !== url.trim() || !isSafePublicHttpsMediaUrl(url) || path.split("/").some((p) => !p || p === ".")) return false;
  const base = new URL(publica.trim());
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) return false;
  const prefixo = base.origin + base.pathname.replace(/\/+$/, "");
  const inicio = prefixo + "/storage/v1/object/sign/" + bucket + "/" + encodeURI(path) + "?token=";
  return url.startsWith(inicio) && /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(url.slice(inicio.length));
}

async function signStorageObjectForDelivery(
  db: SupabaseClient,
  organizationId: string,
  storagePath: string,
  bucket = "whatsapp-media",
): Promise<string> {
  const safePath = assertOrganizationStoragePath(organizationId, storagePath);
  try {
    const { env } = await import("@/lib/env");
    const { data, error } = await db.storage.from(bucket).createSignedUrl(safePath, SIGNED_URL_TTL_SECONDS);
    if (!error && typeof data?.signedUrl === "string" &&
        assinaturaDoObjeto(data.signedUrl, env.NEXT_PUBLIC_SUPABASE_URL, bucket, safePath)) {
      return data.signedUrl;
    }
  } catch {
    // O erro de transporte pode conter o endereço temporário.
  }
  throw new MediaInspectionError("Não foi possível assinar o arquivo de mídia no armazenamento para publicação.");
}

interface MediaAssetRow {
  source_kind: string;
  brand_id: string | null;
  archived_at: string | null;
  updated_at: string;
  sha256_hash: string | null;
  size_bytes: number | null;
  id: string;
  organization_id: string;
  media_type: InspectedMediaKind;
  mime_type: string | null;
  width: number | null;
  height: number | null;
  duration_seconds: number | string | null;
  alt_text: string | null;
  storage_bucket: string | null;
  storage_path: string | null;
  external_url: string | null;
  thumbnail_storage_path: string | null;
  thumbnail_url: string | null;
  estudio_export_ref: string | null;
}

/** A organização, a marca e a origem vêm do cadastro, inclusive para capas e caminhos antigos. */
export async function readDeliveryAsset(
  db: SupabaseClient,
  organizationId: string,
  item: MarketingMediaReference,
  brandId?: string | null,
): Promise<MediaAssetRow> {
  let query = db.from("marketing_media_assets" as never)
    .select("id,organization_id,brand_id,source_kind,media_type,mime_type,width,height,duration_seconds,alt_text,storage_bucket,storage_path,external_url,thumbnail_storage_path,thumbnail_url,estudio_export_ref,archived_at,updated_at,size_bytes,sha256_hash")
    .eq("organization_id", organizationId)
    .is("archived_at", null);
  if (item.asset_id) {
    query = query.eq("id", item.asset_id);
  } else if (item.estudio_export_ref) {
    query = query.eq("source_kind", "estudio_export").eq("estudio_export_ref", item.estudio_export_ref.trim());
  } else if (item.storage_path) {
    query = query.eq("storage_bucket", "whatsapp-media")
      .eq("storage_path", assertOrganizationStoragePath(organizationId, item.storage_path));
  } else {
    throw new MediaInspectionError("Selecione um arquivo da biblioteca.");
  }

  // Não escolha uma linha arbitrária quando houver dois cadastros para o mesmo caminho.
  const { data, error } = await query.maybeSingle();
  const asset = data as unknown as MediaAssetRow | null;
  if (error || !asset || !asset.id || asset.organization_id !== organizationId || asset.archived_at !== null ||
      (asset.brand_id !== null && (!brandId || asset.brand_id !== brandId)) ||
      asset.media_type !== item.type || (item.asset_id && asset.id !== item.asset_id) ||
      (item.storage_path && item.storage_path !== asset.storage_path) ||
      (item.url && (asset.storage_path || item.url !== asset.external_url)) ||
      (item.estudio_export_ref && (asset.source_kind !== "estudio_export" ||
        asset.estudio_export_ref !== item.estudio_export_ref.trim()))) {
    throw new MediaInspectionError("Arquivo indisponível para esta empresa, marca ou versão da postagem.");
  }

  if (asset.source_kind === "estudio_export") {
    if (!bucketDaExportacao(organizationId, { ...asset })) {
      throw new MediaInspectionError("Arquivo do Estúdio sem identificação válida na biblioteca.");
    }
  } else if (asset.storage_path) {
    if (!["upload", "derived_variant"].includes(asset.source_kind) ||
        !bucketDeLeituraDaMidia(organizationId, { ...asset }) ||
        !asset.storage_path.startsWith(organizationId + "/marketing/") ||
        asset.storage_path.startsWith(organizationId + "/marketing/estudio/")) {
      throw new MediaInspectionError("Arquivo ou local de armazenamento sem autorização.");
    }
    assertOrganizationStoragePath(organizationId, asset.storage_path);
  }
  // Para link HTTPS os dois cadastros gravam 0 se não souberem o tamanho.
  // É o mesmo caso da URL direta. Um arquivo privado nunca passa por aqui.
  if (asset.source_kind === "external_https" && asset.media_type === "image" &&
      asset.external_url && !asset.storage_path && !asset.estudio_export_ref && asset.size_bytes === 0) {
    return { ...asset, size_bytes: null };
  }
  return asset;
}

async function conferirUploadLocal(
  db: SupabaseClient,
  organizationId: string,
  asset: MediaAssetRow,
  brandId?: string | null,
) {
  if (asset.source_kind !== "upload" || asset.media_type !== "image") return;
  try {
    await conferirFotoDeUploadNaEntrega(db, organizationId, brandId, { ...asset });
  } catch {
    throw new MediaInspectionError("Não foi possível confirmar a foto da biblioteca. Confira o arquivo antes de publicar.");
  }
}

async function resolveCoverUrl(
  db: SupabaseClient,
  organizationId: string,
  item: MarketingMediaReference,
  brandId?: string | null,
  asset?: MediaAssetRow,
): Promise<string | null> {
  if (item.cover_url && item.cover_storage_path) {
    throw new MediaInspectionError("Escolha uma única origem para a capa.");
  }
  if (item.cover_url) return validateExternalMediaUrl(item.cover_url);
  const storagePath = item.cover_storage_path || asset?.thumbnail_storage_path;
  if (storagePath) {
    const cover = await readDeliveryAsset(db, organizationId, { type: "image", storage_path: storagePath }, brandId);
    if (!cover.storage_path || cover.storage_bucket !== "whatsapp-media") {
      throw new MediaInspectionError("Capa sem arquivo registrado nesta empresa.");
    }
    await conferirUploadLocal(db, organizationId, cover, brandId);
    return signStorageObjectForDelivery(db, organizationId, cover.storage_path, cover.storage_bucket);
  }
  return asset?.thumbnail_url ? validateExternalMediaUrl(asset.thumbnail_url) : null;
}

function parseNumericDuration(value: number | string | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Resolve qualquer referência de mídia (`asset_id`, `estudio_export_ref`, `storage_path` ou `url`)
 * em uma URL pronta e segura para o conector social, sem duplicar uploads já existentes.
 */
export async function resolveMediaForDelivery(
  db: SupabaseClient,
  organizationId: string,
  item: MarketingMediaReference,
  brandId?: string | null,
  opcoes?: { medirStory: boolean },
): Promise<ResolvedDeliveryMedia> {
  const driveOnly = await isMarketingDriveMode(db, organizationId);
  if (driveOnly && (!item.asset_id || item.url !== undefined || item.storage_path !== undefined ||
      item.estudio_export_ref !== undefined || item.cover_storage_path !== undefined || item.cover_url !== undefined)) {
    throw new MediaInspectionError(DRIVE_ONLY_MESSAGE);
  }
  if (item.asset_id || item.estudio_export_ref || item.storage_path) {
    const asset = await readDeliveryAsset(db, organizationId, item, brandId);
    if (asset.source_kind === "google_drive") {
      if (!item.asset_id || item.type !== "video" || !item.drive_version) {
        throw new MediaInspectionError(DRIVE_ONLY_MESSAGE);
      }
      const driveAsset = await readDriveAsset(db, organizationId, asset.id);
      if (!driveAsset || driveAsset.reviewStatus !== "approved" || driveAsset.version !== item.drive_version) {
        throw new MediaInspectionError("Selecione a versão aprovada do vídeo no Drive. Uma alteração exige nova aprovação.");
      }
      return {
        type: "video", url: createDriveDeliveryUrl(organizationId, asset.id, driveAsset.version),
        mimeType: driveAsset.mimeType, width: asset.width, height: asset.height, sizeBytes: driveAsset.sizeBytes,
        durationSeconds: parseNumericDuration(asset.duration_seconds),
        altText: item.alt_text ?? asset.alt_text, coverUrl: null, sourceKind: "asset", assetId: asset.id,
      };
    }
    let medidas: MedidasDaFoto | null = null;
    if (driveOnly) {
      if (item.type !== "image" || item.drive_version || asset.source_kind !== "upload" ||
          !asset.storage_path || asset.external_url || asset.estudio_export_ref) {
        throw new MediaInspectionError(DRIVE_ONLY_MESSAGE);
      }
      try {
        if (opcoes?.medirStory) {
          medidas = (await medirFotoDaBiblioteca(db, organizationId, item, brandId, { ...asset })).medidas;
        } else {
          await conferirFotoDaBiblioteca(db, organizationId, item, brandId, { ...asset });
        }
      } catch {
        throw new MediaInspectionError("Não foi possível confirmar a foto da biblioteca. Confira o arquivo antes de publicar.");
      }
    }
    if (asset.storage_path && item.type === "image" && (item.cover_url || item.cover_storage_path)) {
      throw new MediaInspectionError("Não forneça uma capa separada para a foto da biblioteca.");
    }
    const coverUrl = driveOnly || asset.media_type === "image" ? null :
      await resolveCoverUrl(db, organizationId, item, brandId, asset);
    let url: string;
    if (asset.storage_path && asset.storage_bucket) {
      if (!driveOnly && opcoes?.medirStory && item.type === "image") {
        try {
          medidas = await medirFotoPrivadaDoStory(db, organizationId, brandId, { ...asset }, item.mime_type);
        } catch {
          throw new MediaInspectionError("Não foi possível confirmar a foto da biblioteca. Confira o arquivo antes de publicar.");
        }
      } else if (!driveOnly) {
        await conferirUploadLocal(db, organizationId, asset, brandId);
      }
      if (opcoes?.medirStory && item.type === "image" &&
          (!medidas || medidas.width * 16 !== medidas.height * 9)) {
        throw new MediaInspectionError("Use uma foto vertical de proporção 9:16 no Story.");
      }
      url = await signStorageObjectForDelivery(db, organizationId, asset.storage_path, asset.storage_bucket);
    } else if (asset.source_kind === "external_https" && asset.external_url) {
      url = await validateExternalMediaUrl(asset.external_url);
    } else {
      throw new MediaInspectionError("O ativo da biblioteca não possui endereço ou arquivo disponível.");
    }
    return {
      type: asset.media_type,
      url,
      mimeType: asset.mime_type ?? item.mime_type ?? null,
      width: medidas?.width ?? asset.width ?? item.width ?? null,
      height: medidas?.height ?? asset.height ?? item.height ?? null,
      durationSeconds: parseNumericDuration(asset.duration_seconds) ?? item.duration_seconds ?? null,
      altText: item.alt_text ?? (asset.alt_text || null),
      coverUrl,
      sourceKind: item.asset_id ? "asset" : item.estudio_export_ref ? "estudio_ref" : "storage",
      assetId: asset.id,
      sizeBytes: asset.size_bytes,
    };
  }

  // Só uma URL pública não exige cadastro prévio na biblioteca da empresa.
  if (item.url) {
    const safeUrl = await validateExternalMediaUrl(item.url);
    const coverUrl = await resolveCoverUrl(db, organizationId, item, brandId);
    return {
      type: item.type,
      url: safeUrl,
      mimeType: item.mime_type ?? null,
      width: item.width ?? null,
      height: item.height ?? null,
      durationSeconds: item.duration_seconds ?? null,
      altText: item.alt_text ?? null,
      coverUrl,
      sourceKind: "external_url",
      assetId: null,
      sizeBytes: null,
    };
  }

  throw new MediaInspectionError("Mídia indisponível ou sem origem definida.");
}
