// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  audit: vi.fn(),
  acesso: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: mocks.acesso }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/newlauncher/crypto", () => ({ encryptNewLauncherSecret: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/newlauncher/sync-outbound", () => ({
  pushAllPipelineLeadsToNewLauncher: mocks.push,
}));

import { POST } from "./route";

function pedido(body?: string) {
  return new NextRequest("http://localhost/api/v1/integrations/newlauncher/sync", {
    method: "POST",
    body,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.acesso.mockResolvedValue({
    ok: true,
    user: { id: "operador" },
    org: { orgId: "empresa", role: "admin" },
  });
  mocks.push.mockResolvedValue({
    ok: false,
    selected: 2,
    synced: 1,
    failed: 1,
    reconciliation_failed: 1,
    batches: 1,
    pipeline_id: "funil",
    total_in_pipeline: 2,
    errors: ["detalhe restrito ao painel"],
  });
});

it.each(["{", '{"mode":"outro"}', "null"])(
  "não inicia lote com corpo inválido %s",
  async (texto) => {
    expect((await POST(pedido(texto))).status).toBe(422);
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  },
);

it("mantém o modo vinculado por padrão e audita a divergência sem duplicar falhas", async () => {
  const resposta = await POST(pedido());
  expect(mocks.push).toHaveBeenCalledWith("empresa", { mode: "only_linked" });
  expect((await resposta.json()).data).toMatchObject({
    ok: false,
    failed: 1,
    reconciliation_failed: 1,
  });
  const evento = mocks.audit.mock.calls[0]?.[0];
  expect(evento.metadata).toMatchObject({
    ok: false,
    selected: 2,
    synced: 1,
    failed: 1,
    reconciliation_failed: 1,
  });
  expect(evento.metadata).not.toHaveProperty("errors");
});

it("respeita a autorização antes de sincronizar", async () => {
  mocks.acesso.mockResolvedValue({ ok: false, response: new Response("", { status: 403 }) });
  expect((await POST(pedido('{"mode":"all"}'))).status).toBe(403);
  expect(mocks.push).not.toHaveBeenCalled();
});
