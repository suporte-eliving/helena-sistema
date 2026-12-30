import { bucketDeLeituraDaMidia } from "@/lib/channels/marketing/arquivo-do-estudio";
import { isSafePublicHttpsMediaUrl } from "@/lib/channels/marketing/contracts";
import { assertOrganizationStoragePath } from "@/lib/channels/marketing/media-inspector";
import type { createAdminClient } from "@/lib/supabase/admin";

// Registros anteriores à validação de cadastro também podem ser exibidos.
// A lista não baixa a URL nem abre consulta a um provedor.
export function urlPublicaDaMidia(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 3000 || /[\s\\]/.test(value)) return null;
  if (!isSafePublicHttpsMediaUrl(value)) return null;
  const host = new URL(value).hostname;
  return host.endsWith(".") || !host.includes(".") ? null : value;
}

export function caminhoDaMidia(orgId: string, value: unknown): string | null {
  if (typeof value !== "string" || !orgId || /[?#]|%[a-f\d]{2}/i.test(value)) return null;
  try {
    const path = assertOrganizationStoragePath(orgId, value);
    return path.length > orgId.length + 1 ? path : null;
  } catch {
    return null;
  }
}

export function origemDaMidia(orgId: string, row: Record<string, unknown>) {
  const bucket = bucketDeLeituraDaMidia(orgId, row);
  return {
    external_url: urlPublicaDaMidia(row.external_url),
    thumbnail_url: urlPublicaDaMidia(row.thumbnail_url),
    storage_bucket: bucket,
    storage_path: bucket ? caminhoDaMidia(orgId, row.storage_path) : null,
    // O vínculo da exportação do Estúdio comprova só o objeto principal.
    thumbnail_storage_path:
      bucket === "whatsapp-media" ? caminhoDaMidia(orgId, row.thumbnail_storage_path) : null,
  };
}

export async function previaDaMidia(
  db: ReturnType<typeof createAdminClient>,
  orgId: string,
  origin: ReturnType<typeof origemDaMidia>,
  thumbnail = false,
): Promise<string | null> {
  const remote = thumbnail ? origin.thumbnail_url : origin.external_url;
  if (remote) return remote;
  const path = caminhoDaMidia(
    orgId,
    thumbnail ? origin.thumbnail_storage_path : origin.storage_path,
  );
  if (!path || !origin.storage_bucket || (thumbnail && origin.storage_bucket !== "whatsapp-media")) {
    return null;
  }
  try {
    const { data, error } = await db.storage
      .from(origin.storage_bucket)
      .createSignedUrl(path, 3600);
    return error ? null : (data?.signedUrl ?? null);
  } catch {
    return null;
  }
}
