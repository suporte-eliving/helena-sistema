import type { Metadata } from "next";

import { MarketingPostsView } from "@/components/marketing/MarketingPostsView";
import { traduzir } from "@/lib/i18n/dicionario";
import { listMarketingDriveWorkspace, readDriveAsset } from "@/lib/marketing/drive";
import { fotoDaBibliotecaValida } from "@/lib/marketing/foto-da-biblioteca";
import { origemDaMidia, previaDaMidia } from "@/lib/marketing/previa-da-midia";
import type { MarketingMediaAssetRecord } from "@/app/app/marketing/_lib/types";
import { midiaDisponivel, selecionarMidiaInicial } from "@/app/app/marketing/_lib/midia-do-compositor";

import {
  loadConnectionsAndDestinations,
  loadMarketingWorkspaceContext,
  loadTeamMembers,
} from "@/app/app/marketing/_lib/context";
import {
  loadCampaignsData,
  loadMediaLibraryData,
  loadPostsRecords,
} from "@/app/app/marketing/_lib/queries";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Postagens" };

// Com Drive ativo, a biblioteca local só fornece fotos verificadas. Faça o
// filtro antes de assinar qualquer prévia e nunca envie o hash ao navegador.
async function carregarFotos(
  { db, ctx }: Awaited<ReturnType<typeof loadMarketingWorkspaceContext>>,
): Promise<{ assets: MarketingMediaAssetRecord[] }> {
  const org = ctx.activeOrg.id;
  if (!ctx.eligibleOrgs.some((empresa) => empresa.id === org)) return { assets: [] };
  const marcas = new Map(ctx.brands.filter((b) => b.organization_id === org).map((b) => [b.id, b.name]));
  const campos = [
    "id,organization_id,brand_id,archived_at,source_kind,media_type,mime_type,storage_bucket,storage_path",
    "external_url,estudio_export_ref,thumbnail_storage_path,thumbnail_url,size_bytes,sha256_hash",
    "parent_asset_id,target_network_variant,drive_file_id,drive_version,estudio_project_id,drive_source_revision",
    "title,alt_text,width,height,created_at",
  ].join(",");
  let consulta = db.from("marketing_media_assets" as never)
    .select(campos)
    .eq("organization_id", org).eq("source_kind", "upload").eq("media_type", "image")
    .eq("storage_bucket", "whatsapp-media").is("archived_at", null).not("sha256_hash", "is", null)
    .order("created_at", { ascending: false }).order("id", { ascending: true });
  if (ctx.selectedBrandId) consulta = consulta.eq("brand_id", ctx.selectedBrandId);
  const { data, error } = await consulta;
  if (error || !Array.isArray(data)) throw new Error("Não foi possível consultar a biblioteca de mídias.");
  const elegiveis = (data as unknown as Record<string, unknown>[]).filter((row) => {
    const marca = typeof row.brand_id === "string" ? row.brand_id : null;
    if ((marca && !marcas.has(marca)) || (ctx.selectedBrandId && ctx.selectedBrandId !== marca)) return false;
    return fotoDaBibliotecaValida(row, org, marca);
  });
  const assets = await Promise.all(elegiveis.map(async (row): Promise<MarketingMediaAssetRecord> => {
    const origin = origemDaMidia(org, row);
    const brandId = typeof row.brand_id === "string" ? row.brand_id : null;
    return {
      id: String(row.id), organizationId: org, brandId, brandName: brandId ? marcas.get(brandId) ?? null : null,
      sourceKind: "upload", parentAssetId: null, variantLabel: null, estudioExportRef: null,
      title: String(row.title ?? ""), altText: String(row.alt_text ?? ""), tags: [],
      mediaType: "image", mimeType: String(row.mime_type), fileSizeBytes: Number(row.size_bytes),
      storageBucket: origin.storage_bucket, storagePath: origin.storage_path, publicUrl: null,
      resolvedPreviewUrl: await previaDaMidia(db, org, origin), coverUrl: null,
      width: typeof row.width === "number" ? row.width : null,
      height: typeof row.height === "number" ? row.height : null,
      aspectRatio: null, durationSeconds: null, usedInPostsCount: 0, createdAt: String(row.created_at ?? ""),
    };
  }));
  return { assets };
}

