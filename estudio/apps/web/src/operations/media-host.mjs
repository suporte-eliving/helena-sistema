// Temporary media host: expose approved media files via public HTTPS.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { mediaHostPath, publicMediaBaseUrl, repoRoot } from "./store.mjs";
import { findExecutable, spawnSafe } from "./spawn-safe.mjs";

const publicMediaRegistry = (globalThis.__estudioPublicMediaRegistry ??=
	new Map());

const PICSART_UPLOAD_ENDPOINT = "https://upload.picsart.com/v2/files";
const PICSART_MAX_RAW_BYTES = 98 * 1024 * 1024;
const PICSART_UPLOAD_TIMEOUT_MS = 180_000;
const PICSART_UPLOAD_CONCURRENCY = 3;

export function inferMediaTypeAndExt(filePath, explicitMimeType, explicitExt) {
	const rawExt = String(explicitExt || path.extname(filePath || "") || "")
		.trim()
		.toLowerCase();
	const rawMime = String(explicitMimeType || "")
		.split(";")[0]
		.trim()
		.toLowerCase();

	if (rawMime === "image/png" || rawExt === ".png") {
		return { mimeType: "image/png", ext: ".png" };
	}
	if (
		rawMime === "image/jpeg" ||
		rawMime === "image/jpg" ||
		rawExt === ".jpg" ||
		rawExt === ".jpeg"
	) {
		return {
			mimeType: "image/jpeg",
			ext: rawExt === ".jpeg" ? ".jpeg" : ".jpg",
		};
	}
	if (rawMime === "image/webp" || rawExt === ".webp") {
		return { mimeType: "image/webp", ext: ".webp" };
	}
	if (rawMime === "audio/mpeg" || rawMime === "audio/mp3" || rawExt === ".mp3") {
		return { mimeType: "audio/mpeg", ext: ".mp3" };
	}
	if (rawMime === "audio/wav" || rawMime === "audio/x-wav" || rawExt === ".wav") {
		return { mimeType: "audio/wav", ext: ".wav" };
	}
	if (rawMime === "video/quicktime" || rawExt === ".mov") {
		return { mimeType: "video/quicktime", ext: ".mov" };
	}
	if (rawMime === "video/webm" || rawExt === ".webm") {
		return { mimeType: "video/webm", ext: ".webm" };
	}
	return {
		mimeType: rawMime || "video/mp4",
		ext: [
			".mp4",
			".mov",
			".webm",
			".mp3",
			".wav",
			".png",
			".jpg",
			".jpeg",
			".webp",
		].includes(rawExt)
			? rawExt
			: ".mp4",
	};
}

export function resolvePublicHostedFile(token) {
	if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
	const entry = publicMediaRegistry.get(token);
	if (!entry) return null;
	if (Date.now() > entry.expiresAt) {
		publicMediaRegistry.delete(token);
		return null;
	}
	const inferred = inferMediaTypeAndExt(entry.file, entry.mimeType, entry.ext);
	return {
		...entry,
		mimeType: entry.mimeType || inferred.mimeType,
		ext: entry.ext || inferred.ext,
	};
}

const TUNNEL_START_ATTEMPTS = 3;
// Quick Tunnel prints its public hostname before every recursive DNS resolver
// can see it. Keep the same route alive long enough for propagation; replacing
// the hostname every few seconds restarts that propagation window.
const PUBLIC_ROUTE_VALIDATION_ATTEMPTS = 60;
const PUBLIC_ROUTE_VALIDATION_INTERVAL_MS = 1500;

export class MediaHostUnavailableError extends Error {
	constructor(message) {
		super(message);
		this.name = "MediaHostUnavailableError";
		this.code = "MEDIA_HOST_UNAVAILABLE";
		this.retryable = true;
	}
}

function networkReason(error) {
	const cause = error?.cause;
	return [cause?.code, cause?.message || error?.message]
		.filter(Boolean)
		.join(": ")
		.slice(0, 500);
}

