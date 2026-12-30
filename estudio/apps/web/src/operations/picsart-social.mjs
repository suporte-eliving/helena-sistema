import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
	baseDataRoot,
	changeWorkspace,
	readSettings,
	readWorkspace,
	repoRoot,
} from "./store.mjs";
import { uploadLocalFileToPicsart } from "./media-host.mjs";
import {
	computeProxySignature,
	currentEstudioContext,
	currentOrgId,
	normalizeOrgId,
	proxySharedSecret,
} from "./request-context.mjs";
import { findExecutable, spawnSafe } from "./spawn-safe.mjs";
import {
	hermesRuntimeEnvironment,
	resolveHermesRuntimeBinding,
} from "./hermes-runtime-diagnostics.mjs";

export const SUPPORTED_SOCIAL_PLATFORMS = Object.freeze([
	"instagram",
	"tiktok",
	"youtube",
	"twitter",
	"threads",
	"bluesky",
]);

export const MATON_CONNECTABLE_PLATFORMS = Object.freeze([
	"linkedin",
	"facebook",
	"googlebusiness",
	"telegram",
]);

export const ALL_SOCIAL_PLATFORMS = Object.freeze([
	"instagram",
	"tiktok",
	"youtube",
	"twitter",
	"threads",
	"bluesky",
	"linkedin",
	"facebook",
	"googlebusiness",
	"pinterest",
	"reddit",
	"telegram",
	"snapchat",
	"discord",
	"slack",
	"whatsapp",
]);

export const SOCIAL_CAPTION_LIMITS = Object.freeze({
	twitter: 280,
	bluesky: 300,
	threads: 500,
	whatsapp: 1024,
	googlebusiness: 1500,
	instagram: 2200,
	tiktok: 2200,
	linkedin: 3000,
	facebook: 5000,
});

const VALID_PROVIDER_KINDS = new Set([
	"picsart",
	"maton",
	"crm_social",
	"whatsapp",
]);

const ALLOWED_BRIDGE_FLAGS = new Set([
	"--estudio-social-accounts",
	"--estudio-social-connect-link",
	"--estudio-social-disconnect",
	"--estudio-social-tiktok-options",
	"--estudio-social-publish",
	"--estudio-social-post-status",
	"--estudio-maton-social-connect",
	"--estudio-maton-social-disconnect",
	"--estudio-maton-social-publish",
]);

const UUID_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOCIAL_CACHE_TTL_MS = 30_000;
const SOCIAL_POLL_THROTTLE_MS = 45_000;
const MAX_BRIDGE_OUTPUT_BYTES = 256 * 1024;

const socialCache = (globalThis.__estudioPicsartBaseSocialCache ??= new Map());
const socialPollThrottle = (globalThis.__estudioSocialPollThrottle ??=
	new Map());
const socialPollInflight = (globalThis.__estudioSocialPollInflight ??=
	new Set());

function normalizeCacheKey(orgId) {
	const clean = String(orgId || "").trim().toLowerCase();
	return UUID_RE.test(clean) ? clean : "";
}

export function invalidatePicsartSocialCache(orgId = currentOrgId()) {
	const key = normalizeCacheKey(orgId);
	if (key) {
		socialCache.delete(key);
	}
}

export function emptyPicsartSocialStatus(
	checkedAt = new Date().toISOString(),
) {
	return {
		checkedAt,
		picsartConnected: false,
		supportedPlatforms: [...SUPPORTED_SOCIAL_PLATFORMS],
		accounts: [],
		matonConnections: [],
	};
}

function resolveBindingsFilePath() {
	const primary = path.join(baseDataRoot(), "runtime-bindings.json");
	if (fs.existsSync(primary)) return primary;
	const fallbackDotData = path.join(
		repoRoot(),
		".data",
		"runtime-bindings.json",
	);
	if (fs.existsSync(fallbackDotData)) return fallbackDotData;
	return primary;
}

export function resolveSocialHermesBinding({
	orgId = currentOrgId(),
	integrated =
		process.env.ESTUDIO_REQUIRE_PROXY_SIG === "1" ||
		Boolean(currentEstudioContext()?.viaProxy),
	settings = readSettings(),
	bindingsFile = resolveBindingsFilePath(),
	env = process.env,
} = {}) {
	return resolveHermesRuntimeBinding({
		orgId,
		integrated,
		settings,
		bindingsFile,
		env,
	});
}

function resolveCrmBaseUrl(env = process.env) {
	const explicitInternal = String(env?.CRM_INTERNAL_URL || "").trim();
	if (explicitInternal) return explicitInternal.replace(/\/+$/, "");
	const publicUrl = String(env?.NEXT_PUBLIC_APP_URL || "").trim();
	if (publicUrl) {
		try {
			const parsed = new URL(publicUrl);
			if (parsed.hostname === "localhost" || parsed.hostname === "::1") {
				parsed.hostname = "127.0.0.1";
				return parsed.origin;
			}
			return parsed.origin;
		} catch {
			return publicUrl.replace(/\/+$/, "");
		}
	}
	return "http://127.0.0.1:3000";
}

export async function callCrmEstudioEndpoint(
	subpath,
	{
		method = "GET",
		body,
		orgId,
		userId,
		role,
		timeoutMs = 15_000,
		fetchImpl,
		env = process.env,
	} = {},
) {
	const ctx = currentEstudioContext();
	const effectiveOrgId = normalizeOrgId(orgId || ctx?.orgId || "");
	if (!effectiveOrgId) {
		return {
			ok: false,
			offline: true,
			status: 0,
			data: null,
			error: "Organização não identificada para consultar o CRM.",
		};
	}

	const rawSecret = String(
		env?.ESTUDIO_PROXY_SECRET ||
			env?.INTERNAL_SECRET ||
			proxySharedSecret() ||
			"",
	).trim();
	const hasExplicitFetch = typeof fetchImpl === "function";

	if (rawSecret.length < 16 && !hasExplicitFetch) {
		return {
			ok: false,
			offline: true,
			status: 0,
			data: null,
			error: "Segredo interno do proxy não configurado neste ambiente.",
		};
	}

	const signingSecret =
		rawSecret.length >= 16
			? rawSecret
			: "estudio-unit-test-hmac-secret-0000";
	const effectiveUserId = String(userId ?? ctx?.userId ?? "")
		.trim()
		.toLowerCase();
	const effectiveRole = String(role ?? ctx?.role ?? "admin").trim() || "admin";
	const timestamp = String(Date.now());
	const sig = computeProxySignature({
		secret: signingSecret,
		timestamp,
		orgId: effectiveOrgId,
		userId: effectiveUserId,
		role: effectiveRole,
	});

	const baseUrl = resolveCrmBaseUrl(env);
	const cleanPath = String(subpath || "").trim();
	const fullPath = cleanPath.startsWith("/api/")
		? cleanPath
		: `/api/v1/estudio/${cleanPath.replace(/^\/+/, "")}`;
	const url = `${baseUrl}${fullPath}`;

	const headers = {
		accept: "application/json",
		...(body !== undefined ? { "content-type": "application/json" } : {}),
		"x-estudio-proxy-sig": sig,
		"x-estudio-proxy-ts": timestamp,
		"x-estudio-org-id": effectiveOrgId,
		"x-estudio-user-id": effectiveUserId,
		"x-estudio-role": effectiveRole,
	};

	const effectiveFetch = fetchImpl || fetch;
	try {
		const response = await effectiveFetch(url, {
			method,
			headers,
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
			cache: "no-store",
			signal: AbortSignal.timeout(timeoutMs),
		});
		const rawText = await response.text().catch(() => "");
		let parsedJson = null;
		try {
			parsedJson = rawText ? JSON.parse(rawText) : null;
		} catch {
			parsedJson = null;
		}

		const unwrapped =
			parsedJson &&
			typeof parsedJson === "object" &&
			"data" in parsedJson &&
			parsedJson.data !== undefined
				? parsedJson.data
				: parsedJson;

		if (!response.ok) {
			const errMsg =
				parsedJson?.error?.message ||
				(typeof parsedJson?.error === "string" ? parsedJson.error : "") ||
				parsedJson?.message ||
				`Falha na comunicação interna com o CRM (HTTP ${response.status}).`;
			return {
				ok: false,
				offline: false,
				status: response.status,
				data: unwrapped,
				error: String(errMsg).trim(),
			};
		}

		return {
			ok: true,
			offline: false,
			status: response.status,
			data: unwrapped,
			error: null,
		};
	} catch (err) {
		return {
			ok: false,
			offline: true,
			status: 0,
			data: null,
			error:
				err instanceof Error
					? err.message
					: "Serviço interno do CRM indisponível.",
		};
	}
}

export function buildHermesSocialInvocation(binding, flag, payload = null) {
	if (!ALLOWED_BRIDGE_FLAGS.has(flag)) {
		throw new Error("Operação social inválida para o executor Hermes.");
	}
	if (
		!binding ||
		binding.status !== "bound" ||
		typeof binding.orgId !== "string" ||
		!UUID_RE.test(binding.orgId)
	) {
		throw new Error(
			"Esta organização ainda não possui executor Hermes vinculado no servidor.",
		);
	}
	const hasPayload = payload !== null && payload !== undefined;
	return {
		args: [...binding.args, flag, "--organization-id", binding.orgId],
		stdin: hasPayload
			? `${JSON.stringify({
					...(typeof payload === "object" ? payload : {}),
					schemaVersion: 1,
					organizationId: binding.orgId,
				})}\n`
			: null,
	};
}

export function parseHermesSocialBridgeResponse(rawOutput, expectedOrgId) {
	if (!expectedOrgId || !UUID_RE.test(expectedOrgId)) {
		throw new Error("invalid_social_org");
	}
	let parsed = null;
	try {
		parsed = typeof rawOutput === "string" ? JSON.parse(rawOutput) : rawOutput;
	} catch {
		throw new Error(
			"O executor Hermes retornou uma resposta inválida ao consultar as redes sociais.",
		);
	}
	if (
		!parsed ||
		typeof parsed !== "object" ||
		parsed.schemaVersion !== 1 ||
		parsed.organizationId !== expectedOrgId
	) {
		throw new Error(
			"A resposta do executor Hermes não corresponde à organização autenticada.",
		);
	}
	return parsed;
}

export async function invokeHermesSocialBridge(
	flag,
	payload = null,
	{
		timeoutMs = 35_000,
		binding: explicitBinding,
		findExecutableImpl = findExecutable,
		spawnImpl = spawnSafe,
		env = process.env,
	} = {},
) {
	const binding = explicitBinding || resolveSocialHermesBinding({ env });
	const invocation = buildHermesSocialInvocation(binding, flag, payload);
	const executable = findExecutableImpl(binding.command);
	if (!executable) {
		throw new Error(
			"O comando de comunicação com o executor Hermes não está disponível neste servidor.",
		);
	}

	const stdout = await new Promise((resolve, reject) => {
		const child = spawnImpl(executable, invocation.args, {
			env: hermesRuntimeEnvironment(binding, env),
			stdio: [invocation.stdin ? "pipe" : "ignore", "pipe", "pipe"],
			windowsHide: true,
		});

		let out = "";
		let outBytes = 0;
		let settled = false;

		const finish = (err, value) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (err) reject(err);
			else resolve(value);
		};

		const timer = setTimeout(() => {
			try {
				child.kill();
			} catch {
				// Ignora falha ao encerrar subprocesso expirado.
			}
			finish(
				new Error(
					"Tempo limite excedido ao comunicar com as redes sociais no executor remoto.",
				),
			);
		}, timeoutMs);

		if (invocation.stdin) {
			child.stdin?.on("error", () => {});
			child.stdin?.end(invocation.stdin);
		}

		child.stdout?.on("data", (chunk) => {
			outBytes += Buffer.byteLength(chunk);
			if (outBytes > MAX_BRIDGE_OUTPUT_BYTES) {
				try {
					child.kill();
				} catch {
					// Ignora falha ao encerrar subprocesso acima do limite.
				}
				finish(
					new Error(
						"A resposta do executor Hermes excedeu o tamanho máximo permitido.",
					),
				);
				return;
			}
			out += chunk.toString("utf8");
		});

		// Drena stderr para evitar bloqueio de buffer, sem expor segredos no retorno.
		child.stderr?.on("data", () => {});

		child.once("error", () =>
			finish(
				new Error(
					"Não foi possível iniciar a conexão com o executor Hermes na VPS.",
				),
			),
		);

		child.once("close", (code) => {
			const trimmed = out.trim();
			if (code !== 0 && !trimmed) {
				finish(
					new Error(
						"O executor Hermes encerrou sem resposta ao consultar as redes sociais.",
					),
				);
				return;
			}
			finish(null, trimmed);
		});
	});

	return parseHermesSocialBridgeResponse(stdout, binding.orgId);
}

