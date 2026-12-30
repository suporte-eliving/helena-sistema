import { createHash } from "node:crypto";
import { isUint8Array } from "node:util/types";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { MarketingMediaReference } from "@/lib/channels/marketing/contracts";
import { bucketDaExportacao } from "@/lib/channels/marketing/arquivo-do-estudio";
import { assertOrgOperante } from "@/lib/organizacao/operante";

const MAX_BYTES = 8 * 1024 * 1024;
const BUCKET = "whatsapp-media";
const EXTENSAO = new Map([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"]]);
const ARQUIVO = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/;
const CAMPOS_DA_FOTO = new Set(["type", "asset_id", "alt_text", "width", "height", "mime_type", "order"]);
const OUTRAS_ORIGENS = [
  "external_url", "thumbnail_storage_path", "thumbnail_url", "estudio_export_ref", "estudio_project_id",
  "parent_asset_id", "target_network_variant", "drive_file_id", "drive_version", "drive_source_revision",
];
const IDENTIDADE = [
  "id", "organization_id", "brand_id", "archived_at", "source_kind", "media_type", "mime_type",
  "storage_bucket", "storage_path", "size_bytes", "sha256_hash", "updated_at",
];

type Foto = Record<string, unknown> & {
  id: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  sha256_hash: string;
};

function caminhoValido(orgId: string, path: string, mime: string): boolean {
  if (!orgId || !/^[A-Za-z0-9_-]+$/.test(orgId)) return false;
  const parts = path.split("/");
  const [org, pasta, data, nome] = parts;
  if (parts.length !== 4 || org !== orgId || pasta !== "marketing" || !data || !nome ||
      !/^\d{4}-\d{2}-\d{2}$/.test(data) || !EXTENSAO.has(mime) ||
      ARQUIVO.exec(nome)?.[1] !== EXTENSAO.get(mime)) return false;
  const date = new Date(data);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === data;
}

function tamanhoValido(size: unknown): size is number {
  return typeof size === "number" && Number.isSafeInteger(size) && size > 0 && size <= MAX_BYTES;
}

/** Filtro de cadastro para o seletor. Na entrega também se verificam os bytes do arquivo. */
export function fotoDaBibliotecaValida(
  row: Record<string, unknown>,
  orgId: string,
  brandId?: string | null,
): row is Foto {
  return row.organization_id === orgId && row.archived_at === null &&
    (row.brand_id === null || (!!brandId && row.brand_id === brandId)) &&
    typeof row.id === "string" && row.id.trim().length > 0 &&
    row.source_kind === "upload" && row.media_type === "image" && row.storage_bucket === BUCKET &&
    typeof row.storage_path === "string" && typeof row.mime_type === "string" &&
    caminhoValido(orgId, row.storage_path, row.mime_type) && tamanhoValido(row.size_bytes) &&
    typeof row.sha256_hash === "string" && /^[a-f0-9]{64}$/.test(row.sha256_hash) &&
    OUTRAS_ORIGENS.every((campo) => row[campo] === null);
}

function dimensoesValidas(w: number, h: number) {
  return w > 0 && h > 0 && w <= 32768 && h <= 32768;
}

// Este módulo também é chamado pelo inspetor de entrega. Mantemos o exame de
// assinatura e dimensões independente para não importar o inspetor de volta.
export type MedidasDaFoto = { width: number; height: number };
export type FotoMedida = { sha256: string; medidas: MedidasDaFoto | null };

// O navegador exibe o quadro na orientação EXIF. Leia apenas o campo Orientation
// do primeiro diretório TIFF, sem copiar ou persistir o restante dos metadados.
function orientacao(tiff: Buffer): number | null {
  const ordem = tiff.toString("latin1", 0, 2);
  if (tiff.length < 8 || (ordem !== "II" && ordem !== "MM")) return null;
  const ler16 = (p: number) => ordem === "II" ? tiff.readUInt16LE(p) : tiff.readUInt16BE(p);
  if (ler16(2) !== 42) return null;
  const pos = ordem === "II" ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
  if (pos < 8 || pos + 2 > tiff.length) return null;
  const n = ler16(pos);
  if (pos + 2 + n * 12 > tiff.length) return null;
  let valor: number | undefined;
  for (let i = pos + 2; i < pos + 2 + n * 12; i += 12) {
    if (ler16(i) !== 0x0112) continue;
    const qtd = ordem === "II" ? tiff.readUInt32LE(i + 4) : tiff.readUInt32BE(i + 4);
    const v = ler16(i + 8);
    if (valor !== undefined || ler16(i + 2) !== 3 || qtd !== 1 || v < 1 || v > 8) return null;
    valor = v;
  }
  return valor ?? 1;
}

function quadro(width: number, height: number, exif?: number | null): MedidasDaFoto | null {
  if (exif === null) return null;
  return exif && exif >= 5 ? { width: height, height: width } : { width, height };
}

function pngValido(b: Buffer): MedidasDaFoto | null | false {
  if (b.length < 45 || b.toString("hex", 0, 8) !== "89504e470d0a1a0a" ||
      b.readUInt32BE(8) !== 13 || b.toString("latin1", 12, 16) !== "IHDR" ||
      !dimensoesValidas(b.readUInt32BE(16), b.readUInt32BE(20))) return false;
  let pixels = false;
  let exif: number | null | undefined;
  for (let i = 33; i + 12 <= b.length;) {
    const n = b.readUInt32BE(i);
    const tag = b.toString("latin1", i + 4, i + 8);
    i += n + 12;
    if (i > b.length || tag === "acTL" || tag === "IHDR") return false;
    if (tag === "IDAT" && n > 0) pixels = true;
    if (tag === "eXIf") exif = exif === undefined ? orientacao(b.subarray(i - n - 4, i - 4)) : null;
    if (tag === "IEND") {
      if (n || !pixels || i !== b.length) return false;
      return quadro(b.readUInt32BE(16), b.readUInt32BE(20), exif);
    }
  }
  return false;
}

function jpegValido(b: Buffer): MedidasDaFoto | null | false {
  if (b.length < 12 || b.readUInt16BE(0) !== 0xffd8 || b.readUInt16BE(b.length - 2) !== 0xffd9) return false;
  let medidas: MedidasDaFoto | undefined;
  let exif: number | null | undefined;
  for (let i = 2; i + 4 <= b.length;) {
    if (b[i] !== 0xff) return false;
    while (b[i] === 0xff) i++;
    if (i + 3 > b.length) return false;
    const marker = b[i++]!;
    const n = b.readUInt16BE(i);
    if (n < 2 || i + n > b.length - 2) return false;
    if (marker === 0xe1 && n >= 8 && b.toString("latin1", i + 2, i + 8) === "Exif\0\0") {
      exif = exif === undefined ? orientacao(b.subarray(i + 8, i + n)) : null;
    }
    if (marker === 0xda) {
      if (!medidas || n < 6 || i + n >= b.length - 2) return false;
      return quadro(medidas.width, medidas.height, exif);
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (n < 8 || !dimensoesValidas(b.readUInt16BE(i + 5), b.readUInt16BE(i + 3))) return false;
      if (medidas) return false;
      medidas = { width: b.readUInt16BE(i + 5), height: b.readUInt16BE(i + 3) };
    }
    i += n;
  }
  return false;
}

function webpValido(b: Buffer) {
  if (b.length < 26 || b.toString("latin1", 0, 4) !== "RIFF" || b.readUInt32LE(4) !== b.length - 8 ||
      b.toString("latin1", 8, 12) !== "WEBP") return false;
  let quadro = false;
  for (let i = 12; i < b.length;) {
    if (i + 8 > b.length) return false;
    const tag = b.toString("latin1", i, i + 4);
    const n = b.readUInt32LE(i + 4);
    const start = i + 8;
    i = start + n + (n % 2);
    if (i > b.length || tag === "ANIM" || tag === "ANMF") return false;
    if (tag === "VP8X" && (n !== 10 || (b[start]! & 2) !== 0 ||
        !dimensoesValidas(b.readUIntLE(start + 4, 3) + 1, b.readUIntLE(start + 7, 3) + 1))) return false;
    if (tag === "VP8 ") {
      if (quadro || n < 10 || b.readUIntBE(start + 3, 3) !== 0x9d012a ||
          !dimensoesValidas(b.readUInt16LE(start + 6) & 0x3fff, b.readUInt16LE(start + 8) & 0x3fff)) return false;
      quadro = true;
    }
    if (tag === "VP8L") {
      if (quadro || n < 5 || b[start] !== 0x2f || (b[start + 4]! & 0xe0) !== 0) return false;
      quadro = true;
    }
  }
  return quadro;
}

async function lerFoto(db: SupabaseClient, path: string, size: number, bucket = BUCKET): Promise<Buffer> {
  const { data, error } = await db.storage.from(bucket)
    .download(path, {}, { signal: AbortSignal.timeout(20_000), cache: "no-store" }).asStream();
  if (error || !data) throw new Error("Foto indisponível.");
  const reader = data.getReader();
  let total = 0;
  // Só o cadastro histórico da API admite tamanho desconhecido (zero).
  // A API aceita até 15 MiB. A tela continua exigindo tamanho positivo de até 8 MiB.
  const limite = size || 15 * 1024 * 1024;
  const bytes = Buffer.alloc(limite);
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (!isUint8Array(part.value) || total + part.value.byteLength > limite) {
        throw new Error("Tamanho da foto divergente.");
      }
      bytes.set(part.value, total);
      total += part.value.byteLength;
    }
    if (!total || (size && total !== size)) throw new Error("Foto incompleta.");
    return bytes.subarray(0, total);
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    throw err;
  } finally {
    reader.releaseLock();
  }
}

