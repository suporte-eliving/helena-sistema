import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { limparCacheDoNumeroInterno } from "./numero-interno-de-aviso";
import {
  consumirComResultado,
  parseComandoDeRespostaDoSuporte,
} from "./resposta-whatsapp-ao-caso";

const CASO = "02920000-5555-4000-8000-000000000001";
const ORG = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const TEAM_PHONE = "+5531998966398";

describe("parseComandoDeRespostaDoSuporte", () => {
  it("lê uma decisão endereçada ao caso exato", () => {
    expect(parseComandoDeRespostaDoSuporte(`RESPONDER ${CASO} A escola confirmou o tamanho G.`)).toEqual({
      caseId: CASO,
      action: "resolved",
      body: "A escola confirmou o tamanho G.",
    });
  });

  it("lê um pedido para a IA perguntar algo ao cliente", () => {
    expect(parseComandoDeRespostaDoSuporte(`perguntar ${CASO} Pergunte qual escola ele frequenta.`)).toEqual({
      caseId: CASO,
      action: "need_lead_info",
      body: "Pergunte qual escola ele frequenta.",
    });
  });

  it.each([
    "A escola tem tamanho G.",
    `RESPONDER ${CASO} `,
    `RESPONDER ${CASO} ${"a".repeat(4001)}`,
    "RESPONDER nao-e-uuid diga sim",
  ])("recusa comando ausente ou malformado: %s", (texto) => {
    expect(parseComandoDeRespostaDoSuporte(texto)).toBeNull();
  });
});

