import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HandlerCtx } from "@/lib/api/handlers/types";
vi.mock("@/lib/newlauncher/sync-outbound", () => ({
  syncLeadToNewLauncher: vi.fn(async () => undefined),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/leads/activity-emitter", () => ({
  emitLeadActivity: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/leads/activity-write-failure", () => ({
  registraFalhaDeAtividade: vi.fn(async () => undefined),
}));

import { encerraDemanda } from "./encerramento";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const PIPELINE = "33333333-3333-4333-8333-333333333333";
const LEAD = "44444444-4444-4444-8444-444444444444";
const OPEN_STAGE = "55555555-5555-4555-8555-555555555555";
const WON_STAGE = "66666666-6666-4666-8666-666666666666";
const LOST_STAGE = "77777777-7777-4777-8777-777777777777";

const ctx: HandlerCtx = {
  organization_id: ORG,
  actor: { type: "user", id: "88888888-8888-4888-8888-888888888888" },
  requestId: "99999999-9999-4999-8999-999999999999",
};

type Row = Record<string, unknown>;

function makeDb({
  leads = [],
  stages = [],
  pipelines = [],
  updateError,
  beforeUpdate,
}: {
  beforeUpdate?: () => void;
  leads?: Row[];
  stages?: Row[];
  /** Linhas de `crm_pipelines` — é de lá que vem o `settings` do funil (#1536). */
  pipelines?: Row[];
  /** Simula o `error` que o Postgres devolveria no UPDATE de `crm_leads`. */
  updateError?: { code?: string; message?: string };
} = {}) {
  const tables: Record<string, Row[]> = {
    crm_leads: leads,
    crm_stages: stages,
    crm_pipelines: pipelines,
    crm_lead_activities: [],
  };
  const updates: Row[] = [];
  const rpcs: string[] = [];

  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const orders: Array<[string, boolean]> = [];
    let limit: number | undefined;
    let patch: Row | undefined;
    let operation: "select" | "update" | "insert" = "select";
    let insertRow: Row | undefined;
    let contar = false;

    const builder = {
      select: (_campos: string, opts?: { count?: string; head?: boolean }) => {
        contar = opts?.count === "exact" && opts.head === true;
        return builder;
      },
      update: (value: Row) => {
        operation = "update";
        patch = value;
        updates.push(value);
        return builder;
      },
      insert: (value: Row) => {
        operation = "insert";
        insertRow = value;
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push([column, value]);
        return builder;
      },
      order: (column: string, options?: { ascending?: boolean }) => {
        orders.push([column, options?.ascending ?? true]);
        return builder;
      },
      limit: (value: number) => {
        limit = value;
        return builder;
      },
      maybeSingle: async () => {
        const rows = [...(tables[table] ?? [])]
          .filter((row) => filters.every(([column, value]) => row[column] === value))
          .sort((a, b) => {
            for (const [column, ascending] of orders) {
              const diff = Number(a[column] ?? 0) - Number(b[column] ?? 0);
              if (diff !== 0) return ascending ? diff : -diff;
            }
            return 0;
          })
          .slice(0, limit);
        return { data: rows[0] ?? null, error: null };
      },
      then: async (resolve: (value: unknown) => unknown) => {
        if (contar) {
          const count = (tables[table] ?? []).filter((row) =>
            filters.every(([column, value]) => row[column] === value),
          ).length;
          return resolve({ data: null, error: null, count });
        }
        const alteradas: Row[] = [];
        if (operation === "update") {
          beforeUpdate?.();
          if (table === "crm_leads" && updateError) {
            return resolve({ data: null, error: updateError });
          }
          const rows = tables[table] ?? [];
          for (const row of rows) {
            if (filters.every(([column, value]) => row[column] === value)) {
              Object.assign(row, patch);
              alteradas.push(row);
              const stage = stages.find((candidate) => candidate.id === row.stage_id);
              if (stage?.is_won === true) {
                row.status = "won";
                row.closed_at ??= "2026-08-20T00:00:00.000Z";
              } else if (stage?.is_lost === true) {
                row.status = "lost";
                row.closed_at ??= "2026-08-20T00:00:00.000Z";
              }
            }
          }
        } else if (operation === "insert" && insertRow) {
          (tables[table] ??= []).push(insertRow);
        }
        return resolve({ data: operation === "update" ? alteradas : null, error: null });
      },
    };

    return builder;
  }

  return {
    client: { from, rpc: async (name: string, args: Row) => {
      rpcs.push(name);
      if (name !== "fn_crm_ganho_por_recebimento") return { error: null };
      if (!args.p_receipt || !args.p_entry || !args.p_endpoint) throw new Error("Recebimento ausente");
      const filtros = JSON.stringify(args.p_settings);
      const funil = pipelines.find((p) => p.id === args.p_pipeline && p.organization_id === args.p_org);
      const edicao = from("crm_leads").update({
        stage_id: args.p_stage, position_in_stage: args.p_position, value_cents: args.p_amount,
        won_reason: "Pagamento confirmado automaticamente",
      }).eq("id", args.p_lead).eq("organization_id", args.p_org).eq("updated_at", args.p_version)
        .eq("contact_id", args.p_contact).eq("pipeline_id", args.p_pipeline)
        .eq("status", "open").eq("currency", args.p_currency);
      if (!funil || JSON.stringify(funil.settings) !== filtros) return { data: null, error: null };
      return edicao.then((valor) => {
        const r = valor as { data: Row[] | null; error: unknown };
        return { data: r.data?.[0] ?? null, error: r.error };
      });
    } },
    tables,
    updates,
    rpcs,
  };
}

