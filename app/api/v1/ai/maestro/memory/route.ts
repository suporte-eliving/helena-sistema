/**
 * GET    /api/v1/ai/maestro/memory — Carrega as 4 camadas da memória contínua do Maestro.
 * POST   /api/v1/ai/maestro/memory — Inicia nova conversa, salva preferência pessoal ou regra institucional.
 * DELETE /api/v1/ai/maestro/memory — Arquiva memória pessoal do operador ou sessão de conversa.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { escreveComoPlatformAdmin, roleAtLeast } from "@/lib/auth/types";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import {
  archiveMaestroSession,
  loadMaestroUnifiedMemory,
  parseMaestroOperatorMemoryRow,
  parseMaestroSessionRow,
  resolveOrCreateMaestroSession,
  type MaestroSessionRow,
} from "@/lib/maestro";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const getQuerySchema = z.object({
  session_id: z.string().uuid().optional(),
});

const postBodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("new_session"),
    title: z.string().trim().max(120).optional(),
  }),
  z.object({
    kind: z.literal("operator_memory"),
    category: z.enum(["preferencia", "rotina", "apelido_atalho", "contexto_pessoal"]),
    title: z.string().trim().min(1, "Informe um título curto.").max(160),
    content: z.string().trim().min(1, "Informe o conteúdo da preferência.").max(2000),
  }),
  z.object({
    kind: z.literal("org_memory_entry"),
    title: z.string().trim().min(1, "Informe o título da regra.").max(200),
    body: z.string().trim().min(1, "Informe a descrição da regra.").max(4000),
  }),
]);

const deleteQuerySchema = z
  .object({
    operator_memory_id: z.string().uuid().optional(),
    session_id: z.string().uuid().optional(),
  })
  .refine((q) => Boolean(q.operator_memory_id || q.session_id), {
    message: "Informe operator_memory_id ou session_id para arquivar.",
  });

function normalizarChaveTitulo(titulo: string): string {
  return titulo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export async function GET(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const parsedQuery = getQuerySchema.safeParse({
    session_id: req.nextUrl.searchParams.get("session_id") ?? undefined,
  });
  if (!parsedQuery.success) {
    return fail(
      "validation_failed",
      parsedQuery.error.issues[0]?.message ?? "Parâmetros de consulta inválidos.",
      400,
      { requestId, details: parsedQuery.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "ai_agents",
    allowPlatformAdmin: "leitura",
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const orgId = authz.org.orgId;
  const userId = authz.user.id;
  const canReadAllOrgSessions = roleAtLeast(authz.org.role, "manager");

  try {
    const { data: sessionsRaw, error: sessionsErr } = await admin
      .from("maestro_sessions")
      .select("*")
      .eq("organization_id", orgId)
      .eq("user_id", userId)
      .order("last_mission_at", { ascending: false })
      .limit(30);

    if (sessionsErr) {
      logger.error("[maestro/memory] erro ao listar sessões do operador", {
        requestId,
        organization_id: orgId,
        error: sessionsErr.message,
      });
    }

    const listaSessoes = ((sessionsRaw ?? []) as Array<Record<string, unknown>>).map((row) =>
      parseMaestroSessionRow(row),
    );

    let activeSession: MaestroSessionRow | null = null;
    if (parsedQuery.data.session_id) {
      activeSession = await resolveOrCreateMaestroSession(admin, {
        organizationId: orgId,
        userId,
        originChannel: "web",
        requestedSessionId: parsedQuery.data.session_id,
        canReadAllOrgSessions,
      });
    } else {
      activeSession =
        listaSessoes.find((s) => s.status === "active" && s.origin_channel === "web") ??
        (await resolveOrCreateMaestroSession(admin, {
          organizationId: orgId,
          userId,
          originChannel: "web",
        }));
    }

    const sessoesUnicas: MaestroSessionRow[] = [];
    if (activeSession) {
      sessoesUnicas.push(activeSession);
    }
    for (const s of listaSessoes) {
      if (!sessoesUnicas.some((item) => item.id === s.id)) {
        sessoesUnicas.push(s);
      }
    }

    const unified = await loadMaestroUnifiedMemory(admin, {
      organizationId: orgId,
      userId,
      sessionId: activeSession?.id ?? null,
    });

    return ok(
      {
        active_session: unified.session ?? activeSession,
        sessions: sessoesUnicas,
        operator_memories: unified.operatorMemories,
        org_policy_document: unified.orgPolicyDocument,
        org_policy_version: unified.orgPolicyVersionNumber,
        org_memory_entries: unified.orgMemoryEntries.map((entry) => ({
          ...entry,
          valid_until: entry.validUntil,
        })),
      },
      { requestId },
    );
  } catch (err) {
    logger.error("[maestro/memory] falha ao carregar memória contínua", {
      requestId,
      organization_id: orgId,
      error: err instanceof Error ? err.message : String(err),
    });
    return fail("internal_error", "Não foi possível carregar a memória do Maestro.", 500, {
      requestId,
    });
  }
}

export async function POST(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const supportErr = await requireSupportWrite();
  if (supportErr) return supportErr;

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return fail("invalid_request", "Corpo JSON inválido.", 400, { requestId });
  }

  const parsed = postBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      parsed.error.issues[0]?.message ?? "Dados inválidos para memória do Maestro.",
      400,
      { requestId, details: parsed.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "ai_agents",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const orgId = authz.org.orgId;
  const userId = authz.user.id;
  const payload = parsed.data;

  if (payload.kind === "new_session") {
    const session = await resolveOrCreateMaestroSession(admin, {
      organizationId: orgId,
      userId,
      originChannel: "web",
      forceNewSession: true,
      initialTitleHint: payload.title ?? null,
    });
    return ok({ session }, { status: 201, requestId });
  }

  if (payload.kind === "operator_memory") {
    const chaveAlvo = normalizarChaveTitulo(payload.title);
    const { data: existentesRaw } = await admin
      .from("maestro_operator_memories")
      .select("*")
      .eq("organization_id", orgId)
      .eq("user_id", userId)
      .eq("status", "active")
      .limit(50);

    const existente = ((existentesRaw ?? []) as Array<Record<string, unknown>>).find(
      (row) => normalizarChaveTitulo(String(row.title ?? "")) === chaveAlvo,
    );

    const agoraIso = new Date().toISOString();
    if (existente && typeof existente.id === "string") {
      const { data: atualizada, error: updateErr } = await admin
        .from("maestro_operator_memories")
        .update({
          category: payload.category,
          title: payload.title,
          content: payload.content,
          updated_at: agoraIso,
        })
        .eq("organization_id", orgId)
        .eq("user_id", userId)
        .eq("id", existente.id)
        .select("*")
        .single();

      if (updateErr || !atualizada) {
        logger.error("[maestro/memory] erro ao atualizar memória pessoal", {
          requestId,
          organization_id: orgId,
          error: updateErr?.message ?? "sem linha",
        });
        return fail("internal_error", "Não foi possível salvar a preferência pessoal.", 500, {
          requestId,
        });
      }

      return ok(
        { memory: parseMaestroOperatorMemoryRow(atualizada as Record<string, unknown>) },
        { requestId },
      );
    }

    const { data: criada, error: insertErr } = await admin
      .from("maestro_operator_memories")
      .insert({
        organization_id: orgId,
        user_id: userId,
        category: payload.category,
        title: payload.title,
        content: payload.content,
        status: "active",
      })
      .select("*")
      .single();

    if (insertErr || !criada) {
      logger.error("[maestro/memory] erro ao inserir memória pessoal", {
        requestId,
        organization_id: orgId,
        error: insertErr?.message ?? "sem linha",
      });
      return fail("internal_error", "Não foi possível criar a preferência pessoal.", 500, {
        requestId,
      });
    }

    return ok(
      { memory: parseMaestroOperatorMemoryRow(criada as Record<string, unknown>) },
      { status: 201, requestId },
    );
  }

  // kind === "org_memory_entry"
  if (!roleAtLeast(authz.org.role, "manager") && !escreveComoPlatformAdmin(authz.user)) {
    return fail(
      "forbidden_role",
      "Apenas gestores ou administradores podem registrar regras institucionais da empresa.",
      403,
      { requestId },
    );
  }

  const { data: entry, error: entryErr } = await admin
    .from("org_memory_entries")
    .insert({
      organization_id: orgId,
      title: payload.title,
      body: payload.body,
      source: "manual",
      status: "active",
      created_by: userId,
    })
    .select("id, title, body, source, valid_until")
    .single();

  if (entryErr || !entry) {
    logger.error("[maestro/memory] erro ao criar regra institucional", {
      requestId,
      organization_id: orgId,
      error: entryErr?.message ?? "sem linha",
    });
    return fail("internal_error", "Não foi possível registrar a regra institucional.", 500, {
      requestId,
    });
  }

  void audit({
    action: "ai.org_memory_entry_created",
    actorUserId: userId,
    organizationId: orgId,
    resourceType: "org_memory_entry",
    resourceId: entry.id,
    requestId,
    bypassedRls: true,
    metadata: {
      subsystem: "maestro_memory",
      title: entry.title,
    },
  });

  return ok(
    {
      entry: {
        id: entry.id,
        title: entry.title,
        body: entry.body,
        source: entry.source,
        validUntil: entry.valid_until,
        valid_until: entry.valid_until,
      },
    },
    { status: 201, requestId },
  );
}

export async function DELETE(req: NextRequest) {
  const requestId = req.headers.get("X-Request-Id") ?? randomUUID();

  const supportErr = await requireSupportWrite();
  if (supportErr) return supportErr;

  const parsedQuery = deleteQuerySchema.safeParse({
    operator_memory_id: req.nextUrl.searchParams.get("operator_memory_id") ?? undefined,
    session_id: req.nextUrl.searchParams.get("session_id") ?? undefined,
  });
  if (!parsedQuery.success) {
    return fail(
      "validation_failed",
      parsedQuery.error.issues[0]?.message ?? "Parâmetros de exclusão inválidos.",
      400,
      { requestId, details: parsedQuery.error.flatten() },
    );
  }

  const authz = await requireRole("agent", {
    requestId,
    resource: "ai_agents",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;

  const admin = createAdminClient();
  const orgId = authz.org.orgId;
  const userId = authz.user.id;

  if (parsedQuery.data.operator_memory_id) {
    const agoraIso = new Date().toISOString();
    const { error: delErr } = await admin
      .from("maestro_operator_memories")
      .update({
        status: "archived",
        updated_at: agoraIso,
      })
      .eq("organization_id", orgId)
      .eq("user_id", userId)
      .eq("id", parsedQuery.data.operator_memory_id);

    if (delErr) {
      logger.error("[maestro/memory] erro ao arquivar memória pessoal", {
        requestId,
        organization_id: orgId,
        error: delErr.message,
      });
      return fail("internal_error", "Não foi possível arquivar a preferência pessoal.", 500, {
        requestId,
      });
    }

    return ok(
      { archived: true, operator_memory_id: parsedQuery.data.operator_memory_id },
      { requestId },
    );
  }

  const sessionId = parsedQuery.data.session_id!;
  const podeArquivarQualquerDaOrg =
    roleAtLeast(authz.org.role, "manager") || escreveComoPlatformAdmin(authz.user);

  const archived = await archiveMaestroSession(
    admin,
    orgId,
    sessionId,
    podeArquivarQualquerDaOrg ? undefined : userId,
  );

  return ok({ archived, session_id: sessionId }, { requestId });
}
