/**
 * Dossiê Estratégico de Marca de 16 itens (`organization_brand_identities`).
 *
 * - GET: qualquer membro lê o dossiê e o medidor `calcularProntidaoDossie` (X/16).
 * - PUT: `admin+` salva rascunho ou aprova (`approve: true` grava `approved_at`/`approved_by`).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import {
  calcularProntidaoDossie,
  dossieMarcaInputSchema,
  type DossieMarcaRegistro,
} from "@/lib/branding/dossie";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "marca_dossie" });
  if (!authz.ok) return authz.response;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("organization_brand_identities")
    .select("*")
    .eq("organization_id", authz.org.orgId)
    .maybeSingle();

  if (error) return fail("internal_error", error.message, 500, { requestId });

  const registro = (data as unknown as DossieMarcaRegistro | null) ?? null;
  return ok(
    {
      dossie: registro,
      prontidao: calcularProntidaoDossie(registro),
    },
    { requestId },
  );
}

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "marca_dossie" });
  if (!authz.ok) return authz.response;

  const lido = dossieMarcaInputSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Dados inválidos.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const agora = new Date().toISOString();
  const { approve, ...campos } = lido.data;

  const payload = {
    organization_id: authz.org.orgId,
    purpose: campos.purpose ?? null,
    positioning: campos.positioning ?? null,
    brand_promise: campos.brand_promise ?? null,
    target_audience: campos.target_audience ?? null,
    archetype: campos.archetype ?? null,
    tone_of_voice: campos.tone_of_voice ?? null,
    recommended_vocabulary: campos.recommended_vocabulary ?? null,
    forbidden_words: campos.forbidden_words ?? null,
    key_differentials: campos.key_differentials ?? null,
    common_objections: campos.common_objections ?? null,
    social_proof: campos.social_proof ?? null,
    flagship_offer: campos.flagship_offer ?? null,
    default_cta: campos.default_cta ?? null,
    palette_json: campos.palette_json ?? null,
    typography_json: campos.typography_json ?? null,
    ...(approve === true
      ? { approved_at: agora, approved_by: authz.user.id }
      : approve === false
        ? { approved_at: null, approved_by: null }
        : {}),
    updated_at: agora,
  };

  const { data, error } = await supabase
    .from("organization_brand_identities")
    .upsert(payload, { onConflict: "organization_id" })
    .select("*")
    .single();

  if (error) return fail("internal_error", error.message, 500, { requestId });

  const prontidao = calcularProntidaoDossie(data as unknown as DossieMarcaRegistro);
  audit({
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    action: approve === true ? "brand.dossie_approved" : "brand.dossie_updated",
    resourceType: "organization_brand_identities",
    resourceId: authz.org.orgId,
    requestId,
    metadata: {
      preenchidos: prontidao.preenchidos,
      aprovado: prontidao.aprovado,
    },
  });

  return ok(
    {
      dossie: data,
      prontidao,
    },
    { requestId },
  );
}

