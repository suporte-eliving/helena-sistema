import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { findExecutable, spawnSafe } from "./spawn-safe.mjs";

export const MAX_EXPORT_BYTES = 500 * 1024 * 1024;
const active = (globalThis[Symbol.for("ai-edita.export-audio.active")] ??= new Map());

export class ExportNormalizationError extends Error {
	constructor(message, status = 400) { super(message); this.status = status; }
}

async function normalizeFileToAac(filePath, signal, normalizeVideo = false) {
	let ffmpeg = findExecutable("ffmpeg");
	if (!ffmpeg) {
		// Portable Windows installs already include Remotion's FFmpeg even when
		// the operating system PATH has no separately installed executable.
		try {
			const { RenderInternals } = await import("@remotion/renderer");
			const bundled = RenderInternals.getExecutablePath({
				type: "ffmpeg", indent: false, logLevel: "error", binariesDirectory: null,
			});
			await fs.access(bundled);
			ffmpeg = bundled;
		} catch { /* The explicit unavailable message below applies to both sources. */ }
	}
	if (!ffmpeg) throw new ExportNormalizationError("FFmpeg indisponível para preparar o áudio AAC. Instale o FFmpeg no servidor ou exporte em WebM.", 503);
	if (signal?.aborted) throw new ExportNormalizationError("Exportação cancelada.");
	const temporary = `${filePath}.aac-${randomUUID()}.mp4`;
	try {
		await new Promise((resolve, reject) => {
			const child = spawnSafe(ffmpeg, [
				"-nostdin", "-y", "-v", "error", "-protocol_whitelist", "file,pipe", "-f", "mov", "-i", filePath,
				"-map", "0:v:0", "-map", "0:a:0?",
				...(normalizeVideo ? ["-r", "30", "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p"] : ["-c:v", "copy"]),
				"-c:a", "aac", "-ar", "48000", "-ac", "2",
				"-b:a", "96k", "-use_editlist", "0", "-movflags", "+faststart", temporary,
			], { stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
			let aborted = false;
			let timedOut = false;
			const abort = () => { aborted = true; child.kill("SIGKILL"); };
			const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 90_000);
			signal?.addEventListener("abort", abort, { once: true });
			if (signal?.aborted) abort();
			const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
			child.once("error", () => { cleanup(); reject(new ExportNormalizationError("Não foi possível iniciar a preparação do áudio AAC.", 503)); });
			child.once("close", (code) => {
				cleanup();
				if (aborted) reject(new ExportNormalizationError("Exportação cancelada."));
				else if (timedOut) reject(new ExportNormalizationError("A preparação do áudio excedeu o prazo. Tente novamente ou exporte em WebM.", 504));
				else if (code !== 0) reject(new ExportNormalizationError("Não foi possível converter o áudio do MP4 para AAC. Confira o arquivo e tente novamente."));
				else resolve();
			});
		});
		const stat = await fs.stat(temporary);
		if (stat.size < 32 || stat.size > MAX_EXPORT_BYTES) throw new ExportNormalizationError("Limite: 500 MB por vídeo.", 413);
		await fs.rename(temporary, filePath);
	} finally {
		await fs.unlink(temporary).catch(() => {});
	}
}

// Agenda preserves its previous boolean recovery contract, sharing the exact
// same conversion used before browser downloads. Video packets are copied.
export async function remuxExportAudioToReelsAac(filePath, { normalizeVideo = false } = {}) {
	try { await normalizeFileToAac(filePath, undefined, normalizeVideo); return true; } catch { return false; }
}

export async function normalizeExportRequest(request, { root, convert = normalizeFileToAac, maxBytes = MAX_EXPORT_BYTES }) {
	if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "video/mp4") {
		throw new ExportNormalizationError("Envie um vídeo MP4.", 415);
	}
	if (Number(request.headers.get("content-length") || 0) > maxBytes) {
		throw new ExportNormalizationError("Limite: 500 MB por vídeo.", 413);
	}
	if ((active.get(root) || 0) >= 2) throw new ExportNormalizationError("Há duas exportações preparando áudio. Aguarde e tente novamente.", 429);
	active.set(root, (active.get(root) || 0) + 1);
	let directory;
	try {
		const temporaryRoot = path.join(root, "temporary-exports");
		await fs.mkdir(temporaryRoot, { recursive: true });
		directory = await fs.mkdtemp(path.join(temporaryRoot, "audio-"));
		const file = path.join(directory, "export.mp4");
		const handle = await fs.open(file, "wx");
		const reader = request.body?.getReader();
		let bytes = 0;
		try {
			if (!reader) throw new ExportNormalizationError("Arquivo vazio.");
			while (true) {
				if (request.signal.aborted) throw new ExportNormalizationError("Exportação cancelada.");
				const { done, value } = await reader.read();
				if (done) break;
				bytes += value.byteLength;
				if (bytes > maxBytes) throw new ExportNormalizationError("Limite: 500 MB por vídeo.", 413);
				await handle.writeFile(value);
			}
		} finally {
			await reader?.cancel().catch(() => {});
			await handle.close();
		}
		if (bytes < 32) throw new ExportNormalizationError("Arquivo MP4 inválido.");
		await convert(file, request.signal);
		const result = await fs.readFile(file);
		if (result.length < 32 || result.length > maxBytes) throw new ExportNormalizationError("MP4 preparado inválido ou maior que 500 MB.");
		// Copy into an owned typed array before the directory is removed. No asset,
		// project, publication or persistent job is created by this operation.
		return new Uint8Array(result);
	} finally {
		if (directory) await fs.rm(directory, { recursive: true, force: true });
		const count = (active.get(root) || 1) - 1;
		if (count) active.set(root, count); else active.delete(root);
	}
}
