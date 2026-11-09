import fs from "node:fs";

// Maintenance contract: estudio/docs/hermes-estudio.md. Keep diagnostics and
// edits on the same organization-bound executor; never infer a remote login
// from the editor's local OpenAI/Picsart credentials or an installed CLI alone.

const MAX_OUTPUT_BYTES = 64 * 1024;
const PROBE_TIMEOUT_MS = 25_000;
// Separate machines can drift slightly: the verified VPS was 11s ahead of the
// Windows host. Allow at most 30s future skew, while rejecting proofs >120s old.
const MAX_CLOCK_SKEW_MS = 30_000;
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// This file is installation configuration, outside every organization's settings.
// A tenant may never select another tenant's runtime or inherit the host's OAuth.
export function resolveHermesRuntimeBinding({
	orgId = "", integrated = false, settings = {}, bindingsFile, env = process.env,
}) {
	let bindings = {};
	try {
		const configured = env.ESTUDIO_HERMES_RUNTIME_BINDINGS?.trim();
		if (configured) bindings = JSON.parse(configured);
		else if (bindingsFile && fs.existsSync(bindingsFile)) {
			if (fs.statSync(bindingsFile).size > MAX_OUTPUT_BYTES) throw new Error();
			bindings = JSON.parse(fs.readFileSync(bindingsFile, "utf8"));
		}
		if (!bindings || typeof bindings !== "object" || Array.isArray(bindings)) throw new Error();
	} catch {
		return { status: "invalid", transport: "unconfigured", orgId };
	}
	if (orgId && UUID_RE.test(orgId) && Object.hasOwn(bindings, orgId)) {
		const entry = bindings[orgId];
		if (!entry || typeof entry !== "object" ||
			typeof entry.command !== "string" || !entry.command.trim() ||
			/[\r\n\0]/.test(entry.command) ||
			!Array.isArray(entry.args ?? []) || (entry.args ?? []).length > 32 ||
			(entry.args ?? []).some((arg) => typeof arg !== "string" || arg.length > 2048 || /[\r\n\0]/.test(arg)) ||
			!["cli", "ssh-cli"].includes(entry.transport)) {
			return { status: "invalid", transport: "unconfigured", orgId };
		}
		return { status: "bound", orgId, command: entry.command.trim(), args: entry.args ?? [], transport: entry.transport };
	}
	if (integrated) return { status: "unconfigured", transport: "unconfigured", orgId };
	const endpoint = (settings.hermesEndpointUrl || env.HERMES_API_URL || "").trim();
	if (endpoint) return { status: "local", transport: "http", orgId };
	return {
		status: "local", orgId, transport: "cli", args: [],
		command: (settings.hermesCommand || env.HERMES_CLI_COMMAND || "hermes").trim(),
	};
}

function emptyDiagnostic(binding, now) {
	const unavailable = binding.status === "invalid";
	return {
		checkedAt: new Date(now).toISOString(),
		transport: binding.transport,
		bindingStatus: binding.status,
		hermesReachable: false,
		hermesMode: binding.transport === "http" ? "http" : binding.transport === "unconfigured" ? "unconfigured" : "cli",
		hermesVersion: null,
		hermesDetail: unavailable
			? "A configuração do executor desta organização é inválida. Revise o vínculo no servidor."
			: "O executor Hermes ainda não foi vinculado a esta organização no servidor.",
		openai: { status: "unverified", authenticated: false, catalogVerified: false, provider: null, model: null, modelAvailable: null,
			detail: "A autorização OpenAI do executor ainda não foi verificada." },
		picsart: { status: "unverified", configuredServers: [], connectedServers: [], toolsCount: 0,
			detail: "O catálogo MCP do Picsart do executor ainda não foi verificado." },
	};
}

function safeName(value) {
	return typeof value === "string" && NAME_RE.test(value) ? value : null;
}

function serverNames(value) {
	if (!Array.isArray(value) || value.length > 32 || value.some((name) => !safeName(name))) throw new Error();
	return [...new Set(value)];
}

