import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { test } from "node:test";
import { toast } from "sonner";
import { SaveManager } from "../src/core/managers/save-manager.ts";
import { showMediaUploadToast } from "../src/media/upload-toast.ts";

function mockSaveManager(t, saveCurrentProject) {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	t.mock.method(console, "error", () => {});
	t.mock.method(toast, "error", () => {});
	t.mock.method(toast, "dismiss", () => {});
	return new SaveManager({
		editor: {
			project: {
				getActiveOrNull: () => ({}),
				getIsLoading: () => false,
				getMigrationState: () => ({ isMigrating: false }),
				saveCurrentProject,
			},
		},
		debounceMs: 10,
	});
}

test("autosave keeps failed edits pending and retries only once automatically", async (t) => {
	let unavailable = true;
	const save = t.mock.fn(async () => {
		if (unavailable) throw new Error("storage unavailable");
	});
	const manager = mockSaveManager(t, save);
	manager.markDirty();
	t.mock.timers.tick(10);
	await nextTurn();
	assert.equal(save.mock.callCount(), 1);
	assert.equal(manager.getIsDirty(), true);

	t.mock.timers.tick(3_000);
	await nextTurn();
	t.mock.timers.tick(10_000);
	await nextTurn();
	assert.equal(save.mock.callCount(), 2);
	assert.equal(manager.getIsDirty(), true);
	assert.equal(toast.error.mock.callCount(), 2);

	unavailable = false;
	await manager.flush();
	assert.equal(save.mock.callCount(), 3);
	assert.equal(manager.getIsDirty(), false);
});

test("flush waits for the current write and saves edits made during it", async (t) => {
	const firstSave = Promise.withResolvers();
	const save = t.mock.fn(async () => {});
	save.mock.mockImplementationOnce(() => firstSave.promise);
	const manager = mockSaveManager(t, save);
	manager.markDirty();
	t.mock.timers.tick(10);
	assert.equal(save.mock.callCount(), 1);
	manager.markDirty();

	let finished = false;
	const flush = manager.flush().then(() => { finished = true; });
	await nextTurn();
	assert.equal(finished, false);
	firstSave.resolve();
	await flush;
	assert.equal(save.mock.callCount(), 2);
	assert.equal(manager.getIsDirty(), false);
});

test("a failed explicit flush rejects and remains pending", async (t) => {
	const save = async () => { throw new Error("storage unavailable"); };
	const manager = mockSaveManager(t, save);
	await assert.rejects(manager.flush(), /storage unavailable/);
	assert.equal(manager.getIsDirty(), true);
});

test("upload feedback distinguishes partial persistence from zero files saved", async (t) => {
	const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
	globalThis.requestAnimationFrame = (callback) => setImmediate(callback);
	t.after(() => { globalThis.requestAnimationFrame = originalRequestAnimationFrame; });
	const showToast = t.mock.method(toast, "promise", (run) => ({ unwrap: run }));

	const result = await showMediaUploadToast({
		filesCount: 2,
		promise: async () => ({ uploadedCount: 1, assetNames: ["clip.mp4"] }),
	});
	const options = showToast.mock.calls[0].arguments[1];
	assert.equal(options.success(result), "1 of 2 media assets were uploaded");
	await assert.rejects(showMediaUploadToast({
		filesCount: 2,
		promise: async () => ({ uploadedCount: 0, assetNames: [] }),
	}), /No media assets were uploaded/);
});
