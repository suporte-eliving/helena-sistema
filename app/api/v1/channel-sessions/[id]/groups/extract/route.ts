/**
 * POST /api/v1/channel-sessions/[id]/groups/extract — extrai contatos dos grupos
 * de um número conectado para o CRM (com etiqueta automática/personalizada) ou
 * para download em CSV compatível com Excel e com o importador do CRM.
 *
 * Segurança:
 * - `requireSupportWrite()` barra mutação em `support_readonly`;
 * - `requireRole("manager")` (mesma régua de `GET/PUT /groups`);
 * - `organization_id` sempre resolvido da sessão autenticada, nunca do body;
 * - Nenhuma referência a nome de provider (fala via adapter `listGroupParticipants`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  CHANNEL_SESSION_REF_COLUMNS,
  DEFAULT_CHANNEL_PROVIDER,
  getAdapter,
  resolveSessionRef,
  type ChannelProvider,
  type ChannelSessionRef,
} from "@/lib/channels";
import {
  criarDepsDeExtracaoDeGrupos,
  extrairContatosDosGrupos,
  ExtracaoIndisponivel,
} from "@/lib/grupos/extrair-contatos";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const idSchema = z.string().uuid();
const groupChatIdSchema = z.string().regex(/^[\d-]+@g\.us$/);

const corpoSchema = z.object({
  group_chat_ids: z.array(groupChatIdSchema).min(1).max(20),
  group_subjects: z.record(z.string(), z.string().max(200).nullable()).optional(),
  modo: z.enum(["importar", "csv"]).default("importar"),
  tag: z.string().trim().max(40).nullable().optional(),
  offset: z.number().int().min(0).max(1_000_000).default(0),
});

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "channel_session_groups" });
  if (!authz.ok) return authz.response;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const id = idSchema.safeParse((await ctx.params).id);
  const corpo = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !corpo.success) {
    return fail("validation_failed", t("Selecione ao menos um grupo válido para extrair contatos."), 422, {
      requestId,
    });
  }

  const admin = createAdminClient();
  const { data: sessao, error } = await admin
    .from("channel_sessions")
    .select(`${CHANNEL_SESSION_REF_COLUMNS}, status, phone_number`)
    .eq("id", id.data)
    .eq("organization_id", authz.org.orgId)
    .is("archived_at", null)
    .maybeSingle();

  if (error) {
    logger.warn("grupos.extract: erro ao ler sessão do canal", { requestId });
    return fail("internal_error", t("Não foi possível ler o número conectado."), 500, { requestId });
  }

  const canal = sessao as (ChannelSessionRef & { status: string | null; phone_number: string | null }) | null;
  if (!canal) {
    return fail("not_found", t("Número não encontrado nesta organização."), 404, { requestId });
  }

  const adapter = (() => {
    try {
      return getAdapter((canal.provider ?? DEFAULT_CHANNEL_PROVIDER) as ChannelProvider);
    } catch {
      return null;
    }
  })();

  const listarParticipantes = adapter?.listGroupParticipants ?? null;
  if (!listarParticipantes || !adapter?.listGroups) {
    return fail(
      "conflict",
      t("Este canal não permite listar participantes de grupos."),
      409,
      { requestId },
    );
  }

  if (canal.status !== "WORKING") {
    return fail(
      "conflict",
      t("Este número não está conectado. Reconecte-o em Conexões e tente de novo."),
      409,
      { requestId },
    );
  }

  const sessionRef = resolveSessionRef(canal);
  try {
    const atuais = new Map((await adapter.listGroups({ sessionRef })).map((g) => [g.chatId, g]));
    const ids = [...new Set(corpo.data.group_chat_ids)];
    if (ids.some((chatId) => !atuais.has(chatId))) {
      return fail("conflict", t("Um grupo não está mais disponível para este número. Atualize a lista."), 409, { requestId });
    }
    const grupos = ids.map((chatId) => ({ chatId, subject: atuais.get(chatId)?.subject ?? null }));
    let pool;
    if (corpo.data.modo === "importar") {
      try {
        pool = getRequestPool();
      } catch {
        throw new ExtracaoIndisponivel();
      }
    }

    const resultado = await extrairContatosDosGrupos(
      criarDepsDeExtracaoDeGrupos(
        admin,
        (groupChatId) => listarParticipantes({ sessionRef, groupChatId }),
        pool,
      ),
      {
        organizationId: authz.org.orgId,
        actorUserId: authz.user.id,
        requestId,
        sessionPhone: canal.phone_number,
        grupos,
        modo: corpo.data.modo,
        tagPersonalizada: corpo.data.tag ?? null,
        offset: corpo.data.offset,
      },
    );
    return ok(resultado, { requestId });
  } catch (err) {
    logger.warn("grupos.extract: não foi possível concluir a extração", { requestId });
    if (err instanceof ExtracaoIndisponivel) {
      return fail("internal_error", t("Não foi possível validar os contatos. Confira a conexão com o banco de dados."), 503, { requestId });
    }
    return fail(
      "channel_unavailable",
      t("Não foi possível extrair os contatos dos grupos."),
      502,
      { requestId },
    );
  }
}
