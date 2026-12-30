// @vitest-environment node
import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/v1/agenda/agendamentos/[id]/route";
import { POST } from "@/app/api/v1/leads/[id]/reactivation/route";

const mocks = vi.hoisted(() => ({
  sessao: vi.fn(),
  privado: vi.fn(),
  papel: vi.fn(),
  suporte: vi.fn(),
  atividade: vi.fn(),
  alerta: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.papel }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: mocks.suporte }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.sessao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.privado }));
vi.mock("@/lib/leads/activity-emitter", () => ({ emitLeadActivity: mocks.atividade }));
vi.mock("@/lib/leads/activity-write-failure", () => ({ registraFalhaDeAtividade: mocks.alerta }));
vi.mock("@/lib/atendimento/origem", () => ({ readServiceBoundarySupabase: vi.fn() }));
vi.mock("@/lib/agenda/google/sync-store", () => ({ googleRpc: vi.fn(async () => false) }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }));

const org = "empresa-a";
const id = "13752eeb-ac33-429a-ab82-e58aabb99e0b";
const proposta = "8327130d-a7da-4094-a2d7-370d3f255d51";
const params = Promise.resolve({ id });
const contato = "contato-a";
const pessoa = { id: "operador", idioma: "pt-BR" };
const solicitacao = (decision = "accept") => new Request("http://localhost/teste", {
  method: "POST", body: JSON.stringify({ decision, proposal_id: proposta }),
}) as NextRequest;
const decidir = (decision = "accept") => POST(solicitacao(decision), { params });
const consultar = () => GET(new Request("http://localhost/teste"), { params });
type Linha = Record<string, unknown>;
const recusa = (code: string) => ({ data: null, error: { code, message: "detalhe interno" } });
const lido = (data: unknown) => ({ data, error: null });

// O cliente privilegiado só pode atender à confirmação privada já existente.
// Fila, agendamento e decisão passam pelo mesmo cliente de sessão dos handlers.
function banco() {
  const estado = {
    job: "pending" as string | null,
    jobId: "tarefa" as string | null,
    entrega: "queued",
    erroJob: "",
    erroDecisao: "",
    erroLead: "",
    contato: contato as string | null,
    erroLeitura: "",
    erroInclusao: "",
    pendente: false,
    conflitoComPendente: false,
    recibo: "valido",
    decisao: "pending",
    insercoes: 0,
    leituras: 0,
  };
  const from = (tabela: string) => {
    const filtro: Linha = {};
    let insercao: Linha | undefined;
    let alteracao: Linha | undefined;
    function resolver() {
      if (tabela === "calendar_appointments") return lido({
        id, contact_id: contato, owner_user_id: "outro", revision: 3,
        google_local_revision: "1", google_synced_local_revision: "1",
        meeting_delivery: { state: estado.entrega }, meeting_delivery_job_id: estado.jobId,
      });
      if (tabela === "messages") return lido([]);
      if (tabela === "job_queue") {
        expect(filtro).toMatchObject({ organization_id: org, id: estado.jobId });
        return estado.erroJob ? recusa(estado.erroJob) : lido(estado.job ? { status: estado.job } : null);
      }
      if (tabela === "crm_lead_reactivations") {
        if (alteracao) {
          expect(filtro).toMatchObject({ organization_id: org, lead_id: id, id: proposta, status: "pending" });
          if (estado.erroDecisao) return recusa(estado.erroDecisao);
          if (estado.decisao !== "pending") return lido(null);
          estado.decisao = String(alteracao.status);
        }
        return lido({ id: proposta, status: estado.decisao });
      }
      if (tabela === "crm_leads") {
        return estado.erroLead ? recusa(estado.erroLead) : lido({ contact_id: estado.contato });
      }
      if (tabela === "cron_jobs") {
        if (insercao) {
          estado.insercoes++;
          expect(insercao).toMatchObject({
            organization_id: org, contact_id: contato, kind: "at", job_kind: "followup_turn",
            payload: { source: "reactivation", proposal_id: proposta },
          });
          if (estado.erroInclusao) {
            estado.pendente = estado.conflitoComPendente;
            return recusa(estado.erroInclusao);
          }
          if (estado.recibo === "ausente") return lido(null);
          const linha = { ...insercao, id: "novo", enabled: true };
          if (estado.recibo === "outra empresa") return lido({ ...linha, organization_id: "outra" });
          if (estado.recibo === "outro contato") return lido({ ...linha, contact_id: "outro" });
          if (estado.recibo === "inativo") return lido({ ...linha, enabled: false });
          return lido(linha);
        }
        estado.leituras++;
        expect(filtro).toMatchObject({
          organization_id: org, contact_id: contato, kind: "at", job_kind: "followup_turn", enabled: true,
        });
        if (estado.erroLeitura) return recusa(estado.erroLeitura);
        return lido(estado.pendente ? { id: "anterior" } : null);
      }
      throw new Error("consulta inesperada");
    }
    const builder = {
      select() { return builder; },
      eq(k: string, v: unknown) { filtro[k] = v; return builder; },
      is(k: string, v: unknown) { filtro[k] = v; return builder; },
      limit() { return builder; },
      not() { return builder; },
      gt() { return builder; },
      gte() { return builder; },
      order() { return builder; },
      update(row: Linha) { alteracao = row; return builder; },
      insert(row: Linha) { insercao = row; return builder; },
      maybeSingle: async () => resolver(),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(resolver()).then(resolve),
    };
    return builder;
  };
  mocks.sessao.mockResolvedValue({ from });
  mocks.privado.mockReturnValue({
    from(tabela: string) {
      expect(tabela).toBe("appointment_recovery_receipts");
      return { select() { return this; }, eq() { return this; }, maybeSingle: async () => lido(null) };
    },
  });
  return estado;
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.papel.mockResolvedValue({ ok: true, org: { orgId: org }, user: pessoa });
  mocks.atividade.mockResolvedValue({ ok: true });
  mocks.suporte.mockResolvedValue(null);
});

