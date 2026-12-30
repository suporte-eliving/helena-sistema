// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const contexto = vi.hoisted(() => ({ from: vi.fn(), perfil: vi.fn(), suporte: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: contexto.perfil }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: contexto.suporte }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: contexto.from }) }));
vi.mock("@/lib/audit", () => ({ audit: contexto.audit }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));

import { PUT } from "./route";

function gravar(body: string) {
  return PUT(new NextRequest("https://example.invalid/api/v1/marca/dossie", {
    method: "PUT", body, headers: { "Content-Type": "application/json" },
  }));
}

function banco() {
  const builder = {
    update: vi.fn().mockReturnThis(), upsert: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { purpose: "Texto" }, error: null }),
  };
  contexto.from.mockReturnValueOnce(builder);
  return builder;
}

beforeEach(() => {
  vi.resetAllMocks();
  contexto.perfil.mockResolvedValue({ ok: true, org: { orgId: "empresa" }, user: { id: "admin" } });
  contexto.suporte.mockResolvedValue(null);
});

describe("Autorização de uso do dossiê", () => {
  it.each(["{", "{}", '{"approve":true}', '{"organization_id":"outra"}'])(
    "impede gravação vazia, inválida ou fora de escopo (%s)", async (input) => {
      expect((await gravar(input)).status).toBe(422);
      expect(contexto.from).not.toHaveBeenCalled();
    },
  );

  it.each([{}, { approve: false }])("retira aprovação anterior do rascunho (%o)", async (campos) => {
    const db = banco();
    expect((await gravar(JSON.stringify({ ...campos, purpose: "Novo texto" }))).status).toBe(200);
    expect(db.upsert).toHaveBeenCalledWith({
      organization_id: "empresa", purpose: "Novo texto", approved_at: null, approved_by: null,
      updated_at: expect.any(String),
    }, { onConflict: "organization_id" });
  });

  it("pausa somente na empresa ativa sem gravar textos ou cores", async () => {
    const db = banco();
    expect((await gravar('{"approve":false}')).status).toBe(200);
    expect(db.update).toHaveBeenCalledWith({ approved_by: null, approved_at: null, updated_at: expect.any(String) });
    expect(db.eq).toHaveBeenCalledWith("organization_id", "empresa");
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("grava a aprovação explícita com o usuário da sessão", async () => {
    const db = banco();
    expect((await gravar('{"approve":true,"purpose":"Nova versão"}')).status).toBe(200);
    expect(db.upsert).toHaveBeenCalledWith(expect.objectContaining({
      approved_by: "admin", approved_at: expect.any(String), organization_id: "empresa",
    }), { onConflict: "organization_id" });
  });
});
