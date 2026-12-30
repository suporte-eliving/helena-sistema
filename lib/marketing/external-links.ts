import { impedimentoDaMarca } from "@/lib/channels/marketing/aprovacao-da-marca";
import { bucketDeLeituraDaMidia, type BucketDoEstudio } from "@/lib/channels/marketing/arquivo-do-estudio";
import { formatMarketingDateTime } from "@/lib/marketing/date-format";
import { readDriveAsset } from "@/lib/marketing/drive";
import { createDriveDeliveryUrl } from "@/lib/marketing/drive-delivery";
import { ehOperante } from "@/lib/organizacao/operante";
import { createHash, randomBytes } from "node:crypto";

import { audit } from "@/lib/audit";
import { marcaDaSaida, type MarcaDeSaida } from "@/lib/branding/saida";
import {
  getNetworkLabel,
  isSafePublicHttpsMediaUrl,
} from "@/lib/channels/marketing/contracts";
import {
  APPROVAL_PUBLIC_COPY,
  OUTDATED_REVISION_MESSAGE,
  REPORT_PUBLIC_COPY,
  type SanitizedPublicApprovalView,
} from "@/lib/marketing/public-copy";
import { createAdminClient } from "@/lib/supabase/admin";
import { assertOrganizationStoragePath } from "@/lib/channels/marketing/media-inspector";
import { resolveTargetOverride, type MarketingDraft, type WorkflowTarget } from "@/lib/channels/marketing/workflow-model";

export {
  APPROVAL_PUBLIC_COPY,
  OUTDATED_REVISION_MESSAGE,
  REPORT_PUBLIC_COPY,
  type SanitizedPublicApprovalView,
};

export interface ApprovalLinkRecord {
  id: string;
  organization_id: string;
  post_id: string;
  revision: number;
  reviewer_label: string;
  expires_at: string;
  revoked_at: string | null;
  decided_at: string | null;
  decision: "approved" | "changes_requested" | null;
  decision_note: string | null;
  created_at: string;
}

export interface ApprovalPostSnapshot {
  id: string;
  organization_id: string;
  brand_id?: string | null;
  revision: number;
  status: string;
  entry_kind: string;
  title: string;
  content: string;
  media_items: unknown[];
  targets: unknown[];
  target_overrides?: MarketingDraft["target_overrides"];
  scheduled_for: string | null;
  scheduled_timezone: string;
}

export type ApprovalLinkAccessEvaluation =
  | {
      ok: true;
      alreadyDecided: boolean;
      canDecide: boolean;
    }
  | {
      ok: false;
      code:
        | "marketing_link_aprovacao_invalido"
        | "marketing_link_aprovacao_expirado"
        | "marketing_revisao_desatualizada";
      status: 404 | 409 | 410;
      message: string;
    };

export function generateExternalToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashExternalToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function isValidExternalTokenFormat(token: string): boolean {
  return typeof token === "string" && /^[A-Za-z0-9_-]{32,128}$/.test(token);
}

/**
 * Regra pura de validação de link externo de aprovação.
 * Garante que links expirados, revogados ou de revisões antigas jamais permitam aprovar conteúdo alterado.
 */