export function parseHermesRuntimeDiagnostic(raw, binding, now = Date.now()) {
	const data = typeof raw === "string" ? JSON.parse(raw) : raw;
	if (!data || data.schemaVersion !== 1 || data.organizationId !== binding.orgId ||
		typeof data.checkedAt !== "string" || !Number.isFinite(Date.parse(data.checkedAt)) ||
		Date.parse(data.checkedAt) > now + MAX_CLOCK_SKEW_MS || now - Date.parse(data.checkedAt) > 120_000 ||
		typeof data.hermes?.reachable !== "boolean" || typeof data.openai?.authenticated !== "boolean" ||
		typeof data.openai?.catalogVerified !== "boolean") throw new Error("invalid_runtime_diagnostic");
	const configuredServers = serverNames(data.picsart?.configuredServers);
	const connectedServers = serverNames(data.picsart?.connectedServers);
	const toolsCount = data.picsart?.toolsCount;
	if (!Number.isInteger(toolsCount) || toolsCount < 0 || toolsCount > 10_000 ||
		connectedServers.some((name) => !configuredServers.includes(name)) ||
		(!connectedServers.length && toolsCount > 0)) throw new Error("invalid_runtime_diagnostic");
	const result = emptyDiagnostic(binding, now);
	result.checkedAt = new Date(data.checkedAt).toISOString();
	result.hermesReachable = data.hermes.reachable;
	result.hermesVersion = typeof data.hermes.version === "string" && /^[a-zA-Z0-9 ._+/-]{1,80}$/.test(data.hermes.version)
		? data.hermes.version : null;
	result.hermesDetail = data.hermes.reachable
		? "Executor Hermes respondeu ao diagnóstico desta organização."
		: "O executor respondeu, mas não confirmou que o Hermes está disponível.";
	const provider = safeName(data.openai.provider);
	const model = safeName(data.openai.model);
	const authenticated = data.openai.authenticated && data.openai.catalogVerified && ["openai-codex", "openai"].includes(provider);
	const status = provider !== "openai-codex" && provider !== "openai"
		? "unconfigured" : data.openai.catalogVerified ? authenticated ? "authenticated" : "unauthenticated" : "unverified";
	result.openai = {
		status, authenticated, catalogVerified: data.openai.catalogVerified, provider, model,
		modelAvailable: data.openai.catalogVerified && typeof data.openai.modelAvailable === "boolean" ? data.openai.modelAvailable : null,
		detail: status === "authenticated" ? "Autorização OpenAI conferida no catálogo do executor."
			: status === "unauthenticated" ? "O executor não confirmou uma autorização OpenAI válida."
				: status === "unconfigured" ? "O executor não está configurado para usar OpenAI como modelo principal."
					: "Não foi possível conferir a autorização OpenAI do executor nesta consulta.",
	};
	result.picsart = {
		status: connectedServers.length && toolsCount > 0 ? "connected" : configuredServers.length ? "unavailable" : "unconfigured",
		configuredServers, connectedServers, toolsCount,
		detail: connectedServers.length && toolsCount > 0
			? "Catálogo MCP do Picsart consultado pelo executor, sem executar ferramentas."
			: configuredServers.length ? "Nenhum catálogo MCP do Picsart ficou disponível nesta consulta."
				: "O executor não informou servidores MCP Picsart configurados.",
	};
	return result;
}

const NON_MEDIA_EXT_RE = /\.(html?|json|txt|xml|csv|js|mjs|css|php)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;
const TRUSTED_PICSART_CDN_HOST_RE =
	/^(?:[a-z0-9-]+\.)?(?:picsart\.com|picsart\.io)$/i;