function normalizeSocialAccountEntry(acc, defaultProvider) {
	if (!acc || typeof acc !== "object") return null;
	const accountId = String(
		acc.accountId ?? acc.account_id ?? acc.id ?? "",
	).trim();
	const platform = String(acc.platform || "")
		.trim()
		.toLowerCase();
	if (!accountId || !ALL_SOCIAL_PLATFORMS.includes(platform)) return null;

	const username = String(
		acc.username ?? acc.handle ?? acc.screenName ?? "",
	).trim();
	const displayName = String(
		acc.displayName ?? acc.display_name ?? acc.name ?? "",
	).trim();
	const rawProvider = String(acc.provider || "").trim();
	const inferredProvider = VALID_PROVIDER_KINDS.has(rawProvider)
		? rawProvider
		: accountId.startsWith("maton:")
			? "maton"
			: defaultProvider;

	return {
		accountId,
		platform,
		username,
		canPost: acc.canPost === undefined ? true : Boolean(acc.canPost),
		...(displayName ? { displayName } : {}),
		...(inferredProvider ? { provider: inferredProvider } : {}),
	};
}

function sanitizeSocialSnapshot(raw) {
	const checkedAt =
		typeof raw?.checkedAt === "string" &&
		Number.isFinite(Date.parse(raw.checkedAt))
			? new Date(raw.checkedAt).toISOString()
			: new Date().toISOString();

	const supportedPlatforms = Array.isArray(raw?.supportedPlatforms)
		? raw.supportedPlatforms.filter((p) => ALL_SOCIAL_PLATFORMS.includes(p))
		: [...SUPPORTED_SOCIAL_PLATFORMS];

	const accounts = Array.isArray(raw?.accounts)
		? raw.accounts
				.map((acc) => normalizeSocialAccountEntry(acc, undefined))
				.filter(Boolean)
		: [];

	const matonConnections = Array.isArray(raw?.matonConnections)
		? raw.matonConnections
				.filter((m) => m && typeof m === "object" && typeof m.app === "string")
				.map((m) => ({
					app: String(m.app).trim(),
					status: String(m.status || "unknown").trim(),
					method: String(m.method || "oauth").trim(),
					...(typeof m.connectionId === "string" && m.connectionId.trim()
						? { connectionId: m.connectionId.trim() }
						: typeof m.connection_id === "string" && m.connection_id.trim()
							? { connectionId: m.connection_id.trim() }
							: {}),
					...(typeof m.accountLabel === "string" && m.accountLabel.trim()
						? { accountLabel: m.accountLabel.trim() }
						: typeof m.account_label === "string" && m.account_label.trim()
							? { accountLabel: m.account_label.trim() }
							: {}),
					...(typeof m.diagnostic === "string" && m.diagnostic.trim()
						? { diagnostic: m.diagnostic.trim() }
						: {}),
				}))
		: [];

	return {
		checkedAt,
		picsartConnected: Boolean(raw?.picsartConnected),
		supportedPlatforms:
			supportedPlatforms.length > 0
				? supportedPlatforms
				: [...SUPPORTED_SOCIAL_PLATFORMS],
		accounts,
		matonConnections,
	};
}

function mergeCrmSocialIntoSnapshot(snapshot, crmResponse) {
	if (!crmResponse?.ok || !crmResponse.data || typeof crmResponse.data !== "object") {
		return snapshot;
	}
	const data = crmResponse.data;
	const rawList = Array.isArray(data.accounts)
		? data.accounts
		: Array.isArray(data.profiles)
			? data.profiles
			: Array.isArray(data.items)
				? data.items
				: [];

	const crmAccounts = rawList
		.map((item) => normalizeSocialAccountEntry(item, "crm_social"))
		.filter(Boolean);

	const crmSocialConfigured = Boolean(
		data.crmSocialConfigured ?? data.configured ?? crmAccounts.length > 0,
	);

	const mergedAccounts = [...snapshot.accounts];
	const existingIds = new Set(mergedAccounts.map((a) => a.accountId));
	const existingPairs = new Set(
		mergedAccounts
			.filter((a) => a.username)
			.map(
				(a) =>
					`${String(a.platform).toLowerCase()}::${String(a.username)
						.trim()
						.toLowerCase()
						.replace(/^@/, "")}`,
			),
	);

	for (const crmAcc of crmAccounts) {
		if (existingIds.has(crmAcc.accountId)) continue;
		const pairKey = crmAcc.username
			? `${String(crmAcc.platform).toLowerCase()}::${String(crmAcc.username)
					.trim()
					.toLowerCase()
					.replace(/^@/, "")}`
			: "";
		if (pairKey && existingPairs.has(pairKey)) continue;
		mergedAccounts.push(crmAcc);
		existingIds.add(crmAcc.accountId);
		if (pairKey) existingPairs.add(pairKey);
	}

	const supportedSet = new Set(snapshot.supportedPlatforms);
	for (const acc of mergedAccounts) {
		if (ALL_SOCIAL_PLATFORMS.includes(acc.platform)) {
			supportedSet.add(acc.platform);
		}
	}

	return {
		...snapshot,
		supportedPlatforms: [...supportedSet],
		accounts: mergedAccounts,
		crmSocialConfigured,
		canOpenMarketing: data.canOpenMarketing === true,
	};
}

export async function getPicsartSocialStatus({
	force = false,
	orgId = currentOrgId(),
	binding: explicitBinding,
	findExecutableImpl = findExecutable,
	spawnImpl = spawnSafe,
	fetchImpl,
	env = process.env,
	now = Date.now,
} = {}) {
	const cacheKey = normalizeCacheKey(orgId);
	if (!cacheKey) {
		return emptyPicsartSocialStatus(new Date(now()).toISOString());
	}

	// O CRM filtra por usuário e pela concessão vigente. A cache da empresa
	// reaproveita somente os outros motores, mesmo durante chamadas concorrentes.
	const skipImplicitNetworkInUnitMock =
		spawnImpl !== spawnSafe && typeof fetchImpl !== "function";
	const crmPromise = skipImplicitNetworkInUnitMock
		? Promise.resolve(null)
		: callCrmEstudioEndpoint("/api/v1/estudio/social?accounts=1", {
				method: "GET",
				orgId: cacheKey,
				timeoutMs: 4_000,
				fetchImpl,
				env,
			}).catch(() => null);
	const withCrm = async (base) => mergeCrmSocialIntoSnapshot(await base, await crmPromise);

	const existing = socialCache.get(cacheKey);
	if (
		!force &&
		existing?.value &&
		now() - existing.at < SOCIAL_CACHE_TTL_MS
	) {
		return withCrm(existing.value);
	}
	if (!force && existing?.inflight) {
		return withCrm(existing.inflight);
	}

	const inflight = (async () => {

		let baseSnapshot = emptyPicsartSocialStatus(new Date(now()).toISOString());
		try {
			const binding =
				explicitBinding || resolveSocialHermesBinding({ orgId: cacheKey, env });
			if (binding.status === "bound" && UUID_RE.test(binding.orgId)) {
				const raw = await invokeHermesSocialBridge(
					"--estudio-social-accounts",
					null,
					{
						timeoutMs: 25_000,
						binding,
						findExecutableImpl,
						spawnImpl,
						env,
					},
				);
				baseSnapshot = sanitizeSocialSnapshot(raw);
			}
		} catch {
			baseSnapshot = emptyPicsartSocialStatus(new Date(now()).toISOString());
		}


		socialCache.set(cacheKey, {
			at: now(),
			value: baseSnapshot,
			inflight: null,
		});
		return baseSnapshot;
	})();

	socialCache.set(cacheKey, {
		at: existing?.at || 0,
		value: existing?.value || null,
		inflight,
	});

	return withCrm(inflight);
}

export function extractMatonConnectionId(accountId) {
	const clean = String(accountId || "").trim();
	if (!clean) return "";
	if (clean.startsWith("maton:")) {
		const parts = clean.split(":");
		if (parts.length >= 3 && parts[2].trim()) {
			return parts[2].trim();
		}
		if (parts.length === 2 && parts[1].trim()) {
			return parts[1].trim();
		}
	}
	return clean;
}

export async function createPicsartSocialConnectLink(
	{ platform, provider },
	deps = {},
) {
	const cleanPlatform = String(platform || "")
		.trim()
		.toLowerCase();
	if (!ALL_SOCIAL_PLATFORMS.includes(cleanPlatform)) {
		throw new Error("Plataforma social não suportada.");
	}

	const orgId = deps.orgId ?? currentOrgId();
	const cleanProvider =
		typeof provider === "string" && VALID_PROVIDER_KINDS.has(provider.trim())
			? provider.trim()
			: undefined;

	if (cleanProvider === "crm_social") {
		const crmRes = await callCrmEstudioEndpoint("/api/v1/estudio/social", {
			method: "POST",
			body: { action: "authorize", platform: cleanPlatform },
			orgId,
			fetchImpl: deps.fetchImpl,
			env: deps.env,
		});
		invalidatePicsartSocialCache(orgId);
		if (!crmRes.ok) {
			throw new Error(
				crmRes.error ||
					"Não foi possível gerar o link de autorização social no CRM.",
			);
		}
		const data = crmRes.data || {};
		const rawAuthUrl = data.authUrl || data.auth_url || data.url || null;
		const authUrl =
			typeof rawAuthUrl === "string" && rawAuthUrl.startsWith("https://")
				? rawAuthUrl
				: null;
		const alreadyConnected = Boolean(
			data.alreadyConnected ?? data.already_connected,
		);
		const message =
			typeof data.message === "string" && data.message.trim()
				? data.message.trim()
				: undefined;

		return {
			ok: true,
			platform: cleanPlatform,
			provider: "crm_social",
			authUrl,
			alreadyConnected,
			...(message ? { message } : {}),
		};
	}

	if (
		cleanProvider === "maton" ||
		(!SUPPORTED_SOCIAL_PLATFORMS.includes(cleanPlatform) &&
			MATON_CONNECTABLE_PLATFORMS.includes(cleanPlatform))
	) {
		if (!MATON_CONNECTABLE_PLATFORMS.includes(cleanPlatform)) {
			throw new Error(
				"Esta rede social não está disponível para conexão via Maton.",
			);
		}
		const res = await invokeHermesSocialBridge(
			"--estudio-maton-social-connect",
			{ app: cleanPlatform, platform: cleanPlatform },
			{ timeoutMs: 45_000, ...deps },
		);
		invalidatePicsartSocialCache(orgId);

		const ok = Boolean(res.ok);
		const rawUrl =
			res.authUrl ||
			res.url ||
			res.redirectUrl ||
			res.result?.authUrl ||
			res.result?.url ||
			null;
		const authUrl =
			typeof rawUrl === "string" && rawUrl.startsWith("https://")
				? rawUrl
				: null;
		const rawConnId =
			res.connectionId ||
			res.connection_id ||
			res.result?.connectionId ||
			res.result?.connection_id ||
			null;
		const connectionId =
			typeof rawConnId === "string" && rawConnId.trim()
				? rawConnId.trim()
				: null;
		const message =
			typeof res.message === "string" && res.message.trim()
				? res.message.trim()
				: undefined;

		if (!ok) {
			throw new Error(
				message ||
					"Não foi possível gerar o link de autorização desta rede no Maton.",
			);
		}

		return {
			ok: true,
			platform: cleanPlatform,
			provider: "maton",
			authUrl,
			connectionId,
			...(typeof res.alreadyConnected === "boolean"
				? { alreadyConnected: res.alreadyConnected }
				: {}),
			...(message ? { message } : {}),
		};
	}

	if (!SUPPORTED_SOCIAL_PLATFORMS.includes(cleanPlatform)) {
		throw new Error("Plataforma social não suportada.");
	}

	const res = await invokeHermesSocialBridge(
		"--estudio-social-connect-link",
		{ platform: cleanPlatform },
		{ timeoutMs: 35_000, ...deps },
	);
	invalidatePicsartSocialCache(orgId);

	const ok = Boolean(res.ok);
	const authUrl =
		typeof res.authUrl === "string" && res.authUrl.startsWith("https://")
			? res.authUrl
			: null;
	const alreadyConnected = Boolean(res.alreadyConnected);
	const message =
		typeof res.message === "string" && res.message.trim()
			? res.message.trim()
			: undefined;

	if (!ok) {
		throw new Error(
			message ||
				"Não foi possível gerar o link de autorização da rede social na Picsart.",
		);
	}

	return {
		ok: true,
		platform: cleanPlatform,
		...(cleanProvider ? { provider: cleanProvider } : {}),
		authUrl,
		alreadyConnected,
		...(message ? { message } : {}),
	};
}

