import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { findExecutable, spawnSafe } from "./spawn-safe.mjs";
import { inspectExportFile } from "./export-quality.mjs";

export const MAX_EXPORT_BYTES = 500 * 1024 * 1024;
const active = (globalThis[Symbol.for("ai-edita.export-audio.active")] ??= new Map());

export class ExportNormalizationError extends Error {
	constructor(message, status = 400) { super(message); this.status = status; }
}

export function canCopyExportAudio(probe) {
	const audio = probe.streams?.find((stream) => stream.codec_type === "audio");
	return Boolean(audio && audio.codec_name === "aac" && Number(audio.sample_rate) === 48_000 &&
		[1, 2].includes(Number(audio.channels)) && Number(audio.bit_rate) > 0 && Number(audio.bit_rate) <= 128_000);
}

async function mediaBinary(type) {
	let binary = findExecutable(type);
	if (!binary) {
		// Portable Windows installs already include Remotion's FFmpeg even when
		// the operating system PATH has no separately installed executable.
		try {
			const { RenderInternals } = await import("@remotion/renderer");
			const bundled = RenderInternals.getExecutablePath({
				type, indent: false, logLevel: "error", binariesDirectory: null,
			});
			await fs.access(bundled);
			binary = bundled;
		} catch { /* The explicit unavailable message below applies to both sources. */ }
	}
	if (!binary) throw new ExportNormalizationError(`${type} indisponível para preparar o áudio AAC. Instale o FFmpeg no servidor ou exporte em WebM.`, 503);
	return binary;
}

function mediaCommand(binary, args, signal) {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(new ExportNormalizationError("Exportação cancelada."));
		const child = spawnSafe(binary, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
		let output = "", diagnostic = "", aborted = false, timedOut = false;
		child.stdout.on("data", (data) => { output = (output + data).slice(-1_000_000); });
		child.stderr.on("data", (data) => { diagnostic = (diagnostic + data).slice(-4000); });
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
			else if (code !== 0) {
				const error = new ExportNormalizationError("Não foi possível preparar o MP4 sem alterar o sincronismo. Exporte novamente a timeline.");
				// Diagnostics stay separate from the product message and never contain
				// bearer credentials or signed media URLs.
				error.diagnostic = diagnostic.replace(/https?:\/\/[^\s"']+/gi, "[URL]").replace(/sk-[A-Za-z0-9_-]+|Bearer\s+\S+/gi, "[CREDENTIAL]");
				reject(error);
			}
			else resolve(output);
		});
	});
}

// Only complete packets explicitly marked as decoder priming may be omitted.
// No fixed 1024/2048-sample trim: partial/ambiguous skips require a new export.
export function aacPrerollPackets(probe) {
	const audio = probe.streams?.find((stream) => stream.codec_type === "audio");
	if (!audio) return 0;
	const [numerator, denominator] = String(audio.time_base || "").split("/").map(Number);
	const rate = Number(audio.sample_rate);
	const packets = probe.packets || [];
	if (!(rate > 0) || !(numerator > 0) || !(denominator > 0) || !packets.length) throw new ExportNormalizationError("Metadados de início do áudio incompletos. Exporte novamente a timeline.");
	let remaining = 0, count = 0;
	for (const packet of packets) {
		if (!Number.isFinite(Number(packet.pts_time)) || !(Number(packet.duration) > 0)) throw new ExportNormalizationError("Metadados dos pacotes de áudio inválidos. Exporte novamente a timeline.");
		const skip = packet.side_data_list?.find((side) => side.side_data_type === "Skip Samples")?.skip_samples;
		if (skip !== undefined && Number(skip) > 0) remaining = Math.max(remaining, Number(skip));
		if (!remaining) {
			if (Number(packet.pts_time) < Number(audio.start_time || 0) - 1 / rate) throw new ExportNormalizationError("O áudio contém preroll sem metadados suficientes. Exporte novamente a timeline para preservar o sincronismo.");
			return count;
		}
		const samples = Number(packet.duration) * numerator / denominator * rate;
		if (!(samples > 0) || !Number.isInteger(samples) || remaining < samples) throw new ExportNormalizationError("O áudio contém descarte parcial de amostras. Exporte novamente a timeline; nenhuma compensação fixa foi aplicada.");
		remaining -= samples;
		count++;
	}
	if (remaining || (count && count === packets.length)) throw new ExportNormalizationError("Não foi possível confirmar o início audível. Exporte novamente a timeline.");
	return count;
}

