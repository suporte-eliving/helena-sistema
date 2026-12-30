import { beforeEach, describe, expect, it, vi } from "vitest";

import { destinoInstagramDeTeste } from "@/lib/channels/marketing/fixtures/destino-instagram";
import { getMarketingCalendarRange } from "@/lib/marketing/queries";
import { loadCalendarData, loadPostsRecords } from "./queries";

const admin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: admin }));
vi.mock("@/lib/plataformas-de-anuncio/credenciais-de-leitura", () => ({ existeConexaoDeLeitura: () => false }));
vi.mock("@/lib/marketing/previa-da-midia", () => ({ urlPublicaDaMidia: () => null, caminhoDaMidia: () => null }));
vi.mock("./context", () => ({
  loadTeamMembers: async () => [],
  loadConnectionsAndDestinations: async () => ({ authorizedDestinations: [] }),
}));

type Linha = Record<string, unknown>;
const empresa = "11111111-1111-4111-8111-111111111111";
const outra = "22222222-2222-4222-8222-222222222222";
const id = "33333333-3333-4333-8333-333333333333";
const marca = "44444444-4444-4444-8444-444444444444";
const alvo = destinoInstagramDeTeste(id, "perfil");
const quando = "2027-07-02T01:30:00Z";
const foto = {
  id, organization_id: empresa, brand_id: marca, entry_kind: "post", title: "Postagem agendada",
  media_items: [{ type: "image", asset_id: id }], revision: 3, approved_revision: 3,
  status: "scheduled", scheduled_for: quando, updated_at: quando, targets: [alvo],
};
const entrega = {
  id: "entrega", organization_id: empresa, ...alvo, post_id: id, revision: 3,
  status: "queued", scheduled_for: "2027-07-01T22:30:00-03:00",
};
const periodo = { organizationId: empresa, fromIso: "2027-07-01T00:00:00Z", toIso: "2027-07-31T23:59:59Z" };
const ctx = {
  activeOrg: { id: empresa, displayName: "A", timezone: "America/Sao_Paulo" },
  eligibleOrgs: [{ id: empresa, displayName: "A" }, { id: outra, displayName: "B" }],
  selectedBrandId: null, brands: [], consolidatedMode: false,
} as unknown as Parameters<typeof loadCalendarData>[1];

let tabelas: Record<string, Linha[]>;
let falha: string;
let limite: number;
const paginas: string[] = [];
const colunasDeEntregas: string[][] = [];

function from(nome: string) {
  let dados = [...(tabelas[nome] ?? [])];
  let exata = false;
  const ordem: string[] = [];
  return {
    select(campos: string, opts?: { count?: string }) {
      exata = opts?.count === "exact";
      if (nome === "marketing_deliveries") colunasDeEntregas.push(campos.split(","));
      return this;
    },
    order(k: string) { ordem.push(k); return this; },
    in(k: string, ids: string[]) { dados = dados.filter((r) => ids.includes(String(r[k]))); return this; },
    eq(k: string, v: unknown) { dados = dados.filter((r) => r[k] === v); return this; },
    is(k: string, v: unknown) { dados = dados.filter((r) => r[k] === v); return this; },
    gte(k: string, v: string) { dados = dados.filter((r) => !!r[k] && String(r[k]) >= v); return this; },
    lte(k: string, v: string) { dados = dados.filter((r) => !!r[k] && String(r[k]) <= v); return this; },
    range(de: number, ate: number) {
      paginas.push(nome + ":" + de + ":" + ordem.at(-1));
      const count = exata && falha !== "sem contagem" ? dados.length : null;
      const data = falha === "corte" && de > 0 ? [] : dados.slice(de, Math.min(de + limite, ate + 1));
      return Promise.resolve({ count, data, error: nome === falha ? { message: "falhou" } : null });
    },
    then(resolve: (r: unknown) => void) { resolve({ data: dados, error: null }); },
  };
}
const db = { from } as unknown as Parameters<typeof loadCalendarData>[0];
beforeEach(() => {
  tabelas = { marketing_posts: [foto], marketing_deliveries: [entrega] };
  falha = "";
  limite = 500;
  paginas.length = 0;
  colunasDeEntregas.length = 0;
  admin.mockReturnValue(db);
});

