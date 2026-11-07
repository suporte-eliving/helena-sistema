import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import ts from "typescript";

const adapterUrl = new URL("../src/services/storage/http-adapter.ts", import.meta.url);
const hooks = registerHooks({
	resolve(specifier, context, nextResolve) {
		const target = specifier === "@/lib/estudio-path"
			? new URL("../src/lib/estudio-path.ts", import.meta.url).href
			: specifier;
		return nextResolve(target, context);
	},
	load(url, context, nextLoad) {
		if (url !== adapterUrl.href) return nextLoad(url, context);
		const source = readFileSync(adapterUrl, "utf8");
		return {
			format: "module",
			shortCircuit: true,
			source: ts.transpileModule(source, {
				compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
			}).outputText,
		};
	},
});
const { HttpFileStorageAdapter, HttpJsonStorageAdapter } = await import(adapterUrl.href);
hooks.deregister();

const adapters = [
	["project document", new HttpJsonStorageAdapter({ collection: "projects" })],
	["media file", new HttpFileStorageAdapter("project-id")],
];

for (const [description, adapter] of adapters) {
	test(`${description}: only a marked 404 is a missing item`, async (t) => {
		const fetch = t.mock.method(globalThis, "fetch");
		fetch.mock.mockImplementationOnce(async () => new Response(null, {
			status: 404,
			headers: { "X-AI-Edita-Item": "missing" },
		}));
		assert.equal(await adapter.get("missing-key"), null);

		const backendMessage = "Armazenamento local indisponível.";
		for (const error of [backendMessage, { message: backendMessage }]) {
			fetch.mock.mockImplementationOnce(async () => Response.json({ error }, { status: 404 }));
			await assert.rejects(adapter.get("existing-key"), { message: backendMessage });
		}

		fetch.mock.mockImplementationOnce(async () => new Response("Not Found", {
			status: 404,
		}));
		await assert.rejects(adapter.get("existing-key"), {
			message: "Falha no armazenamento local (HTTP 404).",
		});
	});
}