export async function disconnectPicsartSocialAccount(
	{ accountId, provider },
	deps = {},
) {
	const cleanId = String(accountId || "").trim();
	if (!cleanId) {
		throw new Error("Identificador da conta social inválido.");
	}
	const orgId = deps.orgId ?? currentOrgId();
	const cleanProvider =
		typeof provider === "string" && VALID_PROVIDER_KINDS.has(provider.trim())
			? provider.trim()
			: undefined;

	if (
		cleanProvider === "crm_social" ||
		cleanId.startsWith("crm_social:") ||
		cleanId.startsWith("crm:")
	) {
		const crmRes = await callCrmEstudioEndpoint("/api/v1/estudio/social", {
			method: "POST",
			body: { action: "disconnect", accountId: cleanId },
			orgId,
			fetchImpl: deps.fetchImpl,
			env: deps.env,
		});
		if (!crmRes.ok) {
			throw new Error(
				crmRes.error || "Não foi possível desconectar a conta social no CRM.",
			);
		}
		invalidatePicsartSocialCache(orgId);
		return {
			ok: true,
			social: await getPicsartSocialStatus({ force: true, orgId, ...deps }),
		};
	}

	if (cleanId.startsWith("maton:") || cleanProvider === "maton") {
		const connectionId = extractMatonConnectionId(cleanId);
		if (!connectionId) {
			throw new Error("Identificador da conexão Maton inválido.");
		}
		const res = await invokeHermesSocialBridge(
			"--estudio-maton-social-disconnect",
			{ connectionId, accountId: cleanId },
			{ timeoutMs: 35_000, ...deps },
		);
		if (res.ok === false) {
			const errMsg =
				(typeof res.message === "string" && res.message.trim()) ||
				(typeof res.result?.message === "string" &&
					res.result.message.trim()) ||
				"Não foi possível desconectar a conta social no Maton.";
			throw new Error(errMsg);
		}
		invalidatePicsartSocialCache(orgId);
		return {
			ok: true,
			social: await getPicsartSocialStatus({ force: true, orgId, ...deps }),
		};
	}

	const res = await invokeHermesSocialBridge(
		"--estudio-social-disconnect",
		{ accountId: cleanId },
		{ timeoutMs: 35_000, ...deps },
	);
	if (res.ok === false) {
		const errMsg =
			(typeof res.message === "string" && res.message.trim()) ||
			(typeof res.result?.message === "string" && res.result.message.trim()) ||
			"Não foi possível desconectar a conta social na Picsart.";
		throw new Error(errMsg);
	}
	invalidatePicsartSocialCache(orgId);
	return {
		ok: true,
		social: await getPicsartSocialStatus({ force: true, orgId, ...deps }),
	};
}

export async function getPicsartTikTokOptions(
	{ accountId, mediaType = "video" },
	deps = {},
) {
	const cleanId = String(accountId || "").trim();
	if (!cleanId) {
		throw new Error("Identificador da conta TikTok inválido.");
	}
	const normalizedMediaType = mediaType === "photo" ? "photo" : "video";
	const res = await invokeHermesSocialBridge(
		"--estudio-social-tiktok-options",
		{ accountId: cleanId, mediaType: normalizedMediaType },
		{ timeoutMs: 35_000, ...deps },
	);
	return {
		ok: Boolean(res.ok),
		accountId: cleanId,
		options:
			res.options && typeof res.options === "object" ? res.options : {},
	};
}

const PENDING_SOCIAL_PUBLICATION_STATUSES = new Set([
	"review",
	"draft",
	"unconfirmed",
	"scheduled",
	"queued",
	"publishing",
	"submitting",
	"pending",
	"processing",
	"in_progress",
	"uploading",
]);

const EXPLICIT_SOCIAL_FAILURE_STATUSES = new Set([
	"failed",
	"failure",
	"error",
	"rejected",
	"cancelled",
	"canceled",
	"reconnect",
	"unauthorized",
	"unauthenticated",
	"forbidden",
	"expired",
	"invalid",
	"blocked",
	"denied",
]);

const POSITIVE_SOCIAL_CONFIRMATION_STATUSES = new Set([
	"published",
	"completed",
	"live",
	"posted",
	"done",
	"sent",
	"delivered",
	"created",
	"submitted",
	"scheduled",
	"queued",
	"publishing",
	"submitting",
	"pending",
	"processing",
	"in_progress",
	"uploading",
]);

const PUBLISHING_PROGRESS_STATUSES = new Set([
	"publishing",
	"submitting",
	"pending",
	"processing",
	"in_progress",
	"uploading",
]);

const NO_CONFIRMATION_ERROR_MESSAGE =
	"A plataforma não retornou confirmação válida da publicação.";

function normalizeSocialStatusToken(value) {
	return String(value || "")
		.trim()
		.toLowerCase();
}

function nonEmptyTrimmedString(value) {
	return typeof value === "string" && value.trim().length > 0
		? value.trim()
		: null;
}

function nonEmptyIdentifier(value) {
	if (typeof value === "string" && value.trim().length > 0) {
		return value.trim();
	}
	if (typeof value === "number" && Number.isFinite(value)) {
		return String(value);
	}
	return null;
}

export function isPendingSocialPublication(record) {
	if (!record || typeof record !== "object" || Array.isArray(record)) {
		return false;
	}
	if (
		PENDING_SOCIAL_PUBLICATION_STATUSES.has(
			normalizeSocialStatusToken(record.status),
		)
	) {
		return true;
	}
	if (Array.isArray(record.targets)) {
		return record.targets.some(
			(target) =>
				target &&
				typeof target === "object" &&
				PENDING_SOCIAL_PUBLICATION_STATUSES.has(
					normalizeSocialStatusToken(target.status),
				),
		);
	}
	return false;
}

export function pruneSocialPublicationsHistory(records, maxCompleted = 100) {
	if (!Array.isArray(records)) return [];
	const parsedMax = Number(maxCompleted);
	const limit = Number.isFinite(parsedMax)
		? Math.max(0, Math.floor(parsedMax))
		: 100;
	const kept = [];
	let completedCount = 0;
	for (const rec of records) {
		if (isPendingSocialPublication(rec)) {
			kept.push(rec);
			continue;
		}
		if (completedCount < limit) {
			kept.push(rec);
			completedCount += 1;
		}
	}
	return kept;
}

function unwrapFlexibleObject(value) {
	if (!value) return {};
	if (Array.isArray(value)) return { results: value };
	if (typeof value === "string") {
		try {
			const parsed = JSON.parse(value);
			if (Array.isArray(parsed)) return { results: parsed };
			return parsed && typeof parsed === "object" ? parsed : {};
		} catch {
			return { message: value };
		}
	}
	return typeof value === "object" ? value : {};
}

function unwrapBridgeSocialResult(res) {
	if (!res || typeof res !== "object") return res;
	if (res.result === undefined || res.result === null) return res;
	if (typeof res.result === "object" && !Array.isArray(res.result)) {
		return {
			...(res.error !== undefined && res.result.error === undefined
				? { error: res.error }
				: {}),
			...(res.errorMessage !== undefined &&
			res.result.errorMessage === undefined
				? { errorMessage: res.errorMessage }
				: {}),
			...(res.message !== undefined && res.result.message === undefined
				? { message: res.message }
				: {}),
			...(res.success === false ? { success: false } : {}),
			...(res.isError === true ? { isError: true } : {}),
			...res.result,
		};
	}
	return res.result;
}

function extractExplicitErrorFromObject(obj) {
	if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;

	const directMsg =
		nonEmptyTrimmedString(obj.errorMessage) ||
		nonEmptyTrimmedString(obj.error_message);
	if (directMsg) return directMsg;

	if (typeof obj.error === "string" && obj.error.trim().length > 0) {
		return obj.error.trim();
	}
	if (obj.error && typeof obj.error === "object" && !Array.isArray(obj.error)) {
		const nestedErr =
			nonEmptyTrimmedString(obj.error.message) ||
			nonEmptyTrimmedString(obj.error.errorMessage) ||
			nonEmptyTrimmedString(obj.error.error_message) ||
			nonEmptyIdentifier(obj.error.code);
		if (nestedErr) return nestedErr;
	}

	if (Array.isArray(obj.errors) && obj.errors.length > 0) {
		for (const item of obj.errors) {
			if (typeof item === "string" && item.trim().length > 0) {
				return item.trim();
			}
			if (item && typeof item === "object") {
				const itemErr =
					nonEmptyTrimmedString(item.message) ||
					nonEmptyTrimmedString(item.errorMessage) ||
					nonEmptyTrimmedString(item.error_message) ||
					(typeof item.error === "string" && item.error.trim().length > 0
						? item.error.trim()
						: nonEmptyTrimmedString(item.error?.message)) ||
					nonEmptyIdentifier(item.code);
				if (itemErr) return itemErr;
			}
		}
		return "A plataforma social reportou erros na publicação.";
	}

	return null;
}

function hasExplicitObjectFailure(obj) {
	if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
	if (
		obj.success === false ||
		obj.ok === false ||
		obj.published === false ||
		obj.isError === true ||
		obj.is_error === true
	) {
		return true;
	}
	const st = normalizeSocialStatusToken(obj.status);
	const state = normalizeSocialStatusToken(obj.state);
	if (
		EXPLICIT_SOCIAL_FAILURE_STATUSES.has(st) ||
		EXPLICIT_SOCIAL_FAILURE_STATUSES.has(state)
	) {
		return true;
	}
	if (extractExplicitErrorFromObject(obj) !== null) {
		return true;
	}
	return false;
}

function extractHttpsPermalink(obj) {
	if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
	const candidates = [
		obj.permalink,
		obj.url,
		obj.postUrl,
		obj.post_url,
		obj.platformPostUrl,
		obj.platform_post_url,
	];
	for (const candidate of candidates) {
		if (
			typeof candidate === "string" &&
			candidate.trim().startsWith("https://")
		) {
			return candidate.trim();
		}
	}
	return null;
}

function hasLayerPositiveStatus(obj) {
	if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
	return (
		POSITIVE_SOCIAL_CONFIRMATION_STATUSES.has(
			normalizeSocialStatusToken(obj.status),
		) ||
		POSITIVE_SOCIAL_CONFIRMATION_STATUSES.has(
			normalizeSocialStatusToken(obj.state),
		)
	);
}

function formatReconnectAccounts(reconnectRaw) {
	if (!reconnectRaw) return "";
	const items = Array.isArray(reconnectRaw) ? reconnectRaw : [reconnectRaw];
	const labels = items
		.map((item) => {
			if (typeof item === "string") return item.trim();
			if (item && typeof item === "object") {
				const plat = String(item.platform || item.app || "").trim();
				const user = String(item.username || item.accountId || "").trim();
				if (plat && user) return `${plat} (@${user.replace(/^@/, "")})`;
				return plat || user;
			}
			return "";
		})
		.filter(Boolean);
	return labels.join(", ");
}