describe("consumirComResultado — modo fixo com áudio e sessão ativa do Maestro", () => {
  beforeEach(() => {
    limparCacheDoNumeroInterno();
  });

  function criarDbFixo(opts: {
    hasActiveMaestroSession?: boolean;
    hasPendingConfirmationMission?: boolean;
    isTeamMember?: boolean;
    memberRole?: string;
    onMissionFilter?: (col: string, val: unknown) => void;
  }) {
    const rpc = vi.fn(async () => ({ data: "accepted", error: null }));
    const from = vi.fn((table: string) => {
      const builder: Record<string, unknown> = {};
      builder.select = () => builder;
      builder.eq = (col: string, val: unknown) => {
        if (table === "maestro_missions") opts.onMissionFilter?.(col, val);
        return builder;
      };
      builder.is = () => builder;
      builder.not = () => builder;
      builder.gte = (col: string, val: unknown) => {
        if (table === "maestro_missions") opts.onMissionFilter?.(col, val);
        return builder;
      };
      builder.order = () => builder;
      builder.limit = () => builder;
      builder.maybeSingle = async () => {
        if (table === "config_aviso_de_caso") {
          return {
            data: {
              telefone_destino: TEAM_PHONE,
              destino_jid: null,
              resposta_whatsapp_habilitada: true,
              channel_session_id: SESSION,
              destino_modo: "fixo",
            },
            error: null,
          };
        }
        if (table === "maestro_sessions" && opts.hasActiveMaestroSession) {
          return {
            data: {
              id: "44444444-4444-4444-8444-444444444444",
              organization_id: ORG,
              user_id: USER_ID,
              origin_channel: "whatsapp",
              title: "Sessão ativa",
              rolling_summary: "",
              working_context: {},
              status: "active",
              turn_count: 1,
              last_mission_at: new Date().toISOString(),
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
            error: null,
          };
        }
        if (table === "maestro_missions" && opts.hasPendingConfirmationMission) {
          return {
            data: { id: "55555555-5555-4555-8555-555555555555" },
            error: null,
          };
        }
        return { data: null, error: null };
      };
      builder.then = (resolve: (v: unknown) => unknown) => {
        if (table === "user_organizations") {
          return Promise.resolve({
            data:
              opts.isTeamMember === false
                ? []
                : [
                    {
                      user_id: USER_ID,
                      role: opts.memberRole ?? "admin",
                      whatsapp_e164: TEAM_PHONE,
                    },
                  ],
            error: null,
          }).then(resolve);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      };
      return builder;
    });

    return { db: { rpc, from } as unknown as SupabaseClient, rpc };
  }

  it("não engole áudio sem texto (texto: null, messageType: audio) vindo de membro ativo da equipe em modo fixo", async () => {
    const { db } = criarDbFixo({ isTeamMember: true, hasActiveMaestroSession: false });

    const res = await consumirComResultado(db, {
      organizationId: ORG,
      channelSessionId: SESSION,
      identidade: { kind: "phone", phone: TEAM_PHONE, lid: null },
      direction: "inbound",
      texto: null,
      externalId: "msg-audio-1",
      messageType: "audio",
    });

    expect(res).toEqual({ consumed: false, result: null });
  });

  it.each(["image", "sticker", "video", "document", undefined])(
    "consome mídia não-áudio sem legenda (%s) de membro ativo em modo fixo mesmo com sessão ou confirmação pendente",
    async (messageType) => {
      const { db } = criarDbFixo({
        isTeamMember: true,
        hasActiveMaestroSession: true,
        hasPendingConfirmationMission: true,
      });

      const res = await consumirComResultado(db, {
        organizationId: ORG,
        channelSessionId: SESSION,
        identidade: { kind: "phone", phone: TEAM_PHONE, lid: null },
        direction: "inbound",
        texto: null,
        externalId: `msg-media-${String(messageType)}`,
        messageType,
      });

      expect(res).toEqual({ consumed: true, result: null });
    },
  );

  it("não engole continuação em texto sem prefixo quando membro ativo tem sessão recente do Maestro em modo fixo", async () => {
    const { db } = criarDbFixo({ isTeamMember: true, hasActiveMaestroSession: true });

    const res = await consumirComResultado(db, {
      organizationId: ORG,
      channelSessionId: SESSION,
      identidade: { kind: "phone", phone: TEAM_PHONE, lid: null },
      direction: "inbound",
      texto: "e os de amanhã?",
      externalId: "msg-followup-1",
      messageType: "text",
    });

    expect(res).toEqual({ consumed: false, result: null });
  });

  it("libera código customizado em modo fixo quando existe missão awaiting_confirmation (<2h) sem sessão recente", async () => {
    const filtros: Array<[string, unknown]> = [];
    const { db } = criarDbFixo({
      isTeamMember: true,
      memberRole: "agent",
      hasActiveMaestroSession: false,
      hasPendingConfirmationMission: true,
      onMissionFilter: (col, val) => filtros.push([col, val]),
    });

    const res = await consumirComResultado(db, {
      organizationId: ORG,
      channelSessionId: SESSION,
      identidade: { kind: "phone", phone: TEAM_PHONE, lid: null },
      direction: "inbound",
      texto: "APROVAR-42",
      externalId: "msg-custom-code-1",
      messageType: "text",
    });

    expect(res).toEqual({ consumed: false, result: null });
    expect(filtros).toContainEqual(["status", "awaiting_confirmation"]);
    expect(filtros).toContainEqual(["requested_by_user_id", USER_ID]);
    expect(filtros.some(([col]) => col === "updated_at")).toBe(true);
  });

  it("libera código customizado para manager/admin sem restringir a requested_by_user_id", async () => {
    const filtros: Array<[string, unknown]> = [];
    const { db } = criarDbFixo({
      isTeamMember: true,
      memberRole: "manager",
      hasActiveMaestroSession: false,
      hasPendingConfirmationMission: true,
      onMissionFilter: (col, val) => filtros.push([col, val]),
    });

    const res = await consumirComResultado(db, {
      organizationId: ORG,
      channelSessionId: SESSION,
      identidade: { kind: "phone", phone: TEAM_PHONE, lid: null },
      direction: "inbound",
      texto: "CONFIRMAR-LOTE-9",
      externalId: "msg-custom-code-2",
      messageType: "text",
    });

    expect(res).toEqual({ consumed: false, result: null });
    expect(filtros).toContainEqual(["status", "awaiting_confirmation"]);
    expect(filtros.some(([col]) => col === "requested_by_user_id")).toBe(false);
  });

  it("continua consumindo texto solto em modo fixo quando membro NÃO possui sessão ativa nem confirmação pendente", async () => {
    const { db } = criarDbFixo({
      isTeamMember: true,
      hasActiveMaestroSession: false,
      hasPendingConfirmationMission: false,
    });

    const res = await consumirComResultado(db, {
      organizationId: ORG,
      channelSessionId: SESSION,
      identidade: { kind: "phone", phone: TEAM_PHONE, lid: null },
      direction: "inbound",
      texto: "ok obrigado",
      externalId: "msg-plain-1",
      messageType: "text",
    });

    expect(res).toEqual({ consumed: true, result: null });
  });
});
