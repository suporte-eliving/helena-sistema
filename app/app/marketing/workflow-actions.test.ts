import { beforeEach, describe, expect, it, vi } from "vitest";

import { destinoInstagramDeTeste } from "@/lib/channels/marketing/fixtures/destino-instagram";

import {
  addMarketingPostCommentAction,
  createExternalApprovalLinkAction,
  saveMarketingPostDraftAction,
  transitionMarketingPostWorkflowAction,
} from "./workflow-actions";

const m = vi.hoisted(() => ({
  env: { MARKETING_PUBLICATION_FLOW: "editorial" },
  role: vi.fn(), read: vi.fn(), insert: vi.fn(), eq: vi.fn(), entregas: vi.fn(),
  combinado: vi.fn(), save: vi.fn(), approve: vi.fn(), schedule: vi.fn(), cancel: vi.fn(), worker: vi.fn(),
  change: vi.fn(), retry: vi.fn(), review: vi.fn(), create: vi.fn(), reschedule: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: m.env }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.role }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: () => null }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (tabela: string) => tabela === "marketing_deliveries" ? {
      select(campos: string, opcoes: unknown) {
        const filtros: Record<string, unknown> = {};
        return {
          eq(k: string, v: unknown) { filtros[k] = v; return this; },
          then(resolve: (result: unknown) => void) { resolve(m.entregas(campos, opcoes, filtros)); },
        };
      },
    } : ({
      select() { return this; },
      eq(...args: unknown[]) { m.eq(...args); return this; },
      neq() { return this; }, gte() { return this; }, lte() { return { data: [] }; },
      maybeSingle: m.read,
      insert: m.insert,
    }),
  }),
}));
vi.mock("@/lib/channels/marketing/worker", () => ({ runMarketingWorker: m.worker }));
vi.mock("@/lib/channels/marketing/service", () => ({
  cancelarESalvarRascunho: m.combinado,
  approveMarketingPost: m.approve, scheduleMarketingPost: m.schedule,
  cancelMarketingPost: m.cancel, retryMarketingPost: m.retry, createMarketingPost: m.create,
  rescheduleMarketingPost: m.reschedule, saveMarketingPost: m.save,
  submitMarketingPostForReview: m.review, requestChangesOnMarketingPost: m.change,
  duplicateMarketingPost: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/marketing/drive", () => ({ readDriveAsset: vi.fn() }));
vi.mock("@/lib/marketing/drive-delivery", () => ({ createDriveDeliveryUrl: vi.fn() }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: vi.fn() }));

const organizationId = "11111111-1111-4111-8111-111111111111";
const postId = "22222222-2222-4222-8222-222222222222";
const anterior = "2099-01-01T10:00:00Z";
const novo = "2099-01-01T16:00:00.000Z";
const versao = "2028-12-31T14:28:38.111444+00:00";
const reserva = { expectedScheduledFor: anterior, expectedUpdatedAt: versao };
const alvo = destinoInstagramDeTeste("33333333-3333-4333-8333-333333333333", "conta");
const atual = { id: postId, updated_at: versao, organization_id: organizationId, entry_kind: "post",
  revision: 8, status: "review", approval_required: true, targets: [alvo] };
const agendada = { ...atual, status: "scheduled", approved_revision: 8, scheduled_for: anterior };
const entrega = { ...alvo, post_id: postId, organization_id: organizationId, revision: 8,
  scheduled_for: anterior, status: "queued" };
const payload = { title: "Rascunho", content: "Conteúdo conferido" };
const agendar = (operation: string, expectedRevision = 8) =>
  transitionMarketingPostWorkflowAction({ postId, operation, expectedRevision, localDateTime: "2099-01-01T16:00", timeZone: "UTC",
    ...(operation === "cancel" || operation === "reschedule" ? reserva : {}),
    ...(operation === "cancel" ? { confirmCancel: true } : {}) });

beforeEach(() => {
  vi.resetAllMocks();
  m.env.MARKETING_PUBLICATION_FLOW = "editorial";
  m.role.mockResolvedValue({ ok: true, org: { orgId: organizationId, role: "manager" }, user: { id: "gestor" } });
  m.read.mockResolvedValue({ data: atual, error: null });
  m.approve.mockResolvedValue({ ...atual, status: "approved", approved_revision: 8 });
  m.schedule.mockResolvedValue({ ...agendada, scheduled_for: novo });
  m.reschedule.mockResolvedValue({ ...agendada, scheduled_for: novo });
  m.entregas.mockReturnValue({ data: [entrega], count: 1 });
});

function semEfeito() {
  for (const fn of [m.save, m.cancel, m.approve, m.schedule, m.worker, m.change, m.retry,
    m.review, m.create, m.reschedule, m.insert, m.combinado]) expect(fn).not.toHaveBeenCalled();
}

describe("Cada decisão corresponde à versão exibida", () => {
  const cancelada = { ...agendada, organization_id: organizationId, status: "cancelled" };
  const editarAgendada = () => saveMarketingPostDraftAction({
    organizationId, postId, expectedRevision: 8, payload,
  });
  it.each([
    null, {}, { ...cancelada, id: organizationId }, { ...cancelada, organization_id: postId },
    { ...cancelada, revision: 9 }, { ...cancelada, status: "scheduled" },
  ])("recusa recibo incoerente no cancelamento explícito e nunca cancela na edição (%#)", async (recibo) => {
    m.read.mockResolvedValue({ data: agendada });
    m.cancel.mockResolvedValue(recibo);
    expect(await editarAgendada()).toMatchObject({ ok: false, error: expect.stringContaining("cancele") });
    semEfeito();
    expect(await agendar("cancel")).toMatchObject({ ok: false, error: expect.stringContaining("confirmar o cancelamento") });
    expect(m.cancel).toHaveBeenCalledOnce();
    expect(m.save).not.toHaveBeenCalled();
    expect(m.worker).not.toHaveBeenCalled();
  });

  it("exige cancelamento explícito antes de salvar a revisão seguinte", async () => {
    m.read.mockResolvedValue({ data: agendada });
    m.cancel.mockResolvedValue(cancelada);
    expect((await editarAgendada()).ok).toBe(false);
    semEfeito();
    expect(await agendar("cancel")).toEqual({ ok: true, data: { status: "cancelled" } });
    expect(m.save).not.toHaveBeenCalled();
    m.read.mockResolvedValue({ data: cancelada });
    m.save.mockResolvedValue({ ...cancelada, status: "draft", revision: 9 });
    expect(await editarAgendada()).toEqual({ ok: true, data: { status: "draft", revision: 9, postId } });
    expect(m.save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: postId, revision: 8 }));
    expect(m.cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ organizationId }), {
      id: postId, revision: 8, reserva,
    });
    expect(m.worker).not.toHaveBeenCalled();
  });

  it.each(["erro", "sem linha", "outra empresa", "outra revisão", "ainda agendada"])(
    "não confirma falha na edição posterior ao cancelamento nem repete o cancelamento (%s)", async (falha) => {
      m.read.mockResolvedValue({ data: cancelada });
      if (falha === "erro") m.save.mockRejectedValue(new Error("falha simulada"));
      else m.save.mockResolvedValue(falha === "sem linha" ? null : {
        ...cancelada, status: falha === "ainda agendada" ? "scheduled" : "draft",
        organization_id: falha === "outra empresa" ? postId : organizationId,
        revision: falha === "outra revisão" ? 10 : 9,
      });
      expect((await editarAgendada()).ok).toBe(false);
      expect(m.cancel).not.toHaveBeenCalled();
      expect(m.save).toHaveBeenCalledOnce();
      expect(m.schedule).not.toHaveBeenCalled();
      expect(m.retry).not.toHaveBeenCalled();
      expect(m.worker).not.toHaveBeenCalled();
    },
  );

  it.each(["reschedule", "cancel"])("confere a data exibida mesmo sem troca de revisão em %s", async (operation) => {
    m.read.mockResolvedValue({ data: agendada });
    for (const expectedScheduledFor of [undefined, novo]) {
      expect(await transitionMarketingPostWorkflowAction({
        postId, operation, expectedRevision: 8, localDateTime: "2099-01-01T16:00", timeZone: "UTC", expectedScheduledFor, expectedUpdatedAt: versao, confirmCancel: true,
      })).toMatchObject({ ok: false });
    }
    expect(m.entregas).not.toHaveBeenCalled();
    semEfeito();
  });

  it.each(["cancel", "reschedule"])("não confunde microssegundos da versão em %s", async (operation) => {
    m.read.mockResolvedValue({ data: agendada });
    for (const expectedUpdatedAt of [undefined, "2028-12-31T14:28:38.111445Z"]) {
      expect((await transitionMarketingPostWorkflowAction({
        postId, operation, expectedRevision: 8, localDateTime: "2099-01-01T16:00", timeZone: "UTC",
        confirmCancel: true, expectedScheduledFor: anterior, expectedUpdatedAt,
      })).ok).toBe(false);
    }
    semEfeito();
  });

  it("a operação da tela precisa da confirmação explícita para cancelar", async () => {
    m.read.mockResolvedValue({ data: agendada });
    expect((await transitionMarketingPostWorkflowAction({
      postId, expectedRevision: 8, operation: "cancel", ...reserva,
    })).ok).toBe(false);
    semEfeito();
  });

  it("não transforma uma ação de uma aba desatualizada em outro comando", async () => {
    m.read.mockResolvedValue({ data: agendada });
    expect((await agendar("schedule")).ok).toBe(false);
    expect((await agendar("publish_now")).ok).toBe(false);
    expect((await agendar("approve")).ok).toBe(false);
    m.read.mockResolvedValue({ data: { ...agendada, status: "approved" } });
    expect((await agendar("reschedule")).ok).toBe(false);
    semEfeito();
  });

  it("reagenda somente a revisão aprovada e todos os destinos que ainda estão na fila", async () => {
    m.read.mockResolvedValue({ data: { ...agendada,
      targets: [alvo, { ...alvo, destination_id: "segunda" }] } });
    m.entregas.mockReturnValue({ count: 2, data: [entrega, { ...entrega, destination_id: "segunda" }] });
    expect(await agendar("reschedule")).toMatchObject({ ok: true, data: { status: "scheduled", scheduledFor: novo, updatedAt: versao } });
    expect(m.entregas).toHaveBeenCalledWith(expect.stringContaining("destination_id"),
      { count: "exact" }, { organization_id: organizationId, post_id: postId, revision: 8 });
    expect(m.reschedule).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ organizationId }),
      { id: postId, revision: 8, reserva, scheduledLocalAt: "2099-01-01T16:00", scheduledTimezone: "UTC" });
    for (const fn of [m.save, m.approve, m.schedule, m.cancel, m.worker]) expect(fn).not.toHaveBeenCalled();
  });

  it.each([
    { data: [entrega], count: 1, error: { message: "leitura indisponível" } },
    { data: [entrega], count: null }, { data: [entrega], count: 2 }, { data: [], count: 0 },
    ...[{ organization_id: postId }, { revision: 7 }, { status: "sending" }, { status: "awaiting_reconciliation" },
      { destination_id: "outra" }, { scheduled_for: novo }].map((extra) => ({ data: [{ ...entrega, ...extra }], count: 1 })),
  ])("não reagenda com entregas incompletas ou divergentes %#", async (retorno) => {
    m.read.mockResolvedValue({ data: agendada });
    m.entregas.mockReturnValue(retorno);
    expect(await agendar("reschedule")).toMatchObject({ ok: false, error: expect.stringContaining("confirmar o horário") });
    semEfeito();
  });

  it.each([null, {}, { ...agendada, scheduled_for: anterior }, { ...agendada, scheduled_for: novo, id: organizationId },
    { ...agendada, scheduled_for: novo, revision: 9 }, { ...agendada, scheduled_for: novo, approved_revision: 7 },
    { ...agendada, scheduled_for: novo, organization_id: postId }, { ...agendada, scheduled_for: novo, status: "draft" },
  ])("não informa reagendamento sem recibo exato da reserva %#", async (recibo) => {
    m.read.mockResolvedValue({ data: agendada });
    m.reschedule.mockResolvedValue(recibo);
    expect(await agendar("reschedule")).toMatchObject({ ok: false, error: expect.stringContaining("confirmar o horário") });
    expect(m.reschedule).toHaveBeenCalledOnce();
    expect(m.schedule).not.toHaveBeenCalled();
    expect(m.worker).not.toHaveBeenCalled();
  });

  it.each(["review", "approve", "request_changes", "cancel", "retry", "schedule", "reschedule", "publish_now"])(
    "recusa %s de uma aba desatualizada antes de qualquer efeito",
    async (op) => {
      expect(await agendar(op, 7)).toMatchObject({ ok: false, error: expect.stringContaining("mudou") });
      expect(m.eq).toHaveBeenCalledWith("organization_id", organizationId);
      semEfeito();
    },
  );
  it("exige perfil de gestão e versão explícita", async () => {
    expect((await transitionMarketingPostWorkflowAction({ postId, operation: "approve" })).ok).toBe(false);
    m.role.mockResolvedValue({ ok: false });
    expect((await agendar("approve")).ok).toBe(false);
    expect(m.role).toHaveBeenCalledWith("manager");
    expect(m.read).not.toHaveBeenCalled();
    semEfeito();
  });
  it("não perde o agendamento ao salvar uma edição desatualizada nem muda de empresa", async () => {
    m.read.mockResolvedValue({ data: { ...atual, status: "scheduled" } });
    expect((await saveMarketingPostDraftAction({ organizationId, postId, expectedRevision: 7, payload })).ok).toBe(false);
    expect((await saveMarketingPostDraftAction({ organizationId: postId, payload })).ok).toBe(false);
    semEfeito();
  });
  it("não baixa a exigência de aprovação de uma peça existente", async () => {
    expect((await saveMarketingPostDraftAction({ organizationId, postId, expectedRevision: 8,
      payload: { ...payload, approval_required: false } })).ok).toBe(false);
    semEfeito();
  });
  it("salva conteúdo para nova revisão sem reutilizar a aprovação anterior", async () => {
    m.save.mockResolvedValue({ ...atual, revision: 9, status: "draft" });
    expect(await saveMarketingPostDraftAction({ organizationId, postId, expectedRevision: 8, payload }))
      .toMatchObject({ ok: true, data: { postId, revision: 9 } });
    expect(m.save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: postId, revision: 8 }));
    expect(m.approve).not.toHaveBeenCalled();
  });
  it("não move comentário ou link de aprovação para outra revisão", async () => {
    expect((await addMarketingPostCommentAction({ postId, expectedRevision: 7, body: "Comentário" })).ok).toBe(false);
    expect(await createExternalApprovalLinkAction({ postId, expectedRevision: 7 }))
      .toMatchObject({ ok: false, error: expect.stringContaining("mudou") });
    semEfeito();
  });
  it.each(["schedule", "reschedule", "publish_now"])("não aprova automaticamente ao pedir %s", async (operation) => {
    expect((await agendar(operation)).ok).toBe(false);
    m.read.mockResolvedValue({ data: { ...atual, status: "approved", approved_revision: 7 } });
    expect((await agendar(operation)).ok).toBe(false);
    semEfeito();
  });
  it("a aprovação explícita não agenda nem publica", async () => {
    expect(await agendar("approve")).toMatchObject({ ok: true, data: { status: "approved" } });
    expect(m.approve).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: postId, revision: 8 }));
    expect(m.schedule).not.toHaveBeenCalled();
    expect(m.worker).not.toHaveBeenCalled();
  });
  it.each([
    ["retry", "failed", m.retry],
    ["publish_now", "approved", m.schedule],
  ] as const)("registra %s para o post %s sem executar a fila geral", async (op, status, registrar) => {
    m.read.mockResolvedValue({ data: { ...atual, status, approved_revision: 8 } });
    registrar.mockResolvedValue({ ...atual, status: "scheduled" });
    expect(await agendar(op)).toMatchObject({ ok: true, data: { status: "scheduled" } });
    expect(registrar).toHaveBeenCalledWith(expect.objectContaining({ organizationId }),
      expect.objectContaining({ id: postId, revision: 8 }));
    expect(m.worker).not.toHaveBeenCalled();
  });

  it.each([
    ["schedule", undefined, "UTC"],
    ["schedule", "", "UTC"],
    ["reschedule", "  ", "UTC"],
    ["schedule", "2099-02-30T10:00", "UTC"],
    ["schedule", "2099-03-01T10:00", "Fuso/Inexistente"],
    ["reschedule", "2099-01-01T10:00", "UTC"],
    ["schedule", "2099-01-01T10:00:30", "UTC"],
  ] as const)("não reserva um horário omitido, inválido ou vencido em %s (%s em %s)", async (operation, localDateTime, timeZone) => {
    m.read.mockResolvedValue({ data: {
      ...atual, status: operation === "schedule" ? "approved" : "scheduled",
      approved_revision: 8, scheduled_for: anterior, scheduled_local_at: "2099-12-24T18:00", scheduled_timezone: "UTC",
    } });
    const relogio = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2099-01-01T10:00:30Z"));
    try {
      expect(await transitionMarketingPostWorkflowAction({
        postId, operation, expectedRevision: 8, localDateTime, timeZone, ...reserva,
      })).toMatchObject({ ok: false });
      semEfeito();
    } finally {
      relogio.mockRestore();
    }
  });

  it("conserva o fuso configurado do post quando o formulário não o repete", async () => {
    m.read.mockResolvedValue({ data: { ...atual, status: "approved", approved_revision: 8,
      scheduled_timezone: "America/Sao_Paulo" } });
    m.schedule.mockResolvedValue({ ...agendada, scheduled_for: "2099-06-10T14:15:30Z" });
    expect(await transitionMarketingPostWorkflowAction({
      postId, operation: "schedule", expectedRevision: 8, localDateTime: "2099-06-10T11:15:30",
    })).toMatchObject({ ok: true, data: { status: "scheduled" } });
    expect(m.schedule).toHaveBeenCalledWith(expect.objectContaining({ organizationId }),
      expect.objectContaining({ scheduledLocalAt: "2099-06-10T11:15:30", scheduledTimezone: "America/Sao_Paulo" }));
    expect(m.worker).not.toHaveBeenCalled();
  });

  it("a operação imediata continua explícita e independente do campo de horário", async () => {
    m.read.mockResolvedValue({ data: { ...atual, status: "approved", approved_revision: 8 } });
    expect(await transitionMarketingPostWorkflowAction({
      postId, operation: "publish_now", expectedRevision: 8, localDateTime: "",
    })).toMatchObject({ ok: true, data: { status: "scheduled" } });
    expect(m.schedule).toHaveBeenCalledWith(expect.objectContaining({ organizationId }),
      expect.objectContaining({ publishNow: true, scheduledLocalAt: undefined }));
    expect(m.worker).not.toHaveBeenCalled();
  });

  it("agenda a revisão aprovada sem gerar outra revisão", async () => {
    m.read.mockResolvedValue({ data: { ...atual, status: "approved", approved_revision: 8 } });
    expect((await agendar("schedule")).ok).toBe(true);
    expect(m.approve).not.toHaveBeenCalled();
    expect(m.schedule).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: postId, revision: 8 }));
    expect(m.worker).not.toHaveBeenCalled();
  });
  it.each([
    ["off", "schedule"], ["off", "publish_now"],
    ["videos", "schedule"], ["videos", "publish_now"],
  ] as const)("preserva o rascunho com a fila editorial pausada em %s ao pedir %s", async (fluxo, comando) => {
    m.env.MARKETING_PUBLICATION_FLOW = fluxo;
    m.read.mockResolvedValue({ data: { ...atual, status: "draft", approval_required: false } });

    expect(await agendar(comando)).toEqual({
      ok: false,
      error: "A fila editorial está pausada. A postagem não foi agendada. Confira o fluxo de publicação com o administrador.",
    });
    expect(m.read).not.toHaveBeenCalled();
    semEfeito();
  });

  it("mantém o agendamento para um rascunho com dispensa explícita de revisão", async () => {
    m.read.mockResolvedValue({ data: { ...atual, status: "draft", approval_required: false } });
    expect((await agendar("schedule")).ok).toBe(true);
    expect(m.approve).toHaveBeenCalledTimes(1);
    expect(m.schedule).toHaveBeenCalledTimes(1);
  });
});

