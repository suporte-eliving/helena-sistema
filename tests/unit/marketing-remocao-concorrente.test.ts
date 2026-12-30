import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE } from "@/app/api/v1/marketing/posts/[id]/route";

const m = vi.hoisted(() => ({
  role: vi.fn(), support: vi.fn(), audit: vi.fn(), from: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: { MARKETING_PUBLICATION_FLOW: "editorial" } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.role }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.support }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: m.from }) }));
vi.mock("@/lib/channels/marketing/service", () => ({
  validateAndEnrichAuthorizedTargets: vi.fn(), MarketingServiceError: class extends Error {},
}));
vi.mock("@/lib/marketing/drive-mode", () => ({ validateDriveMediaReferences: vi.fn() }));
vi.mock("@/lib/channels/marketing/media-inspector", () => ({
  assertOrganizationStoragePath: vi.fn(), validateExternalMediaUrl: vi.fn(),
}));

const orgId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const post = {
  id, organization_id: orgId, status: "draft", revision: 2, updated_at: "2027-01-12T12:00:00.000001Z",
};

function remover() {
  const req = new NextRequest("https://crm.invalid/api/v1/marketing/posts/" + id, {
    method: "DELETE", headers: { "x-request-id": "remocao", "x-org-da-aba": orgId },
  });
  return DELETE(req, { params: Promise.resolve({ id }) });
}

function banco(inicial: typeof post | null, aoRemover = inicial, falha?: "leitura" | "escrita") {
  const filtros: Record<string, unknown>[] = [];
  const gravou = vi.fn();
  m.from.mockImplementation((tabela: string) => {
    expect(tabela).toBe("marketing_posts");
    let apagar = false;
    let campos = "";
    const filtro: Record<string, unknown> = {};
    filtros.push(filtro);
    // A versão pode avançar depois da consulta inicial, antes do DELETE.
    const consulta = Promise.resolve().then(() => {
      if (falha === (apagar ? "escrita" : "leitura")) {
        return { data: null, error: { message: "detalhe interno do banco" } };
      }
      const linha = apagar ? aoRemover : inicial;
      const confere = linha && Object.entries(filtro).every(
        ([k, v]) => linha[k as keyof typeof post] === v,
      );
      if (!confere) return { data: null, error: null };
      if (apagar) gravou();
      const colunas = campos.split(",").map((c) => c.trim());
      const data = Object.fromEntries(Object.entries(linha).filter(([k]) => colunas.includes(k)));
      return { data, error: null };
    });
    return Object.assign(consulta, {
      delete() { apagar = true; return this; },
      select(lista: string) { campos = lista; return this; },
      eq(chave: string, valor: unknown) { filtro[chave] = valor; return this; },
      maybeSingle() { return consulta; },
    });
  });
  return { gravou, filtros };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.role.mockResolvedValue({ ok: true, user: { id: "gestor" }, org: { orgId, role: "manager" } });
  m.support.mockResolvedValue(null);
});

describe("Remoção da versão consultada de uma postagem", () => {
  it.each(["draft", "changes_requested", "cancelled"])("remove %s uma vez, na mesma empresa", async (status) => {
    const { gravou, filtros } = banco({ ...post, status });
    const res = await remover();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ deleted: true, id });
    expect(gravou).toHaveBeenCalledTimes(1);
    expect(filtros).toEqual([{ id, organization_id: orgId }, { ...post, status }]);
    expect(m.audit).toHaveBeenCalledTimes(1);
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({
      resourceId: id, organizationId: orgId, metadata: { deleted_draft: true },
    }));
  });

  it.each([
    ["foi agendada", { ...post, status: "scheduled" }],
    ["recebeu alterações", { ...post, revision: 3 }],
    ["mudou na mesma revisão", { ...post, updated_at: "2027-01-12T12:00:00.000002Z" }],
    ["já saiu da fila", null],
  ] as const)("retorna conflito sem registrar exclusão se a postagem %s", async (_motivo, nova) => {
    const { gravou } = banco(post, nova);
    const res = await remover();
    expect(gravou).not.toHaveBeenCalled();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("state_conflict");
    expect(m.audit).not.toHaveBeenCalled();
  });

  it.each(["approved", "scheduled", "processing", "published"])("preserva o estado %s", async (status) => {
    const { filtros } = banco({ ...post, status });
    expect((await remover()).status).toBe(409);
    expect(filtros).toHaveLength(1);
    expect(m.audit).not.toHaveBeenCalled();
  });

  it.each(["leitura", "escrita"] as const)("distingue falha de %s de postagem ausente", async (falha) => {
    const { gravou } = banco(post, post, falha);
    const res = await remover();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("detalhe interno do banco");
    expect(gravou).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("não encontra uma postagem de outra empresa", async () => {
    const { filtros } = banco({ ...post, organization_id: "outra" });
    expect((await remover()).status).toBe(404);
    expect(filtros).toEqual([{ id, organization_id: orgId }]);
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("respeita o bloqueio de escrita do suporte antes de consultar", async () => {
    m.support.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await remover()).status).toBe(403);
    expect(m.from).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});
