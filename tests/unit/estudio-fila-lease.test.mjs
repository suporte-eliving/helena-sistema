import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	changeWorkspace,
	readWorkspace,
} from "../../estudio/apps/web/src/operations/store.mjs";
import {
	EDITING_LEASE_MS,
	claimEdit,
	createEditTasks,
	expireStaleEditsNow,
	failOrphanEditFromServer,
	releaseEdit,
	updateEdit,
} from "../../estudio/apps/web/src/operations/service.mjs";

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

describe("Estúdio · lease curto de 45s, re-enfileiramento em unload e limpeza de órfãs", () => {
	it("define EDITING_LEASE_MS igual a 45000 ms (45 segundos)", () => {
		expect(EDITING_LEASE_MS).toBe(45000);
	});

	it("expireStaleEditsNow retorna 0 sem reescrever o banco quando não há edições vencidas e expira edições paradas após 45s", () => {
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

