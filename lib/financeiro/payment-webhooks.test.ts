// @vitest-environment node
import { createHmac } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

type EnsaioDoGanho = {
  leadId: string;
  conferenciaPagamento: { reciboId: string; lancamentoId: string; contatoId: string };
};

const h = vi.hoisted(() => ({
  decrypt: vi.fn(),
  audit: vi.fn(async () => undefined),
  moedaDaOrganizacao: vi.fn(async () => "BRL"),
  encerraDemanda: vi.fn(async (
    db: { concluirGanho: (entrada: EnsaioDoGanho) => void }, _ctx: unknown, input: EnsaioDoGanho,
  ) => db.concluirGanho(input)),
  sendMessageHandler: vi.fn(),
  escolherSessao: vi.fn(),
  ensureConversation: vi.fn(),
}));

vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: h.decrypt,
}));
vi.mock("@/lib/audit", () => ({
  audit: h.audit,
}));
vi.mock("@/lib/catalogo/moeda-da-org", () => ({
  moedaDaOrganizacao: h.moedaDaOrganizacao,
}));
vi.mock("@/lib/leads/encerramento", () => ({
  encerraDemanda: h.encerraDemanda,
}));
vi.mock("@/lib/automation/start-conversation", () => ({
  escolherSessaoParaEnvio: h.escolherSessao,
  ensureConversation: h.ensureConversation,
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: h.sendMessageHandler,
}));

import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";
import { normalizePaymentGatewayPayload, processPaymentGatewayWebhook } from "@/lib/financeiro/payment-webhooks";
import { logger } from "@/lib/logger";

const ORG_ID = "11111111-1111-4111-8111-111111111111";
const ENDPOINT_ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";
const ENTRY_ID = "44444444-4444-4444-8444-444444444444";
const RECEIPT_ID = "55555555-5555-4555-8555-555555555555";
const SEGREDO = "segredo-super-forte-webhook-pagamento";

const LEAD_ID = "66666666-6666-4666-8666-666666666666";
const PHONE = "+447700900123";
const CONTATO = "contato-local";
const FUNIL = "77777777-7777-4777-8777-777777777777";
const GANHO = "88888888-8888-4888-8888-888888888888";
const INICIO = "99999999-9999-4999-8999-999999999999";
const CLIENTE = {
  id: CONTATO, organization_id: ORG_ID, phone_number: PHONE, email_normalized: null,
  is_blocked: false, is_anonymized: false, blocked_at: null, is_merged_into: null,
};
const NEGOCIO = {
  id: LEAD_ID, organization_id: ORG_ID, contact_id: CONTATO, value_cents: 9900,
  status: "open", pipeline_id: FUNIL, currency: "BRL", updated_at: "2026-12-10T00:00:00Z",
};
const SESSAO = "canal-local";
const CONVERSA = "conversa-local";

interface Estatistica {
  total: number;
  recibos: Set<string>;
  contagemIncompleta?: boolean;
  esperar?: (total: number) => Promise<void>;
}

interface FakeDbOpts {
  estatistica?: Estatistica;
  reciboId?: string;
  boasVindas?: boolean;
  canal?: Record<string, unknown>;
  contato?: Record<string, unknown>;
  contatos?: Record<string, unknown>[];
  negocios?: Record<string, unknown>[];
  pipeline?: string | null;
  etapa?: string | null;
  funil?: Record<string, unknown>;
  comandas?: Record<string, unknown>[];
  leituraDaComanda?: "falhou" | "sem_total";
  erroFunil?: boolean;
  erroNegocio?: boolean;
  contagemAusente?: boolean;
  semInicio?: boolean;
  erroEm?: "canal" | "contato";
  secretEncrypted?: string | null;
  orgStatus?: string | null;
  orgError?: { message: string } | null;
  isActive?: boolean;
  provider?: string;
  currency?: string;
  contaAtiva?: boolean;
  plano?: "outra" | "saída" | "inativo" | "válido";
  falha?: "leitura" | "baixa" | "sem_id" | "vínculo" | "sem_vínculo" | "resposta_perdida";
  respostaDoGanho?: "perdida" | "outro_lancamento" | "sem_evento";
  rejeicao?: "sql" | "sem_prova" | "alterada" | "unico" | "interrupcao";
  corrida?: "em_curso" | "concluída";
  historico?: boolean;
}

