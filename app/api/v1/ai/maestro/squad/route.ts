/**
 * GET  /api/v1/ai/maestro/squad — Lista o Esquadrão de Especialistas do Maestro na organização.
 * POST /api/v1/ai/maestro/squad — Provisiona ou sincroniza o Esquadrão completo (somente admin).
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin } from "@/lib/auth/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import {
  DEFAULT_MAESTRO_MODEL,
  DEFAULT_MAESTRO_PROVIDER,
  MAESTRO_SPECIALISTS,
  provisionMaestroSquad,
} from "@/lib/maestro";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const SQUAD_AGENT_COLUMNS =
  "id, name, description, model, is_active, published_version_id, paused_at, archived_at, config, updated_at, " +
  "versao_publicada:ai_agent_versions!ai_agents_published_version_id_fkey(id, version_number, provider, model, credential_id, status)";

const provisionBodySchema = z
  .object({
    preferred_provider: z.string().trim().min(1).max(64).optional(),
    preferred_model: z.string().trim().min(1).max(128).optional(),
    preferred_credential_id: z.string().uuid().optional(),
  })
  .optional()
  .default({});

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const authz = await requireRole("agent", {
    requestId,
    resource: "ai_agents",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const orgId = authz.org.orgId;

  const [agentsRes, credsRes] = await Promise.all([
    admin
      .from("ai_agents")
      .select(SQUAD_AGENT_COLUMNS)
      .eq("organization_id", orgId)
      .is("archived_at", null)
      .not("config->>maestro_role", "is", null)
      .order("created_at", { ascending: true }),
    admin
      .from("ai_provider_credentials_safe")
      .select("id, label, provider, api_key_last4, validated_at")
      .eq("organization_id", orgId)
      .eq("is_active", true)
      .order("validated_at", { ascending: false }),
  ]);

  if (agentsRes.error) {
    logger.error("[maestro/squad] erro ao listar agentes do esquadrão", {
      requestId,
      organization_id: orgId,
      error: agentsRes.error.message,
    });
    return fail("internal_error", "Não foi possível carregar o Esquadrão do Maestro.", 500, {
      requestId,
    });
  }

  return ok(
    {
      agents: agentsRes.data ?? [],
      credentials: credsRes.data ?? [],
      specialists: MAESTRO_SPECIALISTS,
      default_provider: DEFAULT_MAESTRO_PROVIDER,
      default_model: DEFAULT_MAESTRO_MODEL,
    },
    { requestId },
  );
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const supportErr = await requireSupportWrite();
  if (supportErr) return supportErr;

  let rawBody: unknown = {};
  try {
    const text = await req.text();
    if (text.trim().length > 0) {
      rawBody = JSON.parse(text);
    }
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = provisionBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Parâmetros de provisionamento inválidos.",
      400,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("admin", {
    requestId,
    resource: "ai_agents",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  try {
    const provisioned = await provisionMaestroSquad({
      organizationId: authz.org.orgId,
      userId: authz.user.id,
      isPlatformAdmin: escreveComoPlatformAdmin(authz.user),
      preferredProvider: parsed.data.preferred_provider,
      preferredModel: parsed.data.preferred_model,
      preferredCredentialId: parsed.data.preferred_credential_id,
    });

    void audit({
      action: "ai_agent.reconciled",
      actorUserId: authz.user.id,
      organizationId: authz.org.orgId,
      resourceType: "maestro_squad",
      requestId,
      bypassedRls: true,
      metadata: {
        subsystem: "maestro",
        event: "squad_provisioned",
        provider: provisioned.provider,
        model: provisioned.model,
        credential_id: provisioned.credentialId,
        agents_count: provisioned.agents.length,
      },
    });

    return ok(provisioned, { requestId });
  } catch (err) {
    logger.error("[maestro/squad] falha ao provisionar esquadrão", {
      requestId,
      organization_id: authz.org.orgId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail(
      "unprocessable_entity",
      err instanceof Error ? err.message : "Não foi possível sincronizar o Esquadrão do Maestro.",
      422,
      { requestId },
    );
  }
}
