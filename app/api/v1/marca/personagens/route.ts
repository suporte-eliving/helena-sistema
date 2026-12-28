/**
 * Personagens de Marca & Atendimento (`brand_characters` — DEC-023).
 *
 * - GET: lista personagens da organização + lista resumida de agentes IA para vínculo.
 * - POST: cria um personagem, ou adiciona exemplos ausentes da DEC-023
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

const codigosModelo = new Set(PERSONAGENS_DEC023_PADRAO.map((p) => p.code));
const seedSchema = z.object({
  seed_dec023: z.literal(true),
  // Clientes antigos podem pedir o conjunto completo. A prévia nova envia só o que mostrou.
  codes: z.array(z.string().refine((code) => codigosModelo.has(code)))
    .min(1).max(codigosModelo.size).optional(),
}).strict();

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

  if (personagensRes.error || agentesRes.error) {
    return fail("internal_error", "Não foi possível consultar personagens e agentes.", 500, { requestId });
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

  if (raw?.seed_dec023 === true) {
    const modelo = seedSchema.safeParse(raw);
    if (!modelo.success) {
      return fail("validation_failed", "Seleção de personagens inválida.", 422, { requestId });
    }
    const selecionados = new Set(modelo.data.codes ?? codigosModelo);
    const linhas = PERSONAGENS_DEC023_PADRAO.filter((p) => selecionados.has(p.code)).map((p) => ({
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
      // O conflito é resolvido no banco, mesmo se outra pessoa gravar após a prévia.
      .upsert(linhas, { onConflict: "organization_id,code", ignoreDuplicates: true })
      .select("*");

    if (error) return fail("internal_error", "Não foi possível adicionar os personagens.", 500, { requestId });

    audit({
      organizationId: authz.org.orgId,
      actorUserId: authz.user.id,
      action: "brand.character_saved",
      resourceType: "brand_characters",
      resourceId: authz.org.orgId,
      requestId,
      metadata: { seeded_dec023: true, count: (data ?? []).length },
    });

    return ok({ items: data ?? [] }, { status: data?.length ? 201 : 200, requestId });
  }

  const lido = personagemMarcaInputSchema.safeParse(raw);
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Dados inválidos.", 422, {
      requestId,
    });
  }

  // Garante que `agent_id`, se enviado, pertence à mesma organização ativa.
  if (lido.data.agent_id) {
    const { data: ag, error: erroAgente } = await supabase
      .from("ai_agents")
      .select("id")
      .eq("organization_id", authz.org.orgId)
      .eq("id", lido.data.agent_id)
      .is("archived_at", null)
      .maybeSingle();
    if (erroAgente) return fail("internal_error", "Não foi possível conferir o agente.", 500, { requestId });
    if (!ag) {
      return fail("not_found", "Agente não encontrado nesta organização.", 404, { requestId });
    }
  }

  const { data, error } = await supabase
    .from("brand_characters")
    .insert({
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
    })
    .select("*")
    .single();

  if (error?.code === "23505") {
    return fail("conflict", "Já existe um personagem com este código nesta organização.", 409, { requestId });
  }
  if (error) return fail("internal_error", "Não foi possível criar o personagem.", 500, { requestId });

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