function resolveFfmpegForCompression() {
	const fromPath = findExecutable("ffmpeg");
	if (fromPath) return fromPath;
	const binName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
	const pnpmDir = path.join(repoRoot(), "node_modules", ".pnpm");
	if (fs.existsSync(pnpmDir)) {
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

function compressOversizedVideoWithFfmpeg(
	inputPath,
	outputPath,
	spawnImpl = spawnSafe,
) {
	const ffmpegBin = resolveFfmpegForCompression();
	if (!ffmpegBin) {
		return Promise.reject(
			new Error(
				"O vídeo excede 98 MB e o FFmpeg não foi encontrado para compactação automática.",
			),
		);
	}
	const scaleExpr =
		"scale='if(gt(iw,ih),trunc(min(1920,iw)/2)*2,trunc((iw*min(1920,ih)/ih)/2)*2)':'if(gt(iw,ih),trunc((ih*min(1920,iw)/iw)/2)*2,trunc(min(1920,ih)/2)*2)'";
	return new Promise((resolve, reject) => {
		const child = spawnImpl(
			ffmpegBin,
			[
				"-y",
				"-i",
				inputPath,
				"-vf",
				scaleExpr,
				"-c:v",
				"libx264",
				"-crf",
				"24",
				"-preset",
				"veryfast",
				"-pix_fmt",
				"yuv420p",
				"-c:a",
				"aac",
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
			child.kill();
			reject(
				new Error("Tempo limite excedido ao compactar vídeo acima de 98 MB."),
			);
		}, 5 * 60_000);
		child.stderr?.on("data", (chunk) => {
			stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1500);
		});
		child.once("error", (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			if (code === 0) resolve();
			else
				reject(
					new Error(
						`Falha ao compactar vídeo para envio (código ${code}): ${stderrTail.trim().slice(-200)}`,
					),
				);
		});
	});
}

export async function uploadLocalFileToPicsart(
	filePath,
	{
		mimeType,
		fileName,
		fetchImpl = fetch,
		spawnImpl = spawnSafe,
	} = {},
) {
	const stat = await fs.promises.stat(filePath);
	if (!stat.isFile() || stat.size < 1) {
		throw new Error("Arquivo local inválido ou vazio para envio.");
	}

	const inferred = inferMediaTypeAndExt(filePath, mimeType);
	let effectivePath = filePath;
	let effectiveMime = inferred.mimeType;
	let tempCompressedPath = "";

	if (
		effectiveMime.startsWith("video/") &&
		stat.size > PICSART_MAX_RAW_BYTES
	) {
		tempCompressedPath = path.join(
			os.tmpdir(),
			`estudio-picsart-compact-${randomUUID()}.mp4`,
		);
		try {
			await compressOversizedVideoWithFfmpeg(
				filePath,
				tempCompressedPath,
				spawnImpl,
			);
			effectivePath = tempCompressedPath;
			effectiveMime = "video/mp4";
		} catch (compressErr) {
			await fs.promises.unlink(tempCompressedPath).catch(() => {});
			throw compressErr;
		}
	}

	const cleanup = async () => {
		if (tempCompressedPath) {
			const target = tempCompressedPath;
			tempCompressedPath = "";
			await fs.promises.unlink(target).catch(() => {});
		}
	};

	try {
		const effectiveExt = tempCompressedPath ? ".mp4" : inferred.ext;
		const baseCandidate = (
			fileName ||
			path.basename(filePath, path.extname(filePath)) + effectiveExt
		)
			.replace(/[^\w.\-]+/g, "_")
			.replace(/^_+/, "");
		const safeName = baseCandidate.toLowerCase().endsWith(effectiveExt)
			? baseCandidate
			: `${baseCandidate || "media"}${effectiveExt}`;

		const rawBlob =
			typeof fs.openAsBlob === "function"
				? await fs.openAsBlob(effectivePath, { type: effectiveMime })
				: null;
		const blob =
			rawBlob && rawBlob instanceof Blob
				? rawBlob
				: new Blob([await fs.promises.readFile(effectivePath)], {
						type: effectiveMime,
					});

		const fd = new FormData();
		fd.append("type", "picsart-mcp");
		fd.append("file", blob, safeName);

		const response = await fetchImpl(PICSART_UPLOAD_ENDPOINT, {
			method: "POST",
			body: fd,
			signal: AbortSignal.timeout(PICSART_UPLOAD_TIMEOUT_MS),
		});
		if (!response.ok) {
			const detail = await response.text().catch(() => "");
			throw new Error(
				`Upload para nuvem Picsart recusado (HTTP ${response.status})${detail ? `: ${detail.slice(0, 180)}` : ""}`,
			);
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
				"A nuvem Picsart não retornou uma URL HTTPS válida para a mídia.",
			);
		}
		return { url, cleanup };
	} catch (error) {
		await cleanup();
		throw error;
	}
}

