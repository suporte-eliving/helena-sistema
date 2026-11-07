import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// These public values are embedded in client chunks by Next. They must match
// lib/estudio/supervisor.ts at runtime; setting basePath only at startup produces
// HTML 200 with every JS/CSS request returning 404. See docs/hermes-estudio.md.
const webDir = fileURLToPath(new URL("../apps/web/", import.meta.url));
const child = spawn(process.execPath, [path.join(webDir, "node_modules/next/dist/bin/next"), "build"], {
  cwd: webDir,
  stdio: "inherit",
  windowsHide: true,
  env: {
    ...process.env,
    NEXT_PUBLIC_ESTUDIO_BASE_PATH: "/api/v1/estudio/ui",
    NEXT_PUBLIC_AI_EDITA_LOCAL_MODE: "1",
    AI_EDITA_LOCAL_MODE: "1",
  },
});
child.on("error", (error) => { console.error(error.message); process.exitCode = 1; });
child.on("exit", (code) => { process.exitCode = code ?? 1; });
