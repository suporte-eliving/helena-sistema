import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpContext } from "@/lib/mcp/types";

const m = vi.hoisted(() => ({
  audit: vi.fn(), client: vi.fn(), suporte: vi.fn(), admin: vi.fn(), papel: vi.fn(),
  limparNumero: vi.fn(), convite: vi.fn(), cookie: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: m.client }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: m.suporte }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: m.papel }));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({ requirePlatformAdminEscrita: m.admin }));
vi.mock("@/lib/auth/issue-invite", () => ({ issueInvite: m.convite }));
vi.mock("@/lib/supabase/cookie-secure", () => ({ cookieSecure: () => false }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: m.cookie }) }));
vi.mock("@/lib/video-approval/google-drive", () => ({ temDriveConectadoViaMaton: async () => false }));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({ limparCacheDoNumeroInterno: m.limparNumero }));
vi.mock("@/lib/channels/social/publicacao", () => ({}));
vi.mock("@/lib/instalacao/modulos", () => ({
  moduloLigado: async () => false, MODULOS_OPCIONAIS: [], MODULOS_OPCIONAIS_POR_FLAG: [],
}));
vi.mock("@/lib/cobranca/dono", () => ({}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/mcp/tools/catalogo", () => ({ VALID_TOOL_IDS: [] }));
vi.mock("@/lib/mcp/tools/privacidade", () => ({}));
vi.mock("@/lib/mcp/tools/selecao-por-pacote", () => ({}));
vi.mock("@/lib/ai/agents/duplicate", () => ({}));
vi.mock("@/lib/ai/pontos/registro", () => ({}));
vi.mock("@/lib/ai/pontos/resolver", () => ({}));
vi.mock("@/lib/maestro/specialists", () => ({}));

import { comCacheCurto, esquecerTudo, etiquetaDeOrg, etiquetaDeUsuario } from "@/lib/auth/cache-curto";
import { aplicarConvite } from "@/lib/auth/aplicar-convite";
import { crmManageTeamAndInvites } from "@/lib/mcp/tools/maestro-governanca-modulos";
import { platformCreateTenant } from "@/lib/mcp/tools/maestro-plataforma-saas";
import { POST } from "@/app/api/v1/admin/tenants/route";
import { PUT } from "@/app/api/v1/videos/config/route";

const ORG = "33333333-3333-4333-8333-333333333333";
const ALVO = "22222222-2222-4222-8222-222222222222";
const ATOR = "11111111-1111-4111-8111-111111111111";
const EMAIL = "operador@example.test";

function ctx(db: unknown, token = false): McpContext {
  return {
    organizationId: ORG, role: "admin", requestId: "teste", apiTokenId: token ? ATOR : "",
    actor: token ? { type: "api_token", id: ATOR } : { type: "user", id: ATOR },
    supabase: db as McpContext["supabase"],
  };
}
function ler(user: string, valor: string, org?: string) {
  return comCacheCurto({
    chave: "permissoes:" + user,
    etiquetas: [etiquetaDeUsuario(user)],
    etiquetasDoValor: () => org ? [etiquetaDeOrg(org)] : [],
    carregar: async () => valor,
  });
}

function consulta(linha: unknown) {
  const q = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(), upsert: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(async () => ({ data: linha, error: null })),
    single: vi.fn(async () => ({ data: linha, error: null })),
  };
  return q;
}

beforeEach(() => {
  vi.resetAllMocks();
  esquecerTudo();
  m.suporte.mockResolvedValue(null);
  m.admin.mockResolvedValue({ user: { id: ATOR, email: EMAIL }, platformAdmin: { scope: "full" } });
  m.papel.mockResolvedValue({ ok: true, user: { id: ATOR }, org: { orgId: ORG } });
});

describe("a escrita invalida o cache real da pessoa afetada", () => {
  it.each(["alterar_papel", "revogar_membro", "reativar_membro"] as const)(
    "Maestro %s não confunde alvo, ator e outra empresa", async (operacao) => {
      const membro = { id: "vinculo", user_id: ALVO, role: "manager",
        revoked_at: operacao === "reativar_membro" ? "2026-12-10T12:00:00Z" : null };
      const leitura = consulta(membro);
      const alteracao = consulta(membro);
      const db = { from: vi.fn().mockReturnValueOnce(leitura).mockReturnValueOnce(alteracao) };
      await ler(ATOR, "administrador", ORG);
      await ler(ALVO, "antigo", ORG);
      alteracao.single.mockImplementationOnce(async () => {
        expect(await ler(ALVO, "durante", ORG)).toBe("durante");
        return { data: membro, error: null };
      });
      await crmManageTeamAndInvites.handler(
        { operacao, user_id: ALVO, role: operacao === "alterar_papel" ? "agent" : undefined },
        ctx(db, operacao === "reativar_membro"),
      );
      for (const q of [leitura, alteracao]) {
        expect(q.eq).toHaveBeenCalledWith("organization_id", ORG);
        expect(q.eq).toHaveBeenCalledWith("user_id", ALVO);
      }
      expect(alteracao.update).toHaveBeenCalledTimes(1);
      expect(await ler(ALVO, "atual", ORG)).toBe("atual");
      expect(await ler(ATOR, "recarregou", ORG)).toBe("administrador");
    },
  );

  it("a perda de resposta expurga a leitura feita durante a escrita, sem auditar sucesso", async () => {
    const q = consulta({ id: "vinculo", role: "agent", user_id: ALVO, revoked_at: null });
    q.single.mockImplementationOnce(async () => {
      await ler(ALVO, "antigo", ORG);
      throw new Error("sem resposta");
    });
    await expect(crmManageTeamAndInvites.handler({ operacao: "revogar_membro", user_id: ALVO },
      ctx({ from: () => q }))).rejects.toThrow("sem resposta");
    expect(await ler(ALVO, "revogado", ORG)).toBe("revogado");
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("sem vínculo na empresa não altera nem invalida a pessoa", async () => {
    const q = consulta(null);
    await ler(ALVO, "outra empresa", "outra");
    await expect(crmManageTeamAndInvites.handler({ operacao: "revogar_membro", user_id: ALVO },
      ctx({ from: () => q }))).rejects.toMatchObject({ code: "not_found" });
    expect(q.update).not.toHaveBeenCalled();
    expect(await ler(ALVO, "recarregou")).toBe("outra empresa");
  });

  it.each(["admin", "manager"] as const)("aceite %s e entrega da administração provisória", async (role) => {
    const linha = consulta({ revoked_at: null });
    m.client.mockReturnValue({
      from: () => linha,
      rpc: async () => {
        await ler(ALVO, "sem empresa");
        await ler(ATOR, "provisório", ORG);
        return { data: { id: "novo", changed: true }, error: null };
      },
    });
    await ler("terceiro", "outra empresa", "outra");
    expect(await aplicarConvite({
      userId: ALVO,
      payload: { email: EMAIL, invite_id: ALVO, organization_id: ORG, role, exp: 2_000_000_000 },
    })).toMatchObject({ ok: true });
    expect(await ler(ALVO, "aceito", ORG)).toBe("aceito");
    expect(await ler(ATOR, "atualizado")).toBe(role === "admin" ? "atualizado" : "provisório");
    expect(await ler("terceiro", "recarregou")).toBe("outra empresa");
  });
});

const empresa = { display_name: "Loja teste", slug: "loja-teste", plan: "standard" as const, owner_email: EMAIL };
function requisicao(path: string, method: string, body: object) {
  return new NextRequest("http://localhost/api/v1/" + path, { method,
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
function plataforma(scope: string) {
  const rpc = vi.fn(async () => {
    await ler(ATOR, "sem vínculo");
    return { data: { id: ORG, ...empresa, created: true }, error: null };
  });
  return { rpc, from: () => consulta({ user_id: ATOR, scope, revoked_at: null }),
    auth: { admin: { getUserById: async () => ({ data: { user: { email: EMAIL } } }) } } };
}

describe("plataforma e dados da equipe", () => {
  it.each(["Maestro", "REST"])("criação via %s vincula o ator antes da próxima leitura", async (via) => {
    const db = plataforma("full");
    m.client.mockReturnValue(db);
    if (via === "Maestro") {
      await expect(platformCreateTenant.handler(empresa, ctx(db))).resolves.toMatchObject({ id: ORG });
    } else {
      expect((await POST(requisicao("admin/tenants", "POST", empresa))).status).toBe(201);
    }
    expect(db.rpc).toHaveBeenCalledWith("fn_create_tenant_with_owner", expect.objectContaining({ p_actor: ATOR }));
    expect(await ler(ATOR, "admin", ORG)).toBe("admin");
    expect(m.convite).not.toHaveBeenCalled();
  });

  it("Maestro com suporte somente leitura não cria vínculo", async () => {
    const db = plataforma("support_readonly");
    await ler(ATOR, "somente leitura");
    await expect(platformCreateTenant.handler(empresa, ctx(db))).rejects.toMatchObject({ code: "forbidden" });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(await ler(ATOR, "alterado")).toBe("somente leitura");
  });

  it.each([true, false])("WhatsApp pessoal só confirma o próprio vínculo, existente=%s", async (existe) => {
    const membro = consulta(existe ? { user_id: ATOR } : null);
    const drive = consulta({ id: "drive", status: "disconnected" });
    m.client.mockReturnValue({ from: (t: string) => t === "user_organizations" ? membro : drive });
    await ler(ATOR, "antes", ORG);
    const res = await PUT(requisicao("videos/config", "PUT", { userWhatsappE164: null }));
    expect(res.status).toBe(existe ? 200 : 500);
    expect(membro.eq).toHaveBeenCalledWith("organization_id", ORG);
    expect(membro.eq).toHaveBeenCalledWith("user_id", ATOR);
    expect(membro.is).toHaveBeenCalledWith("revoked_at", null);
    expect(await ler(ATOR, "depois", ORG)).toBe("depois");
    expect(m.limparNumero).toHaveBeenCalledOnce();
    expect(drive.upsert).toHaveBeenCalledTimes(existe ? 1 : 0);
    expect(m.audit).toHaveBeenCalledTimes(existe ? 2 : 0);
  });

  it("acompanhamento sem escrita interrompe o PUT antes de consultar ou gravar", async () => {
    m.suporte.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect((await PUT(requisicao("videos/config", "PUT", { userWhatsappE164: null }))).status).toBe(403);
    expect(m.client).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
});