describe("Calendário editorial e confirmação da fila", () => {
  it.each(["cancelled", "canceled"])("filtra o histórico com %s sem reapresentar a reserva", async (status) => {
    const outroAlvo = { ...alvo, destination_id: "segundo" };
    tabelas.marketing_posts = [
      { ...foto, status: "cancelled", targets: [alvo, outroAlvo] },
      { ...foto, id: "alheia", status: "cancelled", organization_id: outra },
      { ...foto, id: "nova", status: "draft" },
    ];
    tabelas.marketing_deliveries = [
      { ...entrega, status: "cancelled" },
      { ...entrega, ...outroAlvo, id: "segundo", status: "cancelled" },
    ];
    const consulta = await getMarketingCalendarRange({ ...periodo, brandId: marca });
    expect(consulta.editorialEntries[0]).toMatchObject({
      id, status: "cancelled", scheduled_for: quando, schedule_confirmed: false,
      authorized_for_publish: false, requires_reconciliation: false, badge_label: "Cancelado",
    });
    const lista = await loadPostsRecords(db, ctx, [empresa], { status });
    expect(lista.posts).toMatchObject([{
      id, status: "cancelled", deliveries: [{ status: "cancelled" }, { status: "cancelled" }],
    }]);
  });

  it("não cancela a postagem inteira quando apenas um dos destinos foi cancelado", async () => {
    const segundo = { ...alvo, destination_id: "segundo" };
    tabelas.marketing_posts = [{ ...foto, targets: [alvo, segundo] }];
    tabelas.marketing_deliveries = [entrega, { ...entrega, ...segundo, id: "segundo", status: "cancelled" }];
    expect((await getMarketingCalendarRange(periodo)).editorialEntries).toMatchObject([{
      status: "scheduled", schedule_confirmed: false, requires_reconciliation: true, badge_label: "Reconciliando",
    }]);
  });

  it("conserva a recorrência e a empresa das campanhas consolidadas nas consultas já paginadas", async () => {
    tabelas.marketing_calendar_events = [{
      id: "evento", organization_id: empresa, starts_on: "2026-07-01", recurrence_rule: "YEARLY",
    }];
    tabelas.marketing_campaigns = [
      { id: "ativa", name: "Campanha A", organization_id: empresa, is_template: false },
      { id: "outra", name: "Campanha B", organization_id: outra, is_template: false },
    ];
    const dados = await loadCalendarData(db, { ...ctx, consolidatedMode: true }, [empresa, outra]);
    expect(dados.events).toMatchObject([{ startsOn: "2026-07-01", recurrenceRule: "YEARLY" }]);
    expect(dados.campaigns).toMatchObject([
      { id: "ativa", organizationId: empresa }, { id: "outra", organizationId: outra },
    ]);
    expect(paginas.filter((p) => p.startsWith("marketing_calendar_events:"))).toHaveLength(1);
    expect(paginas.filter((p) => p.startsWith("marketing_campaigns:"))).toHaveLength(1);
  });

  it("mostra uma foto além das 400 últimas alterações com reserva no mesmo instante", async () => {
    limite = 200;
    const ideias = Array.from({ length: 401 }, (_, i) => ({
      id: "ideia-" + i, entry_kind: "idea", status: "draft", organization_id: empresa,
    }));
    tabelas.marketing_posts = [...ideias, foto, { ...foto, id: "alheia", organization_id: outra }];
    const dados = await loadCalendarData(db, ctx, [empresa]);
    expect(dados.unavailable).toBe(false);
    expect(dados.posts).toHaveLength(402);
    expect(dados.posts.at(-1)).toMatchObject({ id, status: "scheduled", scheduledAt: quando, organizationName: "A" });
    expect(paginas).toContain("marketing_posts:400:id");
    const api = await getMarketingCalendarRange(periodo);
    expect(api.editorialEntries).toMatchObject([{
      authorized_for_publish: true, schedule_confirmed: true, requires_reconciliation: false,
    }]);
  });

  it.each([
    ["sem reserva", []],
    ["outra empresa", [{ ...entrega, organization_id: outra }]],
    ["outra revisão", [{ ...entrega, revision: 2 }]],
    ["outro destino", [{ ...entrega, destination_id: "outro" }]],
    ["outra hora", [{ ...entrega, scheduled_for: "2027-07-02T01:31:00Z" }]],
    ["sem horário", [{ ...entrega, scheduled_for: null, next_attempt_at: quando }]],
    ["duas reservas", [entrega, { ...entrega, id: "segunda" }]],
    ["confirmação pendente", [{ ...entrega, status: "awaiting_reconciliation" }]],
  ] as const)("sinaliza conferência quando há %s sem desfazer a aprovação", async (_, linhas) => {
    tabelas.marketing_deliveries = [...linhas];
    const dados = await loadCalendarData(db, ctx, [empresa]);
    expect(dados.unavailable).toBe(false);
    expect(dados.posts[0]).toMatchObject({ status: "unknown", approvedRevision: 3 });
    expect((await getMarketingCalendarRange(periodo)).editorialEntries).toMatchObject([{
      status: "scheduled", authorized_for_publish: true, schedule_confirmed: false, requires_reconciliation: true,
    }]);
  });

  it("entre empresas consolidadas uma entrega da empresa errada não valida o agendamento", async () => {
    tabelas.marketing_deliveries = [{ ...entrega, organization_id: outra }];
    expect(await loadCalendarData(db, { ...ctx, consolidatedMode: true }, [empresa, outra]))
      .toMatchObject({ unavailable: true, posts: [] });
    expect(await loadCalendarData(db, ctx, [outra])).toMatchObject({ unavailable: true, posts: [] });
  });

  it("não agenda pela data sugerida, por uma revisão antiga ou por só um dos destinos", async () => {
    limite = 1;
    tabelas.marketing_posts = [
      { ...foto, id: "aprovada", status: "approved" },
      { ...foto, id: "rascunho", status: "draft", approved_revision: null },
      { ...foto, id: "antiga", approved_revision: 2 },
      { ...foto, targets: [alvo, { ...alvo, destination_id: "segundo" }] },
    ];
    const api = await getMarketingCalendarRange(periodo);
    expect(api.editorialEntries).toMatchObject([
      { authorized_for_publish: true, schedule_confirmed: false, requires_reconciliation: false },
      { authorized_for_publish: false, schedule_confirmed: false, requires_reconciliation: false },
      { authorized_for_publish: false, schedule_confirmed: false, requires_reconciliation: true },
      { authorized_for_publish: true, schedule_confirmed: false, requires_reconciliation: true },
    ]);
    expect((await loadCalendarData(db, ctx, [empresa])).posts.map((p) => p.status))
      .toEqual(["approved", "draft", "unknown", "unknown"]);
  });

  it("preserva vídeo, ideia com prazo e evento sazonal no recorte da marca", async () => {
    const video = { ...foto, media_items: [{ type: "video", asset_id: id }] };
    tabelas.marketing_posts = [
      video, { ...foto, id: "outra-marca", brand_id: outra },
      { ...foto, id: "ideia", entry_kind: "idea", status: "draft", scheduled_for: null, due_at: quando },
    ];
    tabelas.marketing_calendar_events = [{
      id: "evento", organization_id: empresa, brand_id: marca, starts_on: "2027-07-02", ends_on: "2027-07-02",
    }];
    const dados = await loadCalendarData(db, { ...ctx, selectedBrandId: marca }, [empresa]);
    expect(dados.posts).toMatchObject([
      { status: "scheduled", mediaItems: [{ type: "video" }] }, { entryKind: "idea", status: "draft" },
    ]);
    expect(dados.events).toHaveLength(1);
    const api = await getMarketingCalendarRange({ ...periodo, brandId: marca });
    expect(api.editorialEntries).toMatchObject([{ schedule_confirmed: true }, { schedule_confirmed: false }]);
    expect(api.seasonalEvents).toHaveLength(1);
  });

  it.each(["marketing_posts", "marketing_deliveries", "marketing_calendar_events", "sem contagem", "corte"])(
    "não converte uma indisponibilidade em agenda vazia com %s", async (erro) => {
      falha = erro;
      limite = 1;
      tabelas.marketing_posts = [foto, { ...foto, id: "segunda" }];
      expect(await loadCalendarData(db, ctx, [empresa])).toMatchObject({ unavailable: true, posts: [] });
      await expect(getMarketingCalendarRange(periodo)).rejects.toThrow();
    },
  );

  it("distingue uma agenda realmente vazia de campanhas indisponíveis", async () => {
    tabelas = {};
    expect(await loadCalendarData(db, ctx, [empresa])).toMatchObject({ unavailable: false, posts: [], events: [] });
    expect(await getMarketingCalendarRange(periodo)).toMatchObject({ editorialEntries: [], seasonalEvents: [] });
    falha = "marketing_campaigns";
    expect((await loadCalendarData(db, ctx, [empresa])).unavailable).toBe(true);
  });
});

