import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSupportWrite: vi.fn(async () => null),
  requireRole: vi.fn(),
  audit: vi.fn(async () => undefined),
  provisionMaestroSquad: vi.fn(),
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

vi.mock("@/lib/maestro", () => ({
  DEFAULT_MAESTRO_MODEL: "gpt-6.1-sol",
  DEFAULT_MAESTRO_PROVIDER: "openai",
  MAESTRO_SPECIALISTS: [],
  provisionMaestroSquad: mocks.provisionMaestroSquad,
}));

import { POST } from "./route";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";

describe("POST /api/v1/ai/maestro/squad — propagação de isPlatformAdmin via escreveComoPlatformAdmin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.provisionMaestroSquad.mockResolvedValue({
      organizationId: ORG_ID,
      provider: "openai",
      model: "gpt-6.1-sol",
      credentialId: null,
      credentialLabel: null,
      pipelineCount: 0,
      knowledgeSourceCount: 0,
      agents: [],
      purposeBindingsUpdated: [],
    });
  });

  it("passa isPlatformAdmin=false para admin da org que é platform_admin support_readonly", async () => {
    mocks.requireRole.mockResolvedValue({
      ok: true,
      user: {
        id: USER_ID,
        is_platform_admin: true,
        platform_admin_scope: "support_readonly",
      },
      org: { orgId: ORG_ID, role: "admin" },
    });

    const req = new NextRequest("http://localhost/api/v1/ai/maestro/squad", {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mocks.provisionMaestroSquad).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID,
        userId: USER_ID,
        isPlatformAdmin: false,
      }),
    );
  });

  it("passa isPlatformAdmin=true para platform_admin com scope=full", async () => {
    mocks.requireRole.mockResolvedValue({
      ok: true,
      user: {
        id: USER_ID,
        is_platform_admin: true,
        platform_admin_scope: "full",
      },
      org: { orgId: ORG_ID, role: "admin" },
    });

    const req = new NextRequest("http://localhost/api/v1/ai/maestro/squad", {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "content-type": "application/json" },
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(mocks.provisionMaestroSquad).toHaveBeenCalledWith(
      expect.objectContaining({
        isPlatformAdmin: true,
      }),
    );
  });
});
