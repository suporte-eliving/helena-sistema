import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { inferMediaTypeAndExt, startMultiMediaHost } from "./media-host.mjs";
import { findExecutable, spawnSafe } from "./spawn-safe.mjs";
import { repoRoot } from "./store.mjs";
import {
	detectRemoteMediaMagicBytes,
	verifySingleRemoteMediaUrl,
} from "./hermes-runtime-diagnostics.mjs";

const PICSART_UPLOAD_ENDPOINT = "https://upload.picsart.com/v2/files";
const PICSART_MAX_RAW_BYTES = 98 * 1024 * 1024;
const PICSART_UPLOAD_TIMEOUT_MS = 180_000;
const DEFAULT_UPLOAD_CONCURRENCY = 3;
const DEFAULT_MAX_UPLOAD_ATTEMPTS = 3;
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSCODE_TRIGGER_STATUSES = new Set([400, 415, 422]);

function defaultWait(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeUploadFileName(rawName, fallbackExt) {
	const ext = String(fallbackExt || ".mp4").toLowerCase();
	const baseCandidate = String(rawName || "")
		.trim()
		.replace(/[^\w.\-]+/g, "_")
		.replace(/^_+/, "");
	if (!baseCandidate) {
		return `media${ext}`;
	}
	return baseCandidate.toLowerCase().endsWith(ext)
		? baseCandidate
		: `${path.basename(baseCandidate, path.extname(baseCandidate)) || "media"}${ext}`;
}

export function inferMediaKindFromMimeOrExt(mimeType = "", extOrPath = "") {
	const cleanMime = String(mimeType || "")
		.split(";")[0]
		.trim()
		.toLowerCase();
	const cleanExt = String(
		extOrPath.startsWith(".") ? extOrPath : path.extname(extOrPath || ""),
	)
		.trim()
		.toLowerCase();
	if (
		cleanMime.startsWith("audio/") ||
		[".mp3", ".wav", ".m4a", ".ogg", ".aac"].includes(cleanExt)
	) {
		return "audio";
	}
	if (
		cleanMime.startsWith("image/") ||
		[".png", ".jpg", ".jpeg", ".webp"].includes(cleanExt)
	) {
		return "image";
	}
	return "video";
}

export async function sniffLocalMediaFile(filePath, explicitMimeType, explicitExt) {
	const inferred = inferMediaTypeAndExt(filePath, explicitMimeType, explicitExt);
	let header = Buffer.alloc(0);
	try {
		const handle = await fs.promises.open(filePath, "r");
		try {
			const buf = Buffer.alloc(32);
			const { bytesRead } = await handle.read(buf, 0, 32, 0);
			header = buf.subarray(0, bytesRead);
		} finally {
			await handle.close();
		}
	} catch {
		return {
			...inferred,
			kind: inferMediaKindFromMimeOrExt(inferred.mimeType, inferred.ext),
			hasRecognizedMagic: false,
		};
	}

	if (header.length >= 12) {
		const boxType = header.subarray(4, 8).toString("ascii");
		const majorBrand = header.subarray(8, 12).toString("ascii");
		if (boxType === "ftyp") {
			if (majorBrand === "qt  " || inferred.ext === ".mov") {
				return {
					mimeType: "video/quicktime",
					ext: ".mov",
					kind: "video",
					hasRecognizedMagic: true,
				};
			}
			if (inferred.mimeType.startsWith("audio/") || inferred.ext === ".m4a") {
				return {
					mimeType: "audio/mp4",
					ext: ".m4a",
					kind: "audio",
					hasRecognizedMagic: true,
				};
			}
			return {
				mimeType: "video/mp4",
				ext: ".mp4",
				kind: "video",
				hasRecognizedMagic: true,
			};
		}
		if (
			header[0] === 0x1a &&
			header[1] === 0x45 &&
			header[2] === 0xdf &&
			header[3] === 0xa3
		) {
			return {
				mimeType: "video/webm",
				ext: ".webm",
				kind: "video",
				hasRecognizedMagic: true,
			};
		}
		const riffTag = header.subarray(0, 4).toString("ascii");
		const riffKind = header.subarray(8, 12).toString("ascii");
		if (riffTag === "RIFF" && riffKind === "WAVE") {
			return {
				mimeType: "audio/wav",
				ext: ".wav",
				kind: "audio",
				hasRecognizedMagic: true,
			};
		}
		if (riffTag === "RIFF" && riffKind === "WEBP") {
			return {
				mimeType: "image/webp",
				ext: ".webp",
				kind: "image",
				hasRecognizedMagic: true,
			};
		}
	}

	if (
		header.length >= 8 &&
		header[0] === 0x89 &&
		header[1] === 0x50 &&
		header[2] === 0x4e &&
		header[3] === 0x47
	) {
		return {
			mimeType: "image/png",
			ext: ".png",
			kind: "image",
			hasRecognizedMagic: true,
		};
	}
	if (
		header.length >= 3 &&
		header[0] === 0xff &&
		header[1] === 0xd8 &&
		header[2] === 0xff
	) {
		return {
			mimeType: "image/jpeg",
			ext: inferred.ext === ".jpeg" ? ".jpeg" : ".jpg",
			kind: "image",
			hasRecognizedMagic: true,
		};
	}
	if (
		header.length >= 3 &&
		(header.subarray(0, 3).toString("ascii") === "ID3" ||
			(header[0] === 0xff && (header[1] & 0xe0) === 0xe0))
	) {
		return {
			mimeType: "audio/mpeg",
			ext: ".mp3",
			kind: "audio",
			hasRecognizedMagic: true,
		};
	}

	const kind = inferMediaKindFromMimeOrExt(inferred.mimeType, inferred.ext);
	return {
		...inferred,
		kind,
		hasRecognizedMagic: detectRemoteMediaMagicBytes(header, kind),
	};
}

export function resolveHermesUploadFfmpegBinary({
	repoRootPath = repoRoot(),
	findExecutableImpl = findExecutable,
} = {}) {
	const fromPath = findExecutableImpl("ffmpeg");
	if (fromPath) return fromPath;
	const binName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
	const pnpmDirs = [
		path.join(repoRootPath, "node_modules", ".pnpm"),
		path.join(repoRootPath, "estudio", "node_modules", ".pnpm"),
		path.join(process.cwd(), "node_modules", ".pnpm"),
		path.join(process.cwd(), "estudio", "node_modules", ".pnpm"),
	];
	for (const pnpmDir of new Set(pnpmDirs)) {
		if (!fs.existsSync(pnpmDir)) continue;
		try {
			for (const entry of fs.readdirSync(pnpmDir)) {
				if (!entry.startsWith("@remotion+compositor-")) continue;
				const innerDir = path.join(pnpmDir, entry, "node_modules", "@remotion");
				if (!fs.existsSync(innerDir)) continue;
				for (const sub of fs.readdirSync(innerDir)) {
					const candidate = path.join(innerDir, sub, binName);
					if (fs.existsSync(candidate)) return candidate;
				}
			}
		} catch {
			// Ignora diretórios inacessíveis.
		}
	}
	return "";
}

export function transcodeVideoForPicsartUpload(
	inputPath,
	outputPath,
	{
		spawnImpl = spawnSafe,
		ffmpegBin = "",
		timeoutMs = 5 * 60_000,
	} = {},
) {
	const resolvedFfmpeg = ffmpegBin || resolveHermesUploadFfmpegBinary();
	if (!resolvedFfmpeg) {
		return Promise.reject(
			new Error(
				"FFmpeg não encontrado no servidor para normalizar o vídeo para MP4 antes do envio ao Hermes + Picsart.",
			),
		);
	}
	const scaleExpr =
		"scale='if(gt(iw,ih),trunc(min(1920,iw)/2)*2,trunc((iw*min(1920,ih)/ih)/2)*2)':'if(gt(iw,ih),trunc((ih*min(1920,iw)/iw)/2)*2,trunc(min(1920,ih)/2)*2)'";
	return new Promise((resolve, reject) => {
		const child = spawnImpl(
			resolvedFfmpeg,
			[
				"-y",
				"-i",
				inputPath,
				"-vf",
				scaleExpr,
				"-c:v",
				"libx264",
				"-crf",
				"23",
				"-preset",
				"veryfast",
				"-pix_fmt",
				"yuv420p",
				"-c:a",
				"aac",
				"-ar",
				"48000",
				"-b:a",
				"128k",
				"-movflags",
				"+faststart",
				outputPath,
			],
			{
				stdio: ["ignore", "ignore", "pipe"],
				windowsHide: true,
			},
		);
		let stderrTail = "";
		const timer = setTimeout(() => {
			child.kill?.();
			reject(
				new Error("Tempo limite excedido ao converter vídeo local para envio ao Picsart."),
			);
		}, timeoutMs);
		child.stderr?.on("data", (chunk) => {
			stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1500);
		});
		child.once("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			if (code === 0) {
				resolve(outputPath);
			} else {
				reject(
					new Error(
						`Falha ao normalizar vídeo para MP4 (código ${code}): ${stderrTail.trim().slice(-220)}`,
					),
				);
			}
		});
	});
}

