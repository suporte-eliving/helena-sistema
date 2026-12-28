// @vitest-environment node
// A fila usa o SQLite nativo do Node e o diretório temporário de cada teste.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	changeWorkspace,
	dataRoot,
	readWorkspace,
	readSettings,
	saveSettings,
} from "../../estudio/apps/web/src/operations/store.mjs";
import {
	EDITING_LEASE_MS,
	claimEdit,
	createEditTasks,
	expireStaleEditsNow,
	failOrphanEditFromServer,
	releaseEdit,
	updateEdit,
	startEdit,
	retryEdit,
	retryExport,
} from "../../estudio/apps/web/src/operations/service.mjs";
import { createEditorHeartbeatGuard, shouldStartQueuedEdit } from "../../estudio/apps/web/src/operations/editor-liveness.mjs";
import { recoverOrphanHermesTasks, hermesPicsartTick } from "../../estudio/apps/web/src/operations/hermes-picsart-runner.mjs";
import { readHermesResult, saveHermesCheckpoint, saveHermesExportUrl, saveHermesResult } from "../../estudio/apps/web/src/operations/hermes-recovery.mjs";
import { runWithEstudioContext } from "../../estudio/apps/web/src/operations/request-context.mjs";
import { setDocument } from "../../estudio/apps/web/src/operations/sqlite-store.mjs";

const tempDirs = [];
const originalDataDir = process.env.AI_EDITA_DATA_DIR;

function closeCachedSqliteForDir(dir) {
	const dbMap = globalThis.__aiEditaDatabases;
	if (!dbMap) return;
	const resolvedDir = path.resolve(dir);
	for (const [dbFile, db] of [...dbMap.entries()]) {
		if (path.resolve(dbFile).startsWith(resolvedDir)) {
			try {
				db.close?.();
			} catch {
				// Ignora fechamento repetido em testes.
			}
			dbMap.delete(dbFile);
		}
	}
}

