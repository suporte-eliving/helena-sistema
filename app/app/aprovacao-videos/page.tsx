import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";

import { AprovacaoVideosClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Aprovação de Vídeos" };

export default async function AprovacaoVideosPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!roleAtLeast(activeOrg.role, "agent") && !user.is_platform_admin) {
    redirect("/403");
  }

  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">…</div>}>
      <AprovacaoVideosClient />
    </Suspense>
  );
}
