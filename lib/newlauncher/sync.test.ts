import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn().mockResolvedValue(undefined),
}));

import { audit } from "@/lib/audit";
import { CANONICAL_LOST_REASONS } from "@/lib/schemas/leads";
import { encryptNewLauncherSecret } from "./crypto";
import {
  NewLauncherConfigConflict,
  saveNewLauncherConfig,
  updateNewLauncherSyncTelemetry,
  type NewLauncherSyncConfigStored,
} from "./config";
import {
  computeSyncHash,
  newLauncherWebhookEventSchema,
  SYNC_HEADER_DELIVERY,
  SYNC_HEADER_ORIGIN,
  SYNC_HEADER_SIGNATURE,
  SYNC_HEADER_TIMESTAMP,
  verifySyncSignature,
} from "./protocol";
import { processNewLauncherInboundEvent } from "./sync-inbound";
import {
  pushAllPipelineLeadsToNewLauncher,
  syncContactLeadsToNewLauncher,
  syncLeadToNewLauncher,
  testNewLauncherConnection,
} from "./sync-outbound";

interface Row {
  [key: string]: unknown;
}

/**
 * Banco em memória fiel às operações usadas em `lib/newlauncher/*`
 * (suporta `.eq`, `.in`, `.is`, `.filter("col->>key", "eq", val)`, `.order`, `.limit`,
 * `.select`, `.insert`, `.update`, `.single`, `.maybeSingle`, `.rpc`).
 */
function createFakeAdminDb(
  initial: Record<string, Row[]>,
  falhaAoGravarLead?: "erro" | "sem_linha" | "excecao",
  interromperAtividade = false,
) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(initial)) {
    tables[name] = rows.map((r) => structuredClone(r));
  }
  let seq = 1;
  const leituras: { tabela: string; inicio: number; fim: number; ordem: string[] }[] = [];
  const pagina = { teto: 500, interromperEm: -1 };
  const funil = { leituras: 0, interromperEm: -1 };

  function resolvePath(row: Row, expr: string): unknown {
    const jsonText = /^([a-z0-9_]+)->>([a-z0-9_]+)$/i.exec(expr);
    if (jsonText) {
      const col = row[jsonText[1]!];
      if (col && typeof col === "object" && !Array.isArray(col)) {
        const val = (col as Record<string, unknown>)[jsonText[2]!];
        return val == null ? null : String(val);
      }
      return null;
    }
    const nested = /^([a-z0-9_]+)->([a-z0-9_]+)->>([a-z0-9_]+)$/i.exec(expr);
    if (nested) {
      const a = row[nested[1]!];
      if (a && typeof a === "object" && !Array.isArray(a)) {
        const b = (a as Record<string, unknown>)[nested[2]!];
        if (b && typeof b === "object" && !Array.isArray(b)) {
          const val = (b as Record<string, unknown>)[nested[3]!];
          return val == null ? null : String(val);
        }
      }
      return null;
    }
    return row[expr];
  }

  function makeBuilder(tableName: string) {
    const filters: Array<(row: Row) => boolean> = [];
    let mode: "select" | "insert" | "update" = "select";
    let payload: unknown = null;
    let limitCount: number | null = null;
    const ordens: Array<{ col: string; ascending: boolean }> = [];
    let exato = false;

    const getTable = () => {
      if (!tables[tableName]) tables[tableName] = [];
      return tables[tableName]!;
    };

    const execute = (): { data: unknown; error: null } => {
      const table = getTable();
      if (mode === "insert") {
        if (interromperAtividade && tableName === "crm_lead_activities") {
          throw new Error("detalhe externo de teste");
        }
        const items = Array.isArray(payload) ? payload : [payload];
        const inserted: Row[] = [];
        for (const item of items) {
          const row: Row = {
            id: (item as Row).id ?? `00000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`,
            created_at: new Date().toISOString(),
            ...structuredClone(item as Row),
          };
          table.push(row);
          inserted.push(structuredClone(row));
        }
        return { data: inserted, error: null };
      }

      const matched = table.filter((r) => filters.every((f) => f(r)));

      if (mode === "update") {
        const updated: Row[] = [];
        for (const row of matched) {
          Object.assign(row, structuredClone(payload as Row));
          updated.push(structuredClone(row));
        }
        return { data: updated, error: null };
      }

      let rows = matched.map((r) => structuredClone(r));
      for (const orderBy of [...ordens].reverse()) {
        const { col, ascending } = orderBy;
        rows.sort((a, b) => {
          const av = a[col];
          const bv = b[col];
          if (av === bv) return 0;
          if (av == null) return 1;
          if (bv == null) return -1;
          const cmp = av < bv ? -1 : 1;
          return ascending ? cmp : -cmp;
        });
      }
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return { data: rows, error: null };
    };

    const builder: Record<string, unknown> = {
      select(_campos?: string, opcoes?: { count?: string }) {
        exato = opcoes?.count === "exact";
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
        filters.push((r) => resolvePath(r, col) === val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        filters.push((r) => vals.includes(resolvePath(r, col)));
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      filter(expr: string, op: string, val: unknown) {
        if (op === "eq") {
          filters.push((r) => resolvePath(r, expr) === val);
        }
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        ordens.push({ col, ascending: opts?.ascending ?? true });
        return builder;
      },
      range(inicio: number, fim: number) {
        const rows = execute().data as Row[];
        leituras.push({ tabela: tableName, inicio, fim, ordem: ordens.map(({ col }) => col) });
        return Promise.resolve({
          data:
            inicio === pagina.interromperEm
              ? []
              : rows.slice(inicio, Math.min(fim + 1, inicio + pagina.teto)),
          count: exato ? rows.length : null,
          error: null,
        });
      },
      limit(n: number) {
        limitCount = n;
        return builder;
      },
      single() {
        const res = execute();
        const rows = res.data as Row[];
        return Promise.resolve({ data: rows[0] ?? null, error: null });
      },
      maybeSingle() {
        if (tableName === "crm_pipelines" && ++funil.leituras === funil.interromperEm) {
          return Promise.resolve({ data: null, error: { message: "leitura interrompida" } });
        }
        if (mode === "update" && tableName === "crm_leads" && falhaAoGravarLead) {
          if (falhaAoGravarLead === "excecao") throw new Error("interrupção local");
          return Promise.resolve({
            data: null,
            error: falhaAoGravarLead === "erro" ? { message: "escrita recusada" } : null,
          });
        }
        const res = execute();
        const rows = res.data as Row[];
        return Promise.resolve({ data: rows[0] ?? null, error: null });
      },
      then(resolve: (value: unknown) => unknown, reject?: (err: unknown) => unknown) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };
    return builder;
  }

  const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: "pgcrypto_not_configured" } });
  const client = {
    from: (tableName: string) => makeBuilder(tableName),
    rpc,
  } as unknown as SupabaseClient;

  return { client, tables, leituras, pagina, funil, rpc };
}

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const PIPE_ID = "22222222-2222-4222-8222-222222222222";
const STAGES = [
  { id: "st-vencido", organization_id: ORG_ID, pipeline_id: PIPE_ID, name: "Vencido", slug: "vencido", position: 1, is_won: false, is_lost: false, is_archived: false },
  { id: "st-0-3", organization_id: ORG_ID, pipeline_id: PIPE_ID, name: "Vence hoje - 3 dias", slug: "vence-hoje-3-dias", position: 2, is_won: false, is_lost: false, is_archived: false },
  { id: "st-4-7", organization_id: ORG_ID, pipeline_id: PIPE_ID, name: "Vence 4 - 7 dias", slug: "vence-4-7-dias", position: 3, is_won: false, is_lost: false, is_archived: false },
  { id: "st-8-15", organization_id: ORG_ID, pipeline_id: PIPE_ID, name: "Vence 8 - 15 dias", slug: "vence-8-15-dias", position: 4, is_won: false, is_lost: false, is_archived: false },
  { id: "st-16+", organization_id: ORG_ID, pipeline_id: PIPE_ID, name: "Ativo 16+ dias", slug: "ativo-16-mais-dias", position: 5, is_won: false, is_lost: false, is_archived: false },
  { id: "st-cancelado", organization_id: ORG_ID, pipeline_id: PIPE_ID, name: "Cancelado", slug: "cancelado", position: 6, is_won: false, is_lost: true, is_archived: false },
];

const BASE_CONFIG: NewLauncherSyncConfigStored = {
  enabled: true,
  base_url: "http://127.0.0.1:4100",
  tenant_slug: "topflix",
  pipeline_id: PIPE_ID,
  sync_inbound: true,
  sync_outbound: true,
  auto_move_stage: true,
  complete_tasks_on_paid: true,
  lock_tv_on_cancel: false,
  webhook_path_token: "a".repeat(48),
  shared_secret_enc: null,
  shared_secret_last4: "6789",
  last_sync_at: null,
  last_sync_status: null,
  last_sync_error: null,
  last_sync_direction: null,
  updated_at: null,
};

