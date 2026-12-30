// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { importCalendarIcsAction, saveCalendarEventAction } from "./actions";

const m = vi.hoisted(() => ({
  role: vi.fn(), support: vi.fn(), upsert: vi.fn(), insert: vi.fn(),
  result: vi.fn(), audit: vi.fn(), refresh: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.role }));
vi.mock("@/lib/impersonate/support", () => ({ supportWriteError: m.support }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => ({ upsert: m.upsert, insert: m.insert }) }),
}));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/marketing/queries", () => ({}));
vi.mock("@/lib/marketing/report-schedule", () => ({}));
vi.mock("@/lib/email/roteador", () => ({}));
vi.mock("@/lib/marketing/external-links", () => ({}));
vi.mock("@/lib/marketing/interactions", () => ({}));
vi.mock("@/lib/channels/marketing/store", () => ({}));
vi.mock("@/app/app/marketing/_lib/context", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: m.refresh }));

const orgIdDaAba = "693bea27-3924-4987-8bcd-6434c6187a33";
const outra = "8b61cbf3-af4d-4dda-97ce-6efba70d05a4";
const avulso = "BEGIN:VEVENT\r\nUID:avulso@teste\r\nSUMMARY:Feira\r\nDTSTART;VALUE=DATE:20270322\r\nDTEND;VALUE=DATE:20270324\r\nEND:VEVENT";
const conteudo = (dados: string) => "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" + dados + "\r\nEND:VCALENDAR\r\n";
const arquivo = { orgIdDaAba, icsContent: conteudo(avulso) };
const evento = { orgIdDaAba, startsOn: "2028-02-29", eventType: "seasonal", title: "Feira" };

beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue({ ok: true, org: { orgId: orgIdDaAba }, user: { id: outra } });
  m.upsert.mockReturnValue({ select: m.result });
  m.insert.mockResolvedValue({ error: null });
});

describe("Gravação do calendário pela tela", () => {
  it("grava uma vez por identificador, trata o fim exclusivo e ignora as postagens exportadas", async () => {
    const post = avulso.replace("Feira", "[POSTAGEM] Post").replace("avulso@", "post@");
    m.result.mockResolvedValue({ data: [{ id: outra, external_uid: "avulso@teste" }], error: null });
    const result = await importCalendarIcsAction({ orgIdDaAba, icsContent: conteudo([avulso, post, avulso].join("\r\n")) });
    expect(result).toEqual({ ok: true, data: { importedCount: 1 } });
    expect(m.upsert).toHaveBeenCalledWith([expect.objectContaining({
      organization_id: orgIdDaAba, starts_on: "2027-03-22", ends_on: "2027-03-23", external_uid: "avulso@teste",
    })], { onConflict: "organization_id,external_uid" });
    expect(m.upsert.mock.calls[0]![0][0]).not.toHaveProperty("brand_id");
    expect(m.upsert.mock.calls[0]![0][0]).not.toHaveProperty("campaign_id");
    expect(m.audit).toHaveBeenCalledOnce();
    expect(m.refresh).toHaveBeenCalledOnce();
  });
  it.each([
    { data: null, error: { code: "42P10" } }, { data: [], error: null },
    { data: [{ id: outra, external_uid: "outro@teste" }], error: null },
  ])("não confirma importação sem a devolução dos eventos", async (resposta) => {
    m.result.mockResolvedValue(resposta);
    expect((await importCalendarIcsAction(arquivo)).ok).toBe(false);
    expect(m.upsert).toHaveBeenCalledOnce();
    expect(m.audit).not.toHaveBeenCalled();
    expect(m.refresh).not.toHaveBeenCalled();
  });
  it("recusa troca de empresa, ausência de permissão e suporte somente leitura", async () => {
    expect((await importCalendarIcsAction({ ...arquivo, orgIdDaAba: outra })).ok).toBe(false);
    expect((await saveCalendarEventAction({ ...evento, orgIdDaAba: outra })).ok).toBe(false);
    m.support.mockReturnValue("Somente leitura");
    expect((await importCalendarIcsAction(arquivo)).ok).toBe(false);
    m.role.mockResolvedValue({ ok: false });
    expect((await importCalendarIcsAction(arquivo)).ok).toBe(false);
    expect(m.upsert).not.toHaveBeenCalled();
    expect(m.insert).not.toHaveBeenCalled();
  });
  it("não grava datas sazonais inválidas nem término anterior ao início", async () => {
    expect((await saveCalendarEventAction({ ...evento, startsOn: "2027-02-29" })).ok).toBe(false);
    expect((await saveCalendarEventAction({ ...evento, endsOn: "2028-02-28" })).ok).toBe(false);
    expect(m.insert).not.toHaveBeenCalled();
    expect((await saveCalendarEventAction(evento)).ok).toBe(true);
    expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({ starts_on: "2028-02-29", ends_on: "2028-02-29" }));
  });
});
