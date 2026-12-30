// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cancelMarketingPost, type MarketingActorContext } from "./service";

const m = vi.hoisted(() => ({ operante: vi.fn(), rpc: vi.fn(), audit: vi.fn() }));
vi.mock("@/lib/env", () => ({ env: { MARKETING_PUBLICATION_FLOW: "off" } }));
vi.mock("@/lib/audit", () => ({ audit: m.audit }));
vi.mock("./store", () => ({ listAuthorizedDestinationsForOrg: vi.fn() }));
vi.mock("@/lib/organizacao/operante", () => ({
  assertOrgOperante: m.operante, OrgNaoOperanteError: class extends Error {},
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => { throw new Error("Banco não esperado"); } }));

const org = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const ctx: MarketingActorContext = {
  organizationId: org, actorUserId: "gestor", actorRole: "manager",
  db: { rpc: m.rpc } as unknown as NonNullable<MarketingActorContext["db"]>,
};
const cancelado = {
  id, organization_id: org, revision: 3, status: "cancelled",
  scheduled_for: "2027-04-15T17:15:00Z", updated_at: "2027-01-11T09:52:00.000111Z",
};
const reserva = { expectedScheduledFor: cancelado.scheduled_for, expectedUpdatedAt: "2027-01-11T09:52:00.000110Z" };
const cancelar = () => cancelMarketingPost(ctx, { id, revision: 3, reserva });
beforeEach(() => { vi.resetAllMocks(); });

describe("Confirmação do cancelamento antes da auditoria", () => {
  it.each([
    null, {}, [cancelado], { ...cancelado, updated_at: null }, { ...cancelado, scheduled_for: null },
    { ...cancelado, scheduled_for: "2027-04-15T17:15:00.000001Z" }, { ...cancelado, id: org }, { ...cancelado, organization_id: id },
    { ...cancelado, revision: 4 }, { ...cancelado, status: "scheduled" },
  ])("não declara êxito para resposta incompleta ou divergente (%#)", async (data) => {
    m.rpc.mockResolvedValue({ data, error: null });
    await expect(cancelar()).rejects.toMatchObject({ httpStatus: 409, code: "state_conflict" });
    expect(m.rpc).toHaveBeenCalledOnce();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("mantém o histórico de horário e permite cancelar mesmo com o envio pausado", async () => {
    m.rpc.mockResolvedValue({ data: cancelado, error: null });
    await expect(cancelar()).resolves.toEqual(cancelado);
    expect(m.operante).toHaveBeenCalledWith(ctx.db, org);
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith("fn_marketing_agendamento_condicional", expect.objectContaining({
      p_expected_status: "scheduled", p_scheduled_for: cancelado.scheduled_for,
      p_updated_at: reserva.expectedUpdatedAt, p_payload: { confirm_cancel: true },
      p_id: id, p_org: org, p_command: "cancel", p_revision: 3, p_actor: "gestor",
    }));
    expect(m.audit).toHaveBeenCalledOnce();
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({
      action: "marketing.post_cancelled", organizationId: org, resourceId: id,
      metadata: expect.objectContaining({ status: "cancelled", revision: 3 }),
    }));
  });

  it.each([["55P03", 409], ["42501", 403], ["PGRST202", 409], ["42883", 409], ["22023", 422]] as const)(
    "não repete pelo comando legado ao receber %s", async (code, httpStatus) => {
      m.rpc.mockResolvedValue({ error: { code, message: "operação indisponível" } });
      await expect(cancelar()).rejects.toMatchObject({ httpStatus });
      expect(m.rpc).toHaveBeenCalledExactlyOnceWith("fn_marketing_agendamento_condicional", expect.anything());
      expect(m.audit).not.toHaveBeenCalled();
    },
  );

  it("não transforma uma entrega iniciada em cancelamento", async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: "Envio iniciado: não é possível cancelar com segurança." } });
    await expect(cancelar()).rejects.toMatchObject({ httpStatus: 409, code: "state_conflict" });
    expect(m.audit).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledOnce();
  });
});
