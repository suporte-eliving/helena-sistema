// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fail } from "@/lib/api/wrappers";
import { ORG_ID, PIPE, authOk, funilRow, makeDb, negocio } from "@/tests/helpers/stages-db-double";
import { requireRole } from "@/lib/auth/require-role";
import { GET } from "@/app/api/v1/pipelines/[id]/board/route";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

// O dublê do banco aplica os filtros de empresa, funil e contato da rota real.

const id = "00000000-0000-4000-8000-000000000001";
const outro = "00000000-0000-4000-8000-000000000002";
const antes = "2026-12-28T09:00:00.000000+00:00";
const depois = "2026-12-28T09:00:00.000001+00:00";
const url = `http://localhost/api/v1/pipelines/${PIPE}/board`;

function quadro(marca: string, extra: Parameters<typeof negocio>[2] = {}) {
  authOk();
  makeDb({
    pipelines: [funilRow({ id: PIPE, name: "Fictício", settings: { ocultar_encerrados_dias: 30 } })],
    contacts: [{ id: "pessoal", organization_id: ORG_ID, is_personal: true }],
    leads: [
      negocio(id, "etapa", { status: "open", updated_at: marca, title: "Exemplo", ...extra }),
      negocio(outro, "etapa", { status: "open", updated_at: depois }),
    ],
  });
}

async function conferir(itens: string[][], manter: string | null = null) {
  const cabecalho = JSON.stringify({ itens, manter });
  const req = new NextRequest(url, { headers: { "X-Revisao-Quadro": cabecalho } });
  return GET(req, { params: Promise.resolve({ id: PIPE }) });
}

describe("revisão limitada de cartões existentes", () => {
  it("retorna apenas o resultado, mesmo com outro negócio alterado", async () => {
    quadro(antes);
    const resposta = await conferir([[id, antes]]);
    expect(resposta.status).toBe(200);
    expect(resposta.headers.get("Cache-Control")).toContain("no-store");
    expect(await resposta.json()).toEqual({ data: { mudou: false } });
  });
  it("percebe alteração no mesmo milissegundo sem expor o título", async () => {
    quadro(depois);
    expect(await (await conferir([[id, antes]])).json()).toEqual({ data: { mudou: true } });
  });
  it("preserva a visibilidade dos contatos pessoais, arquivados e de outra empresa", async () => {
    for (const extra of [
      { contact_id: "pessoal" }, { status: "archived" as const },
      { organization_id: "outra" }, { pipeline_id: "outro" },
    ]) {
      quadro(antes, extra);
      expect(await (await conferir([[id, antes]])).json()).toEqual({ data: { mudou: true } });
    }
  });
  it("uma leitura de contatos incompleta não confirma o estado do quadro", async () => {
    quadro(antes, { contact_id: "ausente" });
    const res = await conferir([[id, antes]]);
    expect(res.status).toBe(500);
    expect(await res.json()).not.toHaveProperty("data");
  });
  it("mantém o recorte de encerrados e a exceção do negócio pedido", async () => {
    quadro(antes, { status: "won", closed_at: "2001-01-01T00:00:00Z" });
    expect(await (await conferir([[id, antes]])).json()).toEqual({ data: { mudou: true } });
    expect(await (await conferir([[id, antes]], id)).json()).toEqual({ data: { mudou: false } });
  });
  it("recusa amostras vazias, repetidas, acima do limite ou malformadas", async () => {
    quadro(antes);
    const grande = Array.from({ length: 17 }, (_, i) => [
      "00000000-0000-4000-8000-" + String(i + 1).padStart(12, "0"), antes,
    ]);
    for (const amostra of [[], [[id, antes], [id, antes]], grande, [["invalido", antes]], [[id, "sem-data"]]]) {
      expect((await conferir(amostra)).status).toBe(400);
    }
    expect((await conferir([[id, antes]], outro)).status).toBe(400);
  });
  it("mantém a exigência de acesso ao funil antes de analisar a amostra", async () => {
    vi.mocked(requireRole).mockResolvedValueOnce({ ok: false, response: fail("forbidden", "Negado", 403) });
    expect((await conferir([])).status).toBe(403);
  });
});