export function extractSocialPublishOutcome({
	rawResult,
	ok,
	scheduledFor,
	inputTargets = [],
	knownAccounts = [],
}) {
	const root = unwrapFlexibleObject(rawResult);
	const nested =
		root.data && typeof root.data === "object" && !Array.isArray(root.data)
			? root.data
			: {};
	const rootPostObj =
		(root.post && typeof root.post === "object" && !Array.isArray(root.post)
			? root.post
			: null) ||
		(nested.post &&
		typeof nested.post === "object" &&
		!Array.isArray(nested.post)
			? nested.post
			: null);

	const rootLayers = [root, nested, rootPostObj].filter(Boolean);

	const submittedAt = nonEmptyTrimmedString(
		root.submittedAt ||
			root.submitted_at ||
			nested.submittedAt ||
			nested.submitted_at ||
			rootPostObj?.submittedAt ||
			rootPostObj?.submitted_at,
	);
	const contentHash = nonEmptyTrimmedString(
		root.contentHash ||
			root.content_hash ||
			nested.contentHash ||
			nested.content_hash ||
			rootPostObj?.contentHash ||
			rootPostObj?.content_hash,
	);
	const rootPostId = nonEmptyIdentifier(
		root.postId ??
			root.post_id ??
			nested.postId ??
			nested.post_id ??
			rootPostObj?.postId ??
			rootPostObj?.post_id ??
			rootPostObj?._id ??
			rootPostObj?.id,
	);

	const isReconnectRoot = rootLayers.some(
		(layer) =>
			normalizeSocialStatusToken(layer.status) === "reconnect" ||
			normalizeSocialStatusToken(layer.state) === "reconnect",
	);

	const reconnectSummary = formatReconnectAccounts(
		root.reconnect ?? nested.reconnect ?? rootPostObj?.reconnect,
	);
	const isRootFailure =
		!ok || isReconnectRoot || rootLayers.some(hasExplicitObjectFailure);
	const isRootPublishing =
		!isRootFailure &&
		rootLayers.some(
			(layer) =>
				PUBLISHING_PROGRESS_STATUSES.has(
					normalizeSocialStatusToken(layer.status),
				) ||
				PUBLISHING_PROGRESS_STATUSES.has(
					normalizeSocialStatusToken(layer.state),
				),
		);

	const rootExplicitError =
		extractExplicitErrorFromObject(rootPostObj) ||
		extractExplicitErrorFromObject(nested) ||
		extractExplicitErrorFromObject(root);

	const rootFallbackErrorMessage = isReconnectRoot
		? reconnectSummary
			? `Reconecte a conta social (${reconnectSummary}).`
			: "Esta conta social exige reconexão antes de publicar."
		: rootExplicitError ||
			nonEmptyTrimmedString(rootPostObj?.message) ||
			nonEmptyTrimmedString(nested.message) ||
			nonEmptyTrimmedString(root.message) ||
			"A publicação foi recusada pela plataforma social.";

	const rootPermalink =
		extractHttpsPermalink(rootPostObj) ||
		extractHttpsPermalink(nested) ||
		extractHttpsPermalink(root);

	const hasRootPicsartHandle = Boolean(submittedAt && contentHash);
	const hasRootPositiveStatus = rootLayers.some(hasLayerPositiveStatus);
	const hasRootPositiveConfirmation =
		!isRootFailure &&
		Boolean(
			rootPostId ||
				rootPermalink ||
				hasRootPicsartHandle ||
				hasRootPositiveStatus,
		);

	const candidateLists = [
		root.platforms,
		nested.platforms,
		rootPostObj?.platforms,
		root.posts,
		root.results,
		rootPostObj?.results,
		root.items,
		root.targets,
		nested.posts,
		nested.results,
		nested.items,
		nested.targets,
	];
	const resultItems =
		candidateLists.find((arr) => Array.isArray(arr)) || [];

	const accountMap = new Map(
		(Array.isArray(knownAccounts) ? knownAccounts : []).map((acc) => [
			acc.accountId,
			acc,
		]),
	);

	const defaultTargetStatus = isRootFailure
		? "failed"
		: isRootPublishing
			? "publishing"
			: scheduledFor
				? "scheduled"
				: "published";

	const usedResultIndices = new Set();

	const targets = inputTargets.map((target, idx) => {
		let matched = null;
		const byAccountIdx = resultItems.findIndex(
			(item, itemIdx) =>
				!usedResultIndices.has(itemIdx) &&
				item &&
				typeof item === "object" &&
				(item.accountId === target.accountId ||
					item.account_id === target.accountId ||
					item.account?._id === target.accountId),
		);
		if (byAccountIdx >= 0) {
			usedResultIndices.add(byAccountIdx);
			matched = resultItems[byAccountIdx];
		} else {
			const targetPlat = normalizeSocialStatusToken(target.platform);
			const byPlatformIdx = resultItems.findIndex(
				(item, itemIdx) =>
					!usedResultIndices.has(itemIdx) &&
					item &&
					typeof item === "object" &&
					normalizeSocialStatusToken(item.platform) === targetPlat,
			);
			if (byPlatformIdx >= 0) {
				usedResultIndices.add(byPlatformIdx);
				matched = resultItems[byPlatformIdx];
			} else if (
				resultItems.length === inputTargets.length &&
				!usedResultIndices.has(idx) &&
				resultItems[idx] &&
				typeof resultItems[idx] === "object"
			) {
				usedResultIndices.add(idx);
				matched = resultItems[idx];
			} else if (resultItems.length === 0 && inputTargets.length === 1) {
				matched =
					rootPostObj || (Object.keys(nested).length > 0 ? nested : root);
			}
		}

		const known = accountMap.get(target.accountId);
		const username =
			(typeof matched?.username === "string" && matched.username.trim()) ||
			target.username ||
			known?.username ||
			undefined;

		const baseTargetFields = {
			platform: target.platform,
			accountId: target.accountId,
			...(target.provider ? { provider: target.provider } : {}),
			...(target.captionUsed !== undefined
				? { captionUsed: target.captionUsed }
				: {}),
			...(username ? { username } : {}),
		};

		const isMatchedFailure = Boolean(
			matched && hasExplicitObjectFailure(matched),
		);
		const isTargetFailure = isRootFailure || isMatchedFailure;

		if (isTargetFailure) {
			const failurePostId = nonEmptyIdentifier(
				matched?.postId ??
					matched?.post_id ??
					matched?.platformPostId ??
					matched?.platform_post_id ??
					rootPostId,
			);
			const isMatchedReconnect =
				normalizeSocialStatusToken(matched?.status) === "reconnect" ||
				normalizeSocialStatusToken(matched?.state) === "reconnect";
			const isDistinctMatched =
				matched &&
				matched !== root &&
				matched !== nested &&
				matched !== rootPostObj;
			const matchedExplicitError = isDistinctMatched
				? extractExplicitErrorFromObject(matched) ||
					nonEmptyTrimmedString(matched.message)
				: extractExplicitErrorFromObject(matched);
			const rawError =
				matchedExplicitError ||
				(isMatchedReconnect || isReconnectRoot
					? reconnectSummary
						? `Reconecte a conta social (${reconnectSummary}).`
						: "Esta conta social exige reconexão antes de publicar."
					: isRootFailure
						? rootFallbackErrorMessage
						: "A publicação foi recusada pela plataforma social.");

			return {
				...baseTargetFields,
				postId: failurePostId ? String(failurePostId) : null,
				status: "failed",
				permalink: null,
				error: rawError,
			};
		}

		const positivePostId = nonEmptyIdentifier(
			matched?.postId ??
				matched?.post_id ??
				matched?.platformPostId ??
				matched?.platform_post_id ??
				matched?.messageId ??
				matched?.message_id ??
				matched?.id ??
				matched?._id ??
				rootPostId,
		);
		const matchedPermalink = extractHttpsPermalink(matched);
		const effectivePermalink =
			matchedPermalink ||
			(resultItems.length === 0 && inputTargets.length === 1
				? rootPermalink
				: null);
		const hasValidHttpsUrl = Boolean(matchedPermalink || rootPermalink);
		const targetSubmittedAt = nonEmptyTrimmedString(
			matched?.submittedAt || matched?.submitted_at || submittedAt,
		);
		const targetContentHash = nonEmptyTrimmedString(
			matched?.contentHash || matched?.content_hash || contentHash,
		);
		const hasPicsartPair = Boolean(targetSubmittedAt && targetContentHash);
		const hasPositiveStatus =
			hasLayerPositiveStatus(matched) || hasRootPositiveStatus;

		const hasPositiveConfirmation = Boolean(
			positivePostId ||
				hasValidHttpsUrl ||
				hasPicsartPair ||
				hasPositiveStatus,
		);

		if (!hasPositiveConfirmation) {
			return {
				...baseTargetFields,
				postId: null,
				status: "failed",
				permalink: null,
				error: NO_CONFIRMATION_ERROR_MESSAGE,
			};
		}

		let normalizedStatus =
			matched?.status || matched?.state || defaultTargetStatus;
		const lowerStatus = normalizeSocialStatusToken(normalizedStatus);
		if (PUBLISHING_PROGRESS_STATUSES.has(lowerStatus)) {
			normalizedStatus = "publishing";
		} else if (lowerStatus === "scheduled" || lowerStatus === "queued") {
			normalizedStatus = "scheduled";
		} else if (!normalizedStatus || !String(normalizedStatus).trim()) {
			normalizedStatus = defaultTargetStatus;
		}

		return {
			...baseTargetFields,
			postId: positivePostId ? String(positivePostId) : null,
			status: String(normalizedStatus),
			permalink: effectivePermalink,
			error: null,
		};
	});

	const firstTargetError = targets.find((t) => t.error)?.error || null;
	const allTargetsFailed =
		targets.length > 0 && targets.every((t) => t.status === "failed");
	const emptyTargetsUnconfirmed =
		targets.length === 0 && !hasRootPositiveConfirmation;
	const overallFailed =
		isRootFailure || allTargetsFailed || emptyTargetsUnconfirmed;

	let errorMessage = null;
	if (overallFailed) {
		if (isReconnectRoot) {
			errorMessage = reconnectSummary
				? `Reconecte as seguintes contas antes de publicar: ${reconnectSummary}.`
				: firstTargetError ||
					"Uma ou mais contas sociais precisam ser reconectadas antes de publicar.";
		} else if (isRootFailure) {
			errorMessage = String(
				firstTargetError ||
					rootExplicitError ||
					nonEmptyTrimmedString(rootPostObj?.message) ||
					nonEmptyTrimmedString(nested.message) ||
					nonEmptyTrimmedString(root.message) ||
					"A publicação foi recusada pela plataforma social.",
			).trim();
		} else {
			errorMessage = String(
				firstTargetError ||
					rootExplicitError ||
					NO_CONFIRMATION_ERROR_MESSAGE,
			).trim();
		}
	}

	const overallStatus = overallFailed
		? "failed"
		: isRootPublishing
			? "publishing"
			: deriveOverallPublicationStatus(
					targets,
					scheduledFor ? "scheduled" : "published",
				);

	return {
		ok: !overallFailed && overallStatus !== "failed",
		postId: rootPostId ? String(rootPostId) : null,
		status: overallStatus,
		submittedAt: submittedAt ? String(submittedAt) : null,
		contentHash: contentHash ? String(contentHash) : null,
		targets,
		errorMessage,
	};
}

function sanitizeCaptionsByPlatform(captionsByPlatform) {
	if (!captionsByPlatform || typeof captionsByPlatform !== "object") {
		return {};
	}
	const out = {};
	for (const [key, val] of Object.entries(captionsByPlatform)) {
		const plat = String(key || "")
			.trim()
			.toLowerCase();
		if (!ALL_SOCIAL_PLATFORMS.includes(plat)) continue;
		if (typeof val === "string" && val.trim().length > 0) {
			out[plat] = val.trim();
		}
	}
	return out;
}