function makeFakeAdmin(opts: FakeDbOpts = {}) {
  const insertedTables: string[] = [];
  const endpoint = {
    id: ENDPOINT_ID,
    organization_id: ORG_ID,
    name: "PagSeguro Principal",
    gateway_provider: opts.provider ?? "pagseguro",
    secret_encrypted: opts.secretEncrypted !== undefined ? opts.secretEncrypted : "\\xc30d0407",
    account_id: ACCOUNT_ID,
    account_plan_id: opts.plano ? "plano" : null,
    pipeline_id: opts.pipeline ?? null,
    won_stage_id: opts.etapa ?? null,
    send_welcome_whatsapp: opts.boasVindas === true,
    welcome_template: opts.boasVindas ? "Bem-vindo, {{nome}}" : "",
    is_active: opts.isActive ?? true,
    events_processed: opts.estatistica?.total ?? 0,
  };

  type Row = Record<string, unknown>;
  const conta = { id: ACCOUNT_ID, currency: opts.currency ?? "BRL", is_active: opts.contaAtiva ?? true };
  const original = {
    id: ENTRY_ID, organization_id: ORG_ID, account_id: ACCOUNT_ID,
    amount_cents: 9900, currency: "BRL", direction: "in", status: "paid",
  };
  const legado = {
    id: RECEIPT_ID, organization_id: ORG_ID, gateway_provider: "pagseguro",
    external_charge_id: "chg_001", amount_cents: 9900, currency: "BRL",
    financial_entry_id: ENTRY_ID, lead_id: "lead-original", welcome_sent: true,
  };
  const db = {
    recibo: opts.historico ? { ...legado } as Row : null,
    entrada: opts.historico ? { ...original } as Row : null,
    legadoExtra: null as Row | null,
    removidos: 0,
    cadastros: [] as Row[],
    consultas: [] as { table: string; modo: string; filtro: Row }[],
  };
  function chain(table: string) {
    let modo = "select";
    let dados: Row = {};
    const filtro: Row = {};
    let verificarTotal = false;
    let contar = false;
    let limit: number | undefined;
    let valores: { campo: string; lista: unknown[] } | undefined;
    let apenasConfirmados = false;
    let limite: number | null = null;
    function executar() {
      db.consultas.push({ table, modo, filtro });
      function ok(row: Row | null) {
        const visivel = row && Object.keys(filtro).every((key) => row[key] === filtro[key]);
        return { data: visivel || modo === "insert" ? row : null, error: null };
      }
      function resolver(rows: Row[]) {
        const candidatos = rows.filter((row) => ok(row).data &&
          (!valores || valores.lista.includes(row[valores.campo])));
        return contar ? {
          data: candidatos.slice(0, limit), count: opts.contagemAusente ? null : candidatos.length, error: null,
        } : ok(candidatos[0] ?? null);
      }
      const erro = { data: null, error: { message: "Resposta perdida" } };
      if (modo === "insert") insertedTables.push(table);
      if (table === "payment_webhook_endpoints") {
        const estatistica = opts.estatistica;
        if (modo === "update" && estatistica) {
          if (filtro.organization_id !== ORG_ID || filtro.id !== ENDPOINT_ID) return erro;
          const total = Number(dados.events_processed);
          if (limite === null || estatistica.total < limite) estatistica.total = total;
        }
        return { data: endpoint, error: null };
      }
      if (table === "organizations") {
        return opts.orgError
          ? { data: null, error: opts.orgError }
          : { data: opts.orgStatus === null ? null : { status: opts.orgStatus ?? "active" }, error: null };
      }
      if (table === "channel_sessions") {
        if (opts.erroEm === "canal") return erro;
        return ok({
          id: SESSAO, organization_id: ORG_ID, status: "WORKING", archived_at: null,
          provider: DEFAULT_CHANNEL_PROVIDER, metadata: { ai_gate: "open", ai_gate_mode: "open" },
          ...opts.canal,
        });
      }
      if (table === "contacts") {
        if (opts.erroEm === "contato") return erro;
        if (modo === "insert") {
          return ok({ ...CLIENTE, ...dados, email_normalized: String(dados.email ?? "").toLowerCase() });
        }
        return resolver(opts.contatos ?? [{ ...CLIENTE, ...opts.contato }]);
      }
      if (table === "crm_leads") {
        if (opts.erroNegocio) return erro;
        if (modo === "insert") {
          db.cadastros.push(dados);
          return ok({ ...NEGOCIO, ...dados });
        }
        return resolver(opts.negocios ?? [NEGOCIO]);
      }
      if (table === "crm_stages") {
        const etapa = { organization_id: ORG_ID, pipeline_id: FUNIL, is_archived: false, is_lost: false };
        return resolver([
          { ...etapa, id: GANHO, is_won: true },
          ...(opts.semInicio ? [] : [{ ...etapa, id: INICIO, is_won: false }]),
        ]);
      }
      if (table === "crm_lead_links") {
        if (opts.leituraDaComanda === "falhou") return erro;
        return {
          data: null, error: null,
          count: verificarTotal && opts.leituraDaComanda !== "sem_total"
            ? (opts.comandas ?? []).filter((row) => ok(row).data).length
            : null,
        };
      }
      if (table === "crm_pipelines" && opts.erroFunil) return erro;
      if (table === "crm_pipelines") return ok({
        id: FUNIL, organization_id: ORG_ID, is_archived: false, settings: {}, ...opts.funil,
      });
      if (table === "financial_accounts") return ok({ ...conta, organization_id: ORG_ID });
      if (table === "account_plans") return ok({
        id: "plano", organization_id: opts.plano === "outra" ? "outra" : ORG_ID,
        direction: opts.plano === "saída" ? "out" : "in", is_active: opts.plano !== "inativo",
      });
      if (table === "payment_webhook_receipts") {
        if (verificarTotal) {
          const correto = apenasConfirmados && filtro.organization_id === ORG_ID && filtro.endpoint_id === ENDPOINT_ID;
          return {
            data: null, error: null,
            count: correto && !opts.estatistica?.contagemIncompleta ? opts.estatistica?.recibos.size ?? 1 : null,
          };
        }
        if (modo === "insert") {
          if (opts.corrida) {
            db.recibo = { ...legado };
            if (opts.corrida === "concluída") db.entrada = { ...original };
            else db.recibo.financial_entry_id = null;
            return { data: null, error: { code: "23505", message: "Disputa" } };
          }
          db.recibo = { ...dados, id: opts.reciboId ?? RECEIPT_ID, financial_entry_id: null, welcome_sent: false, lead_id: null };
        }
        if (modo === "delete") {
          const removido = ok(db.recibo);
          if (removido.data) {
            db.removidos++;
            db.recibo = null;
          }
          return removido;
        }
        if (modo === "update") {
          if (opts.falha === "vínculo") return erro;
          if (!ok(db.recibo).data || opts.falha === "sem_vínculo") return ok(null);
          db.recibo = { ...db.recibo, ...dados };
          if (db.recibo.financial_entry_id) opts.estatistica?.recibos.add(String(db.recibo.id));
          if (opts.falha === "resposta_perdida") return erro;
          return { data: db.recibo, error: null };
        }
        return opts.falha === "leitura" ? erro : ok(db.recibo).data ? ok(db.recibo) : ok(db.legadoExtra);
      }
      if (table === "financial_entries" && modo === "insert") {
        if (opts.rejeicao === "sql" || opts.rejeicao === "alterada") {
          if (opts.rejeicao === "alterada" && db.recibo) db.recibo.financial_entry_id = ENTRY_ID;
          return { data: null, error: { code: "23503", message: "Recusa" }, status: 409 };
        }
        if (opts.rejeicao === "sem_prova" || opts.rejeicao === "unico") {
          return { data: null, error: { code: opts.rejeicao === "unico" ? "23505" : "23503" },
            status: opts.rejeicao === "unico" ? 409 : 503 };
        }
        db.entrada = { ...dados, id: ENTRY_ID };
        if (opts.rejeicao === "interrupcao") throw new Error("Interrupção simulada");
        if (opts.falha === "baixa") return erro;
        if (opts.falha === "sem_id") return ok({});
        return ok(db.entrada);
      }
      if (table === "financial_entries") return ok(db.entrada);
      throw new Error("Consulta inesperada em " + table);
    }
    const proxy: unknown = new Proxy(() => undefined, {
      get(_target, prop) {
        if (prop === "then") {
          // A interrupção também precisa rejeitar a promessa assimilada por
          // Promise.resolve. Deixar a exceção no executor async trava a espera.
          const executarConsulta = async () => {
            if (table === "payment_webhook_endpoints" && modo === "update" && !opts.reciboId) {
              await opts.estatistica?.esperar?.(Number(dados.events_processed));
            }
            return executar();
          };
          return (resolve: (valor: unknown) => unknown, reject: (motivo: unknown) => unknown) =>
            executarConsulta().then(resolve, reject);
        }
        if (prop === "select") return (_campos: string, op?: { head?: boolean; count?: string }) => {
          verificarTotal = op?.count === "exact" && op.head === true;
          contar = op?.count === "exact";
          return proxy;
        };
        if (prop === "not") return (campo: string, op: string, valor: unknown) => {
          apenasConfirmados = campo === "financial_entry_id" && op === "is" && valor === null;
          return proxy;
        };
        if (prop === "in") return (campo: string, lista: unknown[]) => {
          valores = { campo, lista };
          return proxy;
        };
        if (prop === "limit") return (n: number) => {
          limit = n;
          return proxy;
        };
        if (prop === "lt") return (campo: string, valor: number) => {
          if (campo === "events_processed") limite = valor;
          return proxy;
        };
        if (prop === "eq" || prop === "is") return (key: string, val: unknown) => {
          filtro[key] = val;
          return proxy;
        };
        if (prop === "insert" || prop === "update" || prop === "delete") return (row: Row) => {
          modo = prop;
          dados = row;
          return proxy;
        };
        return () => proxy;
      },
    });
    return proxy;
  }

  function concluirGanho(input: EnsaioDoGanho) {
    const p = input.conferenciaPagamento;
    if (!p.reciboId || !p.lancamentoId || !db.recibo ||
        db.recibo.id !== p.reciboId || db.entrada?.id !== p.lancamentoId) {
      throw new Error("O ganho não identificou o recebimento");
    }
    Object.assign(db.recibo, {
      lead_id: input.leadId, contact_id: p.contatoId, lead_won_pending: true,
      financial_entry_id: opts.respostaDoGanho === "outro_lancamento" ? "outro" : p.lancamentoId,
      lead_won_event_id: opts.respostaDoGanho === "sem_evento" ? null : "evento-9246",
    });
    if (opts.respostaDoGanho) throw new Error("Interrupção após ganho");
  }
  return { db, insertedTables, admin: { from: chain, concluirGanho } as unknown as SupabaseClient };
}