export function evaluateApprovalLinkAccess(params: {
  link: Pick<
    ApprovalLinkRecord,
    "revision" | "expires_at" | "revoked_at" | "decided_at" | "decision"
  > | null;
  post: Pick<ApprovalPostSnapshot, "revision" | "status"> | null;
  now?: Date;
}): ApprovalLinkAccessEvaluation {
  const { link, post, now = new Date() } = params;
  if (!link || !post) {
    return {
      ok: false,
      code: "marketing_link_aprovacao_invalido",
      status: 404,
      message: "Link de aprovação não encontrado ou inválido.",
    };
  }

  if (link.revoked_at) {
    return {
      ok: false,
      code: "marketing_link_aprovacao_invalido",
      status: 410,
      message: "Este link de aprovação foi revogado pela equipe responsável.",
    };
  }

  const expiresMs = Date.parse(link.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= now.getTime()) {
    return {
      ok: false,
      code: "marketing_link_aprovacao_expirado",
      status: 410,
      message: "O prazo de validade deste link de aprovação expirou. Solicite um novo link.",
    };
  }

  if (post.revision !== link.revision) {
    return {
      ok: false,
      code: "marketing_revisao_desatualizada",
      status: 409,
      message: OUTDATED_REVISION_MESSAGE,
    };
  }

  const alreadyDecided = Boolean(link.decided_at);
  const canDecide =
    !alreadyDecided &&
    (post.status === "draft" || post.status === "review" || post.status === "changes_requested");

  return {
    ok: true,
    alreadyDecided,
    canDecide,
  };
}

export async function listMarketingApprovalLinks(
  organizationId: string,
  postId?: string,
): Promise<ApprovalLinkRecord[]> {
  const admin = createAdminClient();
  let query = admin
    .from("marketing_approval_links")
    .select(
      "id, organization_id, post_id, revision, reviewer_label, expires_at, revoked_at, decided_at, decision, decision_note, created_at",
    )
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: false })
    .limit(50);

  if (postId) {
    query = query.eq("post_id", postId);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error("Não foi possível carregar os links de aprovação externa.");
  }
  return (data ?? []) as ApprovalLinkRecord[];
}

export async function createMarketingApprovalLink(params: {
  organizationId: string;
  postId: string;
  expectedRevision?: number;
  actorUserId: string;
  reviewerLabel?: string;
  expiresInHours?: number;
  requestId?: string;
}): Promise<{
  token: string;
  publicPath: string;
  link: ApprovalLinkRecord;
}> {
  const admin = createAdminClient();
  const { data: post, error: postError } = await admin
    .from("marketing_posts")
    .select("id, organization_id, revision, status, entry_kind")
    .eq("organization_id", params.organizationId)
    .eq("id", params.postId)
    .maybeSingle();

  if (postError || !post) {
    throw Object.assign(new Error("Postagem não encontrada nesta empresa."), {
      code: "marketing_post_nao_encontrado",
      status: 404,
    });
  }
  if (params.expectedRevision !== undefined && post.revision !== params.expectedRevision) {
    throw Object.assign(new Error("A postagem mudou. Atualize a página e confira a revisão antes de continuar."), {
      code: "marketing_revisao_desatualizada",
      status: 409,
    });
  }

  const hours = Math.min(Math.max(params.expiresInHours ?? 72, 1), 24 * 30);
  const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();
  const token = generateExternalToken();
  const tokenHash = hashExternalToken(token);
  const reviewerLabel = (params.reviewerLabel ?? "").trim() || "Aprovador externo";

  const insertPayload = {
    organization_id: params.organizationId,
    post_id: post.id,
    revision: post.revision as number,
    token_hash: tokenHash,
    reviewer_label: reviewerLabel,
    expires_at: expiresAt,
    created_by: params.actorUserId,
  };

  const { data: created, error: insertError } = await admin
    .from("marketing_approval_links")
    .insert(insertPayload)
    .select(
      "id, organization_id, post_id, revision, reviewer_label, expires_at, revoked_at, decided_at, decision, decision_note, created_at",
    )
    .single();

  if (insertError || !created) {
    throw new Error("Não foi possível emitir o link de aprovação externa.");
  }

  void audit({
    action: "marketing.approval_link_created",
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    resourceType: "marketing_approval_link",
    resourceId: created.id as string,
    requestId: params.requestId ?? null,
    metadata: {
      post_id: post.id,
      revision: post.revision,
      expires_at: expiresAt,
    },
  });

  return {
    token,
    publicPath: `/aprovacao/marketing/${token}`,
    link: created as ApprovalLinkRecord,
  };
}

