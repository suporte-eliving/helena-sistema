// @vitest-environment node
import { describe, it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { normalizeExportRequest } from "../../estudio/apps/web/src/operations/export-audio.mjs";

async function isolated(run) {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "aac-normalization-test-"));
	try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); }
}
const request = (body, headers = {}) => new Request("http://localhost/api/workspace/normalize-export-audio", { method: "POST", headers: { "content-type": "video/mp4", ...headers }, body });

describe("Normalização efêmera do áudio exportado", () => {
	it("devolve o arquivo convertido e remove os temporários sem criar assets", async () => isolated(async (root) => {
		const result = await normalizeExportRequest(request(new Uint8Array(64).fill(1)), { root, convert: async (file) => fs.writeFile(file, new Uint8Array(64).fill(2)) });
		expect([...result]).toEqual([...new Uint8Array(64).fill(2)]);
		expect(await fs.readdir(path.join(root, "temporary-exports"))).toEqual([]);
		expect(await fs.readdir(root)).toEqual(["temporary-exports"]);
	}));
	it("remove o upload parcial quando excede o limite durante leitura", async () => isolated(async (root) => {
		await expect(normalizeExportRequest(request(new Uint8Array(65)), { root, maxBytes: 64 })).rejects.toMatchObject({ status: 413 });
		expect(await fs.readdir(path.join(root, "temporary-exports"))).toEqual([]);
	}));
	it("remove temporários se a conversão falha", async () => isolated(async (root) => {
		await expect(normalizeExportRequest(request(new Uint8Array(64)), { root, convert: async () => { throw new Error("converter failed"); } })).rejects.toThrow("converter failed");
		expect(await fs.readdir(path.join(root, "temporary-exports"))).toEqual([]);
	}));
	it("recusa tipo e tamanho declarados antes de gravar dados", async () => isolated(async (root) => {
		await expect(normalizeExportRequest(request(new Uint8Array(64), { "content-type": "text/plain" }), { root })).rejects.toMatchObject({ status: 415 });
		await expect(normalizeExportRequest(request(new Uint8Array(64), { "content-length": "501" }), { root, maxBytes: 500 })).rejects.toMatchObject({ status: 413 });
		expect(await fs.readdir(root)).toEqual([]);
	}));
});