describe("NewLauncher · gravação de preferências por empresa", () => {
  const inicial = "2026-12-28T14:10:10.010001+00:00";
  const posterior = "2026-12-28T14:10:10.010002+00:00";
  const banco = () => createFakeAdminDb({
    organizations: [
      { id: ORG_ID, updated_at: inicial, settings: { painel: "A", newlauncher_sync: { ...BASE_CONFIG, outro: true } } },
      { id: "outra", updated_at: inicial, settings: { painel: "B" } },
    ],
  });
  const telemetria = {
    last_sync_at: "2026-12-28T14:11:00.000Z",
    last_sync_status: "ok",
    last_sync_error: null,
    last_sync_direction: "inbound",
  } as const;

  it("preserva as outras preferências, a segunda empresa e usa a nova versão ao salvar de novo", async () => {
    const db = banco();
    const salva = await saveNewLauncherConfig(db.client, ORG_ID, { enabled: false, expected_updated_at: null });
    expect(salva.config.updated_at).toBeTruthy();
    expect(db.tables.organizations![0]!.settings).toMatchObject({
      painel: "A", newlauncher_sync: { enabled: false, outro: true },
    });
    expect(db.tables.organizations![1]!.settings).toEqual({ painel: "B" });
    const nova = await saveNewLauncherConfig(db.client, ORG_ID, {
      expected_updated_at: salva.config.updated_at, enabled: true,
    });
    expect(nova.config.updated_at).not.toBe(salva.config.updated_at);
    expect(nova.config.enabled).toBe(true);
  });

  it("recusa a revisão de uma aba desatualizada antes de gerar novo segredo", async () => {
    const db = banco();
    await saveNewLauncherConfig(db.client, ORG_ID, { enabled: false });
    const antes = structuredClone(db.tables.organizations);
    await expect(saveNewLauncherConfig(db.client, ORG_ID, {
      expected_updated_at: null, enabled: true, generate_secret: true,
    })).rejects.toBeInstanceOf(NewLauncherConfigConflict);
    expect(db.tables.organizations).toEqual(antes);
    expect(db.client.rpc).not.toHaveBeenCalled();
  });

  it("preserva uma atualização concorrente mesmo com diferença de um microssegundo", async () => {
    const db = banco();
    const grava = saveNewLauncherConfig(db.client, ORG_ID, { enabled: false });
    // O banco em memória capturou a leitura e ainda não executou o update.
    const org = db.tables.organizations![0]!;
    org.updated_at = posterior;
    org.settings = { painel: "novo", newlauncher_sync: BASE_CONFIG };
    await expect(grava).rejects.toBeInstanceOf(NewLauncherConfigConflict);
    expect(org.settings).toEqual({ painel: "novo", newlauncher_sync: BASE_CONFIG });
  });

  it("não confirma uma organização que desapareceu entre a leitura e a escrita", async () => {
    const db = banco();
    const grava = saveNewLauncherConfig(db.client, ORG_ID, { enabled: false });
    db.tables.organizations!.shift();
    await expect(grava).rejects.toBeInstanceOf(NewLauncherConfigConflict);
    expect(db.tables.organizations![0]!.settings).toEqual({ painel: "B" });
  });

  it("mescla a telemetria com a configuração que venceu uma disputa", async () => {
    const db = banco();
    const grava = updateNewLauncherSyncTelemetry(db.client, ORG_ID, telemetria);
    const org = db.tables.organizations![0]!;
    org.updated_at = posterior;
    org.settings = { painel: "novo", newlauncher_sync: { ...BASE_CONFIG, enabled: false, extra: 3 } };
    await grava;
    expect(org.settings).toMatchObject({
      painel: "novo", newlauncher_sync: { ...telemetria, enabled: false, extra: 3 },
    });
    expect(db.tables.organizations![1]!.settings).toEqual({ painel: "B" });
  });

  it("não substitui o resultado mais recente de outra sincronização", async () => {
    const db = banco();
    const grava = updateNewLauncherSyncTelemetry(db.client, ORG_ID, telemetria);
    const org = db.tables.organizations![0]!;
    org.updated_at = posterior;
    const atual = { last_sync_at: posterior, last_sync_status: "error", last_sync_error: "pendente" };
    org.settings = { newlauncher_sync: atual };
    await grava;
    expect(org.settings).toEqual({ newlauncher_sync: atual });
  });
});