function resolveEffectiveCaption(target, captionsByPlatform, fallbackCaption) {
	const plat = String(target?.platform || "")
		.trim()
		.toLowerCase();
	if (
		captionsByPlatform &&
		typeof captionsByPlatform === "object" &&
		typeof captionsByPlatform[plat] === "string" &&
		captionsByPlatform[plat].trim().length > 0
	) {
		return captionsByPlatform[plat].trim();
	}
	return String(fallbackCaption ?? "").trim();
}

function inferTargetProvider(target, knownAccounts = []) {
	if (
		typeof target?.provider === "string" &&
		VALID_PROVIDER_KINDS.has(target.provider.trim())
	) {
		return target.provider.trim();
	}
	const accId = String(target?.accountId || "").trim();
	const plat = String(target?.platform || "")
		.trim()
		.toLowerCase();
	if (accId.startsWith("maton:")) return "maton";
	if (plat === "whatsapp" || accId.startsWith("wa:")) return "whatsapp";
	if (accId.startsWith("crm_social:") || accId.startsWith("crm:")) {
		return "crm_social";
	}
	const known = (Array.isArray(knownAccounts) ? knownAccounts : []).find(
		(a) => a.accountId === accId,
	);
	if (known?.provider && VALID_PROVIDER_KINDS.has(known.provider)) {
		return known.provider;
	}
	if (
		!SUPPORTED_SOCIAL_PLATFORMS.includes(plat) &&
		MATON_CONNECTABLE_PLATFORMS.includes(plat)
	) {
		return "maton";
	}
	return "picsart";
}

function cleanWhatsappConversationId(accountId) {
	return String(accountId || "")
		.trim()
		.replace(/^wa:/i, "");
}

function resolveWhatsappGroupTargets(waRes, groupItems, fallbackErrorMsg) {
	const waData =
		waRes?.data && typeof waRes.data === "object" && !Array.isArray(waRes.data)
			? waRes.data
			: null;
	const rootExplicitError = extractExplicitErrorFromObject(waData);
	const isWaRootFailure =
		!waRes?.ok || !waData || hasExplicitObjectFailure(waData);
	const rootError =
		nonEmptyTrimmedString(waRes?.error) ||
		rootExplicitError ||
		(isWaRootFailure ? nonEmptyTrimmedString(waData?.message) : null) ||
		null;

	const perConvResults = Array.isArray(waData?.results)
		? waData.results
		: Array.isArray(waData?.items)
			? waData.items
			: [];

	const resolvedItems = [];
	const groupErrors = [];
	for (const item of groupItems) {
		const convId = cleanWhatsappConversationId(item.accountId);
		const matches = perConvResults.filter(
			(r) => r && typeof r === "object" &&
				(r.conversation_id ?? r.conversationId ?? r.id) === convId,
		);
		const receipt = matches.length === 1 ? matches[0] : null;
		const msgId = nonEmptyIdentifier(
			receipt?.message_id ?? receipt?.messageId ??
				(receipt?.id !== convId ? receipt?.id : null),
		);
		const state = normalizeSocialStatusToken(receipt?.status ?? receipt?.state);
		// Em versões anteriores ok:true também acompanhava a fila e o erro.
		// Um total agregado não comprova a entrega desta conversa.
		let status = "pending";
		if (!isWaRootFailure && receipt && !receipt.confirmation_required) {
			if (
				["not_found", "upload_failed"].includes(state) ||
				(state === "failed" && receipt.confirmation_required === false)
			) {
				status = "failed";
			} else if (msgId && state === "queued" && !extractExplicitErrorFromObject(receipt)) {
				status = "queued";
			} else if (
				msgId && !hasExplicitObjectFailure(receipt) &&
				(["sent", "delivered", "read", "published"].includes(state) ||
					(!state && receipt.ok === true))
			) {
				status = "published";
			}
		}
		const itemError = status === "pending"
			? "Envio sem confirmação. Confira a conversa no WhatsApp antes de reenviar."
			: status === "failed"
				? extractExplicitErrorFromObject(receipt) || rootError || fallbackErrorMsg
				: null;
		if (itemError && !groupErrors.includes(itemError)) groupErrors.push(itemError);
		resolvedItems.push({
			item,
			targetResult: {
				platform: "whatsapp",
				accountId: item.accountId,
				provider: "whatsapp",
				captionUsed: item.captionUsed,
				...(item.username ? { username: item.username } : {}),
				postId: msgId ? String(msgId) : null,
				status,
				permalink: null,
				error: itemError,
			},
		});
	}

	return { resolvedItems, groupErrors };
}

function groupTargetsByCaption(targets) {
	const groups = new Map();
	for (const item of targets) {
		const key = item.captionUsed ?? "";
		const bucket = groups.get(key);
		if (bucket) bucket.push(item);
		else groups.set(key, [item]);
	}
	return groups;
}