export async function revokeMarketingApprovalLink(params: {
  organizationId: string;
  linkId: string;
  actorUserId: string;
  requestId?: string;
}): Promise<void> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("marketing_approval_links")
    .update({ revoked_at: new Date().toISOString() })
    .eq("organization_id", params.organizationId)
    .eq("id", params.linkId)
    .is("revoked_at", null)
    .select("id, post_id, revision")
    .maybeSingle();

  if (error || !data) {
    throw Object.assign(new Error("Link de aprovação não encontrado ou já revogado."), {
      code: "marketing_link_aprovacao_invalido",
      status: 404,
    });
  }

  void audit({
    action: "marketing.approval_link_revoked",
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    resourceType: "marketing_approval_link",
    resourceId: params.linkId,
    requestId: params.requestId ?? null,
    metadata: {
      post_id: data.post_id,
      revision: data.revision,
    },
  });
}

async function resolvePublicMediaPreviews(
  organizationId: string,
  rawMediaItems: unknown[],
): Promise<Array<{ type: string; url: string | null; altText: string }>> {
  const admin = createAdminClient();
  const items = Array.isArray(rawMediaItems) ? rawMediaItems : [];
  const previews: Array<{ type: string; url: string | null; altText: string }> = [];

  for (const raw of items.slice(0, 10)) {
    if (!raw || typeof raw !== "object") continue;
    let item = raw as Record<string, unknown>;
    let bucket: BucketDoEstudio = "whatsapp-media";
    if (!item.storage_path && !item.url && (typeof item.asset_id === "string" || typeof item.estudio_export_ref === "string")) {
      let query = admin.from("marketing_media_assets")
        .select("id, organization_id, source_kind, estudio_export_ref, media_type, storage_bucket, storage_path, external_url, alt_text")
        .eq("organization_id", organizationId).is("archived_at", null);
      query = typeof item.asset_id === "string" ? query.eq("id", item.asset_id) : query.eq("estudio_export_ref", String(item.estudio_export_ref));
      const { data: asset, error } = await query.limit(1).maybeSingle();
      if (error || !asset) {
        previews.push({ type: String(item.type ?? "image"), url: null, altText: "Mídia indisponível" });
        continue;
      }
      if (asset.organization_id !== organizationId) throw new Error("Arquivo indisponível.");
      if (asset.storage_path) {
        const valid = bucketDeLeituraDaMidia(organizationId, asset);
        if (!valid) throw new Error("Bucket de mídia inválido.");
        bucket = valid;
      }
      if (asset.source_kind === "google_drive") {
        let url: string | null = null;
        try {
          const file = await readDriveAsset(admin, organizationId, asset.id);
          if (file && file.reviewStatus === "approved" && file.version === item.drive_version) {
            url = createDriveDeliveryUrl(organizationId, asset.id, file.version);
          }
        } catch { /* Revoked or replaced files are never exposed to external reviewers. */ }
        previews.push({ type: "video", url, altText: String(item.alt_text ?? asset.alt_text ?? "") });
        continue;
      }
      item = { type: asset.media_type, storage_path: asset.storage_path, url: asset.external_url, alt_text: asset.alt_text };
    }
    const type = typeof item.type === "string" ? item.type : "image";
    const altText = typeof item.alt_text === "string" ? item.alt_text : "";
    let resolvedUrl: string | null = typeof item.url === "string" && isSafePublicHttpsMediaUrl(item.url) ? item.url : null;
    const storagePath = typeof item.storage_path === "string" ? item.storage_path : null;

    if (!resolvedUrl && storagePath && storagePath.startsWith(`${organizationId}/`)) {
      assertOrganizationStoragePath(organizationId, storagePath);
      const { data: signed } = await admin.storage
        .from(bucket)
        .createSignedUrl(storagePath, 1800);
      resolvedUrl = signed?.signedUrl ?? null;
    }

    previews.push({ type, url: resolvedUrl, altText });
  }

  return previews;
}