export default async function MarketingPostsPage({
  searchParams,
}: {
  searchParams: Promise<{
    post?: string;
    organization_id?: string;
    marca_inicial?: string;
    marca?: string;
    consolidado?: string;
    status?: string;
    campanha?: string;
    tipo?: string;
    q?: string;
    pagina?: string;
    modo?: string;
    editar?: string;
    data?: string;
    midia?: string;
    versao?: string;
    fonte?: string;
  }>;
}) {
  const params = await searchParams;
  // A leitura pontual da fila nunca herda a visão consolidada do usuário.
  const exato = params.post !== undefined;
  const contexto = await loadMarketingWorkspaceContext(exato ? {} : params);
  const { ctx, db, effectiveOrgIds } = contexto;

  const indisponivelNaEmpresa = (
    <p role="alert" className="rounded-lg border bg-surface p-4 text-sm">
      {traduzir("Postagem indisponível. Confira a empresa ativa.", ctx.idioma)}
    </p>
  );
  if (params.organization_id !== undefined && params.organization_id !== ctx.activeOrg.id) {
    return indisponivelNaEmpresa;
  }
  // A marca do atalho preenche só o formulário. A biblioteca continua
  // incluindo fotos sem marca da empresa, e o filtro da lista fica intacto.
  if (params.marca_inicial !== undefined && (
    params.modo !== "nova" || params.editar !== undefined || exato ||
    params.organization_id !== ctx.activeOrg.id || params.consolidado === "1" ||
    params.marca !== undefined || params.midia !== undefined ||
    !ctx.brands.some((b) => b.organization_id === ctx.activeOrg.id && b.id === params.marca_inicial)
  )) return indisponivelNaEmpresa;
  // Um identificador inválido, desatualizado ou sem acesso não pode cair
  // na busca textual, nem abrir o compositor para uma postagem homônima.
  let pontual: Awaited<ReturnType<typeof loadPostsRecords>> | undefined;
  if (exato) {
    if (typeof params.post !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(params.post) ||
        params.consolidado === "1" || params.editar !== undefined || params.modo !== undefined ||
        params.midia !== undefined || !ctx.eligibleOrgs.some((o) => o.id === ctx.activeOrg.id)) {
      return indisponivelNaEmpresa;
    }
    pontual = await loadPostsRecords(db, ctx, [ctx.activeOrg.id], { postId: params.post, limit: 1, calendar: true });
    const [post] = pontual.posts;
    if (pontual.unavailable || pontual.total !== 1 || pontual.posts.length !== 1 ||
        !post || post.id !== params.post || post.organizationId !== ctx.activeOrg.id ||
        (params.marca !== undefined && params.marca !== "all" && params.marca !== post.brandId) ||
        (post.brandId !== null && !ctx.brands.some((b) => b.id === post.brandId && b.organization_id === ctx.activeOrg.id))) {
      return indisponivelNaEmpresa;
    }
  }

  const pageSize = 20;
  const currentPage = exato ? 1 : Math.max(1, Number.parseInt(params.pagina ?? "1", 10) || 1);
  const offset = (currentPage - 1) * pageSize;

  const drivePromise = listMarketingDriveWorkspace(db, ctx.activeOrg.id, { approvedOnly: true, limit: 30 }).catch(() => null);
  const [postsResult, connBundle, campaignsResult, drive, mediaResult, members] = await Promise.all([
    pontual ?? loadPostsRecords(db, ctx, effectiveOrgIds, {
      status: params.status ?? null,
      campaignId: params.campanha ?? null,
      entryKind: params.tipo ?? null,
      search: params.q ?? null,
      limit: pageSize,
      offset,
    }),
    loadConnectionsAndDestinations(db, ctx.activeOrg.id),
    loadCampaignsData(db, ctx, effectiveOrgIds),
    drivePromise,
    drivePromise.then((workspace) => {
      if (!workspace) return null;
      return workspace.settings ? carregarFotos(contexto) : loadMediaLibraryData(db, ctx, [ctx.activeOrg.id]);
    }).catch(() => null),
    loadTeamMembers(db, ctx.activeOrg.id),
  ]);

  // Se o usuário pediu para editar um post que está fora da página atual da lista, carrega-o especificamente
  let editingPost =
    params.editar
      ? (postsResult.posts.find((p) => p.id === params.editar) ?? null)
      : null;

  if (params.editar && !editingPost) {
    const extra = await loadPostsRecords(db, ctx, [ctx.activeOrg.id], { postId: params.editar, limit: 1 });
    editingPost = extra.posts.find((p) => p.id === params.editar) ?? null;
  }
  if (editingPost && editingPost.organizationId !== ctx.activeOrg.id) editingPost = null;

  // A seleção implícita continua exclusiva do Drive quando configurado.
  const usarBiblioteca = drive != null && (!drive.settings || params.fonte === "biblioteca");
  const ativos = (mediaResult?.assets ?? []).filter((asset) => midiaDisponivel(ctx, asset));
  const initialLibraryAsset = selecionarMidiaInicial(ctx, params, ativos, usarBiblioteca);
  const solicitouMidia = params.editar == null && params.modo === "nova" && params.midia != null;
  const initialDriveFile = drive?.settings && (params.fonte == null || params.fonte === "drive") && params.editar == null && params.modo === "nova" && typeof params.midia === "string" && /^[a-f\d-]{36}$/i.test(params.midia)
    ? await readDriveAsset(db, ctx.activeOrg.id, params.midia).catch(() => null)
    : null;
  const approvedDriveFile = initialDriveFile && initialDriveFile.id === params.midia && initialDriveFile.reviewStatus === "approved" &&
    (!params.versao || params.versao === initialDriveFile.version) ? initialDriveFile : null;
  const indisponivel = solicitouMidia && !approvedDriveFile && !initialLibraryAsset;

  return (
    <MarketingPostsView
      key={`${ctx.userId}:${ctx.activeOrg.id}:${ctx.selectedBrandId ?? ""}:${params.fonte ?? ""}:${initialLibraryAsset?.id ?? ""}:${approvedDriveFile?.version ?? ""}:${params.modo ?? ""}:${params.marca_inicial ?? ""}:${params.editar ?? ""}:${params.midia ?? ""}:${params.versao ?? ""}:${params.post ?? ""}`}
      ctx={ctx}
      unavailable={postsResult.unavailable}
      missingEdit={params.editar != null && !editingPost}
      initialBrandId={params.marca_inicial}
      driveUnavailable={!drive}
      posts={postsResult.posts}
      totalCount={postsResult.total}
      currentPage={currentPage}
      pageSize={pageSize}
      authorizedDestinations={connBundle.authorizedDestinations}
      campaigns={campaignsResult.campaigns.filter((c) => !c.isTemplate)}
      mediaAssets={ativos}
      initialLibraryAsset={initialLibraryAsset}
      libraryUnavailable={!mediaResult}
      missingLibraryAsset={indisponivel && (usarBiblioteca || params.fonte === "biblioteca")}
      driveMode={Boolean(drive?.settings) || !drive}
      driveFiles={drive?.files ?? []}
      driveCursor={drive?.nextCursor ?? null}
      initialDriveFile={approvedDriveFile}
      drivePrefillUnavailable={indisponivel && !usarBiblioteca && params.fonte !== "biblioteca"}
      members={members}
      initialStatusFilter={exato ? "all" : params.status ?? "all"}
      initialCampaignFilter={exato ? "all" : params.campanha ?? "all"}
      initialKindFilter={exato ? "all" : params.tipo ?? "all"}
      initialSearch={exato ? "" : params.q ?? ""}
      openNewComposer={!indisponivel && params.editar == null && params.modo === "nova"}
      initialEditingPost={editingPost}
      prefilledDate={!indisponivel && params.editar == null ? params.data ?? null : null}
    />
  );
}
