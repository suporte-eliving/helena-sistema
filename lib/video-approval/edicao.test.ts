import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpContext } from "@/lib/mcp/types";
import { PATCH, DELETE } from "@/app/api/v1/videos/[id]/route";
import { POST } from "@/app/api/v1/videos/[id]/reject/route";
import { crmManageVideoApprovalQueue } from "@/lib/mcp/tools/maestro-crescimento-marketing";
import { CONFERIR_ENVIO } from "./confirmacao";

const m = vi.hoisted(() => ({
  admin: vi.fn(), auditar: vi.fn(), autorizar: vi.fn(), gravar: vi.fn(), publicar: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.autorizar }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/audit", () => ({ audit: m.auditar }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.admin }));
vi.mock("@/lib/video-approval/publisher", () => ({ publicarVideoDaFila: m.publicar }));
vi.mock("@/lib/mcp/tools/marketing-hermes", () => ({ TOOLS_HANDLER_MARKETING_HERMES: [] }));
vi.mock("@/lib/channels/social/publicacao", () => ({}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

const org = "11111111-1111-4111-8111-111111111111";
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const versao = "2026-12-29T08:14:00.123456Z";
type Linha = Record<string, unknown>;
type Falha = "corrida" | "erro" | "outra" | "truncado" | "leitura" | "resposta";
function banco(status = "pending_approval", destinos: Linha[] = [], falha?: Falha) {
  const video = { id, organization_id: org, updated_at: versao, title: "Vídeo", status, published_at: null, last_error: null };
  const db = {
    from(tabela: string) {
      const filtros: Linha = {};
      let dados: Linha | null | undefined;
      const q = {
        eq(chave: string, valor: string) { filtros[chave] = valor; return this; },
        neq(chave: string, valor: string) { filtros["!" + chave] = valor; return this; },
        update(patch: Linha) { dados = patch; return this; },
        delete() { dados = null; return this; },
        select() { return this; },
        async maybeSingle() {
          expect(tabela).toBe("social_video_queue");
          expect(filtros).toMatchObject({ id, organization_id: org });
          if (dados === undefined) return {
            data: falha === "outra" ? { ...video, organization_id: "outra" } : video, error: null,
          };
          m.gravar(dados, filtros);
          if (filtros["!status"] === status) return { data: null, error: null };
          if (falha === "corrida" || falha === "erro") return {
            data: null, error: falha === "erro" ? { message: "falha" } : null,
          };
          return { data: { ...video, ...dados, id: falha === "resposta" ? "outro" : id }, error: null };
        },
        then(fim: (res: unknown) => void) {
          expect(tabela).toBe("social_publish_jobs");
          expect(filtros).toEqual({ organization_id: org, video_id: id });
          fim({ data: destinos.map((d) => ({ organization_id: org, video_id: id, ...d })),
            count: destinos.length + Number(falha === "truncado"), error: falha === "leitura" ? {} : null });
        },
      };
      return q;
    },
  };
  m.admin.mockReturnValue(db);
  return { supabase: db, actor: { type: "user", id }, organizationId: org, requestId: "teste" } as unknown as McpContext;
}

const chamada = (acao: string, versaoAtual = versao) => {
  const excluir = acao === "excluir";
  const req = new NextRequest("http://localhost/api/v1/videos/" + id +
    (excluir ? "?expectedUpdatedAt=" + encodeURIComponent(versaoAtual) : ""), {
    method: excluir ? "DELETE" : acao === "editar" ? "PATCH" : "POST",
    ...(excluir ? {} : { body: JSON.stringify({ expectedUpdatedAt: versaoAtual, title: "Revisado", reason: "Motivo" }) }),
  });
  const contexto = { params: Promise.resolve({ id }) };
  return excluir ? DELETE(req, contexto) : acao === "editar" ? PATCH(req, contexto) : POST(req, contexto);
};

beforeEach(() => {
  vi.resetAllMocks();
  m.autorizar.mockResolvedValue({ ok: true, user: { id }, org: { orgId: org } });
});

describe.each(["editar", "reprovar", "excluir"])("vídeo antes do envio, %s", (acao) => {
  it.each(["publishing", "published"])("preserva %s", async (status) => {
    banco(status);
    expect((await chamada(acao)).status).toBe(409);
    expect(m.gravar).not.toHaveBeenCalled();
    expect(m.auditar).not.toHaveBeenCalled();
  });
  it.each([
    { status: "submitting" }, { status: "submitted" }, { status: "published" },
    { status: "failed", error_message: CONFERIR_ENVIO },
  ])("não apaga histórico nem modifica uma entrega pendente %o", async (destino) => {
    banco("failed", [destino]);
    expect((await chamada(acao)).status).toBe(409);
    expect(m.gravar).not.toHaveBeenCalled();
  });
  it("conserva outra revisão", async () => {
    banco();
    expect((await chamada(acao, "2026-12-29T08:14:00.123455Z")).status).toBe(409);
    expect(m.gravar).not.toHaveBeenCalled();
  });
  it.each([["corrida", 409], ["erro", 500], ["outra", 404], ["truncado", 500],
    ["leitura", 500], ["resposta", 500]] as const)("falha segura em %s", async (falha, codigo) => {
    banco("pending_approval", [], falha);
    expect((await chamada(acao)).status).toBe(codigo);
    expect(m.auditar).not.toHaveBeenCalled();
  });
  it("grava a versão vigente da empresa", async () => {
    banco(acao === "reprovar" ? "scheduled" : "pending_approval");
    expect((await chamada(acao)).status).toBe(200);
    expect(m.gravar).toHaveBeenCalledOnce();
    expect(m.gravar.mock.calls[0]?.[1]).toMatchObject({
      status: acao === "reprovar" ? "scheduled" : "pending_approval", updated_at: versao,
    });
    if (acao === "reprovar") expect(m.gravar.mock.calls[0]?.[0]).toMatchObject({
      status: "rejected", next_retry_at: null, scheduled_for: null,
    });
    expect(m.publicar).not.toHaveBeenCalled();
  });
});

it("o identificador do provedor impede a exclusão até em uma falha", async () => {
  banco("failed", [{ status: "failed", external_post_id: "post" }]);
  expect((await chamada("excluir")).status).toBe(409);
  expect(m.gravar).not.toHaveBeenCalled();
});

it.each(["reject", "update_captions"] as const)("Maestro %s respeita a publicação e a revisão", async (action) => {
  const dados = { action, video_id: id, title: "Atualização", publish_mode: "auto_grid" as const };
  for (const ctx of [banco("published"), banco("publishing"), banco("pending_approval", [], "corrida")]) {
    expect(await crmManageVideoApprovalQueue.handler(dados, ctx)).toMatchObject({ code: "state_conflict" });
  }
  expect(m.auditar).not.toHaveBeenCalled();
  expect(m.gravar).toHaveBeenCalledOnce();
  expect(await crmManageVideoApprovalQueue.handler(dados, banco())).toMatchObject({ video: { id } });
  expect(m.publicar).not.toHaveBeenCalled();
});
