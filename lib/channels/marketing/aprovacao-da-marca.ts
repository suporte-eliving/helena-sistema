import type { SupabaseClient } from "@supabase/supabase-js";

export const POLITICA_RESTRITA = "Somente a administração pode alterar a regra de aprovação desta marca.";
const VERIFICAR = "Não foi possível confirmar a regra de aprovação da marca. Confira o cadastro antes de continuar.";
const INTERNA = "Esta marca exige aprovação interna da revisão atual por um perfil autorizado.";
const SEM_PAPEL = "Seu perfil não pode aprovar publicações desta marca.";

type Acao = "aprovar" | "externa" | "dispensar" | "programar" | "trocar";
type Politica = { require_approval?: unknown; approval_roles?: unknown };
type Pessoa = { userId?: string | null; role?: string | null };

function papeisValidos(value: unknown): value is ("manager" | "admin")[] {
  return Array.isArray(value) && value.length > 0 && value.every((r) => r === "manager" || r === "admin");
}

export function podeEditarPoliticaDaMarca(
  original: Politica,
  role: string,
  exigir: boolean,
  papeis?: readonly string[],
): boolean {
  if (role === "admin") return true;
  if (role !== "manager" || !papeisValidos(original.approval_roles)) return false;
  const atuais = original.approval_roles;
  if (atuais.includes("manager")) return true;
  return original.require_approval === exigir &&
    (!papeis || (atuais.every((r) => papeis.includes(r)) && papeis.every((r) => atuais.some((a) => a === r))));
}

/** A decisão externa não comprova vínculo interno. A programação revê quem aprovou. */
export async function impedimentoDaMarca(
  db: SupabaseClient,
  organizationId: string,
  brandId: unknown,
  acao: Acao,
  pessoa: Pessoa = {},
): Promise<string | null> {
  if (brandId == null) return null;
  if (typeof brandId !== "string" || !brandId) return VERIFICAR;
  try {
    const { data, error } = await db.from("marketing_brands")
      .select("id,organization_id,require_approval,approval_roles")
      .eq("organization_id", organizationId).eq("id", brandId).maybeSingle();
    if (error || !data || data.id !== brandId || data.organization_id !== organizationId) return VERIFICAR;
    if (data.require_approval === false) return null;
    if (data.require_approval !== true || !papeisValidos(data.approval_roles)) return VERIFICAR;
    if (acao === "dispensar" || acao === "externa" || !pessoa.userId) return INTERNA;

    const { data: vinculo, error: erro } = await db.from("user_organizations")
      .select("organization_id,user_id,role,revoked_at")
      .eq("organization_id", organizationId).eq("user_id", pessoa.userId)
      .is("revoked_at", null).maybeSingle();
    if (erro) return VERIFICAR;
    if (!vinculo || vinculo.organization_id !== organizationId || vinculo.user_id !== pessoa.userId ||
        vinculo.revoked_at !== null || !data.approval_roles.includes(vinculo.role) ||
        (acao !== "programar" && vinculo.role !== pessoa.role)) {
      return acao === "programar" ? INTERNA : SEM_PAPEL;
    }
    return null;
  } catch {
    return VERIFICAR;
  }
}
