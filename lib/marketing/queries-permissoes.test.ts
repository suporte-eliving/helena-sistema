import { describe, expect, it, vi } from "vitest";

const admin = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: admin }));

import { getMarketingCostsSummary, resolveAuthorizedMarketingOrgs } from "./queries";

const contexto = { activeOrgId: "a", activeOrgName: "Loja A", userId: "usuario" };
function simular(role = "manager", status = "active", falha?: string) {
  admin.mockReturnValue({
    from(tabela: string) {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        is() {
          return this;
        },
        in() {
          return this;
        },
        then(done: (value: unknown) => void) {
          done({
            data:
              tabela === "organizations"
                ? [{ id: "a", display_name: "Loja A", status }]
                : [{ organization_id: "a", role, revoked_at: null }],
            error: tabela === falha ? {} : null,
          });
        },
      };
    },
  });
}

describe("Escopo das consultas administrativas de marketing", () => {
  it("confere o vínculo e a situação mesmo na visão individual", async () => {
    simular();
    await expect(resolveAuthorizedMarketingOrgs(contexto)).resolves.toMatchObject({
      ok: true,
      orgIds: ["a"],
    });
    simular("agent");
    await expect(resolveAuthorizedMarketingOrgs(contexto)).resolves.toMatchObject({ ok: false });
    simular("manager", "suspended");
    await expect(resolveAuthorizedMarketingOrgs(contexto)).resolves.toMatchObject({ ok: false });
  });

  it.each(["organizations", "user_organizations"])(
    "descarta dados com erro em %s",
    async (falha) => {
      simular("manager", "active", falha);
      await expect(
        resolveAuthorizedMarketingOrgs({ ...contexto, requestedOrgIds: ["a"] }),
      ).resolves.toMatchObject({ ok: false });
    },
  );

  it("o suporte autorizado fica restrito à empresa acompanhada", async () => {
    simular("viewer");
    const escopo = { ...contexto, supportOrgId: "a" };
    await expect(resolveAuthorizedMarketingOrgs(escopo)).resolves.toMatchObject({
      ok: true,
      orgIds: ["a"],
    });
    await expect(
      resolveAuthorizedMarketingOrgs({ ...escopo, supportOrgId: "b" }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      resolveAuthorizedMarketingOrgs({
        ...escopo,
        isPlatformAdminRead: true,
        scope: "consolidated",
        requestedOrgIds: ["a"],
      }),
    ).resolves.toMatchObject({ ok: false });
  });

  it("consulta anúncios somente na empresa solicitada e não confunde erro de custo com zero", async () => {
    let falhar = false;
    admin.mockReturnValue({
      from(tabela: string) {
        let erro = false;
        return {
          select(campos: string) {
            if (tabela === "ad_insights_connections" && campos !== "organization_id") erro = true;
            return this;
          },
          in(col: string, ids: string[]) {
            expect([col, ids]).toEqual(["organization_id", ["a"]]);
            return this;
          },
          gte() {
            return this;
          },
          lte() {
            return this;
          },
          is() {
            return this;
          },
          then(done: (v: unknown) => void) {
            const comErro = erro || (falhar && tabela === "marketing_operation_costs");
            done({
              data:
                !comErro && tabela === "ad_insights_connections" ? [{ organization_id: "a" }] : [],
              error: comErro ? {} : null,
            });
          },
        };
      },
    });
    const dados = { orgIds: ["a"], fromIso: "2026-01-01T00:00:00Z", toIso: "2026-01-31T00:00:00Z" };
    await expect(getMarketingCostsSummary(dados)).resolves.toMatchObject({
      paidAdsInvestment: { connected: true },
    });
    falhar = true;
    await expect(getMarketingCostsSummary(dados)).rejects.toThrow();
  });
});
