import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { destinoInstagramDeTeste } from "@/lib/channels/marketing/fixtures/destino-instagram";
import { PATCH } from "./route";

const m = vi.hoisted(() => ({
  config: { MARKETING_PUBLICATION_FLOW: "editorial" },
  role: vi.fn(), support: vi.fn(), read: vi.fn(), rpc: vi.fn(), audit: vi.fn(),
  grants: vi.fn(), media: vi.fn(), lerAtivo: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: m.config }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.support }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: m.rpc,
    from: () => ({
      select() { return this; },
      eq() { return this; },
      maybeSingle: m.read,
    }),
  }),
}));
vi.mock("@/lib/channels/marketing/service", () => ({
  validateAndEnrichAuthorizedTargets: m.grants,
  MarketingServiceError: class extends Error {},
}));
vi.mock("@/lib/marketing/drive-mode", () => ({ validateDriveMediaReferences: m.media }));
vi.mock("@/lib/channels/marketing/media-inspector", () => ({
  assertOrganizationStoragePath: vi.fn(), validateExternalMediaUrl: vi.fn(),
  readDeliveryAsset: m.lerAtivo,
}));

const orgId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const alvo = {
  ...destinoInstagramDeTeste("33333333-3333-4333-8333-333333333333", "conta-hml"),
  account_type: "business", content_type: "feed",
};
const post = {
  id, organization_id: orgId, title: "Foto de teste", content: "Legenda", revision: 3,
  approval_required: true, status: "approved", approved_revision: 3, approved_by: "gestor",
  targets: [alvo], media_items: [{ type: "image", asset_id: "44444444-4444-4444-8444-444444444444" }],
};
const fuso = "America/Sao_Paulo";
const local = "2027-03-22T10:30";
const utc = "2027-03-22T13:30:00.000Z";
const versao = "2027-01-21T02:00:00.042133+00:00";
const anterior = "2027-02-22T15:00:00Z";
const agendada = { ...post, status: "scheduled", scheduled_for: anterior, updated_at: versao };
const nova = { ...agendada, scheduled_for: utc, updated_at: "2027-01-22T13:30:00.492681+00:00" };
const nomeRpc = "fn_marketing_agendamento_condicional";

function enviar(command: string, horario: Record<string, unknown> = {}) {
  const req = new NextRequest(`https://crm.invalid/api/v1/marketing/posts/${id}`, {
    method: "PATCH", headers: { "content-type": "application/json", "x-org-da-aba": orgId },
    body: JSON.stringify({ command, revision: 3, ...horario }),
  });
  return PATCH(req, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-22T13:30:00.000Z"));
  vi.resetAllMocks();
  m.config.MARKETING_PUBLICATION_FLOW = "editorial";
  m.role.mockResolvedValue({ ok: true, user: { id: "gestor" }, org: { orgId, role: "manager" } });
  m.support.mockResolvedValue(null);
  m.read.mockResolvedValue({ data: post, error: null });
  m.grants.mockResolvedValue([alvo]);
  m.lerAtivo.mockResolvedValue({
    media_type: "image", source_kind: "upload", storage_bucket: "whatsapp-media",
    id: post.media_items[0]!.asset_id, storage_path: orgId + "/marketing/foto.jpg", mime_type: "image/jpeg",
  });
  m.rpc.mockResolvedValue({ data: nova, error: null });
});
afterEach(() => { vi.useRealTimers(); });