describe("newlauncher sync — entrada (NewLauncher → CRM)", () => {
  const REF_DATE = new Date("2026-12-10T12:00:00Z");

  beforeEach(() => {
    process.env.INTERNAL_SECRET = "chave-local-de-teste-para-aes256gcm-123456";
  });

  it("pareia crédito TopFlix existente via conta_login sem duplicar, enriquece telefone e marca launcher-ativo", async () => {
    const db = createFakeAdminDb({
      crm_pipelines: [{ id: PIPE_ID, organization_id: ORG_ID, slug: "assinaturas-topflix", is_default: false, is_archived: false, position: 1 }],
      crm_stages: STAGES,
      contacts: [
        {
          id: "ct-topflix-1",
          organization_id: ORG_ID,
          name: "Carlos TopFlix",
          phone_number: null,
          email: null,
          tags: ["sem-telefone"],
          custom_fields: { topflix_conta: "carlos_tv74" },
          is_merged_into: null,
        },
      ],
      crm_leads: [
        {
          id: "ld-topflix-1",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-vencido",
          contact_id: "ct-topflix-1",
          title: "Carlos TopFlix",
          value_cents: 3500,
          recurring_value_cents: 3500,
          recurring_period: "monthly",
          expected_close_date: "2026-12-05",
          external_id: "topflix-account:carlos_tv74",
          status: "open",
          tags: ["topflix"],
          custom_fields: { conta_login: "carlos_tv74", conta_senha: "old" },
        },
      ],
      crm_lead_activities: [],
      crm_tasks: [],
    });

    const result = await processNewLauncherInboundEvent(
      db.client,
      ORG_ID,
      BASE_CONFIG,
      {
        event: "customer.updated",
        customer: {
          id: "nl-cust-74",
          name: "Carlos TopFlix",
          phone: "11988887777",
          email: "carlos@example.com",
          status: "ACTIVE",
          tv_username: "carlos_tv74",
          tv_password: "newpassword",
          monthly_price_brl: 40,
          next_due_date: "2026-12-12",
          notes: "Cliente VIP",
          quick_code: "Q74",
          devices_count: 2,
          locked: false,
        },
      },
      { refDate: REF_DATE },
    );

    expect(result).toMatchObject({
      crm_lead_id: "ld-topflix-1",
      crm_contact_id: "ct-topflix-1",
      action: "updated",
    });

    // Nenhuma duplicata criada
    expect(db.tables.crm_leads).toHaveLength(1);
    expect(db.tables.contacts).toHaveLength(1);

    // Contato enriquecido com telefone + tag whatsapp-vinculado (removeu sem-telefone)
    const contact = db.tables.contacts![0]!;
    expect(contact.phone_number).toBe("+5511988887777");
    expect(contact.tags).toEqual(["whatsapp-vinculado"]);

    // Lead movido para vence-hoje-3-dias (2026-12-12 com ref 2026-12-10 = 2 dias) e marcado launcher-ativo
    const lead = db.tables.crm_leads![0]!;
    expect(lead.stage_id).toBe("st-0-3");
    expect(lead.tags).toContain("launcher-ativo");
    expect(lead.value_cents).toBe(4000);
    const cf = lead.custom_fields as Record<string, unknown>;
    expect(cf.newlauncher_launcher_ativo).toBe(true);
    expect(cf.newlauncher_customer_id).toBe("nl-cust-74");
    expect(db.tables.crm_lead_activities![0]).toMatchObject({
      type: "stage_changed", source_id: null, metadata: { external_source_id: "nl-cust-74" },
    });
    expect(cf.newlauncher_quick_code).toBe("Q74");
    expect(cf.newlauncher_devices_count).toBe(2);
    expect(cf.newlauncher_sync_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("baixa PIX (customer.paid) move etapa para Ativo 16+ dias, fecha tarefas de cobrança e registra na timeline", async () => {
    const db = createFakeAdminDb({
      crm_pipelines: [{ id: PIPE_ID, organization_id: ORG_ID, slug: "assinaturas-topflix", is_default: false, is_archived: false, position: 1 }],
      crm_stages: STAGES,
      contacts: [
        {
          id: "ct-pix",
          organization_id: ORG_ID,
          name: "Ana PIX",
          phone_number: "+5511977776666",
          email: null,
          tags: ["whatsapp-vinculado"],
          custom_fields: {},
          is_merged_into: null,
        },
      ],
      crm_leads: [
        {
          id: "ld-pix",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-vencido",
          contact_id: "ct-pix",
          title: "Ana PIX",
          value_cents: 3500,
          expected_close_date: "2026-12-08",
          external_id: "newlauncher:customer:nl-pix-1",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: { conta_login: "ana_tv", newlauncher_customer_id: "nl-pix-1" },
        },
      ],
      crm_tasks: [
        { id: "tk-1", organization_id: ORG_ID, lead_id: "ld-pix", title: "Cobrar renovação PIX vencida", status: "pending" },
        { id: "tk-2", organization_id: ORG_ID, lead_id: "ld-pix", title: "Configurar canal favorito", status: "pending" },
      ],
      crm_lead_activities: [],
    });

    const result = await processNewLauncherInboundEvent(
      db.client,
      ORG_ID,
      BASE_CONFIG,
      {
        event: "customer.paid",
        customer: {
          id: "nl-pix-1",
          name: "Ana PIX",
          phone: "+5511977776666",
          status: "ACTIVE",
          tv_username: "ana_tv",
          monthly_price_brl: 35,
          next_due_date: "2027-01-10",
        },
        payment: { method: "PIX", amount_brl: 35 },
      },
      { refDate: REF_DATE },
    );

    expect(result).toMatchObject({
      crm_lead_id: "ld-pix",
      action: "updated",
      completed_tasks: 1,
    });

    expect(db.tables.crm_leads![0]!.stage_id).toBe("st-16+");
    expect(db.tables.crm_tasks!.find((t) => t.id === "tk-1")!.status).toBe("done");
    // Tarefa não relacionada a cobrança permanece aberta
    expect(db.tables.crm_tasks!.find((t) => t.id === "tk-2")!.status).toBe("pending");
    expect(db.tables.crm_lead_activities).toHaveLength(1);
    expect(String(db.tables.crm_lead_activities![0]!.reason)).toContain("PIX");
    expect(db.tables.crm_lead_activities![0]).toMatchObject({
      source_id: null, metadata: { external_source_id: "nl-pix-1" },
    });
  });

  it("regra crítica: customer.deleted e customer.unlinked NÃO movem o card para Cancelado — mantêm assinatura de TV intacta", async () => {
    const db = createFakeAdminDb({
      crm_pipelines: [{ id: PIPE_ID, organization_id: ORG_ID, slug: "assinaturas-topflix", is_default: false, is_archived: false, position: 1 }],
      crm_stages: STAGES,
      crm_leads: [
        {
          id: "ld-tv-ativa",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: "ct-1",
          title: "Roberto TV + Launcher",
          status: "open",
          external_id: "topflix-account:roberto_tv",
          tags: ["topflix", "launcher-ativo", "tv-travada"],
          custom_fields: {
            conta_login: "roberto_tv",
            newlauncher_launcher_ativo: true,
            newlauncher_customer_id: "nl-rob-1",
            newlauncher_locked: true,
          },
        },
      ],
      crm_lead_activities: [],
    });

    const result = await processNewLauncherInboundEvent(
      db.client,
      ORG_ID,
      BASE_CONFIG,
      {
        event: "customer.deleted",
        customer: { id: "nl-rob-1", tv_username: "roberto_tv" },
      },
      { refDate: REF_DATE },
    );

    expect(result).toMatchObject({ crm_lead_id: "ld-tv-ativa", action: "updated" });

    const lead = db.tables.crm_leads![0]!;
    // Continua na etapa ativa da TV, NÃO foi para cancelado!
    expect(lead.stage_id).toBe("st-16+");
    expect(lead.status).toBe("open");
    // Preserva external_id da conta de TV
    expect(lead.external_id).toBe("topflix-account:roberto_tv");
    // Removeu apenas tags da Launcher
    expect(lead.tags).toEqual(["topflix"]);
    const cf = lead.custom_fields as Record<string, unknown>;
    expect(cf.newlauncher_launcher_ativo).toBe(false);
    expect(cf.newlauncher_customer_id).toBeNull();
    expect(cf.conta_login).toBe("roberto_tv");

    expect(db.tables.crm_lead_activities).toHaveLength(1);
    expect(db.tables.crm_lead_activities![0]!.reason).toBe(
      "Launcher/VPN desvinculada no NewLauncher — assinatura de TV mantida intacta",
    );
    expect(db.tables.crm_lead_activities![0]).toMatchObject({
      source_id: null, metadata: { external_source_id: "nl-rob-1" },
    });
  });

  it.each([false, true])("device.status_changed com sos=true cria tarefa urgente (interrupção da timeline: %s)", async (falha) => {
    const db = createFakeAdminDb({
      crm_leads: [
        {
          id: "ld-sos",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: "ct-sos",
          title: "Paula TV",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: { newlauncher_customer_id: "nl-sos-1" },
        },
      ],
      crm_tasks: [],
      crm_lead_activities: [],
    }, undefined, falha);
    db.rpc.mockResolvedValue({ error: null });

    const res = await processNewLauncherInboundEvent(db.client, ORG_ID, BASE_CONFIG, {
      event: "device.status_changed",
      customer_id: "nl-sos-1",
      device_id: "dev-sos-1",
      locked: true,
      sos: true,
      devices_count: 1,
      reason: "Cliente clicou em SOS na Fire Stick",
    });

    expect(res).toMatchObject({ crm_lead_id: "ld-sos", sos_task_created: true });
    expect(db.tables.crm_leads![0]!.tags).toEqual(
      expect.arrayContaining(["launcher-ativo", "tv-travada", "sos-tv"]),
    );
    expect(db.tables.crm_tasks).toHaveLength(1);
    expect(db.tables.crm_tasks![0]!.priority).toBe("urgent");
    if (falha) {
      expect(db.tables.crm_lead_activities).toHaveLength(0);
      expect(db.rpc).toHaveBeenCalledWith("emit_event", expect.objectContaining({
        p_event_type: "crm.activity_write_failed",
        p_payload: { activity_type: "note", origem: "newlauncher.webhook", erro: "activity_insert_failed" },
      }));
      const alertas = JSON.stringify(db.rpc.mock.calls);
      expect(alertas).not.toContain("dev-sos-1");
      expect(alertas).not.toContain("detalhe externo");
      return;
    }
    expect(db.tables.crm_lead_activities![0]).toMatchObject({
      source_id: null, metadata: { external_source_id: "dev-sos-1" },
    });
  });

  it("device.status_changed não duplica tarefa SOS, lê customer.devices_count, audita effectiveLocked/effectiveSos e fecha tarefa + remove sos-tv quando sos=false", async () => {
    const auditMock = vi.mocked(audit);
    auditMock.mockClear();

    const db = createFakeAdminDb({
      crm_leads: [
        {
          id: "ld-sos-2",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: "ct-sos-2",
          title: "Marcelo TV",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: { newlauncher_customer_id: "nl-sos-2" },
        },
      ],
      crm_tasks: [],
      crm_lead_activities: [],
    });

    // Primeiro alerta SOS via device_event + customer.devices_count (passando pelo Zod!)
    const parsedSosOn = newLauncherWebhookEventSchema.parse({
      event: "device.status_changed",
      customer: { id: "nl-sos-2", devices_count: 3 },
      device_event: { locked: true, sos: true, reason: "SOS clicado 1ª vez" },
    });
    const res1 = await processNewLauncherInboundEvent(db.client, ORG_ID, BASE_CONFIG, parsedSosOn);
    expect(res1).toMatchObject({ crm_lead_id: "ld-sos-2", sos_task_created: true });
    expect(db.tables.crm_tasks).toHaveLength(1);
    expect((db.tables.crm_leads![0]!.custom_fields as Record<string, unknown>).newlauncher_devices_count).toBe(3);
    expect(auditMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ locked: true, sos: true, sos_task_created: true }),
      }),
    );

    // Segundo alerta SOS consecutivo NÃO duplica a tarefa pendente
    const res2 = await processNewLauncherInboundEvent(db.client, ORG_ID, BASE_CONFIG, parsedSosOn);
    expect(res2).toMatchObject({ crm_lead_id: "ld-sos-2", sos_task_created: false });
    expect(db.tables.crm_tasks).toHaveLength(1);

    // SOS resolvido (device_event.sos=false) remove tag sos-tv, fecha tarefa e registra nota na timeline
    const parsedSosOff = newLauncherWebhookEventSchema.parse({
      event: "device.status_changed",
      customer: { id: "nl-sos-2", devices_count: 3 },
      device_event: { locked: false, sos: false },
    });
    const res3 = await processNewLauncherInboundEvent(db.client, ORG_ID, BASE_CONFIG, parsedSosOff);
    expect(res3).toMatchObject({ crm_lead_id: "ld-sos-2", sos_task_created: false });
    expect(db.tables.crm_leads![0]!.tags).not.toContain("sos-tv");
    expect(db.tables.crm_leads![0]!.tags).not.toContain("tv-travada");
    expect(db.tables.crm_tasks![0]!.status).toBe("done");
    const lastActivity = db.tables.crm_lead_activities![db.tables.crm_lead_activities!.length - 1]!;
    expect(String(lastActivity.reason)).toContain("SOS resolvido");
    expect(lastActivity).toMatchObject({
      source_id: null, metadata: { external_source_id: "nl-sos-2" },
    });
    expect(auditMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({ locked: false, sos: false, sos_tasks_resolved: 1 }),
      }),
    );
  });

  it("SUSPENDED em etapa is_lost=true informa lost_reason no INSERT e no UPDATE sem violar vocabulário do banco", async () => {
    const db = createFakeAdminDb({
      crm_pipelines: [
        {
          id: PIPE_ID,
          organization_id: ORG_ID,
          slug: "assinaturas-topflix",
          is_default: false,
          is_archived: false,
          position: 1,
          settings: {},
        },
      ],
      crm_stages: STAGES,
      contacts: [],
      crm_leads: [
        {
          id: "ld-ativo-para-cancelar",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: null,
          title: "Cliente Existente",
          status: "open",
          lost_reason: null,
          external_id: "newlauncher:customer:nl-susp-upd",
          tags: ["launcher-ativo"],
          custom_fields: { newlauncher_customer_id: "nl-susp-upd" },
        },
      ],
      crm_lead_activities: [],
      crm_tasks: [],
    });

    // 1) UPDATE de lead existente para SUSPENDED (etapa cancelado com is_lost=true)
    await processNewLauncherInboundEvent(
      db.client,
      ORG_ID,
      BASE_CONFIG,
      {
        event: "customer.updated",
        customer: {
          id: "nl-susp-upd",
          name: "Cliente Existente",
          status: "SUSPENDED",
          monthly_price_brl: null,
          next_due_date: "2026-12-20",
        },
      },
      { refDate: REF_DATE },
    );

    const updatedLead = db.tables.crm_leads!.find((l) => l.id === "ld-ativo-para-cancelar")!;
    expect(updatedLead.stage_id).toBe("st-cancelado");
    expect(typeof updatedLead.lost_reason).toBe("string");
    expect(CANONICAL_LOST_REASONS as readonly string[]).toContain(updatedLead.lost_reason);

    // 2) INSERT de lead novo já com status SUSPENDED
    const createdRes = await processNewLauncherInboundEvent(
      db.client,
      ORG_ID,
      BASE_CONFIG,
      {
        event: "customer.created",
        customer: {
          id: "nl-susp-new",
          name: "Cliente Novo Cancelado",
          status: "SUSPENDED",
          monthly_price_brl: null,
          next_due_date: "2026-12-01",
        },
      },
      { refDate: REF_DATE },
    );
    expect(createdRes).toMatchObject({ action: "created" });
    const createdLead = db.tables.crm_leads!.find((l) => l.title === "Cliente Novo Cancelado")!;
    expect(createdLead.stage_id).toBe("st-cancelado");
    expect(createdLead.status).toBe("lost");
    expect(CANONICAL_LOST_REASONS as readonly string[]).toContain(createdLead.lost_reason);

    // 3) Quando o funil declara "Cancelado no NewLauncher" em settings.lost_reasons, usa esse rótulo
    db.tables.crm_pipelines![0]!.settings = { lost_reasons: ["Cancelado no NewLauncher"] };
    await processNewLauncherInboundEvent(
      db.client,
      ORG_ID,
      BASE_CONFIG,
      {
        event: "customer.created",
        customer: {
          id: "nl-susp-custom",
          name: "Cliente Funil Custom",
          status: "SUSPENDED",
          monthly_price_brl: null,
        },
      },
      { refDate: REF_DATE },
    );
    const customLead = db.tables.crm_leads!.find((l) => l.title === "Cliente Funil Custom")!;
    expect(customLead.lost_reason).toBe("Cancelado no NewLauncher");
  });

  it("alinha hash anti-loop com telefone BR normalizado, atualiza titular_casa_1 e atualiza telefone/e-mail sem colisão", async () => {
    const db = createFakeAdminDb({
      crm_pipelines: [{ id: PIPE_ID, organization_id: ORG_ID, slug: "assinaturas-topflix", is_default: false, is_archived: false, position: 1 }],
      crm_stages: STAGES,
      contacts: [
        {
          id: "ct-edit",
          organization_id: ORG_ID,
          name: "Renato Antigo",
          phone_number: "+5511911112222",
          email: "antigo@example.com",
          email_normalized: "antigo@example.com",
          tags: ["whatsapp-vinculado"],
          custom_fields: { newlauncher_customer_id: "nl-renato" },
          is_merged_into: null,
        },
        {
          id: "ct-colisao",
          organization_id: ORG_ID,
          name: "Outro Contato",
          phone_number: "+5511900009999",
          email: "ocupado@example.com",
          email_normalized: "ocupado@example.com",
          tags: ["whatsapp-vinculado"],
          custom_fields: {},
          is_merged_into: null,
        },
      ],
      crm_leads: [
        {
          id: "ld-renato",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: "ct-edit",
          title: "Renato Antigo",
          value_cents: 3500,
          recurring_value_cents: 3500,
          expected_close_date: "2027-01-10",
          external_id: "newlauncher:customer:nl-renato",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: {
            conta_login: "renato_tv",
            titular_casa_1: "Renato Antigo",
            newlauncher_customer_id: "nl-renato",
          },
        },
      ],
      crm_lead_activities: [],
      crm_tasks: [],
    });

    await processNewLauncherInboundEvent(
      db.client,
      ORG_ID,
      BASE_CONFIG,
      {
        event: "customer.updated",
        customer: {
          id: "nl-renato",
          name: "Renato Novo",
          phone: "11955554444",
          email: "novo@example.com",
          status: "ACTIVE",
          tv_username: "renato_tv",
          monthly_price_brl: 35,
          next_due_date: "2027-01-10",
        },
      },
      { refDate: REF_DATE },
    );

    const ct = db.tables.contacts!.find((c) => c.id === "ct-edit")!;
    expect(ct.phone_number).toBe("+5511955554444");
    expect(ct.email).toBe("novo@example.com");

    const lead = db.tables.crm_leads![0]!;
    const cf = lead.custom_fields as Record<string, unknown>;
    expect(cf.titular_casa_1).toBe("Renato Novo");

    // Hash gravado no inbound DEVE bater byte-a-byte com o hash que o outbound calcula
    const expectedOutboundHash = computeSyncHash({
      name: "Renato Novo",
      phone: "+5511955554444",
      email: "novo@example.com",
      status: "ACTIVE",
      tv_username: "renato_tv",
      tv_password: null,
      monthly_price_brl: 35,
      next_due_date: "2027-01-10",
      notes: null,
    });
    expect(cf.newlauncher_sync_hash).toBe(expectedOutboundHash);

    // Tentativa de atualizar para telefone/e-mail já ocupados por outro contato NÃO sobrescreve
    await processNewLauncherInboundEvent(
      db.client,
      ORG_ID,
      BASE_CONFIG,
      {
        event: "customer.updated",
        customer: {
          id: "nl-renato",
          name: "Renato Novo",
          phone: "11900009999",
          email: "ocupado@example.com",
          status: "ACTIVE",
          tv_username: "renato_tv",
          monthly_price_brl: 35,
          next_due_date: "2027-01-10",
        },
      },
      { refDate: REF_DATE },
    );
    expect(ct.phone_number).toBe("+5511955554444");
    expect(ct.email).toBe("novo@example.com");
  });

  it("customer.paid aceita payment.source no schema Zod e customer.unlinked limpa newlauncher_customer_id do contato", async () => {
    const parsedPaid = newLauncherWebhookEventSchema.parse({
      event: "customer.paid",
      customer: {
        id: "nl-src-1",
        name: "Bianca PIX",
        status: "ACTIVE",
        tv_username: "bianca_tv",
        monthly_price_brl: 35,
        next_due_date: "2027-01-20",
      },
      payment: { source: "pix_cent", amount_brl: 35 },
    });

    const db = createFakeAdminDb({
      crm_pipelines: [{ id: PIPE_ID, organization_id: ORG_ID, slug: "assinaturas-topflix", is_default: false, is_archived: false, position: 1 }],
      crm_stages: STAGES,
      contacts: [
        {
          id: "ct-bianca",
          organization_id: ORG_ID,
          name: "Bianca PIX",
          phone_number: "+5511988881111",
          email: null,
          tags: ["whatsapp-vinculado"],
          custom_fields: { newlauncher_customer_id: "nl-src-1", topflix_conta: "bianca_tv" },
          is_merged_into: null,
        },
      ],
      crm_leads: [
        {
          id: "ld-bianca",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-vencido",
          contact_id: "ct-bianca",
          title: "Bianca PIX",
          status: "open",
          external_id: "topflix-account:bianca_tv",
          tags: ["topflix", "launcher-ativo"],
          custom_fields: { conta_login: "bianca_tv", newlauncher_customer_id: "nl-src-1" },
        },
      ],
      crm_tasks: [],
      crm_lead_activities: [],
    });

    await processNewLauncherInboundEvent(db.client, ORG_ID, BASE_CONFIG, parsedPaid, {
      refDate: REF_DATE,
    });
    expect(String(db.tables.crm_lead_activities![0]!.reason)).toContain("pix_cent");

    await processNewLauncherInboundEvent(db.client, ORG_ID, BASE_CONFIG, {
      event: "customer.unlinked",
      customer: { id: "nl-src-1", tv_username: "bianca_tv" },
    });

    const contactCf = db.tables.contacts![0]!.custom_fields as Record<string, unknown>;
    expect(contactCf.newlauncher_customer_id).toBeNull();
    expect(contactCf.topflix_conta).toBe("bianca_tv");
    expect(db.tables.contacts![0]!.phone_number).toBe("+5511988881111");
  });
});

