import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { linkRemotionRuntime } from "./link-remotion-runtime.mjs";

function fixture(t, { mismatch = false } = {}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "remotion-alias-test-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true }));
	fs.writeFileSync(path.join(root, "package.json"), "{}");
	for (const name of ["bundler", "renderer"]) {
		const complete = path.join(root, "node_modules", "@remotion", name);
		const traced = path.join(root, "traced", name);
		for (const directory of [complete, traced]) fs.mkdirSync(directory, { recursive: true });
		fs.writeFileSync(path.join(complete, "package.json"), JSON.stringify({ name: `@remotion/${name}`, version: "4.0.522", main: "index.cjs" }));
		fs.writeFileSync(path.join(complete, "index.cjs"), "module.exports = {complete: true}");
		fs.writeFileSync(path.join(traced, "package.json"), JSON.stringify({ name: `@remotion/${name}`, version: mismatch ? "4.0.500" : "4.0.522", main: "index.cjs" }));
		fs.writeFileSync(path.join(traced, "index.cjs"), "require('./missing-native-binding.cjs')");
		const scope = path.join(root, ".next", "node_modules", "@remotion");
		fs.mkdirSync(scope, { recursive: true });
		fs.symlinkSync(traced, path.join(scope, `${name}-buildhash`), process.platform === "win32" ? "junction" : "dir");
	}
	return root;
}

test("compiled aliases use complete dependencies, not the broken traced tree", (t) => {
	const root = fixture(t);
	const compiled = createRequire(path.join(root, ".next", "package.json"));
	// Match the real build/start process boundary; Node caches symlink resolution
	// inside one process, so exercise the broken installation in a child.
	const before = spawnSync(process.execPath, ["-e", "require('@remotion/bundler-buildhash')"], { cwd: path.join(root, ".next"), encoding: "utf8" });
	assert.notEqual(before.status, 0);
	assert.match(before.stderr, /missing-native-binding/);
	assert.equal(linkRemotionRuntime(root).length, 2);
	assert.equal(compiled("@remotion/bundler-buildhash").complete, true);
	assert.equal(compiled("@remotion/renderer-buildhash").complete, true);
});

test("does not link an external alias to a different package version", (t) => {
	const root = fixture(t, { mismatch: true });
	assert.throws(() => linkRemotionRuntime(root), /Versões divergentes/);
});
