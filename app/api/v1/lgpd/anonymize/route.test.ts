// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";
const CONTACT_ID = "44444444-4444-4444-8444-444444444444";

interface AdminRow {
  id: string;
  organization_id: string;
  contact_id?: string | null;
  title?: string | null;
  payload?: unknown;
  headline?: string;
  body?: string | null;
  tool_calls?: unknown;
  next_action?: string | null;
  qualification?: unknown;
  social_identity?: unknown;
  media_derived_text?: string | null;
  status?: string | null;
}

const h = vi.hoisted(() => ({
  requireSupportWrite: vi.fn<() => Promise<Response | null>>(),
  requireRole: vi.fn(),
  audit: vi.fn(async () => undefined),
  sessionClient: null as unknown,
  adminClient: null as unknown,
  adminWrites: [] as Array<{ table: string; patch: Record<string, unknown>; ids: string[] }>,
  sessionDeniedWrites: [] as Array<{ table: string }>,
}));

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: () => h.requireSupportWrite(),
}));

vi.mock("@/lib/auth/require-role", () => ({
  requireRole: (...args: unknown[]) => h.requireRole(...args),
}));

vi.mock("@/lib/audit", () => ({
  audit: h.audit,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => h.sessionClient,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => h.adminClient,
}));

function buildClients(opts?: {
  alreadyAnonymized?: boolean;
  rpcError?: { code: string; message: string } | null;
  onlyAiRunPending?: boolean;
  falhaComplementar?: boolean;
}) {
  const contactRow = {
    id: CONTACT_ID,
    organization_id: ORG_A,
    is_anonymized: opts?.alreadyAnonymized ?? false,
    anonymized_at: opts?.alreadyAnonymized ? "2026-11-20T10:00:00.000Z" : null,
  };

  const rowsByTable: Record<string, AdminRow[]> = {
    crm_leads: [
      {
        id: "lead-a",
        organization_id: ORG_A,
        contact_id: CONTACT_ID,
        title: opts?.onlyAiRunPending ? "Negócio (anonimizado)" : "Negócio Maria Silva CPF 123",
      },
    ],
    crm_lead_activities: [
      {
        id: "atv-a",
        organization_id: ORG_A,
        contact_id: CONTACT_ID,
        payload: opts?.onlyAiRunPending ? { redacted: true } : { note: "Maria pediu desconto" },
      },
    ],
    followup_enrollments: [],
    lead_notes: [],
    ai_agent_runs: [
      {
        id: "run-org-a",
        organization_id: ORG_A,
        contact_id: CONTACT_ID,
        tool_calls: [
          {
            step: 0,
            text: "Vou localizar os dados de Maria Silva",
            tool_calls: [
              {
                tool_name: "crm_search_contacts",
                args: { query: "Maria Silva 123.456.789-00" },
                result: { phone: "+5511999999999" },
              },
            ],
          },
        ],
      },
      {
        id: "run-org-b",
        organization_id: ORG_B,
        contact_id: CONTACT_ID,
        tool_calls: [
          {
            step: 0,
            text: "Registro de outra organização",
            tool_calls: [{ tool_name: "crm_get_contact", args: { secret: "nao-tocar" } }],
          },
        ],
      },
    ],
    lead_state: [],
    contacts: [{ id: CONTACT_ID, organization_id: ORG_A, social_identity: null }],
    messages: [],
  };

  const makeTableQuery = (table: string, isSessionAuthenticated: boolean) => {
    const matchRows = (
      eqFilters: Array<[string, unknown]>,
      inFilter: [string, string[]] | null,
      notNullCols: string[],
    ): AdminRow[] => {
      const list = rowsByTable[table] ?? [];
      return list.filter((row) => {
        for (const [col, val] of eqFilters) {
          if ((row as unknown as Record<string, unknown>)[col] !== val) return false;
        }
        if (inFilter) {
          const [col, vals] = inFilter;
          const v = (row as unknown as Record<string, string | undefined>)[col];
          if (!v || !vals.includes(v)) return false;
        }
        for (const col of notNullCols) {
          const v = (row as unknown as Record<string, unknown>)[col];
          if (v === null || v === undefined) return false;
        }
        return true;
      });
    };

    return {
      select: () => {
        const eqFilters: Array<[string, unknown]> = [];
        let inFilter: [string, string[]] | null = null;
        const notNullCols: string[] = [];
        const q: Record<string, unknown> = {
          eq: (col: string, val: unknown) => {
            eqFilters.push([col, val]);
            return q;
          },
          in: (col: string, vals: string[]) => {
            inFilter = [col, vals];
            return q;
          },
          not: (col: string) => {
            notNullCols.push(col);
            return q;
          },
          limit: () => q,
          maybeSingle: async () => {
            if (table === "contacts" && isSessionAuthenticated) {
              return { data: contactRow, error: null };
            }
            const found = matchRows(eqFilters, inFilter, notNullCols);
            return { data: found[0] ?? null, error: null };
          },
          then: (resolve: (v: unknown) => unknown) => {
            if (opts?.falhaComplementar && table === "crm_leads" && !isSessionAuthenticated) {
              return Promise.resolve({ data: null, error: { message: "falha sintética" } }).then(resolve);
            }
            const found = matchRows(eqFilters, inFilter, notNullCols);
            return Promise.resolve({ data: found, error: null }).then(resolve);
          },
        };
        return q;
      },
      update: (patch: Record<string, unknown>) => {
        const eqFilters: Array<[string, unknown]> = [];
        let inFilter: [string, string[]] | null = null;
        const notNullCols: string[] = [];
        const q: Record<string, unknown> = {
          eq: (col: string, val: unknown) => {
            eqFilters.push([col, val]);
            return q;
          },
          in: (col: string, vals: string[]) => {
            inFilter = [col, vals];
            return q;
          },
          not: (col: string) => {
            notNullCols.push(col);
            return q;
          },
          then: (resolve: (v: unknown) => unknown) => {
            // Hardening 9230: `authenticated` não tem UPDATE em `ai_agent_runs` (server-only).
            if (isSessionAuthenticated && table === "ai_agent_runs") {
              h.sessionDeniedWrites.push({ table });
              return Promise.resolve({
                error: { code: "42501", message: "permission denied for table ai_agent_runs" },
              }).then(resolve);
            }
            const targets = matchRows(eqFilters, inFilter, notNullCols);
            for (const row of targets) {
              Object.assign(row, patch);
            }
            if (!isSessionAuthenticated) {
              h.adminWrites.push({ table, patch, ids: targets.map((t) => t.id) });
            }
            return Promise.resolve({ error: null }).then(resolve);
          },
        };
        return q;
      },
    };
  };

  const sessionClient = {
    auth: {
      getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }),
    },
    from: (table: string) => makeTableQuery(table, true),
    rpc: vi.fn(async (fnName: string) => {
      if (fnName === "fn_lgpd_anonymize_contact") {
        if (opts?.rpcError) {
          return { data: null, error: opts.rpcError };
        }
        return {
          data: {
            already_anonymized: opts?.alreadyAnonymized ?? false,
            anonymized_at: contactRow.anonymized_at ?? "2026-11-24T12:00:00.000Z",
          },
          error: null,
        };
      }
      return { data: null, error: null };
    }),
  };

  const adminClient = {
    from: (table: string) => makeTableQuery(table, false),
  };

  h.sessionClient = sessionClient;
  h.adminClient = adminClient;
  return { rowsByTable, sessionClient, adminClient };
}