async function stopTunnel(child) {
	if (!child || child.exitCode !== null) return;
	child.kill();
	await Promise.race([
		new Promise((resolve) => child.once("exit", resolve)),
		new Promise((resolve) => setTimeout(resolve, 2000)),
	]);
}

async function tunnelAddress(child) {
	return new Promise((resolve, reject) => {
		let output = "",
			settled = false;
		const finish = (error, url) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (error) reject(error);
			else resolve(url);
		};
		const timer = setTimeout(
			() => finish(new Error("o endereço HTTPS temporário não ficou pronto")),
			45000,
		);
		const collect = (chunk) => {
			output = (output + chunk.toString()).slice(-10000);
			const match = output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
			if (match) finish(null, match[0]);
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		child.once("error", (error) =>
			finish(new Error(`falha ao iniciar o túnel: ${networkReason(error)}`)),
		);
		child.once("exit", (code) =>
			finish(
				new Error(`o túnel encerrou antes de ficar pronto (código ${code})`),
			),
		);
	});
}

async function validatePublicRouteOnce(url, expectedSize, expectedMimePrefix, fetchImpl) {
	const head = await fetchImpl(url, {
		method: "HEAD",
		redirect: "error",
		signal: AbortSignal.timeout(5000),
	});
	const range = await fetchImpl(url, {
		method: "GET",
		headers: { Range: "bytes=0-0" },
		redirect: "error",
		signal: AbortSignal.timeout(5000),
	});
	const sample = await range.arrayBuffer();
	const headType = (head.headers.get("content-type") || "").toLowerCase();
	const rangeType = (range.headers.get("content-type") || "").toLowerCase();
	const lastCheck = [
		`HEAD HTTP ${head.status}`,
		`tamanho ${head.headers.get("content-length") || "ausente"}/${expectedSize}`,
		`tipo HEAD ${headType || "ausente"}`,
		`Range HTTP ${range.status}`,
		`Content-Range ${range.headers.get("content-range") || "ausente"}`,
		`tipo Range ${rangeType || "ausente"}`,
		`amostra ${sample.byteLength} byte(s)`,
	].join(", ");
	const ok =
		head.ok &&
		Number(head.headers.get("content-length")) === expectedSize &&
		headType.startsWith(expectedMimePrefix) &&
		range.status === 206 &&
		range.headers.get("content-range") === `bytes 0-0/${expectedSize}` &&
		rangeType.startsWith(expectedMimePrefix) &&
		sample.byteLength === 1;
	return { reachable: ok, lastCheck };
}

async function validatePublicVideo(
	videoUrl,
	size,
	isStopped,
	{ fetchImpl, wait, expectedMimePrefix = "video/" },
) {
	let lastCheck = "o endereço não respondeu";
	for (
		let attempt = 0;
		attempt < PUBLIC_ROUTE_VALIDATION_ATTEMPTS && !isStopped();
		attempt++
	) {
		try {
			const check = await validatePublicRouteOnce(
				videoUrl,
				size,
				expectedMimePrefix,
				fetchImpl,
			);
			lastCheck = check.lastCheck;
			if (check.reachable) return { reachable: true, lastCheck };
		} catch (error) {
			lastCheck = networkReason(error) || "falha de rede desconhecida";
			/* DNS propagation may lag behind the tunnel announcement. */
		}
		await wait(PUBLIC_ROUTE_VALIDATION_INTERVAL_MS);
	}
	return { reachable: false, lastCheck };
}