const PAID_PAYLOAD = {
  id: "chg_001",
  status: "PAID",
  amount: { value: 9900 },
  description: "Assinatura mensal",
};
const RAW_BODY = JSON.stringify(PAID_PAYLOAD);
const sign = (secret: string) => createHmac("sha256", secret).update(RAW_BODY, "utf8").digest("hex");

beforeEach(() => {
  h.decrypt.mockReset();
  h.audit.mockClear();
  h.encerraDemanda.mockClear();
  h.sendMessageHandler.mockReset();
  h.escolherSessao.mockReset().mockResolvedValue({ id: SESSAO, todosDesligados: false });
  h.ensureConversation.mockReset().mockResolvedValue(CONVERSA);
  vi.spyOn(logger, "error").mockImplementation(() => undefined);
  vi.spyOn(logger, "warn").mockImplementation(() => undefined);
});

describe("processPaymentGatewayWebhook — fail-closed na descriptografia e org operante", () => {
  it("recusa com 401 + audit quando secret_encrypted existe e decryptWebhookSecret retorna null (NUNCA pula HMAC)", async () => {
    h.decrypt.mockResolvedValueOnce(null);
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: "\\xc30d0407" });

    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken: "ps_token_12345678",
      rawBody: RAW_BODY,
      parsedBody: PAID_PAYLOAD,
      headers: new Headers({ "x-pagbank-signature": sign(SEGREDO) }),
      requestId: "req-1",
    });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, reason: "secret_decrypt_failed" });
    expect(insertedTables).toEqual([]);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "webhook.inbound_invalid_signature",
        organizationId: ORG_ID,
        resourceType: "payment_webhook_endpoints",
        resourceId: ENDPOINT_ID,
        metadata: expect.objectContaining({ reason: "secret_decrypt_failed" }),
      }),
    );
    expect(logger.error).toHaveBeenCalled();
  });

  it("recusa com 401 + audit quando decryptWebhookSecret retorna string vazia", async () => {
    h.decrypt.mockResolvedValueOnce("");
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: "\\xc30d0407" });

    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken: "ps_token_12345678",
      rawBody: RAW_BODY,
      parsedBody: PAID_PAYLOAD,
      headers: new Headers(),
      requestId: "req-empty-secret",
    });

    expect(res.status).toBe(401);
    expect(res.body.reason).toBe("secret_decrypt_failed");
    expect(insertedTables).toEqual([]);
    expect(h.audit).toHaveBeenCalledTimes(1);
  });

  it("recusa com 401 + audit quando assinatura HMAC não confere", async () => {
    h.decrypt.mockResolvedValueOnce(SEGREDO);
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: "\\xc30d0407" });

    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken: "ps_token_12345678",
      rawBody: RAW_BODY,
      parsedBody: PAID_PAYLOAD,
      headers: new Headers({ "x-pagbank-signature": sign("outro-segredo") }),
      requestId: "req-bad-sig",
    });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({ ok: false, reason: "invalid_signature" });
    expect(insertedTables).toEqual([]);
    expect(h.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "webhook.inbound_invalid_signature",
        metadata: expect.objectContaining({ reason: "invalid_signature" }),
      }),
    );
  });

  it.each(["suspended", "redacted", "archived", null] as const)(
    "bloqueia com 403 quando a organização não é operante (status=%s)",
    async (orgStatus) => {
      h.decrypt.mockResolvedValueOnce(SEGREDO);
      const { admin, insertedTables } = makeFakeAdmin({
        secretEncrypted: "\\xc30d0407",
        orgStatus,
      });

      const res = await processPaymentGatewayWebhook({
        admin,
        pathToken: "ps_token_12345678",
        rawBody: RAW_BODY,
        parsedBody: PAID_PAYLOAD,
        headers: new Headers({ "x-pagbank-signature": sign(SEGREDO) }),
        requestId: `req-org-${String(orgStatus)}`,
      });

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ ok: false, ignored: true, reason: "organization_inactive" });
      expect(insertedTables).toEqual([]);
    },
  );

  it("controle positivo: assinatura válida + organização active liquida entrada financeira", async () => {
    h.decrypt.mockResolvedValueOnce(SEGREDO);
    const { admin, insertedTables } = makeFakeAdmin({
      secretEncrypted: "\\xc30d0407",
      orgStatus: "active",
    });

    const res = await processPaymentGatewayWebhook({
      admin,
      pathToken: "ps_token_12345678",
      rawBody: RAW_BODY,
      parsedBody: PAID_PAYLOAD,
      headers: new Headers({ "x-pagbank-signature": sign(SEGREDO) }),
      requestId: "req-ok",
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, financialEntryId: ENTRY_ID });
    expect(insertedTables).toContain("payment_webhook_receipts");
    expect(insertedTables).toContain("financial_entries");
  });
});

