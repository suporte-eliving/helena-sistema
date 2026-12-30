import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

const h = vi.hoisted(() => ({
  autorizado: true,
  adminClient: null as unknown as SupabaseClient,
}));

vi.mock("@/lib/auth/cron-auth", () => ({
  autorizaCron: () => h.autorizado,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => h.adminClient,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}));

interface Row {
  [key: string]: unknown;
}

function createFakeCronDb(initial: Record<string, Row[]>, recusarAtividade = false) {
  const tables: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(initial)) {
    tables[k] = v.map((r) => structuredClone(r));
  }
  let seq = 1;

  function resolveVal(row: Row, col: string): unknown {
    const arrow = /^([a-z0-9_]+)->([a-z0-9_]+)$/i.exec(col);
    if (arrow) {
      const parent = row[arrow[1]!];
      if (parent && typeof parent === "object" && !Array.isArray(parent)) {
        return (parent as Record<string, unknown>)[arrow[2]!] ?? null;
      }
      return null;
    }
    return row[col] ?? null;
  }

  function makeBuilder(tableName: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let mode: "select" | "insert" | "update" = "select";
    let payload: unknown = null;
    let limitCount: number | null = null;

    const getTable = () => {
      if (!tables[tableName]) tables[tableName] = [];
      return tables[tableName]!;
    };

    const execute = () => {
      const table = getTable();
      if (mode === "insert") {
        if (tableName === "crm_lead_activities" && recusarAtividade) {
          return { data: null, error: { message: "falha com detalhe privado" } };
        }
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted: Row[] = [];
        for (const item of items) {
          const row: Row = {
            id: (item as Row).id ?? `gen-${seq++}`,
            ...structuredClone(item as Row),
          };
          table.push(row);
          inserted.push(structuredClone(row));
        }
        return { data: inserted, error: null };
      }
      const matched = table.filter((r) => filters.every((f) => f(r)));
      if (mode === "update") {
        for (const row of matched) {
          Object.assign(row, structuredClone(payload as Row));
        }
        return { data: matched.map((r) => structuredClone(r)), error: null };
      }
      const rows = matched.map((r) => structuredClone(r));
      return { data: limitCount !== null ? rows.slice(0, limitCount) : rows, error: null };
    };

    const builder: Record<string, unknown> = {
      select() {
        return builder;
      },
      insert(data: unknown) {
        mode = "insert";
        payload = data;
        return builder;
      },
      update(data: unknown) {
        mode = "update";
        payload = data;
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => resolveVal(r, col) === val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        filters.push((r) => vals.includes(resolveVal(r, col)));
        return builder;
      },
      not(col: string, op: string, val: unknown) {
        if (op === "is" && val === null) {
          filters.push((r) => resolveVal(r, col) !== null);
        }
        return builder;
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      maybeSingle() {
        const res = execute();
        return Promise.resolve({ data: (res.data as Row[])[0] ?? null, error: null });
      },
      then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };
    return builder;
  }

  const rpc = vi.fn().mockResolvedValue({ error: null });
  return {
    tables,
    rpc,
    client: { from: (t: string) => makeBuilder(t), rpc } as unknown as SupabaseClient,
  };
}

