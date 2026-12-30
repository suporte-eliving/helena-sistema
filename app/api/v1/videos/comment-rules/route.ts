import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { origemLocalDosCabecalhos } from "@/lib/agenda/google/config";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { processarAutomacaoComentariosSociais } from "@/lib/video-approval/comment-automation";
import { motivoDaPausaDeVideos } from "@/lib/video-approval/fila-de-videos";
import { upsertCommentRuleSchema } from "@/lib/video-approval/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_comment_rules",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const [rulesRes, dispatchesRes, linksRes] = await Promise.all([
    admin
      .from("social_comment_rules")
      .select("*")
      .eq("organization_id", authz.org.orgId)
      .order("created_at", { ascending: true }),
    admin
      .from("social_comment_dispatches")
      .select(
        "id, rule_id, video_id, platform, commenter_handle, comment_text, public_replied, dm_sent, error_message, created_at",
      )
      .eq("organization_id", authz.org.orgId)
      .order("created_at", { ascending: false })
      .limit(20),
    admin
      .from("ad_tracking_links")
      .select("id, name, whatsapp_e164, enabled")
      .eq("organization_id", authz.org.orgId)
      .order("created_at", { ascending: true }),
  ]);

  if (rulesRes.error) {
    return fail("internal_error", "Não foi possível carregar as regras de comentários.", 500, {
      requestId,
    });
  }

  return ok(
    {
      canRunNow: !motivoDaPausaDeVideos(),
      rules: rulesRes.data ?? [],
      recentDispatches: dispatchesRes.data ?? [],
      trackingLinks: linksRes.data ?? [],
    },
    { requestId },
  );
}

export async function POST(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_comment_rules",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const admin = createAdminClient();

  if (body?.action === "run_now") {
    const pausa = motivoDaPausaDeVideos();
    if (pausa) return fail("state_conflict", pausa, 409, { requestId });
    const baseUrl = origemLocalDosCabecalhos(req.headers) ?? undefined;
    const summary = await processarAutomacaoComentariosSociais(admin, {
      orgId: authz.org.orgId,
      baseUrl,
    });
    return ok({ summary }, { requestId });
  }

  const parsed = upsertCommentRuleSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Dados inválidos para a regra de comentário.", 422, {
      requestId,
      details: parsed.error.flatten().fieldErrors as Record<string, unknown>,
    });
  }

  const input = parsed.data;
  const nowIso = new Date().toISOString();

  if (input.trackingLinkId) {
    const { data: linkValido } = await admin
      .from("ad_tracking_links")
      .select("id")
      .eq("organization_id", authz.org.orgId)
      .eq("id", input.trackingLinkId)
      .maybeSingle();
    if (!linkValido) {
      return fail("validation_failed", "Link rastreável não encontrado nesta organização.", 422, {
        requestId,
      });
    }
  }

  if (input.id) {
    const { data: updated, error } = await admin
      .from("social_comment_rules")
      .update({
        name: input.name,
        keywords: input.keywords,
        match_mode: input.matchMode,
        character_filter: input.characterFilter?.trim() || null,
        public_reply_template: input.publicReplyTemplate,
        dm_reply_template: input.dmReplyTemplate,
        tracking_link_id: input.trackingLinkId ?? null,
        is_active: input.isActive,
        updated_at: nowIso,
      })
      .eq("organization_id", authz.org.orgId)
      .eq("id", input.id)
      .select("*")
      .maybeSingle();

    if (error || !updated) {
      return fail("internal_error", "Não foi possível atualizar a regra.", 500, { requestId });
    }
    return ok({ rule: updated }, { requestId });
  }

  const { data: created, error } = await admin
    .from("social_comment_rules")
    .insert({
      organization_id: authz.org.orgId,
      name: input.name,
      keywords: input.keywords,
      match_mode: input.matchMode,
      character_filter: input.characterFilter?.trim() || null,
      public_reply_template: input.publicReplyTemplate,
      dm_reply_template: input.dmReplyTemplate,
      tracking_link_id: input.trackingLinkId ?? null,
      is_active: input.isActive,
      updated_at: nowIso,
    })
    .select("*")
    .single();

  if (error || !created) {
    return fail("internal_error", "Não foi possível criar a regra de comentário.", 500, {
      requestId,
    });
  }

  return ok({ rule: created }, { requestId });
}

export async function DELETE(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("agent", {
    requestId,
    resource: "social_comment_rules",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const id = new URL(req.url).searchParams.get("id")?.trim() ?? "";
  if (!z.string().uuid().safeParse(id).success) {
    return fail("validation_failed", "ID da regra inválido.", 400, { requestId });
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from("social_comment_rules")
    .delete()
    .eq("organization_id", authz.org.orgId)
    .eq("id", id);

  if (error) {
    return fail("internal_error", "Não foi possível excluir a regra.", 500, { requestId });
  }

  return ok({ deleted: true, id }, { requestId });
}
