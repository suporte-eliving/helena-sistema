import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import ts from "typescript";

function loadSource(relativePath, dependencies, globals = {}) {
	const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
	const output = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	}).outputText;
	const exports = {};
	vm.runInNewContext(output, {
		exports,
		Error,
		require: (name) => dependencies[name] ?? {},
		console: { error() {}, warn() {} },
		...globals,
	});
	return exports;
}

function createProjectManager(storage, migrations = async () => {}) {
	const notifications = [];
	const loadedMedia = [];
	const { ProjectManager } = loadSource("../src/core/managers/project-manager.ts", {
		"@/services/storage/service": { storageService: storage },
		"@/services/storage/migrations": { runStorageMigrations: migrations },
		"@/fonts/google-fonts": { async loadFonts() {} },
		"@/utils/id": { generateUUID: () => "created-project" },
		"@/timeline/scenes": {
			buildDefaultScene: () => ({ id: "created-scene" }),
			getProjectDurationFromScenes: () => 0,
		},
		sonner: {
			toast: {
				error: (...args) => notifications.push(args),
				info() {},
				dismiss() {},
			},
		},
	});
	const editor = {
		save: { getIsDirty: () => false, pause() {}, resume() {} },
		media: {
			clearAllAssets() {},
			async loadProjectMedia({ projectId }) { loadedMedia.push(projectId); },
		},
		scenes: { clearScenes() {}, initializeScenes() {} },
	};
	const manager = new ProjectManager(editor);
	return { manager, editor, notifications, loadedMedia };
}

function project(id) {
	return { project: { metadata: { id, thumbnail: "existing" }, scenes: [] } };
}

test("failed project migration can retry and clears the progress state", async () => {
	let attempts = 0;
	const { manager } = createProjectManager({
		async loadProject({ id }) { return project(id); },
	}, async ({ onProgress }) => {
		onProgress({ isMigrating: true, fromVersion: 1, toVersion: 2, projectName: "fixture" });
		if (++attempts === 1) throw new Error("temporary IndexedDB error");
		onProgress({ isMigrating: false, fromVersion: null, toVersion: null, projectName: null });
	});
	await assert.rejects(manager.loadProject({ id: "fixture" }), /temporary IndexedDB error/);
	assert.equal(manager.getMigrationState().isMigrating, false);
	await manager.loadProject({ id: "fixture" });
	assert.equal(attempts, 2);
	assert.equal(manager.getActive().metadata.id, "fixture");
});

test("a failed project list exposes the error and a retry loads saved projects", async () => {
	let attempts = 0;
	const { manager, notifications } = createProjectManager({
		async loadAllProjectsMetadata() {
			if (++attempts === 1) throw new Error("temporary HTTP 503");
			return [{ id: "fixture" }];
		},
	});
	await manager.loadAllProjects();
	assert.equal(manager.getIsInitialized(), false);
	assert.equal(manager.getIsLoading(), false);
	assert.equal(manager.getProjectsLoadError(), "temporary HTTP 503");
	assert.equal(notifications.length, 1);
	await manager.loadAllProjects();
	assert.equal(manager.getIsInitialized(), true);
	assert.equal(manager.getProjectsLoadError(), null);
	assert.equal(manager.getSavedProjects()[0].id, "fixture");
});

test("an earlier delayed open cannot replace the latest requested project", async () => {
	const started = Promise.withResolvers();
	const firstRead = Promise.withResolvers();
	const { manager, loadedMedia } = createProjectManager({
		async loadProject({ id }) {
			if (id === "earlier") {
				started.resolve();
				await firstRead.promise;
			}
			return project(id);
		},
	});
	const earlier = manager.loadProject({ id: "earlier" });
	await started.promise;
	const latest = manager.loadProject({ id: "latest" });
	firstRead.resolve();
	await Promise.all([earlier, latest]);
	assert.equal(manager.getActive().metadata.id, "latest");
	assert.deepEqual(loadedMedia, ["latest"]);
});

test("opening another project saves pending edits before pausing the editor", async () => {
	const events = [];
	const { manager, editor } = createProjectManager({
		async loadProject({ id }) { events.push("read"); return project(id); },
	});
	manager.setActiveProject({ project: project("active").project });
	editor.save.getIsDirty = () => true;
	editor.save.flush = async () => { events.push("save"); };
	editor.save.pause = () => { events.push("pause"); };
	await manager.loadProject({ id: "latest" });
	assert.deepEqual(events, ["save", "pause", "read"]);
});

