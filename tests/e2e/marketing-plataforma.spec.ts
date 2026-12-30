/**
 * Plataforma de Marketing Multiempresa — prova de tela e portas públicas.
 *
 * Verifica na interface autenticada:
 * 1. Acesso à área própria "Marketing" na navegação lateral e abertura das 10
 *    subáreas operacionais sem erro 500 e sem transbordo horizontal em desktop
 *    (1280x800) e celular (390x844).
 * 2. Exportação de calendário .ics autenticada.
 * 3. Portas públicas sem sessão para aprovação externa e relatório compartilhado
 *    (rejeitando graciosamente tokens inexistentes sem exigir login).
 */
import type { Page } from "@playwright/test";

import { lerCreds, loginComoAdmin } from "./helpers/login-admin";
import { test, expect } from "./helpers/test";

let creds = lerCreds();

const SUBAREAS_MARKETING = [
  "/app/marketing/operacao",
  "/app/marketing/calendario",
  "/app/marketing/postagens",
  "/app/marketing/campanhas",
  "/app/marketing/aprovacoes",
  "/app/marketing/midias",
  "/app/marketing/desempenho",
  "/app/marketing/interacoes",
  "/app/marketing/contas",
  "/app/marketing/marca",
] as const;

async function expectSemTransbordoHorizontal(page: Page, contexto: string): Promise<void> {
  const m = await page.evaluate(() => {
    const main = document.querySelector("main");
    return {
      bodyScrollWidth: document.body.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
      mainOverflow: main ? main.scrollWidth - main.clientWidth : 0,
    };
  });

  expect(
    m.bodyScrollWidth,
    `${contexto}: body.scrollWidth (${m.bodyScrollWidth}) excede clientWidth (${m.docClientWidth})`,
  ).toBeLessThanOrEqual(m.docClientWidth + 1);

  expect(
    m.mainOverflow,
    `${contexto}: <main> transborda horizontalmente em ${m.mainOverflow}px`,
  ).toBeLessThanOrEqual(1);
}

test.describe.configure({ timeout: 180_000 });

test.describe("Marketing — plataforma multiempresa", () => {
  test("10 subáreas abrem sem transbordo em desktop (1280x800) e celular (390x844), exportam .ics e servem portas públicas", async ({
    page,
    browser,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    creds = await loginComoAdmin(page, creds);

    for (const rota of SUBAREAS_MARKETING) {
      const resposta = await page.goto(rota);
      expect(resposta?.status(), `status HTTP em ${rota}`).toBeLessThan(400);
      await expect(page.locator("main").first()).toBeVisible();
      await expectSemTransbordoHorizontal(page, `desktop 1280x800 ${rota}`);
    }

    const icsResp = await page.request.get("/api/v1/marketing/calendar/ics");
    expect(icsResp.status()).toBe(200);
    const icsBody = await icsResp.text();
    expect(icsBody).toContain("BEGIN:VCALENDAR");

    await page.setViewportSize({ width: 390, height: 844 });
    for (const rota of SUBAREAS_MARKETING) {
      const resposta = await page.goto(rota);
      expect(resposta?.status(), `status HTTP mobile em ${rota}`).toBeLessThan(400);
      await expect(page.locator("main").first()).toBeVisible();
      await expectSemTransbordoHorizontal(page, `mobile 390x844 ${rota}`);
    }

    const anonContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const anonPage = await anonContext.newPage();
    try {
      const tokenInvalido = "token-inexistente-validacao-publica-1234567890";
      const respAprovacao = await anonPage.goto(`/aprovacao/marketing/${tokenInvalido}`);
      expect(respAprovacao?.status()).toBeLessThan(500);
      expect(anonPage.url()).not.toContain("/login");

      const respRelatorio = await anonPage.goto(`/relatorio/marketing/${tokenInvalido}`);
      expect(respRelatorio?.status()).toBeLessThan(500);
      expect(anonPage.url()).not.toContain("/login");
    } finally {
      await anonContext.close();
    }
  });
});
