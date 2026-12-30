import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: { MARKETING_PUBLICATION_FLOW: "videos" },
  audit: vi.fn(async () => undefined),
  confirmMaestroStep: vi.fn(),
  executeMaestroMission: vi.fn(),
  loadMaestroMissionWithSteps: vi.fn(),
  undoMaestroStep: vi.fn(),
  hasRecentWhatsappMaestroSession: vi.fn(),
  resolveOrCreateMaestroSession: vi.fn(),
  verificarPlatformAdmin: vi.fn(async () => false),
  createAdminClient: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ env: mocks.env }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => mocks.createAdminClient(),
}));
vi.mock("@/lib/maestro/executor", () => ({
  confirmMaestroStep: mocks.confirmMaestroStep,
  executeMaestroMission: mocks.executeMaestroMission,
  loadMaestroMissionWithSteps: mocks.loadMaestroMissionWithSteps,
  undoMaestroStep: mocks.undoMaestroStep,
}));
vi.mock("@/lib/maestro/memory", () => ({
  hasRecentWhatsappMaestroSession: mocks.hasRecentWhatsappMaestroSession,
  resolveOrCreateMaestroSession: mocks.resolveOrCreateMaestroSession,
}));
vi.mock("@/lib/maestro/provision-squad", () => ({
  verificarPlatformAdmin: mocks.verificarPlatformAdmin,
}));

import {
  parseFastPathVideoQueueCommand,
  tryHandleTeamWhatsappMaestroCommand,
} from "./whatsapp-command";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_USER_ID = "33333333-3333-4333-8333-333333333333";
const MISSION_ID = "44444444-4444-4444-8444-444444444444";
const SESSION_ID = "55555555-5555-4555-8555-555555555555";
const STEP_1_ID = "66666666-6666-4666-8666-666666666661";
const STEP_2_ID = "66666666-6666-4666-8666-666666666662";
const VIDEO_1_ID = "77777777-7777-4777-8777-777777777771";
const VIDEO_2_ID = "77777777-7777-4777-8777-777777777772";
const PHONE = "+5511999998888";

interface FakeDbOptions {
  memberRole?: string;
  pendingMission?: { id: string } | null;
  recentMissions?: Array<{ id: string }>;
  reversibleStep?: { id: string; mission_id: string } | null;
  driveSource?: Record<string, unknown> | null;
  scheduledOrPublishedVideos?: Array<Record<string, unknown>>;
  pendingVideos?: Array<Record<string, unknown>>;
  videoUpdateMatchIds?: Set<string>;
}

