import { describe, expect, it } from "vitest";
import { lerFiltros } from "./_filtros";

const empresa = "349d6dc2-aaaa-4444-9999-f1d88d60d65e";
const foto = "8ab07dc1-bFbF-4807-9af2-dff2d0baf4fa";
const parametros = new URLSearchParams({
  empresa_fila: empresa, marca_fila: "none", foto_fila: foto, midia: "imagens", fila: "canceladas",
});

describe("a volta à fila nunca escolhe a empresa", () => {
  it("só retoma a foto e a marca na mesma organização", () => {
    expect(lerFiltros(parametros, true, empresa)).toEqual({
      tipo: "images", aba: "cancelled", marca: "none", foto,
    });
    expect(lerFiltros(parametros, true, "outra")).toEqual({
      tipo: "all", aba: "pending_approval", marca: "all", foto: null,
    });
  });

  it.each([
    ["aguardando", "pending_approval"], ["agendados", "scheduled_approved"],
    ["rascunhos", "draft"], ["canceladas", "cancelled"], ["outros", "other"],
    ["publicados", "published"], ["ajustes", "rejected"], ["erros", "failed"], ["todos", "all"],
  ])("preserva a foto e a marca ao voltar para Imagens em %s", (fila, aba) => {
    const params = new URLSearchParams(parametros);
    params.set("fila", fila);
    expect(lerFiltros(params, true, empresa)).toEqual({ tipo: "images", aba, marca: "none", foto });
    expect(lerFiltros(params, true, "outra")).toEqual({
      tipo: "all", aba: "pending_approval", marca: "all", foto: null,
    });
  });

  it("a perda de permissão desativa as imagens e suas abas exclusivas", () => {
    expect(lerFiltros(parametros, false, empresa)).toEqual({
      tipo: "videos", aba: "pending_approval", marca: "all", foto: null,
    });
  });

  it("não interpreta texto livre como identificador nem filtro desconhecido como situação válida", () => {
    const copia = new URLSearchParams(parametros);
    copia.set("foto_fila", "texto");
    copia.set("marca_fila", "outra marca");
    copia.set("fila", "constructor");
    expect(lerFiltros(copia, true, empresa)).toEqual({
      tipo: "images", aba: "pending_approval", marca: "all", foto: null,
    });
  });
});
