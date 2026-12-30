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

  const lido = dossieMarcaInputSchema.strict().safeParse(await req.json().catch(() => null));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "Dados inválidos.", 422, {
      requestId,
    });
  }

  const supabase = await createClient();
  const agora = new Date().toISOString();
  const { approve, ...campos } = lido.data;

  const semConteudo = Object.keys(campos).length === 0;
  if (semConteudo && approve !== false) {
    return fail("validation_failed", "Informe os campos do dossiê.", 422, { requestId });
  }
  // Pausar não deve gravar as alterações do formulário. Um rascunho nunca
  // herda a autorização que pertencia ao texto anteriormente aprovado.
  const alteracao = {
    approved_at: approve === true ? agora : null,
    approved_by: approve === true ? authz.user.id : null,
    updated_at: agora,
  };
  const tabela = supabase.from("organization_brand_identities");
  const gravacao = semConteudo
    ? tabela.update(alteracao).eq("organization_id", authz.org.orgId)
    : tabela.upsert(
        { organization_id: authz.org.orgId, ...campos, ...alteracao },
        { onConflict: "organization_id" },
      );
  const { data, error } = await gravacao.select("*").maybeSingle();

  if (error) return fail("internal_error", "Não foi possível gravar o dossiê.", 500, { requestId });
  if (!data) return fail("not_found", "Dossiê não encontrado.", 404, { requestId });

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

