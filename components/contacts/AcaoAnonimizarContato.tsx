"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { escreveComoPlatformAdmin, roleAtLeast, type ActiveOrg, type AuthUser } from "@/lib/auth/types";
import type { Contact } from "@/lib/types/contacts";
import { AnonymizeDialog } from "./AnonymizeDialog";

interface Props {
  contactId: string;
  contact: Pick<Contact, "id" | "organization_id" | "is_anonymized">;
  user: Pick<AuthUser, "id" | "support" | "is_platform_admin" | "platform_admin_scope">;
  activeOrg: Pick<ActiveOrg, "orgId" | "role"> | null;
}

/** Só apresenta a ação. A API e a RPC revalidam o acesso e o segundo fator. */
export function AcaoAnonimizarContato({ contactId, contact, user, activeOrg }: Props) {
  if (!activeOrg || !user.id || !contactId || contact.id !== contactId) return null;
  if (!activeOrg.orgId || activeOrg.orgId !== contact.organization_id) return null;
  if (typeof contact.is_anonymized !== "boolean") return null;
  const suporte = user.support;
  if (suporte && (
    suporte.status !== "active" || suporte.access_mode !== "full" ||
    suporte.organization_id !== activeOrg.orgId || suporte.actor_user_id !== user.id
  )) return null;
  if (!roleAtLeast(activeOrg.role, "admin") && (suporte || !escreveComoPlatformAdmin(user))) {
    return null;
  }

  // Se a ficha, a autoridade ou a operação mudar, descarte toda a confirmação.
  const contexto = [
    user.id, suporte?.id, activeOrg.orgId, activeOrg.role, user.platform_admin_scope,
    contactId, contact.is_anonymized,
  ].join(":");
  return (
    <ConfirmarNaFicha
      key={contexto}
      contactId={contactId}
      organizationId={activeOrg.orgId}
      retomada={contact.is_anonymized}
    />
  );
}

function ConfirmarNaFicha(props: { contactId: string; organizationId: string; retomada: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="destructive" onClick={() => setOpen(true)}>
        {props.retomada ? t("Retomar anonimização") : t("Anonimizar contato")}
      </Button>
      {open && <AnonymizeDialog {...props} open onOpenChange={setOpen} />}
    </>
  );
}