async function postBlobToPicsartUploadEndpoint({
	filePath,
	mimeType,
	safeName,
	fetchImpl,
	timeoutMs,
	signal,
}) {
	const rawBlob =
		typeof fs.openAsBlob === "function"
			? await fs.openAsBlob(filePath, { type: mimeType })
			: null;
	const blob =
		rawBlob && rawBlob instanceof Blob
			? rawBlob
			: new Blob([await fs.promises.readFile(filePath)], {
					type: mimeType,
				});

	const fd = new FormData();
	fd.append("type", "picsart-mcp");
	fd.append("file", blob, safeName);

	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	const effectiveSignal = signal
		? AbortSignal.any([signal, timeoutSignal])
		: timeoutSignal;

	const response = await fetchImpl(PICSART_UPLOAD_ENDPOINT, {
		method: "POST",
		body: fd,
		signal: effectiveSignal,
	});
	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		const error = new Error(
			`Upload para nuvem Picsart recusado (HTTP ${response.status})${detail ? `: ${detail.slice(0, 180)}` : ""}`,
		);
		error.httpStatus = response.status;
		throw error;
	}
	const data = await response.json();
	const url = String(
		data?.response?.url ||
			data?.result?.url ||
			data?.data?.url ||
			data?.url ||
			"",
	).trim();
	if (!url.startsWith("https://")) {
		throw new Error(
			"A nuvem Picsart não retornou uma URL HTTPS válida para a mídia enviada.",
		);
	}
	return url;
}

