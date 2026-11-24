import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSupportWrite: vi.fn(async () => null),
  requireRole: vi.fn(),
  audit: vi.fn(async () => undefined),
  createAdminClient: vi.fn(),
  confirmMaestroStep: vi.fn(),
}));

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
  confirmMaestroStep: mocks.confirmMaestroStep,
}));

import { POST } from "./route";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const MISSION_ID = "44444444-4444-4444-8444-444444444444";
const STEP_1_ID = "55555555-5555-4555-8555-555555555551";
const STEP_2_ID = "55555555-5555-4555-8555-555555555552";

describe("POST /api/v1/ai/maestro/missions/[id]/confirm — confirmação em lote atômica", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireRole.mockResolvedValue({
      ok: true,
      user: { id: USER_ID, platformAdmin: null },
      org: { orgId: ORG_ID, role: "manager" },
    });
    mocks.confirmMaestroStep.mockResolvedValue({
      mission: { id: MISSION_ID, status: "completed", steps: [] },
    });
  });

  it("não executa UPDATE prévio fora do CAS em extraIds e repassa additionalStepIds para confirmMaestroStep", async () => {
    const stepUpdates: unknown[] = [];
    mocks.createAdminClient.mockReturnValue({
      from: (table: string) => {
        if (table === "maestro_missions") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: {
                      id: MISSION_ID,
                      requested_by_user_id: USER_ID,
                      session_id: null,
                      final_voice_path: null,
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "maestro_mission_steps") {
          return {
            select: () => {
              const b: Record<string, unknown> = {};
              b.eq = () => b;
              b.order = () => b;
              b.then = (resolve: (v: unknown) => unknown) =>
                Promise.resolve({
                  data: [
                    { id: STEP_1_ID, specialist_key: "esp_comercial", confirmation_code: "SIM" },
                    { id: STEP_2_ID, specialist_key: "esp_receita_erp", confirmation_code: "SIM" },
                  ],
                  error: null,
                }).then(resolve);
              return b;
            },
            update: (payload: unknown) => {
              stepUpdates.push(payload);
              const b: Record<string, unknown> = {};
              b.eq = () => b;
              b.in = () => b;
              b.then = (resolve: (v: unknown) => unknown) =>
                Promise.resolve({ data: null, error: null }).then(resolve);
              return b;
            },
          };
        }
        throw new Error(`Unexpected table: ${table}`);
      },
    });

    const req = new NextRequest(
      `http://localhost/api/v1/ai/maestro/missions/${MISSION_ID}/confirm`,
      {
        method: "POST",
        body: JSON.stringify({ confirmation_code: "SIM" }),
        headers: { "content-type": "application/json" },
      },
    );

    const res = await POST(req, { params: Promise.resolve({ id: MISSION_ID }) });
    expect(res.status).toBe(200);
    expect(stepUpdates).toHaveLength(0);
    expect(mocks.confirmMaestroStep).toHaveBeenCalledWith(
      expect.objectContaining({
        missionId: MISSION_ID,
        stepId: STEP_2_ID,
        additionalStepIds: [STEP_1_ID],
      }),
    );
  });
});
