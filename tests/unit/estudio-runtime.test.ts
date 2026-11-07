import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isPublicPath } from "@/lib/auth/public-paths";

const operations = path.resolve("estudio/apps/web/src/operations");
const tempRoots: string[] = [];

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-runtime-test-"));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("Runtime do Estúdio", () => {
  it.each(["/api/v1/estudio/", "/api/v1/estudio/public-media/"])(
    "publica mídia temporária na rota do CRM a partir de %s",
    async (prefix) => {
      vi.stubEnv("ESTUDIO_PUBLIC_MEDIA_BASE_URL", `https://crm.example${prefix}`);
      const { startMediaHost, resolvePublicHostedFile } = await import(
        pathToFileURL(path.join(operations, "media-host.mjs")).href
      );
      const file = path.join(tempRoot(), "amostra.mp4");
      fs.writeFileSync(file, "midia de teste");
      const host = await startMediaHost(file);
      const { pathname } = new URL(host.videoUrl);
      const token = path.basename(pathname, ".mp4");

      try {
        expect(pathname).toBe(`/api/v1/estudio/public-media/${token}.mp4`);
        expect(isPublicPath(pathname)).toBe(true);
        expect(resolvePublicHostedFile(token)?.file).toBe(file);
      } finally {
        await host.stop();
      }
      expect(resolvePublicHostedFile(token)).toBeNull();
    },
  );

  it("recupera trabalho interrompido e atende outra empresa sem esperar uma consulta", async () => {
    const root = tempRoot();
    vi.stubEnv("AI_EDITA_DATA_DIR", root);
    const { runWithEstudioContext } = await import(
      pathToFileURL(path.join(operations, "request-context.mjs")).href
    );
    const { kickRemotionQueue } = await import(
      pathToFileURL(path.join(operations, "remotion-jobs.mjs")).href
    );
    const orgA = "11111111-2222-4333-8444-555555555555";
    const orgB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

    function seedJob(orgId: string, status: "running" | "queued") {
      const jobDir = path.join(root, "orgs", orgId, "remotion", "jobs", "teste");
      fs.mkdirSync(jobDir, { recursive: true });
      const stateFile = path.join(jobDir, "..", "..", "jobs.json");
      // A missing snapshot fails before loading Chromium and exposes whether the job ran.
      fs.writeFileSync(stateFile, JSON.stringify({
        version: 1,
        jobs: [{
          id: "teste",
          status,
          ownerPid: process.pid,
          jobDir,
          snapshotPath: path.join(jobDir, "snapshot-ausente.json"),
        }],
      }));
      return stateFile;
    }

    const stateA = seedJob(orgA, "running");
    runWithEstudioContext({ orgId: orgA }, kickRemotionQueue);
    const stateB = seedJob(orgB, "queued");
    runWithEstudioContext({ orgId: orgB }, kickRemotionQueue);

    await vi.waitFor(() => {
      for (const file of [stateA, stateB]) {
        const [job] = JSON.parse(fs.readFileSync(file, "utf8")).jobs;
        expect(job.status).toBe("failed");
        expect(job.startedAt).toEqual(expect.any(String));
        expect(job.error).toContain("snapshot-ausente.json");
      }
    });
  });
});