describe("confirmação financeira por cobrança e empresa", () => {
  function processar(admin: SupabaseClient, payload: unknown = PAID_PAYLOAD) {
    return processPaymentGatewayWebhook({
      admin, pathToken: "teste_local", rawBody: JSON.stringify(payload), parsedBody: payload,
      headers: new Headers(), requestId: "req-recebimento",
    });
  }

  const porFone = { ...PAID_PAYLOAD, customer: { phone: PHONE } };
  const direta = { ...porFone, reference_id: LEAD_ID };
  const vincular = { secretEncrypted: null, pipeline: FUNIL, etapa: GANHO };

  const abreComanda = { settings: { comanda_no_ganho: true } };
  const comanda = {
    organization_id: ORG_ID, lead_id: LEAD_ID, target_kind: "order",
    link_kind: "comanda_no_ganho", target_id: "venda-local",
  };

  it.each([
    { caso: "referência direta", payload: direta, opts: { funil: abreComanda } },
    { caso: "funil descoberto pelo contato", payload: porFone, opts: {
      funil: abreComanda, pipeline: null, etapa: null,
    } },
    { caso: "oportunidade ainda não criada", payload: porFone, opts: {
      funil: abreComanda, contatos: [], negocios: [],
    } },
    { caso: "vínculo anterior ao desligamento", payload: direta, opts: { comandas: [comanda] } },
    { caso: "negócio já ganho e vinculado", payload: direta, opts: {
      negocios: [{ ...NEGOCIO, status: "won" }], comandas: [comanda],
    } },
    { caso: "falha de leitura do funil", payload: direta, opts: { erroFunil: true } },
    { caso: "falha de leitura do vínculo", payload: direta, opts: { leituraDaComanda: "falhou" as const } },
    { caso: "total de vínculos ausente", payload: direta, opts: { leituraDaComanda: "sem_total" as const } },
  ])("preserva uma única entrada e pede conferência para $caso", async ({ payload, opts }) => {
    const { admin, db, insertedTables } = makeFakeAdmin({ ...vincular, boasVindas: true, ...opts });
    const primeiro = await processar(admin, payload);
    expect(primeiro.status).toBe(200);
    expect(primeiro.body).toMatchObject({
      ok: true, financialEntryId: ENTRY_ID, leadId: null, welcomeSent: false,
    });
    expect((await processar(admin, payload)).body).toMatchObject({
      ok: true, financialEntryId: ENTRY_ID, leadId: null, duplicate: true,
    });
    expect(db.entrada).toMatchObject({
      id: ENTRY_ID, organization_id: ORG_ID, amount_cents: 9900, currency: "BRL",
      account_id: ACCOUNT_ID, direction: "in", status: "paid",
    });
    expect(db.recibo).toMatchObject({
      financial_entry_id: ENTRY_ID, organization_id: ORG_ID, lead_id: null,
    });
    expect(db.removidos).toBe(0);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
    expect(h.encerraDemanda).not.toHaveBeenCalled();
    expect(h.sendMessageHandler).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "financeiro.payment_webhook_settled", organizationId: ORG_ID, resourceId: ENTRY_ID,
      metadata: expect.objectContaining({ crm_status: "conferir", status: "paid" }),
    }));
  });

  it("não relaciona pedidos de outra empresa, outro negócio ou outra origem", async () => {
    const { admin, db } = makeFakeAdmin({
      ...vincular, comandas: [
        { ...comanda, organization_id: "outra" }, { ...comanda, lead_id: "outro" },
        { ...comanda, target_kind: "appointment" }, { ...comanda, link_kind: "externo" },
      ],
    });
    expect((await processar(admin, direta)).body.leadId).toBe(LEAD_ID);
    expect(h.encerraDemanda).toHaveBeenCalledTimes(1);
    expect(db.consultas).toContainEqual({
      table: "crm_lead_links", modo: "select",
      filtro: { organization_id: ORG_ID, lead_id: LEAD_ID, target_kind: "order", link_kind: "comanda_no_ganho" },
    });
  });

  it("relê a baixa se a confirmação do recibo se perder em um funil com comanda", async () => {
    const { admin, insertedTables } = makeFakeAdmin({
      ...vincular, funil: abreComanda, falha: "resposta_perdida",
    });
    expect((await processar(admin, direta)).body).toMatchObject({ ok: true, financialEntryId: ENTRY_ID });
    expect((await processar(admin, direta)).body.duplicate).toBe(true);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
    expect(h.encerraDemanda).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ crm_status: "conferir" }),
    }));
  });

  it("não pede uma nova baixa se falhar o registro do aviso de conferência", async () => {
    const { admin, insertedTables, db } = makeFakeAdmin({ ...vincular, funil: abreComanda });
    h.audit.mockRejectedValueOnce(new Error("detalhe privado " + PHONE));
    expect((await processar(admin, direta)).body).toMatchObject({ ok: true, financialEntryId: ENTRY_ID });
    expect((await processar(admin, direta)).body).toMatchObject({ ok: true, duplicate: true });
    expect(db.removidos).toBe(0);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
    expect(h.encerraDemanda).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(PHONE);
  });

  it("reconhece o e-mail literalmente, mesmo com curinga, e só o negócio aberto do funil", async () => {
    const { admin, db } = makeFakeAdmin({
      ...vincular,
      contatos: [
        { ...CLIENTE, id: "vizinho", email_normalized: "axb@example.invalid" },
        { ...CLIENTE, email_normalized: "a_b@example.invalid" },
      ],
      negocios: [
        { ...NEGOCIO, id: "mais-recente", pipeline_id: "outro", updated_at: "2026-12-15T00:00:00Z" },
        { ...NEGOCIO, id: "outra-empresa", organization_id: "outra" },
        NEGOCIO,
      ],
    });
    const aviso = { ...PAID_PAYLOAD, customer: { email: "A_B@example.invalid" } };
    expect((await processar(admin, aviso)).body.leadId).toBe(LEAD_ID);
    expect(h.encerraDemanda).toHaveBeenCalledWith(admin, expect.objectContaining({
      organization_id: ORG_ID, actor: { type: "webhook_source", id: ENDPOINT_ID },
    }), expect.objectContaining({
      leadId: LEAD_ID, desfecho: "won",
      conferenciaPagamento: {
        reciboId: RECEIPT_ID, lancamentoId: ENTRY_ID,
        contatoId: CONTATO, funilId: FUNIL, etapaId: GANHO, valor: 9900, moeda: "BRL",
        versao: NEGOCIO.updated_at,
      },
    }));
    expect(db.recibo).toMatchObject({ contact_id: CONTATO, lead_id: LEAD_ID });
    expect(db.consultas).toContainEqual({
      table: "contacts", modo: "select",
      filtro: { organization_id: ORG_ID, is_merged_into: null, email_normalized: "a_b@example.invalid" },
    });
    expect((await processar(admin, aviso)).body.duplicate).toBe(true);
    expect(h.encerraDemanda).toHaveBeenCalledTimes(1);
  });

  it.each([
    { pipeline_id: "outro" }, { organization_id: "outra" }, { status: "lost" },
    { id: "outro" }, { contact_id: "outro" }, { contact_id: null },
    { currency: "USD" }, { value_cents: 9800 }, { value_cents: 10000 },
  ])("não substitui uma referência explícita incompatível %j pelo negócio de mesmo contato", async (alteracao) => {
    const { admin, db, insertedTables } = makeFakeAdmin({
      ...vincular, boasVindas: true, negocios: [
        { ...NEGOCIO, ...alteracao }, { ...NEGOCIO, id: "outro-do-contato" },
      ],
    });
    expect((await processar(admin, direta)).body).toMatchObject({
      ok: true, financialEntryId: ENTRY_ID, leadId: null, welcomeSent: false,
    });
    expect((await processar(admin, direta)).body.duplicate).toBe(true);
    expect(h.encerraDemanda).not.toHaveBeenCalled();
    expect(h.sendMessageHandler).not.toHaveBeenCalled();
    expect(db.recibo?.contact_id).toBeNull();
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
  });

  it.each([
    { negocios: [NEGOCIO, { ...NEGOCIO, id: "outra-oportunidade" }] },
    { contagemAusente: true }, { erroNegocio: true }, { erroEm: "contato" as const },
    { contatos: [CLIENTE, { ...CLIENTE, id: "outra-pessoa" }] },
    { etapa: "inexistente" }, { pipeline: "incompatível" },
  ])("mantém a baixa sem criar contato ou negócio quando não há certeza %j", async (opts) => {
    const { admin, insertedTables } = makeFakeAdmin({ ...vincular, ...opts });
    expect((await processar(admin, porFone)).body).toMatchObject({ ok: true, leadId: null });
    expect(h.encerraDemanda).not.toHaveBeenCalled();
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ crm_status: "conferir" }),
    }));
  });

  it("não escolhe o primeiro UUID de uma referência ambígua", async () => {
    const { admin } = makeFakeAdmin(vincular);
    expect((await processar(admin, {
      ...direta, reference_id: LEAD_ID + "/" + GANHO,
    })).body.leadId).toBeNull();
    expect(h.encerraDemanda).not.toHaveBeenCalled();
  });

  it("aceita uma nova oportunidade na entrada aberta e confirma o ganho pela regra compartilhada", async () => {
    const { admin, db } = makeFakeAdmin({ ...vincular, negocios: [] });
    expect((await processar(admin, porFone)).body.leadId).toBe(LEAD_ID);
    expect(db.cadastros).toEqual([expect.objectContaining({ stage_id: INICIO })]);
    expect(h.encerraDemanda).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ crm_status: "ganho" }),
    }));
  });

  it("não combina telefone e e-mail que pertencem a pessoas diferentes", async () => {
    const { admin } = makeFakeAdmin({
      ...vincular, contatos: [
        CLIENTE, { ...CLIENTE, id: "outra", phone_number: null, email_normalized: "b@example.invalid" },
      ],
    });
    expect((await processar(admin, {
      ...direta, customer: { phone: PHONE, email: "b@example.invalid" },
    })).body.leadId).toBeNull();
    expect(h.encerraDemanda).not.toHaveBeenCalled();
  });

  it("não tenta ganhar novamente uma referência explícita já ganha", async () => {
    const { admin } = makeFakeAdmin({ ...vincular, negocios: [{ ...NEGOCIO, status: "won" }] });
    expect((await processar(admin, direta)).body.leadId).toBe(LEAD_ID);
    expect(h.encerraDemanda).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ crm_status: "ja_ganho" }),
    }));
  });

  it("cria somente na etapa aberta e respeita a recusa de campos sem mover o cartão diretamente", async () => {
    h.encerraDemanda.mockRejectedValueOnce(new Error("campo obrigatório " + PHONE));
    const { admin, db, insertedTables } = makeFakeAdmin({
      ...vincular, contatos: [], negocios: [], boasVindas: true,
    });
    expect((await processar(admin, porFone)).body).toMatchObject({
      ok: true, financialEntryId: ENTRY_ID, leadId: null, welcomeSent: false,
    });
    expect((await processar(admin, porFone)).body.duplicate).toBe(true);
    expect(db.cadastros).toEqual([expect.objectContaining({
      organization_id: ORG_ID, contact_id: CONTATO, pipeline_id: FUNIL, stage_id: INICIO,
    })]);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries", "contacts", "crm_leads"]);
    expect(db.consultas.filter((q) => q.table === "crm_leads" && q.modo === "update")).toEqual([]);
    expect(h.encerraDemanda).toHaveBeenCalledTimes(1);
    expect(h.sendMessageHandler).not.toHaveBeenCalled();
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(PHONE);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(PHONE);
  });

  it.each([
    { semInicio: true }, { funil: { is_archived: true } },
    { funil: { settings: { fields: [{
      key: "contrato", label: "Contrato", type: "text", obrigatorio_em: { etapas: [INICIO] },
    }] } } },
  ])("não cria negócio sem etapa inicial permitida %j", async (opcoes) => {
    const { admin, db } = makeFakeAdmin({ ...vincular, ...opcoes, negocios: [] });
    expect((await processar(admin, porFone)).body).toMatchObject({ ok: true, leadId: null });
    expect(db.cadastros).toHaveLength(0);
    expect(h.encerraDemanda).not.toHaveBeenCalled();
  });

  it("duas baixas lendo 7 chegam a 9, mesmo se a contagem de 8 terminar por último", async () => {
    let sinalizar!: () => void;
    let liberar!: () => void;
    const iniciou = new Promise<void>((resolve) => { sinalizar = resolve; });
    const pausa = new Promise<void>((resolve) => { liberar = resolve; });
    const estatistica: Estatistica = {
      total: 7,
      recibos: new Set(["a", "b", "c", "d", "e", "f", "g"]),
      esperar: async (total) => {
        if (total === 8) {
          sinalizar();
          await pausa;
        }
      },
    };
    const a = makeFakeAdmin({ secretEncrypted: null, estatistica });
    const b = makeFakeAdmin({ secretEncrypted: null, estatistica, reciboId: "99999999-9999-4999-8999-999999999999" });
    const primeira = processar(a.admin);
    await Promise.race([iniciou, primeira]);
    try {
      expect((await processar(b.admin, { ...PAID_PAYLOAD, id: "chg_002" })).status).toBe(200);
      expect(estatistica.total).toBe(9);
    } finally {
      liberar();
    }
    expect((await primeira).status).toBe(200);
    expect((await processar(a.admin)).body.duplicate).toBe(true);
    expect(estatistica.total).toBe(9);
    expect(estatistica.recibos.size).toBe(9);
    expect(a.insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
    expect(b.insertedTables).toEqual(a.insertedTables);
  });

  it.each([true, false])("não rebaixa o histórico e não repete o crédito com contagem incompleta=%s", async (contagemIncompleta) => {
    const estatistica: Estatistica = { total: 50, recibos: new Set(), contagemIncompleta };
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, estatistica });
    expect((await processar(admin)).body.financialEntryId).toBe(ENTRY_ID);
    expect((await processar(admin)).body.duplicate).toBe(true);
    expect(estatistica.total).toBe(50);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
  });

  it("baixa uma vez e reproduz o recibo apenas após conferir o caixa da empresa", async () => {
    const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null, plano: "válido" });
    expect((await processar(admin)).body).toEqual({
      ok: true, financialEntryId: ENTRY_ID, leadId: null, welcomeSent: false,
    });
    expect((await processar(admin)).body).toEqual({
      ok: true, duplicate: true, financialEntryId: ENTRY_ID, leadId: null, welcomeSent: false,
    });
    expect(db.consultas).toContainEqual(expect.objectContaining({
      table: "financial_entries", modo: "select",
      filtro: expect.objectContaining({ organization_id: ORG_ID, id: ENTRY_ID }),
    }));
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: ORG_ID, resourceId: ENTRY_ID, action: "financeiro.payment_webhook_settled",
    }));
  });

  it.each([{ historico: true, contaAtiva: false }, { corrida: "concluída" }] as const)(
    "preserva o resultado anterior, inclusive na disputa da reserva única %j",
    async (opcao) => {
      const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, ...opcao });
      expect((await processar(admin)).body).toEqual({
        ok: true, duplicate: true, financialEntryId: ENTRY_ID, leadId: "lead-original", welcomeSent: true,
      });
      expect(insertedTables).not.toContain("financial_entries");
      expect(h.sendMessageHandler).not.toHaveBeenCalled();
    },
  );

  it.each([
    { account_id: "outra-conta" }, { amount_cents: 123 }, { direction: "out" }, { status: "pending" },
    { currency: "USD" }, { organization_id: "outra" },
  ])("recusa lançamento incompatível com o recibo legado %j", async (diferenca) => {
    const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null, historico: true });
    db.entrada = { ...db.entrada, ...diferenca };
    const res = await processar(admin);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.ok).toBe(false);
    expect(res.body).not.toHaveProperty("financialEntryId");
    expect(insertedTables).toEqual([]);
  });

  it("recusa novo valor na mesma chave sem alterar a baixa anterior", async () => {
    const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null, historico: true });
    const res = await processar(admin, { ...PAID_PAYLOAD, amount: { value: 9800 } });
    expect(res.status).toBe(409);
    expect(db.entrada?.amount_cents).toBe(9900);
    expect(insertedTables).toEqual([]);
  });

  it.each([
    { falha: "leitura" }, { corrida: "em_curso" }, { contaAtiva: false },
    { plano: "inativo" }, { plano: "outra" }, { plano: "saída" },
  ] as const)("não baixa se a validação da reserva ou do destino falha %j", async (opcao) => {
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, ...opcao });
    const res = await processar(admin);
    expect(res.body.ok).toBe(false);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(insertedTables).not.toContain("financial_entries");
  });

  it.each(["baixa", "sem_id", "vínculo", "sem_vínculo"] as const)(
    "sem confirmação de %s mantém a reserva, audita e impede a repetição",
    async (falha) => {
      const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null, falha });
      const res = await processar(admin);
      expect(res.status).toBe(503);
      expect(res.body.ok).toBe(false);
      expect((await processar(admin)).status).toBe(503);
      expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
      expect(db.removidos).toBe(0);
      expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
        action: "financeiro.payment_webhook_pending", organizationId: ORG_ID, resourceId: RECEIPT_ID,
      }));
      expect(JSON.stringify(h.audit.mock.calls)).not.toContain(PAID_PAYLOAD.description);
      expect(JSON.stringify(h.audit.mock.calls)).not.toContain(PAID_PAYLOAD.id);
    },
  );

  it("recupera a resposta perdida de uma confirmação de vínculo persistida", async () => {
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, falha: "resposta_perdida" });
    const res = await processar(admin);
    expect(res.body).toMatchObject({ ok: true, financialEntryId: ENTRY_ID });
    expect((await processar(admin)).body).toMatchObject({ ok: true, duplicate: true, financialEntryId: ENTRY_ID });
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
  });

  it("PagBank não baixa autorização e recebe a captura posterior pelo valor efetivamente pago", async () => {
    const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null });
    const autorizada = { ...PAID_PAYLOAD, status: "AUTHORIZED" };
    expect((await processar(admin, { charges: [autorizada] })).body.ignored).toBe(true);
    expect(insertedTables).toEqual([]);
    const paga = { ...PAID_PAYLOAD, amount: { value: 9900, currency: "BRL", summary: { paid: 5000 } } };
    expect((await processar(admin, { charges: [paga] })).body.financialEntryId).toBe(ENTRY_ID);
    expect(db.entrada?.amount_cents).toBe(5000);
  });

  it("Asaas distingue confirmação de crédito e aguarda a liquidação da mesma cobrança", async () => {
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, provider: "asaas" });
    const payment = { id: "pay_teste", value: 99, status: "CONFIRMED" };
    const aviso = { event: "PAYMENT_CONFIRMED", payment };
    expect(normalizePaymentGatewayPayload("asaas", aviso)?.isPaid).toBe(true);
    expect((await processar(admin, aviso)).body.ignored).toBe(true);
    expect(insertedTables).toEqual([]);
    const credito = { event: "PAYMENT_RECEIVED", payment: { ...payment, status: "RECEIVED" } };
    expect((await processar(admin, credito)).body.financialEntryId).toBe(ENTRY_ID);
    expect((await processar(admin, credito)).body.duplicate).toBe(true);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
  });

  const sessao = {
    id: "cs_local", amount_total: 9900, currency: "brl", payment_intent: "pi_local",
    payment_status: "paid",
  };
  const intencao = {
    type: "payment_intent.succeeded",
    data: { object: { id: "pi_local", status: "succeeded", amount_received: 9900, currency: "brl" } },
  };
  const checkout = { type: "checkout.session.completed", data: { object: sessao } };

  it.each(["unpaid", "no_payment_required", undefined])(
    "Stripe adia o checkout %s até a confirmação assíncrona e protege o replay pelo PaymentIntent",
    async (payment_status) => {
      const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null, provider: "stripe" });
      const espera = { ...checkout, data: { object: { ...sessao, payment_status } } };
      expect((await processar(admin, espera)).body.ignored).toBe(true);
      expect(insertedTables).toEqual([]);
      const pago = { ...checkout, type: "checkout.session.async_payment_succeeded" };
      expect((await processar(admin, pago)).body.financialEntryId).toBe(ENTRY_ID);
      expect(db.recibo?.external_charge_id).toBe("pi_local");
      expect((await processar(admin, intencao)).body.duplicate).toBe(true);
      expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
    },
  );

  it("Stripe reconhece checkout expandido e fatura inequívoca após a intenção", async () => {
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, provider: "stripe" });
    expect((await processar(admin, intencao)).body.financialEntryId).toBe(ENTRY_ID);
    expect((await processar(admin, {
      ...checkout, data: { object: { ...sessao, payment_intent: intencao.data.object } },
    })).body.duplicate).toBe(true);
    const fatura = {
      id: "in_local", status: "paid", amount_paid: 9900, currency: "brl",
      payments: { has_more: false, data: [
        { status: "paid", amount_paid: 9900, currency: "brl",
          payment: { type: "payment_intent", payment_intent: "pi_local" } },
      ] },
    };
    expect((await processar(admin, { type: "invoice.paid", data: { object: fatura } })).body.duplicate).toBe(true);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
  });

  it("preserva recibo legado por sessão, recusa recibos múltiplos ou vínculo ausente", async () => {
    const { admin, db, insertedTables } = makeFakeAdmin({
      secretEncrypted: null, provider: "stripe", historico: true,
    });
    db.recibo = { ...db.recibo, gateway_provider: "stripe", external_charge_id: sessao.id };
    expect((await processar(admin, checkout)).body).toMatchObject({
      duplicate: true, financialEntryId: ENTRY_ID, welcomeSent: true, leadId: "lead-original",
    });
    expect(db.recibo.external_charge_id).toBe(sessao.id);
    db.legadoExtra = { ...db.recibo, id: "outro", external_charge_id: "pi_local" };
    expect((await processar(admin, checkout)).status).toBe(409);
    const semVinculo = { ...checkout, data: { object: { ...sessao, id: "cs_outro", payment_intent: null } } };
    expect((await processar(admin, semVinculo)).status).toBe(409);
    expect(insertedTables).toEqual([]);
  });

  it.each([
    ["stripe", { ...checkout, data: { object: { ...sessao, currency: "usd" } } }],
    ["stripe", { ...checkout, data: { object: { ...sessao, currency: undefined } } }],
    ["pagseguro", { ...PAID_PAYLOAD, amount: { value: 9900, currency: "USD" } }],
    ["mercadopago", { id: 22, status: "approved", transaction_amount: 99, currency_id: "USD" }],
    ["generic", { id: "local", status: "paid", currency: "USD", amount_cents: 9900 }],
    ["generic", { id: "local", amount_cents: 9900 }],
  ] as const)("recusa %s sem status ou com moeda ausente ou incompatível", async (provider, payload) => {
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, provider });
    expect((await processar(admin, payload)).status).toBe(422);
    expect(insertedTables).toEqual([]);
  });

  it("genérico assume a unidade da conta quando omitida e protege reenvio em outra moeda", async () => {
    const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null, provider: "generic", currency: "USD" });
    const aviso = { id: "pago", amount_cents: 9900, status: "paid" };
    expect((await processar(admin, aviso)).body.financialEntryId).toBe(ENTRY_ID);
    expect(db.entrada?.currency).toBe("USD");
    expect((await processar(admin, { ...aviso, currency: "BRL" })).status).toBe(409);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
  });

  it("libera a mesma reserva sem vínculo após rejeição SQL comprovada", async () => {
    const opts: FakeDbOpts = { secretEncrypted: null, rejeicao: "sql" };
    const { admin, db, insertedTables } = makeFakeAdmin(opts);
    expect((await processar(admin)).status).toBe(503);
    expect(db.entrada).toBeNull();
    expect(db.removidos).toBe(1);
    expect(db.recibo).toBeNull();
    expect(db.consultas).toContainEqual({
      table: "payment_webhook_receipts", modo: "delete",
      filtro: expect.objectContaining({
        organization_id: ORG_ID, endpoint_id: ENDPOINT_ID, id: RECEIPT_ID, financial_entry_id: null,
      }),
    });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "financeiro.payment_webhook_pending",
      metadata: expect.objectContaining({ reserva_liberada: true }),
    }));
    delete opts.rejeicao;
    expect((await processar(admin)).body.financialEntryId).toBe(ENTRY_ID);
    expect((await processar(admin)).body.duplicate).toBe(true);
    expect(insertedTables).toHaveLength(4);
    expect(db.entrada).toMatchObject({ id: ENTRY_ID, amount_cents: 9900 });
  });

  it.each(["sem_prova", "unico", "alterada", "interrupcao"] as const)(
    "não remove reserva em situação ambígua ou concorrente %s",
    async (rejeicao) => {
      const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null, rejeicao });
      expect((await processar(admin)).status).toBe(503);
      expect((await processar(admin)).status).toBe(503);
      expect(db.removidos).toBe(0);
      expect(db.recibo?.id).toBe(RECEIPT_ID);
      expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
    },
  );

  it("não reutiliza registro de outra empresa com o mesmo código de cobrança", async () => {
    const { admin, db, insertedTables } = makeFakeAdmin({ secretEncrypted: null, historico: true });
    const outro = { ...db.recibo, organization_id: "outra", id: "alheio" };
    db.legadoExtra = outro;
    db.recibo = null;
    expect((await processar(admin)).body).toMatchObject({ ok: true, financialEntryId: ENTRY_ID, leadId: null });
    expect(db.recibo).toMatchObject({ organization_id: ORG_ID, id: RECEIPT_ID });
    expect(db.legadoExtra).toEqual(outro);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
  });

  it("não credita recebimento manual de dinheiro como saldo no Asaas", async () => {
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, provider: "asaas" });
    const aviso = {
      event: "PAYMENT_RECEIVED",
      payment: { id: "pay_teste", value: 99, status: "RECEIVED", billingType: "RECEIVED_IN_CASH" },
    };
    expect((await processar(admin, aviso)).body.ignored).toBe(true);
    expect(insertedTables).toEqual([]);
  });

  it("exige intenção única e integral antes de creditar nova fatura Stripe", async () => {
    const { admin, insertedTables } = makeFakeAdmin({ secretEncrypted: null, provider: "stripe" });
    const fatura = (pagamento: unknown, parcial = false) => ({
      type: "invoice.paid",
      data: { object: {
        id: "in_local", status: "paid", amount_paid: 9900, currency: "brl",
        payments: { has_more: parcial, data: [
          { status: "paid", amount_paid: 9900, currency: "brl",
            payment: { type: "payment_intent", payment_intent: pagamento } },
        ] },
      } },
    });
    expect((await processar(admin, fatura("pi_local"))).status).toBe(409);
    expect((await processar(admin, fatura(intencao.data.object, true))).status).toBe(409);
    expect((await processar(admin, fatura({
      ...intencao.data.object, amount_received: 12000,
    }))).status).toBe(409);
    expect(insertedTables).toEqual([]);
    expect((await processar(admin, fatura(intencao.data.object))).body.financialEntryId).toBe(ENTRY_ID);
    expect((await processar(admin, intencao)).body.duplicate).toBe(true);
    expect(insertedTables).toEqual(["payment_webhook_receipts", "financial_entries"]);
  });

  it.each([
    ["stripe", { ...checkout, data: { object: { ...sessao, currency: "usd" } } }],
    ["mercadopago", { id: 22, status: "approved", transaction_amount: 99, currency_id: "USD" }],
  ] as const)("conserva o valor em dólares em %s", async (provider, aviso) => {
    const { admin, db } = makeFakeAdmin({ secretEncrypted: null, provider, currency: "USD" });
    expect((await processar(admin, aviso)).body.financialEntryId).toBe(ENTRY_ID);
    expect(db.entrada).toMatchObject({ currency: "USD", amount_cents: 9900 });
  });
});