function baseLead(overrides: Row = {}): Row {
  return {
    id: LEAD,
    organization_id: ORG,
    pipeline_id: PIPELINE,
    stage_id: OPEN_STAGE,
    status: "open",
    position_in_stage: 1000,
    contact_id: null,
    closed_at: null,
    lost_reason: null,
    value_cents: 1000,
    currency: "BRL",
    ...overrides,
  };
}

function baseStages(overrides: Row = {}) {
  return [
    { id: OPEN_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: false, is_lost: false, is_archived: false, position: 1, name: "Aberto" },
    { id: WON_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: true, is_lost: false, is_archived: false, position: 2, name: "Pago", ...overrides },
    { id: LOST_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: false, is_lost: true, is_archived: false, position: 3, name: "Perdido" },
  ];
}

describe("encerraDemanda", () => {
  beforeEach(() => vi.clearAllMocks());

  it("retorna lost_reason_required antes de consultar o banco", async () => {
    const db = makeDb();

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "lost", motivo: "  " }),
    ).rejects.toMatchObject({ code: "validation_failed", status: 422 });
    expect(db.updates).toEqual([]);
    expect(db.rpcs).toEqual([]);
  });

  it("não usa stage terminal arquivado", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages({ is_archived: true }),
    });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" }),
    ).rejects.toMatchObject({ code: "pipeline_no_won_stage", status: 422 });
    expect(db.updates).toEqual([]);
  });

  // O `.order("position")` da consulta não tinha guarda: sabotado sozinho, os
  // sete casos ficavam verdes. Um funil com DUAS etapas de ganho é comum de
  // verdade — "Pago" e "Pago parcial", "Fechado" e "Fechado com desconto" —, e
  // sem ordem determinística o Postgres devolve qualquer uma das duas, o que faz
  // o MESMO negócio cair em etapas diferentes entre uma execução e a seguinte.
  // As etapas entram aqui na ordem INVERSA da posição de propósito: sem o
  // `.order`, o dublê preserva a ordem de inserção e a asserção pega a errada.
  it("entre duas etapas de ganho, escolhe a de menor posição — e não a primeira que o banco devolver", async () => {
    const SEGUNDA_GANHO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const db = makeDb({
      leads: [baseLead()],
      stages: [
        { id: OPEN_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: false, is_lost: false, is_archived: false, position: 1, name: "Aberto" },
        { id: SEGUNDA_GANHO, organization_id: ORG, pipeline_id: PIPELINE, is_won: true, is_lost: false, is_archived: false, position: 9, name: "Pago parcial" },
        { id: WON_STAGE, organization_id: ORG, pipeline_id: PIPELINE, is_won: true, is_lost: false, is_archived: false, position: 2, name: "Pago" },
      ],
    });

    await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(db.updates[0]).toMatchObject({ stage_id: WON_STAGE });
  });

  it("entra no TOPO da stage (#3461), preserva a fonte única de evento e fecha como ganho", async () => {
    // Dois já ganhos, o de MENOR posição no fim da lista: o encerrado entra um
    // passo acima do primeiro da coluna (2000 − 1000), nunca abaixo do último.
    const db = makeDb({
      leads: [
        baseLead(),
        baseLead({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", stage_id: WON_STAGE, position_in_stage: 4000, status: "won" }),
        baseLead({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", stage_id: WON_STAGE, position_in_stage: 2000, status: "won" }),
      ],
      stages: baseStages(),
    });

    const result = await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(result.lead).toMatchObject({ status: "won", stage_id: WON_STAGE, position_in_stage: 1000 });
    expect(db.updates[0]).toMatchObject({ stage_id: WON_STAGE, position_in_stage: 1000 });
    expect(db.rpcs).toEqual([]);
  });

  it("não alcança lead de outra organização", async () => {
    const db = makeDb({
      leads: [baseLead({ organization_id: OTHER_ORG })],
      stages: baseStages(),
    });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
    expect(db.updates).toEqual([]);
  });

  it("é idempotente quando o lead já está ganho", async () => {
    const lead = baseLead({ status: "won", stage_id: WON_STAGE, closed_at: "2026-08-19T00:00:00.000Z" });
    const db = makeDb({ leads: [lead], stages: baseStages() });

    const result = await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });

    expect(result).toMatchObject({ jaEstava: true, lead });
    expect(db.updates).toEqual([]);
    expect(db.rpcs).toEqual([]);
  });

  // BUG REPRODUZIDO (crm.fabrasoftware.com.br): a recusa de
  // `fn_validate_lost_reason_required` (22023 `lost_reason_invalid`) chegava
  // como 500 `internal_error` com o texto cru do Postgres — `/lose` e `/win`
  // eram os únicos dois caminhos que não aplicavam a "rede de segurança" (#917)
  // que `move`, `bulk` e `clone` já usam via `recusaDeMotivoDaPerdaPeloBanco`.
  it("traduz a recusa do banco por motivo fora do vocabulário em 422 lost_reason_invalid, não 500", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      updateError: { code: "22023", message: "lost_reason_invalid: Lead optou em outra solução" },
    });

    await expect(
      encerraDemanda(db.client as never, ctx, {
        leadId: LEAD,
        desfecho: "lost",
        motivo: "Lead optou em outra solução",
      }),
    ).rejects.toMatchObject({ code: "lost_reason_invalid", status: 422 });
  });

  // ── CAMPOS OBRIGATÓRIOS E MOTIVO DE GANHO (issue #1536) ────────────────────
  //
  // O caminho 3 dos SEIS (o botão ganhar/perder — e com ele `/win`, `/lose`,
  // `crm_close_demand` e o fecho da ação, que todos passam por esta função).
  const FUNIL_EXIGENTE = [
    {
      id: PIPELINE,
      organization_id: ORG,
      settings: {
        won_reason_required: true,
        won_reasons: ["Renovação"],
        fields: [
          {
            key: "concorrente",
            label: "Concorrente",
            type: "text",
            obrigatorio_em: { ao_perder: true },
          },
        ],
      },
    },
  ];

  it("fecho como PERDIDO sem o campo exigido: 422 required_fields_missing e nenhum update", async () => {
    const db = makeDb({
      leads: [baseLead({ custom_fields: {} })],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    await expect(
      encerraDemanda(db.client as never, ctx, {
        leadId: LEAD,
        desfecho: "lost",
        motivo: "price",
      }),
    ).rejects.toMatchObject({
      code: "required_fields_missing",
      status: 422,
      details: { faltando: [{ chave: "concorrente", rotulo: "Concorrente" }] },
    });
    expect(db.updates).toEqual([]);
  });

  it("mesmo fecho com o campo preenchido passa (controle negativo do anterior)", async () => {
    const db = makeDb({
      leads: [baseLead({ custom_fields: { concorrente: "ACME" } })],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    const result = await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "lost",
      motivo: "price",
    });
    expect(result.lead).toMatchObject({ status: "lost" });
    expect(db.updates[0]).toMatchObject({ lost_reason: "price" });
  });

  it("ganho com motivo exigido ausente: o `won_reason` é o faltando do MESMO contrato", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" }),
    ).rejects.toMatchObject({
      code: "required_fields_missing",
      status: 422,
      details: { faltando: [{ chave: "won_reason", rotulo: "Motivo do ganho" }] },
    });
    expect(db.updates).toEqual([]);
  });

  it("ganho com o motivo exigido: grava won_reason NA MESMA escrita que fecha", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    const result = await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "won",
      motivo: "Renovação",
    });

    expect(result.lead).toMatchObject({ status: "won", won_reason: "Renovação" });
    expect(db.updates[0]).toMatchObject({ won_reason: "Renovação", stage_id: WON_STAGE });
  });

  it("motivo de ganho fora da lista do funil: 422 won_reason_invalid antes do update", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      pipelines: FUNIL_EXIGENTE,
    });

    await expect(
      encerraDemanda(db.client as never, ctx, {
        leadId: LEAD,
        desfecho: "won",
        motivo: "Mentira comercial",
      }),
    ).rejects.toMatchObject({ code: "won_reason_invalid", status: 422 });
    expect(db.updates).toEqual([]);
  });

  it("ganho SEM exigência e sem lista segue como hoje: fecha sem motivo nenhum (critério 3)", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      pipelines: [{ id: PIPELINE, organization_id: ORG, settings: {} }],
    });

    const result = await encerraDemanda(db.client as never, ctx, {
      leadId: LEAD,
      desfecho: "won",
    });
    expect(result.lead).toMatchObject({ status: "won" });
    expect(db.updates[0]).not.toHaveProperty("won_reason");
  });

  it("mantém 500 internal_error para um erro de banco que não é sobre o motivo da perda", async () => {
    const db = makeDb({
      leads: [baseLead()],
      stages: baseStages(),
      updateError: { code: "53300", message: "too many connections" },
    });

    await expect(
      encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "lost", motivo: "price" }),
    ).rejects.toMatchObject({ code: "internal_error", status: 500 });
  });
});

