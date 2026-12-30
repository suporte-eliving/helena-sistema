import { medirFotoPrivadaDoStory, type FotoMedida } from "@/lib/marketing/foto-da-biblioteca";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MarketingMediaReference } from "./contracts";
import {
  impedimentoDosArquivosInstagram,
  formatoDeFotosDoDestino,
  somenteVideosInstagram,
  type DadosDaFoto,
} from "./instagram-imagens";
import { readDeliveryAsset } from "./media-inspector";
import { resolveEffectiveTargetPayload, type MarketingDraft } from "./workflow-model";

/** Não assina nem acessa URLs externas. Um Story privado exige aferir o próprio arquivo. */
async function dadosDaFoto(
  db: SupabaseClient,
  orgId: string,
  ref: MarketingMediaReference,
  marca: string | null | undefined,
  story: boolean,
  medidas?: ReadonlyMap<string, FotoMedida>,
): Promise<DadosDaFoto> {
  if (ref.url) {
    return { type: ref.type, url: ref.url.trim(), mimeType: ref.mime_type, width: ref.width, height: ref.height };
  }
  const asset = await readDeliveryAsset(db, orgId, ref, marca);
  const dados = {
    type: asset.media_type, assetId: asset.id, altText: ref.alt_text ?? asset.alt_text,
    mimeType: asset.mime_type ?? ref.mime_type, sizeBytes: asset.size_bytes,
    width: asset.width ?? ref.width, height: asset.height ?? ref.height,
  };
  if (asset.source_kind !== "google_drive" && asset.storage_path && asset.storage_bucket &&
      !ref.cover_url && !ref.cover_storage_path) {
    if (story) {
      const anterior = medidas?.get(asset.id);
      const tamanho = anterior && asset.source_kind === "upload" && anterior.sha256 === asset.sha256_hash
        ? anterior.medidas : await medirFotoPrivadaDoStory(db, orgId, marca, { ...asset }, ref.mime_type);
      if (!tamanho) throw new Error("Use uma foto vertical de proporção 9:16 no Story.");
      return { ...dados, ...tamanho, storagePath: asset.storage_path };
    }
    return { ...dados, storagePath: asset.storage_path };
  }
  if (!asset.storage_path && asset.source_kind === "external_https" && asset.external_url) {
    return { ...dados, url: asset.external_url };
  }
  throw new Error("Arquivo indisponível para esta empresa, marca ou versão da postagem.");
}

export async function validarFotosInstagram(
  db: SupabaseClient, orgId: string, postagem: MarketingDraft, medidas?: ReadonlyMap<string, FotoMedida>,
) {
  // O mesmo ativo pode aparecer em vários destinos. Nunca compartilhe esta
  // leitura entre empresas, solicitações ou referências com metadados distintos.
  const consultadas = new Map<string, DadosDaFoto>();
  for (const alvo of postagem.targets) {
    const formato = formatoDeFotosDoDestino(alvo);
    if (!formato) continue;
    const destino = resolveEffectiveTargetPayload(postagem, alvo);
    if (somenteVideosInstagram(destino)) continue;
    const problema = formato.impedimento(destino);
    if (problema) throw new Error(problema);
    const fotos: (DadosDaFoto | null)[] = [];
    for (const ref of destino.mediaItems) {
      if (ref.type === "video") {
        fotos.push(null);
        continue;
      }
      const story = destino.contentType === "story";
      const chave = JSON.stringify([story, ref]);
      let foto = consultadas.get(chave);
      if (!foto) {
        foto = await dadosDaFoto(db, orgId, ref, postagem.brand_id, story, medidas);
        consultadas.set(chave, foto);
      }
      fotos.push(foto);
    }
    const impedimento = impedimentoDosArquivosInstagram(destino, fotos);
    if (impedimento) throw new Error(impedimento);
  }
}
