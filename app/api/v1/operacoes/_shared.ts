import type { SupabaseClient } from "@supabase/supabase-js";

import { fail } from "@/lib/api/wrappers";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

export const MENSAGEM_MODULO_DESLIGADO =
  "O módulo de Operações e Retaguarda (ERP) não está instalado nesta instalação.";

export async function exigirModuloOperacoesAtivo(requestId: string): Promise<Response | null> {
  const ativo = await moduloLigado(createAdminClient(), "erp_operacoes");
  if (!ativo) {
    return fail("not_found", MENSAGEM_MODULO_DESLIGADO, 404, { requestId });
  }
  return null;
}

export function erroTabelaModuloAusente(error: { code?: string } | null | undefined): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205";
}

export async function validarVinculosDaOrganizacao(
  supabase: SupabaseClient,
  orgId: string,
  payload: Record<string, unknown>,
  requestId: string,
): Promise<Response | null> {
  if (typeof payload.supplier_id === "string") {
    const { data } = await supabase
      .from("erp_suppliers")
      .select("id")
      .eq("id", payload.supplier_id)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!data) {
      return fail("validation_failed", "Fornecedor inválido para esta organização.", 422, {
        requestId,
      });
    }
  }

  if (typeof payload.contact_id === "string") {
    const { data } = await supabase
      .from("contacts")
      .select("id")
      .eq("id", payload.contact_id)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!data) {
      return fail("validation_failed", "Contato inválido para esta organização.", 422, {
        requestId,
      });
    }
  }

  if (typeof payload.lead_id === "string") {
    const { data } = await supabase
      .from("crm_leads")
      .select("id")
      .eq("id", payload.lead_id)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!data) {
      return fail("validation_failed", "Negócio inválido para esta organização.", 422, {
        requestId,
      });
    }
  }

  if (typeof payload.account_plan_id === "string") {
    const { data } = await supabase
      .from("account_plans")
      .select("id")
      .eq("id", payload.account_plan_id)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (!data) {
      return fail("validation_failed", "Plano de contas inválido para esta organização.", 422, {
        requestId,
      });
    }
  }

  return null;
}

