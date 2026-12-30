import { conferirFotoDaBiblioteca, medirFotoDaBiblioteca, type FotoMedida } from "@/lib/marketing/foto-da-biblioteca";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MarketingMediaReference } from "@/lib/channels/marketing/contracts";
import { readDriveAsset } from "@/lib/marketing/drive";

export async function isMarketingDriveMode(db: SupabaseClient, organizationId: string): Promise<boolean> {
  const { data, error } = await db.from("marketing_drive_sources")
    .select("organization_id").eq("organization_id", organizationId).maybeSingle();
  if (error) throw new Error("Não foi possível verificar a fonte de mídias desta empresa.");
  return Boolean(data);
}

export const DRIVE_ONLY_MESSAGE = "Envie o vídeo à pasta do Google Drive e aprove-o em Marketing → Mídias.";

export async function validateDriveMediaReferences(
  db: SupabaseClient, org: string, items: MarketingMediaReference[], brandId?: string | null,
  medidas?: Map<string, FotoMedida>,
) {
  if (items.length === 0) return;
  if (!(await isMarketingDriveMode(db, org))) return;
  for (const item of items) {
    if (item.type === "image") {
      if (medidas && item.asset_id) {
        medidas.set(item.asset_id, await medirFotoDaBiblioteca(db, org, item, brandId));
      } else {
        await conferirFotoDaBiblioteca(db, org, item, brandId);
      }
      continue;
    }
    if (item.type !== "video" || !item.asset_id || !item.drive_version || item.url || item.storage_path || item.estudio_export_ref || item.cover_url || item.cover_storage_path) {
      throw new Error(DRIVE_ONLY_MESSAGE);
    }
    const file = await readDriveAsset(db, org, item.asset_id);
    if (!file || file.reviewStatus !== "approved" || file.version !== item.drive_version) {
      throw new Error("O vídeo selecionado precisa de aprovação ou mudou no Drive. Selecione a versão aprovada novamente.");
    }
  }
}
