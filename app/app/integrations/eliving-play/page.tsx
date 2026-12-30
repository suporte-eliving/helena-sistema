import Link from "next/link";
import { notFound } from "next/navigation";
import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { playSettings } from "@/lib/eliving-play/contract";
import { env } from "@/lib/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { PlayPanel, summary } from "./panel";

export const dynamic = "force-dynamic";
export default async function Education() {
  const user = await loadAuthUser();
  const org = user ? await resolveActiveOrg(user) : null;
  const config = playSettings.safeParse(env);
  if (
    !org ||
    user?.support ||
    org.role !== "admin" ||
    !config.success ||
    org.orgId !== config.data.ELIVING_PLAY_ORG_ID
  )
    notFound();
  const registrations = config.data.ELIVING_PLAY_RECEIVER === "production-registrations";
  const { data, error } = await createAdminClient().rpc(registrations ? "fn_play_registration_summary" : "fn_play_summary", {
    p_org: org.orgId,
    p_connection: config.data.ELIVING_PLAY_CONNECTION_ID,
  });
  const result = summary.safeParse(data);
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link className="text-sm text-muted-foreground underline" href="/app/integrations">
        Voltar para integrações
      </Link>
      {error || !result.success ? (
        <p role="alert">
          Não foi possível consultar os recibos. Verifique a empresa configurada e a migração de
          cursos.
        </p>
      ) : (
        <PlayPanel stats={result.data} registrations={registrations} />
      )}
    </div>
  );
}
