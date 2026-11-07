import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { marcaDaSaida } from "@/lib/branding/saida";
import { listarContasPublicacaoCrm } from "@/lib/channels/social/publicacao";
import {
  cabecalhosAssinadosDoEstudio,
  urlInternaDoEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { seEstudioDesligado } from "@/lib/estudio/modulo";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

interface ExportedVideoSummary {
  id: string;
  name: string;
  bytes: number;
  created_at: string;
}

interface ReadyMediaAssetSummary {
  id: string;
  name: string;
  kind: string;
  media_type: "video" | "image";
  bytes: number;
  created_at: string;
}

function inferirTipoMidiaPorNomeOuKind(name: string, kind: string): "video" | "image" | null {
  const lower = name.toLowerCase();
  if (kind === "image" || /\.(png|jpg|jpeg|webp)$/i.test(lower)) {
    return "image";
  }
  if (kind === "export" || kind === "video" || /\.(mp4|mov|webm)$/i.test(lower)) {
    return "video";
  }
  return null;
}

async function listarExportacoesDaEmpresa(params: {
  orgId: string;
  userId: string;
  role: string;
  orgName: string;
  accentHex: string;
  logoUrl: string | null;
}): Promise<{
  exports: ExportedVideoSummary[];
  mediaAssets: ReadyMediaAssetSummary[];
  engines: Record<string, unknown> | null;
}> {
  try {
    const cabecalhos = cabecalhosAssinadosDoEstudio({
      orgId: params.orgId,
      userId: params.userId,
      role: params.role,
      orgName: params.orgName,
      accentHex: params.accentHex,
      logoUrl: params.logoUrl ?? undefined,
    });
    const resposta = await fetch(
      `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace`,
      {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.timeout(4500),
        headers: {
          "content-type": "application/json",
          "x-opencut-client": "integrations",
          ...cabecalhos,
        },
        body: JSON.stringify({ action: "snapshot" }),
      },
    );
    if (!resposta.ok) return { exports: [], mediaAssets: [], engines: null };
    const payload = (await resposta.json()) as {
      assets?: Array<{
        id?: string;
        name?: string;
        bytes?: number;
        kind?: string;
        createdAt?: string;
      }>;
      engines?: Record<string, unknown>;
    };
    const todosAtivos = payload.assets ?? [];
    const exports = todosAtivos
      .filter((item) => item.kind === "export" && typeof item.id === "string")
      .map((item) => ({
        id: item.id ?? "",
        name: item.name ?? "video.mp4",
        bytes: typeof item.bytes === "number" ? item.bytes : 0,
        created_at: item.createdAt ?? new Date().toISOString(),
      }));

    const mediaAssets: ReadyMediaAssetSummary[] = [];
    for (const item of todosAtivos) {
      if (typeof item.id !== "string" || !item.id) continue;
      const kind = typeof item.kind === "string" ? item.kind : "export";
      const name = typeof item.name === "string" && item.name ? item.name : "midia.mp4";
      const mediaType = inferirTipoMidiaPorNomeOuKind(name, kind);
      if (!mediaType) continue;
      mediaAssets.push({
        id: item.id,
        name,
        kind,
        media_type: mediaType,
        bytes: typeof item.bytes === "number" ? item.bytes : 0,
        created_at: item.createdAt ?? new Date().toISOString(),
      });
    }

    return { exports, mediaAssets, engines: payload.engines ?? null };
  } catch {
    return { exports: [], mediaAssets: [], engines: null };
  }
}

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const servico = await garantirEstudioRodando();
  const marca = await marcaDaSaida(authz.org.orgId);
  const [dados, socialResumo] = await Promise.all([
    servico.online
      ? listarExportacoesDaEmpresa({
          orgId: authz.org.orgId,
          userId: authz.user.id,
          role: authz.org.role,
          orgName: marca.nome,
          accentHex: marca.accent,
          logoUrl: marca.logoUrl,
        })
      : Promise.resolve({ exports: [], mediaAssets: [], engines: null }),
    listarContasPublicacaoCrm(createAdminClient(), authz.org.orgId).catch(() => ({
      configured: false,
      profileId: null,
      networks: [],
      accounts: [],
    })),
  ]);

  return ok(
    {
      service: {
        online: servico.online,
        mode: servico.mode,
        detail: servico.detail,
      },
      ui_base_path: "/api/v1/estudio/ui",
      exports: dados.exports,
      media_assets: dados.mediaAssets,
      engines: dados.engines,
      social_configured: socialResumo.configured,
      social_accounts_count: socialResumo.accounts.length,
    },
    { requestId },
  );
}

const acaoSchema = z.object({
  action: z.literal("ensure_started"),
});

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const body = await req.json().catch(() => null);
  const validado = acaoSchema.safeParse(body);
  if (!validado.success) {
    return fail("validation_failed", "Corpo inválido.", 422, { requestId });
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "estudio",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const desligado = await seEstudioDesligado(requestId);
  if (desligado) return desligado;

  const servico = await garantirEstudioRodando();
  if (!servico.online) {
    return fail(
      "upstream_unavailable",
      traduzir(
        "O motor do Estúdio ainda não respondeu. Confira o contêiner estudio na VPS.",
        authz.user.idioma,
      ),
      502,
      { requestId },
    );
  }

  void audit({
    action: "estudio.service_started",
    actorUserId: authz.user.id,
    organizationId: authz.org.orgId,
    resourceType: "estudio",
    requestId,
    metadata: { mode: servico.mode },
  });

  return ok(
    {
      online: servico.online,
      mode: servico.mode,
      detail: servico.detail,
    },
    { requestId },
  );
}

