import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  requireAuth: vi.fn(),
  resolveActiveOrg: vi.fn(),
  createAdminClient: vi.fn(),
  consoleProps: null as Record<string, unknown> | null,
}));

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
}));

vi.mock("@/lib/auth/server", () => ({
  requireAuth: mocks.requireAuth,
  resolveActiveOrg: mocks.resolveActiveOrg,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("./_components/MaestroConsoleClient", () => ({
  MaestroConsoleClient: (props: Record<string, unknown>) => {
    mocks.consoleProps = props;
    return null;
  },
}));

import MaestroPage from "./page";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const DEFAULT_SESSION_ID = "33333333-3333-4333-8333-333333333333";
const REQUESTED_SESSION_ID = "44444444-4444-4444-8444-444444444444";
const MISSION_REQUESTED_ID = "55555555-5555-4555-8555-555555555555";
const MISSION_DEFAULT_ID = "66666666-6666-4666-8666-666666666666";

function criarSessionRow(id: string, title: string) {
  return {
    id,
    organization_id: ORG_ID,
    user_id: USER_ID,
    origin_channel: "web",
    title,
    rolling_summary: "",
    working_context: {},
    status: "active",
    turn_count: 2,
    last_mission_at: "2026-11-24T10:00:00.000Z",
    created_at: "2026-11-24T09:00:00.000Z",
    updated_at: "2026-11-24T10:00:00.000Z",
  };
}

function criarAdminMock(opts: {
  requestedSession?: Record<string, unknown> | null;
  defaultActiveSession?: Record<string, unknown> | null;
  sessionsList?: Array<Record<string, unknown>>;
  missions?: Array<Record<string, unknown>>;
  sessionMissions?: Array<Record<string, unknown>>;
}) {
  const sessionIdQueries: Array<Record<string, unknown>> = [];

  const admin = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const builder: Record<string, unknown> = {};
      builder.select = () => builder;
      builder.eq = (col: string, val: unknown) => {
        filters[col] = val;
        return builder;
      };
      builder.neq = () => builder;
      builder.is = () => builder;
      builder.not = () => builder;
      builder.in = () => builder;
      builder.order = () => builder;
      builder.limit = () => builder;

      builder.maybeSingle = async () => {
        if (table === "maestro_sessions") {
          if (typeof filters.id === "string") {
            sessionIdQueries.push({ ...filters });
            return { data: opts.requestedSession ?? null, error: null };
          }
          return { data: opts.defaultActiveSession ?? null, error: null };
        }
        if (table === "organizations") {
          return { data: { settings: {} }, error: null };
        }
        return { data: null, error: null };
      };

      builder.then = (resolve: (v: unknown) => unknown) => {
        if (table === "maestro_sessions") {
          return Promise.resolve({ data: opts.sessionsList ?? [], error: null }).then(resolve);
        }
        if (table === "maestro_missions") {
          if (typeof filters.session_id === "string") {
            return Promise.resolve({ data: opts.sessionMissions ?? [], error: null }).then(resolve);
          }
          return Promise.resolve({ data: opts.missions ?? [], error: null }).then(resolve);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      };

      return builder;
    },
  };

  return { admin, sessionIdQueries };
}

function extrairPropsDoClient(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  if (typeof el.type === "function") {
    el.type(el.props ?? {});
    if (mocks.consoleProps) return mocks.consoleProps;
  }
  const children = el.props?.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = extrairPropsDoClient(child);
      if (found) return found;
    }
  } else if (children) {
    return extrairPropsDoClient(children);
  }
  return null;
}