describe("conferência do ganho por webhook de pagamento", () => {
  const autor: HandlerCtx = { ...ctx, actor: { type: "webhook_source", id: "fonte-teste" } };
  const versao = "2026-04-10T00:00:00Z";
  const pagamento = {
    reciboId: "recibo", lancamentoId: "lancamento",
    contatoId: "cliente", funilId: PIPELINE, etapaId: WON_STAGE, versao, valor: 1000, moeda: "BRL",
  };
  const entrada = {
    leadId: LEAD, desfecho: "won" as const, motivo: "Pagamento confirmado automaticamente",
    conferenciaPagamento: pagamento,
  };
  const negocio = (mudancas: Row = {}) =>
    baseLead({ updated_at: versao, contact_id: "cliente", ...mudancas });
  const funil = { id: PIPELINE, organization_id: ORG, is_archived: false, settings: {} };

  it("interrompe o ganho se o funil passou a abrir comanda depois da identificação", async () => {
    const lead = negocio({ value_cents: 0 });
    const db = makeDb({
      leads: [lead], stages: baseStages(),
      pipelines: [{ ...funil, settings: { comanda_no_ganho: true } }],
    });
    await expect(encerraDemanda(db.client as never, autor, entrada)).rejects.toMatchObject({ status: 409 });
    expect(db.updates).toHaveLength(0);
    expect(lead).toMatchObject({ status: "open", stage_id: OPEN_STAGE, value_cents: 0 });
  });

  it("interrompe o ganho se uma comanda já estiver vinculada na hora de fechar", async () => {
    const lead = negocio();
    const db = makeDb({ leads: [lead], stages: baseStages(), pipelines: [funil] });
    db.tables.crm_lead_links = [{
      organization_id: ORG, lead_id: LEAD, target_kind: "order", link_kind: "comanda_no_ganho",
    }];
    await expect(encerraDemanda(db.client as never, autor, entrada)).rejects.toMatchObject({ status: 409 });
    expect(db.updates).toHaveLength(0);
    expect(lead.status).toBe("open");
  });

  it.each([false, "true", 1])("respeita a regra booleana do consumidor para %j", async (opcao) => {
    const db = makeDb({
      leads: [negocio()], stages: baseStages(),
      pipelines: [{ ...funil, settings: { comanda_no_ganho: opcao } }],
    });
    const result = await encerraDemanda(db.client as never, autor, entrada);
    expect(result.lead).toMatchObject({ status: "won", stage_id: WON_STAGE });
  });

  it("preserva o ganho manual normal nos funis que abrem comanda", async () => {
    const db = makeDb({
      leads: [negocio()], stages: baseStages(),
      pipelines: [{ ...funil, settings: { comanda_no_ganho: true } }],
    });
    const result = await encerraDemanda(db.client as never, ctx, { leadId: LEAD, desfecho: "won" });
    expect(result.lead).toMatchObject({ status: "won", stage_id: WON_STAGE });
    expect(db.updates).toHaveLength(1);
  });

  it("honra a etapa de ganho configurada e preenche o valor vazio no mesmo UPDATE", async () => {
    const db = makeDb({
      leads: [negocio({ value_cents: 0 })],
      stages: [...baseStages(), { ...baseStages()[1], id: "outra", position: 0 }],
      pipelines: [funil],
    });
    const result = await encerraDemanda(db.client as never, autor, entrada);
    expect(result.lead).toMatchObject({ status: "won", stage_id: WON_STAGE, value_cents: 1000 });
    expect(db.rpcs).toContain("fn_crm_ganho_por_recebimento");
    expect(db.updates).toEqual([expect.objectContaining({ stage_id: WON_STAGE, value_cents: 1000 })]);
  });

  it.each([
    { contact_id: "outro" }, { updated_at: "mudou" }, { pipeline_id: "outro" },
    { status: "lost" }, { status: "won" }, { value_cents: 999 },
    { value_cents: 1001 }, { currency: "USD" },
  ])("não efetiva a baixa no CRM após divergência %j", async (mudancas) => {
    const db = makeDb({ leads: [negocio(mudancas)], stages: baseStages(), pipelines: [funil] });
    await expect(encerraDemanda(db.client as never, autor, entrada)).rejects.toMatchObject({ status: 409 });
    expect(db.updates).toHaveLength(0);
  });

  it.each([
    { pipelines: [] },
    { pipelines: [{ ...funil, is_archived: true }] },
    { pipelines: [{ ...funil, organization_id: OTHER_ORG }] },
    { pipelines: [{ ...funil, settings: null }] },
  ])("não pula uma leitura inconclusiva de funil %j", async ({ pipelines }) => {
    const db = makeDb({ leads: [negocio()], stages: baseStages(), pipelines });
    await expect(encerraDemanda(db.client as never, autor, entrada)).rejects.toMatchObject({ status: 409 });
    expect(db.updates).toHaveLength(0);
  });

  it("não altera o valor nem a etapa antes de conferir o formulário da etapa configurada", async () => {
    const lead = negocio({ value_cents: null, custom_fields: {} });
    const db = makeDb({
      leads: [lead],
      stages: [...baseStages(), { ...baseStages()[1], id: "outra", position: 0 }],
      pipelines: [{ ...funil, settings: { fields: [{
        key: "origem", label: "Origem", type: "text", obrigatorio_em: { etapas: [WON_STAGE] },
      }] } }],
    });
    await expect(encerraDemanda(db.client as never, autor, entrada)).rejects.toMatchObject({
      status: 422, code: "required_fields_missing",
    });
    expect(lead).toMatchObject({ status: "open", stage_id: OPEN_STAGE, value_cents: null });
    expect(db.updates).toHaveLength(0);
  });

  it.each([{ reciboId: "" }, { lancamentoId: "" }])("não fecha sem o vínculo da baixa %j", async (ausente) => {
    const db = makeDb({ leads: [negocio()], stages: baseStages(), pipelines: [funil] });
    await expect(encerraDemanda(db.client as never, autor, {
      ...entrada, conferenciaPagamento: { ...pagamento, ...ausente },
    })).rejects.toMatchObject({ status: 409 });
    expect(db.rpcs).toEqual([]);
    expect(db.updates).toEqual([]);
  });

  it("não recua ao UPDATE direto se o banco negar a operação atômica", async () => {
    const lead = negocio();
    const db = makeDb({ leads: [lead], stages: baseStages(), pipelines: [funil] });
    vi.spyOn(db.client, "rpc").mockResolvedValue({ data: null, error: { code: "42501" } });
    await expect(encerraDemanda(db.client as never, autor, entrada)).rejects.toMatchObject({ status: 500 });
    expect(lead.status).toBe("open");
    expect(db.updates).toEqual([]);
  });

  it("recusa a troca de configuração depois da conferência em memória", async () => {
    const lead = negocio();
    const atual = { ...funil };
    const db = makeDb({ leads: [lead], stages: baseStages(), pipelines: [atual] });
    const executar = db.client.rpc;
    vi.spyOn(db.client, "rpc").mockImplementation(async (nome, args) => {
      atual.settings = { comanda_no_ganho: true };
      return executar(nome, args);
    });
    await expect(encerraDemanda(db.client as never, autor, entrada)).rejects.toMatchObject({ status: 409 });
    expect(lead.status).toBe("open");
  });

  it("recusa uma edição concorrente do cartão após a leitura dos campos", async () => {
    const lead = negocio();
    const db = makeDb({
      leads: [lead], stages: baseStages(), pipelines: [funil],
      beforeUpdate: () => { lead.updated_at = "nova versão"; },
    });
    await expect(encerraDemanda(db.client as never, autor, entrada)).rejects.toMatchObject({ status: 409 });
    expect(lead).toMatchObject({ status: "open", stage_id: OPEN_STAGE, updated_at: "nova versão" });
  });
});