describe("cron /api/v1/cron/newlauncher-due-stages", () => {
  beforeEach(() => {
    h.autorizado = true;
  });

  it("recusa com 403 quando o segredo de cron não é autorizado", async () => {
    h.autorizado = false;
    const { GET } = await import("./route");
    const res = await GET(new NextRequest("http://localhost/api/v1/cron/newlauncher-due-stages"));
    expect(res.status).toBe(403);
  });

  it("mantém a empresa do piloto comercial fora da rotina de TV mesmo com o funil padrão", async () => {
    const organization = "22222222-2222-4222-8222-222222222222";
    const pipeline = "33333333-3333-4333-8333-333333333333";
    const db = createFakeCronDb({
      organizations: [{ id: organization, status: "active", settings: {} }],
      crm_pipelines: [
        { id: pipeline, organization_id: organization, slug: "assinaturas-topflix", is_archived: false },
      ],
    });
    h.adminClient = db.client;
    vi.stubEnv("SUPABASE_DB_URL", "postgresql://127.0.0.1:5432/test");
    vi.stubEnv("NEWLAUNCHER_SALES_PILOT", JSON.stringify({
      organization, pipeline, contact: "44444444-4444-4444-8444-444444444444",
      reseller: "teste", slug: "teste", token: "nl2_" + "a".repeat(64),
      secret: "x".repeat(32), origin: "http://127.0.0.1:8123", inbound: true, outbound: true,
    }));
    try {
      const { GET } = await import("./route");
      const res = await GET(new NextRequest("http://localhost/api/v1/cron/newlauncher-due-stages"));
      expect(res.status).toBe(200);
      expect((await res.json()).data).toEqual({ orgs_checked: 0, leads_moved: 0, tasks_created: 0 });
      expect(db.tables.crm_stages).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([false, true])("ignora organização suspensa, move para Vencido e evita tarefa duplicada (falha da timeline: %s)", async (falha) => {
    const leadId = "04836074-eca7-461c-bc76-129010aa5700";
    const comTarefa = "1db3a663-408d-4764-bb6b-cfabddee8500";
    const yesterday = new Date(Date.now() - 86_400_000 * 2).toISOString().slice(0, 10);

    const db = createFakeCronDb({
      organizations: [
        {
          id: "org-ativa",
          status: "active",
          settings: { newlauncher_sync: { auto_move_stage: true, pipeline_id: "pipe-1" } },
        },
        {
          id: "org-suspensa",
          status: "suspended",
          settings: { newlauncher_sync: { auto_move_stage: true, pipeline_id: "pipe-susp" } },
        },
      ],
      crm_pipelines: [
        { id: "pipe-1", organization_id: "org-ativa", slug: "assinaturas-topflix", is_archived: false },
      ],
      crm_stages: [
        { id: "st-vencido", organization_id: "org-ativa", pipeline_id: "pipe-1", slug: "vencido", name: "Vencido", is_won: false, is_lost: false, is_archived: false },
        { id: "st-0-3", organization_id: "org-ativa", pipeline_id: "pipe-1", slug: "vence-hoje-3-dias", name: "Vence Hoje / 3 dias", is_won: false, is_lost: false, is_archived: false },
        { id: "st-susp-venc", organization_id: "org-suspensa", pipeline_id: "pipe-susp", slug: "vencido", name: "Vencido", is_won: false, is_lost: false, is_archived: false },
        { id: "st-susp-0-3", organization_id: "org-suspensa", pipeline_id: "pipe-susp", slug: "vence-hoje-3-dias", name: "Vence Hoje / 3 dias", is_won: false, is_lost: false, is_archived: false },
      ],
      crm_leads: [
        {
          id: leadId,
          organization_id: "org-ativa",
          pipeline_id: "pipe-1",
          stage_id: "st-0-3",
          contact_id: "ct-1",
          title: "Vanderlei · cj7buy",
          status: "open",
          expected_close_date: yesterday,
          custom_fields: { data_vencimento: yesterday, status_painel: "ativo" },
          tags: [],
        },
        {
          id: comTarefa,
          organization_id: "org-ativa",
          pipeline_id: "pipe-1",
          stage_id: "st-0-3",
          contact_id: "ct-2",
          title: "Claudio · gcufse",
          status: "open",
          expected_close_date: yesterday,
          custom_fields: { data_vencimento: yesterday, status_painel: "ativo" },
          tags: [],
        },
        {
          id: "ld-org-suspensa",
          organization_id: "org-suspensa",
          pipeline_id: "pipe-susp",
          stage_id: "st-susp-0-3",
          contact_id: null,
          title: "Suspenso",
          status: "open",
          expected_close_date: yesterday,
          custom_fields: { data_vencimento: yesterday },
          tags: [],
        },
      ],
      crm_tasks: [
        { id: "tk-existente", organization_id: "org-ativa", lead_id: comTarefa, status: "pending" },
      ],
      crm_lead_activities: [],
    }, falha);

    h.adminClient = db.client;
    const { POST } = await import("./route");
    const res = await POST(new NextRequest("http://localhost/api/v1/cron/newlauncher-due-stages", { method: "POST" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { orgs_checked: number; leads_moved: number; tasks_created: number } };
    expect(body.data).toEqual({ orgs_checked: 1, leads_moved: 2, tasks_created: 1 });

    // Leads da org ativa foram movidos para Vencido
    expect(db.tables.crm_leads!.find((l) => l.id === leadId)!.stage_id).toBe("st-vencido");
    expect(db.tables.crm_leads!.find((l) => l.id === comTarefa)!.stage_id).toBe("st-vencido");
    // Lead da org suspensa NÃO foi tocado
    expect(db.tables.crm_leads!.find((l) => l.id === "ld-org-suspensa")!.stage_id).toBe("st-susp-0-3");
    // Apenas 1 nova tarefa criada (não duplicou a do ld-ja-tem-tarefa)
    expect(db.tables.crm_tasks).toHaveLength(2);
    if (falha) {
      expect(db.tables.crm_lead_activities).toHaveLength(0);
      expect(db.rpc).toHaveBeenCalledTimes(2);
      expect(db.rpc).toHaveBeenCalledWith("emit_event", expect.objectContaining({
        p_event_type: "crm.activity_write_failed",
        p_organization_id: "org-ativa",
        p_entity_id: leadId,
        p_payload: { activity_type: "stage_changed", origem: "newlauncher.cron", erro: "activity_insert_failed" },
      }));
      expect(JSON.stringify(db.rpc.mock.calls)).not.toContain("detalhe privado");
      return;
    }
    expect(db.rpc).not.toHaveBeenCalled();
    // 2 atividades de timeline registradas com actor_kind = system
    expect(db.tables.crm_lead_activities).toHaveLength(2);
    expect(db.tables.crm_lead_activities![0]!.actor_kind).toBe("system");
    expect(db.tables.crm_lead_activities!.map((a) => a.source_id)).toEqual([leadId, comTarefa]);
    for (const a of db.tables.crm_lead_activities!) {
      expect(a.source_id).toBe(a.lead_id);
      expect(a.payload).toMatchObject({ trigger: "cron-due-stages" });
    }
  });
});