const ISO_BMFF_BOXES = new Set([
	"ftyp",
	"moov",
	"mdat",
	"wide",
	"free",
	"skip",
	"pnot",
	"pict",
]);
const PRIVATE_HOST_RE =
	/^(?:localhost|.*\.localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[?(?:::1|::|fe80:|fc[0-9a-f]{2}:|fd[0-9a-f]{2}:))/i;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_SAFE_REDIRECTS = 4;

export function isTrustedPicsartCdnUrl(rawUrl) {
	if (!isSafePublicHttpsUrl(rawUrl)) return false;
	try {
		const parsed = new URL(rawUrl.trim());
		return (
			TRUSTED_PICSART_CDN_HOST_RE.test(parsed.hostname) &&
			!NON_MEDIA_EXT_RE.test(parsed.pathname)
		);
	} catch {
		return false;
	}
}

function looksLikeTextOrMarkupPayload(bytes) {
	if (!bytes || bytes.length === 0) return false;
	let idx = 0;
	if (
		bytes.length >= 3 &&
		bytes[0] === 0xef &&
		bytes[1] === 0xbb &&
		bytes[2] === 0xbf
	) {
		idx = 3;
	}
	while (
		idx < bytes.length &&
		(bytes[idx] === 0x20 ||
			bytes[idx] === 0x09 ||
			bytes[idx] === 0x0a ||
			bytes[idx] === 0x0d)
	) {
		idx++;
	}
	if (idx >= bytes.length) return false;
	const first = bytes[idx];
	if (first === 0x3c) {
		const headAscii = Buffer.from(bytes.subarray(idx, idx + 16))
			.toString("ascii")
			.toLowerCase();
		if (
			headAscii.startsWith("<!doctype") ||
			headAscii.startsWith("<html") ||
			headAscii.startsWith("<?xml") ||
			headAscii.startsWith("<head") ||
			headAscii.startsWith("<body") ||
			headAscii.startsWith("<error")
		) {
			return true;
		}
	}
	if (first === 0x7b || first === 0x5b) {
		const sample = Buffer.from(bytes.subarray(idx, idx + 32)).toString("utf8");
		if (/^[\[{]\s*["'\w\]}]/.test(sample)) {
			return true;
		}
	}
	return false;
}

export function detectRemoteMediaMagicBytes(rawBytes, kind = "video") {
	const bytes =
		rawBytes instanceof Uint8Array
			? rawBytes
			: ArrayBuffer.isView(rawBytes)
				? new Uint8Array(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength)
				: rawBytes instanceof ArrayBuffer
					? new Uint8Array(rawBytes)
					: null;
	if (!bytes || bytes.length < 4) return false;
	if (looksLikeTextOrMarkupPayload(bytes)) return false;

	const ascii0_4 = Buffer.from(bytes.subarray(0, 4)).toString("ascii");
	const ascii4_8 =
		bytes.length >= 8
			? Buffer.from(bytes.subarray(4, 8)).toString("ascii")
			: "";
	const ascii8_12 =
		bytes.length >= 12
			? Buffer.from(bytes.subarray(8, 12)).toString("ascii")
			: "";

	if (kind === "image") {
		if (
			bytes.length >= 8 &&
			bytes[0] === 0x89 &&
			bytes[1] === 0x50 &&
			bytes[2] === 0x4e &&
			bytes[3] === 0x47
		) {
			return true;
		}
		if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
			return true;
		}
		if (ascii0_4 === "RIFF" && ascii8_12 === "WEBP") {
			return true;
		}
		return false;
	}

	if (kind === "audio") {
		if (ascii0_4.startsWith("ID3")) return true;
		if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true;
		if (ascii0_4 === "RIFF" && ascii8_12 === "WAVE") return true;
		if (ascii0_4 === "OggS" || ascii0_4 === "fLaC") return true;
		if (ISO_BMFF_BOXES.has(ascii4_8)) return true;
		return false;
	}

	// kind === "video"
	if (ISO_BMFF_BOXES.has(ascii4_8)) return true;
	if (
		bytes[0] === 0x1a &&
		bytes[1] === 0x45 &&
		bytes[2] === 0xdf &&
		bytes[3] === 0xa3
	) {
		return true;
	}
	if (ascii0_4 === "RIFF" && ascii8_12 === "AVI ") return true;
	return false;
}

export function isSafePublicHttpsUrl(raw) {
	if (typeof raw !== "string" || !raw.trim() || raw.length > 4096) {
		return false;
	}
	try {
		const url = new URL(raw.trim());
		if (
			url.protocol !== "https:" ||
			!url.hostname ||
			url.username ||
			url.password ||
			PRIVATE_HOST_RE.test(url.hostname)
		) {
			return false;
		}
		return true;
	} catch {
		return false;
	}
}

export function isAcceptableRemoteMediaType(
	rawContentType,
	urlOrPathname = "",
	kind = "video",
) {
	const contentType = String(rawContentType || "")
		.split(";")[0]
		.trim()
		.toLowerCase();
	let pathname = String(urlOrPathname || "");
	let hasSafeHttpsOrigin = true;
	if (/^https?:\/\//i.test(pathname)) {
		hasSafeHttpsOrigin = isSafePublicHttpsUrl(pathname);
		try {
			pathname = new URL(pathname).pathname;
		} catch {
			hasSafeHttpsOrigin = false;
		}
	}
	const isOctetStream =
		contentType === "application/octet-stream" ||
		contentType === "binary/octet-stream";
	if (isOctetStream) {
		return hasSafeHttpsOrigin && !NON_MEDIA_EXT_RE.test(pathname);
	}
	if (kind === "audio") {
		return contentType.startsWith("audio/");
	}
	if (kind === "image") {
		return contentType.startsWith("image/");
	}
	return contentType.startsWith("video/");
}

function parseMediaTotalLengthFromHeaders(headers) {
	const contentRange = String(headers.get("content-range") || "").trim();
	if (contentRange.includes("/")) {
		const totalPart = contentRange.split("/").pop()?.trim() || "";
		if (/^\d+$/.test(totalPart)) {
			return Number(totalPart);
		}
	}
	const contentLength = String(headers.get("content-length") || "").trim();
	if (/^\d+$/.test(contentLength)) {
		return { length: Number(contentLength), explicitZero: Number(contentLength) === 0 };
	}
	return null;
}

async function cancelResponseBody(res) {
	try {
		await res?.body?.cancel?.();
	} catch {
		// Ignora erro de cancelamento de stream.
	}
}

async function requestFollowingSafeRedirects(
	fetchImpl,
	initialUrl,
	method,
	headers = undefined,
) {
	let currentUrl = initialUrl;
	let useManualRedirect = false;

	for (let hop = 0; hop <= MAX_SAFE_REDIRECTS; hop++) {
		if (!isSafePublicHttpsUrl(currentUrl)) {
			throw new Error("unsafe_remote_url");
		}
		const baseInit = {
			method,
			...(headers ? { headers } : {}),
			signal: AbortSignal.timeout(8000),
		};
		let res;
		if (!useManualRedirect) {
			try {
				res = await fetchImpl(currentUrl, { ...baseInit, redirect: "error" });
			} catch {
				useManualRedirect = true;
				res = await fetchImpl(currentUrl, { ...baseInit, redirect: "manual" });
			}
		} else {
			res = await fetchImpl(currentUrl, { ...baseInit, redirect: "manual" });
		}

		if (REDIRECT_STATUSES.has(res.status)) {
			await cancelResponseBody(res);
			if (hop === MAX_SAFE_REDIRECTS) {
				throw new Error("too_many_redirects");
			}
			const location = res.headers.get("location");
			if (!location) {
				throw new Error("missing_redirect_location");
			}
			const resolvedUrl = new URL(location, currentUrl).href;
			if (!isSafePublicHttpsUrl(resolvedUrl)) {
				throw new Error("unsafe_redirect_location");
			}
			currentUrl = resolvedUrl;
			useManualRedirect = true;
			continue;
		}

		return { res, finalUrl: currentUrl };
	}

	throw new Error("too_many_redirects");
}

export async function verifySingleRemoteMediaUrl(rawUrl, kind = "video", fetchImpl = fetch) {
	if (!isSafePublicHttpsUrl(rawUrl)) {
		throw new Error("unsafe_remote_url");
	}
	const normalizedInitial = new URL(rawUrl.trim()).href;
	const { res: headRes, finalUrl: headFinalUrl } =
		await requestFollowingSafeRedirects(fetchImpl, normalizedInitial, "HEAD");

	const rawHeadCl = String(headRes.headers.get("content-length") || "").trim();
	const explicitHeadZero = rawHeadCl === "0";
	const headLength = Number(rawHeadCl || 0);
	const rawHeadType = String(headRes.headers.get("content-type") || "")
		.split(";")[0]
		.trim()
		.toLowerCase();
	const headTypeOk = isAcceptableRemoteMediaType(
		rawHeadType,
		headFinalUrl,
		kind,
	);
	await cancelResponseBody(headRes);

	if (headRes.status === 200 && explicitHeadZero) {
		throw new Error("remote_media_empty");
	}

	if (headRes.status === 200 && headTypeOk && headLength > 64) {
		return;
	}

	const canInspectTrustedCdnBody =
		headRes.status === 200 &&
		!headTypeOk &&
		(rawHeadType === "" || rawHeadType === "text/plain") &&
		isTrustedPicsartCdnUrl(headFinalUrl);

	const canFallbackToRangeGet =
		headRes.status === 403 ||
		headRes.status === 405 ||
		(headRes.status === 200 && headTypeOk && headLength <= 64) ||
		canInspectTrustedCdnBody;

	if (!canFallbackToRangeGet) {
		throw new Error("remote_head_rejected");
	}

	const { res: getRes, finalUrl: getFinalUrl } =
		await requestFollowingSafeRedirects(fetchImpl, headFinalUrl, "GET", {
			Range: "bytes=0-127",
		});

	let reader = null;
	try {
		if (getRes.status !== 200 && getRes.status !== 206) {
			throw new Error("remote_range_status_invalid");
		}
		const getContentType = String(getRes.headers.get("content-type") || "")
			.split(";")[0]
			.trim()
			.toLowerCase();
		const rangeTypeAcceptable = isAcceptableRemoteMediaType(
			getContentType,
			getFinalUrl,
			kind,
		);
		const allowMagicFallback =
			!rangeTypeAcceptable &&
			(getContentType === "" || getContentType === "text/plain") &&
			isTrustedPicsartCdnUrl(getFinalUrl);

		if (!rangeTypeAcceptable && !allowMagicFallback) {
			throw new Error("remote_range_type_invalid");
		}

		const parsedLen = parseMediaTotalLengthFromHeaders(getRes.headers);
		if (parsedLen && typeof parsedLen === "object" && parsedLen.explicitZero) {
			throw new Error("remote_media_empty");
		}
		if (typeof parsedLen === "number" && parsedLen <= 64) {
			throw new Error("remote_media_too_small");
		}

		const headerKnownLarge =
			(typeof parsedLen === "number" && parsedLen > 64) ||
			(parsedLen && typeof parsedLen === "object" && parsedLen.length > 64);

		if (rangeTypeAcceptable && headerKnownLarge && !getRes.body?.getReader) {
			return;
		}

		if (!getRes.body?.getReader) {
			if (rangeTypeAcceptable && headerKnownLarge) {
				return;
			}
			throw new Error("remote_media_length_unknown");
		}

		reader = getRes.body.getReader();
		const chunks = [];
		let sampledBytes = 0;
		const minTargetBytes = headerKnownLarge ? 16 : 65;
		while (sampledBytes < minTargetBytes) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value && value.byteLength > 0) {
				chunks.push(Buffer.from(value));
				sampledBytes += value.byteLength;
			}
		}

		const sampledBuffer = chunks.length > 0 ? Buffer.concat(chunks) : Buffer.alloc(0);
		if (sampledBuffer.length > 0 && looksLikeTextOrMarkupPayload(sampledBuffer)) {
			throw new Error("remote_range_payload_markup");
		}
		if (allowMagicFallback && !detectRemoteMediaMagicBytes(sampledBuffer, kind)) {
			throw new Error("remote_range_magic_invalid");
		}
		if (!headerKnownLarge && sampledBytes <= 64) {
			throw new Error("remote_media_too_small");
		}
	} finally {
		try {
			await reader?.cancel?.();
		} catch {
			// Ignora falha ao cancelar leitor.
		}
		await cancelResponseBody(getRes);
	}
}

export function hermesBoundEditInvocation(binding, briefing, media = {}) {
	if (binding.status !== "bound" || !UUID_RE.test(binding.orgId)) throw new Error("runtime_not_bound");
	return {
		args: [...binding.args, "--estudio-edit", "--organization-id", binding.orgId],
		stdin: JSON.stringify({
			schemaVersion: 1, organizationId: binding.orgId, briefing, outputFileName: "export.mp4",
			...(typeof media?.sourceUrl === "string" ? { sourceUrl: media.sourceUrl } : {}),
			...(Array.isArray(media?.sourceUrls) && media.sourceUrls.length > 0 ? { sourceUrls: media.sourceUrls } : {}),
			...(Array.isArray(media?.sourceMetadata) ? { sourceMetadata: media.sourceMetadata } : {}),
			...(typeof media?.officialLogoUrl === "string" ? { officialLogoUrl: media.officialLogoUrl } : {}),
			...(typeof media?.supportUrl === "string" ? { supportUrl: media.supportUrl } : {}),
			...(typeof media?.voiceoverUrl === "string" && media.voiceoverUrl ? { voiceoverUrl: media.voiceoverUrl } : {}),
			...(typeof media?.musicUrl === "string" && media.musicUrl ? { musicUrl: media.musicUrl } : {}),
		}) + "\n",
	};
}

export async function verifyHermesRemoteMedia({
	sourceUrl,
	sourceUrls = [],
	supportUrl = "",
	supportKind = "",
	requiresSupport = false,
	voiceoverUrl = "",
	musicUrl = "",
	fetchImpl = fetch,
}) {
	const normalizedSourceUrls = Array.isArray(sourceUrls)
		? sourceUrls.filter((u) => typeof u === "string" && u.length > 0)
		: [];
	let resolvedSupportKind = supportKind === "image" ? "image" : "video";
	if (!supportKind && supportUrl) {
		try {
			if (IMAGE_EXT_RE.test(new URL(supportUrl).pathname)) {
				resolvedSupportKind = "image";
			}
		} catch {
			// Mantém "video" para que verifySingleRemoteMediaUrl trate URL inválida.
		}
	}
	const videoUrls = [
		sourceUrl,
		...normalizedSourceUrls.filter((u) => u && u !== sourceUrl),
	];
	const itemsToCheck = [
		...videoUrls.map((raw) => ({ raw, kind: "video" })),
		...(requiresSupport ? [{ raw: supportUrl, kind: resolvedSupportKind }] : []),
		...(voiceoverUrl ? [{ raw: voiceoverUrl, kind: "audio" }] : []),
		...(musicUrl ? [{ raw: musicUrl, kind: "audio" }] : []),
	];
	for (const { raw, kind } of itemsToCheck) {
		try {
			await verifySingleRemoteMediaUrl(raw, kind, fetchImpl);
		} catch {
			throw new Error(
				"Não foi possível entregar a mídia ao Hermes na VPS: a validação HTTPS da mídia enviada falhou. Verifique a conexão com a nuvem Picsart e tente novamente.",
			);
		}
	}
	return {
		sourceUrl,
		...(normalizedSourceUrls.length ? { sourceUrls: normalizedSourceUrls } : {}),
		...(requiresSupport ? { supportUrl } : {}),
		...(voiceoverUrl ? { voiceoverUrl } : {}),
		...(musicUrl ? { musicUrl } : {}),
	};
}

export function hermesRuntimeEnvironment(binding, env = process.env) {
	if (binding.status !== "bound") return env;
	const allowed = new Set([
		"PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "USERPROFILE", "HOME",
		"HOMEDRIVE", "HOMEPATH", "TEMP", "TMP", "TMPDIR", "SSH_AUTH_SOCK", "SSH_AGENT_PID",

		// Windows OpenSSH needs the OS user/profile directories. Without these it
		// may exit 255 silently, even when the same SSH alias works in PowerShell.
		"USERNAME", "USERDOMAIN", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
		"LANG", "LC_ALL", "TERM", "SSL_CERT_FILE", "SSL_CERT_DIR",
	]);
	return Object.fromEntries(Object.entries(env).filter(([key]) => allowed.has(key.toUpperCase())));
}

function captureProcess(command, args, spawn, env, timeoutMs) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
		let stdout = "";
		let bytes = 0;
		let settled = false;
		const finish = (error, value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (error) reject(error); else resolve(value);
		};
		const timer = setTimeout(() => { child.kill(); finish(new Error("runtime_timeout")); }, timeoutMs);
		child.stdout?.on("data", (chunk) => {
			bytes += Buffer.byteLength(chunk);
			if (bytes > MAX_OUTPUT_BYTES) { child.kill(); finish(new Error("runtime_output_limit")); return; }
			stdout += chunk.toString("utf8");
		});
		child.once("error", () => finish(new Error("runtime_unavailable")));
		child.once("close", (code) => finish(code === 0 ? null : new Error("runtime_exit"), stdout));
	});
}

