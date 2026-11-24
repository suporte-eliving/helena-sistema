import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  after: vi.fn((cb: () => unknown) => {
    void cb();
  }),
  requireSupportWrite: vi.fn(async () => null),
  requireRole: vi.fn(),
  audit: vi.fn(async () => undefined),
  createAdminClient: vi.fn(),
  executeMaestroMission: vi.fn(),
  resolveOrCreateMaestroSession: vi.fn(),
}));

vi.mock("next/server", async (orig) => {
  const real = (await orig()) as Record<string, unknown>;
  return {
    ...real,
    after: mocks.after,
  };
});

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: mocks.requireSupportWrite,
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: mocks.requireRole,
}));

vi.mock("@/lib/audit", () => ({
  audit: mocks.audit,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: mocks.createAdminClient,
}));

vi.mock("@/lib/maestro", () => ({
  executeMaestroMission: mocks.executeMaestroMission,
  resolveOrCreateMaestroSession: mocks.resolveOrCreateMaestroSession,
}));

import { POST } from "./route";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const SESSION_ID = "33333333-3333-4333-8333-333333333333";
const MISSION_ID = "44444444-4444-4444-8444-444444444444";

describe("POST /api/v1/ai/maestro/missions — registro de after() em run_sync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireRole.mockResolvedValue({
      ok: true,
      user: { id: USER_ID, platformAdmin: null },
      org: { orgId: ORG_ID, role: "manager" },
    });
    mocks.resolveOrCreateMaestroSession.mockResolvedValue({ id: SESSION_ID });
    mocks.executeMaestroMission.mockResolvedValue({
      mission: { id: MISSION_ID, status: "completed", session_id: SESSION_ID, steps: [] },
    });

    const insertedRow = {
      id: MISSION_ID,
      organization_id: ORG_ID,
      session_id: SESSION_ID,
      status: "queued",
      final_voice_path: null,
    };

    mocks.createAdminClient.mockReturnValue({
      from: (table: string) => {
        if (table === "maestro_missions") {
          return {
            insert: () => ({
              select: () => ({
                single: async () => ({ data: insertedRow, error: null }),
              }),
            }),
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: { ...insertedRow, status: "completed" },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  order: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          }),
        };
      },
    });
  });

  it("registra after() para manter a promise de executeMaestroMission viva no modo run_sync=true", async () => {
    const req = new NextRequest("http://localhost/api/v1/ai/maestro/missions", {
      method: "POST",
      body: JSON.stringify({ text: "Liste os leads de hoje", run_sync: true }),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(mocks.after).toHaveBeenCalledTimes(1);
    expect(mocks.executeMaestroMission).toHaveBeenCalledTimes(1);
  });
});
