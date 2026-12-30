import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { impedimentoDaMarca, podeEditarPoliticaDaMarca } from "./aprovacao-da-marca";

const marca = { id: "marca", organization_id: "empresa", require_approval: true, approval_roles: ["admin"] };
const membro = { user_id: "a", organization_id: "empresa", role: "admin", revoked_at: null };
function banco(regra: unknown = marca, vinculo: unknown = membro) {
  return { from: (table: string) => ({
    select() { return this; },
    eq() { return this; },
    is() { return this; },
    async maybeSingle() {
      return { data: table === "marketing_brands" ? regra : vinculo, error: null };
    },
  }) } as unknown as SupabaseClient;
}

describe("Política de aprovação da marca", () => {
  it("reserva aprovação e troca de marca para a pessoa com o vínculo correto", async () => {
    const pessoa = { userId: "a", role: "admin" };
    expect(await impedimentoDaMarca(banco(), "empresa", "marca", "aprovar", pessoa)).toBeNull();
    expect(await impedimentoDaMarca(banco(), "empresa", "marca", "trocar", { ...pessoa, role: "manager" })).toBeTruthy();
    const gestor = { ...membro, role: "manager" };
    expect(await impedimentoDaMarca(banco(marca, gestor), "empresa", "marca", "aprovar", { userId: "a", role: "manager" })).toBeTruthy();
  });
  it("não altera a política por conta de um operador impedido", () => {
    expect(podeEditarPoliticaDaMarca(marca, "manager", true, ["admin"])).toBe(true);
    expect(podeEditarPoliticaDaMarca(marca, "manager", true, ["manager", "admin"])).toBe(false);
    expect(podeEditarPoliticaDaMarca(marca, "manager", false)).toBe(false);
    expect(podeEditarPoliticaDaMarca(marca, "admin", true, ["manager", "admin"])).toBe(true);
  });
  it.each(["externa", "dispensar"] as const)("preserva o fluxo comum e bloqueia %s só quando a marca exige", async (acao) => {
    expect(await impedimentoDaMarca(banco(), "empresa", "marca", acao)).toContain("aprovação interna");
    expect(await impedimentoDaMarca(banco(), "empresa", null, acao)).toBeNull();
    expect(await impedimentoDaMarca(banco({ ...marca, require_approval: false }), "empresa", "marca", acao)).toBeNull();
  });
  it("reconfirma o aprovador no agendamento e nega autorização antiga, cruzada ou revogada", async () => {
    expect(await impedimentoDaMarca(banco(), "empresa", "marca", "programar", { userId: "a" })).toBeNull();
    expect(await impedimentoDaMarca(banco(), "empresa", "marca", "programar")).toBeTruthy();
    for (const vinculo of [null, { ...membro, revoked_at: "2026" }, { ...membro, organization_id: "outra" },
      { ...membro, user_id: "b" }, { ...membro, role: "manager" }]) {
      expect(await impedimentoDaMarca(banco(marca, vinculo), "empresa", "marca", "programar", { userId: "a" })).toBeTruthy();
    }
  });
  it.each([null, { ...marca, organization_id: "outra" }, { ...marca, approval_roles: [] }, { ...marca, approval_roles: ["owner"] }])(
    "nega quando não é possível confirmar a política %#", async (regra) => {
      expect(await impedimentoDaMarca(banco(regra), "empresa", "marca", "externa")).toBeTruthy();
    },
  );
});
