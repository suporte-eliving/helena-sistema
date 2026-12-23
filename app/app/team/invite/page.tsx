import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { InviteForm } from "./_components/InviteForm";

export const dynamic = "force-dynamic";

export default async function TeamInvitePage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg || ROLE_RANK[activeOrg.role] < ROLE_RANK.admin) {
    redirect("/403");
  }
  const idioma = user.idioma;
  const t = (texto: string) => traduzir(texto, idioma);

  return (
    <div className="mx-auto flex h-full w-full max-w-4xl flex-col gap-6 p-4 sm:p-6">
      <header className="space-y-1">
        <h1 className="text-balance text-2xl font-semibold tracking-tight">{t("Convidar membros")}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t("Cole até 20 emails (um por linha) e escolha a role compartilhada.")}
        </p>
      </header>
      <InviteForm />
    </div>
  );
}