export async function publishPicsartSocial(
	{
		assetId,
		caption = "",
		captionsByPlatform = {},
		targets,
		scheduledFor = "",
		timezone = "",
	},
	deps = {},
) {
	if (!Array.isArray(targets) || targets.length === 0) {
		throw new Error("Selecione ao menos uma conta social para publicar.");
	}

	const nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
	const cleanCaption = String(caption ?? "");
	const cleanCaptionsByPlatform =
		sanitizeCaptionsByPlatform(captionsByPlatform);
	const cleanScheduledFor =
		typeof scheduledFor === "string" && scheduledFor.trim()
			? scheduledFor.trim()
			: null;

	if (cleanScheduledFor) {
		const scheduledMs = Date.parse(cleanScheduledFor);
		if (!Number.isFinite(scheduledMs) || scheduledMs < nowMs + 90_000) {
			throw new Error(
				"Escolha um horário futuro (pelo menos 2 minutos à frente) para agendar.",
			);
		}
	}

	for (const target of targets) {
		const plat = String(target?.platform || "")
			.trim()
			.toLowerCase();
		if (!ALL_SOCIAL_PLATFORMS.includes(plat)) {
			throw new Error(`Plataforma social inválida: ${plat || "desconhecida"}.`);
		}
		if (plat === "youtube" && !String(target?.youtube?.title || "").trim()) {
			throw new Error("Informe o título obrigatório para publicar no YouTube.");
		}
		const effectiveText = resolveEffectiveCaption(
			target,
			cleanCaptionsByPlatform,
			cleanCaption,
		);
		const limit = SOCIAL_CAPTION_LIMITS[plat];
		if (limit && effectiveText.length > limit) {
			throw new Error(
				`O texto para ${plat} excede o limite de ${limit} caracteres (${effectiveText.length}/${limit}). Personalize a legenda dessa rede antes de publicar.`,
			);
		}
	}

	const env = deps.env || process.env;
	const orgId = deps.orgId ?? currentOrgId();
	const readWorkspaceImpl = deps.readWorkspaceImpl || readWorkspace;
	const changeWorkspaceImpl = deps.changeWorkspaceImpl || changeWorkspace;
	const readSettingsImpl = deps.readSettingsImpl || readSettings;
	const uploadImpl = deps.uploadImpl || uploadLocalFileToPicsart;

	const workspace = readWorkspaceImpl();
	const asset = (workspace.assets || []).find((item) => item.id === assetId);
	if (asset?.kind === "brand") throw new Error("A logo do acervo é um recurso de edição.");
	if (!asset || !asset.file || !fs.existsSync(asset.file)) {
		throw new Error(
			"Arquivo de mídia não encontrado no acervo desta organização.",
		);
	}

	const effectiveTimezone =
		(typeof timezone === "string" && timezone.trim()) ||
		readSettingsImpl().timeZone ||
		"America/Sao_Paulo";
	const mediaType = String(asset.mimeType || "").startsWith("image/")
		? "image"
		: "video";

	const binding =
		deps.binding || resolveSocialHermesBinding({ orgId, env });

	let socialStatus = emptyPicsartSocialStatus(new Date(nowMs).toISOString());
	const preliminaryNeedsHermes = targets.some((t) => {
		const p = inferTargetProvider(t, []);
		return p === "picsart" || p === "maton";
	});
	if (preliminaryNeedsHermes) {
		if (binding.status !== "bound" || !UUID_RE.test(binding.orgId)) {
			throw new Error(
				"Esta organização ainda não possui executor Hermes vinculado no servidor.",
			);
		}
	}

	// Destinos explícitos do CRM dispensam consulta ou upload em outro motor.
	if (!targets.every((t) => inferTargetProvider(t, []) === "crm_social")) {
		try {
			socialStatus = await getPicsartSocialStatus({
				orgId: binding?.orgId || orgId,
				binding,
				...deps,
			});
		} catch {
			// Continua com lista vazia caso a leitura de enriquecimento oscile.
		}
	}

	const accountMap = new Map(
		(socialStatus.accounts || []).map((a) => [a.accountId, a]),
	);

	const indexedTargets = targets.map((t, index) => {
		const provider = inferTargetProvider(t, socialStatus.accounts);
		const captionUsed = resolveEffectiveCaption(
			t,
			cleanCaptionsByPlatform,
			cleanCaption,
		);
		const known = accountMap.get(t.accountId);
		return {
			...t,
			_index: index,
			provider,
			captionUsed,
			...(known?.username ? { username: known.username } : {}),
		};
	});

	const picsartTargets = indexedTargets.filter((t) => t.provider === "picsart");
	const matonTargets = indexedTargets.filter((t) => t.provider === "maton");
	const crmTargets = indexedTargets.filter((t) => t.provider === "crm_social");
	const waTargets = indexedTargets.filter((t) => t.provider === "whatsapp");

	if (crmTargets.length > 0) {
		if (crmTargets.length !== indexedTargets.length) {
			throw new Error("Solicite a revisão do Marketing separadamente dos envios diretos.");
		}
		if (!orgId || (binding?.orgId && binding.orgId !== orgId)) {
			throw new Error("A organização do Estúdio mudou. Confira a empresa ativa antes de continuar.");
		}
	}

	if (picsartTargets.length > 0 || matonTargets.length > 0) {
		if (binding.status !== "bound" || !UUID_RE.test(binding.orgId)) {
			throw new Error(
				"Esta organização ainda não possui executor Hermes vinculado no servidor.",
			);
		}
	}

	const needsCloudUpload =
		picsartTargets.length > 0 ||
		(!cleanScheduledFor && matonTargets.length > 0);

	let uploaded = null;
	const resolvedByIndex = new Map();
	const errors = [];
	let primarySubmittedAt = null;
	let primaryContentHash = null;
	let primaryPostId = null;
	let marketingPostId = null;
	let lastRawResult = null;

	try {
		if (needsCloudUpload) {
			uploaded = await uploadImpl(asset.file, {
				mimeType: asset.mimeType,
				fileName: asset.name,
			});
		}

		// 1) Motor Picsart (agrupado por legenda efetiva)
		if (picsartTargets.length > 0) {
			const groups = groupTargetsByCaption(picsartTargets);
			for (const [groupCaption, groupItems] of groups.entries()) {
				const bridgeTargets = groupItems.map((item) => ({
					platform: item.platform,
					accountId: item.accountId,
					...(item.instagram ? { instagram: item.instagram } : {}),
					...(item.tiktok ? { tiktok: item.tiktok } : {}),
					...(item.youtube ? { youtube: item.youtube } : {}),
				}));

				const res = await invokeHermesSocialBridge(
					"--estudio-social-publish",
					{
						mediaItems: [{ type: mediaType, url: uploaded.url }],
						targets: bridgeTargets,
						content: groupCaption,
						caption: groupCaption,
						...(cleanScheduledFor ? { scheduledFor: cleanScheduledFor } : {}),
						timezone: effectiveTimezone,
					},
					{
						timeoutMs: 135_000,
						binding,
						...deps,
					},
				);
				lastRawResult = res.result ?? res;

				const outcome = extractSocialPublishOutcome({
					rawResult: unwrapBridgeSocialResult(res),
					ok: Boolean(res.ok),
					scheduledFor: cleanScheduledFor,
					inputTargets: groupItems,
					knownAccounts: socialStatus.accounts,
				});

				if (outcome.submittedAt && !primarySubmittedAt) {
					primarySubmittedAt = outcome.submittedAt;
				}
				if (outcome.contentHash && !primaryContentHash) {
					primaryContentHash = outcome.contentHash;
				}
				if (outcome.postId && !primaryPostId) {
					primaryPostId = outcome.postId;
				}
				if (!outcome.ok) {
					errors.push(
						outcome.errorMessage || "Falha ao publicar pela Picsart.",
					);
				}

				outcome.targets.forEach((outTarget, idx) => {
					const src = groupItems[idx];
					resolvedByIndex.set(src._index, {
						...outTarget,
						...(outcome.submittedAt &&
						outcome.submittedAt !== primarySubmittedAt
							? { submittedAt: outcome.submittedAt }
							: {}),
						...(outcome.contentHash &&
						outcome.contentHash !== primaryContentHash
							? { contentHash: outcome.contentHash }
							: {}),
					});
				});
			}
		}

		// 2) Motor Maton (imediato via bridge; agendado fica no scheduler local)
		if (matonTargets.length > 0) {
			if (cleanScheduledFor) {
				for (const item of matonTargets) {
					resolvedByIndex.set(item._index, {
						platform: item.platform,
						accountId: item.accountId,
						provider: "maton",
						captionUsed: item.captionUsed,
						...(item.username ? { username: item.username } : {}),
						...(item.telegram ? { telegram: item.telegram } : {}),
						postId: null,
						status: "scheduled",
						permalink: null,
						error: null,
					});
				}
			} else {
				const groups = groupTargetsByCaption(matonTargets);
				for (const [groupCaption, groupItems] of groups.entries()) {
					const payloadTargets = groupItems.map((t) => ({
						platform: t.platform,
						accountId: t.accountId,
						connectionId: extractMatonConnectionId(t.accountId),
						content: groupCaption,
						caption: groupCaption,
						...(t.telegram
							? { telegram: t.telegram, chatId: t.telegram.chatId }
							: {}),
					}));

					const res = await invokeHermesSocialBridge(
						"--estudio-maton-social-publish",
						{
							mediaItems: [{ type: mediaType, url: uploaded.url }],
							mediaUrl: uploaded.url,
							mediaType,
							content: groupCaption,
							caption: groupCaption,
							targets: payloadTargets,
							...(groupItems.length === 1
								? {
										accountId: groupItems[0].accountId,
										platform: groupItems[0].platform,
										connectionId: extractMatonConnectionId(
											groupItems[0].accountId,
										),
										...(groupItems[0].telegram?.chatId
											? {
													chatId: groupItems[0].telegram.chatId,
													telegram: groupItems[0].telegram,
												}
											: {}),
									}
								: {}),
							timezone: effectiveTimezone,
						},
						{
							timeoutMs: 150_000,
							binding,
							...deps,
						},
					);
					lastRawResult = res.result ?? res;

					const outcome = extractSocialPublishOutcome({
						rawResult: unwrapBridgeSocialResult(res),
						ok: Boolean(res.ok),
						scheduledFor: null,
						inputTargets: groupItems,
						knownAccounts: socialStatus.accounts,
					});
					if (outcome.postId && !primaryPostId) {
						primaryPostId = outcome.postId;
					}
					if (!outcome.ok) {
						errors.push(
							outcome.errorMessage || "Falha ao publicar pelo Maton.",
						);
					}
					outcome.targets.forEach((outTarget, idx) => {
						resolvedByIndex.set(groupItems[idx]._index, outTarget);
					});
				}
			}
		}

		// 3) Canais CRM. O Marketing decide a aprovação e o agendamento.
		if (crmTargets.length > 0) {
			const crmRes = await callCrmEstudioEndpoint("/api/v1/estudio/social", {
				method: "POST",
				body: {
					action: "publish",
					asset_id: assetId,
					content: cleanCaption,
					captionsByPlatform: cleanCaptionsByPlatform,
					targets: crmTargets.map((t) => ({
						platform: t.platform,
						accountId: t.accountId,
						...(t.instagram ? { instagram: t.instagram } : {}),
						...(t.tiktok ? { tiktok: t.tiktok } : {}),
						...(t.youtube ? { youtube: t.youtube } : {}),
						...(t.telegram ? { telegram: t.telegram } : {}),
					})),
					...(cleanScheduledFor ? { scheduledFor: cleanScheduledFor } : {}),
					timezone: effectiveTimezone,
				},
				orgId,
				timeoutMs: 90_000,
				fetchImpl: deps.fetchImpl,
				env,
			});
			const receipt = crmRes.data;
			const validId =
				crmRes.ok && typeof receipt?.postId === "string" &&
				UUID_RE.test(receipt.postId) && receipt.postId === receipt.post_id &&
				receipt.queued === false;
			const review = validId && receipt.ok === true &&
				receipt.action === "review" && receipt.status === "review";
			const draft = validId && receipt.ok === false &&
				receipt.action === "draft" && receipt.status === "draft";
			const refused = !crmRes.ok && crmRes.status >= 400 && crmRes.status < 500 &&
				![408, 409, 429].includes(crmRes.status) && Boolean(receipt?.error?.code);
			const status = review ? "review" : draft ? "draft" : refused ? "failed" : "unconfirmed";
			const error = review ? null : draft
				? "Rascunho criado. Confira a solicitação de revisão no Marketing antes de repetir."
				: refused ? crmRes.error
					: "Solicitação não confirmada. Confira as postagens no Marketing antes de repetir.";
			if (error) errors.push(error);
			if (review || draft) {
				marketingPostId = receipt.postId;
				lastRawResult = receipt;
			}
			for (const item of crmTargets) {
				resolvedByIndex.set(item._index, {
					platform: item.platform,
					accountId: item.accountId,
					provider: "crm_social",
					captionUsed: item.captionUsed,
					...(item.username ? { username: item.username } : {}),
					postId: null,
					status,
					permalink: null,
					error,
				});
			}
		}

		// 4) Motor WhatsApp (imediato via CRM; agendado fica no scheduler local)
		if (waTargets.length > 0) {
			if (cleanScheduledFor) {
				for (const item of waTargets) {
					resolvedByIndex.set(item._index, {
						platform: "whatsapp",
						accountId: item.accountId,
						provider: "whatsapp",
						captionUsed: item.captionUsed,
						...(item.username ? { username: item.username } : {}),
						postId: null,
						status: "scheduled",
						permalink: null,
						error: null,
					});
				}
			} else {
				const groups = groupTargetsByCaption(waTargets);
				for (const [groupCaption, groupItems] of groups.entries()) {
					const waRes = await callCrmEstudioEndpoint(
						"/api/v1/estudio/whatsapp-destinos",
						{
							method: "POST",
							body: {
								conversation_ids: groupItems.map((t) =>
									cleanWhatsappConversationId(t.accountId),
								),
								asset_id: assetId,
								caption: groupCaption,
							},
							orgId: binding?.orgId || orgId,
							timeoutMs: 90_000,
							fetchImpl: deps.fetchImpl,
							env,
						},
					);
					lastRawResult = waRes.data;
					const { resolvedItems, groupErrors } = resolveWhatsappGroupTargets(
						waRes,
						groupItems,
						"Não foi possível enviar a mídia para o WhatsApp.",
					);
					for (const errMsg of groupErrors) {
						errors.push(errMsg);
					}
					for (const { item, targetResult } of resolvedItems) {
						resolvedByIndex.set(item._index, targetResult);
					}
				}
			}
		}
	} finally {
		await uploaded?.cleanup?.().catch(() => {});
	}

	const finalTargets = indexedTargets.map(
		(item) =>
			resolvedByIndex.get(item._index) || {
				platform: item.platform,
				accountId: item.accountId,
				provider: item.provider,
				captionUsed: item.captionUsed,
				postId: null,
				status: "failed",
				permalink: null,
				error: "Destino não processado.",
			},
	);

	const overallStatus = deriveOverallPublicationStatus(
		finalTargets,
		cleanScheduledFor ? "scheduled" : "published",
	);
	const combinedError =
		errors.length > 0
			? errors.join(" ")
			: finalTargets.find((t) => t.error)?.error || null;

	const record = {
		id: randomUUID(),
		assetId,
		caption: cleanCaption,
		...(Object.keys(cleanCaptionsByPlatform).length > 0
			? { captionsByPlatform: cleanCaptionsByPlatform }
			: {}),
		...(primaryPostId ? { postId: primaryPostId } : {}),
		...(marketingPostId ? { marketingPostId } : {}),
		...(uploaded?.url ? { mediaUrl: uploaded.url } : {}),
		scheduledFor: cleanScheduledFor,
		timezone: effectiveTimezone,
		status: overallStatus,
		createdAt: new Date(nowMs).toISOString(),
		submittedAt: primarySubmittedAt,
		contentHash: primaryContentHash,
		targets: finalTargets,
		error: ["failed", "draft", "unconfirmed"].includes(overallStatus) ? combinedError : null,
	};

	changeWorkspaceImpl((state) => {
		state.socialPublications ||= [];
		state.socialPublications.unshift(record);
		state.socialPublications = pruneSocialPublicationsHistory(
			state.socialPublications,
			100,
		);
	});

	if (overallStatus === "failed" && crmTargets.length === 0) {
		throw new Error(
			record.error || "A publicação social foi recusada pelas plataformas.",
		);
	}

	return {
		ok: crmTargets.length === 0 || overallStatus === "review",
		publication: record,
		result: lastRawResult,
	};
}

function deriveOverallPublicationStatus(targets, fallbackStatus) {
	if (!Array.isArray(targets) || targets.length === 0) return fallbackStatus;
	const statuses = targets.map((t) => normalizeSocialStatusToken(t.status));
	if (statuses.includes("unconfirmed")) return "unconfirmed";
	if (statuses.includes("draft")) return "draft";
	if (statuses.includes("review")) return "review";
	const isPublished = (s) =>
		[
			"published",
			"completed",
			"success",
			"live",
			"posted",
			"done",
			"sent",
			"delivered",
			"created",
			"submitted",
		].includes(s);
	const isFailed = (s) => EXPLICIT_SOCIAL_FAILURE_STATUSES.has(s);
	const isPublishing = (s) => PUBLISHING_PROGRESS_STATUSES.has(s);
	const isScheduled = (s) => ["scheduled", "queued"].includes(s);

	if (statuses.every(isPublished)) return "published";
	if (statuses.every(isFailed)) return "failed";
	// O agendador só dispara "scheduled". A fila do WhatsApp já foi entregue
	// ao CRM e aguarda confirmação do canal, inclusive em um lote parcial.
	if (targets.some((t, i) => t.platform === "whatsapp" && statuses[i] === "queued")) return "publishing";
	if (statuses.some(isPublishing)) return "publishing";
	if (statuses.some(isScheduled)) return "scheduled";
	if (statuses.some(isPublished)) return "published";
	return fallbackStatus;
}

