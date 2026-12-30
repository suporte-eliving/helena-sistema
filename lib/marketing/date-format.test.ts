import { describe, expect, it } from "vitest";
import { formatMarketingDateOnly, formatMarketingDateTime } from "./date-format";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";

describe("Marketing date presentation", () => {
  it("preserves the selected time zone across a UTC day boundary", () => {
    const instant = "2026-11-13T01:30:00Z";
    expect(formatMarketingDateTime(instant, tagDeIdioma(IDIOMA_PADRAO), "America/Sao_Paulo")).toContain("12/11/2026");
    expect(formatMarketingDateTime(instant, tagDeIdioma(IDIOMA_PADRAO), "UTC")).toContain("13/11/2026");
  });
  it("uses the reader locale instead of forcing a date order", () => {
    const instant = "2026-03-04T12:00:00Z";
    expect(formatMarketingDateOnly(instant, "en-US", "UTC")).toBe("03/04/2026");
    expect(formatMarketingDateOnly(instant, tagDeIdioma("es"), "UTC")).toBe("04/03/2026");
  });
  it("keeps the product default and handles unavailable dates without throwing", () => {
    const instant = "2026-03-04T12:00:00Z";
    expect(formatMarketingDateTime(instant)).toBe(formatMarketingDateTime(instant, tagDeIdioma(IDIOMA_PADRAO)));
    expect(formatMarketingDateTime(instant, undefined, "invalid/time-zone")).toBe(formatMarketingDateTime(instant));
    expect(formatMarketingDateOnly(null)).toBe("—");
    expect(formatMarketingDateTime("invalid")).toBe("—");
  });
});
