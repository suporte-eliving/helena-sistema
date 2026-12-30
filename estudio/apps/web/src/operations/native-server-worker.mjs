import { openBrowser } from "@remotion/renderer";
import { setTimeout as delay } from "node:timers/promises";
import { resolveCrmInternalBaseUrl } from "./crm-internal.mjs";
import { shouldStartQueuedEdit } from "./editor-liveness.mjs";
import { computeProxySignature, normalizeOrgId, proxySharedSecret, runWithEstudioContext } from "./request-context.mjs";
import { expireStaleEditsNow, releaseEdit } from "./service.mjs";
import { changeWorkspace, listKnownOrgIds, readSettings, readWorkspace } from "./store.mjs";

const runtimeKey = Symbol.for("ai-edita.native-server-worker");
const runtime = globalThis[runtimeKey] ??= { active: false, timer: null, afterOrg: "" };
const maxRuntimeMs = 30 * 60_000;
const taskIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const fontOrigins = new Set(["https://fonts.googleapis.com", "https://fonts.gstatic.com"]);
const whisperModelPath = /^\/(?:api\/resolve-cache\/models\/)?onnx-community\/whisper-(?:tiny|small|medium|large-v3-turbo)_timestamped\//;
const whisperCdnOrigins = new Set(["https://us.aws.cdn.hf.co", "https://cas-bridge.xethub.hf.co"]);
const studioApi = /^(?:\/api\/(?:workspace(?:\/assets|\/editing-guide|\/normalize-export-audio|\/branding|\/scenes)?|integrations|local-storage|remotion\/jobs(?:\/[a-z0-9_-]+(?:\/file)?)?|sounds\/(?:search|status)|element-library))$/;
const workspaceActions = new Set(["snapshot", "claim_edit", "update_edit", "release_edit"]);
const crmActions = new Set(["run_editor_agent", "cancel_editor_agent", "list_elevenlabs_voices", "synthesize_elevenlabs_voiceover"]);

export function isNativeStudioApiPath(pathname) {
	return studioApi.test(pathname);
}

export function nativeServerWorkerEnabled() {
	return process.env.ESTUDIO_NATIVE_SERVER_WORKER === "1" &&
		process.env.ESTUDIO_REQUIRE_PROXY_SIG === "1" && proxySharedSecret().length >= 16;
}

/** A fila e o painel precisam concordar sobre quais organizações podem usar o servidor. */
export function nativeServerWorkerEnabledForOrg(orgId) {
	const org = normalizeOrgId(orgId);
	if (!org || !nativeServerWorkerEnabled()) return false;
	const configured = (process.env.ESTUDIO_NATIVE_WORKER_ORG_ID || "").trim();
	// Restrições preenchidas com IDs inválidos não devem liberar todas as filas.
	return !configured || org === normalizeOrgId(configured);
}

function signature({ orgId, taskId, role }) {
	const timestamp = String(Date.now());
	return {
		"x-estudio-proxy-ts": timestamp,
		"x-estudio-proxy-sig": computeProxySignature({ secret: proxySharedSecret(), timestamp, orgId, userId: taskId, role }),
		"x-estudio-org-id": orgId,
		"x-estudio-user-id": taskId,
		"x-estudio-role": role,
	};
}

function readTask(orgId, taskId) {
	return runWithEstudioContext({ orgId }, () => readWorkspace().tasks.find((task) => task.id === taskId));
}

function taskRequestAllowed({ body, taskId }) {
	return workspaceActions.has(body.action) &&
		(body.action === "snapshot" || (body.taskId ?? body.input?.taskId) === taskId);
}

function allowsExternalRead(url) {
	if (fontOrigins.has(url.origin)) return true;
	// Whisper downloads weights and the ONNX runtime. Audio stays in the editor.
	if (url.origin === "https://huggingface.co") return whisperModelPath.test(url.pathname);
	if (whisperCdnOrigins.has(url.origin)) return /^\/xet-bridge(?:-us)?\//.test(url.pathname);
	return url.origin === "https://cdn.jsdelivr.net" &&
		/^\/npm\/@huggingface\/transformers@[^/]+\/dist\/ort-wasm[^/]+\.(?:wasm|mjs)$/.test(url.pathname);
}

async function bridgeCrm({ body, orgId, taskId }) {
	const task = readTask(orgId, taskId);
	if (!crmActions.has(body.action) || !task?.nativeServerExecution || task.status !== "editing") return null;
	if (body.action === "run_editor_agent" && (
		body.taskId !== taskId || body.projectId !== task.projectId || task.exportOnlyRequested
	)) return null;
	if (body.action === "cancel_editor_agent" && body.taskId !== taskId) return null;
	if (body.action === "synthesize_elevenlabs_voiceover" && !task.elevenLabs?.enabled) return null;
	const response = await fetch(resolveCrmInternalBaseUrl() + "/api/v1/estudio/ai", {
		method: "POST",
		headers: {
			"content-type": "application/json",
			...signature({ orgId, taskId, role: "native-editor-worker" }),
		},
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(120_000),
		redirect: "error",
	});
	return { status: response.status, body: await response.text() };
}

