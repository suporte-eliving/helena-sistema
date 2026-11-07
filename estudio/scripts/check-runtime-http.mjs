import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { computeProxySignature } from "../apps/web/src/operations/request-context.mjs";

// Runs against the final image's compiled Next routes, with an isolated data
// directory and synthetic credentials. Never submits a render or an AI job.
const root = path.resolve(process.argv[2] || ".");
const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "estudio-http-check-"));
const probe = net.createServer();
await new Promise((resolve, reject) => { probe.once("error", reject); probe.listen(0, "127.0.0.1", resolve); });
const port = probe.address().port;
await new Promise((resolve) => probe.close(resolve));
const secret = randomBytes(32).toString("hex");
const child = spawn(process.execPath, ["apps/web/server.js"], {
	cwd: root,
	env: { ...process.env, HOSTNAME: "127.0.0.1", PORT: String(port), AI_EDITA_DATA_DIR: dataDir,
		ESTUDIO_REQUIRE_PROXY_SIG: "1", ESTUDIO_PROXY_SECRET: secret, AI_EDITA_LOCAL_MODE: "1" },
	stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
child.stdout.on("data", (chunk) => { logs = (logs + chunk).slice(-12000); });
child.stderr.on("data", (chunk) => { logs = (logs + chunk).slice(-12000); });
const base = `http://127.0.0.1:${port}${process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || ""}`;
try {
	let ready = false;
	for (let attempt = 0; attempt < 120; attempt++) {
		if (child.exitCode !== null) throw new Error(`Next terminou: ${child.exitCode}`);
		try { const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) }); if (response.ok) { ready = true; break; } } catch { /* Server is starting. */ }
		await delay(250);
	}
	assert(ready, "Next não iniciou dentro do prazo.");
	for (const route of ["/api/remotion/jobs", "/api/remotion/jobs/does-not-exist"]) {
		const response = await fetch(base + route, { signal: AbortSignal.timeout(10000) });
		assert.equal(response.status, 403, `${route}: o handler protegido deve carregar e negar acesso.`);
		assert.match(response.headers.get("content-type") || "", /application\/json/);
		await response.json();
	}
	const timestamp = String(Date.now());
	const orgId = "00000000-0000-4000-8000-000000009998";
	const userId = "00000000-0000-4000-8000-000000009997";
	const role = "admin";
	const headers = { "x-opencut-client": "integrations", "x-estudio-org-id": orgId,
		"x-estudio-user-id": userId, "x-estudio-role": role, "x-estudio-proxy-ts": timestamp,
		"x-estudio-proxy-sig": computeProxySignature({ secret, timestamp, orgId, userId, role }) };
	const response = await fetch(`${base}/api/remotion/jobs`, { headers, signal: AbortSignal.timeout(10000) });
	assert.equal(response.status, 200, "A rota Remotion autenticada deve listar a fila vazia.");
	assert.deepEqual(await response.json(), []);
	console.log("Estúdio: rotas Remotion compiladas verificadas por HTTP (403/403/200), sem renderizar.");
} catch (error) {
	console.error(logs);
	throw error;
} finally {
	if (child.exitCode === null) {
		const stopped = new Promise((resolve) => child.once("exit", resolve));
		child.kill("SIGTERM");
		const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
		await stopped;
		clearTimeout(timer);
	}
	await fs.rm(dataDir, { recursive: true, force: true });
}
