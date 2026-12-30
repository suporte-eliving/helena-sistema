import type { MarketingMediaReference } from "@/lib/channels/marketing/contracts";
import type { MarketingMediaAssetRecord, MarketingWorkspaceContext } from "./types";

type Contexto = Pick<MarketingWorkspaceContext, "activeOrg" | "selectedBrandId" | "brands">;

export function midiaDisponivel(ctx: Contexto, item: MarketingMediaAssetRecord) {
  if (item.organizationId !== ctx.activeOrg.id) return false;
  if (ctx.selectedBrandId && ctx.selectedBrandId !== item.brandId) return false;
  if (item.brandId && !ctx.brands.some((b) => b.id === item.brandId && b.organization_id === ctx.activeOrg.id)) return false;
  return Boolean(
    (item.storageBucket && item.storagePath?.startsWith(ctx.activeOrg.id + "/")) ||
    item.publicUrl || item.estudioExportRef?.startsWith(ctx.activeOrg.id + "/"),
  );
}

export function linkDaBiblioteca(item: MarketingMediaAssetRecord): string {
  const q = new URLSearchParams({ modo: "nova", fonte: "biblioteca", midia: item.id });
  if (item.brandId) q.set("marca", item.brandId);
  return "/app/marketing/postagens?" + q.toString();
}

export function selecionarMidiaInicial(
  ctx: Contexto,
  params: { modo?: string; editar?: string; midia?: string; versao?: string; marca?: string; fonte?: string },
  items: MarketingMediaAssetRecord[],
  bibliotecaAtiva: boolean,
): MarketingMediaAssetRecord | null {
  if (!bibliotecaAtiva || params.editar != null || params.modo !== "nova" || !params.midia ||
      params.versao != null || (params.fonte != null && params.fonte !== "biblioteca")) return null;
  if (params.marca && params.marca !== "all" && params.marca !== ctx.selectedBrandId) return null;
  const matches = items.filter((item) => item.id === params.midia && midiaDisponivel(ctx, item));
  return matches.length === 1 ? matches[0] ?? null : null;
}

export { medidasDaImagemExterna } from "@/lib/channels/marketing/contracts";

// Não faça requisições para identificar o arquivo. Só a extensão do caminho é
// uma pista. Um nome na consulta ou no fragmento pode se referir a outra mídia.
export function mimeDaFotoNoLink(endereco: string) {
  try {
    const caminho = new URL(endereco.trim()).pathname;
    if (/\.jpe?g$/i.test(caminho)) return "image/jpeg";
    if (/\.png$/i.test(caminho)) return "image/png";
    if (/\.webp$/i.test(caminho)) return "image/webp";
    if (/\.gif$/i.test(caminho)) return "image/gif";
  } catch {
    // O editor pode estar recebendo o endereço caractere por caractere.
  }
  return "";
}

// O servidor resolve o arquivo por empresa e ID. Endereços de prévia não pertencem ao rascunho.
export function referenciaDaBiblioteca(item: MarketingMediaAssetRecord, order: number): MarketingMediaReference {
  return {
    asset_id: item.id,
    type: item.mediaType,
    mime_type: item.mimeType,
    alt_text: item.altText || undefined,
    width: item.width ?? undefined,
    height: item.height ?? undefined,
    duration_seconds: item.durationSeconds ?? undefined,
    order,
  };
}
