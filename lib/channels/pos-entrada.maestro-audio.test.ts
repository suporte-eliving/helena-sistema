import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(async () => undefined),
  garantirLeadDaConversa: vi.fn(async () => ({ criado: true, leadId: "lead-1" })),
  encerraDemanda: vi.fn(async () => ({ lead: {}, jaEstava: false })),
  casarOrigemPorHorario: vi.fn(async () => undefined),
  acelerarFollowupDoInbound: vi.fn(async () => undefined),
  drenarEventosDoInbound: vi.fn(async () => undefined),
  ehContatoDoNumeroInterno: vi.fn(async () => false),
  tryHandleTeamWhatsappMaestroCommand: vi.fn(),
  uploadDeVoz: vi.fn(async () => "org-1/conv-1/voz-agente-m1-1.ogg"),
  adapterSend: vi.fn(async () => ({ externalId: "ext-out-1" })),
  resolveRecipient: vi.fn(() => "5511999998888"),
  isConfigured: vi.fn(() => true),
}));

vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({
  garantirLeadDaConversa: mocks.garantirLeadDaConversa,
}));
vi.mock("@/lib/leads/encerramento", () => ({
  encerraDemanda: mocks.encerraDemanda,
}));
vi.mock("@/lib/leads/origem-por-horario", () => ({
  casarOrigemPorHorario: mocks.casarOrigemPorHorario,
}));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({
  acelerarFollowupDoInbound: mocks.acelerarFollowupDoInbound,
  drenarEventosDoInbound: mocks.drenarEventosDoInbound,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({
  ehContatoDoNumeroInterno: mocks.ehContatoDoNumeroInterno,
}));
vi.mock("@/lib/contacts/contato-pessoal", () => ({
  lerPessoalDoContato: vi.fn(async () => ({ pessoal: false, erro: null })),
}));
vi.mock("@/lib/channels/desativado", () => ({
  idsDosCanaisDesativados: vi.fn(async () => []),
}));
vi.mock("@/lib/agent-engine/agent/inbound-turn", () => ({
  uploadDeVoz: mocks.uploadDeVoz,
}));
vi.mock("@/lib/channels", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    getAdapter: () => ({
      resolveRecipient: mocks.resolveRecipient,
      isConfigured: mocks.isConfigured,
      send: mocks.adapterSend,
    }),
    resolveSessionRef: () => "sess-ref-1",
  };
});
vi.mock("@/lib/maestro/whatsapp-command", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    tryHandleTeamWhatsappMaestroCommand: mocks.tryHandleTeamWhatsappMaestroCommand,
  };
});

import {
  aplicarEfeitosPosEntrada,
  retomarAudioAdiadoDeMembroSemTranscricao,
  tentarComandoMaestroPorAudioTranscrito,
  type EntradaDeMensagem,
} from "./pos-entrada";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const CONTACT_ID = "22222222-2222-4222-8222-222222222222";
const CONV_ID = "33333333-3333-4333-8333-333333333333";
const MSG_ID = "44444444-4444-4444-8444-444444444444";
const SESSION_ID = "55555555-5555-4555-8555-555555555555";
const TEAM_PHONE = "+5511999998888";
const CUSTOMER_PHONE = "+5511977776666";