describe("boas-vindas opcionais após baixa", () => {
  const comprovante = {
    id: "mensagem-local", organization_id: ORG_ID, conversation_id: CONVERSA,
    channel_session_id: SESSAO, contact_id: CONTATO, status: "sent",
    direction: "outbound", type: "text", external_id: null,
  };
  const evento = {
    ...PAID_PAYLOAD, reference_id: LEAD_ID, customer: { phone: PHONE, name: "Exemplo" },
  };
  const canalTeste = {
    ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: [PHONE],
  };

  function preparar(opts: Partial<FakeDbOpts> = {}) {
    const { admin, db } = makeFakeAdmin({ secretEncrypted: null, boasVindas: true, ...opts });
    const receber = () => processPaymentGatewayWebhook({
      admin, pathToken: "teste_local", rawBody: JSON.stringify(evento),
      parsedBody: evento, headers: new Headers(), requestId: "teste-local",
    });
    return { db, receber };
  }

  it("recupera a resposta perdida apenas pelo recibo exato, com uma única mensagem", async () => {
    h.sendMessageHandler.mockResolvedValue(comprovante);
    const { receber, db } = preparar({ respostaDoGanho: "perdida" });
    expect((await receber()).body).toMatchObject({ ok: true, leadId: LEAD_ID, welcomeSent: true });
    expect(db.recibo).toMatchObject({
      financial_entry_id: ENTRY_ID, lead_won_event_id: "evento-9246",
      lead_won_pending: false, welcome_sent: true,
    });
    expect((await receber()).body).toMatchObject({ duplicate: true, welcomeSent: true });
    expect(h.encerraDemanda).toHaveBeenCalledTimes(1);
    expect(h.sendMessageHandler).toHaveBeenCalledTimes(1);
  });

  it.each(["outro_lancamento", "sem_evento"] as const)(
    "não dispara na resposta perdida sem prova de ganho aplicável (%s)", async (respostaDoGanho) => {
      const { receber } = preparar({ respostaDoGanho });
      expect((await receber()).status).toBe(503);
      expect((await receber()).status).toBe(503);
      expect(h.encerraDemanda).toHaveBeenCalledTimes(1);
      expect(h.sendMessageHandler).not.toHaveBeenCalled();
    },
  );

  it("a repetição antes da confirmação não ganha nem envia novamente", async () => {
    const { receber, db } = preparar();
    let concorrente: number | undefined;
    h.sendMessageHandler.mockImplementationOnce(async () => {
      if (db.recibo?.lead_won_pending === true) concorrente = (await receber()).status;
      return comprovante;
    });
    expect((await receber()).body).toMatchObject({ ok: true, welcomeSent: true });
    expect(concorrente).toBe(503);
    expect((await receber()).body).toMatchObject({ duplicate: true, welcomeSent: true });
    expect(h.encerraDemanda).toHaveBeenCalledTimes(1);
    expect(h.sendMessageHandler).toHaveBeenCalledTimes(1);
  });

  it.each([
    { erroEm: "canal" }, { erroEm: "contato" },
    { canal: { organization_id: "outra" } }, { canal: { archived_at: "ontem" } },
    { canal: { status: "STOPPED" } }, { canal: { provider: "sem-telefone" } },
    { canal: { metadata: null } }, { canal: { metadata: {} } },
    { canal: { metadata: { ai_gate: "desconhecido" } } },
    { canal: { metadata: { ai_gate: "allowlist" } } },
    { canal: { metadata: { ai_gate: "open", ai_gate_mode: "pre_go_live" } } },
    { canal: { metadata: { ...canalTeste, disabled: true } } },
    { canal: { metadata: { ...canalTeste, disabled: "true" } } },
    { canal: { metadata: { ...canalTeste, ai_test_phone_numbers: ["inválido"] } } },
    { canal: { metadata: { ...canalTeste, ai_test_phone_numbers: ["+447700900456"] } } },
    { contato: { organization_id: "outra" } }, { contato: { phone_number: "+447700900456" } },
    { contato: { is_blocked: true } }, { contato: { is_anonymized: true } },
    { contato: { is_merged_into: "outro" } }, { contato: { blocked_at: "ontem" } },
  ] as const)("impede a abertura da conversa sem canal e destino verificados %j", async (opts) => {
    const { receber } = preparar(opts);
    expect((await receber()).body).toMatchObject({ ok: true, financialEntryId: ENTRY_ID, welcomeSent: false });
    expect(h.ensureConversation).not.toHaveBeenCalled();
    expect(h.sendMessageHandler).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ welcome_status: "blocked" }),
    }));
  });

  it.each([
    ["sent", true], ["delivered", true], ["read", true],
    ["failed", false], ["queued", false], ["sending", false],
  ] as const)("usa o estado persistido %s sem repetir a mensagem", async (status, confirmado) => {
    h.sendMessageHandler.mockResolvedValue({ ...comprovante, status });
    const { receber, db } = preparar({ canal: { metadata: canalTeste } });
    expect((await receber()).body).toMatchObject({
      ok: true, financialEntryId: ENTRY_ID, welcomeSent: confirmado,
    });
    expect((await receber()).body).toMatchObject({ duplicate: true, welcomeSent: confirmado });
    expect(h.ensureConversation).toHaveBeenCalledTimes(1);
    expect(h.sendMessageHandler).toHaveBeenCalledTimes(1);
    expect(db.recibo?.welcome_sent).toBe(confirmado);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ welcome_status: status, welcome_sent: confirmado }),
    }));
  });

  it.each([
    { id: "" }, { organization_id: "outra" }, { contact_id: "outro" },
    { conversation_id: "outra" }, { channel_session_id: "outro" },
    { status: "received" }, { direction: "inbound" }, { type: "outro" },
  ])("recusa um comprovante incompatível %j", async (corrompido) => {
    h.sendMessageHandler.mockResolvedValue({ ...comprovante, ...corrompido });
    const { receber } = preparar();
    expect((await receber()).body).toMatchObject({ ok: true, welcomeSent: false });
    expect((await receber()).body).toMatchObject({ duplicate: true, welcomeSent: false });
    expect(h.sendMessageHandler).toHaveBeenCalledTimes(1);
  });

  it("admite abertura explícita anterior ao campo de modo", async () => {
    h.sendMessageHandler.mockResolvedValue(comprovante);
    const { receber } = preparar({ canal: { metadata: { ai_gate: "open" } } });
    expect((await receber()).body.welcomeSent).toBe(true);
    expect(h.sendMessageHandler).toHaveBeenCalledTimes(1);
  });

  it("preserva o caixa e não repete após resposta perdida, sem expor a falha do canal", async () => {
    h.sendMessageHandler.mockRejectedValue(new Error("erro-no-conector-" + PHONE));
    const { receber } = preparar();
    expect((await receber()).body).toMatchObject({ ok: true, welcomeSent: false });
    expect((await receber()).body).toMatchObject({ duplicate: true, welcomeSent: false });
    expect(h.sendMessageHandler).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.audit.mock.calls)).not.toContain(PHONE);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain(PHONE);
  });

  it("mantém a reserva se o vínculo falhar depois do envio", async () => {
    h.sendMessageHandler.mockResolvedValue(comprovante);
    const { receber } = preparar({ falha: "vínculo" });
    expect((await receber()).status).toBe(503);
    expect((await receber()).status).toBe(503);
    expect(h.sendMessageHandler).toHaveBeenCalledTimes(1);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ welcome_status: "sent", reserva_liberada: false }),
    }));
  });

  it("não trata a ausência de comprovante de mensagem como envio e não repete", async () => {
    h.sendMessageHandler.mockResolvedValue(null);
    const { receber } = preparar();
    expect((await receber()).body).toMatchObject({ ok: true, welcomeSent: false });
    expect((await receber()).body).toMatchObject({ duplicate: true, welcomeSent: false });
    expect(h.sendMessageHandler).toHaveBeenCalledTimes(1);
  });

  it("não abre conversa antes de confirmar a entrada no caixa", async () => {
    const { receber } = preparar({ falha: "baixa" });
    expect((await receber()).status).toBe(503);
    expect((await receber()).status).toBe(503);
    expect(h.escolherSessao).not.toHaveBeenCalled();
    expect(h.ensureConversation).not.toHaveBeenCalled();
    expect(h.sendMessageHandler).not.toHaveBeenCalled();
  });
});
