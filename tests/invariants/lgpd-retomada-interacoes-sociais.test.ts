import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lastLine, sql } from "./gov-helpers";

function fixture(nome: string) {
  return readFileSync(join(process.cwd(), "tests", "invariants", "fixtures-lgpd-9244", nome), "utf8");
}

function conferir(caso: "retomada" | "recusas") {
  const saida = sql([
    "begin;",
    fixture("arranjo.sql"),
    fixture(caso + ".sql"),
    "rollback;",
    fixture("limpeza.sql"),
  ].join("\n"));
  expect(saida.split(/\r?\n/)).toContain("9244_" + caso + "_ok");
  expect(lastLine(saida)).toBe("9244_limpo");
}

describe("Retomada da anonimização pelo administrador da organização", () => {
  it("limpa vínculos tardios sem reescrever contato, vizinhos, data ou auditoria", () => {
    conferir("retomada");
  });

  it("recusa ausência de identidade, papel, segundo fator ou vínculo com a empresa", () => {
    conferir("recusas");
  });
});
