/**
 * Personagens de Marca & Atendimento (`brand_characters` — DEC-023).
 *
 * - GET: lista personagens da organização + lista resumida de agentes IA para vínculo.
 * - POST: cria/atualiza personagem, ou semeia os 4 personagens oficiais DEC-023
 *   (`seed_dec023: true`) sob clique explícito do administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  PERSONAGENS_DEC023_PADRAO,
  personagemMarcaInputSchema,
} from "@/lib/branding/dossie";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const seedSchema = z.object({ seed_dec023: z.literal(true) });

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "marca_personagens" });
  if (!authz.ok) return authz.response;

  const supabase = await createClient();
  const [personagensRes, agentesRes] = await Promise.all([
    supabase
      .from("brand_characters")
      .select("*")
      .eq("organization_id", authz.org.orgId)
      .order("created_at", { ascending: true }),
    supabase
      .from("ai_agents")
      .select("id, name")
      .eq("organization_id", authz.org.orgId)
      .is("archived_at", null)
      .order("name", { ascending: true }),
  ]);

  if (personagensRes.error) {
    return fail("internal_error", personagensRes.error.message, 500, { requestId });
  }

  return ok(
    {
      items: personagensRes.data ?? [],
      agents: agentesRes.data ?? [],
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "marca_personagens" });
  if (!authz.ok) return authz.response;

  const raw = await req.json().catch(() => ({}));
  const supabase = await createClient();

  if (seedSchema.safeParse(raw).success) {
    const linhas = PERSONAGENS_DEC023_PADRAO.map((p) => ({
      organization_id: authz.org.orgId,
      code: p.code,
      name: p.name,
      role_title: p.role_title,
      pillar: p.pillar,
      tone_voice: p.tone_voice,
      catchphrases: p.catchphrases,
      forbidden_terms: p.forbidden_terms,
      discourse_rules: p.discourse_rules ?? null,
      agent_id: null,
      is_active: true,
      updated_at: new Date().toISOString(),
    }));

    const { data, error } = await supabase
      .from("brand_characters")
      .upsert(linhas, { onConflict: "organization_id,code" })
      .select("*");

    if (error) return fail("internal_error", error.message, 500, { requestId });

    audit({
      organizationId: authz.org.orgId,
      actorUserId: authz.user.id,
      action: "brand.character_saved",
      resourceType: "brand_characters",
      resourceId: authz.org.orgId,
      requestId,
      metadata: { seeded_dec023: true, count: (data ?? []).length },
    });

    return ok({ items: data ?? [] }, { status: 201, requestId });
  }

  const lido = personagemMarcaInputSchema.safeParse(raw);
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Dados inválidos.", 422, {
      requestId,
    });
  }

  // Garante que `agent_id`, se enviado, pertence à mesma organização ativa.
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

  const { data, error } = await supabase
    .from("brand_characters")
    .upsert(
      {
        organization_id: authz.org.orgId,
        code: lido.data.code.toUpperCase(),
        name: lido.data.name,
        role_title: lido.data.role_title,
        pillar: lido.data.pillar,
        tone_voice: lido.data.tone_voice,
        catchphrases: lido.data.catchphrases,
        forbidden_terms: lido.data.forbidden_terms,
        discourse_rules: lido.data.discourse_rules ?? null,
        agent_id: lido.data.agent_id ?? null,
        is_active: lido.data.is_active,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,code" },
    )
    .select("*")
    .single();

  if (error) return fail("internal_error", error.message, 500, { requestId });

  audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: "brand.character_saved",
    resourceType: "brand_characters",
    resourceId: data.id,
    requestId,
    metadata: {
      code: data.code,
      has_agent: Boolean(data.agent_id),
      is_active: data.is_active,
    },
  });

  return ok(data, { status: 201, requestId });
}

