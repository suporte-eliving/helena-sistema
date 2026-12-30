import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), db: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.auth }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mocks.db }));
vi.mock("@/lib/channels/social/publicacao", () => ({
  listarContasPublicacaoCrm: async () => ({ accounts: [] }),
}));
vi.mock("@/lib/video-approval/google-drive", () => ({ temDriveConectadoViaMaton: async () => false }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

import { GET } from "./route";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const id = (n: number) => "aaaaaaaa-aaaa-4aaa-8aaa-" + String(n).padStart(12, "0");
const video = (n: number) => ({
  id: id(n), organization_id: A, status: "scheduled", character_name: "Personagem", views_count: 2,
});
const recibo = (n: number, posicao = 0) => ({
  id: "job-" + n + "-" + posicao, organization_id: A, video_id: id(n),
  account_id: "conta-" + posicao, status: "published",
});
type Linha = Record<string, unknown>;
type Perfil = {
  videos: Linha[]; jobs: Linha[]; teto?: number;
  falha?: "erro" | "sem-count" | "sem-dados" | "truncado" | "total-mudou" | "resumo" | "segundo-lote";
};
type Pagina = { tabela: string; colunas: string; filtros: Linha; ids?: string[]; de: number; ate: number; ordem: string[] };

// O dublê aplica o limite e o intervalo. Permite também devolver uma linha
// incompatível mesmo quando os filtros da consulta estavam corretos.
function banco({ videos, jobs, teto = 1000, falha }: Perfil) {
  const paginas: Pagina[] = [];
  mocks.db.mockReturnValue({
    from(tabela: string) {
      const p: Pagina = { tabela, colunas: "", filtros: {}, de: 0, ate: 999, ordem: [] };
      let exato = false;
      const executar = () => {
        paginas.push(p);
        expect(p.filtros.organization_id).toBe(A);
        if (tabela === "social_drive_sources") return { data: null, error: null };
        if (tabela === "ad_tracking_links") return { data: [], error: null };
        const recibos = tabela === "social_publish_jobs";
        if (!recibos) expect(tabela).toBe("social_video_queue");
        let itens = recibos
          ? jobs.filter((j) => p.ids?.includes(String(j.video_id)))
          : videos;
        if (!recibos) {
          const status = p.filtros.status;
          const personagem = p.filtros.character_name;
          const termo = p.filtros.busca;
          if (Array.isArray(status)) itens = itens.filter((v) => status.includes(v.status));
          else if (status) itens = itens.filter((v) => v.status === status);
          if (personagem) itens = itens.filter((v) => v.character_name === personagem);
          if (termo) itens = itens.filter((v) => String(v.title ?? "").includes(String(termo)));
        }
        if (recibos && jobs.length === 1 && jobs[0]?.video_id === "desconhecido") itens = jobs;
        const data = itens.slice(p.de, Math.min(p.ate + 1, p.de + teto));
        const count = exato ? itens.length : null;
        const erro = { data: null, count: null, error: { message: "texto interno do banco" } };
        if (!recibos && p.colunas !== "*" && falha === "resumo") return { data, count: null, error: null };
        if (recibos) {
          if (falha === "erro" || (falha === "segundo-lote" && p.ids?.includes(id(75)))) return erro;
          if (falha === "sem-count") return { data, count: null, error: null };
          if (falha === "sem-dados") return { data: null, count, error: null };
          if (falha === "truncado") return { data: [], count: 1, error: null };
          if (falha === "total-mudou" && p.de > 0) return { data, count: 3, error: null };
        }
        return { data, count, error: null };
      };
      const q = {
        select(colunas: string, opcoes?: { count?: string }) {
          p.colunas = colunas;
          exato = opcoes?.count === "exact";
          return q;
        },
        eq(chave: string, valor: string) { p.filtros[chave] = valor; return q; },
        in(chave: string, ids: string[]) {
          if (chave === "status") p.filtros.status = ids;
          else { expect(chave).toBe("video_id"); p.ids = ids; }
          return q;
        },
        or(expressao: string) { p.filtros.busca = expressao.split("%")[1]; return q; },
        order(chave: string) { p.ordem.push(chave); return q; },
        range(de: number, ate: number) { p.de = de; p.ate = ate; return q; },
        limit(n: number) { p.ate = n - 1; return q; },
        maybeSingle: async () => executar(),
        then: (resolve: (valor: unknown) => void) => resolve(executar()),
      };
      return q;
    },
  });
  return paginas;
}

function consultar(params = "limit=500") {
  return GET(new NextRequest("http://localhost/api/v1/videos?" + params, { headers: { "X-Org-Da-Aba": A } }));
}

describe("GET /api/v1/videos — recibos e resumo da empresa", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ ok: true, user: { idioma: "pt-BR" }, org: { orgId: A } });
  });

  it("interrompe antes do cliente administrativo quando o acesso é recusado", async () => {
    mocks.auth.mockResolvedValue({ ok: false, response: Response.json({}, { status: 403 }) });
    expect((await consultar()).status).toBe(403);
    expect(mocks.db).not.toHaveBeenCalled();
  });

  it("aplica o status no banco, antes do corte de 500, e traz as páginas dos agendados", async () => {
    const videos = Array.from({ length: 1102 }, (_, n) => ({
      ...video(n), status: n < 601 ? "published" : "scheduled",
    }));
    const chamadas = banco({ videos, jobs: [recibo(1101)] });
    const primeira = await consultar("status=scheduled&limit=500&offset=0");
    expect(primeira.status).toBe(200);
    const { data, meta } = await primeira.json();
    expect(data.items).toHaveLength(500);
    expect(data.items[0].id).toBe(id(601));
    expect(data.pagination).toEqual({ orgId: A, offset: 0, total: 501, nextOffset: 500 });
    expect(data.countsByStatus).toMatchObject({ scheduled: 501, published: 601 });
    expect(meta).toEqual({ total: 501, has_more: true });
    const inicio = chamadas.length;
    const seguinte = await consultar("status=scheduled&limit=500&offset=500&continuacao=1");
    const resultado = await seguinte.json();
    expect(resultado.data.pagination).toEqual({ orgId: A, offset: 500, total: 501, nextOffset: null });
    expect(resultado.data.items).toHaveLength(1);
    expect(resultado.data.items[0]).toMatchObject({ id: id(1101), jobs: [{ id: "job-1101-0" }] });
    expect(resultado.meta).toEqual({ total: 501, has_more: false });
    expect(chamadas.slice(inicio).map((p) => p.tabela)).toEqual(["social_video_queue", "social_publish_jobs"]);
    expect(chamadas[inicio]?.ordem).toEqual(["scheduled_for", "created_at", "id"]);
  });

  it("Outros estados reúne aprovados e em publicação sem incluir agendados", async () => {
    banco({ videos: [
      { ...video(1), status: "approved" }, video(2), { ...video(3), status: "publishing" },
    ], jobs: [] });
    const { data } = await (await consultar("status=approved%2Cpublishing&offset=0")).json();
    expect(data.items.map((v: Linha) => v.status)).toEqual(["approved", "publishing"]);
    expect(data.pagination.total).toBe(2);
  });

  it("não mistura contagem da busca e do personagem com o resto da empresa ou da página", async () => {
    banco({ videos: [
      { ...video(1), title: "meta 1" }, { ...video(2), title: "meta 2" },
      { ...video(3), title: "meta 3", status: "approved" },
      { ...video(4), title: "meta 4", character_name: "Outro" }, { ...video(5), title: "Agenda" },
    ], jobs: [] });
    const { data } = await (await consultar("status=scheduled&offset=0&character=Personagem&q=meta&limit=1")).json();
    expect(data.items).toHaveLength(1);
    expect(data.pagination).toMatchObject({ total: 2, nextOffset: 1 });
    expect(data.filteredCountsByStatus).toEqual({ scheduled: 2, approved: 1 });
    expect(data.countsByStatus.scheduled).toBe(4);
    expect(data.countsByCharacter).toEqual({ Personagem: 4, Outro: 1 });
  });

  it.each(["offset=-1", "offset=2.5", "offset=5000000000", "status=scheduled%2Capproved"])(
    "recusa paginação e agrupamentos inválidos (%s)", async (parametros) => {
      expect((await consultar(parametros)).status).toBe(422);
      expect(mocks.db).not.toHaveBeenCalled();
    },
  );

  it("lê os grupos de 75, as páginas dos recibos e o resumo além da primeira página", async () => {
    const videos = Array.from({ length: 1020 }, (_, n) => video(n));
    const jobs = Array.from({ length: 500 }, (_, n) =>
      Array.from({ length: 14 }, (_v, j) => recibo(n, j))).flat();
    const paginas = banco({ videos, jobs });
    const resposta = await consultar();
    expect(resposta.status).toBe(200);
    const { data, meta } = await resposta.json();
    expect(meta).toMatchObject({ total: 1020, has_more: true });
    expect(data.pagination).toBeUndefined();
    expect(data.countsByStatus.scheduled).toBe(1020);
    expect(data.metricsSummary.totalViews).toBe(2040);
    expect(data.items).toHaveLength(500);
    for (const item of data.items) {
      expect(item.jobs).toHaveLength(14);
      expect(item.jobs.every((j: Linha) => j.video_id === item.id && !("organization_id" in j))).toBe(true);
    }
    const consultas = paginas.filter((p) => p.tabela === "social_publish_jobs");
    expect(consultas.every((p) => p.ids && p.ids.length <= 75)).toBe(true);
    expect(consultas.some((p) => p.de === 1000)).toBe(true);
    expect(consultas[0]?.ordem).toEqual(["created_at", "id"]);
    expect(consultas[0]?.colunas).toContain("organization_id");
  });

  it("não confunde uma página curta do PostgREST com o fim dos recibos", async () => {
    banco({ videos: [video(1)], jobs: [recibo(1), recibo(1, 1)], teto: 1 });
    const { data } = await (await consultar()).json();
    expect(data.items[0].jobs).toHaveLength(2);
  });

  it("aceita a ausência confirmada de recibos", async () => {
    banco({ videos: [video(1)], jobs: [] });
    const { data } = await (await consultar()).json();
    expect(data.items[0].jobs).toEqual([]);
  });

  it("não consulta recibos se a fila não tem itens", async () => {
    const paginas = banco({ videos: [], jobs: [] });
    const { data } = await (await consultar()).json();
    expect(data.items).toEqual([]);
    expect(paginas.some((p) => p.tabela === "social_publish_jobs")).toBe(false);
  });

  it.each(["erro", "sem-count", "sem-dados", "truncado", "total-mudou", "resumo", "segundo-lote"] as const)(
    "não transforma falha ou contagem incompatível em fila vazia (%s)", async (falha) => {
      const videos = falha === "segundo-lote" ? Array.from({ length: 80 }, (_, n) => video(n)) : [video(1)];
      banco({ videos, jobs: [recibo(1), recibo(1, 1)], falha, teto: falha === "total-mudou" ? 1 : 1000 });
      const resposta = await consultar();
      expect(resposta.status).toBe(500);
      const body = await resposta.json();
      expect(body.data).toBeUndefined();
      expect(body.error.code).toBe("internal_error");
      expect(body.error.message).not.toContain("texto interno do banco");
    },
  );

  it.each([
    { videos: [{ ...video(1), organization_id: B }], jobs: [] },
    { videos: [video(1), video(1)], jobs: [] },
    { videos: [video(1)], jobs: [{ ...recibo(1), organization_id: B }] },
    { videos: [video(1)], jobs: [{ ...recibo(1), video_id: "desconhecido" }] },
    { videos: [video(1)], jobs: [recibo(1), recibo(1)] },
  ])("recusa empresa, vídeo ou recibo incompatível (%#)", async (dados) => {
    banco(dados);
    const resposta = await consultar();
    expect(resposta.status).toBe(500);
    expect((await resposta.json()).data).toBeUndefined();
  });
});
