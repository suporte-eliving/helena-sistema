import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("../pos-entrada", () => ({
  aplicarEfeitosPosEntrada: vi.fn(async () => undefined),
}));

import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";

import { ingestMetaInbound } from "./ingest";
import type { InboundMessageEvent } from "./webhook";

const ORG = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const TEAM_WA_ID = "5519999999999";
const TEAM_PHONE = "+5519999999999";

function makeAdmin() {
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const query = (rows: unknown[] = [], single: unknown = null) => {
    const q: Record<string, unknown> = {
      select: () => q,
      eq: () => q,
      in: () => q,
      is: () => q,
      not: () => q,
      neq: () => q,
      gte: () => q,
      order: () => q,
      limit: () => q,
      maybeSingle: async () => ({ data: single, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: rows, error: null })),
    };
    return q;
  };

  const admin = {
    from(table: string) {
      if (table === "config_aviso_de_caso") {
        return query([], {
          telefone_destino: TEAM_PHONE,
          destino_jid: null,
          resposta_whatsapp_habilitada: true,
          channel_session_id: SESSION,
          destino_modo: "fixo",
        });
      }
      if (table === "config_aviso_de_agendamento") {
        return query([], null);
      }
      if (table === "user_organizations") {
        return query([{ user_id: "user-1", role: "admin", whatsapp_e164: TEAM_PHONE }]);
      }
      if (table === "messages") {
        return {
          ...query([], null),
          insert: () => ({
            select: () => ({ maybeSingle: async () => ({ data: { id: "msg-1" }, error: null }) }),
          }),
        };
      }
      return query([], null);
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "fn_upsert_wa_contact") return { data: "contact-1", error: null };
      if (fn === "fn_upsert_wa_conversation") return { data: "conv-1", error: null };
      return { data: null, error: null };
    },
  };

  return { admin: admin as never, rpcs };
}

function makeEvent(over: Partial<InboundMessageEvent>): InboundMessageEvent {
  return {
    kind: "inbound_message",
    wabaId: "waba-1",
    phoneNumberId: "phone-1",
    externalId: "wamid.test.1",
    from: TEAM_WA_ID,
    profileName: "Equipe",
    sentAt: new Date("2026-11-23T12:00:00.000Z"),
    type: "image",
    text: null,
    media: { id: "media-1", url: null, mime: "image/jpeg", voice: false },
    ...over,
  };
}

describe("lib/channels/meta/ingest — repasse de messageType no corte de modo fixo", () => {
  beforeEach(() => {
    limparCacheDoNumeroInterno();
  });

  it.each(["image", "sticker", "video", "document"])(
    "ignora %s sem legenda do número fixo antes do upsert de contato e conversa",
    async (type) => {
      const { admin, rpcs } = makeAdmin();
      const out = await ingestMetaInbound(
        admin,
        makeEvent({ type, externalId: `wamid.${type}`, text: null }),
        { organizationId: ORG, channelSessionId: SESSION },
      );

      expect(out).toEqual({ status: "ignored", reason: "numero_interno_de_aviso" });
      expect(rpcs.filter((r) => r.fn === "fn_upsert_wa_contact")).toHaveLength(0);
      expect(rpcs.filter((r) => r.fn === "fn_upsert_wa_conversation")).toHaveLength(0);
    },
  );

  it("permite áudio sem legenda de membro ativo em modo fixo para ir à transcrição do Maestro", async () => {
    const { admin, rpcs } = makeAdmin();
    const out = await ingestMetaInbound(
      admin,
      makeEvent({
        type: "audio",
        externalId: "wamid.audio.1",
        text: null,
        media: { id: "media-audio-1", url: null, mime: "audio/ogg", voice: true },
      }),
      { organizationId: ORG, channelSessionId: SESSION },
    );

    expect(out).toMatchObject({ status: "ingested", messageId: "msg-1", conversationId: "conv-1" });
    expect(rpcs.filter((r) => r.fn === "fn_upsert_wa_contact")).toHaveLength(1);
    expect(rpcs.filter((r) => r.fn === "fn_upsert_wa_conversation")).toHaveLength(1);
  });
});