import { POST } from "@/app/api/v1/lgpd/anonymize/route";

function makePostRequest(body: Record<string, unknown> = {}, orgDaAba?: string) {
  return POST(
    new NextRequest("http://localhost/api/v1/lgpd/anonymize", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(orgDaAba === undefined ? {} : { "X-Org-Da-Aba": orgDaAba }),
      },
      body: JSON.stringify({
        contact_id: CONTACT_ID,
        justification: "Solicitação formal do titular dos dados via canal de privacidade",
        ...body,
      }),
    }),
  );
}

beforeEach(() => {
  h.requireSupportWrite.mockReset().mockResolvedValue(null);
  h.requireRole.mockReset().mockResolvedValue({
    ok: true,
    user: { id: USER_ID },
    org: { orgId: ORG_A, role: "admin" },
  });
  h.audit.mockClear();
  h.adminWrites.length = 0;
  h.sessionDeniedWrites.length = 0;
});

describe("POST /api/v1/lgpd/anonymize — compatibilidade pós-9230 (ai_agent_runs server-only)", () => {
  it("redige ai_agent_runs.tool_calls via createAdminClient sem 42501 e respeita organization_id", async () => {
    const { rowsByTable } = buildClients();

    const res = await makePostRequest();
    const json = (await res.json()) as { data: Record<string, unknown> };

    expect(res.status).toBe(200);
    expect(json.data.action).toBe("anonymized");
    expect(h.sessionDeniedWrites).toHaveLength(0);

    const runOrgA = (rowsByTable.ai_agent_runs ?? []).find((r) => r.id === "run-org-a");
    expect(runOrgA?.tool_calls).toEqual([
      {
        step: 0,
        redacted: true,
        tool_calls: [{ tool_name: "crm_search_contacts" }],
      },
    ]);
    expect(JSON.stringify(runOrgA?.tool_calls)).not.toContain("Maria");
    expect(JSON.stringify(runOrgA?.tool_calls)).not.toContain("123.456.789-00");

    // Isolamento cross-tenant no service_role: registro homônimo em ORG_B permanece intacto.
    const runOrgB = (rowsByTable.ai_agent_runs ?? []).find((r) => r.id === "run-org-b");
    expect(JSON.stringify(runOrgB?.tool_calls)).toContain("nao-tocar");

    expect(h.audit).toHaveBeenCalledTimes(1);
    const auditPayload = (h.audit.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    const metadata = auditPayload.metadata as Record<string, unknown>;
    expect(metadata.failures).toBeUndefined();
    expect(metadata.redacted_tables).toEqual(
      expect.arrayContaining(["contacts", "crm_leads", "crm_lead_activities", "ai_agent_runs"]),
    );
  });

  it("retomada (already_anonymized) com apenas ai_agent_runs pendente conclui action='resumed' sem falha", async () => {
    buildClients({ alreadyAnonymized: true, onlyAiRunPending: true });

    const res = await makePostRequest();
    const json = (await res.json()) as { data: Record<string, unknown> };

    expect(res.status).toBe(200);
    expect(json.data.action).toBe("resumed");
    expect(h.sessionDeniedWrites).toHaveLength(0);

    const auditPayload = (h.audit.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(auditPayload.action).toBe("lgpd.anonymize_catchup");
    const metadata = auditPayload.metadata as Record<string, unknown>;
    expect(metadata.failures).toBeUndefined();
    expect(metadata.redacted_tables).toEqual(["ai_agent_runs"]);
  });

  it("bloqueia antes de acionar createAdminClient quando requireRole ou RPC nega permissão", async () => {
    buildClients({ rpcError: { code: "42501", message: "contact_anonymize_forbidden" } });

    const resRpcDenied = await makePostRequest();
    expect(resRpcDenied.status).toBe(403);
    expect(h.adminWrites).toHaveLength(0);

    h.requireRole.mockResolvedValueOnce({
      ok: false,
      response: new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }),
    });
    const resRoleDenied = await makePostRequest();
    expect(resRoleDenied.status).toBe(403);
    expect(h.adminWrites).toHaveLength(0);
  });

  it("retoma por sessão e preserva a data sem atribuir à RPC uma limpeza do Instagram", async () => {
    const { rowsByTable, sessionClient } = buildClients({ alreadyAnonymized: true, onlyAiRunPending: true });
    rowsByTable.ai_agent_runs = [];
    const res = await makePostRequest({
      expected_organization_id: ORG_A,
      expected_anonymized: true,
      justification: "  Pedido formal do titular  ",
    }, ORG_A);

    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({
      action: "already_anonymized",
      anonymized_at: "2026-11-20T10:00:00.000Z",
      social_interactions: "not_reported_by_rpc",
      redaction_partial: false,
    });
    expect(h.requireRole).toHaveBeenCalledWith("admin", expect.objectContaining({
      organizationId: ORG_A, resource: "contact", allowPlatformAdmin: true, permiteOrgSuspensa: true,
    }));
    expect(sessionClient.rpc).toHaveBeenCalledWith("fn_lgpd_anonymize_contact", {
      p_organization_id: ORG_A, p_contact_id: CONTACT_ID,
    });
    expect(sessionClient.rpc).toHaveBeenCalledWith("emit_event", expect.objectContaining({
      p_organization_id: ORG_A, p_entity_id: CONTACT_ID, p_event_type: "contact.anonymized",
    }));
    expect(h.adminWrites).toEqual([]);
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "lgpd.anonymize_catchup",
      organizationId: ORG_A,
      actorUserId: USER_ID,
      resourceId: CONTACT_ID,
      metadata: expect.objectContaining({
        justification: "Pedido formal do titular",
        already_anonymized: true,
        anonymized_at: data.anonymized_at,
        social_interactions: "not_reported_by_rpc",
        redacted_tables: [],
        redaction_partial: false,
      }),
    }));
  });

  it("uma falha complementar chega à ficha sem expor o diagnóstico interno", async () => {
    buildClients({ alreadyAnonymized: true, falhaComplementar: true });
    const res = await makePostRequest({ expected_organization_id: ORG_A, expected_anonymized: true });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.redaction_partial).toBe(true);
    expect(JSON.stringify(data)).not.toContain("falha sintética");
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "lgpd.anonymize_catchup",
      metadata: expect.objectContaining({
        redaction_partial: true,
        failures: expect.arrayContaining([expect.stringContaining("falha sintética")]),
      }),
    }));
  });

  it.each([
    { caso: "empresa da ficha", org: ORG_B, aba: ORG_A, anterior: true },
    { caso: "empresa da aba", org: ORG_A, aba: ORG_B, anterior: true },
    { caso: "estado do contato", org: ORG_A, aba: ORG_A, anterior: false },
  ])("mudança de $caso exige nova confirmação", async ({ org, aba, anterior }) => {
    const { sessionClient } = buildClients({ alreadyAnonymized: anterior });
    const res = await makePostRequest({ expected_organization_id: org, expected_anonymized: true }, aba);
    expect(res.status).toBe(409);
    expect(h.requireRole).toHaveBeenCalledWith("admin", expect.objectContaining({ organizationId: ORG_A }));
    expect(sessionClient.rpc).not.toHaveBeenCalled();
    expect(h.adminWrites).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it.each([
    { caso: "em branco", justification: "          " },
    { caso: "curta com espaços", justification: " curto       " },
    { caso: "acima do máximo", justification: "x".repeat(1001) },
  ])(
    "recusa justificativa $caso antes da RPC",
    async ({ justification }) => {
      const { sessionClient } = buildClients({ alreadyAnonymized: true });
      const res = await makePostRequest({ expected_anonymized: true, justification });
      expect(res.status).toBe(422);
      expect(sessionClient.rpc).not.toHaveBeenCalled();
      expect(h.adminWrites).toEqual([]);
      expect(h.audit).not.toHaveBeenCalled();
    },
  );

  it("recusa apoio somente leitura ou autorizado em outra empresa antes da RPC", async () => {
    const { sessionClient } = buildClients({ alreadyAnonymized: true });
    h.requireSupportWrite.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await makePostRequest()).status).toBe(403);
    expect(h.requireRole).not.toHaveBeenCalled();
    h.requireRole.mockResolvedValueOnce({
      ok: true,
      user: {
        id: USER_ID,
        support: { organization_id: ORG_B, actor_user_id: USER_ID, status: "active", access_mode: "full" },
      },
      org: { orgId: ORG_A, role: "admin" },
    });
    expect((await makePostRequest()).status).toBe(403);
    expect(sessionClient.rpc).not.toHaveBeenCalled();
    expect(h.adminWrites).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("recusa de segundo fator pela RPC impede complementos, evento e recibo de sucesso", async () => {
    const { sessionClient } = buildClients({
      alreadyAnonymized: true,
      rpcError: { code: "42501", message: "contact_anonymize_mfa_required" },
    });
    expect((await makePostRequest({ expected_anonymized: true })).status).toBe(403);
    expect(sessionClient.rpc).toHaveBeenCalledTimes(1);
    expect(h.adminWrites).toEqual([]);
    expect(h.audit).not.toHaveBeenCalled();
  });
});