export async function uploadSingleFileToHermesPicsart(
	rawItem,
	{
		fetchImpl = fetch,
		spawnImpl = spawnSafe,
		ffmpegBin = "",
		wait = defaultWait,
		maxAttempts = DEFAULT_MAX_UPLOAD_ATTEMPTS,
		timeoutMs = PICSART_UPLOAD_TIMEOUT_MS,
		verifyUploadedUrl = true,
		signal,
	} = {},
) {
	const item = typeof rawItem === "string" ? { filePath: rawItem } : rawItem;
	const filePath = String(item?.filePath || "").trim();
	if (!filePath || !fs.existsSync(filePath)) {
		throw new Error("Arquivo local de mídia não encontrado para envio ao Hermes + Picsart.");
	}
	const stat = await fs.promises.stat(filePath);
	if (!stat.isFile() || stat.size < 1) {
		throw new Error("Arquivo local inválido ou vazio para envio ao Hermes + Picsart.");
	}

	const sniffed = await sniffLocalMediaFile(
		filePath,
		item?.mimeType,
		item?.ext,
	);
	const tempFiles = [];
	const cleanup = async () => {
		const toRemove = tempFiles.splice(0);
		await Promise.allSettled(
			toRemove.map((target) => fs.promises.unlink(target)),
		);
	};

	let effectivePath = filePath;
	let effectiveMime = sniffed.mimeType;
	let effectiveExt = sniffed.ext;
	let effectiveKind = sniffed.kind;
	let alreadyTranscoded = false;

	const transcodeNow = async () => {
		const compactedPath = path.join(
			os.tmpdir(),
			`estudio-hermes-upload-${randomUUID()}.mp4`,
		);
		tempFiles.push(compactedPath);
		await transcodeVideoForPicsartUpload(filePath, compactedPath, {
			spawnImpl,
			ffmpegBin,
		});
		effectivePath = compactedPath;
		effectiveMime = "video/mp4";
		effectiveExt = ".mp4";
		effectiveKind = "video";
		alreadyTranscoded = true;
	};

	try {
		// Vídeos > 98 MB ou em containers WebM/MKV/AVI são convertidos preventivamente
		// para MP4 H.264 + AAC para aceitação imediata no Picsart Scene Engine.
		if (
			effectiveKind === "video" &&
			(stat.size > PICSART_MAX_RAW_BYTES ||
				[".webm", ".mkv", ".avi"].includes(effectiveExt))
		) {
			await transcodeNow();
		}

		let lastError = null;
		const totalAttempts = Math.max(1, Number(maxAttempts) || 1);

		for (let attempt = 1; attempt <= totalAttempts; attempt++) {
			if (signal?.aborted) {
				throw new Error("Execução cancelada pelo usuário.");
			}
			const safeName = sanitizeUploadFileName(
				item?.fileName || path.basename(filePath),
				effectiveExt,
			);
			try {
				const uploadedUrl = await postBlobToPicsartUploadEndpoint({
					filePath: effectivePath,
					mimeType: effectiveMime,
					safeName,
					fetchImpl,
					timeoutMs,
					signal,
				});
				if (verifyUploadedUrl) {
					await verifySingleRemoteMediaUrl(
						uploadedUrl,
						effectiveKind,
						fetchImpl,
					);
				}
				return {
					url: uploadedUrl,
					kind: effectiveKind,
					mimeType: effectiveMime,
					transcoded: alreadyTranscoded,
					cleanup,
				};
			} catch (err) {
				lastError = err;
				const status = Number(err?.httpStatus || 0);

				// Se a nuvem Picsart rejeitou o container/codec do vídeo (400/415/422)
				// e ainda não transcodificamos para MP4 H.264, convertemos e reenviamos.
				if (
					effectiveKind === "video" &&
					!alreadyTranscoded &&
					TRANSCODE_TRIGGER_STATUSES.has(status)
				) {
					try {
						await transcodeNow();
						continue;
					} catch {
						throw err;
					}
				}

				const isRetryable =
					status === 0 || RETRYABLE_HTTP_STATUSES.has(status);
				if (!isRetryable || attempt >= totalAttempts) {
					break;
				}
				await wait(350 * attempt);
			}
		}

		throw (
			lastError ||
			new Error("Não foi possível enviar o arquivo local para a nuvem Picsart.")
		);
	} catch (err) {
		await cleanup();
		throw err;
	}
}