test("project switching waits for a previous media load to settle", async () => {
	const mediaStarted = Promise.withResolvers();
	const mediaFinished = Promise.withResolvers();
	const reads = [];
	const { manager, editor, loadedMedia } = createProjectManager({
		async loadProject({ id }) { reads.push(id); return project(id); },
	});
	editor.media.loadProjectMedia = async ({ projectId }) => {
		if (projectId === "earlier") {
			mediaStarted.resolve();
			await mediaFinished.promise;
		}
		loadedMedia.push(projectId);
	};
	const earlier = manager.loadProject({ id: "earlier" });
	await mediaStarted.promise;
	const latest = manager.loadProject({ id: "latest" });
	await Promise.resolve();
	assert.deepEqual(reads, ["earlier"]);
	mediaFinished.resolve();
	await Promise.all([earlier, latest]);
	assert.equal(manager.getActive().metadata.id, "latest");
	assert.deepEqual(loadedMedia, ["earlier", "latest"]);
});

test("creating a project waits for and supersedes an earlier project open", async () => {
	const started = Promise.withResolvers();
	const release = Promise.withResolvers();
	const saved = [];
	const { manager, loadedMedia } = createProjectManager({
		async loadProject({ id }) { started.resolve(); await release.promise; return project(id); },
		async saveProject({ project }) { saved.push(project.metadata.id); },
	});
	const opening = manager.loadProject({ id: "earlier" });
	await started.promise;
	const creation = manager.createNewProject({ name: "New project" });
	assert.equal(saved.length, 0);
	release.resolve();
	const [, createdId] = await Promise.all([opening, creation]);
	assert.equal(createdId, "created-project");
	assert.equal(manager.getActive().metadata.id, createdId);
	assert.deepEqual(saved, [createdId]);
	assert.deepEqual(loadedMedia, []);
});

test("closing during a media load invalidates it and releases its late assets", async () => {
	const started = Promise.withResolvers();
	const release = Promise.withResolvers();
	let assets = [];
	const { manager, editor } = createProjectManager({
		async loadProject({ id }) { return project(id); },
	});
	editor.media.clearAllAssets = () => { assets = []; };
	editor.media.loadProjectMedia = async () => {
		started.resolve();
		await release.promise;
		assets = ["late-media"];
	};
	const opening = manager.loadProject({ id: "earlier" });
	await started.promise;
	manager.closeProject();
	release.resolve();
	await opening;
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(manager.getActiveOrNull(), null);
	assert.deepEqual(assets, []);
});

test("closing while a new project is saving prevents later activation", async () => {
	const started = Promise.withResolvers();
	const release = Promise.withResolvers();
	const { manager } = createProjectManager({
		async saveProject() { started.resolve(); await release.promise; },
	});
	const creation = manager.createNewProject({ name: "New project" });
	await started.promise;
	manager.closeProject();
	release.resolve();
	assert.equal(await creation, "created-project");
	assert.equal(manager.getActiveOrNull(), null);
});

test("creating a project keeps the current export media until export finishes", async () => {
	const started = Promise.withResolvers();
	const finished = Promise.withResolvers();
	let mediaReleased = false;
	const { manager, editor } = createProjectManager({ async saveProject() {} });
	editor.media.clearAllAssets = () => { mediaReleased = true; };
	editor.playback = { pause() {} };
	editor.renderer = {
		async exportProject() { started.resolve(); await finished.promise; return { success: true }; },
	};
	const exporting = manager.export({ options: {} });
	await started.promise;
	const creation = manager.createNewProject({ name: "New project" });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(mediaReleased, false);
	finished.resolve();
	await Promise.all([exporting, creation]);
	assert.equal(mediaReleased, true);
	assert.equal(manager.getActive().metadata.id, "created-project");
});

test("a transient failure importing browser projects retries without reloading the page", async () => {
	let reads = 0;
	let migrationRuns = 0;
	let migrationComplete = false;
	const { storageService } = loadSource("../src/services/storage/service.ts", {
		"./indexeddb-adapter": {
			IndexedDBAdapter: class {
				constructor({ storeName }) { this.storeName = storeName; }
				async getAll() {
					return this.storeName === "projects" ? [project("fixture").project] : [];
				}
				async list() { return []; }
				async get() { return null; }
			},
		},
		"./http-adapter": {
			HttpJsonStorageAdapter: class {
				async get() {
					if (++reads === 1) throw new Error("temporary HTTP 503");
					return null;
				}
				async list() { return []; }
				async set() {}
			},
			HttpFileStorageAdapter: class { async list() { return []; } },
		},
		"./opfs-adapter": { OPFSAdapter: class {} },
		"@/services/storage/migrations": { async runStorageMigrations() { migrationRuns++; } },
	}, {
		process: { env: { NEXT_PUBLIC_AI_EDITA_LOCAL_MODE: "1" } },
		localStorage: {
			getItem: () => migrationComplete ? "complete" : null,
			setItem() { migrationComplete = true; },
		},
	});
	await Promise.all([
		assert.rejects(storageService.loadProject({ id: "fixture" }), /temporary HTTP 503/),
		assert.rejects(storageService.loadProject({ id: "fixture" }), /temporary HTTP 503/),
	]);
	assert.equal(migrationRuns, 1);
	assert.equal(await storageService.loadProject({ id: "fixture" }), null);
	assert.equal(migrationRuns, 2);
	assert.equal(migrationComplete, true);
});