export async function inspectExternalApprovalToken(
  token: string,
  now = new Date(),
): Promise<
  | { ok: true; data: SanitizedPublicApprovalView }
  | {
      ok: false;
      code:
        | "marketing_link_aprovacao_invalido"
        | "marketing_link_aprovacao_expirado"
        | "marketing_revisao_desatualizada";
      status: 404 | 409 | 410;
      message: string;
    }
> {
  if (!isValidExternalTokenFormat(token)) {
    return {
      ok: false,
      code: "marketing_link_aprovacao_invalido",
      status: 404,
      message: "Link de aprovação inválido.",
    };
  }

  const admin = createAdminClient();
  const tokenHash = hashExternalToken(token);

  const { data: linkRow } = await admin
    .from("marketing_approval_links")
    .select(
      "id, organization_id, post_id, revision, reviewer_label, expires_at, revoked_at, decided_at, decision, decision_note, created_at",
    )
    .eq("token_hash", tokenHash)
    .not("organization_id", "is", null)
    .maybeSingle();

  const link = (linkRow ?? null) as ApprovalLinkRecord | null;
  if (!link) {
    return {
      ok: false,
      code: "marketing_link_aprovacao_invalido",
      status: 404,
      message: "Link de aprovação não encontrado.",
    };
  }

  const orgId = link.organization_id;
  const [{ data: orgRow }, { data: postRow }] = await Promise.all([
    admin.from("organizations").select("id, display_name, status").eq("id", orgId).maybeSingle(),
    admin
      .from("marketing_posts")
      .select(
        "id, organization_id, brand_id, revision, status, entry_kind, title, content, media_items, targets, target_overrides, scheduled_for, scheduled_timezone",
      )
      .eq("organization_id", orgId)
      .eq("id", link.post_id)
      .maybeSingle(),
  ]);

  if (!orgRow || !ehOperante(orgRow.status)) {
    return {
      ok: false,
      code: "marketing_link_aprovacao_invalido",
      status: 410,
      message: "Esta empresa não está com aprovação externa ativa no momento.",
    };
  }

  const post = (postRow ?? null) as ApprovalPostSnapshot | null;
  const access = evaluateApprovalLinkAccess({ link, post, now });
  if (!access.ok || !post) {
    return access.ok
      ? {
          ok: false,
          code: "marketing_link_aprovacao_invalido",
          status: 404,
          message: "Postagem não encontrada.",
        }
      : access;
  }

  const bloqueio = await impedimentoDaMarca(admin, orgId, post.brand_id, "externa");
  const tz = post.scheduled_timezone || "America/Sao_Paulo";
  const [brand, mediaPreviews, { data: commentsRows }] = await Promise.all([
    marcaDaSaida(orgId),
    resolvePublicMediaPreviews(orgId, Array.isArray(post.media_items) ? post.media_items : []),
    admin
      .from("marketing_post_comments")
      .select("id, kind, external_author_name, body, created_at")
      .eq("organization_id", orgId)
      .eq("post_id", post.id)
      .eq("revision", link.revision)
      .in("kind", ["external_approve", "external_request_changes"])
      .order("created_at", { ascending: true })
      .limit(30),
  ]);

  const rawTargets = Array.isArray(post.targets) ? post.targets : [];
  const variants = await Promise.all(rawTargets.map(async (raw) => {
    const target = raw as WorkflowTarget;
    const override = resolveTargetOverride(post, target);
    return {
      networkLabel: getNetworkLabel(target.platform),
      title: override?.custom_title?.trim() || post.title,
      content: override?.custom_content ?? post.content,
      mediaPreviews: await resolvePublicMediaPreviews(orgId,
        override?.media_items?.length ? override.media_items : post.media_items),
    };
  }));
  const networkSet = new Set<string>();
  for (const t of rawTargets) {
    if (t && typeof t === "object" && typeof (t as Record<string, unknown>).platform === "string") {
      networkSet.add(getNetworkLabel((t as Record<string, unknown>).platform as string));
    }
  }

  return {
    ok: true,
    data: {
      brand,
      organizationDisplayName: (orgRow.display_name as string) || brand.nome,
      reviewerLabel: link.reviewer_label,
      expiresAt: link.expires_at,
      expiresAtFormatted: formatMarketingDateTime(link.expires_at, undefined, tz),
      alreadyDecided: access.alreadyDecided,
      canDecide: access.canDecide,
      canApprove: access.canDecide && !bloqueio,
      decision: link.decision,
      decisionNote: link.decision_note,
      decidedAt: link.decided_at,
      decidedAtFormatted: link.decided_at ? formatMarketingDateTime(link.decided_at, undefined, tz) : null,
      post: {
        title: post.title,
        content: post.content,
        revision: post.revision,
        status: post.status,
        scheduledFor: post.scheduled_for,
        scheduledFormatted: post.scheduled_for
          ? formatMarketingDateTime(post.scheduled_for, undefined, tz)
          : null,
        scheduledTimezone: tz,
        networkLabels: [...networkSet],
        mediaPreviews,
        variants,
        comments: (commentsRows ?? []).map((c) => ({
          id: c.id as string,
          authorLabel: (c.external_author_name as string | null) ?? "Equipe editorial",
          body: c.body as string,
          createdAt: c.created_at as string,
          createdAtFormatted: formatMarketingDateTime(c.created_at as string, undefined, tz),
          kind: c.kind as string,
        })),
      },
    },
  };
}

