import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { destinoInstagramDeTeste } from "@/lib/channels/marketing/fixtures/destino-instagram";
import { GET } from "./route";

const m = vi.hoisted(() => ({
  auth: vi.fn(), client: vi.fn(), sign: vi.fn(), consulta: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.auth }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.client }));

type Row = Record<string, unknown>;
const org = "693bea27-3924-4987-8bcd-6434c6187a33";
const outra = "8b61cbf3-af4d-4dda-97ce-6efba70d05a4";
const id = "37933ea0-abb7-4155-9838-fe445a5c7415";
const marca = "a6b30c80-e681-481b-90c3-08aa4e54fb6d";
const foto = "237dfd53-07df-4262-aa4f-a0460394d27f";
const segunda = "8308ded4-efdd-4dd8-a772-cf0bdb25d0fe";
const alvo = destinoInstagramDeTeste(id, "destino-interno");
const ref = { type: "image", asset_id: foto };
const quando = "2026-12-28T22:30:00-03:00";
const registro = {
  organization_id: org, id, entry_kind: "post", title: "Minha foto", content: "Texto local",
  status: "draft", brand_id: marca, revision: 2, approved_revision: null, updated_at: quando,
  scheduled_local_at: "2026-12-28T21:45", scheduled_for: null, scheduled_timezone: "America/Sao_Paulo",
  media_items: [ref], target_overrides: {}, targets: [],
};
const upload = {
  id: foto, organization_id: org, brand_id: marca, media_type: "image", source_kind: "upload",
  storage_bucket: "whatsapp-media", storage_path: org + "/marketing/2026-12-28/" + foto + ".png",
  archived_at: null, alt_text: "Descrição autorizada", external_url: null,
};
const programada = { ...registro, targets: [alvo], status: "scheduled", approved_revision: 2, scheduled_for: quando };
const entrega = { ...alvo, organization_id: org, post_id: id, revision: 2, status: "queued", scheduled_for: quando };
let tabelas: Record<string, Row[]>;
let incompleta: string;

function from(tabela: string) {
  const filtros: Row = {};
  let inicio = 0;
  let fim: number | undefined;
  return {
    select() { return this; },
    order() { return this; },
    eq(k: string, v: unknown) { filtros[k] = v; return this; },
    is(k: string, v: unknown) { filtros[k] = v; return this; },
    in(k: string, v: unknown[]) { filtros[k] = v; return this; },
    range(a: number, b: number) { inicio = a; fim = b + 1; return this; },
    then(resolve: (value: unknown) => void) {
      m.consulta(tabela, filtros);
      // Linhas alheias deliberadamente presentes para testar também a conferência do retorno.
      const rows = tabelas[tabela] ?? [];
      resolve({ data: rows.slice(inicio, fim), error: null, count: rows.length + Number(incompleta === tabela) });
    },
  };
}

function pedir(aba = org, busca = "") {
  return GET(new NextRequest("http://localhost/api/v1/marketing/fila-imagens" + busca, {
    headers: aba ? { "X-Org-Da-Aba": aba } : {},
  }));
}
async function lista(busca = "") {
  const resp = await pedir(org, busca);
  expect(resp.status).toBe(200);
  expect(resp.headers.get("cache-control")).toContain("no-store");
  const corpo = await resp.json();
  expect(corpo.data.orgId).toBe(org);
  for (const [, filtro] of m.consulta.mock.calls) expect(filtro).toMatchObject({ organization_id: org });
  return corpo.data;
}
beforeEach(() => {
  vi.clearAllMocks();
  incompleta = "";
  m.auth.mockResolvedValue({ ok: true, org: { orgId: org } });
  m.client.mockReturnValue({ from, storage: { from: () => ({ createSignedUrl: m.sign }) } });
  m.sign.mockImplementation((key: string) => ({ data: {
    signedUrl: key === upload.storage_path ? "https://local.invalid/a" : "https://local.invalid/b",
  } }));
  tabelas = {
    marketing_posts: [registro],
    marketing_media_assets: [upload],
    marketing_brands: [{ id: marca, organization_id: org, name: "Marca A" }],
    marketing_deliveries: [],
  };
});