function medirQuadro(bytes: Buffer, mime: string): MedidasDaFoto | null | false {
  if (mime === "image/jpeg") return jpegValido(bytes);
  if (mime === "image/png") return pngValido(bytes);
  return mime === "image/webp" && webpValido(bytes) ? null : false;
}

export async function conferirUploadDeFoto(
  db: SupabaseClient, orgId: string, storagePath: string, mime: string, size: number,
): Promise<string> {
  return (await medirUploadDeFoto(db, orgId, storagePath, mime, size)).sha256;
}

export async function medirUploadDeFoto(
  db: SupabaseClient,
  orgId: string,
  storagePath: string,
  mime: string,
  size: number,
): Promise<FotoMedida> {
  if (!caminhoValido(orgId, storagePath, mime) || !tamanhoValido(size)) {
    throw new Error("Use uma foto JPG, PNG ou WebP de até 8 MiB na biblioteca da empresa.");
  }
  let bytes: Buffer;
  try {
    await assertOrgOperante(db, orgId);
    bytes = await lerFoto(db, storagePath, size);
  } catch {
    throw new Error("Não foi possível confirmar o arquivo da foto nesta empresa.");
  }
  const medidas = medirQuadro(bytes, mime);
  if (medidas === false) throw new Error("A foto não corresponde ao formato informado ou está incompleta.");
  return { sha256: createHash("sha256").update(bytes).digest("hex"), medidas };
}

