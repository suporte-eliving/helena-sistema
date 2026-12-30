import { describe, expect, it } from "vitest";
import { impedimentoDoDestino } from "./destino-do-compositor";

const conta = {
  organizationId: "org", brandId: "marca", grantEnabled: true, connectionEnabled: true,
  connectionState: "account_connected", remoteStatus: "ACTIVE", minRole: "manager",
} as const;
const ativa = { ...conta, allowedUserIds: ["pessoa"] };
const selecao = { organizationId: "org", userId: "pessoa", role: "admin", brandId: "marca" } as const;
describe("Contas do compositor", () => {
  it("permite a conta elegível", () => expect(impedimentoDoDestino(ativa, selecao)).toBeNull());
  it("aceita uma conta da empresa sem restrição de marca ou pessoa", () => {
    expect(impedimentoDoDestino({ ...ativa, allowedUserIds: [], brandId: null }, { ...selecao, brandId: "" })).toBeNull();
  });
  it.each([
    ["sem concessão", { grantEnabled: false }], ["de outra empresa", { organizationId: "outro" }],
    ["fora da marca", { brandId: "outra" }], ["de outro perfil", { allowedUserIds: ["gestor"] }],
    ["inativa", { remoteStatus: "INACTIVE" }], ["desligada", { connectionEnabled: false }],
    ["inválida", { connectionState: "invalid" }], ["suspensa", { connectionState: "disabled" }],
  ] as Array<[string, Partial<NonNullable<Parameters<typeof impedimentoDoDestino>[0]>>]>)("recusa conta %s mesmo para o administrador", (_, campos) => {
    expect(impedimentoDoDestino({ ...ativa, ...campos }, selecao)).toBeTruthy();
  });
  it("recusa autorização que desapareceu durante a edição", () => {
    expect(impedimentoDoDestino(undefined, selecao)).toBeTruthy();
  });
  it("exige o papel mínimo indicado", () => {
    expect(impedimentoDoDestino(ativa, { ...selecao, role: "agent" })).toBeTruthy();
  });
  it("reavalia o destino após uma troca de marca", () => {
    expect(impedimentoDoDestino(ativa, { ...selecao, brandId: "" })).toContain("marca");
  });
});