export async function normalizeFileToAac(filePath, signal, normalizeVideo = false) {
	const ffmpeg = await mediaBinary("ffmpeg");
	if (signal?.aborted) throw new ExportNormalizationError("Exportação cancelada.");
	// Remux compatible AAC instead of repeatedly re-encoding it and introducing
	// another encoder delay. Do not subtract a fixed number of audio samples.
	const original = await inspectExportFile(filePath, { signal });
	const copyAudio = canCopyExportAudio(original);
	const hasAudio = original.streams?.some((stream) => stream.codec_type === "audio");
	const temporary = `${filePath}.aac-${randomUUID()}.mp4`;
	const encoded = `${temporary}.encoded.mp4`;
	try {
		let input = filePath;
		// Encode only incompatible audio/video first, preserving encoder priming in
		// an intermediate edit list so the final remux can inspect its actual skip.
		if ((hasAudio && !copyAudio) || normalizeVideo) {
			await mediaCommand(ffmpeg, [
				"-nostdin", "-y", "-v", "error", "-protocol_whitelist", "file,pipe", "-f", "mov", "-i", input,
				"-map", "0:v:0", "-map", "0:a:0?",
				...(normalizeVideo ? ["-r", "30", "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p"] : ["-c:v", "copy"]),
				...(copyAudio ? ["-c:a", "copy"] : ["-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "96k"]),
				"-use_editlist", "1", "-movflags", "+faststart", encoded,
			], signal);
			input = encoded;
		}
		const packetProbe = JSON.parse(await mediaCommand(await mediaBinary("ffprobe"), ["-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "a:0", "-read_intervals", "%+#32", "-show_packets", "-show_streams", "-of", "json", input], signal));
		if (hasAudio && !packetProbe.streams?.some((stream) => stream.codec_type === "audio")) throw new ExportNormalizationError("O fluxo de áudio esperado não foi encontrado. O arquivo original foi preservado.");
		const primingPackets = aacPrerollPackets(packetProbe);
		await mediaCommand(ffmpeg, [
			"-nostdin", "-y", "-v", "error", "-copyts", "-protocol_whitelist", "file,pipe", "-f", "mov", "-i", input,
			"-map", "0:v:0", "-map", "0:a:0?", "-c", "copy",
			// amount=0 leaves every retained byte unchanged; n counts packets from 0.
			...(primingPackets ? ["-bsf:a", `noise=amount=0:drop='lt(n,${primingPackets})'`] : []),
			"-avoid_negative_ts", "disabled", "-use_editlist", "0", "-movflags", "+faststart+negative_cts_offsets", temporary,
		], signal);
		const stat = await fs.stat(temporary);
		if (stat.size < 32 || stat.size > MAX_EXPORT_BYTES) throw new ExportNormalizationError("Limite: 500 MB por vídeo.", 413);
		const after = await inspectExportFile(temporary, { signal });
		for (const type of ["video", "audio"]) {
			const beforeStream = original.streams?.find((stream) => stream.codec_type === type);
			const afterStream = after.streams?.find((stream) => stream.codec_type === type);
			if (!beforeStream) continue;
			const times = [beforeStream.start_time, beforeStream.duration, afterStream?.start_time, afterStream?.duration].map((value) => value == null ? NaN : Number(value));
			if (!afterStream || !times.every(Number.isFinite) || Math.abs(times[2] - times[0]) > 0.001 || Math.abs(times[3] - times[1]) > 0.06) throw new ExportNormalizationError("A conversão alterou ou não comprovou o tempo das faixas. Exporte novamente a timeline; o arquivo original foi preservado.");
		}
		await fs.rename(temporary, filePath);
	} finally {
		await fs.unlink(temporary).catch(() => {});
		await fs.unlink(encoded).catch(() => {});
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
