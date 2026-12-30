import { describe, expect, it, vi } from "vitest";
import { scheduleMarketingPost, rescheduleMarketingPost, retryMarketingPost } from "./service";

const configuracao = vi.hoisted(() => ({ MARKETING_PUBLICATION_FLOW: "off" }));
vi.mock("@/lib/env", () => ({ env: configuracao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => { throw new Error("Não deve abrir o banco."); } }));

describe("fila editorial sem despacho acumulado", () => {
  it.each(["off", "videos"])("bloqueia os três comandos que poderiam liberar pendências em %s", async (modo) => {
    configuracao.MARKETING_PUBLICATION_FLOW = modo;
    const ctx = { organizationId: "org", actorRole: "manager", actorUserId: "gestor" };
    const post = { id: "post", revision: 7 };
    const horario = { scheduledFor: "2099-05-05T09:00:00Z", scheduledTimezone: "UTC" };
    const reserva = {
      expectedScheduledFor: "2099-05-04T09:00:00Z",
      expectedUpdatedAt: "2026-12-29T09:00:00.123456Z",
    };
    const pausa = { httpStatus: 409, code: "state_conflict" };

    await expect(scheduleMarketingPost(ctx, { ...post, ...horario })).rejects.toMatchObject(pausa);
    await expect(rescheduleMarketingPost(ctx, { ...post, ...horario, reserva })).rejects.toMatchObject(pausa);
    await expect(retryMarketingPost(ctx, post)).rejects.toMatchObject(pausa);
  });
});