function createFakeAdmin(opts: FakeDbOptions = {}) {
  const stepUpdates: Array<{ payload: Record<string, unknown>; filters: Array<[string, unknown]> }> = [];
  const missionInserts: Array<Record<string, unknown>> = [];
  const missionFilters: Array<Array<[string, unknown]>> = [];
  const sessionUpdates: Array<{ payload: Record<string, unknown>; filters: Array<[string, unknown]> }> = [];
  const videoUpdates: Array<{ payload: Record<string, unknown>; filters: Array<[string, unknown]> }> = [];
  const videoSelectQueries: Array<{
    columns: string;
    eqFilters: Array<[string, unknown]>;
    inFilters: Array<[string, unknown[]]>;
    orFilters: string[];
  }> = [];

  const admin = {
    from(table: string) {
      if (table === "user_organizations") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.is = () => b;
        b.not = () => b;
        b.then = (resolve: (v: unknown) => unknown) =>
          Promise.resolve({
            data: [
              {
                user_id: USER_ID,
                role: opts.memberRole ?? "agent",
                whatsapp_e164: PHONE,
              },
            ],
            error: null,
          }).then(resolve);
        return b;
      }

      if (table === "maestro_missions") {
        const filters: Array<[string, unknown]> = [];
        return {
          select: () => {
            missionFilters.push(filters);
            const b: Record<string, unknown> = {};
            b.eq = (col: string, val: unknown) => {
              filters.push([col, val]);
              return b;
            };
            b.gte = () => b;
            b.order = () => b;
            b.limit = () => b;
            b.maybeSingle = async () => ({
              data: opts.pendingMission ?? null,
              error: null,
            });
            b.then = (resolve: (v: unknown) => unknown) =>
              Promise.resolve({
                data: opts.recentMissions ?? [],
                error: null,
              }).then(resolve);
            return b;
          },
          insert: (payload: Record<string, unknown>) => {
            missionInserts.push(payload);
            return {
              select: () => ({
                single: async () => ({
                  data: { id: MISSION_ID },
                  error: null,
                }),
              }),
            };
          },
        };
      }

      if (table === "maestro_mission_steps") {
        return {
          select: () => {
            const b: Record<string, unknown> = {};
            b.eq = () => b;
            b.in = () => b;
            b.order = () => b;
            b.limit = () => b;
            b.maybeSingle = async () => ({
              data: opts.reversibleStep ?? null,
              error: null,
            });
            return b;
          },
          update: (payload: Record<string, unknown>) => {
            const filters: Array<[string, unknown]> = [];
            const entry = { payload, filters };
            stepUpdates.push(entry);
            const b: Record<string, unknown> = {};
            b.eq = (col: string, val: unknown) => {
              filters.push([col, val]);
              return b;
            };
            b.then = (resolve: (v: unknown) => unknown) =>
              Promise.resolve({ data: null, error: null }).then(resolve);
            return b;
          },
        };
      }

      if (table === "maestro_sessions") {
        return {
          update: (payload: Record<string, unknown>) => {
            const filters: Array<[string, unknown]> = [];
            sessionUpdates.push({ payload, filters });
            const b: Record<string, unknown> = {};
            b.eq = (col: string, val: unknown) => {
              filters.push([col, val]);
              return b;
            };
            b.then = (resolve: (v: unknown) => unknown) =>
              Promise.resolve({ data: null, error: null }).then(resolve);
            return b;
          },
        };
      }

      if (table === "social_drive_sources") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => ({
          data: opts.driveSource ?? null,
          error: null,
        });
        return b;
      }

      if (table === "social_video_queue") {
        return {
          select: (columns: string) => {
            const meta = {
              columns,
              eqFilters: [] as Array<[string, unknown]>,
              inFilters: [] as Array<[string, unknown[]]>,
              orFilters: [] as string[],
            };
            videoSelectQueries.push(meta);
            const b: Record<string, unknown> = {};
            b.eq = (col: string, val: unknown) => {
              meta.eqFilters.push([col, val]);
              return b;
            };
            b.in = (col: string, vals: unknown[]) => {
              meta.inFilters.push([col, vals]);
              return b;
            };
            b.or = (expr: string) => {
              meta.orFilters.push(expr);
              return b;
            };
            b.not = () => b;
            b.gte = () => b;
            b.ilike = () => b;
            b.order = () => b;
            b.limit = () => b;
            b.then = (resolve: (v: unknown) => unknown) => {
              const isPendingQuery = meta.eqFilters.some(
                ([c, v]) => c === "status" && v === "pending_approval",
              );
              return Promise.resolve({
                data: isPendingQuery
                  ? (opts.pendingVideos ?? [])
                  : (opts.scheduledOrPublishedVideos ?? []),
                error: null,
              }).then(resolve);
            };
            return b;
          },
          update: (payload: Record<string, unknown>) => {
            const filters: Array<[string, unknown]> = [];
            videoUpdates.push({ payload, filters });
            const b: Record<string, unknown> = {};
            b.eq = (col: string, val: unknown) => {
              filters.push([col, val]);
              return b;
            };
            b.select = () => b;
            b.maybeSingle = async () => {
              const idFilter = filters.find(([c]) => c === "id")?.[1] as string | undefined;
              const matched =
                !opts.videoUpdateMatchIds || (idFilter ? opts.videoUpdateMatchIds.has(idFilter) : false);
              return {
                data: matched && idFilter ? { id: idFilter } : null,
                error: null,
              };
            };
            return b;
          },
        };
      }

      throw new Error(`Unexpected table in test: ${table}`);
    },
  };

  mocks.createAdminClient.mockReturnValue(admin);
  return {
    admin,
    stepUpdates,
    missionInserts,
    missionFilters,
    sessionUpdates,
    videoUpdates,
    videoSelectQueries,
  };
}

