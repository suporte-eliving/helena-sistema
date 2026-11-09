/** Offline component render check, using the same CSP/library preparation as native custom scenes. */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { chromium } from "@playwright/test";
import {
  AGENT_TEMPLATES,
  buildAgentTemplateScene,
} from "../apps/web/src/templates/agent-templates";
import { prepareSceneDocument } from "../apps/web/src/operations/custom-scenes.mjs";

async function main() {
  const output = process.env.EDITORIAL_RENDER_EVIDENCE_DIR;
  if (!output) throw new Error("Set EDITORIAL_RENDER_EVIDENCE_DIR to a test-artifact directory.");
  await fs.mkdir(output, { recursive: true });
  const [width, height] = (process.env.EDITORIAL_RENDER_FORMAT ?? "1080x1920")
    .split("x")
    .map(Number);
  if (!width || !height) throw new Error("Invalid EDITORIAL_RENDER_FORMAT; use widthxheight.");
  const longCopy = process.env.EDITORIAL_RENDER_LONG_COPY === "1";
  console.log("Launching isolated browser for editorial component frames");
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.EDITORIAL_CHROMIUM_PATH
      ? { executablePath: process.env.EDITORIAL_CHROMIUM_PATH }
      : {}),
    args: [
      "--enable-unsafe-swiftshader",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
    ],
  });
  const results: unknown[] = [];
  let failed = false;
  try {
    for (const template of AGENT_TEMPLATES) {
      if (!template.capability && Math.abs(width / height - 9 / 16) > 0.01) {
        results.push({
          templateId: template.id,
          pass: true,
          blockedAsExpected: "Legacy Caixinha supports only 9:16",
        });
        continue;
      }
      console.log(`Checking ${template.id}`);
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
      page.setDefaultTimeout(30000);
      console.log("  page ready");
      await page.route(/^https?:/, (route) => route.abort()); // No font, AI or remote service call in this test.
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const sceneId = template.capability ? "principal" : "pergunta";
      const params = template.capability
        ? {
            texto: template.sample.question,
            apoio: template.sample.highlight,
            itens: "Primeira etapa|Segunda etapa",
            correta: 2,
            valor: 24,
            valor2: 38,
            unidade: "itens",
            fonte: "Amostra técnica · dados de teste",
            altura: Math.min(65, (36 * 1920) / height),
          }
        : { texto: "O que muda quando o detalhe fica claro?" };
      if (longCopy && template.capability) {
        params.texto =
          "Uma mensagem longa deve continuar legível sem perder palavras nem esconder detalhes da gravação";
        params.apoio =
          "Este ensaio verifica se frases extensas cabem na área escolhida. Quando não couberem, a operação deve recusar a cena e explicar o ajuste necessário.";
        params.itens =
          "Uma primeira alternativa com os detalhes necessários|Uma segunda alternativa com mais contexto";
      }
      const scene = buildAgentTemplateScene({
        templateId: template.id,
        sceneId,
        params,
        durationSeconds: 5,
        canvasSize: { width, height },
      });
      try {
        console.log("  loading scene");
        await page.setContent(
          prepareSceneDocument({ html: scene.html, libraries: scene.libraries, transparent: true }),
          { waitUntil: "domcontentloaded", timeout: 30000 },
        );
        console.log("  document ready");
        await page.waitForFunction(
          () => typeof (window as any).renderAt === "function",
          {},
          { timeout: 30000, polling: 100 },
        );
        await page.evaluate((scale) => {
          document.documentElement.style.zoom = String(scale);
        }, width / 1080);
        console.log("  renderer ready");
        const files: string[] = [];
        for (const time of [0.6, 2.5, 4.6]) {
          await page.evaluate((t) => {
            (window as any).renderAt(t);
          }, time);
          console.log(`  frame ${time}`);
          const file = `${template.id}-${String(time).replace(".", "-")}.png`;
          await page.screenshot({
            path: path.join(output, file),
            omitBackground: true,
            timeout: 30000,
          });
          files.push(file);
        }
        const geometry = (await page.evaluate(`(()=>{
					const box=r=>({x:r.x,y:r.y,w:r.width,h:r.height});
					const panel=document.querySelector("#panel")?.getBoundingClientRect();
					return {panel:panel?box(panel):null,overflow:[...document.querySelectorAll("[data-fit]")].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.textContent),text:[...document.querySelectorAll("h1,.support,.source,.option span,.paper-support p")].map(e=>({text:e.textContent,box:box(e.getBoundingClientRect())})),canvas:document.querySelector("canvas")?{width:document.querySelector("canvas").width,height:document.querySelector("canvas").height}:null};
				})()`)) as {
          panel: { x: number; y: number; w: number; h: number } | null;
          overflow: string[];
          text: Array<{ text: string; box: { x: number; y: number; w: number; h: number } }>;
          canvas: unknown;
        };
        await page.evaluate(() => {
          (window as any).renderAt(1);
        });
        const hash = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");
        const first = hash(await page.screenshot({ omitBackground: true, timeout: 30000 }));
        await page.evaluate(() => {
          (window as any).renderAt(3);
        });
        await page.evaluate(() => {
          (window as any).renderAt(1);
        });
        const repeated = hash(await page.screenshot({ omitBackground: true, timeout: 30000 }));
        const outOfPanel = geometry.panel
          ? geometry.text.filter(
              (e) =>
                e.box.y < geometry.panel!.y - 2 ||
                e.box.y + e.box.h > geometry.panel!.y + geometry.panel!.h + 2,
            )
          : [];
        const pass =
          !errors.length && !geometry.overflow.length && !outOfPanel.length && first === repeated;
        if (!pass) failed = true;
        results.push({
          templateId: template.id,
          pass,
          errors,
          geometry,
          outOfPanel,
          deterministicSeek: first === repeated,
          files,
        });
      } catch (error) {
        const safeRejection = longCopy && /Texto não cabe|Conteúdo não cabe/.test(String(error));
        if (!safeRejection) failed = true;
        results.push({
          templateId: template.id,
          pass: safeRejection,
          blockedAsExpected: safeRejection
            ? "Long copy rejected before a cut/clipped export"
            : undefined,
          errors: [...errors, String(error)],
        });
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
  await fs.writeFile(
    path.join(output, "report.json"),
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        format: { width, height },
        scope: "Offline component frames; not project export or creative approval",
        results,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ output, templates: results.length, passed: !failed }));
  if (failed) process.exitCode = 1;
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