async function mapWithConcurrency(items, concurrency, worker) {
	const results = new Array(items.length);
	let cursor = 0;
	const runners = Array.from(
		{ length: Math.min(concurrency, items.length) },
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

export async function startMultiMediaHost(
	files,
	{
		spawnImpl = spawnSafe,
		fetchImpl = fetch,
		wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		verifyPublicBase = true,
		allowPicsartFallback = true,
	} = {},
) {
	if (!Array.isArray(files) || files.length === 0) {
		throw new Error("Informe ao menos um arquivo de mídia para hospedar.");
	}
	const normalized = files.map((raw) => {
		const item = typeof raw === "string" ? { filePath: raw } : raw;
		const filePath = String(item?.filePath || "").trim();
		if (!filePath || !fs.existsSync(filePath)) {
			throw new Error("Arquivo de mídia não encontrado no disco local.");
		}
		const size = fs.statSync(filePath).size;
		const { mimeType, ext } = inferMediaTypeAndExt(
			filePath,
			item.mimeType,
			item.ext,
		);
		return {
			filePath,
			size,
			mimeType,
			ext,
			fileName: item.fileName || path.basename(filePath),
		};
	});

	const layerFailures = [];

	// Camada 1: URL HTTPS pública configurada no servidor (ex.: VPS com domínio próprio)
	const vpsPublicBase = publicMediaBaseUrl();
	if (vpsPublicBase) {
		const expiresAt = Date.now() + 20 * 60_000;
		const registered = normalized.map((item) => {
			const token = randomBytes(32).toString("hex");
			publicMediaRegistry.set(token, {
				file: item.filePath,
				size: item.size,
				mimeType: item.mimeType,
				ext: item.ext,
				expiresAt,
			});
			const timer = setTimeout(() => {
				publicMediaRegistry.delete(token);
			}, 20 * 60_000);
			timer.unref?.();
			return {
				token,
				timer,
				url: `${vpsPublicBase}/${token}${item.ext}`,
				item,
			};
		});
		const stopLayer1 = async () => {
			for (const entry of registered) {
				clearTimeout(entry.timer);
				publicMediaRegistry.delete(entry.token);
			}
		};

		if (!verifyPublicBase) {
			return {
				urls: registered.map((entry) => entry.url),
				stop: stopLayer1,
			};
		}

		try {
			const first = registered[0];
			const prefix = first.item.mimeType.startsWith("audio/")
				? "audio/"
				: first.item.mimeType.startsWith("image/")
					? "image/"
					: "video/";
			const check = await validatePublicRouteOnce(
				first.url,
				first.item.size,
				prefix,
				fetchImpl,
			);
			if (check.reachable) {
				return {
					urls: registered.map((entry) => entry.url),
					stop: stopLayer1,
				};
			}
			layerFailures.push(`rota pública (${check.lastCheck})`);
		} catch (err) {
			layerFailures.push(
				`rota pública inacessível (${networkReason(err) || "sem resposta HTTPS"})`,
			);
		}
		await stopLayer1();
	}

	// Camada 2: Túnel temporário Cloudflare (cloudflared)
	const executable = mediaHostPath();
	if (executable) {
		const routeEntries = normalized.map((item) => ({
			...item,
			route: "/media/" + randomBytes(32).toString("hex") + item.ext,
		}));
		const routeMap = new Map(routeEntries.map((entry) => [entry.route, entry]));
		const server = http.createServer((req, res) => {
			const reqPath = (req.url || "").split("?")[0];
			const matched = routeMap.get(reqPath);
			if (!matched || !["GET", "HEAD"].includes(req.method)) {
				res.writeHead(404).end();
				return;
			}
			let start = 0,
				end = matched.size - 1;
			if (req.headers.range) {
				const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
				if (!match) {
					res.writeHead(416).end();
					return;
				}
				start = Number(match[1]);
				end = match[2] ? Math.min(Number(match[2]), matched.size - 1) : end;
				if (start > end || start >= matched.size) {
					res.writeHead(416).end();
					return;
				}
			}
			res.writeHead(req.headers.range ? 206 : 200, {
				"Content-Type": matched.mimeType,
				"Content-Length": end - start + 1,
				"Accept-Ranges": "bytes",
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
				...(req.headers.range
					? {
							"Content-Range":
								"bytes " + start + "-" + end + "/" + matched.size,
						}
					: {}),
			});
			if (req.method === "HEAD") res.end();
			else
				fs.createReadStream(matched.filePath, { start, end })
					.on("error", () => res.destroy())
					.pipe(res);
		});
		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", resolve);
		});
		let stopped = false;
		let child = null;
		const stopTunnelLayer = async () => {
			if (stopped) return;
			stopped = true;
			await stopTunnel(child);
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		};
		const expiry = setTimeout(() => void stopTunnelLayer(), 20 * 60_000);
		expiry.unref?.();
		try {
			let lastCheck = "o endereço não respondeu";
			const firstEntry = routeEntries[0];
			const expectedMimePrefix = firstEntry.mimeType.startsWith("audio/")
				? "audio/"
				: firstEntry.mimeType.startsWith("image/")
					? "image/"
					: "video/";
			for (
				let tunnelAttempt = 1;
				tunnelAttempt <= TUNNEL_START_ATTEMPTS && !stopped;
				tunnelAttempt++
			) {
				child = spawnImpl(
					executable,
					[
						"tunnel",
						"--url",
						"http://127.0.0.1:" + server.address().port,
						"--protocol",
						"http2",
						"--no-autoupdate",
						"--loglevel",
						"info",
					],
					{ windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
				);
				try {
					const base = await tunnelAddress(child);
					const firstUrl = base + firstEntry.route;
					const validation = await validatePublicVideo(
						firstUrl,
						firstEntry.size,
						() => stopped,
						{ fetchImpl, wait, expectedMimePrefix },
					);
					lastCheck = validation.lastCheck;
					if (validation.reachable) {
						return {
							urls: routeEntries.map((entry) => base + entry.route),
							stop: async () => {
								clearTimeout(expiry);
								await stopTunnelLayer();
							},
						};
					}
				} catch (error) {
					lastCheck = networkReason(error) || "falha de rede desconhecida";
				}
				await stopTunnel(child);
				child = null;
				if (tunnelAttempt < TUNNEL_START_ATTEMPTS) await wait(1500);
			}
			layerFailures.push(
				`túnel temporário oscilou após ${TUNNEL_START_ATTEMPTS} rotas (${lastCheck})`,
			);
		} catch (tunnelErr) {
			layerFailures.push(
				`túnel temporário falhou (${networkReason(tunnelErr) || "erro desconhecido"})`,
			);
		}
		clearTimeout(expiry);
		await stopTunnelLayer();
	}

	// Camada 3: Upload HTTPS direto para o CDN da Picsart (funciona em localhost no Windows sem túnel)
	if (allowPicsartFallback) {
		const cleanups = [];
		try {
			const uploaded = await mapWithConcurrency(
				normalized,
				PICSART_UPLOAD_CONCURRENCY,
				async (item) => {
					const res = await uploadLocalFileToPicsart(item.filePath, {
						mimeType: item.mimeType,
						fileName: item.fileName,
						fetchImpl,
						spawnImpl,
					});
					cleanups.push(res.cleanup);
					return res.url;
				},
			);
			return {
				urls: uploaded,
				stop: async () => {
					await Promise.allSettled(cleanups.map((fn) => fn()));
				},
			};
		} catch (uploadErr) {
			await Promise.allSettled(cleanups.map((fn) => fn()));
			layerFailures.push(
				`upload CDN (${networkReason(uploadErr) || "falha no envio"})`,
			);
		}
	}

	throw new MediaHostUnavailableError(
		`Não foi possível disponibilizar a mídia via HTTPS público (${layerFailures.join("; ") || "nenhum canal disponível"}).`,
	);
}

export async function startMediaHost(
	file,
	{
		spawnImpl = spawnSafe,
		fetchImpl = fetch,
		wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
		verifyPublicBase = false,
		allowPicsartFallback = true,
	} = {},
) {
	const multi = await startMultiMediaHost([{ filePath: file }], {
		spawnImpl,
		fetchImpl,
		wait,
		verifyPublicBase,
		allowPicsartFallback,
	});
	return {
		videoUrl: multi.urls[0],
		stop: multi.stop,
	};
}