function fakeSession() {
  return {
    id: SESSION_ID,
    organization_id: ORG_ID,
    user_id: USER_ID,
    origin_channel: "whatsapp" as const,
    title: "Sessão ativa",
    rolling_summary: "",
    working_context: {},
    status: "active" as const,
    turn_count: 1,
    last_mission_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

describe("lib/maestro/whatsapp-command — regressões de segurança, concorrência e fast-path", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.env.MARKETING_PUBLICATION_FLOW = "videos";
    mocks.hasRecentWhatsappMaestroSession.mockResolvedValue(null);
    mocks.resolveOrCreateMaestroSession.mockResolvedValue(fakeSession());
    mocks.verificarPlatformAdmin.mockResolvedValue(false);
    mocks.executeMaestroMission.mockResolvedValue({
      mission: {
        id: MISSION_ID,
        final_summary: "Missão executada.",
        final_voice_path: null,
        error_message: null,
      },
      voiceAudioBase64: null,
      voiceMimeType: null,
    });
    mocks.confirmMaestroStep.mockResolvedValue({
      mission: {
        id: MISSION_ID,
        final_summary: "Confirmado com sucesso.",
        final_voice_path: null,
      },
      voiceAudioBase64: null,
      voiceMimeType: null,
    });
    mocks.undoMaestroStep.mockResolvedValue({
      message: "Passo desfeito.",
      revertedOperations: 1,
    });
  });

  it("bloqueia bypass de RBAC: viewer enviando SIM com múltiplos passos pendentes NÃO muta maestro_mission_steps", async () => {
    const fake = createFakeAdmin({
      memberRole: "viewer",
      pendingMission: { id: MISSION_ID },
    });
    mocks.loadMaestroMissionWithSteps.mockResolvedValue({
      id: MISSION_ID,
      steps: [
        { id: STEP_1_ID, status: "awaiting_confirmation", specialist_key: "esp_comercial", confirmation_code: "SIM" },
        { id: STEP_2_ID, status: "awaiting_confirmation", specialist_key: "esp_receita_erp", confirmation_code: "SIM" },
      ],
    });

    const res = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "SIM",
    });

    expect(res.handled).toBe(true);
    if (res.handled) {
      expect(res.action).toBe("nothing_pending");
      expect(res.replyText).toMatch(/permissão/i);
    }
    expect(fake.stepUpdates).toHaveLength(0);
    expect(mocks.confirmMaestroStep).not.toHaveBeenCalled();
  });

  it("bloqueia viewer de desfazer passo via DESFAZER sem chamar undoMaestroStep", async () => {
    createFakeAdmin({
      memberRole: "viewer",
      recentMissions: [{ id: MISSION_ID }],
      reversibleStep: { id: STEP_1_ID, mission_id: MISSION_ID },
    });

    const res = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "DESFAZER",
    });

    expect(res.handled).toBe(true);
    if (res.handled) {
      expect(res.action).toBe("nothing_pending");
      expect(res.replyText).toMatch(/permissão/i);
    }
    expect(mocks.undoMaestroStep).not.toHaveBeenCalled();
  });

  it("bloqueia viewer de executar missões pelo WhatsApp Maestro sem criar missão nem acionar executor", async () => {
    const fake = createFakeAdmin({ memberRole: "viewer" });

    const res = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "Maestro liste os lançamentos financeiros da empresa",
    });

    expect(res.handled).toBe(true);
    if (res.handled) {
      expect(res.action).toBe("nothing_pending");
      expect(res.replyText).toMatch(/permissão/i);
    }
    expect(fake.missionInserts).toHaveLength(0);
    expect(mocks.executeMaestroMission).not.toHaveBeenCalled();
  });

  it("delega confirmação em lote de múltiplos passos diretamente para confirmMaestroStep sem pré-mutar extraIds", async () => {
    const fake = createFakeAdmin({
      memberRole: "agent",
      pendingMission: { id: MISSION_ID },
    });
    mocks.loadMaestroMissionWithSteps.mockResolvedValue({
      id: MISSION_ID,
      steps: [
        { id: STEP_1_ID, status: "awaiting_confirmation", specialist_key: "esp_comercial", confirmation_code: "SIM" },
        { id: STEP_2_ID, status: "awaiting_confirmation", specialist_key: "esp_receita_erp", confirmation_code: "SIM" },
      ],
    });

    const res = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "SIM",
    });

    expect(res.handled).toBe(true);
    expect(fake.stepUpdates).toHaveLength(0);
    expect(mocks.confirmMaestroStep).toHaveBeenCalledWith(
      expect.objectContaining({
        missionId: MISSION_ID,
        stepId: STEP_2_ID,
        additionalStepIds: [STEP_1_ID],
      }),
    );
  });

  it("grava locked_by e locked_at no INSERT de maestro_missions para evitar execução concorrente pelo worker", async () => {
    const fake = createFakeAdmin({ memberRole: "agent" });

    const res = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "Maestro liste os negócios abertos hoje",
    });

    expect(res.handled).toBe(true);
    expect(fake.missionInserts).toHaveLength(1);
    expect(fake.missionInserts[0]?.locked_by).toBe(`whatsapp:${USER_ID}`);
    expect(typeof fake.missionInserts[0]?.locked_at).toBe("string");
    expect(Number.isNaN(Date.parse(String(fake.missionInserts[0]?.locked_at)))).toBe(false);
  });

  it("não vaza SIM para o bot de cliente quando há sessão ativa do Maestro nos últimos 20 min e nenhuma confirmação pendente", async () => {
    const fake = createFakeAdmin({
      memberRole: "agent",
      pendingMission: null,
    });
    mocks.hasRecentWhatsappMaestroSession.mockResolvedValue(fakeSession());

    const res = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "SIM",
    });

    expect(res.handled).toBe(true);
    if (res.handled) {
      expect(res.action).toBe("executed_mission");
    }
    expect(fake.missionInserts).toHaveLength(1);
    expect(fake.missionInserts[0]?.raw_text).toBe("SIM");
    expect(fake.missionInserts[0]?.session_id).toBe(SESSION_ID);
  });

  it("permite manager confirmar e desfazer missões da equipe sem filtrar por requested_by_user_id", async () => {
    const fakeConfirm = createFakeAdmin({
      memberRole: "manager",
      pendingMission: { id: MISSION_ID },
    });
    mocks.loadMaestroMissionWithSteps.mockResolvedValue({
      id: MISSION_ID,
      requested_by_user_id: OTHER_USER_ID,
      steps: [
        { id: STEP_1_ID, status: "awaiting_confirmation", specialist_key: "esp_comercial", confirmation_code: "SIM" },
      ],
    });

    const resConfirm = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "SIM",
    });
    expect(resConfirm.handled).toBe(true);
    expect(mocks.confirmMaestroStep).toHaveBeenCalledTimes(1);
    expect(
      fakeConfirm.missionFilters[0]?.some(([col]) => col === "requested_by_user_id"),
    ).toBe(false);

    const fakeUndo = createFakeAdmin({
      memberRole: "manager",
      recentMissions: [{ id: MISSION_ID }],
      reversibleStep: { id: STEP_1_ID, mission_id: MISSION_ID },
    });
    const resUndo = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "DESFAZER",
    });
    expect(resUndo.handled).toBe(true);
    expect(mocks.undoMaestroStep).toHaveBeenCalledTimes(1);
    expect(
      fakeUndo.missionFilters[0]?.some(([col]) => col === "requested_by_user_id"),
    ).toBe(false);
  });

  it("suporta confirmation_code customizado em passo pendente além de SIM/CONFIRMAR", async () => {
    createFakeAdmin({
      memberRole: "agent",
      pendingMission: { id: MISSION_ID },
    });
    mocks.loadMaestroMissionWithSteps.mockResolvedValue({
      id: MISSION_ID,
      steps: [
        {
          id: STEP_1_ID,
          status: "awaiting_confirmation",
          specialist_key: "esp_receita_erp",
          confirmation_code: "CONFIRMAR-PIX-42",
        },
      ],
    });

    const res = await tryHandleTeamWhatsappMaestroCommand({
      organizationId: ORG_ID,
      senderPhone: PHONE,
      text: "confirmar-pix-42!",
    });

    expect(res.handled).toBe(true);
    if (res.handled) {
      expect(res.action).toBe("confirmed_step");
    }
    expect(mocks.confirmMaestroStep).toHaveBeenCalledWith(
      expect.objectContaining({
        missionId: MISSION_ID,
        stepId: STEP_1_ID,
        confirmationCode: "CONFIRMAR-PIX-42",
      }),
    );
  });

  describe("Video Fast-Path — regex de contagem, cota diária, lock otimista, formatos dinâmicos e sessão", () => {
    it("não confunde horários (18h, 18:00) com quantidade e aceita contagem de 3 dígitos com clamp em 50", () => {
      expect(parseFastPathVideoQueueCommand("aprovar vídeos para 18h")).toEqual({
        kind: "approve_batch",
        count: null,
        characterHint: null,
      });
      expect(parseFastPathVideoQueueCommand("aprovar vídeos para 18:00")).toEqual({
        kind: "approve_batch",
        count: null,
        characterHint: null,
      });
      expect(parseFastPathVideoQueueCommand("aprovar 3 vídeos da Ana para 18h30")).toEqual({
        kind: "approve_batch",
        count: 3,
        characterHint: "Ana",
      });
      expect(parseFastPathVideoQueueCommand("aprovar 100 vídeos")).toEqual({
        kind: "approve_batch",
        count: 50,
        characterHint: null,
      });
      expect(parseFastPathVideoQueueCommand("liberar 120 itens na grade")).toEqual({
        kind: "approve_batch",
        count: 50,
        characterHint: null,
      });
    });

    it.each([["off", "pausada"], ["editorial", "fila editorial"]])(
      "impede aprovação pelo atalho em %s e continua oferecendo a leitura da grade",
      async (fluxo, aviso) => {
        mocks.env.MARKETING_PUBLICATION_FLOW = fluxo;
        const video = {
          id: VIDEO_1_ID, title: "Vídeo", status: "pending_approval", character_name: "Ana",
          drive_md5: "f".repeat(32), updated_at: "2026-10-01T12:00:00.000Z",
          target_accounts: [{ platform: "tiktok", accountId: "tt-1", contentType: "video" }],
        };
        const db = createFakeAdmin({
          memberRole: "agent", pendingVideos: [video], scheduledOrPublishedVideos: [video],
        });
        const executar = (text: string) => tryHandleTeamWhatsappMaestroCommand({
          organizationId: ORG_ID, senderPhone: PHONE, text,
        });
        const recusada = await executar("Maestro aprovar 1 vídeo");
        expect(recusada).toMatchObject({ handled: true, replyText: expect.stringContaining(aviso) });
        expect(db.videoSelectQueries).toHaveLength(0);
        const leitura = await executar("Maestro fila de vídeos");
        expect(leitura.handled).toBe(true);
        if (!leitura.handled) return;
        expect(leitura.replyText).toContain("Aguardando aprovação: *1*");
        expect(leitura.replyText).toContain(aviso);
        expect(leitura.replyText).not.toContain("Maestro aprovar");
        expect(db.videoUpdates).toEqual([]);
        expect(db.missionInserts).toEqual([]);
        expect(mocks.executeMaestroMission).not.toHaveBeenCalled();
      },
    );

    it("encaminha o lote sem versão para revisão individual, sem reservar a grade", async () => {
      const db = createFakeAdmin({
        memberRole: "agent", pendingVideos: [{
          id: VIDEO_1_ID, status: "pending_approval", title: "Sem versão",
          drive_md5: null, updated_at: "2026-10-01T12:00:00.000Z", character_name: "Ana",
          target_accounts: [{ platform: "tiktok", accountId: "tt-1", contentType: "video" }],
        }],
      });
      const resultado = await tryHandleTeamWhatsappMaestroCommand({
        organizationId: ORG_ID, senderPhone: PHONE, text: "Maestro aprovar 1 vídeo",
      });
      expect(resultado).toMatchObject({ handled: true, replyText: expect.stringContaining("individualmente") });
      expect(db.videoUpdates).toEqual([]);
      expect(mocks.executeMaestroMission).not.toHaveBeenCalled();
    });

    it.each([0, 1])("para no primeiro recibo ausente e confirma apenas %i vídeo(s)", async (quantidade) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date("2026-11-22T16:00:00.000Z"));
        const fake = createFakeAdmin({
          memberRole: "agent",
          driveSource: {
            daily_limit: 3, timezone: "America/Sao_Paulo", interleave_characters: false,
            publish_slots: ["09:00", "11:30", "14:00"],
            default_targets: [{ platform: "tiktok", accountId: "tt-1", contentType: "video" }],
          },
          pendingVideos: [VIDEO_1_ID, VIDEO_2_ID, "cccccccc-cccc-4ccc-8ccc-cccccccccccc"].map((id) => ({
            id, title: "Vídeo", drive_md5: "f".repeat(32), updated_at: "2026-10-01T12:00:00.000Z", character_name: "Ana", target_accounts: [],
          })),
          videoUpdateMatchIds: new Set(quantidade ? [VIDEO_1_ID] : []),
        });
        const res = await tryHandleTeamWhatsappMaestroCommand({
          organizationId: ORG_ID, senderPhone: PHONE, text: "Maestro aprovar 3 vídeos",
        });
        expect(res.handled).toBe(true);
        if (!res.handled) return;
        expect(res.replyText).toContain("Confira a fila");
        expect(res.replyText).not.toContain("nenhuma conta social");
        if (quantidade) expect(res.replyText).toContain("1 vídeo(s) aprovado(s)");
        else expect(res.replyText).not.toContain("aprovado(s)");
        expect(fake.videoUpdates).toHaveLength(quantidade + 1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("respeita daily_limit com vídeos já published hoje, usa lock pending_approval, não pula slot, lista formatos reais e mantém sessão do Maestro", async () => {
      vi.useFakeTimers();
      try {
        // 13:00 em America/Sao_Paulo (16:00 UTC)
        vi.setSystemTime(new Date("2026-11-22T16:00:00.000Z"));

        const fake = createFakeAdmin({
          memberRole: "agent",
          driveSource: {
            daily_limit: 2,
            timezone: "America/Sao_Paulo",
            publish_slots: ["09:00", "11:30", "14:00", "18:00"],
            interleave_characters: false,
            default_targets: [],
            character_targets: {
              Ana: [{ platform: "tiktok", accountId: "tt-1", contentType: "video" }],
            },
          },
          // 2 vídeos já publicados hoje às 09:00 e 11:30 (horário SP -> 12:00Z e 14:30Z)
          scheduledOrPublishedVideos: [
            {
              status: "published",
              scheduled_for: "2026-11-22T12:00:00.000Z",
              published_at: "2026-11-22T12:01:00.000Z",
            },
            {
              status: "published",
              scheduled_for: null,
              published_at: "2026-11-22T14:30:00.000Z",
            },
          ],
          // 1º vídeo não tem conta destino (contas.length === 0) e 2º tem TikTok -> 2º deve pegar slots[0] (amanhã 09:00 SP)
          pendingVideos: [
            { id: VIDEO_1_ID, drive_md5: "d".repeat(32), title: "Sem conta", character_name: "SemConta", target_accounts: [] },
            { id: VIDEO_2_ID, title: "Com TikTok", drive_md5: "f".repeat(32), updated_at: "2026-10-01T12:00:00.000Z", character_name: "Ana", target_accounts: [] },
          ],
          videoUpdateMatchIds: new Set([VIDEO_2_ID]),
        });

        const res = await tryHandleTeamWhatsappMaestroCommand({
          organizationId: ORG_ID,
          senderPhone: PHONE,
          text: "Maestro aprovar 2 vídeos",
        });

        expect(res.handled).toBe(true);
        if (!res.handled) return;

        // Consulta de cota incluiu `published` e janela a partir do início de hoje (03:00Z em SP)
        const quotaQuery = fake.videoSelectQueries.find((q) =>
          q.inFilters.some(([col]) => col === "status"),
        );
        expect(quotaQuery?.inFilters[0]?.[1]).toContain("published");
        expect(quotaQuery?.orFilters[0]).toContain("2026-11-22T03:00:00.000Z");

        // Apenas VIDEO_2 foi atualizado com guarda `.eq("status", "pending_approval")`
        expect(fake.videoUpdates).toHaveLength(1);
        expect(fake.videoUpdates[0]?.filters).toContainEqual(["status", "pending_approval"]);
        expect(fake.videoUpdates[0]?.filters).toContainEqual(["id", VIDEO_2_ID]);
        expect(fake.videoUpdates[0]?.filters).toContainEqual(["organization_id", ORG_ID]);
        expect(fake.videoUpdates[0]?.filters).toContainEqual(["updated_at", "2026-10-01T12:00:00.000Z"]);

        // Como 2 vídeos já foram publicados hoje (daily_limit = 2), o 1º slot livre é AMANHÃ 23/11 às 09:00 SP (12:00Z), sem pular slot por causa do VIDEO_1 sem conta
        expect(fake.videoUpdates[0]?.payload.scheduled_for).toBe("2026-11-23T12:00:00.000Z");

        // Formatos ativos refletem dinamicamente apenas TikTok (não hardcoded Reels + Story + TikTok)
        expect(res.replyText).toContain("Formatos ativos: TikTok");
        expect(res.replyText).not.toContain("Reels Fixo + Story 24h");

        // Sessão do Maestro resolvida e tocada para manter continuidade em follow-ups
        expect(mocks.resolveOrCreateMaestroSession).toHaveBeenCalledTimes(1);
        expect(fake.sessionUpdates).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
