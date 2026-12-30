import { MARKETING_PROVIDERS } from "@/lib/channels/marketing/contracts";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  db: vi.fn(),
  auth: vi.fn(),
  user: vi.fn(),
  platform: vi.fn(),
  audit: vi.fn(),
  encrypt: vi.fn(),
  decrypt: vi.fn(),
  sync: vi.fn(),
}));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: api.auth }));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdminEscrita: api.platform,
  falhaDaEscritaDePlatformAdmin: vi.fn(),
}));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: api.user }));
vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: async () => null,
  supportWriteError: () => null,
}));
vi.mock("@/lib/api/wrappers", () => ({
  fail: (code: string, _m: string, status: number) =>
    Response.json({ error: { code } }, { status }),
  ok: (data: unknown, options?: { status?: number }) =>
    Response.json({ data }, { status: options?.status ?? 200 }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: api.db }));
vi.mock("@/lib/audit", () => ({ audit: api.audit }));
vi.mock("@/lib/webhooks/secrets", () => ({
  decryptWebhookSecret: api.decrypt,
  encryptWebhookSecret: api.encrypt,
}));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: vi.fn() }));
vi.mock("@/lib/channels/marketing/providers", () => ({ discoverDetailedDestinations: api.sync }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/marketing/drive-mode", () => ({}));
vi.mock("@/lib/channels/marketing/media-inspector", () => ({}));
vi.mock("@/lib/marketing/external-links", () => ({}));
vi.mock("@/lib/marketing/interactions", () => ({}));
vi.mock("@/lib/marketing/report-schedule", () => ({}));
vi.mock("@/lib/email/roteador", () => ({}));
vi.mock("@/app/app/marketing/_lib/context", () => ({}));

import { GET, POST, PATCH, DELETE } from "./route";
import {
  revokeShareableReportAction,
  saveMarketingBrandAction,
  saveDestinationGrantAction,
  saveProviderConnectionAction,
  syncProviderConnectionAction,
} from "@/app/app/marketing/actions";

const org = "7168fa79-7502-4338-97f9-cb7cf254140e";
const outro = "84fbe3dc-c774-4034-a535-5fdc4af23a57";
const actor = "94a7d935-abfc-46cf-8cde-74fbdab35d06";
const conta = "89b38d58-f674-4c2f-8535-f5c494386791";
const dest = "d85e2886-d955-4139-bb06-be6b060e0546";
const grant = "dcdc8b18-58c3-4acf-bfda-1de6358b309a";
const corpo = { action: "upsert_grant", destination_uuid: dest };
const dadosAction = { remoteDestinationUuid: dest, enabled: true };

function requisicao(body: unknown = {}, query = "") {
  return {
    headers: new Headers(),
    json: async () => body,
    nextUrl: new URL("http://localhost/" + query),
  } as NextRequest;
}
type Linha = Record<string, unknown>;
function preparar(
  opcoes: { compartilhada?: boolean; suporte?: boolean; plataforma?: boolean; falha?: string } = {},
) {
  vi.clearAllMocks();
  const user = {
    id: actor,
    is_platform_admin: !!opcoes.plataforma,
    platform_admin_scope: opcoes.plataforma ? "full" : null,
    support: opcoes.suporte
      ? { access_mode: "full", status: "active", organization_id: org }
      : null,
  };
  api.auth.mockResolvedValue({ ok: true, user, org: { orgId: org, role: "admin" } });
  api.user.mockResolvedValue(user);
  api.platform.mockResolvedValue({ user: { id: actor }, platformAdmin: { scope: "full" } });
  const base: Record<string, Linha[]> = {
    organizations: [{ id: org, status: "active" }],
    marketing_provider_connections: [
      {
        id: conta,
        label: "Rede",
        scope_mode: opcoes.compartilhada ? "all" : "selected",
        allowed_organization_ids: opcoes.compartilhada ? [] : [org],
        provider: MARKETING_PROVIDERS[0],
        enabled: true,
        connection_state: "account_connected",
      },
    ],
    marketing_remote_destinations: [
      {
        id: dest,
        connection_id: conta,
        provider: MARKETING_PROVIDERS[0],
        remote_destination_id: "pagina",
        display_name: "Página",
        network: "facebook",
        account_type: "page",
        remote_status: "ACTIVE",
        granted_scopes: [],
        missing_scopes: [],
      },
    ],
    marketing_destination_grants: [
      {
        id: grant,
        organization_id: org,
        connection_id: conta,
        destination_uuid: dest,
        remote_destination_id: "pagina",
        enabled: true,
        min_role: "agent",
      },
    ],
    marketing_brands: [{ id: outro, organization_id: outro }],
    user_organizations: [{ user_id: outro, organization_id: outro, revoked_at: null }],
  };
  const escrita = vi.fn();
  const db = {
    from(tabela: string) {
      let linhas = base[tabela] ?? [];
      const error = opcoes.falha === tabela ? {} : null;
      let alteracao: Linha | undefined;
      function aplicar() {
        if (!alteracao || error) return;
        for (const row of linhas) {
          escrita(tabela, alteracao);
          Object.assign(row, alteracao);
        }
        alteracao = undefined;
      }
      const gravar = (row: Linha = {}) => {
        escrita(tabela, row);
        linhas = [{ id: grant, ...row }];
      };
      return {
        order() {
          return this;
        },
        select() {
          return this;
        },
        eq(k: string, v: unknown) {
          linhas = linhas.filter((r) => r[k] === v);
          return this;
        },
        neq(k: string, v: unknown) {
          linhas = linhas.filter((r) => r[k] !== v);
          return this;
        },
        lt(k: string, v: string) {
          linhas = linhas.filter((r) => typeof r[k] === "string" && r[k] < v);
          return this;
        },
        is(k: string, v: unknown) {
          return this.eq(k, v);
        },
        in(k: string, vs: string[]) {
          linhas = linhas.filter((r) => vs.includes(String(r[k])));
          return this;
        },
        contains(k: string, vs: string[]) {
          linhas = linhas.filter((r) => vs.every((v) => Array.isArray(r[k]) && r[k].includes(v)));
          return this;
        },
        upsert(row: Linha) {
          gravar(row);
          return this;
        },
        delete() {
          gravar();
          return this;
        },
        update(row: Linha) {
          alteracao = row;
          return this;
        },
        single() {
          aplicar();
          return { data: linhas[0] ?? null, error };
        },
        maybeSingle() {
          return this.single();
        },
        then(done: (v: unknown) => void) {
          aplicar();
          done({ data: linhas, error });
        },
      };
    },
  } as unknown as SupabaseClient;
  api.db.mockReturnValue(db);
  return { escrita, base };
}

describe("Contas do Marketing, API e ações do painel", () => {
  it("lista apenas destinos ainda válidos para a empresa", async () => {
    const { base, escrita } = preparar();
    const ok = await GET(requisicao());
    expect((await ok.json()).data.authorizedDestinations).toHaveLength(1);
    base.marketing_provider_connections![0]!.allowed_organization_ids = [outro];
    const res = await GET(requisicao());
    expect((await res.json()).data.authorizedDestinations).toHaveLength(0);
    expect(escrita).not.toHaveBeenCalled();
  });
  it("uma falha de leitura não retorna dados com sucesso", async () => {
    preparar({ falha: "marketing_remote_destinations" });
    expect((await GET(requisicao())).status).toBe(500);
  });
  it("administrador de empresa não reivindica destino compartilhado pela API ou pela ação", async () => {
    const { escrita } = preparar({ compartilhada: true });
    expect((await POST(requisicao(corpo))).status).toBe(403);
    expect((await saveDestinationGrantAction(dadosAction)).ok).toBe(false);
    expect(escrita).not.toHaveBeenCalled();
    expect(api.audit).not.toHaveBeenCalled();
  });
  it.each([{ brand_id: outro }, { allowed_user_ids: [outro] }])(
    "impede associar pessoas ou marcas de outra empresa",
    async (fora) => {
      const { escrita } = preparar();
      expect((await POST(requisicao({ ...corpo, ...fora }))).status).toBe(403);
      expect(escrita).not.toHaveBeenCalled();
    },
  );
  it.each([true, false])(
    "preserva uma alteração legítima de permissão pela plataforma ou pela empresa",
    async (plataforma) => {
      const { escrita } = preparar({ plataforma, compartilhada: plataforma });
      expect((await POST(requisicao(corpo))).status).toBe(201);
      expect(await saveDestinationGrantAction(dadosAction)).toMatchObject({
        ok: true,
        data: { grantId: grant },
      });
      expect(escrita).toHaveBeenCalledTimes(2);
      expect(escrita).toHaveBeenCalledWith(
        "marketing_destination_grants",
        expect.objectContaining({ organization_id: org, granted_by: actor }),
      );
    },
  );
  it("o acompanhamento não altera credenciais nem permissões pela API", async () => {
    const { escrita } = preparar({ suporte: true, plataforma: true });
    const pedidos = [
      await POST(requisicao(corpo)),
      await POST(
        requisicao({
          action: "save_connection",
          provider: MARKETING_PROVIDERS[0],
          label: "Teste",
          api_key: "valor-ficticio",
        }),
      ),
      await POST(requisicao({ action: "sync_connection", connection_id: conta })),
      await PATCH(requisicao({ connection_id: conta, label: "Teste" })),
      await DELETE(requisicao({}, "?connection_id=" + conta)),
      await DELETE(requisicao({}, "?grant_id=" + grant)),
    ];
    expect(pedidos.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403]);
    expect(escrita).not.toHaveBeenCalled();
    expect(api.audit).not.toHaveBeenCalled();
    expect(api.encrypt).not.toHaveBeenCalled();
    expect(api.decrypt).not.toHaveBeenCalled();
    expect(api.sync).not.toHaveBeenCalled();
  });
  it("o acompanhamento não altera credenciais nem permissões pelas ações", async () => {
    const { escrita } = preparar({ suporte: true, plataforma: true });
    expect((await saveDestinationGrantAction(dadosAction)).ok).toBe(false);
    expect((await syncProviderConnectionAction({ connectionId: conta })).ok).toBe(false);
    expect(
      (
        await saveProviderConnectionAction({
          provider: MARKETING_PROVIDERS[0],
          label: "Teste",
          apiKey: "valor-ficticio",
        })
      ).ok,
    ).toBe(false);
    expect(escrita).not.toHaveBeenCalled();
    expect(api.db).not.toHaveBeenCalled();
    expect(api.audit).not.toHaveBeenCalled();
  });
});

describe("Edição de permissões, vínculo de empresa e recibos", () => {
  it("não apaga a lista privada nem a marca quando o campo não foi enviado", async () => {
    const { escrita } = preparar();
    expect((await POST(requisicao(corpo))).status).toBe(201);
    expect((await saveDestinationGrantAction(dadosAction)).ok).toBe(true);
    expect(escrita).toHaveBeenCalledTimes(2);
    for (const [tabela, payload] of escrita.mock.calls) {
      expect(tabela).toBe("marketing_destination_grants");
      expect(payload).not.toHaveProperty("allowed_user_ids");
      expect(payload).not.toHaveProperty("brand_id");
      expect(payload).not.toHaveProperty("native_target_override");
    }
  });

  it("persiste uma lista explícita de membros válidos e aceita limpeza deliberada", async () => {
    const { escrita, base } = preparar();
    base.user_organizations!.push({ organization_id: org, user_id: actor, revoked_at: null });
    expect((await POST(requisicao({ ...corpo, allowed_user_ids: [actor, actor] }))).status).toBe(201);
    expect(escrita.mock.calls[0]?.[1]).toMatchObject({ allowed_user_ids: [actor] });
    expect((await POST(requisicao({ ...corpo, allowed_user_ids: null }))).status).toBe(201);
    expect(escrita.mock.calls[1]?.[1]).toMatchObject({ allowed_user_ids: null });
  });

  it("recusa ações de outra aba após a troca de empresa sem escrever nem sincronizar", async () => {
    const { escrita } = preparar({ plataforma: true });
    const aba = { orgIdDaAba: outro };
    const rejeitar = { ok: false, error: "A empresa ativa mudou. Atualize a página." };
    expect(await saveProviderConnectionAction({
      ...aba,
      provider: MARKETING_PROVIDERS[0],
      label: "Teste",
      apiKey: "valor-ficticio",
    })).toEqual(rejeitar);
    expect(await syncProviderConnectionAction({ ...aba, connectionId: conta })).toEqual(rejeitar);
    expect(await saveDestinationGrantAction({ ...aba, ...dadosAction })).toEqual(rejeitar);
    expect(escrita).not.toHaveBeenCalled();
    expect(api.sync).not.toHaveBeenCalled();
    expect(api.audit).not.toHaveBeenCalled();
  });

  it("não confirma nem audita o cancelamento do link de outra empresa", async () => {
    const { escrita, base } = preparar();
    base.marketing_reports = [{ id: grant, organization_id: outro }];
    expect((await revokeShareableReportAction({ reportId: grant })).ok).toBe(false);
    expect(escrita).not.toHaveBeenCalled();
    expect(api.audit).not.toHaveBeenCalled();
  });

  it("confirma o cancelamento do próprio link só após receber o identificador", async () => {
    const { escrita, base } = preparar();
    base.marketing_reports = [{ id: grant, organization_id: org }];
    expect(await revokeShareableReportAction({ reportId: grant })).toMatchObject({
      ok: true,
      data: { revoked: true },
    });
    expect(escrita).toHaveBeenCalledTimes(1);
    expect(api.audit).toHaveBeenCalledTimes(1);
  });

  it("nega ampliar o próprio papel, preserva o padrão e confirma uma gravação administrativa completa", async () => {
    const { base, escrita } = preparar();
    const anterior = { id: conta, organization_id: org, is_default: false, updated_at: "2020",
      require_approval: true, approval_roles: ["admin"] };
    base.marketing_brands = [anterior];
    const dados = {
      id: conta, name: "Equipe", expectedUpdatedAt: "2020", requireApproval: true,
      approvalRoles: ["manager", "admin"], primaryColor: "#234567", accentColor: "#ffffff",
    };
    api.auth.mockResolvedValue({ ok: true, user: { id: actor }, org: { orgId: org, role: "manager" } });
    expect((await saveMarketingBrandAction(dados)).ok).toBe(false);
    expect(escrita).not.toHaveBeenCalled();
    api.auth.mockResolvedValue({ ok: true, user: { id: actor }, org: { orgId: org, role: "admin" } });
    expect((await saveMarketingBrandAction(dados)).ok).toBe(true);
    expect(anterior).toMatchObject({
      require_approval: true, approval_roles: ["manager", "admin"], primary_color: "#234567", accent_color: "#ffffff",
    });
    expect((await saveMarketingBrandAction(dados)).ok).toBe(false);
    expect(escrita).toHaveBeenCalledTimes(1);
  });
  it("não remove a marca padrão ao tentar alterar marca de outra empresa", async () => {
    const { escrita, base } = preparar();
    const atual = { id: grant, organization_id: org, is_default: true, updated_at: "2020" };
    base.marketing_brands!.push(atual);
    expect((await saveMarketingBrandAction({ id: outro, name: "Marca", isDefault: true })).ok).toBe(false);
    expect(atual.is_default).toBe(true);
    expect(escrita).not.toHaveBeenCalled();
    expect(api.audit).not.toHaveBeenCalled();
  });

  it("altera só o padrão antigo da empresa após gravar o novo", async () => {
    const { base, escrita } = preparar();
    const atual = { id: grant, organization_id: org, is_default: true, updated_at: "2020" };
    const seguinte = { id: conta, organization_id: org, is_default: false, updated_at: "2020" };
    const externo = { id: outro, organization_id: outro, is_default: true, updated_at: "2020" };
    base.marketing_brands = [atual, seguinte, externo];
    expect((await saveMarketingBrandAction({ id: conta, name: "Marca", isDefault: true })).ok).toBe(true);
    expect([atual.is_default, seguinte.is_default, externo.is_default]).toEqual([false, true, true]);
    expect(escrita.mock.calls.map(([, row]) => row.is_default)).toEqual([true, false]);
  });
});

describe("Permissões omitidas na alteração parcial da autorização", () => {
  it("não reativa, remove a preferência nem reduz o papel mínimo na edição parcial", async () => {
    const { escrita } = preparar();
    expect((await POST(requisicao({ ...corpo, allowed_user_ids: null }))).status).toBe(201);
    const viaApi = escrita.mock.calls[0]?.[1];
    expect(viaApi).toHaveProperty("allowed_user_ids", null);
    expect(viaApi).not.toHaveProperty("enabled");
    expect(viaApi).not.toHaveProperty("is_preferred_provider");
    expect(viaApi).not.toHaveProperty("min_role");
    expect((await saveDestinationGrantAction({ ...dadosAction, enabled: false })).ok).toBe(true);
    const viaAcao = escrita.mock.calls[1]?.[1];
    expect(viaAcao).toHaveProperty("enabled", false);
    expect(viaAcao).not.toHaveProperty("min_role");
    expect(viaAcao).not.toHaveProperty("is_preferred_provider");
  });

  it("preserva opções explícitas, inclusive false, e registra o que o banco devolveu", async () => {
    const { escrita } = preparar();
    const opcoes = { enabled: false, is_preferred_provider: false, min_role: "admin" };
    expect((await POST(requisicao({ ...corpo, ...opcoes }))).status).toBe(201);
    expect(escrita.mock.calls[0]?.[1]).toMatchObject(opcoes);
    expect(api.audit.mock.calls[0]?.[0].metadata).toMatchObject({ enabled: false, min_role: "admin" });
  });
});
