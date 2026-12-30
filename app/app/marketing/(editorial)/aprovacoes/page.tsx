import type { Metadata } from "next";
import { traduzir } from "@/lib/i18n/dicionario";
import { urlPublicaDaMidia } from "@/lib/marketing/previa-da-midia";

import { MarketingApprovalsView } from "@/components/marketing/MarketingApprovalsView";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadApprovalsData, loadMediaLibraryData } from "@/app/app/marketing/_lib/queries";
import type { MarketingMediaAssetRecord, MarketingPostRecord } from "@/app/app/marketing/_lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Aprovações de Marketing" };

export default async function MarketingApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ marca?: string; consolidado?: string; post?: string; pagina?: string; organization_id?: string }>;
}) {
  const params = await searchParams;
  const { ctx, db, effectiveOrgIds } = await loadMarketingWorkspaceContext(params);
  if (params.organization_id !== undefined && params.organization_id !== ctx.activeOrg.id) {
    return <p role="alert" className="rounded-lg border bg-surface p-4 text-sm">
      {traduzir("Postagem indisponível. Confira a empresa ativa.", ctx.idioma)}
    </p>;
  }
  const page = Math.min(1_000_000, Math.max(1, Number.parseInt(params.pagina ?? "1", 10) || 1));

  const [approvals, mediaLibrary] = await Promise.all([
    loadApprovalsData(db, ctx, effectiveOrgIds, { page, postId: params.post }),
    // A revisão de uma marca também pode usar mídias sem marca da mesma empresa.
    loadMediaLibraryData(db, { ...ctx, selectedBrandId: null }, [ctx.activeOrg.id]),
  ]);

  type Item = MarketingPostRecord["mediaItems"][number];
  const porId = new Map<string, MarketingMediaAssetRecord>();
  const porCaminho = new Map<string, MarketingMediaAssetRecord | null>();
  const porExportacao = new Map<string, MarketingMediaAssetRecord | null>();
  for (const asset of mediaLibrary.assets) {
    if (asset.organizationId !== ctx.activeOrg.id) continue;
    porId.set(asset.id, asset);
    if (asset.storagePath) {
      porCaminho.set(asset.storagePath, porCaminho.has(asset.storagePath) ? null : asset);
    }
    if (asset.sourceKind === "estudio_export" && asset.estudioExportRef) {
      porExportacao.set(asset.estudioExportRef, porExportacao.has(asset.estudioExportRef) ? null : asset);
    }
  }

  const enrichedPosts: MarketingPostRecord[] = approvals.posts.map((post) => {
    if (post.organizationId !== ctx.activeOrg.id) return post;
    const previa = (item: Item): Item => {
      const indisponivel = { ...item, url: undefined };
      if (item.drive_version) {
        if (!item.asset_id || item.type !== "video" || item.url || item.storage_path || item.estudio_export_ref) {
          return indisponivel;
        }
        return { ...item, url: `/api/v1/marketing/drive/${encodeURIComponent(item.asset_id)}/preview?version=${encodeURIComponent(item.drive_version)}` };
      }
      if (!item.asset_id && !item.storage_path && !item.estudio_export_ref) {
        return { ...item, url: urlPublicaDaMidia(item.url) ?? undefined };
      }
      // Uma referência de biblioteca nunca deve cair na URL ou no caminho de outro cadastro.
      const asset = item.asset_id ? porId.get(item.asset_id)
        : item.estudio_export_ref ? porExportacao.get(item.estudio_export_ref)
        : item.storage_path ? porCaminho.get(item.storage_path) : null;
      if (!asset || asset.mediaType !== item.type ||
          (asset.brandId !== null && asset.brandId !== post.brandId) ||
          (item.storage_path && item.storage_path !== asset.storagePath) ||
          (item.estudio_export_ref && item.estudio_export_ref !== asset.estudioExportRef) ||
          (item.url && (asset.storagePath || item.url !== asset.publicUrl))) return indisponivel;
      const url = asset.resolvedPreviewUrl ??
        (asset.sourceKind === "estudio_export" && asset.estudioExportRef && ctx.estudioEnabled
          ? `/api/v1/estudio/ui/api/workspace/assets?id=${encodeURIComponent(asset.estudioExportRef)}`
          : undefined);
      return { ...item, url, alt_text: item.alt_text ?? asset.altText };
    };
    return {
      ...post,
      mediaItems: post.mediaItems.map(previa),
      targetOverrides: Object.fromEntries(
        Object.entries(post.targetOverrides ?? {}).map(([key, variante]) => [
          key, { ...variante, media_items: variante.media_items?.map(previa) },
        ]),
      ),
    };
  });

  const renderedAtIso = new Date().toISOString();

  return (
    <MarketingApprovalsView
      key={JSON.stringify([ctx.userId, ctx.activeOrg.id, ctx.selectedBrandId, ctx.consolidatedMode, params.post, page])}
      page={page}
      pages={Math.ceil(approvals.total / approvals.pageSize)}
      unavailable={approvals.unavailable}
      ctx={ctx}
      posts={enrichedPosts}
      versionsByPost={approvals.versionsByPost}
      commentsByPost={approvals.commentsByPost}
      linksByPost={approvals.linksByPost}
      initialPostId={params.post ?? null}
      renderedAtIso={renderedAtIso}
    />
  );
}