export async function decideExternalApprovalToken(params: {
  token: string;
  decision: "approve" | "request_changes";
  note?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string;
  now?: Date;
}): Promise<
  | {
      ok: true;
      decision: "approved" | "changes_requested";
      revision: number;
      postStatus: string;
    }
  | {
      ok: false;
      code:
        | "marketing_link_aprovacao_invalido"
        | "marketing_link_aprovacao_expirado"
        | "marketing_revisao_desatualizada"
        | "validation_failed"
        | "state_conflict";
      status: 400 | 404 | 409 | 410 | 422;
      message: string;
    }
> {
  if (!isValidExternalTokenFormat(params.token)) {
    return {
      ok: false,
      code: "marketing_link_aprovacao_invalido",
      status: 404,
      message: "Link de aprovação inválido.",
    };
  }

  const trimmedNote = (params.note ?? "").trim();
  if (params.decision === "request_changes" && trimmedNote.length < 3) {
    return {
      ok: false,
      code: "validation_failed",
      status: 422,
      message: "Informe uma nota explicando quais ajustes devem ser feitos na postagem.",
    };
  }

  const admin = createAdminClient();
  const tokenHash = hashExternalToken(params.token);
  const now = params.now ?? new Date();

  const { data: linkRow } = await admin
    .from("marketing_approval_links")
    .select(
      "id, organization_id, post_id, revision, reviewer_label, expires_at, revoked_at, decided_at, decision, decision_note, created_at",
    )
    .eq("token_hash", tokenHash)
    .not("organization_id", "is", null)
    .maybeSingle();

  const link = (linkRow ?? null) as ApprovalLinkRecord | null;
  if (!link) {
    return {
      ok: false,
      code: "marketing_link_aprovacao_invalido",
      status: 404,
      message: "Link de aprovação não encontrado.",
    };
  }

  const orgId = link.organization_id;
  const { data: postRow } = await admin
    .from("marketing_posts")
    .select(
      "id, organization_id, brand_id, revision, status, entry_kind, title, content, media_items, targets, scheduled_for, scheduled_timezone",
    )
    .eq("organization_id", orgId)
    .eq("id", link.post_id)
    .maybeSingle();

  const post = (postRow ?? null) as ApprovalPostSnapshot | null;
  const access = evaluateApprovalLinkAccess({ link, post, now });
  if (!access.ok || !post) {
    return access.ok
      ? {
          ok: false,
          code: "marketing_link_aprovacao_invalido",
          status: 404,
          message: "Postagem não encontrada.",
        }
      : access;
  }

  if (access.alreadyDecided) {
    return {
      ok: false,
      code: "state_conflict",
      status: 409,
      message: "Uma decisão já foi registrada anteriormente neste link de aprovação.",
    };
  }

  if (!access.canDecide) {
    return {
      ok: false,
      code: "state_conflict",
      status: 409,
      message: "Esta postagem não está mais aguardando aprovação externa.",
    };
  }

  if (params.decision === "approve") {
    const motivo = await impedimentoDaMarca(admin, orgId, post.brand_id, "externa");
    if (motivo) return { ok: false, code: "state_conflict", status: 409, message: motivo };
  }
  const rpcCommand = params.decision === "approve" ? "approve" : "request_changes";
  const { data: updatedPost, error: rpcError } = await admin.rpc("fn_marketing_command", {
    p_org: orgId,
    p_actor: null,
    p_id: post.id,
    p_command: rpcCommand,
    p_revision: link.revision,
    p_payload: {
      external: true,
      external_author_name: link.reviewer_label,
      note:
        trimmedNote ||
        (params.decision === "approve"
          ? `Versão ${link.revision} aprovada externamente por ${link.reviewer_label}.`
          : "Ajustes solicitados via link de aprovação externa."),
    },
  });

  if (rpcError) {
    const msg = rpcError.message || "Não foi possível registrar a decisão externa.";
    const isRevisionMismatch = /revisão atual|mudou em outra sessão/i.test(msg);
    return {
      ok: false,
      code: isRevisionMismatch ? "marketing_revisao_desatualizada" : "state_conflict",
      status: 409,
      message: isRevisionMismatch ? OUTDATED_REVISION_MESSAGE : msg,
    };
  }

  const persistedDecision = params.decision === "approve" ? "approved" : "changes_requested";
  await admin
    .from("marketing_approval_links")
    .update({
      decided_at: now.toISOString(),
      decision: persistedDecision,
      decision_note: trimmedNote || null,
      decision_ip: params.ip ?? null,
    })
    .eq("organization_id", orgId)
    .eq("id", link.id)
    .is("decided_at", null);

  void audit({
    action: "marketing.approval_external_decided",
    actorUserId: null,
    organizationId: orgId,
    resourceType: "marketing_post",
    resourceId: post.id,
    ip: params.ip ?? null,
    userAgent: params.userAgent ?? null,
    requestId: params.requestId ?? null,
    bypassedRls: true,
    metadata: {
      approval_link_id: link.id,
      revision: link.revision,
      decision: persistedDecision,
      reviewer_label: link.reviewer_label,
    },
  });

  const postStatus =
    updatedPost && typeof updatedPost === "object" && "status" in updatedPost
      ? String((updatedPost as Record<string, unknown>).status)
      : persistedDecision === "approved"
        ? "approved"
        : "changes_requested";

  return {
    ok: true,
    decision: persistedDecision,
    revision: link.revision,
    postStatus,
  };
}

