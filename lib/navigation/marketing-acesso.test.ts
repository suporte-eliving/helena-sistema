import { describe, expect, it } from "vitest";

import { destinosDaInterface } from "./interface";

describe("Cartões de Marketing respeitam os papéis das respectivas APIs", () => {
  it.each(["viewer", "agent", "manager", "admin"] as const)("verifica os destinos para %s", (role) => {
    const hrefs = destinosDaInterface(undefined, false, role).map((item) => item.href);
    const gestor = role === "manager" || role === "admin";
    expect(hrefs.includes("/app/campaigns")).toBe(gestor);
    expect(hrefs.includes("/app/marketing/campanhas")).toBe(gestor);
    expect(hrefs.includes("/app/aprovacao-videos")).toBe(role !== "viewer");
  });
});