export async function conferirFotoDaBiblioteca(
  db: SupabaseClient, orgId: string, item: MarketingMediaReference,
  brandId?: string | null, prev?: Record<string, unknown>,
): Promise<void> {
  await medirFotoDaBiblioteca(db, orgId, item, brandId, prev);
}

export async function medirFotoDaBiblioteca(
  db: SupabaseClient,
  orgId: string,
  item: MarketingMediaReference,
  brandId?: string | null,
  prev?: Record<string, unknown>,
): Promise<FotoMedida> {
  if (item.type !== "image" || !item.asset_id?.trim() ||
      Object.entries(item).some(([name, value]) => value !== undefined && !CAMPOS_DA_FOTO.has(name))) {
    throw new Error("Selecione somente a foto cadastrada na biblioteca, sem fornecer outros endereços ou capas.");
  }
  const { data, error } = await db.from("marketing_media_assets")
    .select([...IDENTIDADE, ...OUTRAS_ORIGENS].join(","))
    .eq("organization_id", orgId).eq("id", item.asset_id).is("archived_at", null).maybeSingle();
  const row = data as unknown as Record<string, unknown> | null;
  if (error || !row || !fotoDaBibliotecaValida(row, orgId, brandId) || row.id !== item.asset_id ||
      (item.mime_type !== undefined && item.mime_type !== row.mime_type) ||
      (prev && IDENTIDADE.some((field) => prev[field] !== row[field]))) {
    throw new Error("Foto indisponível para esta empresa, marca ou versão da postagem.");
  }
  const foto = await medirUploadDeFoto(db, orgId, row.storage_path, row.mime_type, row.size_bytes);
  if (foto.sha256 !== row.sha256_hash) {
    throw new Error("A foto foi alterada desde o cadastro. Selecione o arquivo novamente.");
  }
  return foto;
}

