import { limitarAcessoEditorial } from "@/lib/marketing/limite-publico";
import type { NextRequest } from "next/server";
import { fail } from "@/lib/api/wrappers";
import { env } from "@/lib/env";
import { streamDriveAsset } from "@/lib/marketing/drive";
import { verifyDriveDeliveryToken } from "@/lib/marketing/drive-delivery";
import { createAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

export async function GET(req: NextRequest, context: { params: Promise<{ assetId: string; token: string }> }) {
  const bloqueio = await limitarAcessoEditorial(req, "midia");
  if (bloqueio) return bloqueio;
  const { assetId, token } = await context.params;
  const claim = verifyDriveDeliveryToken(token, env.INTERNAL_CRON_SECRET);
  if (!claim || claim.asset !== assetId) return fail("not_found", "Mídia indisponível.", 404);
  try {
    return await streamDriveAsset(createAdminClient(), claim.org, assetId, {
      range: req.headers.get("range") ?? undefined,
      expectedVersion: claim.version,
      requireApproved: true,
    });
  } catch {
    return fail("not_found", "Mídia indisponível ou aguardando nova aprovação.", 404);
  }
}
