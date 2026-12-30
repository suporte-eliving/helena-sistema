import { describe, expect, it } from "vitest";
import { marketingPostPayloadSchema } from "./contracts";
import { draftSchema } from "./workflow-model";

const rascunho = { entry_kind: "idea", title: "Calendário editorial", content: "Pauta da semana", media_items: [], targets: [] };

describe("Prazo da postagem entre o banco, o editor e a adaptação da legenda", () => {
  it.each([
    undefined, null, "2027-01-15T18:45:00Z", "2027-01-15T18:45:00+00:00",
    "2027-01-15T15:45:00-03:00", "2027-01-16T00:15:00.123456+05:30",
  ])("preserva o prazo %s sem converter o dia da pessoa", (due_at) => {
    const recebido = { ...rascunho, due_at };
    const validado = marketingPostPayloadSchema.parse(recebido);
    expect(validado.due_at).toBe(due_at);
    expect(draftSchema.parse(validado).due_at).toBe(due_at);
  });

  it.each(["", "ontem", "2027-02-30T10:15:00Z", "2027-01-15T15:45:00", "2027-01-15T15:45:00+37:13"])(
    "recusa prazo incompleto ou inválido %s",
    (due_at) => {
      expect(marketingPostPayloadSchema.safeParse({ ...rascunho, due_at }).success).toBe(false);
      expect(draftSchema.safeParse({ ...rascunho, due_at }).success).toBe(false);
    },
  );
});
