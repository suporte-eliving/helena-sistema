import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";
import { createClient } from "@/lib/supabase/server";

import { NewProposalClient, type CursorDeNegocio, type LoteDeNegocios } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Nova Proposta" };

const cursorSchema = z.object({
  criadoEm: z.iso.datetime({ offset: true }),
  id: z.string().uuid(),
});

async function acessoAoFormulario() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) return null;
  const suportePermite = !user.support ||
    (user.support.status === "active" && user.support.access_mode === "full");
  return {
    orgId: activeOrg.orgId,
    userId: user.id,
    podeCriar: roleAtLeast(activeOrg.role, "agent") && suportePermite,
  };
}

async function consultarNegocios(
  orgId: string,
  cursor: CursorDeNegocio | null,
  preselecionado?: string,
): Promise<LoteDeNegocios | null> {
  try {
    const supabase = await createClient();
    // A busca direta e todos os lotes usam a mesma sessão com RLS e o mesmo vínculo.
    const negocios = (contar: boolean) => supabase
      .from("crm_leads")
      .select(
        "id,title,created_at,contact_id,contacts!inner(id,name,display_name,phone_number)",
        contar ? { count: "exact" } : {},
      )
      .eq("organization_id", orgId)
      .eq("contacts.organization_id", orgId)
      .not("contact_id", "is", null);
    let consulta = negocios(true)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(300);
    if (cursor) {
      consulta = consulta.or(
        `created_at.lt.${cursor.criadoEm},and(created_at.eq.${cursor.criadoEm},id.lt.${cursor.id})`,
      );
    }
    const { data, error, count } = await consulta;
    if (error || !data || count == null || count < data.length || (count > 0 && !data.length)) return null;

    // O negócio aberto pelo funil não ocupa uma posição no lote dos mais recentes.
    const ultimo = data.at(-1);
    const proximo = ultimo && count > data.length ? { criadoEm: ultimo.created_at, id: ultimo.id } : null;
    if (preselecionado && !data.some((lead) => lead.id === preselecionado)) {
      const direto = await negocios(false).eq("id", preselecionado).maybeSingle();
      if (direto.error) return null;
      if (direto.data) data.unshift(direto.data);
    }
    const leads = data.flatMap((item) => {
      const contato = Array.isArray(item.contacts) ? item.contacts[0] : item.contacts;
      if (!contato || !item.contact_id || contato.id !== item.contact_id) return [];
      return [{ id: item.id, title: item.title, contact_id: item.contact_id, contact: contato }];
    });
    return { leads, proximo };
  } catch {
    return null;
  }
}

export default async function NewProposalPage({
  searchParams,
}: {
  searchParams?: Promise<{ lead_id?: string }>;
}) {
  const acesso = await acessoAoFormulario();
  if (!acesso) redirect("/app");
  if (!acesso.podeCriar) redirect("/app/proposals");
  const { orgId, userId } = acesso;
  const solicitado = (await searchParams)?.lead_id;
  const id = z.string().uuid().safeParse(solicitado);
  const preselecionado = id.success ? id.data.toLowerCase() : undefined;
  const inicial = await consultarNegocios(orgId, null, preselecionado);

  async function carregarLoteAction(cursor: CursorDeNegocio | null) {
    "use server";
    const atual = await acessoAoFormulario();
    if (!atual?.podeCriar || atual.orgId !== orgId || atual.userId !== userId) return null;
    if (cursor === null) return consultarNegocios(orgId, null, preselecionado);
    const validado = cursorSchema.safeParse(cursor);
    if (!validado.success) return null;
    return consultarNegocios(orgId, validado.data);
  }

  return (
    <NewProposalClient
      key={`${orgId}/${userId}/${preselecionado ?? ""}`}
      inicial={inicial}
      solicitado={solicitado !== undefined}
      preselectedLeadId={preselecionado}
      carregarLoteAction={carregarLoteAction}
    />
  );
}