export async function diagnoseHermesRuntime({ binding, findExecutable, spawn, env = process.env, now = Date.now, timeoutMs = PROBE_TIMEOUT_MS }) {
	const result = emptyDiagnostic(binding, now());
	if (["invalid", "unconfigured"].includes(binding.status)) return result;
	if (binding.transport === "http") {
		result.hermesDetail = "Endpoint legado configurado. Vincule o executor CLI para conferir o Hermes e seus MCPs.";
		return result;
	}
	const executable = findExecutable(binding.command);
	if (!executable) {
		result.hermesDetail = "O comando do executor Hermes não está disponível neste servidor.";
		return result;
	}
	try {
		const args = binding.status === "bound"
			? [...binding.args, "--estudio-diagnostics", "--organization-id", binding.orgId]
			: ["--version"];
		const output = await captureProcess(executable, args, spawn, hermesRuntimeEnvironment(binding, env), timeoutMs);
		if (binding.status === "bound") return parseHermesRuntimeDiagnostic(output, binding, now());
		const version = output.match(/\b(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)\b/)?.[1];
		result.hermesReachable = Boolean(version);
		result.hermesVersion = version || null;
		result.hermesDetail = version ? "Hermes CLI local respondeu. Autorização e MCPs ainda não foram conferidos."
			: "O CLI local não retornou uma versão reconhecida do Hermes.";
	} catch (error) {
		result.hermesDetail = error?.message === "runtime_timeout"
			? "O diagnóstico do executor excedeu o tempo limite. Tente verificar novamente."
			: "O executor não devolveu um diagnóstico válido para esta organização.";
	}
	return result;
}
