import { describe, expect, it } from "vitest";

import { CHART_COLORS, CHART_SERIES_PALETTE, corDaSerie } from "./theme";

describe("sistema de tokens de gráficos", () => {
  it("usa apenas tokens CSS diretos (nunca hsl(var(--...)) sem fallback)", () => {
    const todos = [...Object.values(CHART_COLORS), ...CHART_SERIES_PALETTE];
    for (const cor of todos) {
      expect(cor).toMatch(/^var\(--[a-z0-9-]+\)$/);
      expect(cor).not.toContain("hsl(");
    }
  });

  it("fornece 8 cores categóricas cíclicas sem índice fora da faixa", () => {
    expect(CHART_SERIES_PALETTE).toHaveLength(8);
    expect(corDaSerie(0)).toBe(CHART_SERIES_PALETTE[0]);
    expect(corDaSerie(8)).toBe(CHART_SERIES_PALETTE[0]);
    expect(corDaSerie(-3)).toBe(CHART_SERIES_PALETTE[3]);
  });
});