export async function createOrRotateReportShareLink(params: {
  organizationId: string;
  reportId: string;
  expiresInDays?: number;
}): Promise<{ token: string; publicPath: string; expiresAt: string }> {
  const admin = createAdminClient();
  const days = Math.min(Math.max(params.expiresInDays ?? 30, 1), 90);
  const expiresAt = new Date(Date.now() + days * 86_400 * 1000).toISOString();
  const token = generateExternalToken();
  const tokenHash = hashExternalToken(token);

  const { data, error } = await admin
    .from("marketing_reports")
    .update({
      share_token_hash: tokenHash,
      share_expires_at: expiresAt,
      share_revoked_at: null,
    })
    .eq("organization_id", params.organizationId)
    .eq("id", params.reportId)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    throw Object.assign(new Error("Relatório não encontrado nesta empresa."), {
      code: "not_found",
      status: 404,
    });
  }

  return {
    token,
    publicPath: `/relatorio/marketing/${token}`,
    expiresAt,
  };
}

export async function revokeReportShareLink(params: {
  organizationId: string;
  reportId: string;
  actorUserId: string;
  requestId?: string;
}): Promise<void> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("marketing_reports")
    .update({
      share_revoked_at: new Date().toISOString(),
    })
    .eq("organization_id", params.organizationId)
    .eq("id", params.reportId)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    throw Object.assign(new Error("Relatório não encontrado."), {
      code: "not_found",
      status: 404,
    });
  }

  void audit({
    action: "marketing.report_share_revoked",
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    resourceType: "marketing_report",
    resourceId: params.reportId,
    requestId: params.requestId ?? null,
  });
}

