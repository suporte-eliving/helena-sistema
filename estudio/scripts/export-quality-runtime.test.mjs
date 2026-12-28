import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { validateExportFile } from "../apps/web/src/operations/export-quality.mjs";
import { findExecutable } from "../apps/web/src/operations/spawn-safe.mjs";

const require = createRequire(new URL("../apps/web/package.json", import.meta.url));

// PNG sintético, 96 × 64, com um retângulo sobre fundo azul. Não depende de rede ou Chromium.
const quadro = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAGAAAABACAIAAABqVuVZAAAAiElEQVR4nO3QQQ2AMAAEwWrgjwCsYAbZ2KgDEnjQfUyyAu5mbMeph8byBfEAAQIECFA4QIAAAQIUDhAgQIAAhQMECNDfQPe1f2j5E0CAkgECBAgQoHCAAAECBCgcIECAAAEKBwgQIECAwgF6DyRAgAABqgQIECBAgMIBAgQIEKBwgAABAgQo3ASBvwpzmMoNuAAAAABJRU5ErkJggg==",
	"base64",
);

for (const hasAudio of [false, true]) {
	test("FFmpeg do Remotion decodifica o MP4 completo " + (hasAudio ? "com áudio" : "sem áudio"), async (t) => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "estudio-qualidade-"));
		const anterior = process.env.PATH;
		t.after(async () => {
			if (anterior === undefined) delete process.env.PATH;
			else process.env.PATH = anterior;
			await fs.rm(dir, { recursive: true, force: true });
		});
		// Sem uma instalação global no PATH, o próprio verificador escolhe o pacote.
		process.env.PATH = "";
		assert.equal(findExecutable("ffmpeg"), "");
		assert.equal(findExecutable("ffprobe"), "");
		const { RenderInternals } = require("@remotion/renderer");
		const ffmpeg = RenderInternals.getExecutablePath({ type: "ffmpeg", indent: false, logLevel: "error", binariesDirectory: null });
		const file = path.join(dir, "sintetico.mp4");
		for (let i = 0; i < 4; i++) await fs.writeFile(path.join(dir, "f" + i + ".png"), quadro);
		execFileSync(ffmpeg, [
			"-nostdin", "-v", "error", "-framerate", "4", "-i", "f%d.png",
			...(hasAudio ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1"] : []),
			"-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", ...(hasAudio ? ["-c:a", "aac"] : ["-an"]), file,
		], { cwd: dir, timeout: 30_000, windowsHide: true });
		const expected = { width: 96, height: 64, fps: 4, duration: 1, hasAudio };
		const receipt = await validateExportFile(file, { expected });
		assert.equal(receipt.status, "technical_pass");
		assert.equal(receipt.decodedEntireFile, true);
		assert.equal(receipt.facts.videoCodec, "h264");
		assert.equal(receipt.facts.hasAudio, hasAudio);
		assert.equal(receipt.facts.audioCodec, hasAudio ? "aac" : null);
		assert.equal(receipt.sha256, createHash("sha256").update(await fs.readFile(file)).digest("hex"));
		await assert.rejects(validateExportFile(file, { expected: { ...expected, width: 192 } }), /width/);
		if (!hasAudio) await assert.rejects(validateExportFile(file, { expected: { ...expected, hasAudio: true } }), /áudio/);
	});
}