describe("confirmação do envio de um compromisso", () => {
  it.each([
    [null, "unconfirmed"], ["done", "unconfirmed"], ["outro", "unconfirmed"],
    ["dead", "failed"], ["failed", "failed"], ["pending", "queued"], ["running", "queued"],
  ] as const)("estado real do job %s", async (job, esperado) => {
    const b = banco();
    b.job = job;
    const r = await consultar();
    expect(r.status).toBe(200);
    expect((await r.json()).data.meeting.delivery_state).toBe(esperado);
  });
  it("sem identificador não inventa falha e uma atualização posterior recupera o recibo real", async () => {
    const b = banco();
    b.jobId = null;
    expect((await (await consultar()).json()).data.meeting.delivery_state).toBe("unconfirmed");
    b.entrega = "sent";
    expect((await (await consultar()).json()).data.meeting.delivery_state).toBe("sent");
  });
  it.each([["42501", 403], ["08006", 500]] as const)("consulta recusada %s não confirma envio", async (codigo, http) => {
    const b = banco();
    b.erroJob = codigo;
    const r = await consultar();
    expect(r.status).toBe(http);
    expect(await r.text()).not.toMatch(/detalhe interno|delivery_state/);
  });
});

describe("decisão de reativação e leitura da fila", () => {
  it("confirma agendamento somente com recibo e não reinsere ao repetir a decisão", async () => {
    const b = banco();
    expect((await (await decidir()).json()).data).toMatchObject({ status: "accepted", envio_agendado: true });
    expect((await decidir()).status).toBe(409);
    expect(b.insercoes).toBe(1);
    expect(mocks.privado).not.toHaveBeenCalled();
    expect(mocks.atividade).toHaveBeenCalledTimes(1);
  });
  it.each(["pendente", "sem contato", "descartar"])("preserva o caso válido sem inserção (%s)", async (caso) => {
    const b = banco();
    if (caso === "pendente") b.pendente = true;
    if (caso === "sem contato") b.contato = null;
    const r = await decidir(caso === "descartar" ? "dismiss" : "accept");
    expect(r.status).toBe(200);
    expect((await r.json()).data.envio_agendado).toBe(false);
    expect(b.insercoes).toBe(0);
  });
  it("recusa de permissão na decisão antecede qualquer efeito", async () => {
    const b = banco();
    b.erroDecisao = "42501";
    const r = await decidir();
    expect(r.status).toBe(403);
    expect(await r.text()).not.toContain("detalhe interno");
    expect(b.decisao).toBe("pending");
    expect(mocks.atividade).not.toHaveBeenCalled();
  });
  it.each(["erroLead", "erroLeitura", "erroInclusao"] as const)("42501 após a decisão em %s é uma recusa parcial", async (onde) => {
    const b = banco();
    b[onde] = "42501";
    const r = await decidir();
    expect(r.status).toBe(403);
    const corpo = await r.json();
    expect(corpo.error).toMatchObject({ code: "forbidden", details: {
      decisao_registrada: true, status: "accepted", envio_agendado: false,
    } });
    expect(corpo.error.message).not.toContain("detalhe interno");
    expect(b.decisao).toBe("accepted");
    expect(b.insercoes).toBe(onde === "erroInclusao" ? 1 : 0);
    expect(mocks.atividade).toHaveBeenCalledTimes(1);
    expect(mocks.privado).not.toHaveBeenCalled();
  });
  it.each([true, false])("23505 exige comprovar a pendência sem repetir a gravação (%s)", async (existe) => {
    const b = banco();
    b.erroInclusao = "23505";
    b.conflitoComPendente = existe;
    const r = await decidir();
    expect(r.status).toBe(existe ? 200 : 409);
    const corpo = await r.json();
    if (existe) expect(corpo.data.envio_agendado).toBe(false);
    else expect(corpo.error.details).toMatchObject({ decisao_registrada: true, envio_agendado: false });
    expect(b.leituras).toBe(2);
    expect(b.insercoes).toBe(1);
  });
  it.each(["ausente", "outra empresa", "outro contato", "inativo", "indisponível"])("recibo %s não prova envio", async (tipo) => {
    const b = banco();
    b.recibo = tipo;
    if (tipo === "indisponível") b.erroInclusao = "08006";
    const r = await decidir();
    expect(r.status).toBe(500);
    expect((await r.json()).error.details).toMatchObject({ decisao_registrada: true, envio_agendado: null });
    expect(b.insercoes).toBe(1);
  });
  it("falha de histórico não desfaz a confirmação da fila", async () => {
    const b = banco();
    mocks.atividade.mockResolvedValue({ ok: false, error: "falha" });
    const r = await decidir();
    expect(r.status).toBe(500);
    const corpo = await r.json();
    expect(corpo.error.message).not.toContain("Nada foi enviado");
    expect(corpo.error.details).toMatchObject({ decisao_registrada: true, envio_agendado: true });
    expect(mocks.alerta).toHaveBeenCalledTimes(1);
    expect(b.insercoes).toBe(1);
  });
});
