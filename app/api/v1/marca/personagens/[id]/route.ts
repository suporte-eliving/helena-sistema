import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { personagemMarcaInputSchema } from "@/lib/branding/dossie";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const patchSchema = personagemMarcaInputSchema.partial();

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "marca_personagens" });
  if (!authz.ok) return authz.response;

  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  }

  const lido = patchSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Dados inválidos.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  if (lido.data.agent_id) {
    const { data: ag } = await supabase
      .from("ai_agents")
      .select("id")
      .eq("organization_id", authz.org.orgId)
      .eq("id", lido.data.agent_id)
      .maybeSingle();
    if (!ag) {
      return fail("not_found", "Agente não encontrado nesta organização.", 404, { requestId });
    }
  }

  const payloadAtualizado = {
    ...lido.data,
    ...(lido.data.code !== undefined ? { code: lido.data.code.toUpperCase() } : {}),
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from("brand_characters")
    .update(payloadAtualizado)
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .select("*")
    .maybeSingle();

  if (error) {
    if (error.code === "23505") {
      return fail("conflict", "Já existe um personagem com este código nesta organização.", 409, {
        requestId,
      });
    }
    return fail("internal_error", error.message, 500, { requestId });
  }
  if (!data) return fail("not_found", "Personagem não encontrado.", 404, { requestId });

  audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "brand.character_saved",
    resourceType: "brand_characters",
    resourceId: data.id,
    requestId,
    metadata: {
      has_agent: Boolean(data.agent_id),
      is_active: data.is_active,
    },
  });

  return ok(data, { requestId });
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "marca_personagens" });
  if (!authz.ok) return authz.response;

  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) {
    return fail("validation_failed", "ID inválido.", 422, { requestId });
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("brand_characters")
    .delete()
    .eq("organization_id", authz.org.orgId)
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error) return fail("internal_error", error.message, 500, { requestId });
  if (!data) return fail("not_found", "Personagem não encontrado.", 404, { requestId });

  audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "brand.character_deleted",
    resourceType: "brand_characters",
    resourceId: id,
    requestId,
  });

  return ok({ deleted: true }, { requestId });
}