async function mapWithConcurrency(items, concurrency, worker) {
	const results = new Array(items.length);
	let cursor = 0;
	const runners = Array.from(
		{ length: Math.min(Math.max(1, concurrency), items.length) },
		async () => {
			while (true) {
				const index = cursor++;
				if (index >= items.length) return;
				results[index] = await worker(items[index], index);
			}
		},
	);
	await Promise.all(runners);
	return results;
}

export async function deliverMediaBatchToHermesPicsart(
	files,
	{
		fetchImpl = fetch,
		spawnImpl = spawnSafe,
		ffmpegBin = "",
		wait = defaultWait,
		concurrency = DEFAULT_UPLOAD_CONCURRENCY,
		maxAttempts = DEFAULT_MAX_UPLOAD_ATTEMPTS,
		verifyUploadedUrl = true,
		fallbackHostFactory = startMultiMediaHost,
		allowHostFallback = true,
		signal,
	} = {},
) {
	if (!Array.isArray(files) || files.length === 0) {
		throw new Error(
			"Informe ao menos um arquivo de mídia para entregar ao Hermes + Picsart.",
		);
	}

	const normalizedItems = files.map((raw, index) => {
		const item = typeof raw === "string" ? { filePath: raw } : raw;
		const filePath = String(item?.filePath || "").trim();
		const ext = (
			item?.ext ||
			path.extname(filePath || item?.fileName || "") ||
			".mp4"
		).toLowerCase();
		const mimeType =
			item?.mimeType ||
			inferMediaTypeAndExt(filePath, item?.mimeType, ext).mimeType;
		return {
			filePath,
			mimeType,
			ext,
			kind: inferMediaKindFromMimeOrExt(mimeType, ext),
			fileName: item?.fileName || path.basename(filePath) || `midia-${index + 1}${ext}`,
		};
	});

	// Canal Primário: Push HTTP direto dos bytes locais para o CDN HTTPS da Picsart
	// (dispensa 100% URL pública local, login público ou túnel cloudflared).
	const cleanups = [];
	let primaryUploadError = null;
	try {
		const uploadedItems = await mapWithConcurrency(
			normalizedItems,
			concurrency,
			async (entry) => {
				const res = await uploadSingleFileToHermesPicsart(entry, {
					fetchImpl,
					spawnImpl,
					ffmpegBin,
					wait,
					maxAttempts,
					verifyUploadedUrl,
					signal,
				});
				cleanups.push(res.cleanup);
				return res;
			},
		);
		return {
			urls: uploadedItems.map((entry) => entry.url),
			kinds: uploadedItems.map((entry) => entry.kind),
			strategy: "picsart_cdn",
			stop: async () => {
				await Promise.allSettled(cleanups.map((fn) => fn()));
			},
		};
	} catch (err) {
		primaryUploadError = err;
		await Promise.allSettled(cleanups.map((fn) => fn()));
	}

	// Canal Secundário (Fallback): rota HTTPS configurada ou túnel local, validando cada URL.
	if (allowHostFallback && typeof fallbackHostFactory === "function") {
		let host = null;
		try {
			host = await fallbackHostFactory(normalizedItems, {
				fetchImpl,
				spawnImpl,
				wait,
				verifyPublicBase: true,
				allowPicsartFallback: false,
			});
			const urls = Array.isArray(host?.urls) ? host.urls : [];
			if (urls.length !== normalizedItems.length) {
				throw new Error("incomplete_fallback_urls");
			}
			if (verifyUploadedUrl) {
				for (let i = 0; i < urls.length; i++) {
					await verifySingleRemoteMediaUrl(
						urls[i],
						normalizedItems[i].kind,
						fetchImpl,
					);
				}
			}
			return {
				urls,
				kinds: normalizedItems.map((entry) => entry.kind),
				strategy: "fallback_host",
				stop: async () => {
					await host?.stop?.().catch(() => {});
				},
			};
		} catch {
			await host?.stop?.().catch(() => {});
		}
	}

	const reason =
		primaryUploadError instanceof Error && primaryUploadError.message
			? primaryUploadError.message
			: "falha no upload HTTPS para a nuvem Picsart";
	throw new Error(
		`Não foi possível entregar a mídia ao Hermes na VPS (${reason}). Verifique a conexão de internet com a nuvem Picsart e tente novamente.`,
	);
}