/** Fora do Drive, também há uploads da API com nome mensal e cadastros anteriores sem hash. */
export async function conferirFotoDeUploadNaEntrega(
  db: SupabaseClient,
  orgId: string,
  brandId: string | null | undefined,
  row: Record<string, unknown>,
): Promise<MedidasDaFoto | null> {
  const { id, storage_path: path, mime_type: mime, size_bytes: size, sha256_hash: hash } = row;
  if (!orgId || row.organization_id !== orgId || row.archived_at !== null ||
      (row.brand_id !== null && (!brandId || row.brand_id !== brandId)) ||
      row.source_kind !== "upload" || row.media_type !== "image" || row.storage_bucket !== BUCKET ||
      typeof id !== "string" || !id || typeof path !== "string" || !path.startsWith(orgId + "/marketing/") ||
      path.startsWith(orgId + "/marketing/estudio/") || /[\\?#%]|\.\./.test(path) ||
      path.split("/").some((p) => !p || p === ".") ||
      typeof mime !== "string" || (!EXTENSAO.has(mime) && mime !== "image/gif") ||
      typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > 15 * 1024 * 1024 ||
      (hash !== null && (typeof hash !== "string" || !/^[a-f0-9]{64}$/i.test(hash)))) {
    throw new Error("Dados do arquivo inválidos.");
  }
  if (hash && caminhoValido(orgId, path, mime)) {
    // O caminho pode ter vindo de uma capa ou da API. O ID é o do registro autorizado.
    return (await medirFotoDaBiblioteca(db, orgId, { type: "image", asset_id: id }, brandId, row)).medidas;
  }
  await assertOrgOperante(db, orgId);
  const bytes = await lerFoto(db, path, size);
  if (hash && createHash("sha256").update(bytes).digest("hex") !== hash.toLowerCase()) {
    throw new Error("Conteúdo divergente do cadastro.");
  }
  if (mime === "image/gif" && bytes.length >= 14 && /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6)) &&
      dimensoesValidas(bytes.readUInt16LE(6), bytes.readUInt16LE(8)) && bytes.at(-1) === 0x3b) return null;
  const medidas = medirQuadro(bytes, mime);
  if (medidas === false) throw new Error("Formato de imagem incompatível.");
  return medidas;
}

/** Acesso só após resolver o ativo do destino. Não baixa imagens públicas ou externas. */
export async function medirFotoPrivadaDoStory(
  db: SupabaseClient,
  orgId: string,
  brandId: string | null | undefined,
  row: Record<string, unknown>,
  mimeDaVersao?: string | null,
): Promise<MedidasDaFoto | null> {
  try {
    if (row.source_kind === "upload") return await conferirFotoDeUploadNaEntrega(db, orgId, brandId, row);
    const path = row.storage_path;
    const size = row.size_bytes ?? 0;
    const mime = row.mime_type ?? mimeDaVersao;
    const bucket = row.source_kind === "estudio_export" ? bucketDaExportacao(orgId, row) :
      row.source_kind === "derived_variant" && row.storage_bucket === BUCKET &&
      typeof path === "string" && !path.startsWith(orgId + "/marketing/estudio/") ? BUCKET : null;
    if (!orgId || !bucket || row.organization_id !== orgId || row.archived_at !== null ||
        (row.brand_id !== null && (!brandId || brandId !== row.brand_id)) || row.media_type !== "image" ||
        typeof path !== "string" || !path.startsWith(orgId + "/marketing/") || path !== path.trim() ||
        /[\\?#%]|\.\./.test(path) || path.split("/").some((p) => !p || p === ".") ||
        (mime !== "image/jpeg" && mime !== "image/png") ||
        typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > MAX_BYTES) return null;
    await assertOrgOperante(db, orgId);
    const bytes = await lerFoto(db, path, size, bucket);
    if (row.sha256_hash != null && (typeof row.sha256_hash !== "string" ||
        createHash("sha256").update(bytes).digest("hex") !== row.sha256_hash.toLowerCase())) return null;
    return medirQuadro(bytes, mime) || null;
  } catch {
    throw new Error("Não foi possível confirmar a foto da biblioteca. Confira o arquivo antes de publicar.");
  }
}
