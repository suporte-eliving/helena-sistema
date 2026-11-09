import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID, createHmac, createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const secret = randomBytes(32).toString("hex");
const org = randomUUID();
const other = randomUUID();
const projectId = randomUUID();
const mediaId = randomUUID();
const root = await fs.mkdtemp("/tmp/studio-native-smoke-");
const prefix = "/api/v1/estudio/ui";
const base = "http://127.0.0.1:3031" + prefix;
function bridgeHeaders() {
	const ts = String(Date.now());
	return { "x-estudio-org-id": org, "x-estudio-mcp-ts": ts,
		"x-estudio-mcp-sig": createHmac("sha256", secret).update("mcp-bridge:v1:" + ts).digest("hex") };
}
const templateScenario = {
	templateId: "manchete-viva", sceneId: "principal", width: 360, height: 640,
	startSeconds: 0.25, durationSeconds: 2.5,
	params: { texto: "Receita nativa pronta", apoio: "Fontes locais · edição verificada", fonteTexto: "Montserrat", fonteTitulo: "Playfair Display", topo: 9, altura: 40 },
};
const masterBrief = "COMANDO MESTRE INTEGRAL\r\nTeste determinístico autorizado: aplicar Manchete Viva sobre a fonte inteira, canvas 360×640 na mesma proporção, sem modelo de IA, transcrição ou música gerada.\r\n" + "Preserve todos os quadros, a duração, a ação e a voz original.\n".repeat(600) + "FIM: MARCADOR FINAL SEM TRUNCAMENTO";
const toolCalls = [];
let templateEvidence;
let agentError = "";
let nextTask = "";
let syntheticAgent;
const fakeCrm = createServer(async (req, res) => {
	try {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		if (req.method !== "POST" || req.url.split("?")[0] !== "/api/v1/estudio/ai") { res.statusCode = 404; return res.end(); } const raw = Buffer.concat(chunks).toString(); if (!raw) throw new Error("Simulated CRM: empty POST body"); const data = JSON.parse(raw);
		res.setHeader("content-type", "application/json");
		if (data.action === "cancel_editor_agent") return res.end('{"data":{"ok":true}}');
		assert.equal(data.action, "run_editor_agent");
		assert.equal(req.headers["x-estudio-org-id"], org);
		assert.equal(req.headers["x-estudio-user-id"], nextTask);
		assert.equal(req.headers["x-estudio-role"], "native-editor-worker");
		assert.equal(req.headers["x-estudio-proxy-sig"], createHmac("sha256", secret).update(
			["v1", req.headers["x-estudio-proxy-ts"], org, nextTask, "native-editor-worker"].join(":")
		).digest("hex"));
		assert.equal(data.taskId, nextTask);
		res.end('{"data":{"ok":true}}');
		syntheticAgent = (async () => {
			const call = async (name, args) => {
				const response = await fetch(base + "/api/integrations/mcp", {
					method: "POST",
					headers: { ...bridgeHeaders(), "content-type": "application/json", "connection": "close",
						"x-ai-project": data.projectId, authorization: "Bearer " + data.mcpToken },
					body: JSON.stringify({ action: "call", name, arguments: args, requestId: randomUUID() }),
					signal: AbortSignal.timeout(40_000),
				});
				const raw = await response.text(); let result; try { result = JSON.parse(raw); } catch { throw new Error(JSON.stringify({ name, status: response.status, contentType: response.headers.get("content-type"), length: raw.length })); }
				assert.equal(result.ok, true, JSON.stringify({ name, status: response.status, error: result.error }));
				toolCalls.push(name);
				return result.data;
			};
			const received = await call("get_edit_request", {});
			assert.equal(received.request.slice(0, masterBrief.length), masterBrief);
			const waitOperation = async (operation, label) => {
				assert.ok(operation.operationId, `${label}: operação não retornada`);
				const deadline = Date.now() + 300_000;
				let checked;
				do {
					checked = await call("get_operation", { operationId: operation.operationId, waitSeconds: 10 });
					if (checked.status !== "running") break;
				} while (Date.now() < deadline);
				assert.equal(checked.status, "complete", `${label}: ${checked.error || checked.status}`);
				return checked;
			};
			// Read the installed contract through MCP; do not bypass the editor by
			// importing a builder or injecting a ready-made scene into storage.
			const { templates: recipes } = await call("list_scene_templates", { templateId: templateScenario.templateId });
			assert.ok(Array.isArray(recipes), "Contrato list_scene_templates inválido.");
			assert.equal(recipes.length, 1);
			const sceneContract = recipes[0].scenes.find(scene => scene.sceneId === templateScenario.sceneId);
			assert.ok(sceneContract, "A nova receita não está registrada no build publicado.");
			assert.ok(sceneContract.params.some(param => param.key === "fonteTexto"));
			assert.ok(sceneContract.params.some(param => param.key === "fonteTitulo"));
			await call("set_canvas", { width: templateScenario.width, height: templateScenario.height });
			const nativeScene = await waitOperation(await call("add_template_scene", {
				templateId: templateScenario.templateId, sceneId: templateScenario.sceneId,
				params: templateScenario.params, startSeconds: templateScenario.startSeconds,
				durationSeconds: templateScenario.durationSeconds,
			}), "Render da receita nativa");
			assert.ok(nativeScene.result?.mediaId, "A receita não produziu um asset real.");
			assert.ok(nativeScene.result?.elementId, "A receita não entrou na timeline.");
			assert.ok(nativeScene.result.frames >= 60, "A receita não produziu os quadros esperados.");
			assert.equal(nativeScene.result.transparent, true);
			const editedState = await call("get_editor_state", { limit: 100 });
			assert.deepEqual(editedState.project.canvas, { width: templateScenario.width, height: templateScenario.height });
			assert.ok(Math.abs(editedState.durationSeconds - 4) <= 1 / 30, "A receita alterou a duração da fonte.");
			const renderedElement = editedState.tracks.flatMap(track => track.elements)
				.find(element => element.id === nativeScene.result.elementId);
			assert.equal(renderedElement?.mediaId, nativeScene.result.mediaId);
			assert.ok(Math.abs(renderedElement.durationSeconds - templateScenario.durationSeconds) <= 1 / 30);
			templateEvidence = { ...templateScenario, operationId: nativeScene.operationId,
				mediaId: nativeScene.result.mediaId, elementId: renderedElement.id,
				frames: nativeScene.result.frames, transparent: nativeScene.result.transparent,
				canvas: editedState.project.canvas, sourceDurationPreserved: true,
				requestedBundledFonts: [templateScenario.params.fonteTexto, templateScenario.params.fonteTitulo] };
			const verification = await call("verify_timeline", {});
			if (verification.operationId) {
				await waitOperation(verification, "Conferência da timeline");
			}
			await call("finish_edit_request", { result: "done", summary: "Receita Manchete Viva renderizada com fontes locais e inserida pelo MCP; duração e timeline conferidas. Revisão visual do MP4 permanece pendente." });
		})().catch(error => { agentError = error.message; console.error("Mock:", error.message); });
	} catch (error) {
		agentError = error.message; console.error("Mock:", error.message);
		res.statusCode = 500;
		res.end('{"error":"Falha no simulador"}');
	}
});
await new Promise((resolve) => fakeCrm.listen(3032, "127.0.0.1", resolve));
const child = spawn(process.execPath, ["apps/web/server.js"], {
	env: { ...process.env, HOSTNAME: "127.0.0.1", PORT: "3031", AI_EDITA_DATA_DIR: root,
		ESTUDIO_REQUIRE_PROXY_SIG: "1", ESTUDIO_PROXY_SECRET: secret, AI_EDITA_LOCAL_MODE: "1", CRM_INTERNAL_URL: "http://127.0.0.1:3032" },
	stdio: ["ignore", "ignore", "inherit"],
});
function signed(orgId, role = "admin") {
	const ts = String(Date.now());
	return {
		"x-opencut-client": "integrations", "x-estudio-proxy-ts": ts, "x-estudio-org-id": orgId,
		"x-estudio-role": role, "x-estudio-proxy-sig": createHmac("sha256", secret).update(`v1:${ts}:${orgId}::${role}`).digest("hex"),
	};
}
async function json(route, value, orgId = org, role = "admin") {
	const response = await fetch(base + route, {
		method: "POST", headers: { ...signed(orgId, role), "content-type": "application/json" },
		body: JSON.stringify(value), signal: AbortSignal.timeout(30_000),
	});
	return { status: response.status, data: await response.json() };
}
try {
	for (let attempt = 0; attempt < 60; attempt++) {
		if (await fetch(base + "/api/health").then(r => r.ok).catch(() => false)) break;
		await delay(500);
	}
	const skillEndpoint = "/api/workspace/native-skills";
	assert.equal((await json(skillEndpoint, { action: "list" })).status, 403);
	const list = await json(skillEndpoint, { action: "list" }, org, "native-editor");
	assert.equal(list.status, 200, JSON.stringify(list));
	assert.equal(list.data.count, 4);
	const read = await json(skillEndpoint, { action: "read", id: "native-motion", maxCharacters: 50 }, org, "native-editor");
	assert.equal(read.data.content.length, 50);
	assert.equal((await json(skillEndpoint, { action: "read", id: "native-motion", file: "../manifest.json" }, org, "native-editor")).status, 400);
	const source = root + "/source.mp4";
	execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=270x480:rate=30:duration=4", "-f", "lavfi", "-i", "sine=frequency=600:sample_rate=48000:duration=4", "-c:v", "libx264", "-c:a", "aac", "-shortest", source]);
	const put = await fetch(base + `/api/local-storage?collection=media-files&projectId=${projectId}&key=${mediaId}`, {
		method: "PUT", headers: { ...signed(org), "content-type": "application/octet-stream" }, body: await fs.readFile(source),
	});
	assert.ok(put.ok, await put.text());
	const snapshot = {
		schema: "ai-edita.remotion-snapshot", version: 1, projectId, sceneId: "smoke", projectVersion: 1,
		name: "Vídeo com imagem, texto e áudio", createdAt: new Date().toISOString(), width: 270, height: 480, fps: 30,
		durationInFrames: 120, includeAudio: true, background: { type: "color", color: "#101920" },
		media: [{ id: mediaId, type: "video", src: "", width: 270, height: 480 }],
		visual: [
			{ id: "video", name: "Video", type: "video", layer: 0, timelineStartSeconds: 0, timelineDurationSeconds: 4, sourceStartSeconds: 0, playbackRate: 1, mediaId, includeSourceAudio: true, params: {} },
			{ id: "text", name: "Text", type: "text", layer: 1, timelineStartSeconds: 0, timelineDurationSeconds: 4, sourceStartSeconds: 0, playbackRate: 1, params: { fontFamily: "Montserrat", content: "Estúdio eLiving", fontSize: 9, color: "#ffffff" } },
		],
		audio: [], warnings: [],
	};
	assert.equal((await json("/api/remotion/jobs", { ...snapshot, warnings: ["Máscara incompatível"] })).status, 400);
	const enqueued = await json("/api/remotion/jobs", snapshot);
	assert.equal(enqueued.status, 202, JSON.stringify(enqueued));
	let job = enqueued.data;
	for (let i = 0; i < 80 && ["queued", "running"].includes(job.status); i++) {
		await delay(2000);
		assert.equal(child.exitCode, null, "O servidor de teste encerrou.");
		const current = await fetch(base + "/api/remotion/jobs/" + job.id, {
			headers: { ...signed(org), connection: "close" },
			signal: AbortSignal.timeout(10_000),
		}).then(r => r.json()).catch(() => null);
		if (current?.id === job.id) job = current;
	}
	assert.equal(job.status, "succeeded", JSON.stringify(job));
	const forbidden = await fetch(base + job.downloadUrl, { headers: signed(other) });
	assert.equal(forbidden.status, 404);
	const file = await fetch(base + job.downloadUrl, { headers: signed(org) });
	assert.ok(file.ok);
	const bytes = Buffer.from(await file.arrayBuffer());
	const output = root + "/output.mp4";
	await fs.writeFile(output, bytes);
	execFileSync("ffmpeg", ["-v", "error", "-i", output, "-f", "null", "-"]);
	const tracks = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", output]));
	assert.equal(tracks.streams.find(t => t.codec_type === "video").avg_frame_rate, "30/1");
	assert.ok(tracks.streams.find(t => t.codec_type === "audio"));
	const saved = await fetch(base + "/api/workspace/assets", {
		method: "POST",
		headers: { ...signed(org), "content-type": "video/mp4", "x-ai-kind": "export", "x-ai-filename": "smoke.mp4", "x-ai-project": projectId },
		body: bytes,
	});
	assert.ok(saved.ok, await saved.text());
	assert.equal(job.qualityReport?.decodedEntireFile, true);
	const evidence = { skills: list.data.count, isolatedTenant: true, remotionJob: job.status, decoded: true, exportRegistered: true, bytes: bytes.length };
	if (true) {
		process.env.AI_EDITA_DATA_DIR = root;
		const { runWithEstudioContext } = await import("/srv/estudio/apps/web/src/operations/request-context.mjs");
		const { changeWorkspace, readWorkspace, readSettings, saveSettings } = await import("/srv/estudio/apps/web/src/operations/store.mjs");
		const taskId = randomUUID();
		const date = new Date().toISOString();
		const duration = 4 * 120_000;
		const common = { duration, startTime: 0, trimStart: 0, trimEnd: 0 };
		async function putJson(query, body) {
			const r = await fetch(base + "/api/local-storage?" + new URLSearchParams(query), {
				method: "PUT", headers: { ...signed(org), "content-type": "application/json" }, body: JSON.stringify(body),
			});
			assert.ok(r.ok, await r.text());
		}
		await putJson({ collection: "media-metadata", projectId, key: mediaId }, {
			id: mediaId, name: "source.mp4", type: "video", width: 270, height: 480, duration: 4, fps: 30, hasAudio: true,
		});
		await putJson({ collection: "projects", key: projectId }, {
			version: 31, metadata: { id: projectId, name: "Teste de reexportação", duration, createdAt: date, updatedAt: date },
			settings: { fps: { numerator: 30, denominator: 1 }, canvasSize: { width: 270, height: 480 }, background: { type: "color", color: "#101920" } },
			currentSceneId: "smoke",
			scenes: [{ id: "smoke", name: "Cena", isMain: true, bookmarks: [], createdAt: date, updatedAt: date, tracks: {
				main: { id: "main", name: "Vídeo", type: "video", muted: false, hidden: false, elements: [{
					...common, id: "video", type: "video", mediaId, name: "Fonte", params: {}, sourceDuration: duration, isSourceAudioEnabled: true,
				}] },
				overlay: [{ id: "titles", name: "Texto", type: "text", hidden: false, elements: [{
					...common, id: "title", type: "text", name: "Título", params: { fontFamily: "Montserrat", content: "Reexportação", fontSize: 9, color: "#ffffff" },
				}] }],
				audio: [],
			} }],
		});
		runWithEstudioContext({ orgId: org }, () => {
			saveSettings({ ...readSettings(), allowEdits: true, localVpsAutoDispatch: false, hermesEnabled: false });
			changeWorkspace(s => s.tasks.push({ id: taskId, engine: "local_vps", projectId, title: "Teste", status: "failed", stage: "rendering", updatedAt: date, createdAt: date }));
		});
		const retry = await json("/api/workspace", { action: "retry_export", taskId });
		assert.equal(retry.status, 200, JSON.stringify(retry));
		const workspace = await json("/api/workspace", { action: "snapshot" });
		assert.equal(workspace.data.nativeServerWorker, true, JSON.stringify({ keys: Object.keys(workspace.data), status: workspace.status }));
		let task;
		for (let attempt = 0; attempt < 105; attempt++) {
			await delay(1800);
			task = runWithEstudioContext({ orgId: org }, () => readWorkspace().tasks.find(t => t.id === taskId));
			if (["failed", "review"].includes(task.status)) break;
		}
		assert.equal(task.status, "review", JSON.stringify({ status: task.status, stage: task.stage, message: task.message }));
		assert.equal(task.nativeServerExecution, true);
		assert.equal(task.projectId, projectId);
		assert.ok(task.exportAssetId);
		evidence.serverWorker = "review"; console.log("Server retry passed");
		evidence.sameProject = true;
		evidence.withoutCrmNetwork = true;
		assert.deepEqual(toolCalls, []);
		const assetUpload = await fetch(base + "/api/workspace/assets", {
			method: "POST", headers: { ...signed(org), "content-type": "video/mp4", "x-ai-filename": "synthetic.mp4" },
			body: await fs.readFile(source),
		});
		assert.ok(assetUpload.ok, "Source upload failed: " + assetUpload.status);
		const uploadedAsset = await assetUpload.json();
		const initialProjectId = task.projectId;
		const accepted = await json("/api/workspace", { action: "edit", input: {
			items: [{ assetId: uploadedAsset.id, prompt: masterBrief, mode: "prompt", engine: "local_vps", providerChoice: "openai" }], autoRender: true,
		} });
		assert.equal(accepted.status, 200, JSON.stringify(accepted));
		nextTask = accepted.data[0].id;
		assert.equal(accepted.data[0].briefReceipt.sha256, createHash("sha256").update(masterBrief).digest("hex"));
		const started = await json("/api/workspace", { action: "start_edit", taskId: nextTask });
		assert.equal(started.status, 200, JSON.stringify(started));
		for (let attempt = 0; attempt < 330; attempt++) {
			await delay(1800);
			task = runWithEstudioContext({ orgId: org }, () => readWorkspace().tasks.find(t => t.id === nextTask));
			if (["failed", "review"].includes(task.status) || agentError) break;
		}
		await syntheticAgent;
		assert.equal(agentError, "");
		assert.equal(task.status, "review", JSON.stringify({ status: task.status, stage: task.stage, message: task.message }));
		assert.notEqual(task.projectId, initialProjectId);
		assert.ok(task.exportAssetId);
		const result = await fetch(base + "/api/workspace/assets?id=" + task.exportAssetId, { headers: signed(org) });
		assert.ok(result.ok);
		const exported = root + "/new-edit.mp4";
		await fs.writeFile(exported, Buffer.from(await result.arrayBuffer()));
		execFileSync("ffmpeg", ["-v", "error", "-i", exported, "-f", "null", "-"]);
		const verifiedAsset = runWithEstudioContext({ orgId: org }, () => readWorkspace().assets.find(a => a.id === task.exportAssetId));
		assert.equal(verifiedAsset.qualityReport?.decodedEntireFile, true);
		assert.equal(verifiedAsset.qualityReport?.visualReview, "pending");
		assert.equal(verifiedAsset.qualityReport?.facts.width, templateScenario.width);
		assert.equal(verifiedAsset.qualityReport?.facts.height, templateScenario.height);
		assert.equal(verifiedAsset.qualityReport?.facts.hasAudio, true);
		assert.equal(verifiedAsset.qualityReport?.sha256, createHash("sha256").update(await fs.readFile(exported)).digest("hex"));
		assert.ok(Math.abs(verifiedAsset.qualityReport.facts.duration - 4) <= 2 / 30);
		assert.ok(templateEvidence, "Não há recibo da receita nativa.");
		// Confirm the final encoded pixels differ where the native overlay is
		// expected. This catches a scene present in state but missing from export;
		// it does not certify readability, branding or subjective visual quality.
		const samplePixels = (file, time) => execFileSync("ffmpeg", ["-v", "error", "-ss", String(time), "-i", file,
			"-frames:v", "1", "-vf", "scale=360:640:flags=bilinear,crop=288:120:36:58,format=rgb24", "-f", "rawvideo", "pipe:1"], { maxBuffer: 2_000_000 });
		const originalPixels = samplePixels(source, 1.25);
		const editedPixels = samplePixels(exported, 1.25);
		assert.equal(editedPixels.length, originalPixels.length);
		assert.equal(editedPixels.length, 288 * 120 * 3);
		let absoluteDifference = 0;
		for (let i = 0; i < editedPixels.length; i++) absoluteDifference += Math.abs(editedPixels[i] - originalPixels[i]);
		const meanPixelDifference = absoluteDifference / editedPixels.length;
		assert.ok(meanPixelDifference > 8, `A região da receita não mudou no MP4: diferença média ${meanPixelDifference}.`);
		templateEvidence.finalPixelDifference = meanPixelDifference;
		templateEvidence.finalEncodedOverlayDetected = true;
		evidence.completeBriefCharacters = masterBrief.length;
		evidence.briefReceiptAndMcpVerified = true;
		evidence.finalExportQualityReport = verifiedAsset.qualityReport;
		evidence.newEdit = task.status;
		evidence.mcpCalls = toolCalls;
		evidence.newEditDecoded = true;
		evidence.nativeTemplate = templateEvidence;
		evidence.paidModelCalls = 0;
		evidence.planner = "deterministic MCP test agent; no OpenAI/Hermes model invocation";
		if (process.env.STUDIO_SMOKE_EVIDENCE_DIR) {
			const evidenceDir = path.resolve(process.env.STUDIO_SMOKE_EVIDENCE_DIR);
			assert.notEqual(evidenceDir, root, "Evidence must survive isolated workspace cleanup.");
			assert.ok(!evidenceDir.startsWith(root + path.sep), "Evidence directory must be outside the temporary workspace.");
			await fs.mkdir(evidenceDir, { recursive: true });
			await fs.copyFile(exported, path.join(evidenceDir, "native-template-final.mp4"));
			for (const [name, time] of [["native-template-middle.png", 1.25], ["native-template-after.png", 3.5]]) {
				execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(time), "-i", exported, "-frames:v", "1", path.join(evidenceDir, name)]);
			}
			evidence.artifacts = evidenceDir;
			await fs.writeFile(path.join(evidenceDir, "quality-evidence.json"), JSON.stringify(evidence, null, 2));
		}
	}
	console.log(JSON.stringify(evidence));
} finally {
	fakeCrm.close();
child.kill();
	await delay(700);
	await fs.rm(root, { recursive: true, force: true });
}