describe("Comprovantes da postagem por destino", () => {
  const ponto = { calendar: true, postId: id, limit: 1 };
  const ig = "https://www.instagram.com/p/teste_123/";
  const fb = "https://www.facebook.com/123/posts/456";

  it.each([["Ver postagem em Imagens", ponto], ["Lista de postagens", { limit: 20 }]] as const)(
    "%s carrega as duas páginas, o link confirmado e a falha da outra rede",
    async (_nome, filtros) => {
      limite = 1;
      tabelas.marketing_posts = [{ ...foto, status: "partial" }];
      tabelas.marketing_deliveries = [
        { ...entrega, platform: "instagram", status: "published", confirmed_at: quando, remote_id: "foto1",
          permalink: ig + "?utm_source=teste", last_checked_at: quando, attempt_count: 2 },
        { ...entrega, id: "segunda", platform: "facebook", status: "failed", error_code: "marketing_conexao_invalida",
          error: "retorno privado", provider_payload: { retorno: "privado" }, permalink: fb },
      ];
      const resultado = await loadPostsRecords(db, ctx, [empresa], filtros);
      expect(resultado.unavailable).toBeFalsy();
      const post = resultado.posts[0]!;
      expect(post.deliveries).toHaveLength(2);
      expect(post.deliveries[0]).toMatchObject({
        remotePostUrl: ig, publishedAt: quando, attempts: 2, reconciledAt: quando, remotePostId: "foto1", lastError: null,
      });
      expect(post.deliveries[1]).toMatchObject({ remotePostUrl: null, lastError: "Confira a conexão da conta selecionada." });
      expect(post.lastError).toBe(post.deliveries[1]!.lastError);
      expect(JSON.stringify(resultado)).not.toContain("privado");
      expect(paginas).toContain("marketing_deliveries:1:id");
      expect(colunasDeEntregas[0]).toEqual(expect.arrayContaining([
        "remote_id", "permalink", "attempt_count", "last_checked_at", "error_code", "next_attempt_at",
      ]));
      expect(colunasDeEntregas[0]?.filter((c) => ["*", "provider_payload", "error"].includes(c))).toEqual([]);
    },
  );

  it("mantém a confirmação sem oferecer um link de outra rede", async () => {
    tabelas.marketing_posts = [{ ...foto, status: "published" }];
    tabelas.marketing_deliveries = [
      { ...entrega, platform: "facebook", status: "published", permalink: ig },
    ];
    const { posts } = await loadPostsRecords(db, ctx, [empresa], ponto);
    expect(posts[0]?.deliveries[0]).toMatchObject({ status: "published", remotePostUrl: null });
  });

  it("o histórico antigo continua visível sem contaminar a versão nova", async () => {
    tabelas.marketing_posts = [{ ...foto, status: "draft", revision: 4 }];
    tabelas.marketing_deliveries = [
      { ...entrega, platform: "facebook", status: "published", permalink: fb, confirmed_at: quando },
      { ...entrega, id: "outra", status: "failed", error_code: "marketing_midia_invalida" },
    ];
    const { posts } = await loadPostsRecords(db, ctx, [empresa], ponto);
    expect(posts[0]?.deliveries[0]).toMatchObject({ revision: 3, remotePostUrl: fb });
    expect(posts[0]?.deliveries[1]?.lastError).toMatch(/formato/);
    expect(posts[0]).toMatchObject({ publishedAt: null, lastError: null });
  });

  it("não mostra uma entrega de outra empresa em um relatório consolidado", async () => {
    tabelas.marketing_deliveries = [{ ...entrega, organization_id: outra }];
    const r = await loadPostsRecords(db, ctx, [empresa, outra], { limit: 20 });
    expect(r).toEqual({ posts: [], total: 0, unavailable: true });
  });

  it.each(["marketing_deliveries", "corte"])("recusa histórico incompleto por %s", async (modo) => {
    limite = 1;
    falha = modo;
    tabelas.marketing_deliveries = [entrega, { ...entrega, id: "outra" }];
    const r = await loadPostsRecords(db, ctx, [empresa], { limit: 20 });
    expect(r).toEqual({ posts: [], total: 0, unavailable: true });
  });

  it("a grade continua pedindo apenas as colunas do calendário", async () => {
    await loadPostsRecords(db, ctx, [empresa], { calendar: true });
    expect(colunasDeEntregas).toHaveLength(1);
    expect(colunasDeEntregas[0]).not.toContain("permalink");
  });
});
