import type { EventHandler } from "@/lib/event-log/dispatcher";
import { createAdminClient } from "@/lib/supabase/admin";
import { env } from "@/lib/env";
import { playSettings } from "./contract";

export const playReceivedHandler: EventHandler = {
  key: "play-received.v1",
  events: ["play.received"],
  naOrgParada: "roda",
  async handle(row) {
    const config = playSettings.safeParse(env);
    if (
      !config.success ||
      config.data.ELIVING_PLAY_ORG_ID !== row.organization_id ||
      row.entity_kind !== "play_inbox" ||
      !row.entity_id
    )
      return { consumer_key: this.key, status: "error", detail: "Conexão de cursos indisponível." };
    const apply = config.data.ELIVING_PLAY_RECEIVER === "production-registrations"
      ? "fn_play_registration_apply" : "fn_play_apply";
    const { data, error } = await createAdminClient().rpc(apply, {
      p_org: row.organization_id,
      p_connection: config.data.ELIVING_PLAY_CONNECTION_ID,
      p_receipt: row.entity_id,
    });
    if (error || !data || data === "missing")
      return { consumer_key: this.key, status: "error", detail: "Recibo indisponível." };
    return { consumer_key: this.key, status: "ok", detail: String(data) };
  },
};
