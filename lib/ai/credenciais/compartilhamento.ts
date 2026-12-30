import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { loadCredential } from "@/lib/ai/credentials";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { STATUS_OPERANTE } from "@/lib/organizacao/operante";
import { lerLoginCodexRenovandoSeProxima } from "./login-codex";

export const CHAVE_COMPARTILHAMENTO_IA = "AI_SHARED_CREDENTIAL_POLICY";
export const compartilhamentoSchema = z.strictObject({
  mode: z.enum(["off", "selected"]),
  credentialId: z.string().uuid().nullable(),
  organizationIds: z.array(z.string().uuid()).max(1000),
}).refine((p) => p.mode === "off" || (p.credentialId && p.organizationIds.length > 0));

export type PoliticaCompartilhamento = z.infer<typeof compartilhamentoSchema>;
export const SEM_COMPARTILHAMENTO: PoliticaCompartilhamento = {
  mode: "off", credentialId: null, organizationIds: [],
};

export function empresaAutorizada(p: PoliticaCompartilhamento, orgId: string) {
  return p.mode === "selected" && Boolean(p.credentialId) && p.organizationIds.includes(orgId);
}

/** Leitura sem mutação. O legado global exige revisão, jamais vira uma lista implícita. */
export async function lerEstadoCompartilhamento(db: SupabaseClient) {
  const { data, error } = await db
    .from("platform_config")
    .select("valor, updated_at")
    .eq("chave", CHAVE_COMPARTILHAMENTO_IA)
    .maybeSingle();
  if (error) throw new Error("politica_indisponivel");
  const revisao: string | null = data?.updated_at ?? null;
  if (!data) return { policy: SEM_COMPARTILHAMENTO, revisao, pendente: false };
  try {
    const policy = compartilhamentoSchema.parse(JSON.parse(data.valor));
    return {
      policy: policy.mode === "off" ? SEM_COMPARTILHAMENTO : policy,
      revisao,
      pendente: false,
    };
  } catch {
    return { policy: SEM_COMPARTILHAMENTO, revisao, pendente: true };
  }
}

export async function origemCompartilhada(db: SupabaseClient, orgId: string, provider?: string) {
  if (provider && provider !== "openai" && provider !== PROVEDOR_POR_ASSINATURA) return null;
  const estado = await lerEstadoCompartilhamento(db).catch(() => null);
  if (!estado || !empresaAutorizada(estado.policy, orgId)) return null;
  const { data: c, error } = await db
    .from("ai_provider_credentials_safe")
    .select("id,organization_id,provider,is_active,validated_at,validation_error")
    .eq("id", estado.policy.credentialId)
    .eq("is_active", true)
    .maybeSingle();
  if (
    error || !c || c.organization_id === orgId || !c.validated_at || c.validation_error ||
    !["openai", PROVEDOR_POR_ASSINATURA].includes(c.provider) ||
    (provider && provider !== c.provider)
  ) return null;
  const { data: orgs, error: orgError } = await db
    .from("organizations")
    .select("id,status")
    .in("id", [orgId, c.organization_id]);
  if (
    orgError ||
    ![orgId, c.organization_id].every((id) =>
      orgs?.some((o) => o.id === id && o.status === STATUS_OPERANTE),
    )
  ) return null;
  if (c.provider === PROVEDOR_POR_ASSINATURA && !(await moduloLigado(db, "login_codex"))) return null;
  return { id: String(c.id), organization_id: String(c.organization_id), provider: String(c.provider) };
}

export async function resolverConexaoCompartilhada(
  db: SupabaseClient,
  orgId: string,
  provider?: string,
) {
  const c = await origemCompartilhada(db, orgId, provider);
  if (!c) return null;
  const origem = { provider: c.provider, credentialId: c.id, sourceOrgId: c.organization_id };
  if (c.provider === PROVEDOR_POR_ASSINATURA) {
    const tokens = await lerLoginCodexRenovandoSeProxima({
      admin: db, orgId: c.organization_id, credentialId: c.id,
    });
    return tokens ? { ...origem, apiKey: tokens.access_token } : null;
  }
  const loaded = await loadCredential(c.id, c.organization_id);
  return loaded.provider === "openai" ? { ...origem, apiKey: loaded.apiKey } : null;
}

/** Só devolve o necessário à chamada. O restante do cofre não acompanha o turno. */
export async function lerLoginParaExecucao(
  p: Parameters<typeof lerLoginCodexRenovandoSeProxima>[0],
) {
  const own = await lerLoginCodexRenovandoSeProxima(p);
  if (own) return { access_token: own.access_token, sourceOrgId: p.orgId, credentialId: null };
  const shared = await resolverConexaoCompartilhada(p.admin, p.orgId, PROVEDOR_POR_ASSINATURA);
  return shared
    ? { access_token: shared.apiKey, sourceOrgId: shared.sourceOrgId, credentialId: shared.credentialId }
    : null;
}
