import { validateExportFile } from "@/operations/export-quality.mjs";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { requireLocalRequest } from "@/integrations/server";
import { workspaceError } from "@/operations/http";
import {
	dataRoot,
	changeWorkspace,
	readWorkspace,
} from "@/operations/store.mjs";
import { probeMedia } from "@/operations/probe.mjs";
import { remuxExportAudioToReelsAac } from "@/operations/export-audio.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
export async function POST(request: Request) {
	let file: string | undefined;
	let preserveRejectedExport = false;
	try {
		requireLocalRequest({ request, browser: true });
		const requestedKind = request.headers.get("x-ai-kind");
		const kind = requestedKind === "export" || requestedKind === "brand" ? requestedKind : "source";
		const mimeType = request.headers.get("content-type") || "";
		if (kind === "brand") {
			if (mimeType !== "image/png") throw new Error("Envie a logo oficial em PNG.");
			const maxBytes = 2 * 1024 * 1024;
			const reader = request.body?.getReader();
			if (!reader) throw new Error("Imagem vazia.");
			const chunks: Uint8Array[] = [];
			let size = 0;
			try {
				while (true) {
					const chunk = await reader.read();
					if (chunk.done) break;
					size += chunk.value.byteLength;
					if (size > maxBytes) {
						await reader.cancel();
						throw new Error("A logo deve ter no máximo 2 MB.");
					}
					chunks.push(chunk.value);
				}
			} finally {
				reader.releaseLock();
			}
			const bytes = Buffer.concat(chunks);
			if (bytes.length < 33 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
				bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR")
				throw new Error("Arquivo PNG inválido.");
			const width = bytes.readUInt32BE(16);
			const height = bytes.readUInt32BE(20);
			if (!width || !height || width > 4096 || height > 4096)
				throw new Error("A logo deve ter dimensões de até 4096×4096.");
			const id = randomUUID();
			const name = path.basename(decodeURIComponent(request.headers.get("x-ai-filename") || "logo-oficial.png"))
				.replace(/[\r\n]/g, "").slice(0, 180);
			const directory = path.join(dataRoot(), "media");
			fs.mkdirSync(directory, { recursive: true });
			file = path.join(directory, id + ".png");
			await fs.promises.writeFile(file, bytes, { flag: "wx", mode: 0o600 });
			const asset = {
				id, name, kind, mimeType, bytes: bytes.length, createdAt: new Date().toISOString(),
				media: { duration: 0, width, height, codec: "png", hasAudio: false },
			};
			const savedFile = file;
			changeWorkspace((state: { assets: Array<typeof asset & { file: string }> }) => {
				state.assets.push({ ...asset, file: savedFile });
			});
			return Response.json(asset, { headers: { "Cache-Control": "no-store" } });
		}
		if (!["video/mp4", "video/quicktime", "video/webm"].includes(mimeType))
			throw new Error("Envie MP4, MOV ou WebM.");
		if (kind === "export" && mimeType !== "video/mp4")
			throw new Error("Exporte em MP4 para publicar.");
		const max = 500 * 1024 * 1024;
		if (Number(request.headers.get("content-length")) > max)
			throw new Error("Limite: 500 MB por vídeo.");
		const id = randomUUID();
		const name = path
			.basename(
				decodeURIComponent(request.headers.get("x-ai-filename") || "video.mp4"),
			)
			.replace(/[\r\n]/g, "")
			.slice(0, 180);
		const projectId = request.headers.get("x-ai-project") || undefined;
		if (projectId && !/^[a-f0-9-]{36}$/.test(projectId))
			throw new Error("Projeto inválido.");
		const directory = path.join(dataRoot(), "media");
		fs.mkdirSync(directory, { recursive: true });
		file = path.join(
			directory,
			id +
				(mimeType === "video/quicktime"
					? ".mov"
					: mimeType === "video/webm"
						? ".webm"
						: ".mp4"),
		);
		const handle = await fs.promises.open(file, "wx");
		let bytes = 0;
		try {
			const reader = request.body?.getReader();
			if (!reader) throw new Error("Arquivo vazio.");
			while (true) {
				const chunk = await reader.read();
				if (chunk.done) break;
				bytes += chunk.value.byteLength;
				if (bytes > max) {
					await reader.cancel();
					throw new Error("Limite: 500 MB por vídeo.");
				}
				await handle.writeFile(chunk.value);
			}
		} finally {
			await handle.close();
		}
		if (bytes < 32) throw new Error("Arquivo de vídeo inválido.");
		preserveRejectedExport = kind === "export";
		let media: Awaited<ReturnType<typeof probeMedia>>;
		try {
			media = await probeMedia(file, kind);
		} catch (probeErr) {
			// Re-encode video only for a confirmed frame-rate failure. Keep valid
			// video packets intact for audio-only repairs; always validate again.
			const normalizeVideo = probeErr instanceof Error && probeErr.message.includes("taxa de quadros");
			if (kind === "export" && (await remuxExportAudioToReelsAac(file, { normalizeVideo }))) {
				bytes = (await fs.promises.stat(file)).size;
				media = await probeMedia(file, kind);
			} else {
				throw probeErr;
			}
		}
		const qualityReport = kind === "export" ? await validateExportFile(file, { signal: request.signal }) : undefined;
		const asset = {
			...(qualityReport ? { qualityReport } : {}),
			id,
			name,
			kind,
			mimeType,
			bytes,
			projectId,
			file,
			createdAt: new Date().toISOString(),
			media,
		};
		changeWorkspace((state: { assets: Array<typeof asset> }) =>
			state.assets.push(asset),
		);
		const { file: _file, ...safe } = asset;
		return Response.json(safe, { headers: { "Cache-Control": "no-store" } });
	} catch (error) {
		if (file && preserveRejectedExport) {
			// Tenant-private quarantine: never publish or register rejected media.
			// Keep only the newest three attempts to bound recovery disk usage.
			try {
				const directory = path.join(dataRoot(), "rejected-exports");
				await fs.promises.mkdir(directory, { recursive: true });
				const recoveryId = path.basename(file);
				await fs.promises.rename(file, path.join(directory, recoveryId));
				file = undefined;
				const entries = await Promise.all((await fs.promises.readdir(directory)).filter((name) => /^[a-f0-9-]{36}\.mp4$/.test(name)).map(async (name) => ({ name, time: (await fs.promises.stat(path.join(directory, name))).mtimeMs })));
				for (const entry of entries.sort((a, b) => b.time - a.time).slice(3)) await fs.promises.unlink(path.join(directory, entry.name)).catch(() => {});
				return workspaceError(new Error(`${error instanceof Error ? error.message : "Falha na exportação."} A timeline está preservada. Abra a timeline e exporte novamente, sem reiniciar a edição por IA. Arquivo retido para recuperação: ${recoveryId}`));
			} catch { /* Retain the original error if recovery storage is unavailable. */ }
		}
		if (file) await fs.promises.unlink(file).catch(() => {});
		return workspaceError(error);
	}
}
function resolveAssetContentType(asset: {
	mimeType?: string;
	file?: string;
	name?: string;
}): string {
	const rawMime = (asset.mimeType || "").split(";")[0]?.trim().toLowerCase();
	const ext = path
		.extname(asset.file || asset.name || "")
		.trim()
		.toLowerCase();
	if (rawMime === "audio/mpeg" || rawMime === "audio/mp3" || ext === ".mp3") {
		return "audio/mpeg";
	}
	if (rawMime === "audio/wav" || rawMime === "audio/x-wav" || ext === ".wav") {
		return "audio/wav";
	}
	if (rawMime === "video/quicktime" || ext === ".mov") {
		return "video/quicktime";
	}
	if (rawMime === "video/webm" || ext === ".webm") {
		return "video/webm";
	}
	return asset.mimeType || "video/mp4";
}

export async function GET(request: Request) {
	try {
		requireLocalRequest({ request, browser: false });
		const id = new URL(request.url).searchParams.get("id");
		const asset = readWorkspace().assets.find(
			(a: { id: string }) => a.id === id,
		);
		if (!asset || !fs.existsSync(asset.file))
			return new Response("Arquivo não encontrado", { status: 404 });
		const contentType = resolveAssetContentType(asset);
		const range = request.headers.get("range");
		const match = range && /^bytes=(\d+)-(\d*)$/.exec(range);
		const start = match ? Number(match[1]) : 0;
		const end =
			match && match[2]
				? Math.min(Number(match[2]), asset.bytes - 1)
				: asset.bytes - 1;
		if ((range && !match) || start > end || start >= asset.bytes)
			return new Response(null, {
				status: 416,
				headers: { "Content-Range": "bytes */" + asset.bytes },
			});
		const iterator = fs
			.createReadStream(asset.file, { start, end })
			[Symbol.asyncIterator]();
		const stream = new ReadableStream<Uint8Array>({
			async pull(controller) {
				const next = await iterator.next();
				if (next.done) controller.close();
				else if (Buffer.isBuffer(next.value)) controller.enqueue(next.value);
				else controller.error(new Error("Falha ao ler mídia."));
			},
			async cancel() {
				await iterator.return?.();
			},
		});
		return new Response(stream, {
			status: match ? 206 : 200,
			headers: {
				"Content-Type": contentType,
				"Content-Length": String(end - start + 1),
				"Accept-Ranges": "bytes",
				...(match
					? {
							"Content-Range": "bytes " + start + "-" + end + "/" + asset.bytes,
						}
					: {}),
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
				"Content-Disposition":
					"inline; filename*=UTF-8''" + encodeURIComponent(asset.name),
			},
		});
	} catch (error) {
		return workspaceError(error);
	}
}
