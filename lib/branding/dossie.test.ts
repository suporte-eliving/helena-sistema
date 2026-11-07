import { describe, expect, it, vi } from "vitest";

import {
  calcularProntidaoDossie,
  DOSSIE_ELIVING_PADRAO,
  dossieMarcaInputSchema,
  loadBrandAndCharacter,
  PERSONAGENS_DEC023_PADRAO,
  personagemMarcaInputSchema,
  renderBrandAndCharacterBlock,
} from "./dossie";

describe("Dossiê Estratégico de Marca (16 itens) e Personagens DEC-023", () => {
  it("conta 0/16 quando o dossiê está vazio e lista os 16 itens pendentes", () => {
    const r = calcularProntidaoDossie(null);
    expect(r.preenchidos).toBe(0);
    expect(r.total).toBe(16);
    expect(r.aprovado).toBe(false);
    expect(r.faltantes).toHaveLength(16);
  });

  it("preset oficial eLiving preenche 15/16 itens e chega a 16/16 quando aprovado", () => {
    const semAprovar = calcularProntidaoDossie({
      ...DOSSIE_ELIVING_PADRAO,
      approved_at: null,
    });
    expect(semAprovar.preenchidos).toBe(15);
    expect(semAprovar.faltantes).toEqual(["approved_at"]);

    const aprovado = calcularProntidaoDossie({
      ...DOSSIE_ELIVING_PADRAO,
      approved_at: "2026-11-06T12:00:00Z",
    });
    expect(aprovado.preenchidos).toBe(16);
    expect(aprovado.faltantes).toEqual([]);
    expect(aprovado.aprovado).toBe(true);
  });

  it("valida schemas de dossiê e dos 4 personagens oficiais DEC-023 da eLiving (Nutrição, Saúde, Movimento, Hábitos)", () => {
    const parsedDossie = dossieMarcaInputSchema.safeParse(DOSSIE_ELIVING_PADRAO);
    expect(parsedDossie.success).toBe(true);

    expect(DOSSIE_ELIVING_PADRAO.palette_json).toMatchObject({
      primary: "#0B192C",
      secondary: "#0EA5E9",
      accent: "#F59E0B",
      surface: "#FFFFFF",
    });
    expect(DOSSIE_ELIVING_PADRAO.typography_json).toEqual({
      heading_font: "Sora (SemiBold 600 / Bold 700)",
      body_font: "Inter (Regular 400 / Medium 500)",
    });

    expect(PERSONAGENS_DEC023_PADRAO.map((p) => ({ name: p.name, pillar: p.pillar }))).toEqual([
      { name: "Sirlene", pillar: "Nutrição" },
      { name: "Doutor Vital", pillar: "Saúde" },
      { name: "Alex", pillar: "Movimento" },
      { name: "Rafael", pillar: "Hábitos" },
    ]);
    for (const p of PERSONAGENS_DEC023_PADRAO) {
      expect(personagemMarcaInputSchema.safeParse(p).success).toBe(true);
    }

    const serializado = JSON.stringify({
      dossie: DOSSIE_ELIVING_PADRAO,
      personagens: PERSONAGENS_DEC023_PADRAO,
    });
    expect(serializado).toContain("Onde sua evolução ganha direção.");
    expect(serializado).not.toMatch(/igreen|energia solar|energia limpa|humano digital|b2b/i);
  });

  it("renderBrandAndCharacterBlock é determinístico byte-a-byte e ignora dossiê não aprovado", () => {
    // Sem aprovação e sem personagem → string vazia (zero impacto em prefixos existentes)
    expect(
      renderBrandAndCharacterBlock({
        dossie: { ...DOSSIE_ELIVING_PADRAO, approved_at: null },
        personagem: null,
      }),
    ).toBe("");

    const b1 = renderBrandAndCharacterBlock({
      dossie: { ...DOSSIE_ELIVING_PADRAO, approved_at: "2026-11-06T10:00:00Z" },
      personagem: { ...PERSONAGENS_DEC023_PADRAO[0]!, id: "c1", is_active: true },
    });
    const b2 = renderBrandAndCharacterBlock({
      dossie: { ...DOSSIE_ELIVING_PADRAO, approved_at: "2026-11-07T23:59:59Z" },
      personagem: { ...PERSONAGENS_DEC023_PADRAO[0]!, id: "c1", is_active: true },
    });
    // Mesmo mudando o timestamp de aprovação, o prefixo textual é idêntico para preservar o prompt cache!
    expect(b1).toBe(b2);
    expect(b1).toContain("=== dossiê estratégico da marca");
    expect(b1).toContain("=== personagem em cena");
    expect(b1).toContain("Sirlene");
  });

  it("loadBrandAndCharacter degrada em fail-open silencioso quando o banco é mock vazio ou lança erro", async () => {
    const semQuery = await loadBrandAndCharacter({} as never, "org-1", "agent-1");
    expect(semQuery).toEqual({ dossie: null, personagem: null });

    const comErro = await loadBrandAndCharacter(
      { query: vi.fn().mockRejectedValue(new Error("tabela ausente")) },
      "org-1",
      "agent-1",
    );
    expect(comErro).toEqual({ dossie: null, personagem: null });
  });
});