describe("newlauncher sync — saída (CRM → NewLauncher) e anti-loop", () => {
  const SHARED_SECRET = "segredo-bidirecional-hmac-topflix-2026";

  beforeEach(() => {
    process.env.INTERNAL_SECRET = "chave-local-de-teste-para-aes256gcm-123456";
  });

  it("pula envio de saída quando event=lead.updated e syncHash já coincide (trava anti-loop)", async () => {
    const db = createFakeAdminDb({
      organizations: [],
      contacts: [
        { id: "ct-1", organization_id: ORG_ID, name: "Lucas", phone_number: "+5511999991111", email: "lucas@example.com" },
      ],
      crm_stages: STAGES,
      crm_leads: [],
    });

    const encrypted = await encryptNewLauncherSecret(db.client, SHARED_SECRET);
    const sameHash = computeSyncHash({
      name: "Lucas",
      phone: "+5511999991111",
      email: "lucas@example.com",
      status: "ACTIVE",
      tv_username: "lucas_tv",
      tv_password: "abc",
      monthly_price_brl: 35,
      next_due_date: "2026-12-28",
      notes: "ok",
    });

    db.tables.organizations!.push({
      id: ORG_ID,
      updated_at: "2026-12-27T14:10:10.100001+00:00",
      settings: { newlauncher_sync: { ...BASE_CONFIG, shared_secret_enc: encrypted } },
    });
    db.tables.crm_leads!.push({
      id: "ld-loop",
      organization_id: ORG_ID,
      pipeline_id: PIPE_ID,
      stage_id: "st-16+",
      contact_id: "ct-1",
      title: "Lucas",
      value_cents: 3500,
      recurring_value_cents: 3500,
      expected_close_date: "2026-12-28",
      status: "open",
      tags: ["launcher-ativo"],
      custom_fields: {
        conta_login: "lucas_tv",
        conta_senha: "abc",
        data_vencimento: "2026-12-28",
        observacoes_cobranca: "ok",
        newlauncher_customer_id: "nl-lucas",
        newlauncher_sync_hash: sameHash,
      },
    });

    const fetchSpy = vi.fn();
    const res = await syncLeadToNewLauncher({
      organizationId: ORG_ID,
      leadId: "ld-loop",
      event: "lead.updated",
      fetchImpl: fetchSpy as unknown as typeof fetch,
      admin: db.client,
    });

    expect(res).toEqual({ sent: false, skipped: true, reason: "hash_unchanged" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("envia POST assinado HMAC com lock_tv_on_cancel=false por padrão e salva customer_id retornado", async () => {
    const db = createFakeAdminDb({
      organizations: [],
      contacts: [
        { id: "ct-2", organization_id: ORG_ID, name: "Marcos", phone_number: "+5511966665555", email: null },
      ],
      crm_stages: STAGES,
      crm_leads: [
        {
          id: "ld-out",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: "ct-2",
          title: "Marcos",
          value_cents: 4500,
          recurring_value_cents: 4500,
          expected_close_date: "2026-12-30",
          status: "open",
          tags: [],
          custom_fields: { conta_login: "marcos_tv", data_vencimento: "2026-12-30" },
        },
      ],
    });

    const encrypted = await encryptNewLauncherSecret(db.client, SHARED_SECRET);
    db.tables.organizations!.push({
      id: ORG_ID,
      updated_at: "2026-12-27T14:10:10.100001+00:00",
      settings: { newlauncher_sync: { ...BASE_CONFIG, shared_secret_enc: encrypted } },
    });

    let capturedBody = "";
    let capturedHeaders: Record<string, string> = {};
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({ success: true, data: { customer_id: "nl-created-99" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await syncLeadToNewLauncher({
      organizationId: ORG_ID,
      leadId: "ld-out",
      event: "lead.created",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });

    expect(res).toMatchObject({ sent: true, status: 200, customer_id: "nl-created-99" });
    expect(capturedHeaders[SYNC_HEADER_ORIGIN]).toBe("crm");
    expect(capturedHeaders[SYNC_HEADER_DELIVERY]).toBeTruthy();
    expect(capturedHeaders[SYNC_HEADER_TIMESTAMP]).toBeTruthy();
    expect(capturedHeaders[SYNC_HEADER_SIGNATURE]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);

    // Verifica assinatura usando a mesma função canônica do receptor
    const sigCheck = verifySyncSignature(SHARED_SECRET, capturedHeaders, capturedBody);
    expect(sigCheck.ok).toBe(true);

    // lock_tv_on_cancel nasce false por padrão
    const parsed = JSON.parse(capturedBody) as { options: { lock_tv_on_cancel: boolean } };
    expect(parsed.options.lock_tv_on_cancel).toBe(false);

    // Persistiu customer_id e hash no lead
    const updatedCf = db.tables.crm_leads![0]!.custom_fields as Record<string, unknown>;
    expect(updatedCf.newlauncher_customer_id).toBe("nl-created-99");
    expect(updatedCf.newlauncher_sync_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("pushAllPipelineLeadsToNewLauncher respeita filtro only_linked vs all", async () => {
    const db = createFakeAdminDb({
      organizations: [],
      contacts: [],
      crm_stages: STAGES,
      crm_leads: [
        {
          id: "ld-vinculado",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: null,
          title: "Com Launcher",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: { newlauncher_customer_id: "nl-1", newlauncher_launcher_ativo: true },
        },
        {
          id: "ld-so-tv",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: null,
          title: "Só TV TopFlix",
          status: "open",
          tags: ["topflix"],
          custom_fields: { conta_login: "so_tv_01" },
        },
      ],
    });

    const encrypted = await encryptNewLauncherSecret(db.client, SHARED_SECRET);
    db.tables.organizations!.push({
      id: ORG_ID,
      updated_at: "2026-12-27T14:10:10.100001+00:00",
      settings: { newlauncher_sync: { ...BASE_CONFIG, shared_secret_enc: encrypted } },
    });

    const sentCounts: number[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { leads: Array<{ crm_lead_id: string }> };
      sentCounts.push(parsed.leads.length);
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            results: parsed.leads.map((l, idx) => ({
              crm_lead_id: l.crm_lead_id,
              customer_id: `nl-batch-${idx + 1}`,
            })),
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const onlyLinked = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
      mode: "only_linked",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });
    expect(onlyLinked).toMatchObject({ ok: true, mode: "only_linked", total_in_pipeline: 2, selected: 1, synced: 1 });
    expect(sentCounts[0]).toBe(1);

    const allRes = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
      mode: "all",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });
    expect(allRes).toMatchObject({ ok: true, mode: "all", total_in_pipeline: 2, selected: 2, synced: 2 });
    expect(sentCounts[1]).toBe(2);
  });

  it("envia nome limpo para a TV Box (prioriza titular_casa_1 / contato e remove sufixo '· login' do título)", async () => {
    const db = createFakeAdminDb({
      organizations: [],
      contacts: [
        { id: "ct-clean", organization_id: ORG_ID, name: "Vanderlei Silva", phone_number: null, email: null },
      ],
      crm_stages: STAGES,
      crm_leads: [
        {
          id: "ld-com-titular",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: "ct-clean",
          title: "Vanderlei · cj7buy",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: {
            conta_login: "cj7buy",
            titular_casa_1: "Vanderlei Casa 1",
            newlauncher_customer_id: "nl-v1",
          },
        },
        {
          id: "ld-sem-contato",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: null,
          title: "Rosangela · 8rvg7h",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: {
            conta_login: "8rvg7h",
            newlauncher_customer_id: "nl-r1",
          },
        },
      ],
    });

    const encrypted = await encryptNewLauncherSecret(db.client, SHARED_SECRET);
    db.tables.organizations!.push({
      id: ORG_ID,
      updated_at: "2026-12-27T14:10:10.100001+00:00",
      settings: { newlauncher_sync: { ...BASE_CONFIG, shared_secret_enc: encrypted } },
    });

    const sentNames: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { lead?: { name?: string } };
      if (parsed.lead?.name) sentNames.push(parsed.lead.name);
      return new Response(
        JSON.stringify({ success: true, data: { customer_id: "nl-ok" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    await syncLeadToNewLauncher({
      organizationId: ORG_ID,
      leadId: "ld-com-titular",
      event: "lead.updated",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });
    await syncLeadToNewLauncher({
      organizationId: ORG_ID,
      leadId: "ld-sem-contato",
      event: "lead.updated",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });

    expect(sentNames).toEqual(["Vanderlei Casa 1", "Rosangela"]);
  });

  it("lead.paid atualiza expected_close_date, custom_fields.data_vencimento e newlauncher_sync_hash com o retorno do NewLauncher", async () => {
    const db = createFakeAdminDb({
      organizations: [],
      contacts: [
        { id: "ct-paid", organization_id: ORG_ID, name: "Fernanda", phone_number: "+5511977770000", email: "fer@example.com" },
      ],
      crm_stages: STAGES,
      crm_leads: [
        {
          id: "ld-paid",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-0-3",
          contact_id: "ct-paid",
          title: "Fernanda",
          value_cents: 4000,
          recurring_value_cents: 4000,
          expected_close_date: "2026-12-10",
          status: "won",
          tags: ["launcher-ativo"],
          custom_fields: {
            conta_login: "fer_tv",
            data_vencimento: "2026-12-10",
            newlauncher_customer_id: "nl-fer-1",
          },
        },
      ],
    });

    const encrypted = await encryptNewLauncherSecret(db.client, SHARED_SECRET);
    db.tables.organizations!.push({
      id: ORG_ID,
      updated_at: "2026-12-27T14:10:10.100001+00:00",
      settings: { newlauncher_sync: { ...BASE_CONFIG, shared_secret_enc: encrypted } },
    });

    const remoteHash = "b".repeat(64);
    let sentLeadPayload: Record<string, unknown> = {};
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { lead: Record<string, unknown> };
      sentLeadPayload = parsed.lead;
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            customer_id: "nl-fer-1",
            next_due_date: "2027-01-10",
            sync_hash: remoteHash,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const res = await syncLeadToNewLauncher({
      organizationId: ORG_ID,
      leadId: "ld-paid",
      event: "lead.paid",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });

    expect(res).toMatchObject({ sent: true, status: 200, customer_id: "nl-fer-1" });
    expect(sentLeadPayload.billing_due_day).toBe(10);

    const lead = db.tables.crm_leads![0]!;
    expect(lead.expected_close_date).toBe("2027-01-10");
    const cf = lead.custom_fields as Record<string, unknown>;
    expect(cf.data_vencimento).toBe("2027-01-10");
    expect(cf.newlauncher_sync_hash).toBe(remoteHash);
  });

  it("lead.updated e sync.batch nunca enviam lock_tv_on_cancel=true mesmo com opção ligada; lead.cancelled envia true", async () => {
    const db = createFakeAdminDb({
      organizations: [],
      contacts: [],
      crm_stages: STAGES,
      crm_leads: [
        {
          id: "ld-lock-check",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: null,
          title: "Cliente Lock",
          expected_close_date: "2026-12-25",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: {
            conta_login: "lock_tv",
            data_vencimento: "2026-12-25",
            newlauncher_customer_id: "nl-lock-1",
            newlauncher_launcher_ativo: true,
          },
        },
      ],
    });

    const encrypted = await encryptNewLauncherSecret(db.client, SHARED_SECRET);
    db.tables.organizations!.push({
      id: ORG_ID,
      updated_at: "2026-12-27T14:10:10.100001+00:00",
      settings: {
        newlauncher_sync: {
          ...BASE_CONFIG,
          lock_tv_on_cancel: true,
          shared_secret_enc: encrypted,
        },
      },
    });

    const captured: Array<{
      event: string;
      options: { lock_tv_on_cancel: boolean };
      leadOptions?: { lock_tv_on_cancel: boolean };
    }> = [];

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        event: string;
        options: { lock_tv_on_cancel: boolean };
        lead?: { options: { lock_tv_on_cancel: boolean } };
        leads?: Array<{ crm_lead_id: string; options: { lock_tv_on_cancel: boolean } }>;
      };
      captured.push({
        event: parsed.event,
        options: parsed.options,
        leadOptions: parsed.lead?.options ?? parsed.leads?.[0]?.options,
      });
      return new Response(
        JSON.stringify({
          success: true,
          data: parsed.leads
            ? { results: parsed.leads.map((l) => ({ crm_lead_id: l.crm_lead_id, customer_id: "nl-lock-1", ok: true })) }
            : { customer_id: "nl-lock-1" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    await syncLeadToNewLauncher({
      organizationId: ORG_ID,
      leadId: "ld-lock-check",
      event: "lead.updated",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });
    await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
      mode: "only_linked",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });
    await syncLeadToNewLauncher({
      organizationId: ORG_ID,
      leadId: "ld-lock-check",
      event: "lead.cancelled",
      fetchImpl: fetchMock as unknown as typeof fetch,
      admin: db.client,
    });

    expect(captured[0]).toEqual({
      event: "lead.updated",
      options: { lock_tv_on_cancel: false },
      leadOptions: { lock_tv_on_cancel: false },
    });
    expect(captured[1]).toEqual({
      event: "sync.batch",
      options: { lock_tv_on_cancel: false },
      leadOptions: { lock_tv_on_cancel: false },
    });
    expect(captured[2]).toEqual({
      event: "lead.cancelled",
      options: { lock_tv_on_cancel: true },
      leadOptions: { lock_tv_on_cancel: true },
    });
  });

  it("sync.batch contabiliza falhas por ok=false, action=error e data.failed; syncContactLeadsToNewLauncher inclui status won", async () => {
    const db = createFakeAdminDb({
      organizations: [],
      contacts: [
        { id: "ct-won", organization_id: ORG_ID, name: "Cliente Won", phone_number: "+5511944443333", email: null },
      ],
      crm_stages: STAGES,
      crm_leads: [
        {
          id: "ld-b1",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: "ct-won",
          title: "Lead Won",
          status: "won",
          tags: ["launcher-ativo"],
          custom_fields: { newlauncher_customer_id: "nl-b1", newlauncher_launcher_ativo: true },
        },
        {
          id: "ld-b2",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: null,
          title: "Lead Falho 1",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: { newlauncher_customer_id: "nl-b2", newlauncher_launcher_ativo: true },
        },
        {
          id: "ld-b3",
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: null,
          title: "Lead Falho 2",
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: { newlauncher_customer_id: "nl-b3", newlauncher_launcher_ativo: true },
        },
      ],
    });

    const encrypted = await encryptNewLauncherSecret(db.client, SHARED_SECRET);
    db.tables.organizations!.push({
      id: ORG_ID,
      updated_at: "2026-12-27T14:10:10.100001+00:00",
      settings: { newlauncher_sync: { ...BASE_CONFIG, shared_secret_enc: encrypted } },
    });

    const batchFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            failed: 3,
            results: [
              { crm_lead_id: "ld-b1", customer_id: "nl-b1", ok: true },
              { crm_lead_id: "ld-b2", ok: false },
              { crm_lead_id: "ld-b3", action: "error" },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const batchRes = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
      mode: "only_linked",
      fetchImpl: batchFetch as unknown as typeof fetch,
      admin: db.client,
    });
    expect(batchRes.ok).toBe(false);
    expect(batchRes.synced).toBe(1);
    expect(batchRes.failed).toBe(2);
    expect(batchRes.synced + batchRes.failed).toBe(batchRes.selected);
    expect(batchRes.errors.some((msg) => msg.includes("divergência no total failed"))).toBe(true);

    // Edição de contato sincroniza lead com status "won"
    db.tables.contacts![0]!.name = "Cliente Won Editado";
    const contactSyncSent: string[] = [];
    const contactFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as { lead?: { crm_lead_id?: string } };
      if (parsed.lead?.crm_lead_id) contactSyncSent.push(parsed.lead.crm_lead_id);
      return new Response(JSON.stringify({ success: true, data: { customer_id: "nl-b1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await syncContactLeadsToNewLauncher(ORG_ID, "ct-won", {
      fetchImpl: contactFetch as unknown as typeof fetch,
      admin: db.client,
    });
    expect(contactSyncSent).toEqual(["ld-b1"]);
  });

  async function baseSaida(n: number, falha?: "erro" | "sem_linha" | "excecao") {
    const db = createFakeAdminDb(
      {
        organizations: [],
        contacts: [],
        crm_stages: STAGES,
        crm_leads: Array.from({ length: n }, (_, indice) => ({
          id: `ld-${indice + 1}`,
          organization_id: ORG_ID,
          pipeline_id: PIPE_ID,
          stage_id: "st-16+",
          contact_id: null,
          title: `Contato fictício ${indice + 1}`,
          status: "open",
          tags: ["launcher-ativo"],
          custom_fields: { newlauncher_launcher_ativo: true },
        })),
      },
      falha,
    );
    const encrypted = await encryptNewLauncherSecret(db.client, SHARED_SECRET);
    db.tables.organizations!.push({
      id: ORG_ID,
      updated_at: "2026-12-27T14:10:10.100001+00:00",
      settings: { newlauncher_sync: { ...BASE_CONFIG, shared_secret_enc: encrypted } },
    });
    return db;
  }

  const aceito = (id: string) => ({
    crm_lead_id: id,
    action: "updated",
    customer_id: `cliente-${id}`,
    newlauncher_customer_id: `cliente-${id}`,
  });
  const responder = (retorno: unknown) =>
    vi.fn(async () => new Response(JSON.stringify(retorno), { status: 200 }));

  it.each([
    ["lead.paid", "503"],
    ["lead.paid", "429"],
    ["lead.paid", "timeout"],
    ["lead.cancelled", "503"],
    ["lead.cancelled", "429"],
    ["lead.cancelled", "timeout"],
  ] as const)("não repete %s sem recibo após %s", async (event, falha) => {
    const db = await baseSaida(1);
    const aplicados: string[] = [];
    const remoto = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as { event: string; lead: { crm_lead_id: string } };
      aplicados.push(`${payload.event}:${payload.lead.crm_lead_id}`);
      if (aplicados.length > 1) return new Response(JSON.stringify({ data: aceito("ld-1") }));
      if (falha === "timeout") throw new DOMException("tempo excedido", "AbortError");
      return new Response("", { status: Number(falha) });
    });
    const r = await syncLeadToNewLauncher({
      organizationId: ORG_ID, leadId: "ld-1", event, admin: db.client, fetchImpl: remoto,
    });
    expect(aplicados).toEqual([`${event}:ld-1`]);
    expect(r).toMatchObject({ sent: false, reason: "delivery_uncertain" });
    expect(r.error).toContain("antes de reenviar");
    expect(r.remote_accepted).toBeUndefined();
    expect((db.tables.crm_leads![0]!.custom_fields as Row).newlauncher_sync_hash).toBeUndefined();
    expect((db.tables.organizations![0]!.settings as { newlauncher_sync: Row }).newlauncher_sync)
      .toMatchObject({ last_sync_status: "error", last_sync_error: r.error });
  });

  it("não atribui a uma nova assinatura um recibo de pagamento sem referência ao lead", async () => {
    const db = await baseSaida(1);
    const remoto = responder({ success: true, data: { action: "updated", customer_id: "sem-referencia" } });
    const r = await syncLeadToNewLauncher({
      organizationId: ORG_ID, leadId: "ld-1", event: "lead.paid", admin: db.client, fetchImpl: remoto,
    });
    expect(remoto).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ sent: false, reason: "delivery_uncertain" });
    expect((db.tables.crm_leads![0]!.custom_fields as Row).newlauncher_customer_id).toBeUndefined();
  });

  it("confirma o pagamento com o recibo do próprio lead e preserva a recusa 422", async () => {
    const db = await baseSaida(1);
    const recusa = vi.fn(async () => new Response("", { status: 422 }));
    const recusado = await syncLeadToNewLauncher({
      organizationId: ORG_ID, leadId: "ld-1", event: "lead.paid", admin: db.client, fetchImpl: recusa,
    });
    expect(recusado).toMatchObject({ sent: false, status: 422, error: "HTTP 422" });
    expect(recusa).toHaveBeenCalledTimes(1);
    const remoto = responder({ success: true, data: aceito("ld-1") });
    const recebido = await syncLeadToNewLauncher({
      organizationId: ORG_ID, leadId: "ld-1", event: "lead.paid", admin: db.client, fetchImpl: remoto,
    });
    expect(remoto).toHaveBeenCalledTimes(1);
    expect(recebido).toMatchObject({ sent: true, customer_id: "cliente-ld-1" });
  });

  it("mantém a retentativa de atualização de dados protegida pelo hash no destinatário", async () => {
    const db = await baseSaida(1);
    const remoto = responder({ data: aceito("ld-1") });
    remoto.mockResolvedValueOnce(new Response("", { status: 503 }));
    const r = await syncLeadToNewLauncher({
      organizationId: ORG_ID, leadId: "ld-1", event: "lead.updated", admin: db.client, fetchImpl: remoto,
    });
    expect(remoto).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ sent: true, customer_id: "cliente-ld-1" });
  });

  const ping = {
    event: "sync.ping",
    pong: true,
    tenant_slug: BASE_CONFIG.tenant_slug,
    enabled: true,
    sync_inbound: true,
  };
  it.each([
    ["ping confirmado", { success: true, data: ping }, true],
    ["revendedor diferente", { ...ping, tenant_slug: "outro" }, false],
    ["corpo vazio", null, false],
    ["recusa", { success: false, data: ping }, false],
    ["evento inesperado", { ...ping, event: "sync.batch" }, false],
    ["sem confirmação", { ...ping, pong: false }, false],
    ["sem indicação de entrada", { ...ping, sync_inbound: null }, false],
  ] as const)("verifica o contrato do ping com %s", async (_, body, ok) => {
    const db = await baseSaida(0);
    const resultado = await testNewLauncherConnection(ORG_ID, {
      admin: db.client,
      fetchImpl: responder(body),
    });
    expect(resultado).toMatchObject({ ok, status: 200 });
    expect((db.tables.organizations![0]!.settings as Row).newlauncher_sync).toMatchObject({
      last_sync_status: ok ? "ok" : "error",
    });
  });

  it.each(["enabled", "sync_inbound"])(
    "avisa que o servidor respondeu mas %s está desligado",
    async (campo) => {
      const db = await baseSaida(0);
      const resultado = await testNewLauncherConnection(ORG_ID, {
        admin: db.client,
        fetchImpl: responder({ success: true, data: { ...ping, [campo]: false } }),
      });
      expect(resultado).toMatchObject({ ok: false, status: 200 });
      expect(resultado.error).toContain("Conexão confirmada. Ative");
    },
  );

  it.each([1, 2, -1])(
    "só usa o funil padrão após confirmar ausência do funil de assinaturas (falha %i)",
    async (interrupcao) => {
      const db = await baseSaida(1);
      const settings = db.tables.organizations![0]!.settings as Row;
      (settings.newlauncher_sync as Row).pipeline_id = null;
      db.tables.crm_pipelines = [
        {
          id: PIPE_ID,
          organization_id: ORG_ID,
          is_default: true,
          is_archived: false,
          slug: "outro",
        },
      ];
      db.funil.interromperEm = interrupcao;
      const remoto = responder({ data: { results: [aceito("ld-1")] } });
      const resultado = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
        mode: "all",
        admin: db.client,
        fetchImpl: remoto,
      });
      if (interrupcao > 0) {
        expect(db.funil.leituras).toBe(interrupcao);
        expect(resultado).toMatchObject({ ok: false, selected: 0, batches: 0, pipeline_id: null });
        expect(resultado.errors[0]).toContain("Falha ao consultar");
        expect(remoto).not.toHaveBeenCalled();
      } else {
        expect(resultado).toMatchObject({ ok: true, synced: 1, pipeline_id: PIPE_ID });
        expect(remoto).toHaveBeenCalledTimes(1);
      }
    },
  );

  it.each([
    ["sem lista", { success: true, data: { total: 2, failed: 0 } }, 0],
    ["lista vazia", { results: [] }, 0],
    ["resposta incompleta", { results: [aceito("ld-1")] }, 1],
    ["resposta malformada", "texto sem recibo", 0],
    ["erro explícito", { ok: false, results: [aceito("ld-1")] }, 0],
    ["erro no envelope", { success: false, data: { results: [aceito("ld-1")] } }, 0],
    ["sem aceite", { results: [{ crm_lead_id: "ld-1" }] }, 0],
    ["ok sem cliente", { results: [{ crm_lead_id: "ld-1", ok: true }] }, 0],
    ["aceite malformado", { results: [{ ...aceito("ld-1"), ok: "false" }] }, 0],
    [
      "clientes contraditórios",
      { results: [{ ...aceito("ld-1"), newlauncher_customer_id: "outro" }] },
      0,
    ],
    ["sem ID", { results: [null, { ok: true }, aceito("ld-1")] }, 1],
    ["ID desconhecido", { results: [aceito("ld-1"), aceito("ld-2"), aceito("estranho")] }, 2],
    [
      "ID duplicado conflitante",
      { results: [aceito("ld-1"), { crm_lead_id: "ld-1", ok: false }] },
      0,
    ],
    ["contagem incompatível", { results: [aceito("ld-1"), aceito("ld-2")], total: 3 }, 2],
  ] as const)(
    "contabiliza por pessoa e aponta inconsistência de lote com %s",
    async (_, body, confirmados) => {
      const db = await baseSaida(2);
      const resultado = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
        mode: "all",
        admin: db.client,
        fetchImpl: responder(body),
      });
      expect(resultado).toMatchObject({
        ok: false,
        selected: 2,
        synced: confirmados,
        failed: 2 - confirmados,
      });
      expect(resultado.errors.length).toBeGreaterThan(0);
      expect(
        db.tables.crm_leads!.filter((row) => (row.custom_fields as Row).newlauncher_sync_hash),
      ).toHaveLength(confirmados);
      expect((db.tables.organizations![0]!.settings as Row).newlauncher_sync).toMatchObject({
        last_sync_status: "error",
      });
    },
  );

  it("reconcilia pela identidade, mesmo em ordem invertida e com ação unchanged", async () => {
    const db = await baseSaida(2);
    const resultado = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
      mode: "all",
      admin: db.client,
      fetchImpl: responder({
        success: true,
        data: {
          event: "sync.batch",
          total: 2,
          created: 0,
          updated: 1,
          unchanged: 1,
          failed: 0,
          results: [{ ...aceito("ld-2"), action: "unchanged" }, aceito("ld-1")],
        },
      }),
    });
    expect(resultado).toMatchObject({ ok: true, synced: 2, failed: 0, errors: [] });
    for (const lead of db.tables.crm_leads!) {
      expect((lead.custom_fields as Row).newlauncher_customer_id).toBe(`cliente-${lead.id}`);
    }
  });

  it.each(["erro", "sem_linha", "excecao"] as const)(
    "distingue aceite remoto e %s local no lote e envio único",
    async (falha) => {
      const db = await baseSaida(1, falha);
      const remoto = responder({ success: true, data: aceito("ld-1") });
      const individual = await syncLeadToNewLauncher({
        organizationId: ORG_ID,
        leadId: "ld-1",
        event: "lead.updated",
        admin: db.client,
        fetchImpl: remoto,
      });
      expect(individual).toMatchObject({
        sent: false,
        remote_accepted: true,
        reason: "local_write_failed",
        customer_id: "cliente-ld-1",
      });
      expect(remoto).toHaveBeenCalledTimes(1);
      const lote = responder({ data: { results: [aceito("ld-1")], total: 1, failed: 0 } });
      const resultado = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
        mode: "all",
        admin: db.client,
        fetchImpl: lote,
      });
      expect(lote).toHaveBeenCalledTimes(1);
      expect(resultado).toMatchObject({
        ok: false,
        selected: 1,
        synced: 0,
        failed: 1,
        reconciliation_failed: 1,
      });
      expect(resultado.errors[0]).toContain("antes de reenviar");
      expect(resultado.errors).toHaveLength(1);
      expect((db.tables.crm_leads![0]!.custom_fields as Row).newlauncher_sync_hash).toBeUndefined();
    },
  );

  it.each([
    ["ID divergente", { success: true, data: aceito("outro") }],
    ["ID nulo", { success: true, data: { ...aceito("ld-1"), crm_lead_id: null } }],
    ["recusa", { success: false, data: aceito("ld-1") }],
    ["resposta vazia", null],
    ["ok sem cliente", { ok: true }],
  ] as const)("recusa um 2xx individual com %s", async (_, body) => {
    const db = await baseSaida(1);
    const resultado = await syncLeadToNewLauncher({
      organizationId: ORG_ID,
      leadId: "ld-1",
      event: "lead.paid",
      admin: db.client,
      fetchImpl: responder(body),
    });
    expect(resultado.sent).toBe(false);
    expect((db.tables.crm_leads![0]!.custom_fields as Row).newlauncher_sync_hash).toBeUndefined();
  });

  it("preserva 50 confirmações e identifica a falha do segundo lote", async () => {
    const db = await baseSaida(51);
    const tamanhos: number[] = [];
    const remoto = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const { leads } = JSON.parse(String(init?.body)) as { leads: Array<{ crm_lead_id: string }> };
      tamanhos.push(leads.length);
      if (tamanhos.length === 2) return new Response("falha", { status: 422 });
      return new Response(
        JSON.stringify({ data: { results: leads.map((l) => aceito(l.crm_lead_id)) } }),
      );
    });
    const resultado = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
      mode: "all",
      admin: db.client,
      fetchImpl: remoto,
    });
    expect(tamanhos).toEqual([50, 1]);
    expect(resultado).toMatchObject({ ok: false, selected: 51, synced: 50, failed: 1, batches: 2 });
    const ultimos = db.tables.crm_leads!.filter(
      (row) => !(row.custom_fields as Row).newlauncher_sync_hash,
    );
    expect(ultimos.map((row) => row.id)).toEqual(["ld-9"]);
  });

  it("percorre páginas com data empatada antes de enviar e preserva o escopo da seleção", async () => {
    const db = await baseSaida(502);
    db.pagina.teto = 47;
    db.tables.crm_leads![0]!.organization_id = "outra-empresa";
    db.tables.crm_leads![1]!.pipeline_id = "outro-funil";
    for (const lead of db.tables.crm_leads!) lead.created_at = "2026-12-07";
    const enviados: string[] = [];
    const remoto = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const { leads } = JSON.parse(String(init?.body)) as { leads: Array<{ crm_lead_id: string }> };
      enviados.push(...leads.map((item) => item.crm_lead_id));
      return new Response(
        JSON.stringify({ data: { results: leads.map((l) => aceito(l.crm_lead_id)) } }),
      );
    });
    const resultado = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
      mode: "all",
      admin: db.client,
      fetchImpl: remoto,
    });
    expect(resultado).toMatchObject({
      ok: true,
      total_in_pipeline: 500,
      selected: 500,
      synced: 500,
      failed: 0,
      batches: 10,
    });
    expect(enviados).toEqual(
      db.tables
        .crm_leads!.slice(2)
        .map((lead) => lead.id)
        .sort(),
    );
    const leituras = db.leituras.filter((item) => item.tabela === "crm_leads");
    expect(leituras).toHaveLength(11);
    expect(leituras[1]).toEqual({
      tabela: "crm_leads",
      inicio: 47,
      fim: 546,
      ordem: ["created_at", "id"],
    });
  });

  it("não inicia o envio com seleção interrompida em página posterior", async () => {
    const db = await baseSaida(501);
    db.pagina.interromperEm = 500;
    const remoto = responder({});
    const resultado = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
      mode: "all",
      admin: db.client,
      fetchImpl: remoto,
    });
    expect(resultado).toMatchObject({ ok: false, batches: 0, synced: 0 });
    expect(resultado.errors[0]).toContain("todos os registros");
    expect(remoto).not.toHaveBeenCalled();
  });

  it.each(["contact_id", "stage_id"])(
    "não envia lote com %s ausente no cadastro",
    async (chave) => {
      const db = await baseSaida(1);
      db.tables.crm_leads![0]![chave] = "ausente";
      const remoto = responder({});
      const resultado = await pushAllPipelineLeadsToNewLauncher(ORG_ID, {
        mode: "all",
        admin: db.client,
        fetchImpl: remoto,
      });
      expect(resultado).toMatchObject({ ok: false, failed: 1, selected: 1, batches: 0 });
      expect(remoto).not.toHaveBeenCalled();
    },
  );
});
