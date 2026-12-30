import type { Metadata } from "next";

import { MarketingDriveLibrary } from "@/components/marketing/MarketingDriveLibrary";
import { MarketingMediaLibraryView } from "@/components/marketing/MarketingMediaLibraryView";
import { marcaDaSaida } from "@/lib/branding/saida";
import {
  cabecalhosAssinadosDoEstudio,
  urlInternaDoEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { listMarketingDriveWorkspace } from "@/lib/marketing/drive";

import { loadMarketingWorkspaceContext } from "@/app/app/marketing/_lib/context";
import { loadMediaLibraryData } from "@/app/app/marketing/_lib/queries";
import type { EstudioExportItem, MarketingWorkspaceContext } from "@/app/app/marketing/_lib/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Biblioteca de Mídias" };

async function loadEstudioExportsSafe(ctx: MarketingWorkspaceContext): Promise<EstudioExportItem[]> {
  if (!ctx.estudioEnabled) return [];
  try {
    const marca = await marcaDaSaida(ctx.activeOrg.id);
    const cabecalhos = cabecalhosAssinadosDoEstudio({
      orgId: ctx.activeOrg.id,
      userId: ctx.userId,
      role: ctx.activeOrg.role,
      orgName: marca.nome,
      accentHex: marca.accent,
      logoUrl: marca.logoUrl ?? undefined,
    });

    const res = await fetch(`${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace`, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
      headers: {
        "content-type": "application/json",
        "x-opencut-client": "integrations",
        ...cabecalhos,
      },
      body: JSON.stringify({ action: "snapshot" }),
    });

    if (!res.ok) return [];

    const payload = (await res.json()) as {
      assets?: Array<{
        id?: string;
        name?: string;
        bytes?: number;
        kind?: string;
        createdAt?: string;
      }>;
    };

    const items = payload.assets ?? [];
    return items
      .filter(
        (item) =>
          typeof item.id === "string" &&
          item.id.length > 0 &&
          (item.kind === "export" ||
            item.kind === "video" ||
            item.kind === "image" ||
            !item.kind),
      )
      .map((item) => ({
        id: String(item.id),
        name: typeof item.name === "string" && item.name.trim() ? item.name : "exportacao.mp4",
        bytes: typeof item.bytes === "number" ? item.bytes : 0,
        createdAt:
          typeof item.createdAt === "string" && item.createdAt
            ? item.createdAt
            : new Date().toISOString(),
      }));
  } catch {
    return [];
  }
}

export default async function MarketingMediaLibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ marca?: string; consolidado?: string; fonte?: string }>;
}) {
  const params = await searchParams;
  const { ctx, db, effectiveOrgIds } = await loadMarketingWorkspaceContext(params);

  const drive = await listMarketingDriveWorkspace(db, ctx.activeOrg.id, { limit: 30 }).catch(() => null);
  if (drive?.settings || !drive || params.fonte === "drive") {
    const setupConnections: { id: string; label: string }[] = [];
    if (ctx.canManageConnections && drive && !drive.settings) {
      const { data } = await db.from("marketing_provider_connections" as never)
        .select("id,label,scope_mode,allowed_organization_ids")
        .eq("provider", "maton").eq("enabled", true).not("connection_state", "in", "(invalid,disabled)");
      const connections = (data ?? []) as unknown as Array<{
        id: string; label: string; scope_mode: string; allowed_organization_ids: string[];
      }>;
      for (const { id, label, scope_mode, allowed_organization_ids } of connections) {
        if ((scope_mode === "all" && ctx.isPlatformAdmin) ||
          (allowed_organization_ids.includes(ctx.activeOrg.id) && (ctx.isPlatformAdmin || allowed_organization_ids.length === 1))) {
          setupConnections.push({ id, label });
        }
      }
    }
    return (
      <MarketingDriveLibrary
        key={ctx.activeOrg.id}
        ctx={ctx}
        initialWorkspace={drive}
        initialLoadFailed={!drive}
        setupConnections={setupConnections}
      />
    );
  }

  const [media, estudioExports] = await Promise.all([
    loadMediaLibraryData(db, ctx, effectiveOrgIds),
    loadEstudioExportsSafe(ctx),
  ]);

  return (
    <MarketingMediaLibraryView
      key={ctx.activeOrg.id}
      ctx={ctx}
      assets={media.assets}
      estudioExports={estudioExports}
    />
  );
}