function criarAdminMock(opts: {
  contactPhone?: string | null;
  contactName?: string | null;
  contactDisplayName?: string | null;
  teamPhones?: string[];
  messageDbType?: string;
  provider?: "meta_cloud" | "waha";
}) {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const insertedMessages: Array<Record<string, unknown>> = [];
  const storageUploads: Array<{ path: string; opts: Record<string, unknown> }> = [];

  const admin = {
    from(table: string) {
      if (table === "contacts") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => ({
          data: opts.contactPhone
            ? {
                phone_number: opts.contactPhone,
                name: opts.contactName ?? null,
                display_name: opts.contactDisplayName ?? null,
                wa_identity: null,
                wa_lid: null,
              }
            : null,
          error: null,
        });
        return b;
      }

      if (table === "user_organizations") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.is = () => b;
        b.not = () => b;
        b.then = (resolve: (v: unknown) => unknown) =>
          Promise.resolve({
            data: (opts.teamPhones ?? []).map((p) => ({ whatsapp_e164: p })),
            error: null,
          }).then(resolve);
        return b;
      }

      if (table === "messages") {
        return {
          select: () => {
            const b: Record<string, unknown> = {};
            b.eq = () => b;
            b.maybeSingle = async () => ({
              data: opts.messageDbType ? { type: opts.messageDbType } : null,
              error: null,
            });
            return b;
          },
          insert: async (payload: Record<string, unknown>) => {
            insertedMessages.push(payload);
            return { error: null };
          },
        };
      }

      if (table === "channel_sessions") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => ({
          data: {
            id: SESSION_ID,
            provider: opts.provider ?? "meta_cloud",
            meta_phone_number_id: "phone-id-1",
            waha_session_name: "sess-1",
            zernio_account_id: null,
          },
          error: null,
        });
        return b;
      }

      if (table === "conversations") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => ({
          data: {
            contact_id: CONTACT_ID,
            channel_session_id: SESSION_ID,
            is_group: false,
            group_chat_id: null,
            provider_conversation_id: null,
          },
          error: null,
        });
        return b;
      }

      const fallback: Record<string, unknown> = {};
      fallback.select = () => fallback;
      fallback.eq = () => fallback;
      fallback.maybeSingle = async () => ({ data: null, error: null });
      return fallback;
    },
    storage: {
      from: () => ({
        upload: async (path: string, _buf: Buffer, uploadOpts: Record<string, unknown>) => {
          storageUploads.push({ path, opts: uploadOpts });
          return { error: null };
        },
        createSignedUrl: async (path: string) => ({
          data: { signedUrl: `https://storage.local/signed/${path}` },
          error: null,
        }),
      }),
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return { error: null };
    },
  } as never;

  return { admin, rpcCalls, insertedMessages, storageUploads };
}

const ENTRADA_BASE: EntradaDeMensagem = {
  organizationId: ORG_ID,
  contactId: CONTACT_ID,
  conversationId: CONV_ID,
  messageId: MSG_ID,
  channelSessionId: SESSION_ID,
  texto: null,
  nomeDoContato: "Operador",
  origem: "waha_webhook",
  messageType: "audio",
};