// Authenticate only loopback editor requests. The Chromium page never receives a
// token or the CRM shared secret. External media requests carry no tenant headers.
async function wirePage({ page, origin, basePath, orgId, taskId }) {
	const client = page._client();
	await client.send("Fetch.enable", { patterns: [{ urlPattern: "http*://*" }] });
	client.on("Fetch.requestPaused", ({ request, requestId }) => {
		const respond = (status, body) => client.send("Fetch.fulfillRequest", {
			requestId, responseCode: status,
			responseHeaders: [{ name: "content-type", value: "application/json" }],
			body: Buffer.from(body).toString("base64"),
		});
		void (async () => {
			const url = new URL(request.url);
			const deny = () => respond(403, '{"error":"Operação fora do pedido de edição."}');
			if (url.origin !== origin) {
				if (request.method === "GET" && allowsExternalRead(url)) {
					return client.send("Fetch.continueRequest", { requestId });
				}
				return deny();
			}
			if (url.pathname === "/api/v1/estudio/ai" && request.method === "POST") {
				const reply = await bridgeCrm({ body: JSON.parse(request.postData || "{}"), orgId, taskId });
				return reply ? respond(reply.status, reply.body) : deny();
			}
			const pathname = url.pathname.slice(basePath.length);
			if (!url.pathname.startsWith(basePath + "/")) return deny();
			if (!pathname.startsWith("/api/")) {
				return request.method === "GET" ? client.send("Fetch.continueRequest", { requestId }) : deny();
			}
			if (!isNativeStudioApiPath(pathname)) return deny();
			if (pathname === "/api/workspace" && !taskRequestAllowed({ body: JSON.parse(request.postData || "{}"), taskId })) return deny();
			const headers = Object.entries(request.headers)
				.filter(([name]) => !/^(?:authorization|cookie|x-estudio-.*)$/i.test(name))
				.map(([name, value]) => ({ name, value: String(value) }));
			headers.push(...Object.entries(signature({ orgId, taskId, role: "native-editor-worker" })).map(([name, value]) => ({ name, value })));
			await client.send("Fetch.continueRequest", { requestId, headers });
		})().catch(() => void respond(502, '{"error":"Executor do Estúdio indisponível."}').catch(() => {}));
	});
}

function nextTask() {
	const orgs = listKnownOrgIds().filter(nativeServerWorkerEnabledForOrg).sort();
	const start = orgs.findIndex((org) => org > runtime.afterOrg);
	const rotated = start < 0 ? orgs : [...orgs.slice(start), ...orgs.slice(0, start)];
	for (const orgId of rotated) {
		const task = runWithEstudioContext({ orgId }, () => {
			expireStaleEditsNow();
			const { tasks } = readWorkspace();
			const settings = readSettings();
			if (tasks.some((item) => item.engine !== "hermes_picsart" && item.status === "editing")) return null;
			return tasks.find((item) => taskIdPattern.test(item.id) && shouldStartQueuedEdit(item, settings) &&
				(!item.openInEditor || item.manualStartRequested || Date.now() - Date.parse(item.createdAt) >= 120_000));
		});
		if (task) return { orgId, taskId: task.id };
	}
	return null;
}

export async function runNativeServerTick() {
	if (!nativeServerWorkerEnabled() || runtime.active) return;
	runtime.active = true;
	const launchedAt = Date.now();
	const stageTimes = {};
	let selected;
	let browser;
	let status = "interrupted";
	try {
		selected = nextTask();
		if (!selected) return;
		runtime.afterOrg = selected.orgId;
		const origin = "http://127.0.0.1:" + Number(process.env.PORT || 3030);
		const basePath = (process.env.NEXT_PUBLIC_ESTUDIO_BASE_PATH || "/api/v1/estudio/ui").replace(/\/+$/, "");
		browser = await openBrowser("chrome", { logLevel: "error" });
		const page = await browser.newPage({ context: () => null, logLevel: "error", indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {} });
		await wirePage({ page, origin, basePath, ...selected });
		await page.goto({ url: `${origin}${basePath}/fila/work?task=${selected.taskId}`, timeout: 60_000 });
		const started = Date.now();
		while (Date.now() - started < maxRuntimeMs) {
			const task = readTask(selected.orgId, selected.taskId);
			if (!task || !["queued", "editing"].includes(task.status)) {
				status = task?.status || "removed";
				return;
			}
			if (task.stage && !Object.hasOwn(stageTimes, task.stage)) {
				stageTimes[task.stage] = Date.now() - launchedAt;
			}
			if (task.status === "queued" && Date.now() - started > 60_000) break;
			await delay(2000);
		}
		throw new Error("native_worker_timeout");
	} catch (error) {
		if (selected) runWithEstudioContext({ orgId: selected.orgId }, () => {
			const task = readTask(selected.orgId, selected.taskId);
			if (task?.status === "editing" && task.nativeServerExecution) {
				releaseEdit({ taskId: task.id, lease: task.lease });
				return;
			}
			const settings = readSettings();
			changeWorkspace((state) => {
				const task = state.tasks.find((item) => item.id === selected.taskId);
				if (!task || !shouldStartQueuedEdit(task, settings)) return;
				task.status = "failed";
				task.updatedAt = new Date().toISOString();
				task.message = "O executor do servidor não conseguiu abrir a edição.";
			});
		});
		console.warn("Executor nativo do Estúdio interrompido.", error?.name);
	} finally {
		try { await browser?.close({ silent: true }); } catch { /* Chromium is already gone. */ }
		if (selected) console.info(JSON.stringify({
			event: "estudio.native_worker_finished",
			taskId: selected.taskId,
			status,
			elapsedMs: Date.now() - launchedAt,
			stageStartsMs: stageTimes,
		}));
		runtime.active = false;
	}
}

export function startNativeServerWorker() {
	if (!nativeServerWorkerEnabled() || runtime.timer) return;
	runtime.timer = setInterval(() => void runNativeServerTick().catch(() => {}), 4000);
	runtime.timer.unref?.();
}