export async function refreshPicsartSocialPostStatus(
	{ publicationId },
	deps = {},
) {
	const cleanId = String(publicationId || "").trim();
	if (!cleanId) {
		throw new Error("Identificador da publicação social inválido.");
	}

	const readWorkspaceImpl = deps.readWorkspaceImpl || readWorkspace;
	const changeWorkspaceImpl = deps.changeWorkspaceImpl || changeWorkspace;

	const workspace = readWorkspaceImpl();
	const currentList = Array.isArray(workspace.socialPublications)
		? workspace.socialPublications
		: [];
	const existing = currentList.find((item) => item.id === cleanId);
	if (!existing) {
		throw new Error("Publicação social não encontrada nesta organização.");
	}

	if (["review", "draft", "unconfirmed"].includes(existing.status)) {
		// O identificador interno do Marketing nunca é um ID de publicação do provedor.
		return { ok: existing.status === "review", publication: existing };
	}

	const hasAnyRefreshableHandle = Boolean(
		(existing.submittedAt && existing.contentHash) ||
			existing.postId ||
			(existing.targets || []).some(
				(t) =>
					((!t.provider || t.provider === "picsart") &&
						((t.submittedAt && t.contentHash) || t.postId)) ||
					(t.provider === "crm_social" && Boolean(t.postId || existing.postId)),
			),
	);
	if (!hasAnyRefreshableHandle) {
		return { ok: true, publication: existing };
	}

	const orgId = deps.orgId ?? currentOrgId();
	const env = deps.env || process.env;
	const refreshedTargets = [];
	const queriedTargets = structuredClone(existing.targets || []);
	for (const target of queriedTargets) {
		if (target.provider === "crm_social") {
			const effectivePostId = target.postId || existing.postId;
			if (!effectivePostId) {
				refreshedTargets.push(target);
				continue;
			}

			try {
				const crmRes = await callCrmEstudioEndpoint("/api/v1/estudio/social", {
					method: "POST",
					body: {
						action: "post_status",
						postId: effectivePostId,
						post_id: effectivePostId,
					},
					orgId,
					timeoutMs: 30_000,
					fetchImpl: deps.fetchImpl,
					env,
				});

				if (crmRes.offline) {
					refreshedTargets.push(target);
					continue;
				}

				if (!crmRes.ok) {
					refreshedTargets.push({
						...target,
						error:
							crmRes.error ||
							target.error ||
							"Não foi possível confirmar o status desta conta.",
					});
					continue;
				}

				const statusData =
					crmRes.data &&
					typeof crmRes.data === "object" &&
					!Array.isArray(crmRes.data)
						? crmRes.data
						: {};
				const resultsList = Array.isArray(statusData.results)
					? statusData.results
					: [];
				const targetPlat = normalizeSocialStatusToken(target.platform);
				const matchedResult =
					resultsList.find(
						(r) =>
							r &&
							typeof r === "object" &&
							(r.accountId === target.accountId ||
								r.account_id === target.accountId) &&
							normalizeSocialStatusToken(r.platform) === targetPlat,
					) ||
					resultsList.find(
						(r) =>
							r &&
							typeof r === "object" &&
							(r.accountId === target.accountId ||
								r.account_id === target.accountId),
					) ||
					resultsList.find(
						(r) =>
							r &&
							typeof r === "object" &&
							normalizeSocialStatusToken(r.platform) === targetPlat,
					) ||
					null;

				const rawNextStatus =
					matchedResult?.status || statusData.status || target.status || null;
				const lowerNext = normalizeSocialStatusToken(rawNextStatus);
				const explicitErr = nonEmptyTrimmedString(matchedResult?.error);
				const isFailedCrm =
					EXPLICIT_SOCIAL_FAILURE_STATUSES.has(lowerNext) || Boolean(explicitErr);

				let nextStatus;
				let nextError = null;
				if (isFailedCrm) {
					nextStatus = "failed";
					nextError =
						explicitErr || "A publicação falhou na plataforma social.";
				} else if (PUBLISHING_PROGRESS_STATUSES.has(lowerNext)) {
					nextStatus = "publishing";
				} else if (lowerNext === "scheduled" || lowerNext === "queued") {
					nextStatus = "scheduled";
				} else {
					nextStatus = rawNextStatus
						? String(rawNextStatus)
						: target.status ?? null;
				}

				const nextPostId = nonEmptyIdentifier(
					matchedResult?.postId ??
						statusData.postId ??
						target.postId ??
						existing.postId,
				);
				const rawPermalink =
					nonEmptyTrimmedString(matchedResult?.permalink) ||
					extractHttpsPermalink(matchedResult) ||
					extractHttpsPermalink(statusData);
				const nextPermalink =
					typeof rawPermalink === "string" && rawPermalink.startsWith("https://")
						? rawPermalink
						: target.permalink ?? null;

				refreshedTargets.push({
					...target,
					postId: nextPostId ? String(nextPostId) : target.postId ?? null,
					status: nextStatus ? String(nextStatus) : target.status ?? null,
					permalink: nextPermalink,
					error: nextError,
				});
			} catch (err) {
				refreshedTargets.push({
					...target,
					error:
						err instanceof Error
							? err.message
							: target.error || "Falha ao atualizar status.",
				});
			}
			continue;
		}

		if (target.provider && target.provider !== "picsart") {
			refreshedTargets.push(target);
			continue;
		}

		const effectiveSubmittedAt = target.submittedAt || existing.submittedAt;
		const effectiveContentHash = target.contentHash || existing.contentHash;
		const effectivePostId = target.postId || existing.postId;

		if ((!effectiveSubmittedAt || !effectiveContentHash) && !effectivePostId) {
			refreshedTargets.push(target);
			continue;
		}

		try {
			const res = await invokeHermesSocialBridge(
				"--estudio-social-post-status",
				{
					accountId: target.accountId,
					...(effectiveSubmittedAt
						? { submittedAt: effectiveSubmittedAt }
						: {}),
					...(effectiveContentHash
						? { contentHash: effectiveContentHash }
						: {}),
					...(effectivePostId ? { postId: effectivePostId } : {}),
				},
				{ timeoutMs: 35_000, ...deps },
			);
			const root = unwrapFlexibleObject(unwrapBridgeSocialResult(res));
			const nested =
				root.data &&
				typeof root.data === "object" &&
				!Array.isArray(root.data)
					? root.data
					: {};
			const rootPostObj =
				(root.post &&
				typeof root.post === "object" &&
				!Array.isArray(root.post)
					? root.post
					: null) ||
				(nested.post &&
				typeof nested.post === "object" &&
				!Array.isArray(nested.post)
					? nested.post
					: null);

			const platformsList = Array.isArray(root.platforms)
				? root.platforms
				: Array.isArray(nested.platforms)
					? nested.platforms
					: Array.isArray(rootPostObj?.platforms)
						? rootPostObj.platforms
						: [];

			const targetPlat = normalizeSocialStatusToken(target.platform);
			const matchedPlatform =
				platformsList.find(
					(p) =>
						p &&
						typeof p === "object" &&
						(p.accountId === target.accountId ||
							p.account_id === target.accountId),
				) ||
				platformsList.find(
					(p) =>
						p &&
						typeof p === "object" &&
						normalizeSocialStatusToken(p.platform) === targetPlat,
				) ||
				null;

			const detail =
				matchedPlatform ||
				rootPostObj ||
				(root.data &&
					typeof root.data === "object" &&
					!Array.isArray(root.data) &&
					root.data) ||
				root;

			const rootLayers = [root, nested, rootPostObj].filter(Boolean);
			const isRefreshRootFailure =
				!res.ok ||
				hasExplicitObjectFailure(res) ||
				rootLayers.some(hasExplicitObjectFailure);
			const isDetailFailure = Boolean(
				detail && hasExplicitObjectFailure(detail),
			);
			const isFailedRefresh = isRefreshRootFailure || isDetailFailure;

			const nextPostId = nonEmptyIdentifier(
				detail?.postId ??
					detail?.post_id ??
					detail?.platformPostId ??
					detail?.platform_post_id ??
					(!isFailedRefresh ? detail?.id ?? detail?._id : null) ??
					rootPostObj?.postId ??
					rootPostObj?.post_id ??
					rootPostObj?._id ??
					rootPostObj?.id ??
					root.postId ??
					root.post_id ??
					nested.postId ??
					nested.post_id ??
					target.postId ??
					existing.postId,
			);

			let nextStatus = null;
			let nextError = null;
			let nextPermalink = target.permalink ?? null;

			if (isFailedRefresh) {
				nextStatus = "failed";
				const reconnectSummary = formatReconnectAccounts(
					detail?.reconnect ??
						rootPostObj?.reconnect ??
						nested.reconnect ??
						root.reconnect,
				);
				const isReconnect = [detail, ...rootLayers].some(
					(layer) =>
						layer &&
						(normalizeSocialStatusToken(layer.status) === "reconnect" ||
							normalizeSocialStatusToken(layer.state) === "reconnect"),
				);
				nextError =
					extractExplicitErrorFromObject(detail) ||
					extractExplicitErrorFromObject(rootPostObj) ||
					extractExplicitErrorFromObject(nested) ||
					extractExplicitErrorFromObject(root) ||
					extractExplicitErrorFromObject(res) ||
					(isReconnect
						? reconnectSummary
							? `Reconecte a conta social (${reconnectSummary}).`
							: "Esta conta social exige reconexão antes de publicar."
						: null) ||
					nonEmptyTrimmedString(detail?.message) ||
					nonEmptyTrimmedString(rootPostObj?.message) ||
					nonEmptyTrimmedString(nested.message) ||
					nonEmptyTrimmedString(root.message) ||
					nonEmptyTrimmedString(res?.message) ||
					(!res.ok
						? "Não foi possível confirmar o status desta conta."
						: "A publicação falhou na plataforma social.");
			} else {
				const rawNextPermalink =
					extractHttpsPermalink(detail) ||
					extractHttpsPermalink(rootPostObj) ||
					extractHttpsPermalink(nested) ||
					extractHttpsPermalink(root) ||
					target.permalink ||
					null;
				nextPermalink =
					typeof rawNextPermalink === "string" &&
					rawNextPermalink.startsWith("https://")
						? rawNextPermalink
						: target.permalink ?? null;

				const rawNextStatus =
					detail?.status ||
					detail?.state ||
					rootPostObj?.status ||
					rootPostObj?.state ||
					nested.status ||
					nested.state ||
					root.status ||
					root.state ||
					target.status ||
					null;
				const lowerNext = normalizeSocialStatusToken(rawNextStatus);
				if (PUBLISHING_PROGRESS_STATUSES.has(lowerNext)) {
					nextStatus = "publishing";
				} else if (lowerNext === "scheduled" || lowerNext === "queued") {
					nextStatus = "scheduled";
				} else {
					nextStatus = rawNextStatus
						? String(rawNextStatus)
						: target.status ?? null;
				}
			}

			refreshedTargets.push({
				...target,
				postId: nextPostId ? String(nextPostId) : target.postId ?? null,
				status: nextStatus ? String(nextStatus) : target.status ?? null,
				permalink: nextPermalink,
				error: nextError,
			});
		} catch (err) {
			refreshedTargets.push({
				...target,
				error:
					err instanceof Error
						? err.message
						: target.error || "Falha ao atualizar status.",
			});
		}
	}

	let updatedRecord = existing;
	changeWorkspaceImpl((state) => {
		state.socialPublications ||= [];
		const idx = state.socialPublications.findIndex(
			(item) => item.id === cleanId,
		);
		if (idx >= 0) {
			const current = state.socialPublications[idx];
			// Enquanto a rede respondia, o agendador pode ter disparado uma
			// mensagem. Só aplique a consulta ao destino que continua igual
			// dentro da transação. Repor "scheduled" repetiria o envio.
			const targets = (current.targets || []).map((target, index) =>
				refreshedTargets[index] && isDeepStrictEqual(target, queriedTargets[index])
					? refreshedTargets[index]
					: target,
			);
			const status = deriveOverallPublicationStatus(targets, current.status);
			const firstError = targets.find((t) => t.error)?.error;
			updatedRecord = {
				...current,
				status,
				targets,
				error: status === "failed" ? firstError || current.error || null : null,
			};
			state.socialPublications[idx] = updatedRecord;
		}
		state.socialPublications = pruneSocialPublicationsHistory(
			state.socialPublications,
			100,
		);
	});

	return {
		ok: true,
		publication: updatedRecord,
	};
}