beforeEach(() => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "estudio-fila-lease-"));
	tempDirs.push(dir);
	process.env.AI_EDITA_DATA_DIR = dir;
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => Response.json({ ok: true, data: {} })),
	);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	if (originalDataDir === undefined) {
		delete process.env.AI_EDITA_DATA_DIR;
	} else {
		process.env.AI_EDITA_DATA_DIR = originalDataDir;
	}
	for (const dir of tempDirs.splice(0)) {
		closeCachedSqliteForDir(dir);
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

function seedSourceAsset(assetId = "asset-source-1") {
	changeWorkspace((state) => {
		state.assets.push({
			id: assetId,
			name: "video-bruto.mp4",
			kind: "source",
			mimeType: "video/mp4",
			bytes: 1024,
			createdAt: new Date().toISOString(),
		});
	});
	return assetId;
}

describe("Estúdio · tolerância de rede do editor, retomada e limpeza de órfãs", () => {
	it("permite exportar uma edição interrompida com alterações já salvas", () => {
		saveSettings({ ...readSettings(), allowEdits: true, localVpsAutoDispatch: false });
		const [task] = createEditTasks({ assetIds: [seedSourceAsset()], prompt: "Editar o vídeo." });
		const projectId = randomUUID();
		const claimed = claimEdit(task.id);
		updateEdit({ taskId: task.id, lease: claimed.lease, projectId, stage: "editing", status: "failed" });
		const project = { scenes: [{ tracks: { main: { elements: [{ type: "video" }] }, overlay: [], audio: [] } }] };
		const writeProject = () => setDocument({ root: dataRoot(), namespace: "projects", key: projectId, value: project });
		writeProject();
		expect(() => retryExport(task.id)).toThrow(/edição salva/);
		project.scenes[0].tracks.overlay.push({ elements: [{ type: "image" }] });
		writeProject();
		expect(retryExport(task.id)).toMatchObject({ id: task.id, projectId, exportOnlyRequested: true, status: "queued" });
		expect(readWorkspace().tasks).toHaveLength(1);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("retoma só preparação segura ou MP4 existente após reiniciar o Hermes", () => {
		const task = (hermesRunPhase) => ({
			id: randomUUID(), engine: "hermes_picsart", status: "editing",
			stage: "editing", updatedAt: new Date().toISOString(), hermesRunPhase,
		});
		const preparing = task("preparing");
		const submitted = task("submitted");
		const legacy = task(undefined);
		const downloaded = task("submitted");
		const video = path.join(process.env.AI_EDITA_DATA_DIR, "fixture.mp4");
		fs.writeFileSync(video, Buffer.alloc(128));
		saveHermesResult(downloaded.id, video);
		changeWorkspace((state) => state.tasks.push(preparing, submitted, legacy, downloaded));

		recoverOrphanHermesTasks();
		expect(readWorkspace().tasks.map(({ status, stage }) => [status, stage])).toEqual([
			["queued", "queued"], ["failed", "editing"], ["failed", "editing"], ["queued", "rendering"],
		]);
		expect(() => retryEdit(submitted.id)).toThrow(/Confira o trabalho no Picsart/);
		expect(() => retryEdit(legacy.id)).toThrow(/Confira o trabalho no Picsart/);
		expect(retryEdit(downloaded.id).id).toBe(downloaded.id);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("recupera somente a URL de exportação salva e isola a cópia por empresa", async () => {
		const orgId = randomUUID();
		const taskId = randomUUID();
		const exportUrl = "https://cdn.picsart.com/export/clip.mp4";
		await runWithEstudioContext({ orgId }, async () => {
			expect(saveHermesExportUrl(taskId, "https://example.com/clip.mp4")).toBe(false);
			expect(saveHermesExportUrl(taskId, exportUrl)).toBe(true);
			changeWorkspace((state) => state.tasks.push({
				id: taskId, engine: "hermes_picsart", status: "editing",
				stage: "rendering", updatedAt: new Date().toISOString(), hermesRunPhase: "submitted",
			}));
		});
		expect(readHermesResult(taskId)).toBeNull();
		recoverOrphanHermesTasks();
		vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 503 }));
		await hermesPicsartTick();
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith(exportUrl, expect.objectContaining({ redirect: "error" }));
		runWithEstudioContext({ orgId }, () => {
			expect(readWorkspace().tasks[0]).toMatchObject({ id: taskId, status: "failed", hermesRunPhase: "result" });
			expect(readHermesResult(taskId)).toMatchObject({ exportUrl });
		});
	});

	it("preserva checkpoint remoto por empresa sem recriar a tarefa ou tratar job como MP4", () => {
		const orgId = randomUUID();
		const taskId = randomUUID();
		runWithEstudioContext({ orgId }, () => {
			expect(saveHermesCheckpoint(taskId, "job")).toBe(true);
			expect(saveHermesCheckpoint("../outside", "job")).toBe(false);
			expect(saveHermesCheckpoint(taskId, "made-up")).toBe(false);
			const result = readHermesResult(taskId);
			expect(result).toMatchObject({ checkpoint: { taskId, remote: true, phase: "job" } });
			expect(result.video).toBeUndefined();
			expect(result.exportUrl).toBeUndefined();
			changeWorkspace((state) => state.tasks.push({ id: taskId, engine: "hermes_picsart", status: "editing", stage: "rendering", hermesRunPhase: "submitted" }));
		});
		expect(readHermesResult(taskId)).toBeNull();
		recoverOrphanHermesTasks();
		runWithEstudioContext({ orgId }, () => {
			expect(readWorkspace().tasks).toHaveLength(1);
			expect(readWorkspace().tasks[0]).toMatchObject({ id: taskId, status: "queued" });
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("reexporta a timeline salva sem criar outro pedido de edição", () => {
		saveSettings({ ...readSettings(), allowEdits: true, localVpsAutoDispatch: false });
		const [task] = createEditTasks({ assetIds: [seedSourceAsset()], prompt: "Editar o vídeo." });
		const projectId = randomUUID();
		const claimed = claimEdit(task.id);
		updateEdit({ taskId: task.id, lease: claimed.lease, projectId, stage: "rendering", status: "failed" });
		expect(retryExport(task.id)).toMatchObject({ id: task.id, projectId, exportOnlyRequested: true, status: "queued" });
		expect(startEdit(task.id).id).toBe(task.id);
		expect(readWorkspace().tasks).toHaveLength(1);
		const exporting = claimEdit(task.id);
		expect(exporting).toMatchObject({ projectId, exportOnlyRequested: true, stage: "rendering" });
		expect(retryExport(task.id).status).toBe("editing");
		expect(releaseEdit({ taskId: task.id, lease: exporting.lease })).toMatchObject({ released: true });
		expect(readWorkspace().tasks[0]).toMatchObject({ projectId, status: "failed", stage: "rendering" });
		expect(retryExport(task.id)).toMatchObject({ id: task.id, projectId, exportOnlyRequested: true });
	});
	it("inicia apenas a tarefa escolhida e preserva o despacho automático pausado", () => {
		saveSettings({ ...readSettings(), allowEdits: true, localVpsAutoDispatch: false });
		const a = seedSourceAsset("source-selected");
		const b = seedSourceAsset("source-paused");
		const [selected] = createEditTasks({ assetIds: [a], prompt: "Editar somente este vídeo." });
		const [other] = createEditTasks({ assetIds: [b], prompt: "Manter este vídeo na fila." });
		expect(shouldStartQueuedEdit(selected, readSettings())).toBe(false);
		const started = startEdit(selected.id);
		expect(startEdit(selected.id).id).toBe(started.id);
		expect(readWorkspace().tasks).toHaveLength(2);
		expect(started.manualStartRequested).toBe(true);
		expect(shouldStartQueuedEdit(started, readSettings())).toBe(true);
		expect(shouldStartQueuedEdit(readWorkspace().tasks.find((task) => task.id === other.id), readSettings())).toBe(false);
		expect(readSettings().localVpsAutoDispatch).toBe(false);
		changeWorkspace((state) => { state.tasks.find((task) => task.id === started.id).status = "failed"; });
		const unapprovedRetry = retryEdit(started.id);
		expect(unapprovedRetry.manualStartRequested).toBeUndefined();
		expect(shouldStartQueuedEdit(unapprovedRetry, readSettings())).toBe(false);
		const approvedExisting = startEdit(started.id);
		expect(approvedExisting.id).toBe(unapprovedRetry.id);
		expect(approvedExisting.manualStartRequested).toBe(true);
		expect(readWorkspace().tasks).toHaveLength(3);
	});

	it("reinicia uma falha apenas por solicitação explícita e não transmite a aprovação a outros retries", () => {
		saveSettings({ ...readSettings(), allowEdits: true, localVpsAutoDispatch: false });
		const assetId = seedSourceAsset();
		const [created] = createEditTasks({ assetIds: [assetId], prompt: "Editar o vídeo escolhido." });
		changeWorkspace((state) => { state.tasks[0].status = "failed"; });
		const retried = startEdit(created.id);
		expect(retried.id).not.toBe(created.id);
		expect(retried.manualStartRequested).toBe(true);
		expect(retried.openInEditor).toBe(false);
		expect(startEdit(created.id).id).toBe(retried.id);
		expect(readWorkspace().tasks).toHaveLength(2);
		expect(readWorkspace().tasks.find((task) => task.id === created.id).retriedBy).toBe(retried.id);
		expect(readSettings().localVpsAutoDispatch).toBe(false);
	});

	it("interromper uma execução manual não aprova reinício automático quando a janela é fechada", () => {
		saveSettings({ ...readSettings(), allowEdits: true, localVpsAutoDispatch: false });
		const [created] = createEditTasks({ assetIds: [seedSourceAsset()], prompt: "Editar somente este pedido." });
		startEdit(created.id);
		const claimed = claimEdit(created.id);
		releaseEdit({ taskId: created.id, lease: claimed.lease });
		const paused = readWorkspace().tasks[0];
		expect(paused.status).toBe("queued");
		expect(paused.manualStartRequested).toBeUndefined();
		expect(shouldStartQueuedEdit(paused, readSettings())).toBe(false);
	});
	it("mantém os dois minutos de tolerância do editor original", () => {
		expect(EDITING_LEASE_MS).toBe(120000);
	});

	it("não reescreve o banco sem edições vencidas e expira a tarefa no prazo compartilhado", () => {
		const assetId = seedSourceAsset();
		const [created] = createEditTasks({
			assetIds: [assetId],
			prompt: "Cortar silêncios e adicionar legendas limpas.",
		});
		expect(created.status).toBe("queued");
		expect(expireStaleEditsNow()).toBe(0);

		const claimed = claimEdit(created.id);
		expect(claimed.status).toBe("editing");
		expect(claimed.lease).toHaveLength(64);

		const baseNow = Date.parse(claimed.updatedAt);
		expect(expireStaleEditsNow(baseNow + EDITING_LEASE_MS - 1)).toBe(0);
		expect(readWorkspace().tasks[0].status).toBe("editing");

		const expiredCount = expireStaleEditsNow(baseNow + EDITING_LEASE_MS);
		expect(expiredCount).toBe(1);

		const after = readWorkspace().tasks[0];
		expect(after.status).toBe("failed");
		expect(after.lease).toBe("");
		expect(after.message).toContain("interrompida");
	});

	it.each(["importing", "transcribing"])("preserva a mesma edição após 75s sem heartbeat durante %s e aceita a reconexão", (stage) => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-11-07T12:00:00Z"));
		const assetId = seedSourceAsset();
		const [created] = createEditTasks({ assetIds: [assetId], prompt: "Editar os vídeos preservando a fala." });
		const claimed = claimEdit(created.id);
		updateEdit({ taskId: created.id, lease: claimed.lease, stage });
		vi.advanceTimersByTime(75_000);
		expect(expireStaleEditsNow()).toBe(0);
		updateEdit({ taskId: created.id, lease: claimed.lease, stage });
		const recovered = readWorkspace().tasks[0];
		expect(recovered.status).toBe("editing");
		expect(recovered.lease).toBe(claimed.lease);
		vi.advanceTimersByTime(EDITING_LEASE_MS - 1);
		expect(expireStaleEditsNow()).toBe(0);
		vi.advanceTimersByTime(1);
		expect(expireStaleEditsNow()).toBe(1);
	});

	it("tolera falhas transitórias pelo tempo do lease, reinicia a janela após sucesso e aborta cancelamento imediatamente", () => {
		let timestamp = 0;
		const heartbeat = createEditorHeartbeatGuard({ now: () => timestamp });
		for (timestamp = 10_000; timestamp <= 80_000; timestamp += 10_000) {
			expect(heartbeat.shouldAbort(new Error("Falha de rede"))).toBe(false);
		}
		heartbeat.acknowledge();
		timestamp += EDITING_LEASE_MS - 1;
		expect(heartbeat.shouldAbort(new Error("HTTP 503"))).toBe(false);
		timestamp++;
		expect(heartbeat.shouldAbort(new Error("Falha de rede"))).toBe(true);
		heartbeat.acknowledge();
		expect(heartbeat.shouldAbort(new Error("Edição cancelada pelo usuário."))).toBe(true);
		expect(heartbeat.shouldAbort(new Error("A edição já foi encerrada ou está em outro navegador."))).toBe(true);
	});

	it("releaseEdit devolve uma tarefa em edição de volta para queued permitindo retomada imediata na fila", () => {
		const assetId = seedSourceAsset();
		const [created] = createEditTasks({
			assetIds: [assetId],
			prompt: "Montar reel dinâmico com trilha suave.",
		});
		const claimed = claimEdit(created.id);
		const projectId = randomUUID();
		updateEdit({
			taskId: created.id,
			lease: claimed.lease,
			projectId,
			stage: "editing",
			step: "Aplicando cortes",
			message: "Editando na timeline.",
		});

		changeWorkspace((state) => {
			const t = state.tasks.find((item) => item.id === created.id);
			if (t) t.engineRunId = "run-123";
		});

		const wrongLeaseResult = releaseEdit({
			taskId: created.id,
			lease: "0".repeat(64),
		});
		expect(wrongLeaseResult).toEqual({ ok: true, released: false });
		expect(readWorkspace().tasks[0].status).toBe("editing");

		const released = releaseEdit({
			taskId: created.id,
			lease: claimed.lease,
		});
		expect(released).toEqual({ ok: true, released: true });

		const taskAfterRelease = readWorkspace().tasks[0];
		expect(taskAfterRelease.status).toBe("queued");
		expect(taskAfterRelease.stage).toBe("queued");
		expect(taskAfterRelease.lease).toBe("");
		expect(taskAfterRelease.projectId).toBeUndefined();
		expect(taskAfterRelease.engineRunId).toBeUndefined();
		expect(taskAfterRelease.step).toBeUndefined();
		expect(taskAfterRelease.message).toBe("Retomando edição na fila…");

		const reclaimed = claimEdit(created.id);
		expect(reclaimed.status).toBe("editing");
		expect(reclaimed.lease).toHaveLength(64);
		expect(reclaimed.lease).not.toBe(claimed.lease);

		updateEdit({
			taskId: created.id,
			lease: reclaimed.lease,
			status: "review",
			stage: "done",
			message: "Concluído.",
		});
		expect(
			releaseEdit({
				taskId: created.id,
				lease: reclaimed.lease,
			}),
		).toEqual({ ok: true, released: false });
		expect(readWorkspace().tasks[0].status).toBe("review");
	});

	it("failOrphanEditFromServer encerra imediatamente uma tarefa editing órfã sem afetar tarefas já concluídas", () => {
		const assetId = seedSourceAsset();
		const [created] = createEditTasks({
			assetIds: [assetId],
			prompt: "Adicionar títulos e cor cinematográfica.",
		});

		expect(
			failOrphanEditFromServer({
				taskId: created.id,
				message: "Ponte MCP desconectada.",
			}),
		).toEqual({ ok: true, updated: false });
		expect(readWorkspace().tasks[0].status).toBe("queued");

		const claimed = claimEdit(created.id);
		changeWorkspace((state) => {
			const t = state.tasks.find((item) => item.id === created.id);
			if (t) t.engineRunId = "orphan-run-id";
		});

		const res = failOrphanEditFromServer({
			taskId: created.id,
			message: "O agente perdeu a sessão MCP do navegador.",
		});
		expect(res).toEqual({ ok: true, updated: true });

		const failedTask = readWorkspace().tasks[0];
		expect(failedTask.status).toBe("failed");
		expect(failedTask.lease).toBe("");
		expect(failedTask.engineRunId).toBeUndefined();
		expect(failedTask.message).toBe(
			"O agente perdeu a sessão MCP do navegador.",
		);
		expect(claimed.lease).toHaveLength(64);

		expect(failOrphanEditFromServer({ taskId: created.id })).toEqual({
			ok: true,
			updated: false,
		});
	});
});