describe("Cancelar e salvar como rascunho em uma única operação", () => {
  const completa = {
    ...agendada,
    due_at: "2099-01-01T15:11:12.123456+00:00",
    tags: ["Exemplo, com vírgula", "Teste"],
    media_items: [
      { type: "image", asset_id: organizationId, alt_text: "Primeira foto" },
      { type: "image", asset_id: postId, alt_text: "Segunda foto" },
    ],
    target_overrides: {
      conta: { custom_content: "", media_items: [{ type: "video", asset_id: postId, drive_version: "v4" }] },
    },
  };
  const opcoes = { confirmCancel: true, ...reserva, preservar: ["due_at", "tags", "media_items", "targets", "target_overrides"] };
  const pedido = { organizationId, postId, expectedRevision: 8, payload, cancelarESalvar: opcoes };
  const recibo = { organization_id: organizationId, id: postId, revision: 9, status: "draft", approved_revision: null, scheduled_for: null };

  it("usa a revisão original para campos mascarados ou de precisão reduzida no formulário", async () => {
    m.read.mockResolvedValue({ data: completa });
    m.combinado.mockResolvedValue(recibo);
    expect(await saveMarketingPostDraftAction(pedido)).toEqual({ ok: true, data: { postId, revision: 9, status: "draft" } });
    expect(m.eq).toHaveBeenCalledWith("organization_id", organizationId);
    expect(m.combinado).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ organizationId }), {
      id: postId, revision: 8, confirmCancel: true, reserva,
      payload: expect.objectContaining({
        ...payload, due_at: completa.due_at, media_items: completa.media_items, tags: completa.tags,
        targets: completa.targets, target_overrides: completa.target_overrides, scheduled_local_at: null,
      }),
    });
    expect(m.save).not.toHaveBeenCalled();
    expect(m.cancel).not.toHaveBeenCalled();
    expect(m.worker).not.toHaveBeenCalled();
  });

  it.each([
    { postId: undefined }, { expectedRevision: undefined }, { organizationId: postId },
    { cancelarESalvar: { ...opcoes, confirmCancel: false } },
    { cancelarESalvar: { ...opcoes, expectedScheduledFor: novo } },
    { cancelarESalvar: { ...opcoes, expectedUpdatedAt: "2028-12-31T14:28:38.111445Z" } },
    { cancelarESalvar: { ...opcoes, preservar: ["status"] } },
    { payload: { ...payload, approval_required: false } }, { payload: { ...payload, title: " " } },
  ])("rejeita a edição inválida, sem confirmação ou desatualizada (%#)", async (mudanca) => {
    m.read.mockResolvedValue({ data: completa });
    expect((await saveMarketingPostDraftAction({ ...pedido, ...mudanca })).ok).toBe(false);
    semEfeito();
  });

  it.each([{ status: "cancelled" }, { status: "processing" }, { approved_revision: 7 }, { organization_id: postId }])(
    "não transforma em salvamento comum quando uma condição mudou (%#)", async (mudanca) => {
      m.read.mockResolvedValue({ data: { ...completa, ...mudanca } });
      expect((await saveMarketingPostDraftAction(pedido)).ok).toBe(false);
      semEfeito();
    },
  );

  it.each([null, { ...recibo, revision: 8 }, { ...recibo, scheduled_for: anterior }, { ...recibo, approved_revision: 8 }])(
    "não confirma gravação incompleta nem repete os comandos (%#)", async (resultado) => {
      m.read.mockResolvedValue({ data: completa });
      m.combinado.mockResolvedValue(resultado);
      expect((await saveMarketingPostDraftAction(pedido)).ok).toBe(false);
      expect(m.combinado).toHaveBeenCalledOnce();
      expect(m.cancel).not.toHaveBeenCalled();
      expect(m.save).not.toHaveBeenCalled();
      expect(m.worker).not.toHaveBeenCalled();
    },
  );
});
