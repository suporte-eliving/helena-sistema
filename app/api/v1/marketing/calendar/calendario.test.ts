// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET, POST } from "./route";
import { GET as exportar, POST as importar } from "./ics/route";
import { parseIcsCalendarEvents } from "@/lib/marketing/ics";

const m = vi.hoisted(() => ({
  acesso: vi.fn(), consulta: vi.fn(), gravacao: vi.fn(), suporte: vi.fn(), auditoria: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.acesso }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.suporte }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.gravacao }));
vi.mock("@/lib/audit", () => ({ audit: m.auditoria }));
vi.mock("@/lib/marketing/queries", () => ({ getMarketingCalendarRange: m.consulta }));

const org = "693bea27-3924-4987-8bcd-6434c6187a33";
const outra = "8b61cbf3-af4d-4dda-97ce-6efba70d05a4";
const marca = "237dfd53-07df-4262-aa4f-a0460394d27f";
const evento = { title: "Teste local", starts_on: "2028-02-29" };

function req(query = "", empresa: string | null = org, body?: object, method?: string) {
  return new NextRequest("http://localhost/api/v1/marketing/calendar?" + query, {
    method: method ?? (body ? "POST" : "GET"),
    headers: empresa === null ? {} : { "X-Org-Da-Aba": empresa },
    ...(body && { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  m.acesso.mockResolvedValue({ ok: true, org: { orgId: org, name: "Unidade" }, user: { id: org } });
  m.consulta.mockResolvedValue({ editorialEntries: [], seasonalEvents: [] });
  m.suporte.mockResolvedValue(null);
});

describe("Calendário editorial por empresa", () => {
  it.each([GET, exportar])("confere todas as declarações antes de consultar", async (ler) => {
    expect((await ler(req("", outra))).status).toBe(409);
    expect((await ler(req("organization_id=" + outra, null))).status).toBe(409);
    expect((await ler(req("organization_id=" + outra + "&organization_id=" + org))).status).toBe(409);
    expect((await ler(req("organization_id=inválida", null))).status).toBe(422);
    expect((await ler(req("from=2028-11-30T00:00:00Z&to=2028-11-01T00:00:00Z"))).status).toBe(422);
    expect(m.consulta).not.toHaveBeenCalled();
  });
  it("bloqueia edição, exclusão e importação na aba desatualizada", async () => {
    expect((await POST(req("", outra, evento))).status).toBe(409);
    expect((await DELETE(req("id=" + marca, outra, undefined, "DELETE"))).status).toBe(409);
    expect((await importar(req("", outra, { ics_content: "BEGIN:VCALENDAR" }))).status).toBe(409);
    expect(m.gravacao).not.toHaveBeenCalled();
    expect(m.auditoria).not.toHaveBeenCalled();
  });
  it("mantém o controle de acesso da sessão", async () => {
    m.acesso.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await GET(req("", outra))).status).toBe(403);
    expect(m.consulta).not.toHaveBeenCalled();
  });
  it("exige datas existentes, inclusive no ano bissexto", async () => {
    for (const dia of ["2027-02-29", "2027-04-31", "2028-02-30", "0000-01-01", "2028-13-01"]) {
      expect((await POST(req("", org, { ...evento, starts_on: dia }))).status).toBe(422);
      expect((await POST(req("", org, { ...evento, ends_on: dia }))).status).toBe(422);
    }
    expect((await POST(req("", org, { ...evento, ends_on: "2028-02-28" }))).status).toBe(422);
    expect(m.gravacao).not.toHaveBeenCalled();
    m.suporte.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await POST(req("", org, evento))).status).toBe(403);
    expect(m.suporte).toHaveBeenCalledWith(org);
  });
  it("aceita a consulta da sessão, sem armazená-la em cache", async () => {
    const res = await GET(req("", null));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(m.consulta).toHaveBeenCalledWith(expect.objectContaining({ organizationId: org }));
  });
  it.each(["marca", "brand_id"])("preserva o filtro %s na exportação", async (filtro) => {
    const res = await exportar(req(filtro + "=" + marca + "&organization_id=" + org, null));
    expect(res.status).toBe(200);
    expect(m.consulta).toHaveBeenCalledWith(expect.objectContaining({ organizationId: org, brandId: marca }));
    expect(res.headers.get("Content-Type")).toContain("text/calendar");
  });
  it("rejeita filtros de marca conflitantes sem ampliar o resultado", async () => {
    expect((await exportar(req("brand_id=" + org + "&marca=" + marca))).status).toBe(422);
    expect((await exportar(req("marca=inválida"))).status).toBe(422);
    expect(m.consulta).not.toHaveBeenCalled();
  });
  it("mantém o UID avulso e distingue ocorrências anuais na exportação por rede", async () => {
    const comum = {
      id: marca, title: "Ensaio", occurrence_starts_on: "2028-02-29", occurrence_ends_on: null,
      external_uid: "cal/87@teste", recurrence_rule: null, event_kind: "seasonal",
    };
    m.consulta.mockResolvedValue({ seasonalEvents: [
      comum, { ...comum, id: outra, external_uid: "cal/88@teste", recurrence_rule: "YEARLY" },
    ], editorialEntries: [] });
    const arquivo = await (await exportar(req("network=instagram"))).text();
    expect(arquivo).toContain("UID:cal/87@teste\r\n");
    expect(arquivo).toContain("UID:cal/88@teste-2028\r\n");
    expect(m.consulta).toHaveBeenCalledWith(expect.objectContaining({ network: "instagram" }));
  });
  it("identifica as previsões sem reserva confirmada no arquivo de agenda", async () => {
    const post = { title: "Foto", status: "scheduled", scheduled_for: "2027-03-22T13:30:00Z" };
    m.consulta.mockResolvedValue({ seasonalEvents: [], editorialEntries: [
      { ...post, id: org, schedule_confirmed: true },
      { ...post, id: outra, schedule_confirmed: false },
      { ...post, id: marca, requires_reconciliation: true, status: "unknown" },
    ] });
    const ics = (await (await exportar(req())).text()).replace(/\r\n /g, "");
    expect(ics.match(/\[Conferir agendamento\]/g)).toHaveLength(2);
    expect(ics.match(/Status editorial: scheduled/g)).toHaveLength(1);
    expect(ics.match(/DTSTART:20270322T133000Z/g)).toHaveLength(3);
  });

  it.each(["cancelled", "canceled"])("mantém o UID e libera o horário na exportação de %s", async (status) => {
    const post = { id: marca, title: "Uma foto", scheduled_for: "2027-04-15T17:15:00Z",
      targets: [{ platform: "instagram" }, { platform: "facebook" }] };
    m.consulta.mockResolvedValueOnce({ seasonalEvents: [], editorialEntries: [
      { ...post, status: "scheduled", schedule_confirmed: true },
    ] });
    const original = await (await exportar(req())).text();
    const uid = original.match(/^UID:postagem-.*@marketing\.local/m)?.[0];
    expect(uid).toBeTruthy();
    m.consulta.mockResolvedValueOnce({ seasonalEvents: [], editorialEntries: [
      { ...post, status, schedule_confirmed: false },
      { ...post, id: outra, status: "partial" },
    ] });
    const misto = (await (await exportar(req())).text()).replace(/\r\n /g, "");
    const eventos = misto.split("BEGIN:VEVENT\r\n").slice(1);
    expect(eventos).toHaveLength(2);
    expect(eventos[0]).toContain(uid);
    expect(eventos[0]).toContain("DTSTART:20270415T171500Z\r\n");
    expect(eventos[0]).toContain("SUMMARY:[POSTAGEM] [Cancelado] Uma foto\r\n");
    expect(eventos[0]).toContain("STATUS:CANCELLED\r\n");
    expect(eventos[0]).toContain("TRANSP:TRANSPARENT\r\n");
    expect(eventos[0]).not.toContain("TRANSP:OPAQUE");
    expect(eventos[1]).not.toContain("STATUS:CANCELLED");
    expect(eventos[1]).toContain("TRANSP:OPAQUE\r\n");
    expect(parseIcsCalendarEvents(misto)).toEqual([]);
    expect(m.gravacao).not.toHaveBeenCalled();
  });
});
