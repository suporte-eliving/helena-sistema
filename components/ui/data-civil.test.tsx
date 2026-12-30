import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DataCivil } from "./data-civil";

const idioma = vi.hoisted(() => vi.fn(() => "pt-BR"));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useIdioma: idioma }));

describe("Data civil nas listagens", () => {
  it.each([
    ["pt-BR", "2026-12-01", "01/12/2026"],
    ["pt-BR", "2027-01-01", "01/01/2027"],
    ["es", "2028-02-29", "29/02/2028"],
  ])("exibe %s sem alterar o dia %s", (lingua, valor, texto) => {
    idioma.mockReturnValue(lingua);
    render(<DataCivil valor={valor} />);
    const data = screen.getByText(texto);
    expect(data.tagName).toBe("TIME");
    expect(data.getAttribute("datetime")).toBe(valor);
  });

  it("não transforma data inexistente no dia seguinte nem ausência em data atual", () => {
    const { rerender } = render(<DataCivil valor="2026-02-29" />);
    expect(screen.getByText("2026-02-29")).toBeTruthy();
    rerender(<DataCivil valor={null} />);
    expect(screen.getByText("—")).toBeTruthy();
  });
});