describe("lib/channels/pos-entrada — anti-dupla-execução de áudio da equipe e MIME de voz do Maestro", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ehContatoDoNumeroInterno.mockResolvedValue(false);
  });

  it("adia abertura de lead e despacho do bot de cliente quando membro ativo da equipe envia áudio sem texto", async () => {
    const { admin, rpcCalls } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
    });

    await aplicarEfeitosPosEntrada(admin, ENTRADA_BASE);

    expect(mocks.garantirLeadDaConversa).not.toHaveBeenCalled();
    expect(rpcCalls.map((c) => c.args.p_event_type)).not.toContain("ai_agent.dispatch_requested");
  });

  it("também adia quando messageType não foi informado pelo ingestor mas messages.type no banco é audio", async () => {
    const { admin, rpcCalls } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
      messageDbType: "audio",
    });

    await aplicarEfeitosPosEntrada(admin, {
      ...ENTRADA_BASE,
      messageType: undefined,
    });

    expect(mocks.garantirLeadDaConversa).not.toHaveBeenCalled();
    expect(rpcCalls.map((c) => c.args.p_event_type)).not.toContain("ai_agent.dispatch_requested");
  });

  it("mantém fluxo normal (abre lead e despacha agente) quando CLIENTE comum envia áudio sem texto", async () => {
    const { admin, rpcCalls } = criarAdminMock({
      contactPhone: CUSTOMER_PHONE,
      teamPhones: [TEAM_PHONE],
    });

    await aplicarEfeitosPosEntrada(admin, ENTRADA_BASE);

    expect(mocks.garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(rpcCalls.map((c) => c.args.p_event_type)).toContain("ai_agent.dispatch_requested");
  });

  it("retoma efeitos de cliente pós-transcrição quando áudio de membro da equipe NÃO era comando do Maestro", async () => {
    const { admin, rpcCalls } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
    });
    mocks.tryHandleTeamWhatsappMaestroCommand.mockResolvedValue({
      handled: false,
      reason: "not_maestro_command",
    });

    const tratado = await tentarComandoMaestroPorAudioTranscrito(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      transcricao: "Oi, quero agendar minha consulta particular",
    });

    expect(tratado).toBe(false);
    expect(mocks.garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(rpcCalls.map((c) => c.args.p_event_type)).toContain("ai_agent.dispatch_requested");
  });

  it("passa uploadVoice para evitar final_voice_path inline:... e bloqueia envio de WAV para canal Meta (opus-only)", async () => {
    const { admin, insertedMessages } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
      provider: "meta_cloud",
    });

    const wavBuffer = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ");
    mocks.tryHandleTeamWhatsappMaestroCommand.mockImplementation(async (cmdInput) => {
      expect(typeof cmdInput.uploadVoice).toBe("function");
      await expect(
        cmdInput.uploadVoice(wavBuffer, "audio/wav", "mission-wav"),
      ).rejects.toThrow(/voz_mime_incompativel_com_canal/);
      return {
        handled: true,
        action: "executed_mission",
        missionId: "mission-wav",
        memberUserId: "user-1",
        memberRole: "admin",
        replyText: "Resumo entregue em texto.",
        voiceAudioBase64: wavBuffer.toString("base64"),
        voiceMimeType: "audio/wav",
        voicePath: "inline:google_gemini_chirp3_hd:Kore",
      };
    });

    const tratado = await tentarComandoMaestroPorAudioTranscrito(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      transcricao: "Maestro qual o resumo do dia?",
    });

    expect(tratado).toBe(true);
    // Texto enviado normalmente com sent_via='ai', mas áudio WAV recusado para Meta e NENHUM 'inline:...' persistido
    expect(mocks.adapterSend).toHaveBeenCalledTimes(1);
    expect(mocks.adapterSend).toHaveBeenCalledWith(expect.objectContaining({ kind: "text" }));
    expect(mocks.uploadDeVoz).not.toHaveBeenCalled();
    expect(insertedMessages).toHaveLength(1);
    expect(insertedMessages[0]?.sent_via).toBe("ai");
    expect(insertedMessages[0]?.type).toBe("text");
  });

  it("sobe OGG/Opus válido via uploadVoice uma única vez e envia bolha de voz com MIME audio/ogg;codecs=opus", async () => {
    const { admin, insertedMessages } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
      provider: "meta_cloud",
    });

    const oggBuffer = Buffer.concat([Buffer.from("OggS"), Buffer.from([0, 2, 0, 0, 1, 2, 3, 4])]);
    mocks.tryHandleTeamWhatsappMaestroCommand.mockImplementation(async (cmdInput) => {
      const uploadedPath = await cmdInput.uploadVoice(
        oggBuffer,
        "audio/ogg; codecs=opus",
        "mission-ogg",
      );
      return {
        handled: true,
        action: "executed_mission",
        missionId: "mission-ogg",
        memberUserId: "user-1",
        memberRole: "admin",
        replyText: "Resumo em texto e voz.",
        voiceAudioBase64: oggBuffer.toString("base64"),
        voiceMimeType: "audio/ogg; codecs=opus",
        voicePath: uploadedPath,
      };
    });

    const tratado = await tentarComandoMaestroPorAudioTranscrito(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      transcricao: "Maestro resumo de vendas",
    });

    expect(tratado).toBe(true);
    expect(mocks.uploadDeVoz).toHaveBeenCalledTimes(1);
    expect(mocks.uploadDeVoz).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "audio/ogg;codecs=opus" }),
    );
    expect(mocks.adapterSend).toHaveBeenCalledTimes(2);
    expect(mocks.adapterSend).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        kind: "audio",
        media: expect.objectContaining({ mime: "audio/ogg;codecs=opus" }),
      }),
    );
    const audioMsg = insertedMessages.find((m) => m.type === "audio");
    expect(audioMsg).toMatchObject({
      sent_via: "ai",
      media_storage_path: "org-1/conv-1/voz-agente-m1-1.ogg",
      media_mime: "audio/ogg;codecs=opus",
    });
  });

  it("retoma efeitos pós-entrada quando transcrição de áudio de membro falha/vem vazia fora do número interno fixo", async () => {
    const { admin, rpcCalls } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
    });

    const retomado = await retomarAudioAdiadoDeMembroSemTranscricao(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      motivo: "transcricao_indisponivel",
    });

    expect(retomado).toBe(true);
    expect(mocks.garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(rpcCalls.map((c) => c.args.p_event_type)).toContain("ai_agent.dispatch_requested");
  });

  it("não retoma efeitos pós-entrada sem transcrição quando o contato é número interno em modo fixo", async () => {
    mocks.ehContatoDoNumeroInterno.mockResolvedValue(true);
    const { admin, rpcCalls } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
    });

    const retomado = await retomarAudioAdiadoDeMembroSemTranscricao(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      motivo: "transcricao_vazia",
    });

    expect(retomado).toBe(false);
    expect(mocks.garantirLeadDaConversa).not.toHaveBeenCalled();
    expect(rpcCalls.map((c) => c.args.p_event_type)).not.toContain("ai_agent.dispatch_requested");
  });

  it("não duplica efeitos pós-entrada sem transcrição para cliente comum (não membro da equipe)", async () => {
    const { admin, rpcCalls } = criarAdminMock({
      contactPhone: CUSTOMER_PHONE,
      teamPhones: [TEAM_PHONE],
    });

    const retomado = await retomarAudioAdiadoDeMembroSemTranscricao(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      motivo: "derivacao_falhou_definitivamente",
    });

    expect(retomado).toBe(false);
    expect(mocks.garantirLeadDaConversa).not.toHaveBeenCalled();
    expect(rpcCalls.map((c) => c.args.p_event_type)).not.toContain("ai_agent.dispatch_requested");
  });

  it("tentarComandoMaestroPorAudioTranscrito com transcrição vazia retoma efeitos pós-entrada de membro fora do modo fixo", async () => {
    const { admin, rpcCalls } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
    });

    const tratado = await tentarComandoMaestroPorAudioTranscrito(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      transcricao: "   ",
    });

    expect(tratado).toBe(false);
    expect(mocks.garantirLeadDaConversa).toHaveBeenCalledTimes(1);
    expect(rpcCalls.map((c) => c.args.p_event_type)).toContain("ai_agent.dispatch_requested");
  });

  it("retomada de áudio sem transcrição prefere o nome escolhido (`name`) ao apelido do perfil e descarta identificador técnico", async () => {
    const { admin } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      contactName: "Marina Souza",
      contactDisplayName: "🌸 Marina",
      teamPhones: [TEAM_PHONE],
    });

    const retomado = await retomarAudioAdiadoDeMembroSemTranscricao(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      motivo: "transcricao_indisponivel",
    });

    expect(retomado).toBe(true);
    expect(mocks.garantirLeadDaConversa).toHaveBeenLastCalledWith(
      admin,
      expect.objectContaining({
        nomeDoContato: "Marina Souza",
      }),
    );

    const { admin: adminTecnico } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      contactName: null,
      contactDisplayName: "Contato 543134@lid",
      teamPhones: [TEAM_PHONE],
    });

    const retomadoTecnico = await retomarAudioAdiadoDeMembroSemTranscricao(adminTecnico, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      motivo: "transcricao_indisponivel",
    });

    expect(retomadoTecnico).toBe(true);
    expect(mocks.garantirLeadDaConversa).toHaveBeenLastCalledWith(
      adminTecnico,
      expect.objectContaining({
        nomeDoContato: null,
      }),
    );
  });

  it("repassa conversationId, contactId e channelSessionId ao Maestro via WhatsApp (texto e áudio transcrito)", async () => {
    const { admin } = criarAdminMock({
      contactPhone: TEAM_PHONE,
      teamPhones: [TEAM_PHONE],
    });
    mocks.tryHandleTeamWhatsappMaestroCommand.mockResolvedValue({
      handled: true,
      action: "executed_mission",
      missionId: "mission-ctx-1",
      memberUserId: "user-1",
      memberRole: "admin",
      replyText: "Resumo enviado.",
    });

    await aplicarEfeitosPosEntrada(admin, {
      ...ENTRADA_BASE,
      messageType: "text",
      texto: "Maestro resumo de hoje",
    });

    expect(mocks.tryHandleTeamWhatsappMaestroCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        channelSessionId: SESSION_ID,
        inputMode: "text",
      }),
      admin,
    );

    const tratadoAudio = await tentarComandoMaestroPorAudioTranscrito(admin, {
      organizationId: ORG_ID,
      conversationId: CONV_ID,
      messageId: MSG_ID,
      transcricao: "Maestro listar pendências",
    });

    expect(tratadoAudio).toBe(true);
    expect(mocks.tryHandleTeamWhatsappMaestroCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        channelSessionId: SESSION_ID,
        inputMode: "audio",
      }),
      admin,
    );
  });
});
