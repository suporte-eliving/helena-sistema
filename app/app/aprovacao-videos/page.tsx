import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { roleAtLeast } from "@/lib/auth/types";

import { AprovacaoVideosClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Aprovação de vídeos e imagens" };

export default async function AprovacaoVideosPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (!roleAtLeast(activeOrg.role, "agent") && !user.is_platform_admin) {
    redirect("/403");
  }

  return (
    <Suspense
      fallback={
        <div
          aria-busy="true"
          className="mx-auto flex w-full max-w-[1440px] flex-col gap-5"
        >
          <div className="h-14 w-72 animate-pulse rounded-lg bg-surface-elevated" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-20 animate-pulse rounded-lg bg-surface-elevated" />
            ))}
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(320px,410px)_minmax(0,1fr)]">
            <div className="h-[480px] animate-pulse rounded-lg bg-surface-elevated" />
            <div className="h-[480px] animate-pulse rounded-lg bg-surface-elevated" />
          </div>
        </div>
      }
    >
      <AprovacaoVideosClient
        userId={user.id}
        orgId={activeOrg.orgId}
        orgName={activeOrg.name}
        podeVerImagens={roleAtLeast(activeOrg.role, "manager") || Boolean(user.is_platform_admin && !user.support)}
        podeAlternar={!user.support && user.organizations.length > 1}
      />
    </Suspense>
  );
}
