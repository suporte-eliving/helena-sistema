import { describe, expect, it } from "vitest";

import { removerTravessaoLongo } from "./ajustes-de-estilo-da-org";

describe("removerTravessaoLongo — preserva pontuação terminal limpa", () => {
  it("não insere vírgula após ponto final, exclamação, interrogação ou reticências", () => {
    expect(removerTravessaoLongo("Tudo certo. — Vamos seguir")).toBe("Tudo certo. Vamos seguir");
    expect(removerTravessaoLongo("Perfeito! — Já agendei")).toBe("Perfeito! Já agendei");
    expect(removerTravessaoLongo("Posso ajudar? — Me conte mais")).toBe(
      "Posso ajudar? Me conte mais",
    );
    expect(removerTravessaoLongo("Calma… — já estou vendo")).toBe("Calma… já estou vendo");
    expect(removerTravessaoLongo("Calma... — já estou vendo")).toBe("Calma... já estou vendo");
  });

  it("trata travessão colado ou duplicado logo após pontuação terminal", () => {
    expect(removerTravessaoLongo("Tudo certo.—Vamos seguir")).toBe("Tudo certo. Vamos seguir");
    expect(removerTravessaoLongo("Perfeito!—Já agendei")).toBe("Perfeito! Já agendei");
    expect(removerTravessaoLongo("Posso ajudar? — — Me diga")).toBe("Posso ajudar? Me diga");
  });

  it("remove travessão após pontuação terminal no fim da linha sem deixar espaço sobrando", () => {
    expect(removerTravessaoLongo("Tudo certo. —")).toBe("Tudo certo.");
    expect(removerTravessaoLongo("Perfeito! —\r\nPróxima linha")).toBe("Perfeito!\r\nPróxima linha");
    expect(removerTravessaoLongo("Confirmado? —\nSim")).toBe("Confirmado?\nSim");
  });
});