describe.each(["schedule", "reschedule"])("Horário do PATCH %s", (command) => {
  it.each([
    {}, { scheduled_local_at: "  " }, { scheduled_for: "2027-01-22T13:29:59Z" },
    { scheduled_for: "2027-01-22T13:30:00Z" }, { scheduled_local_at: "2027-01-22T10:29" },
    { scheduled_local_at: local, scheduled_for: "2027-03-22T10:30:00Z" },
    { scheduled_local_at: local, scheduled_for: "2027-03-22T13:30:01Z" },
    { scheduled_local_at: "2027-03-22T10:30:07", scheduled_for: utc },
    { scheduled_local_at: "2027-02-30T10:30" },
    { scheduled_local_at: "2027-03-14T02:30", scheduled_timezone: "America/New_York" },
    { scheduled_local_at: "inválido", scheduled_for: utc },
    { scheduled_timezone: "Planeta/Teste", scheduled_for: utc },
  ])("recusa hora ausente, vencida ou incoerente %j", async (horario) => {
    const resposta = await enviar(command, horario);
    expect(resposta.status).toBe(422);
    expect((await resposta.json()).error.code).toBe("validation_failed");
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it.each([
    [{ scheduled_local_at: local }, utc, local, fuso],
    [{ scheduled_for: utc }, utc, null, fuso],
    [{ scheduled_for: utc, scheduled_local_at: local }, utc, local, fuso],
    [{ scheduled_local_at: "2027-03-22T10:30:07" }, "2027-03-22T13:30:07.000Z", "2027-03-22T10:30:07", fuso],
    [{ scheduled_for: "2027-11-07T06:30:00Z", scheduled_local_at: "2027-11-07T01:30", scheduled_timezone: "America/New_York" },
      "2027-11-07T06:30:00Z", "2027-11-07T01:30", "America/New_York"],
  ] as const)("conserva o instante e a revisão %j", async (horario, instante, civil, zona) => {
    if (command === "reschedule") m.read.mockResolvedValue({ data: agendada });
    m.rpc.mockResolvedValue({ data: { ...nova, scheduled_for: instante } });
    expect((await enviar(command, horario)).status).toBe(200);
    expect(m.role).toHaveBeenCalledWith("manager", expect.anything());
    expect(m.grants).toHaveBeenCalledTimes(1);
    expect(m.media).toHaveBeenCalledTimes(1);
    expect(m.rpc).toHaveBeenCalledTimes(1);
    const mudar = command === "reschedule";
    expect(m.rpc).toHaveBeenCalledWith(mudar ? nomeRpc : "fn_marketing_command", {
      p_org: orgId, p_id: id, p_actor: "gestor", p_revision: 3, p_command: command,
      ...(mudar ? { p_expected_status: "scheduled", p_scheduled_for: anterior, p_updated_at: versao } : {}),
      p_payload: { scheduled_for: instante, scheduled_local_at: mudar ? civil ?? local : civil, scheduled_timezone: zona },
    });
  });

  it("não enfileira se o horário venceu durante a conferência da foto", async () => {
    if (command === "reschedule") m.read.mockResolvedValue({ data: agendada });
    m.media.mockImplementation(async () => { vi.setSystemTime(new Date(utc)); });
    expect((await enviar(command, { scheduled_for: utc })).status).toBe(422);
    expect(m.media).toHaveBeenCalledTimes(1);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("mantém os bloqueios de papel, suporte e pausa antes de interpretar o horário", async () => {
    m.role.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await enviar(command)).status).toBe(403);
    m.support.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await enviar(command)).status).toBe(403);
    m.config.MARKETING_PUBLICATION_FLOW = "off";
    expect((await enviar(command)).status).toBe(409);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe("Conferência de fotos antes de reservar", () => {
  it.each(["approve", "schedule", "reschedule"])("recusa Story com legenda antes de %s", async (acao) => {
    const story = { ...alvo, content_type: "story" };
    m.grants.mockResolvedValue([story]);
    m.read.mockResolvedValue({ data: { ...(acao === "reschedule" ? agendada : post), targets: [story] } });
    const res = await enviar(acao, { scheduled_for: utc });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toContain("Story");
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("confere o formato do ativo efetivo na empresa e na marca da aba", async () => {
    const marca = "55555555-5555-4555-8555-555555555555";
    const extra = { type: "image", asset_id: "66666666-6666-4666-8666-666666666666" };
    const versao = { ...post, brand_id: marca, target_overrides: {
      [alvo.connection_id + ":" + alvo.destination_id]: { media_items: [extra] },
    } };
    m.read.mockResolvedValueOnce({ data: versao }).mockResolvedValueOnce({
      data: { id: marca, organization_id: orgId, require_approval: false },
    });
    m.lerAtivo.mockResolvedValue({ id: extra.asset_id, media_type: "image", source_kind: "upload",
      storage_bucket: "whatsapp-media", storage_path: orgId + "/marketing/arte.webp", mime_type: "image/webp" });
    const res = await enviar("schedule", { scheduled_for: utc });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toContain("JPEG ou PNG");
    expect(m.lerAtivo).toHaveBeenCalledWith(expect.anything(), orgId, extra, marca);
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it("não impede editar uma foto em rascunho nem consultar uma submissão incerta", async () => {
    m.grants.mockResolvedValue([{ ...alvo, content_type: "story" }]);
    expect((await enviar("save", { payload: { title: "Ajustar foto" } })).status).toBe(200);
    expect((await enviar("retry")).status).toBe(200);
    expect(m.lerAtivo).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledTimes(2);
  });
});

describe("Cancelamento confirmado pela fila", () => {
  const cancelada = { ...nova, status: "cancelled" };
  beforeEach(() => {
    m.read.mockResolvedValue({ data: { ...agendada, scheduled_for: utc } });
  });
  it("mantém o horário no histórico e audita a operação confirmada uma vez", async () => {
    m.rpc.mockResolvedValue({ data: cancelada, error: null });
    const res = await enviar("cancel");
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ id, status: "cancelled", scheduled_for: utc });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith(nomeRpc, {
      p_id: id, p_org: orgId, p_revision: 3, p_command: "cancel", p_actor: "gestor",
      p_expected_status: "scheduled", p_updated_at: versao, p_scheduled_for: utc, p_payload: { confirm_cancel: true },
    });
    expect(m.grants).not.toHaveBeenCalled();
    expect(m.media).not.toHaveBeenCalled();
    expect(m.audit).toHaveBeenCalledTimes(1);
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "marketing.post_cancelled", organizationId: orgId, resourceId: id,
    }));
  });

  it.each([
    ["vazio", null],
    ["sem estado", { id, organization_id: orgId, revision: 3 }],
    ["ainda na fila", { ...cancelada, status: "scheduled" }],
    ["de outra empresa", { ...cancelada, organization_id: id }],
    ["de outra postagem", { ...cancelada, id: orgId }],
    ["de outra versão", { ...cancelada, revision: 4 }],
    ["sem prova da atualização", { ...cancelada, updated_at: null }],
    ["com outro horário", { ...cancelada, scheduled_for: anterior }],
  ] as const)("não confirma o cancelamento com recibo %s", async (_causa, data) => {
    m.rpc.mockResolvedValue({ data, error: null });
    const res = await enviar("cancel");
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("state_conflict");
    expect(body.data).toBeUndefined();
    expect(m.rpc).toHaveBeenCalledTimes(1);
    expect(m.audit).not.toHaveBeenCalled();
  });
});

describe.each(["cancel", "reschedule"])("A versão do relógio na RPC de %s", (command) => {
  beforeEach(() => { m.read.mockResolvedValue({ data: agendada }); });

  it.each([
    { expected_scheduled_for: anterior },
    { expected_updated_at: versao },
    { expected_scheduled_for: utc, expected_updated_at: versao },
    { expected_scheduled_for: anterior, expected_updated_at: "2027-01-21T02:00:00.042134Z" },
  ])("recusa versão incompleta ou antiga antes de conferir a mídia %#", async (lida) => {
    const res = await enviar(command, { scheduled_for: utc, ...lida });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("marketing_revisao_desatualizada");
    expect(m.media).not.toHaveBeenCalled();
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it.each([["55P03", 409], ["42501", 403], ["PGRST202", 409], ["42883", 409], ["22023", 422], ["P0001", 409]] as const)(
    "não volta à RPC antiga em bloqueio ou indisponibilidade %s", async (code, status) => {
      m.rpc.mockResolvedValue({ error: { code, message: "recusa de ensaio" } });
      const res = await enviar(command, { scheduled_for: utc, expected_scheduled_for: anterior,
        expected_updated_at: "2027-01-20T23:00:00.042133-03:00" });
      expect(res.status).toBe(status);
      expect(m.rpc).toHaveBeenCalledExactlyOnceWith(nomeRpc, expect.objectContaining({
        p_expected_status: "scheduled", p_scheduled_for: anterior, p_updated_at: versao,
        p_org: orgId, p_actor: "gestor", p_id: id, p_revision: 3,
      }));
      expect(m.audit).not.toHaveBeenCalled();
    },
  );
});

it("a rota nunca cancela implicitamente para salvar, nem aceita recusa de confirmação", async () => {
  for (const comando of ["cancel", "cancel_and_save"]) {
    expect((await enviar(comando, { confirm_cancel: false })).status).toBe(422);
  }
  expect(m.rpc).not.toHaveBeenCalled();
  expect(m.audit).not.toHaveBeenCalled();
});

it("não declara reserva sem confirmação do instante e da versão", async () => {
  m.read.mockResolvedValue({ data: agendada });
  for (const recibo of [null, agendada, { ...nova, updated_at: null }, { ...nova, approved_revision: null }]) {
    m.rpc.mockResolvedValue({ data: recibo });
    const res = await enviar("reschedule", { scheduled_for: utc });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("state_conflict");
  }
  expect(m.rpc).toHaveBeenCalledTimes(4);
  expect(m.audit).not.toHaveBeenCalled();
});