describe("app/app/ai/maestro/page — abre sessão específica vinda de ?session=<uuid>", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.consoleProps = null;
    mocks.requireAuth.mockResolvedValue({
      id: USER_ID,
      idioma: "pt-BR",
      is_platform_admin: false,
    });
    mocks.resolveActiveOrg.mockResolvedValue({
      orgId: ORG_ID,
      role: "agent",
    });
  });

  it("carrega e seleciona a sessão solicitada em ?session=<uuid> vinda do MaestroFloatingBubble", async () => {
    const defaultSession = criarSessionRow(DEFAULT_SESSION_ID, "Sessão padrão");
    const requestedSession = criarSessionRow(REQUESTED_SESSION_ID, "Sessão do balão");
    const { admin, sessionIdQueries } = criarAdminMock({
      defaultActiveSession: defaultSession,
      requestedSession,
      sessionsList: [defaultSession],
      missions: [
        { id: MISSION_DEFAULT_ID, session_id: DEFAULT_SESSION_ID, raw_text: "Default" },
        { id: MISSION_REQUESTED_ID, session_id: REQUESTED_SESSION_ID, raw_text: "Do balão" },
      ],
    });
    mocks.createAdminClient.mockReturnValue(admin);

    const tree = await MaestroPage({
      searchParams: Promise.resolve({ session: REQUESTED_SESSION_ID }),
    });
    const props = extrairPropsDoClient(tree);

    expect(sessionIdQueries).toHaveLength(1);
    expect(sessionIdQueries[0]).toMatchObject({
      organization_id: ORG_ID,
      id: REQUESTED_SESSION_ID,
      user_id: USER_ID,
    });
    expect((props?.initialActiveSession as { id?: string } | null)?.id).toBe(REQUESTED_SESSION_ID);
    const sessions = (props?.initialSessions as Array<{ id: string }>) ?? [];
    expect(sessions.some((s) => s.id === REQUESTED_SESSION_ID)).toBe(true);
    expect(props?.initialSelectedMissionId).toBe(MISSION_REQUESTED_ID);
  });

  it("ignora ?session= inválido (não-UUID) sem consultar por id e mantém a sessão ativa padrão", async () => {
    const defaultSession = criarSessionRow(DEFAULT_SESSION_ID, "Sessão padrão");
    const { admin, sessionIdQueries } = criarAdminMock({
      defaultActiveSession: defaultSession,
      sessionsList: [defaultSession],
      missions: [{ id: MISSION_DEFAULT_ID, session_id: DEFAULT_SESSION_ID, raw_text: "Default" }],
    });
    mocks.createAdminClient.mockReturnValue(admin);

    const tree = await MaestroPage({
      searchParams: Promise.resolve({ session: "nao-e-uuid" }),
    });
    const props = extrairPropsDoClient(tree);

    expect(sessionIdQueries).toHaveLength(0);
    expect((props?.initialActiveSession as { id?: string } | null)?.id).toBe(DEFAULT_SESSION_ID);
  });

  it("preserva ordem DESC de sessionMissions quando a sessão solicitada está fora do top-20", async () => {
    const defaultSession = criarSessionRow(DEFAULT_SESSION_ID, "Sessão padrão");
    const requestedSession = criarSessionRow(REQUESTED_SESSION_ID, "Sessão antiga do balão");
    const MISSION_RECENTE_ID = "77777777-7777-4777-8777-777777777777";
    const MISSION_ANTIGA_ID = "88888888-8888-4888-8888-888888888888";

    const { admin } = criarAdminMock({
      defaultActiveSession: defaultSession,
      requestedSession,
      sessionsList: [defaultSession],
      missions: [{ id: MISSION_DEFAULT_ID, session_id: DEFAULT_SESSION_ID, raw_text: "Default" }],
      sessionMissions: [
        { id: MISSION_RECENTE_ID, session_id: REQUESTED_SESSION_ID, raw_text: "Mais recente" },
        { id: MISSION_ANTIGA_ID, session_id: REQUESTED_SESSION_ID, raw_text: "Mais antiga" },
      ],
    });
    mocks.createAdminClient.mockReturnValue(admin);

    const tree = await MaestroPage({
      searchParams: Promise.resolve({ session: REQUESTED_SESSION_ID }),
    });
    const props = extrairPropsDoClient(tree);

    expect(props?.initialSelectedMissionId).toBe(MISSION_RECENTE_ID);
    const initialMissions = (props?.initialMissions as Array<{ id: string }>) ?? [];
    expect(initialMissions.map((m) => m.id)).toEqual([
      MISSION_RECENTE_ID,
      MISSION_ANTIGA_ID,
      MISSION_DEFAULT_ID,
    ]);
  });
});