export interface SanitizedPublicReportView {
  brand: MarcaDeSaida;
  organizationDisplayName: string;
  title: string;
  periodStart: string;
  periodEnd: string;
  createdAtFormatted: string;
  summary: Record<string, unknown>;
}

export async function inspectExternalReportToken(
  token: string,
  now = new Date(),
): Promise<
  | { ok: true; data: SanitizedPublicReportView }
  | { ok: false; code: "marketing_link_relatorio_invalido"; status: 404 | 410; message: string }
> {
  if (!isValidExternalTokenFormat(token)) {
    return {
      ok: false,
      code: "marketing_link_relatorio_invalido",
      status: 404,
      message: "Link de relatório inválido.",
    };
  }

  const admin = createAdminClient();
  const tokenHash = hashExternalToken(token);

  const { data: reportRow } = await admin
    .from("marketing_reports")
    .select(
      "id, organization_id, title, period_start, period_end, summary_json, share_expires_at, share_revoked_at, created_at",
    )
    .eq("share_token_hash", tokenHash)
    .not("organization_id", "is", null)
    .maybeSingle();

  if (!reportRow) {
    return {
      ok: false,
      code: "marketing_link_relatorio_invalido",
      status: 404,
      message: "Relatório compartilhado não encontrado.",
    };
  }

  if (reportRow.share_revoked_at) {
    return {
      ok: false,
      code: "marketing_link_relatorio_invalido",
      status: 410,
      message: "O compartilhamento público deste relatório foi encerrado.",
    };
  }

  if (reportRow.share_expires_at) {
    const expMs = Date.parse(reportRow.share_expires_at as string);
    if (!Number.isFinite(expMs) || expMs <= now.getTime()) {
      return {
        ok: false,
        code: "marketing_link_relatorio_invalido",
        status: 410,
        message: "O prazo deste link de relatório expirou.",
      };
    }
  }

  const orgId = reportRow.organization_id as string;
  const [{ data: orgRow }, brand] = await Promise.all([
    admin.from("organizations").select("id, display_name, status, timezone").eq("id", orgId).maybeSingle(),
    marcaDaSaida(orgId),
  ]);

  if (!orgRow || !ehOperante(orgRow.status)) {
    return {
      ok: false,
      code: "marketing_link_relatorio_invalido",
      status: 410,
      message: "Relatório indisponível no momento.",
    };
  }

  const tz = (orgRow.timezone as string | null) || "America/Sao_Paulo";
  const rawSummary =
    reportRow.summary_json && typeof reportRow.summary_json === "object"
      ? (reportRow.summary_json as Record<string, unknown>)
      : {};

  return {
    ok: true,
    data: {
      brand,
      organizationDisplayName: (orgRow.display_name as string) || brand.nome,
      title: reportRow.title as string,
      periodStart: reportRow.period_start as string,
      periodEnd: reportRow.period_end as string,
      createdAtFormatted: formatMarketingDateTime(reportRow.created_at as string, undefined, tz),
      summary: rawSummary,
    },
  };
}
