"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { loadAuthUser } from "@/lib/auth/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { audit } from "@/lib/audit";
import { STATUS_OPERANTE } from "@/lib/organizacao/operante";
import {
  CHAVE_COMPARTILHAMENTO_IA,
  compartilhamentoSchema,
  SEM_COMPARTILHAMENTO,
} from "@/lib/ai/credenciais/compartilhamento";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";

const pedido = z.strictObject({
  policy: compartilhamentoSchema,
  revisao: z.string().datetime({ offset: true }).nullable(),
});

export async function salvarCompartilhamentoIA(input: unknown) {
  const auth = await escritaDeAdminOuRecusa();
  if (!auth.ok) return auth;
  const user = await loadAuthUser();
  if (!user || user.support || user.id !== auth.ctx.user.id) {
    return { ok: false, error: "forbidden_scope" } as const;
  }
  const parsed = pedido.safeParse(input);
  if (!parsed.success) return { ok: false, error: "selecao" } as const;
  const { policy, revisao } = parsed.data;
  const db = createAdminClient();
  const p = policy.mode === "off" ? SEM_COMPARTILHAMENTO : {
    ...policy, organizationIds: [...new Set(policy.organizationIds)],
  };
  if (p.mode === "selected") {
    const { data: c, error } = await db
      .from("ai_provider_credentials_safe")
      .select("id,organization_id,provider,is_active,validated_at,validation_error")
      .eq("id", p.credentialId)
      .maybeSingle();
    if (
      error || !c || !c.is_active || !c.validated_at || c.validation_error ||
      !["openai", PROVEDOR_POR_ASSINATURA].includes(c.provider) ||
      (c.provider === PROVEDOR_POR_ASSINATURA && !(await moduloLigado(db, "login_codex")))
    ) return { ok: false, error: "conexao" } as const;
    const ids = [c.organization_id, ...p.organizationIds];
    const { data: orgs, error: orgError } = await db
      .from("organizations")
      .select("id")
      .in("id", ids)
      .eq("status", STATUS_OPERANTE);
    if (orgError || orgs?.length !== ids.length || !ids.every((id) => orgs.some((o) => o.id === id))) {
      return { ok: false, error: "empresa" } as const;
    }
  }
  // Uma aba antiga não restaura uma permissão que outra pessoa acaba de revogar.
  const values = {
    valor: JSON.stringify(p),
    eh_segredo: false,
    semeado_do_env: false,
    updated_by: user.id,
    updated_at: new Date(Math.max(Date.now(), revisao ? Date.parse(revisao) + 1 : 0)).toISOString(),
  };
  const config = db.from("platform_config");
  const gravacao = revisao === null
    ? config.insert({ ...values, chave: CHAVE_COMPARTILHAMENTO_IA })
    : config.update(values).eq("chave", CHAVE_COMPARTILHAMENTO_IA).eq("updated_at", revisao);
  const { data, error } = await gravacao.select("updated_at").maybeSingle();
  if (error || !data) return { ok: false, error: "revisao" } as const;
  await audit({
    action: "ai.credential_updated",
    actorUserId: user.id,
    resourceType: "platform_config",
    resourceId: null,
    metadata: { configKey: CHAVE_COMPARTILHAMENTO_IA, mode: p.mode, credentialId: p.credentialId, organizationIds: p.organizationIds },
  });
  revalidatePath("/app/ai/credentials");
  return { ok: true, revisao: String(data.updated_at) } as const;
}
