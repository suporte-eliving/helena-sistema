import { createHash } from "node:crypto";

import { BUCKET_MIDIA_SOCIAL } from "@/lib/video-approval/types";

export function estudioMarketingAssetIdentity(organizationId: string, assetId: string) {
  const h = createHash("sha256").update(`${organizationId}:${assetId}`).digest("hex");
  return { objectKey: h, id: `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}` };
}

export type BucketDoEstudio = typeof BUCKET_MIDIA_SOCIAL | "whatsapp-media";

/** Somente os arquivos registrados pelo servidor podem usar o repositório de vídeo. */
export function bucketDaExportacao(
  orgId: string,
  row: Record<string, unknown>,
): BucketDoEstudio | null {
  if (row.organization_id !== orgId || !orgId || row.source_kind !== "estudio_export" ||
      typeof row.estudio_export_ref !== "string" || !row.estudio_export_ref.trim() ||
      typeof row.storage_path !== "string" ||
      (row.storage_bucket !== "whatsapp-media" && row.storage_bucket !== BUCKET_MIDIA_SOCIAL)) return null;
  const expected = estudioMarketingAssetIdentity(orgId, row.estudio_export_ref);
  if (row.id !== expected.id) return null;
  const prefix = `${orgId}/marketing/estudio/${expected.objectKey}.`;
  if (!row.storage_path.startsWith(prefix)) return null;
  const extension = row.storage_path.slice(prefix.length);
  if (row.media_type === "video" ? !/^(mp4|mov|webm)$/.test(extension) :
      row.media_type !== "image" || !/^(png|jpe?g|webp)$/.test(extension)) return null;
  return row.storage_bucket;
}

export function bucketDeLeituraDaMidia(orgId: string, row: Record<string, unknown>): BucketDoEstudio | null {
  if (row.organization_id !== orgId) return null;
  if (row.storage_bucket === BUCKET_MIDIA_SOCIAL) return bucketDaExportacao(orgId, row);
  return row.storage_bucket === "whatsapp-media" ? row.storage_bucket : null;
}