export async function listWhatsappDestinations({ query = "" } = {}, deps = {}) {
	const orgId = deps.orgId ?? currentOrgId();
	const cleanQuery = String(query || "").trim().slice(0, 120);
	const qs = cleanQuery ? `?q=${encodeURIComponent(cleanQuery)}` : "";
	const crmRes = await callCrmEstudioEndpoint(
		`/api/v1/estudio/whatsapp-destinos${qs}`,
		{
			method: "GET",
			orgId,
			timeoutMs: 10_000,
			fetchImpl: deps.fetchImpl,
			env: deps.env,
		},
	);

	if (crmRes.offline || crmRes.status === 404) {
		return { ok: true, destinations: [] };
	}
	if (!crmRes.ok) {
		throw new Error(
			crmRes.error || "Não foi possível carregar as conversas de WhatsApp.",
		);
	}

	const rawList = Array.isArray(crmRes.data)
		? crmRes.data
		: Array.isArray(crmRes.data?.destinations)
			? crmRes.data.destinations
			: Array.isArray(crmRes.data?.conversations)
				? crmRes.data.conversations
				: Array.isArray(crmRes.data?.items)
					? crmRes.data.items
					: [];

	const destinations = rawList
		.filter((d) => d && typeof d === "object")
		.map((d) => {
			const id = String(
				d.id ?? d.conversation_id ?? d.conversationId ?? "",
			).trim();
			if (!id) return null;
			const phone = String(
				d.phone ?? d.contact_phone ?? d.contactPhone ?? d.external_id ?? "",
			).trim();
			const title = String(
				d.title ?? d.contact_name ?? d.contactName ?? d.name ?? phone ?? id,
			).trim();
			const status =
				typeof d.status === "string" && d.status.trim()
					? d.status.trim()
					: undefined;
			const rawUpdated = d.updatedAt ?? d.updated_at ?? d.last_message_at;
			const updatedAt =
				typeof rawUpdated === "string" && rawUpdated.trim()
					? rawUpdated.trim()
					: undefined;
			return {
				id,
				title,
				phone,
				...(status ? { status } : {}),
				...(updatedAt ? { updatedAt } : {}),
			};
		})
		.filter(Boolean);

	return { ok: true, destinations };
}

export async function deletePicsartSocialRecord(
	{ publicationId },
	deps = {},
) {
	const cleanId = String(publicationId || "").trim();
	if (!cleanId) {
		throw new Error("Identificador da publicação social inválido.");
	}
	const changeWorkspaceImpl = deps.changeWorkspaceImpl || changeWorkspace;
	changeWorkspaceImpl((state) => {
		state.socialPublications ||= [];
		const idx = state.socialPublications.findIndex(
			(item) => item.id === cleanId,
		);
		if (idx === -1) {
			throw new Error("Publicação social não encontrada nesta organização.");
		}
		state.socialPublications.splice(idx, 1);
	});
	return { ok: true, publicationId: cleanId };
}

export async function listPicsartSocialPublications(
	{ limit = 30, refreshPending = false } = {},
	deps = {},
) {
	if (refreshPending) {
		await pollPendingSocialPublications(deps).catch(() => {});
	}
	const readWorkspaceImpl = deps.readWorkspaceImpl || readWorkspace;
	const workspace = readWorkspaceImpl();
	const all = Array.isArray(workspace.socialPublications)
		? workspace.socialPublications
		: [];
	const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
	return {
		ok: true,
		publications: all.slice(0, safeLimit),
	};
}

function isLocalScheduledTarget(target) {
	const p = inferTargetProvider(target, []);
	return (
		(p === "maton" || p === "whatsapp") &&
		String(target?.status || "").toLowerCase() === "scheduled"
	);
}

export async function pollPendingSocialPublications(deps = {}) {
	const nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
	const orgId = deps.orgId ?? currentOrgId();
	const readWorkspaceImpl = deps.readWorkspaceImpl || readWorkspace;
	const changeWorkspaceImpl = deps.changeWorkspaceImpl || changeWorkspace;
	const readSettingsImpl = deps.readSettingsImpl || readSettings;
	const uploadImpl = deps.uploadImpl || uploadLocalFileToPicsart;
	const env = deps.env || process.env;

	const workspace = readWorkspaceImpl();
	const publications = Array.isArray(workspace.socialPublications)
		? workspace.socialPublications
		: [];

	let dispatchedCount = 0;
	let refreshedCount = 0;

	for (const record of publications) {
		if (!record?.id) continue;
		if (["review", "draft", "unconfirmed"].includes(record.status)) continue;
		const lockKey = `${orgId || "__default__"}::${record.id}`;
		if (socialPollInflight.has(lockKey)) continue;
		socialPollInflight.add(lockKey);

		try {
			const scheduledMs = record.scheduledFor
				? Date.parse(record.scheduledFor)
				: Number.NaN;
			const isDue = Number.isFinite(scheduledMs) && scheduledMs <= nowMs;

			// a) Disparo de agendamentos locais (Maton e WhatsApp) cujo horário chegou
			const dueLocalTargets = isDue
				? (record.targets || []).filter(isLocalScheduledTarget)
				: [];

			if (dueLocalTargets.length > 0) {
				changeWorkspaceImpl((state) => {
					const stored = (state.socialPublications || []).find(
						(item) => item.id === record.id,
					);
					if (!stored) return;
					for (const t of stored.targets || []) {
						if (isLocalScheduledTarget(t)) {
							t.status = "publishing";
						}
					}
					stored.status = deriveOverallPublicationStatus(
						stored.targets,
						"publishing",
					);
				});

				const freshState = readWorkspaceImpl();
				const asset = (freshState.assets || []).find(
					(a) => a.id === record.assetId,
				);
				const updatedTargetsMap = new Map();
				const errors = [];

				if (!asset || !asset.file || !fs.existsSync(asset.file)) {
					for (const t of dueLocalTargets) {
						updatedTargetsMap.set(`${t.platform}::${t.accountId}`, {
							...t,
							status: "failed",
							error:
								"Arquivo de mídia não encontrado no acervo para o disparo agendado.",
						});
					}
				} else {
					const dueMaton = dueLocalTargets.filter(
						(t) => inferTargetProvider(t, []) === "maton",
					);
					const dueWa = dueLocalTargets.filter(
						(t) => inferTargetProvider(t, []) === "whatsapp",
					);
					const mediaType = String(asset.mimeType || "").startsWith("image/")
						? "image"
						: "video";
					const effectiveTimezone =
						record.timezone ||
						readSettingsImpl().timeZone ||
						"America/Sao_Paulo";

					if (dueMaton.length > 0) {
						let uploaded = null;
						try {
							const binding =
								deps.binding || resolveSocialHermesBinding({ orgId, env });
							uploaded = await uploadImpl(asset.file, {
								mimeType: asset.mimeType,
								fileName: asset.name,
							});
							const groups = groupTargetsByCaption(
								dueMaton.map((t) => ({
									...t,
									captionUsed:
										t.captionUsed ??
										resolveEffectiveCaption(
											t,
											record.captionsByPlatform,
											record.caption,
										),
								})),
							);
							for (const [groupCaption, groupItems] of groups.entries()) {
								const res = await invokeHermesSocialBridge(
									"--estudio-maton-social-publish",
									{
										mediaItems: [{ type: mediaType, url: uploaded.url }],
										mediaUrl: uploaded.url,
										mediaType,
										content: groupCaption,
										caption: groupCaption,
										targets: groupItems.map((t) => ({
											platform: t.platform,
											accountId: t.accountId,
											connectionId: extractMatonConnectionId(t.accountId),
											content: groupCaption,
											caption: groupCaption,
											...(t.telegram
												? { telegram: t.telegram, chatId: t.telegram.chatId }
												: {}),
										})),
										...(groupItems.length === 1
											? {
													accountId: groupItems[0].accountId,
													platform: groupItems[0].platform,
													connectionId: extractMatonConnectionId(
														groupItems[0].accountId,
													),
													...(groupItems[0].telegram?.chatId
														? {
																chatId: groupItems[0].telegram.chatId,
																telegram: groupItems[0].telegram,
															}
														: {}),
												}
											: {}),
										timezone: effectiveTimezone,
									},
									{
										timeoutMs: 150_000,
										binding,
										...deps,
									},
								);
								const outcome = extractSocialPublishOutcome({
									rawResult: unwrapBridgeSocialResult(res),
									ok: Boolean(res.ok),
									scheduledFor: null,
									inputTargets: groupItems,
									knownAccounts: [],
								});
								if (!outcome.ok) {
									errors.push(
										outcome.errorMessage ||
											"Falha ao disparar agendamento no Maton.",
									);
								}
								outcome.targets.forEach((outTarget) => {
									updatedTargetsMap.set(
										`${outTarget.platform}::${outTarget.accountId}`,
										{
											...outTarget,
											...(outTarget.status === "failed" && !outTarget.error
												? {
														error:
															outcome.errorMessage ||
															"Falha ao disparar agendamento no Maton.",
													}
												: {}),
										},
									);
								});
							}
						} catch (err) {
							const msg =
								err instanceof Error
									? err.message
									: "Falha ao disparar agendamento no Maton.";
							errors.push(msg);
							for (const t of dueMaton) {
								updatedTargetsMap.set(`${t.platform}::${t.accountId}`, {
									...t,
									status: "failed",
									error: msg,
								});
							}
						} finally {
							await uploaded?.cleanup?.().catch(() => {});
						}
					}

					if (dueWa.length > 0) {
						const groups = groupTargetsByCaption(
							dueWa.map((t) => ({
								...t,
								captionUsed:
									t.captionUsed ??
									resolveEffectiveCaption(
										t,
										record.captionsByPlatform,
										record.caption,
									),
							})),
						);
						for (const [groupCaption, groupItems] of groups.entries()) {
							const waRes = await callCrmEstudioEndpoint(
								"/api/v1/estudio/whatsapp-destinos",
								{
									method: "POST",
									body: {
										conversation_ids: groupItems.map((t) =>
											cleanWhatsappConversationId(t.accountId),
										),
										asset_id: record.assetId,
										caption: groupCaption,
									},
									orgId,
									timeoutMs: 90_000,
									fetchImpl: deps.fetchImpl,
									env,
								},
							);
							const { resolvedItems, groupErrors } =
								resolveWhatsappGroupTargets(
									waRes,
									groupItems,
									"Falha ao disparar mídia agendada no WhatsApp.",
								);
							for (const errMsg of groupErrors) {
								errors.push(errMsg);
							}
							for (const { item, targetResult } of resolvedItems) {
								updatedTargetsMap.set(`${item.platform}::${item.accountId}`, {
									...item,
									...targetResult,
								});
							}
						}
					}
				}

				changeWorkspaceImpl((state) => {
					state.socialPublications ||= [];
					const stored = state.socialPublications.find(
						(item) => item.id === record.id,
					);
					if (stored) {
						stored.targets = (stored.targets || []).map(
							(t) => updatedTargetsMap.get(`${t.platform}::${t.accountId}`) || t,
						);
						stored.status = deriveOverallPublicationStatus(
							stored.targets,
							stored.status,
						);
						const firstErr =
							stored.targets.find((t) => t.error)?.error ||
							(errors.length > 0 ? errors.join(" ") : null);
						stored.error = stored.status === "failed" ? firstErr : null;
					}
					state.socialPublications = pruneSocialPublicationsHistory(
						state.socialPublications,
						100,
					);
				});
				dispatchedCount += dueLocalTargets.length;
			}

			// b) Polling de status da Picsart e CRM Social com throttle mínimo de 45s por registro
			const hasPendingRemoteStatus = (record.targets || []).some((t) => {
				const provider = t.provider || "picsart";
				if (provider !== "picsart" && provider !== "crm_social") return false;
				if (provider === "crm_social" && !(t.postId || record.postId)) {
					return false;
				}
				const st = String(t.status || record.status || "").toLowerCase();
				if (
					[
						"publishing",
						"submitting",
						"submitted",
						"pending",
						"processing",
					].includes(st)
				) {
					return true;
				}
				if (st === "scheduled" && isDue) {
					return true;
				}
				return false;
			});

			if (hasPendingRemoteStatus) {
				const lastPollAt = socialPollThrottle.get(lockKey) || 0;
				if (nowMs - lastPollAt >= SOCIAL_POLL_THROTTLE_MS) {
					socialPollThrottle.set(lockKey, nowMs);
					await refreshPicsartSocialPostStatus(
						{ publicationId: record.id },
						deps,
					);
					refreshedCount += 1;
				}
			}
		} catch {
			// Isola falhas por registro para não interromper o restante da fila.
		} finally {
			socialPollInflight.delete(lockKey);
		}
	}

	return {
		ok: true,
		dispatchedCount,
		refreshedCount,
	};
}