describe("Fila de imagens da empresa ativa", () => {
  it("exige acesso à biblioteca e uma empresa confirmada na aba", async () => {
    m.auth.mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 403 }) });
    expect((await pedir()).status).toBe(403);
    expect(m.auth).toHaveBeenCalledWith("manager", expect.objectContaining({ resource: "marketing_media" }));
    expect((await pedir("")).status).toBe(422);
    expect((await pedir("inválida")).status).toBe(422);
    expect((await pedir(outra)).status).toBe(409);
    expect(m.client).not.toHaveBeenCalled();
  });

  it("lista o rascunho sem destinos nem agendamento e sem expor metadados privados", async () => {
    tabelas.marketing_posts = [registro, { ...registro, organization_id: outra, title: "Oculta" }];
    const data = await lista();
    expect(data).toEqual({ orgId: org, truncated: false, items: [{
      id, status: "draft", title: "Minha foto", caption: "Texto local", brand: "Marca A", brandId: marca,
      images: [{ url: "https://local.invalid/a", alt: upload.alt_text }], destinations: [],
      scheduledFor: null, requiresReconciliation: false, timeZone: "America/Sao_Paulo",
      updatedAt: "2026-12-29T01:30:00.000Z",
    }] });
    expect(m.sign).toHaveBeenCalledWith(upload.storage_path, 3600);
    expect(JSON.stringify(data)).not.toContain(upload.storage_path);
  });

  it("distingue uma postagem sem marca de uma marca que não pertence à empresa ativa", async () => {
    tabelas.marketing_brands = [{ id: marca, organization_id: outra, name: "Outra empresa" }];
    const privada = (await lista()).items[0];
    expect(privada).not.toHaveProperty("brandId");
    expect(privada.brand).toBeNull();
    expect(JSON.stringify(privada)).not.toContain("Outra empresa");
    expect(m.sign).not.toHaveBeenCalled();
    tabelas.marketing_posts = [{ ...registro, brand_id: null }];
    tabelas.marketing_media_assets = [{ ...upload, brand_id: null }];
    expect((await lista()).items[0]).toMatchObject({
      brandId: null, brand: null, images: [{ url: "https://local.invalid/a", alt: upload.alt_text }],
    });
  });

  it("usa a data UTC da revisão aprovada e a entrega da foto, sem duplicar o post", async () => {
    tabelas.marketing_posts = [programada, programada];
    tabelas.marketing_deliveries = [{ ...entrega, revision: 1, status: "unknown" }, entrega];
    const { items } = await lista();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      status: "scheduled", scheduledFor: "2026-12-29T01:30:00.000Z",
      destinations: ["Instagram"], requiresReconciliation: false,
    });
    expect(JSON.stringify(items)).not.toContain("destino-interno");
  });

  it.each([
    [], [{ ...entrega, status: "awaiting_reconciliation" }], [{ ...entrega, status: "cancelled" }],
    [{ ...entrega, organization_id: outra }], [{ ...entrega, revision: 1 }],
    [{ ...entrega, destination_id: "outro" }], [{ ...entrega, scheduled_for: null }],
    [{ ...entrega, scheduled_for: "2026-12-29T01:55:00Z" }],
  ].map((rows) => ({ rows })))("não anuncia horário com entrega incerta %#", async ({ rows }) => {
    tabelas.marketing_posts = [programada];
    tabelas.marketing_deliveries = rows;
    expect((await lista()).items[0]).toMatchObject({
      status: "scheduled", scheduledFor: null, requiresReconciliation: true,
    });
  });

  it.each([{ approved_revision: 1 }, { scheduled_for: null }])("não usa o horário local como prova %#", async (valor) => {
    tabelas.marketing_posts = [{ ...programada, ...valor }];
    tabelas.marketing_deliveries = [entrega];
    expect((await lista()).items[0]).toMatchObject({ scheduledFor: null, requiresReconciliation: true });
  });

  it("preserva a ordem do carrossel e a substituição do destino, sem repetir a foto", async () => {
    tabelas.marketing_posts = [{ ...registro, media_items: [{ type: "video" }], targets: [alvo], target_overrides: {
      [id + ":destino-interno"]: { media_items: [{ type: "image", asset_id: segunda, alt_text: "Segunda" }, ref, ref] },
    } }];
    tabelas.marketing_media_assets = [upload, { ...upload, id: segunda, brand_id: null,
      storage_path: org + "/marketing/2026-12-28/" + segunda + ".png" }];
    expect((await lista()).items[0].images).toEqual([
      { url: "https://local.invalid/b", alt: "Segunda" }, { url: "https://local.invalid/a", alt: upload.alt_text },
    ]);
    expect(m.sign).toHaveBeenCalledTimes(2);
  });

  it("ignora a foto geral substituída por vídeo em todos os destinos", async () => {
    tabelas.marketing_posts = [{ ...programada, target_overrides: {
      instagram: { media_items: [{ type: "video", asset_id: segunda }] },
    } }];
    tabelas.marketing_deliveries = [entrega];
    expect((await lista()).items).toEqual([]);
    expect(m.sign).not.toHaveBeenCalled();
  });

  it("sinaliza legendas diferentes sem apresentar o texto geral como se fosse a entrega", async () => {
    tabelas.marketing_posts = [{ ...registro, targets: [alvo, { ...alvo, destination_id: "segunda-conta" }],
      target_overrides: {
        instagram: { custom_content: "Versão da rede" },
        [id + ":destino-interno"]: { custom_content: "" },
      },
    }];
    const { items } = await lista();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ caption: "", variesByDestination: true });
    expect(items[0].images).toHaveLength(1);
  });

  it.each([
    { brand_id: outra }, { organization_id: outra }, { archived_at: quando },
    { media_type: "video" }, { storage_path: outra + "/privada.png" },
    { storage_bucket: "outra" }, { external_url: "https://local.invalid/?p=privado" },
  ])("não assina referências fora do escopo %#", async (mudanca) => {
    tabelas.marketing_posts = [{ ...registro, media_items: [{ ...ref, alt_text: "Descrição em cache" }] }];
    tabelas.marketing_media_assets = [{ ...upload, ...mudanca }];
    expect((await lista()).items[0].images).toEqual([{ url: null, alt: "" }]);
    expect(m.sign).not.toHaveBeenCalled();
  });

  it("não devolve URLs externas nem perde o post se a assinatura estiver indisponível", async () => {
    m.sign.mockRejectedValueOnce(new Error("falha simulada"));
    tabelas.marketing_posts = [{ ...registro, content: "Confira https://host.invalid/?k=reservado",
      media_items: [ref, { type: "image", url: "https://host.invalid/?k=reservado" }] }];
    const data = await lista();
    expect(data.items[0].images).toHaveLength(2);
    expect(data.items[0].images[0]).toEqual({ url: null, alt: "" });
    expect(JSON.stringify(data)).not.toContain("reservado");
  });

  it("não conta como agendada quando falta uma entrega do carrossel em outra conta", async () => {
    tabelas.marketing_posts = [{ ...programada, targets: [alvo, { ...alvo, destination_id: "segunda-conta" }] }];
    tabelas.marketing_deliveries = [entrega];
    const { items } = await lista();
    expect(items[0]).toMatchObject({ scheduledFor: null, requiresReconciliation: true, destinations: ["Instagram"] });
    expect(items[0].images).toHaveLength(1);
  });

  it("pula uma página só de vídeos para encontrar a foto", async () => {
    tabelas.marketing_posts = [...Array.from({ length: 100 }, () => ({
      ...registro, media_items: [{ type: "video", drive_version: "2" }],
    })), registro];
    const data = await lista();
    expect(data.items).toHaveLength(1);
    expect(data.truncated).toBe(false);
  });

  it.each(["-1", "1.5", "", "1e3", "01", "0&offset=0", "9007199254740991"])(
    "recusa uma posição inválida antes de consultar (%s)", async (offset) => {
      expect((await pedir(org, "?offset=" + offset)).status).toBe(422);
      expect(m.consulta).not.toHaveBeenCalled();
    },
  );

  it("retoma exatamente na 201ª postagem com foto, incluindo vídeos intermediários no avanço", async () => {
    const fotos = Array.from({ length: 200 }, (_, i) => ({
      ...registro, id: "37933ea0-abb7-4155-9838-" + String(i).padStart(12, "0"),
    }));
    tabelas.marketing_posts = [...fotos, { ...registro, media_items: [{ type: "video" }] }, programada];
    tabelas.marketing_deliveries = [entrega];
    const primeiro = await lista();
    expect(primeiro.items).toHaveLength(200);
    expect(primeiro.pagination).toEqual({ offset: 0, nextOffset: 201, total: 202 });
    const fim = await lista("?offset=201");
    expect(fim).toMatchObject({ truncated: false, pagination: { offset: 201, nextOffset: null, total: 202 } });
    expect(fim.items).toHaveLength(1);
    expect(fim.items[0]).toMatchObject({ id, status: "scheduled", scheduledFor: "2026-12-29T01:30:00.000Z" });
  });

  it("não parte o carrossel ao atingir o limite de fotos", async () => {
    const tres = [ref, { type: "image", asset_id: segunda }, { type: "image", alt_text: "Capa" }];
    const fotos = Array.from({ length: 167 }, (_, i) => ({
      ...registro, id: "37933ea0-abb7-4155-9838-" + String(i).padStart(12, "0"), media_items: tres,
    }));
    tabelas.marketing_posts = fotos;
    const primeiro = await lista();
    expect(primeiro.items).toHaveLength(166);
    expect(primeiro.pagination.nextOffset).toBe(166);
    const fim = await lista("?offset=166");
    expect(fim.items).toHaveLength(1);
    expect(fim.items[0].id).toBe(fotos[166]?.id);
    expect(fim.items[0].images).toHaveLength(3);
    expect(fim.truncated).toBe(false);
  });

  it("permite avançar após duas mil linhas de vídeo sem fotografias", async () => {
    tabelas.marketing_posts = [...Array.from({ length: 2000 }, () => ({
      ...registro, media_items: [{ type: "video", drive_version: "2" }],
    })), registro];
    const primeiro = await lista();
    expect(primeiro.items).toEqual([]);
    expect(primeiro.pagination).toEqual({ offset: 0, nextOffset: 2000, total: 2001 });
    const fim = await lista("?offset=2000");
    expect(fim.items[0].id).toBe(id);
    expect(fim.truncated).toBe(false);
  });

  it("sinaliza corte de resposta e não apresenta erro de consulta como lista vazia", async () => {
    incompleta = "marketing_posts";
    expect((await lista()).truncated).toBe(true);
    incompleta = "marketing_brands";
    expect((await pedir()).status).toBe(500);
  });
});
